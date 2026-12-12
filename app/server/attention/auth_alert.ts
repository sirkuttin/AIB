/**
 * One alert for a signed-out agent (owner D2, 2026-12-12): when an agent's login expires, every chat and helper that uses it fails one
 * by one, and each used to show as its own "failed" row with nothing telling the owner to sign in. Now the watcher (watcher.ts) meets
 * the first failure of an agent on a host and raises ONE piece of "needs you to sign in" news for that agent + host, through the
 * notification path every other piece of news takes (desktop notification, phone push), with the words:
 *
 *   Claude Code in WSL Ubuntu is signed out. Run `claude auth login` in Ubuntu.
 *
 * The other chats that fail for the same reason add nothing; the helpers among them are "stopped" with that reason, never "failed"
 * (they then follow the stopped rules: nothing lands by itself, Land / Diff / Discard are there). The alert clears when a sign-in check
 * of that agent + host passes, or when a chat of it ends a turn after the alert (it works again); a later outage raises a new alert.
 *
 * This file is pure (no I/O): the watcher feeds it what it reads and acts on the answers.
 */
import { locOf } from '../platform/location.ts';
import { distroName } from '../wsl/access.ts';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});
const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * Agent error texts that mean "the login is gone", as agents report them: Claude Code's "Failed to authenticate", "OAuth token has
 * expired", "Invalid API key · Please run /login", an API 401 with `authentication_error`; ACP's `auth_required` / "Authentication
 * required" (work/fakes/fake_acp.mjs --prompt-auth speaks the same); Codex's "Not logged in" / "token_expired". Narrower than the
 * inbox's "auth" kind (inbox-rules.js classifyError), which also counts a 403 or a subscription message: those are not a signed-out agent.
 */
export const SIGNED_OUT_TEXT = new RegExp(
  [
    'failed to authenticate',
    'authentication[ _]error',
    'authentication required',
    'auth_required',
    'oauth (session|token)[^.]{0,40}(expired|revoked|invalid)',
    'token[^.]{0,20}(has )?(expired|revoked)',
    'token_expired',
    'invalid api key',
    'please run /login',
    'run `?claude (auth )?login',
    'not (logged|signed) in',
    'sign[- ]?in required',
    'please (log|sign) in',
    '\\b401\\b[^.]{0,60}(unauthori[sz]ed|invalid|expired)',
    'unauthori[sz]ed[^.]{0,60}\\b401\\b',
  ].join('|'),
  'i',
);

const NAME: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  qwen: 'Qwen Code',
  copilot: 'GitHub Copilot CLI',
  antigravity: 'Antigravity',
};
/** The agent's own sign-in command, where AIB knows it (the others get "sign in again"). */
const LOGIN: Record<string, string> = { claude: 'claude auth login', codex: 'codex login' };

export interface AuthWhere {
  /** The agent: 'claude', 'codex' ... */
  agent: string;
  /** 'windows' or 'wsl:<folded distro>'. */
  host: string;
  /** The alert's key: one per agent + host. */
  key: string;
  /** "Claude Code in WSL Ubuntu is signed out. Run `claude auth login` in Ubuntu." */
  text: string;
}

/** Where a chat (or a helper's folder) runs: the Windows PC, or a WSL distro. */
export function hostOf(path: unknown): { host: string; label: string; short: string } {
  const loc = locOf(typeof path === 'string' ? path : '');
  if (loc?.kind === 'wsl') {
    const name = distroName(loc.distro);
    return { host: `wsl:${loc.distro.toLowerCase()}`, label: ` in WSL ${name}`, short: ` in ${name}` };
  }
  return { host: 'windows', label: '', short: '' };
}

export function alertText(agent: string, path: unknown): string {
  const { label, short } = hostOf(path);
  const name = NAME[agent] ?? agent;
  const command = LOGIN[agent];
  return command
    ? `${name}${label} is signed out. Run \`${command}\`${short || ' in a terminal'}.`
    : `${name}${label} is signed out. Sign in to it again${short}.`;
}

export function whereOf(agent: string, path: unknown): AuthWhere {
  const { host } = hostOf(path);
  return { agent, host, key: `${agent}|${host}`, text: alertText(agent, path) };
}

/** The base agent of a provider id, or '' for a model-server entry (`claude@strata`: it signs in nowhere). */
export function baseAgent(provider: unknown): string {
  const p = str(provider, 80);
  return p && !p.includes('@') ? p : '';
}

/**
 * Is this chat (a live-list row) stopped by a signed-out agent: its sign-in card is up (`auth`), or its last turn failed with a
 * text that says so? Returns where, else null.
 */
export function authFailureOf(c: Json): (AuthWhere & { at: number; card: boolean }) | null {
  const agent = baseAgent(c.provider);
  if (!agent) return null;
  const a = obj(c.attention);
  const path = str(c.cwd, 1024) || str(c.projectRoot, 1024);
  if (c.auth) return { ...whereOf(agent, path), at: 0, card: true }; // the card has no time of its own: the watcher times its first look
  const failedAt = secondsOf(a.failedAt);
  if (!failedAt) return null;
  if (!SIGNED_OUT_TEXT.test(str(a.error, 600))) return null;
  return { ...whereOf(agent, path), at: failedAt, card: false };
}

/** Seconds from a number (seconds) or an ISO time; 0 when none. */
export function secondsOf(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v / 1000 : v;
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t / 1000;
  }
  return 0;
}

export interface ActiveAlert extends AuthWhere {
  /** When the first failure was seen (seconds): the news key, and what a later successful turn is compared with. */
  since: number;
  /** The chat that met it first (the notification opens it). */
  chat: string;
  chatKey: string;
  /** The last look that still saw a chat failing for it (seconds): an alert nobody fails under any more goes (AuthAlerts.expire). */
  seenAt: number;
}

/** The alerts that are up now, by key. In memory: a restart meets the failed chats again and raises the same news key (watcher: fired). */
export class AuthAlerts {
  readonly #active = new Map<string, ActiveAlert>();
  /** When each alert last cleared (seconds): a failure from before that is old news, not a new outage. */
  readonly #clearedAt = new Map<string, number>();

  get(key: string): ActiveAlert | null {
    return this.#active.get(key) ?? null;
  }

  all(): ActiveAlert[] {
    return [...this.#active.values()];
  }

  /**
   * A chat failed for sign-in. Returns the alert and whether it is NEW (the caller announces a new one), or null for a failure that
   * is older than the last time the alert cleared.
   */
  see(where: AuthWhere, at: number, chat: { id: string; key: string }, now: number): { alert: ActiveAlert; fresh: boolean } | null {
    const kept = this.#active.get(where.key);
    if (kept) {
      kept.seenAt = now;
      return { alert: kept, fresh: false };
    }
    if (at && at <= (this.#clearedAt.get(where.key) ?? 0)) return null;
    const alert: ActiveAlert = { ...where, since: at, chat: chat.id, chatKey: chat.key, seenAt: now };
    this.#active.set(where.key, alert);
    return { alert, fresh: true };
  }

  /** Alerts no chat has failed under for `seconds`: gone (a later outage is news again). */
  expire(now: number, seconds: number): void {
    for (const [key, a] of this.#active) if (now - a.seenAt > seconds) this.#active.delete(key);
  }

  /** A sign-in check of this agent + host passed, or a chat of it ended a turn after the alert: the alert is gone. */
  clear(key: string, nowSeconds: number): boolean {
    if (!this.#active.delete(key)) return false;
    this.#clearedAt.set(key, nowSeconds);
    return true;
  }
}
