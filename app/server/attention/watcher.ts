/**
 * AttentionWatcher: "a chat needs you" and "a chat finished", decided by the server, so desktop notifications and phone pushes come
 * with the AIB window closed (review break 10; design section 8).
 *
 * The same way in every mode: it reads the agent host's chat list (liveList: in-process, the keeper, or the split agent host) every
 * 2 s and compares what it sees with what it already announced (fired.ts, kept in the state folder):
 *
 *   needs you  once per question, approval or sign-in of a chat (the chat + the request's key). A request that came while AIB was
 *              down is announced once when AIB is back; one announced before a restart or a keeper take-over is not announced again.
 *              Also once per failed turn (the agent reported an error) and once per reply that asks you something in plain text
 *              (the inbox's Failed and Asks, inbox-rules.js); a question only once it stayed open for SETTLE_MS, like a finish.
 *   finished   once per finished turn (the chat + its turnEndedAt), only when the chat is really done: not while the queue is about
 *              to send its next message (that turn is not the end), and not while the chat's helpers or background shells still
 *              run (the inbox's phase: inbox-rules.js phaseOf, with the caps and the follow-up window). A turn that ended before
 *              this AIB first watched (older than the fired file, or more than 6 hours ago) is not news.
 *
 * Which chats may notify, the desktop app's choices and the 60 s grouping are the page's own rules (notify-rules.js, through
 * rules.ts). News about a chat that may not notify (muted, hidden, archived...) is still remembered, so unmuting it later does not
 * replay it. Where the news goes (desktop notification, phone pushes) is the Notifier's business (below).
 */
import { getLogger } from '../core/log.ts';
import type { LiveBackend } from '../host/backend.ts';
import { folderKinds } from '../desktop/folders.ts';
import type { ConversationState } from '../state/conversations.ts';
import type { ProjectPrefs } from '../state/projects.ts';
import { chatNamesOf, type ViewPrefs } from '../state/view_prefs.ts';
import type { ReadState } from '../state/read_state.ts';
import { FiredStore } from './fired.ts';
import { type ChatFacts, type Flags, type Group, type GroupEntry, type Kind, type Reason, RULES } from './rules.ts';
import { INBOX } from './inbox_rules.ts';
import type { Inbox, InboxService } from './inbox.ts';
import type { Presence, Where } from './presence.ts';
import { type Helper, helperOf, readHelpers, Registry } from '../swarm/registry.ts';
import { AuthAlerts, authFailureOf, baseAgent, hostOf, secondsOf, SIGNED_OUT_TEXT, whereOf } from './auth_alert.ts';
import { type HelperNews, helperTitle } from '../swarm/service.ts';

const log = getLogger('attention');

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});
const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export const POLL_MS = 2000;
/**
 * A finished turn (or a question in a reply) is announced once the chat has stayed done this long: when a helper ends, Claude Code
 * runs a follow-up of its own (idle for a moment between the two: in AIB within 10 s 94% of the time and within 20 s always, usage
 * study 2026-11-13), and the queue picks its next message up a moment after a turn ends.
 */
export const SETTLE_MS = 20_000;
/** A finished turn older than this when first seen is not announced (a chat AIB brought back after a long time away). */
export const TURN_FRESH_SECONDS = 6 * 3600;
const KIND_CACHE_MS = 60_000;

/** What a piece of news is about (the inbox's reason words, inbox-rules.js reasonOf; notify-rules.js REASONS). */
export type { Reason } from './rules.ts';

/** One piece of news: the page's chat key, the live chat's id, the kind, the chat's title and why. */
export interface Fire {
  key: string;
  chat: string;
  kind: Kind;
  title: string;
  reason?: Reason;
  /** The chat's project name, for the desktop notification's text ("shopfront · Run npm install stripe@18.0.0"). */
  project?: string;
  /** The request itself (an approval's command or file, a question's words); desktop notifications only, never a push. */
  what?: string;
}

/** The words of a waiting request, for the desktop notification: an approval's command or title, a question's message. */
export function requestText(permission: unknown, elicitation: unknown): string {
  const flat = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const p = obj(obj(permission).params);
  const tc = obj(p.toolCall);
  const input = obj(tc.rawInput);
  const command = flat(input.command);
  if (command) return 'Run ' + command;
  const file = flat(input.file_path) || flat(input.path);
  const title = flat(tc.title) || flat(p.title);
  if (title) return title;
  if (file) return 'Edit ' + file;
  return flat(obj(obj(elicitation).params).message);
}

/** A chat blocked on the person as the last look saw it (the tray menu's chat slots, window.ts trayChatSlots). */
export interface BlockedChat {
  key: string;
  chat: string;
  title: string;
  reason: Reason;
}

/** What the watcher reads besides the agent host (the web context's stores). */
export interface WatchSources {
  host: Pick<LiveBackend, 'liveList' | 'liveState' | 'busyConnections'>;
  conversations: Pick<ConversationState, 'public'> & Partial<Pick<ConversationState, 'setInbox'>>;
  projectPrefs: Pick<ProjectPrefs, 'public'>;
  viewPrefs: Pick<ViewPrefs, 'public'>;
  /** First prompts of chats with no other title (remote/payloads.ts TitleCache), when there is one. */
  firstPrompt?: (id: string) => string;
  /** The server-built inbox (inbox.ts): each look rebuilds it from the same chat list, and the blocked chats (trays) and the
   * notifications' line 1 come from its rows. Without it (older tests) the watcher reads the phases itself as before. */
  inbox?: Pick<InboxService, 'look'>;
}

export interface WatcherOptions {
  stateDir: string | null;
  onFire: (fires: Fire[]) => void | Promise<void>;
  pollMs?: number;
  clock?: () => number;
  /** How long a chat must stay done before "finished" (SETTLE_MS). */
  settleMs?: number;
  /** Called after every look (the presence model ends phones that stopped polling then). */
  afterPoll?: () => void;
  /** Every chat list read (the phone's home keeps when each chat last changed state from it: remote/payloads.ts StateTimes). */
  onList?: (listing: unknown) => void;
  /** The folder kinds (worktree / scratch, a worktree's main checkout); tests pass their own. */
  kinds?: (path: string) => { worktree: boolean; scratch: boolean; worktreeOf?: string };
  /**
   * A sign-in check of an agent on a host (agent: 'claude', host: 'windows' or 'wsl:<distro>'): true when it passes (signed in), false
   * when signed out, null when it cannot tell. Asked about each standing sign-in alert once a minute; a pass clears the alert.
   */
  authCheck?: (agent: string, host: string) => Promise<boolean | null>;
}

/** A sign-in alert nobody fails under for this long is gone (the chats were closed or handled): the next outage is news again. */
export const AUTH_ALERT_IDLE_SECONDS = 600;
const AUTH_CHECK_SECONDS = 60;

/** The page's chat key: provider:sessionId (chat.js aliasKey), the connection id until the chat has a session. */
export function chatKey(c: Json): string {
  return `${str(c.provider, 60)}:${str(c.sessionId, 300) || str(c.id, 100)}`;
}

export class AttentionWatcher {
  readonly fired: FiredStore;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #running = false;
  #stopped = false;
  #busy: Promise<void> | null = null;
  /** chat id -> [signature of its waiting requests, their keys] (a permission's key needs one state read per change). */
  #needKeys = new Map<string, [string, string[], string]>();
  #kinds = new Map<string, [number, { worktree: boolean; scratch: boolean; worktreeOf?: string }]>();
  /** Finished turns seen done (turn key -> since when, ms): announced once they stayed done for SETTLE_MS. */
  #settling = new Map<string, number>();
  #blocked: BlockedChat[] = [];
  /** The helper registry as of this look: a helper's chat is titled by its helper, never by the brief's first words. */
  #helpers: Record<string, Helper> = {};
  /** News the swarm service announced (a helper that never started): decided at the next look, with that look's rules and flags. */
  #announced: HelperNews[] = [];
  /** The agents that are signed out, one alert per agent + host (auth_alert.ts). */
  readonly #auth = new AuthAlerts();
  /** When a chat's sign-in card was first seen (seconds), by chat id: the card has no time of its own. */
  readonly #cardSince = new Map<string, number>();
  readonly #authChecked = new Map<string, number>();
  readonly clock: () => number;

  constructor(readonly sources: WatchSources, readonly options: WatcherOptions) {
    this.clock = options.clock ?? Date.now;
    // Tests of whole AIBs (AGENT_STUDIO_TEST=1) may shorten the settle: AIB_TEST_SETTLE_MS (the real one is 20 s)
    const testSettle = Deno.env.get('AGENT_STUDIO_TEST') === '1' ? Number(Deno.env.get('AIB_TEST_SETTLE_MS')) : NaN;
    if (options.settleMs === undefined && Number.isFinite(testSettle) && testSettle >= 0) options.settleMs = testSettle;
    this.fired = new FiredStore(options.stateDir, () => this.clock() / 1000);
  }

  start(): void {
    if (this.#running || this.#stopped) return;
    this.#running = true;
    const loop = async () => {
      if (!this.#running) return;
      await this.poll();
      try {
        this.options.afterPoll?.();
      } catch { /* never stops the loop */ }
      if (this.#running) this.#timer = setTimeout(loop, this.options.pollMs ?? POLL_MS);
    };
    this.#timer = setTimeout(loop, 0);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#running = false;
    if (this.#timer !== null) clearTimeout(this.#timer);
    await this.#busy?.catch(() => {});
  }

  /**
   * The chats blocked on the person at the last look (open request, failed turn, a question in the reply), the longest wait first
   * as far as the agent host's order allows; archived and deleted chats are not listed (they are not counted either).
   */
  blocked(): BlockedChat[] {
    return this.#blocked.map((b) => ({ ...b }));
  }

  /** One look at every chat (the loop calls it; tests call it directly). Never throws. */
  poll(): Promise<void> {
    if (this.#busy) return this.#busy;
    const run = this.#poll().catch((error) =>
      log.info('attention: could not read the chats (%s)', error instanceof Error ? error.message : error)
    )
      .finally(() => {
        this.#busy = null;
      });
    this.#busy = run;
    return run;
  }

  /**
   * Helper news from the swarm service (a helper failed to open: its chat says nothing of its own). It goes the way a failed chat's
   * news goes (kind needs, reason failed), once per key, and only where the main chat may notify (muted, hidden, archived...).
   */
  announce(news: HelperNews): void {
    if (this.#announced.length < 100) this.#announced.push(news);
  }

  /**
   * After the chats of one look: helpers that never started because the agent was signed out join the alert (they have no chat to
   * see); an alert clears when a chat of that agent + host ended a turn after it, or its sign-in check passes; an alert nobody fails
   * under any more goes; and the helpers a signed-out agent stopped are "stopped" with the alert's words, never "failed".
   */
  async #authAfter(
    connections: Json[],
    news: (Fire & { fk: string; flags: Flags })[],
    stops: { id: string; reason: string }[],
    nowSeconds: number,
    prefs: unknown,
  ): Promise<void> {
    const marks = this.sources.conversations.public().entries as Record<string, unknown>;
    for (const h of Object.values(this.#helpers)) {
      if (h.kind === 'subagent' || h.state !== 'failed' || !SIGNED_OUT_TEXT.test(h.reason || '')) continue;
      const agent = baseAgent(h.chat?.provider);
      if (!agent) continue;
      const where = whereOf(agent, h.worktree?.path || h.project);
      const parent = connections.find((c) =>
        !c.closed && (str(c.id, 100) === h.parent.live || (!!h.parent.lasting && `${str(c.provider, 60)}:${str(c.sessionId, 300)}` === h.parent.lasting))
      );
      const at = h.endedAt || 0;
      const up = this.#auth.get(where.key);
      const flags = parent ? RULES.flags(this.facts(parent, marks), prefs) : null;
      const fresh = at >= Math.floor(this.fired.since) - 1 && nowSeconds - at <= TURN_FRESH_SECONDS;
      if (!up && !(parent && flags && fresh && RULES.notifies('needs', flags))) continue;
      const met = this.#auth.see(where, at, { id: str(parent?.id, 100), key: parent ? chatKey(parent) : '' }, nowSeconds);
      if (!met) continue;
      if (met.fresh && parent && flags) {
        const fk = `authout|${where.key}|${Math.floor(at)}`;
        if (!this.fired.has(fk)) {
          news.push({
            key: chatKey(parent),
            chat: str(parent.id, 100),
            kind: 'needs',
            title: met.alert.text.slice(0, 170),
            reason: 'signin',
            fk,
            flags,
            project: this.projectName(parent, prefs),
            what: met.alert.text,
          });
        }
      }
      stops.push({ id: h.id, reason: met.alert.text });
    }
    // it works again: a chat of that agent + host ended a turn after the alert, with no failure and no sign-in card
    for (const alert of this.#auth.all()) {
      const works = connections.some((c) => {
        if (c.closed || baseAgent(c.provider) !== alert.agent || hostOf(str(c.cwd, 1024) || str(c.projectRoot, 1024)).host !== alert.host) return false;
        const a = obj(c.attention);
        return !c.auth && !secondsOf(a.failedAt) && secondsOf(a.turnEndedAt) > alert.since && ['', 'natural'].includes(str(a.endedHow, 20));
      });
      if (works) {
        this.#auth.clear(alert.key, nowSeconds);
        continue;
      }
      const check = this.options.authCheck;
      const last = this.#authChecked.get(alert.key) ?? 0;
      if (check && nowSeconds - last >= AUTH_CHECK_SECONDS) {
        this.#authChecked.set(alert.key, nowSeconds);
        const signedIn = await check(alert.agent, alert.host).catch(() => null);
        if (signedIn === true) this.#auth.clear(alert.key, nowSeconds);
      }
    }
    this.#auth.expire(nowSeconds, AUTH_ALERT_IDLE_SECONDS);
    if (!stops.length || !this.options.stateDir) return;
    const registry = new Registry(this.options.stateDir);
    for (const { id, reason } of stops) {
      const h = this.#helpers[id];
      if (!h || (h.state === 'stopped' && h.reason === reason)) continue;
      // only a helper that failed, or whose turn failed: a working or finished one keeps its own state
      if (h.state !== 'failed' && !(h.state === 'stopped' && h.reason === 'its turn failed')) continue;
      await registry.update(id, (cur) => (cur && (cur.state === 'failed' || (cur.state === 'stopped' && cur.reason === 'its turn failed')) ? { ...cur, state: 'stopped', reason } : cur)).catch((error) =>
        log.info('attention: could not stop helper %s for a sign-in alert (%s)', id, error instanceof Error ? error.message : error)
      );
    }
  }

  #kindOf(path: string) {
    const given = this.options.kinds;
    if (given) return given(path);
    const now = this.clock();
    const hit = this.#kinds.get(path);
    if (hit && now - hit[0] < KIND_CACHE_MS) return hit[1];
    const kind = folderKinds([path], true)[path] ?? { worktree: false, scratch: false };
    this.#kinds.set(path, [now, kind]);
    while (this.#kinds.size > 500) this.#kinds.delete(this.#kinds.keys().next().value!);
    return kind;
  }

  /** What the page knows of a live chat for the rules (workspace-ui.js normalize): its marks, its project's key and folder kind. */
  facts(c: Json, marks: Record<string, unknown>): ChatFacts {
    const mark = obj(marks[`${str(c.provider, 60)}:${str(c.sessionId, 300)}`]);
    const base = str(c.projectRoot, 2000) || str(c.cwd, 2000);
    const kind = base ? this.#kindOf(base) : { worktree: false, scratch: false };
    const root = (kind.worktreeOf && str(kind.worktreeOf, 2000)) || base; // a worktree chat is filed under its repository (sidebar-ui rootOf)
    const rootKind = root === base ? kind : this.#kindOf(root);
    return {
      archived: !!mark.archivedAt,
      deleted: !!mark.deletedAt,
      held: !!mark.holdAt,
      projectKey: RULES.pathKey(root) || 'none',
      worktree: !!rootKind.worktree || RULES.isWorktreePath(root),
      scratch: !!rootKind.scratch || RULES.isScratchPath(root),
    };
  }

  /** The chat of a helper that is not a subagent (a lead, a listed or opened helper). */
  #isHelperChat(c: Json): boolean {
    const provider = str(c.provider, 60), session = str(c.sessionId, 300);
    const helper = helperOf(this.#helpers, { live: str(c.id, 100), lasting: provider && session ? `${provider}:${session}` : '', path: str(c.cwd, 1024) });
    return !!helper && helper.kind !== 'subagent';
  }

  /** A chat's title as the page shows it: your name for it, the agent's session title, the saved title, its first prompt. */
  /** A chat's project as the page names it: its saved display name, else the folder's last part (a worktree under its repository). */
  projectName(c: Json, prefs: unknown): string {
    const base = str(c.projectRoot, 2000) || str(c.cwd, 2000);
    if (!base) return '';
    const kind = this.#kindOf(base);
    const root = (kind.worktreeOf && str(kind.worktreeOf, 2000)) || base;
    const named = obj(obj(obj(prefs).projects)[RULES.pathKey(root)]).name;
    if (typeof named === 'string' && named.trim()) return named.trim().slice(0, 120);
    const parts = RULES.splitPath(root).segments;
    return (parts[parts.length - 1] || '').slice(0, 120);
  }

  title(c: Json, names: Record<string, unknown>, marks: Record<string, unknown>): string {
    const key = chatKey(c);
    const mark = obj(marks[`${str(c.provider, 60)}:${str(c.sessionId, 300)}`]);
    if (!str(names[key], 170)) {
      const lasting = str(c.provider, 60) && str(c.sessionId, 300) ? `${str(c.provider, 60)}:${str(c.sessionId, 300)}` : '';
      const helper = helperOf(this.#helpers, { live: str(c.id, 100), lasting, path: str(c.cwd, 1024) });
      if (helper && helper.kind !== 'subagent') return helperTitle(helper).slice(0, 170);
    }
    return str(names[key], 170) || str(obj(obj(c.breadth).sessionInfo).title, 170) || str(mark.title, 170) ||
      str(this.sources.firstPrompt?.(str(c.id, 100)), 170) || 'Conversation';
  }

  /**
   * The lasting names of a waiting chat's requests (questions, approvals, sign-in), read again only when they change. A request's
   * own key is random and a chat rebuilt from the keeper's record (an AIB restart) gets new ones, so each request is named by the
   * event that announced it: its number and time, which a rebuild keeps (the record replays them) and a new agent never repeats.
   */
  async #requestKeys(c: Json, needs: number): Promise<string[]> {
    return (await this.#requests(c, needs))[0];
  }

  /** The request keys (as #requestKeys) and the words of the first request (requestText), read again only when they change. */
  async #requests(c: Json, needs: number): Promise<[string[], string]> {
    const id = str(c.id, 100);
    const elicitations = (Array.isArray(c.elicitations) ? c.elicitations : []).map((e) => str(obj(e).key, 300)).filter(Boolean);
    const sig = `${needs}|${elicitations.join(',')}|${c.auth ? 1 : 0}|${Math.trunc(Number(obj(c.attention).cards) || 0)}`;
    const known = this.#needKeys.get(id);
    if (known && known[0] === sig) return [known[1], known[2]];
    const cursor = Math.max(0, Math.trunc(Number(c.cursor) || 0));
    // The last events (a waiting chat adds few); the whole chat only when a request is older than that. Never cursor 0 (that read
    // also refreshes the account's usage limits).
    let state = obj(await this.sources.host.liveState(id, Math.max(1, cursor - 100)));
    const keysOf = (list: unknown) => (Array.isArray(list) ? list : []).map((p) => str(obj(p).key, 300)).filter(Boolean);
    const permissions = keysOf(state.permissions);
    const pending = [...permissions, ...elicitations];
    const named = new Map<string, string>();
    const look = (events: unknown) => {
      for (const e of (Array.isArray(events) ? events : []).map(obj)) {
        const k = str(obj(e.data).key, 300);
        if ((e.kind === 'permission' || e.kind === 'elicitation') && pending.includes(k)) named.set(k, `${e.seq}@${e.time}`);
      }
    };
    look(state.events);
    if (pending.some((k) => !named.has(k)) && cursor > 100) {
      state = obj(await this.sources.host.liveState(id, 1));
      look(state.events);
    }
    const name = (k: string) => named.get(k) ?? 'k:' + k;
    const keys = [...permissions.map((k) => 'p:' + name(k)), ...elicitations.map((k) => 'e:' + name(k)), ...(c.auth ? ['auth'] : [])];
    if (!keys.length) keys.push(`n:${needs}`); // a request with no key the list shows: one announcement per count
    const what = requestText((Array.isArray(state.permissions) ? state.permissions : [])[0], (Array.isArray(c.elicitations) ? c.elicitations : [])[0]);
    this.#needKeys.set(id, [sig, keys, what]);
    return [keys, what];
  }

  async #poll(): Promise<void> {
    const listing = obj(await this.sources.host.liveList());
    const connections = (Array.isArray(listing.connections) ? listing.connections : []).map(obj);
    if (listing.instanceId === 'host-unavailable') return; // the agent host is starting or gone: nothing to compare
    this.#helpers = this.options.stateDir ? readHelpers(this.options.stateDir) : {};
    try {
      this.options.onList?.(listing);
    } catch { /* never stops a look */ }
    // the server-built inbox from this same list: its rows are the blocked chats and the notifications' words
    let inbox: Inbox | null = null;
    try {
      inbox = this.sources.inbox ? await this.sources.inbox.look(listing) : null;
    } catch (error) {
      log.info('attention: could not build the inbox (%s)', error instanceof Error ? error.message : error);
    }
    const rowOf = (key: string) => inbox?.rows.find((r) => r.key === key);
    let still: Set<string> | null = null; // chats whose helpers or background shells still run
    const marks = this.sources.conversations.public().entries as Record<string, unknown>;
    const prefs = this.sources.projectPrefs.public();
    const viewPrefs = this.sources.viewPrefs.public().prefs;
    const names: Record<string, unknown> = chatNamesOf(viewPrefs); // the chat names (Rename), shared with the phone
    const nowSeconds = this.clock() / 1000;
    const news: (Fire & { fk: string; flags: Flags })[] = [];
    const quiet: string[] = [];
    const seen = new Set<string>();
    const done = new Set<string>(); // turn keys seen done in this look
    const blocked: BlockedChat[] = [];
    const stops: { id: string; reason: string }[] = []; // helpers a signed-out agent stopped (auth_alert.ts)
    // A chat stayed done (or asking) since when: announced once that lasted SETTLE_MS (checked again next time).
    const settled = (fk: string) => {
      done.add(fk);
      const since = this.#settling.get(fk);
      if (since === undefined) this.#settling.set(fk, this.clock());
      return since !== undefined && this.clock() - since >= (this.options.settleMs ?? SETTLE_MS);
    };
    // Inbox v3.1 stalled: a stall the agent host reports (died mid-turn, or ended without a final message) is saved in the chat's
    // mark, so the row outlives a connection that leaves the list. Only once per stall (its time).
    for (const c of connections) {
      const a = obj(c.attention);
      const kind = str(a.stallKind, 20);
      const at = INBOX.secondsOf(a.stalledAt);
      if (!at || (kind !== 'died' && kind !== 'silent_end') || !this.sources.conversations.setInbox) continue;
      const provider = str(c.provider, 60), sessionId = str(c.sessionId, 300);
      if (!provider || !sessionId) continue;
      const m = obj(marks[`${provider}:${sessionId}`]);
      if (Math.abs((Number(m.stalledAt) || 0) - at) < 1) continue;
      if ((Number(m.handledAt) || 0) >= at) continue; // already acted on
      try {
        await this.sources.conversations.setInbox(provider, sessionId, { stalledAt: at, stallKind: kind, stallStep: str(a.stallStep, 200) }, {
          title: this.title(c, names, marks),
          cwd: str(c.cwd, 1024),
          projectRoot: str(c.projectRoot, 1024),
        });
      } catch (error) {
        log.info('attention: could not save a stall (%s)', error instanceof Error ? error.message : error);
      }
    }
    for (const c of connections) {
      const id = str(c.id, 100);
      if (!id || c.closed) continue;
      seen.add(id);
      const attention = obj(c.attention);
      const state = str(attention.state, 20);
      const key = chatKey(c);
      const mark = marks[`${str(c.provider, 60)}:${str(c.sessionId, 300)}`];
      const phase = INBOX.phaseOf(attention, mark, nowSeconds);
      const flags = RULES.flags(this.facts(c, marks), prefs);
      // a helper's question is "needs you" like a main chat's: its own folder is a worktree, which only holds back its "finished" news
      const needsFlags = this.#isHelperChat(c) ? RULES.flags({ ...this.facts(c, marks), worktree: false }, prefs) : flags;
      const title = () => this.title(c, names, marks);
      const project = this.projectName(c, prefs);
      const markObj = obj(mark);
      if (!inbox && INBOX.blocked(phase) && !markObj.archivedAt && !markObj.deletedAt) {
        const reason: Reason = phase === 'failed' || phase === 'asks'
          ? phase
          : c.auth
          ? 'signin'
          : Array.isArray(c.elicitations) && c.elicitations.length
          ? 'question'
          : 'approval';
        blocked.push({ key, chat: id, title: title(), reason });
      }
      // A signed-out agent: ONE alert per agent + host, not a "failed" or sign-in line per chat (auth_alert.ts)
      const signedOut = authFailureOf(c);
      if (signedOut && !markObj.archivedAt && !markObj.deletedAt) {
        const at = signedOut.card ? (this.#cardSince.get(id) ?? (this.#cardSince.set(id, nowSeconds), nowSeconds)) : signedOut.at;
        const fresh = at >= Math.floor(this.fired.since) - 1 && nowSeconds - at <= TURN_FRESH_SECONDS;
        const up = this.#auth.get(signedOut.key);
        if (up || (fresh && RULES.notifies('needs', flags))) {
          const met = this.#auth.see(signedOut, at, { id, key }, nowSeconds);
          if (met) {
            if (met.fresh) {
              const fk = `authout|${signedOut.key}|${Math.floor(at)}`;
              if (this.fired.has(fk)) { /* announced before a restart */ }
              else news.push({ key, chat: id, kind: 'needs', title: met.alert.text.slice(0, 170), reason: 'signin', fk, flags, project, what: met.alert.text });
            }
            // this chat adds nothing of its own: its failed turn / its sign-in card is part of the alert
            if (!signedOut.card) quiet.push(`failed|${key}|${str(attention.failedAt, 40)}`);
            const helper = helperOf(this.#helpers, { live: id, lasting: str(c.provider, 60) && str(c.sessionId, 300) ? `${str(c.provider, 60)}:${str(c.sessionId, 300)}` : '', path: str(c.cwd, 1024) });
            if (helper && helper.kind !== 'subagent') stops.push({ id: helper.id, reason: met.alert.text });
            continue;
          }
        }
      } else this.#cardSince.delete(id);
      if (state === 'needs_you') {
        const needs = Math.max(1, Number(attention.needs) || 1);
        const reason: Reason = c.auth ? 'signin' : Array.isArray(c.elicitations) && c.elicitations.length ? 'question' : 'approval';
        const [requests, asked] = await this.#requests(c, needs);
        const what = rowOf(key)?.what || asked; // the row's line 1 is the notification's text
        for (const request of requests) {
          const fk = `needs|${key}|${request}`;
          if (this.fired.has(fk) || news.some((n) => n.fk === fk)) continue;
          if (RULES.notifies('needs', needsFlags)) {
            news.push({ key, chat: id, kind: 'needs', title: title(), reason, fk, flags: needsFlags, project, ...(what ? { what } : {}) });
          }
          else quiet.push(fk);
        }
        continue;
      }
      this.#needKeys.delete(id); // not waiting any more: the next card is read afresh (and announced)
      const ended = attention.turnEndedAt;
      const turnKey = typeof ended === 'string' && ended ? `turn|${key}|${ended}` : '';
      if (phase === 'stalled') {
        if (turnKey) quiet.push(turnKey); // its turn did not finish: the stall is the news (below, from the inbox's rows)
        continue;
      }
      if (phase === 'failed' || phase === 'asks') {
        // The agent reported a failure, or its reply asks you something: news like a request (and its turn is not "finished")
        const at = str(phase === 'failed' ? attention.failedAt : attention.asksAt, 40);
        const fk = `${phase}|${key}|${at}`;
        if (this.fired.has(fk)) continue;
        const reported = INBOX.secondsOf(at);
        if (!(reported >= Math.floor(this.fired.since) - 1) || nowSeconds - reported > TURN_FRESH_SECONDS) {
          quiet.push(fk, ...(turnKey ? [turnKey] : [])); // old news, as for a finished turn below
          continue;
        }
        if (phase === 'asks' && !settled(fk)) continue;
        if (turnKey) quiet.push(turnKey);
        const said = rowOf(key)?.what;
        if (RULES.notifies('needs', needsFlags)) {
          news.push({ key, chat: id, kind: 'needs', title: title(), reason: phase, fk, flags: needsFlags, project, ...(said ? { what: said } : {}) });
        }
        else quiet.push(fk);
        continue;
      }
      if (state !== 'idle' || !turnKey) continue;
      const fk = turnKey;
      if (this.fired.has(fk)) continue;
      const at = Date.parse(String(ended)) / 1000;
      if (!(at >= Math.floor(this.fired.since) - 1) || nowSeconds - at > TURN_FRESH_SECONDS) {
        quiet.push(fk); // old news: a turn that ended before this AIB watched
        continue;
      }
      // The queue sends its next message now: this turn is not the end of the work.
      const queue = obj(c.queue);
      if (Array.isArray(queue.items) && queue.items.length && !queue.paused) continue;
      // Helpers or a background shell of this chat still run, or their follow-up window is open: finished only once they are done
      // (checked again next time). An agent host older than the inbox says so only through its busy list.
      if (phase === 'working') continue;
      if (attention.helpers === undefined) {
        still ??= new Set(
          ((await this.sources.host.busyConnections()) as unknown[]).map(obj).filter((b) =>
            b.state === 'helpers' || b.state === 'background'
          )
            .map((b) => str(b.id, 100)),
        );
        if (still.has(id)) continue;
      }
      // done now: announced once it stayed done a moment (a helper's follow-up or the queue's next message comes right after)
      if (!settled(fk)) continue;
      if (RULES.notifies('turn', flags)) news.push({ key, chat: id, kind: 'turn', title: title(), reason: 'finished', fk, flags, project });
      else quiet.push(fk);
    }
    await this.#authAfter(connections, news, stops, nowSeconds, prefs);
    // one notification per stall (key stall|<chat>|<when it stopped>), through the Needs-you route, with the row's line 1
    for (const r of inbox?.rows ?? []) {
      if (r.kind !== 'stalled' || !r.stall) continue;
      const fk = `stall|${r.key}|${Math.round(r.stall.at)}`;
      if (this.fired.has(fk) || news.some((n) => n.fk === fk)) continue;
      if (!(r.stall.at >= Math.floor(this.fired.since) - 1) || nowSeconds - r.stall.at > TURN_FRESH_SECONDS) {
        quiet.push(fk); // a stall from before this AIB watched
        continue;
      }
      const conn = connections.find((c) => chatKey(c) === r.key && !c.closed);
      const m = obj(marks[r.key]);
      const flags = RULES.flags(this.facts(conn ?? { provider: r.provider, sessionId: r.key.slice(r.key.indexOf(':') + 1), cwd: m.cwd, projectRoot: m.projectRoot }, marks), prefs);
      if (RULES.notifies('needs', flags)) {
        news.push({ key: r.key, chat: r.id, kind: 'needs', title: r.title, reason: 'stalled', fk, flags, project: r.project.name, what: r.what });
      } else quiet.push(fk);
    }
    if (inbox) {
      for (const r of inbox.rows) {
        if (r.section !== 'needs') continue;
        const reason = (['approval', 'question', 'signin', 'asks', 'failed', 'stalled'].includes(r.kind) ? r.kind : 'approval') as Reason;
        blocked.push({ key: r.key, chat: r.id, title: r.title, reason });
      }
    }
    // Snooze (Inbox v3.1 phase 3): a snoozed chat's news is held back (remembered, so it never comes later); when its time comes,
    // or sooner when the chat changed, the row is back with ONE notification "Back: <line 1>" (key wake|<chat>|<snoozedAt>), its
    // snooze is dropped, and that chat's other news of this look is folded into it. A chat that no longer needs you (answered on
    // the phone, in the chat, Mark handled) just loses its snooze.
    if (inbox) {
      const snoozed = new Set(inbox.snoozed.map((x) => x.key));
      for (let i = news.length - 1; i >= 0; i--) {
        if (snoozed.has(news[i].key)) {
          quiet.push(news[i].fk);
          news.splice(i, 1);
        }
      }
      for (const [key, raw] of Object.entries(marks)) {
        const m = obj(raw);
        const until = Number(m.snoozedUntil) || 0;
        if (!until || snoozed.has(key)) continue;
        const row = inbox.rows.find((r) => r.key === key && r.section === 'needs');
        const at = key.indexOf(':');
        if (row) {
          const fk = `wake|${key}|${Math.round(Number(m.snoozedAt) || 0)}`;
          for (let i = news.length - 1; i >= 0; i--) {
            if (news[i].key === key) {
              quiet.push(news[i].fk);
              news.splice(i, 1);
            }
          }
          if (!this.fired.has(fk)) {
            const conn = connections.find((c) => chatKey(c) === key && !c.closed);
            const flags = RULES.flags(this.facts(conn ?? { provider: key.slice(0, at), sessionId: key.slice(at + 1), cwd: m.cwd }, marks), prefs);
            if (RULES.notifies('needs', flags)) {
              news.push({ key, chat: row.id, kind: 'needs', title: row.title, reason: 'wake', fk, flags, project: row.project.name, what: 'Back: ' + row.what });
            } else quiet.push(fk);
          }
        }
        try {
          await this.sources.conversations.setInbox?.(key.slice(0, at), key.slice(at + 1), { snoozedUntil: 0, snoozedAt: 0, snoozeSig: '' });
        } catch (error) {
          log.info('attention: could not drop a snooze (%s)', error instanceof Error ? error.message : error);
        }
      }
    }
    // Helper news (SwarmHost.announce): once per key, through the main chat's own flags
    for (const n of this.#announced.splice(0)) {
      if (this.fired.has(n.fk) || news.some((x) => x.fk === n.fk)) continue;
      const parent = connections.find((c) =>
        !c.closed && (str(c.id, 100) === n.parent || (!!n.parentLasting && `${str(c.provider, 60)}:${str(c.sessionId, 300)}` === n.parentLasting))
      );
      if (!parent) {
        quiet.push(n.fk); // its main chat is not open: the line waits there, no notification later
        continue;
      }
      const flags = RULES.flags(this.facts(parent, marks), prefs);
      if (RULES.notifies(n.kind, flags)) {
        news.push({
          key: chatKey(parent),
          chat: str(parent.id, 100),
          kind: n.kind,
          title: n.title.slice(0, 170),
          reason: n.reason,
          fk: n.fk,
          flags,
          project: this.projectName(parent, prefs),
          ...(n.what ? { what: n.what.slice(0, 200) } : {}),
        });
      } else quiet.push(n.fk);
    }
    this.#blocked = blocked;
    for (const fk of [...this.#settling.keys()]) if (!done.has(fk)) this.#settling.delete(fk);
    for (const id of [...this.#needKeys.keys()]) if (!seen.has(id)) this.#needKeys.delete(id);
    if (quiet.length) this.fired.add(quiet, 'held');
    if (!news.length) return;
    const fresh = new Set(this.fired.add(news.map((n) => n.fk), 'notified'));
    const fires = news.filter((n) => fresh.has(n.fk)).map(({ fk: _fk, flags: _flags, ...fire }) => bare(fire));
    // One fire per chat and kind in one look (several requests of one chat at once are one piece of news).
    const once = new Map<string, Fire>();
    for (const f of fires) once.set(`${f.kind}|${f.key}`, f);
    if (once.size) await this.options.onFire([...once.values()]);
  }
}

// ---- where the news goes ------------------------------------------------------------------------------------------------------

/** A desktop notification (server/desktop/notify.ts DesktopNotifications.show). */
export type DesktopShow = (
  req: {
    title: string;
    body: string;
    target: { type: 'chat'; key: string } | { type: 'inbox'; key?: string };
    test: boolean;
    silent?: boolean;
  },
) => Promise<{ shown: boolean; reason?: string }>;

export interface NotifierOptions {
  /** The desktop app's notifications; null in a server run (a browser shows its own). */
  desktop: () => DesktopShow | null;
  /** Sends one push to every device that may get it (remote/push.ts), or only to those `to` picks; null while there is nothing to
   * send to. */
  push: () => ((text: PushText, to?: PushPick) => Promise<unknown>) | null;
  presence: Presence;
  /** The saved view preferences (the desktop app's notification choices live there). */
  viewPrefs: Pick<ViewPrefs, 'public'>;
  /** Marks a chat read on the PC (its page key): its turn ended while a phone showed it. */
  markRead?: (key: string) => void;
  clock?: () => number;
  /** Tests: everything sent, in order. */
  record?: (what: { to: 'desktop' | 'push' | 'banner' | 'read'; text: unknown; fires: Fire[]; device?: string }) => void;
}

const bare = ({ key, chat, kind, title, reason, project, what }: Fire): Fire => ({
  key,
  chat,
  kind,
  title,
  ...(reason ? { reason } : {}),
  ...(project ? { project } : {}),
  ...(what ? { what } : {}),
});

/** A push's words (notify-rules.js pushText), and for one chat its row key (the phone's notification buttons). */
export type PushText = ReturnType<typeof RULES.pushText> & { key?: string };

/** Which push targets get a push (remote/push.ts PushSender.send `to`). */
export type PushPick = (target: { id: string; kind: 'phone' | 'computer' }) => boolean;

/**
 * Phase 2 (remote control from other PCs, design v2 section 8): where a piece of news goes, by "where you are" (Presence.where).
 * The phone rules of today (notify-rules.js route) stay as they are; a paired computer adds:
 *   at a computer   no desktop notification on the PC, no phone push or banner; a push to that computer only while its AIB page is
 *                   not in front (in front, its page toasts and chimes itself)
 *   nobody anywhere today's push goes to the computers too, except one whose AIB page is in front (it shows the news itself)
 *   the PC or a phone  computers get nothing (today's rules for the PC and the phones)
 * Pure: work/deno/presence_where_test.ts checks the four rows of the design's table.
 */
export function routeWhere(
  kind: Kind,
  chat: string,
  view: { pcFocused: boolean; pcActive: boolean; phones: (string | null)[] },
  where: Where,
  computerInFront: (device: string) => boolean,
): { desktop: boolean; push: boolean; banner: boolean; read: boolean; to: PushPick } {
  const to = pushPick(where, computerInFront);
  if (where?.who === 'computer') return { desktop: false, push: !computerInFront(where.device), banner: false, read: false, to };
  return { ...RULES.route(kind, chat, view), to };
}

/** The push targets for where you are: at a computer, that computer only; nobody anywhere, every target but a computer whose AIB
 * page is in front; else (the PC, a phone) the phones only (today's rules decide whether they get one). */
export function pushPick(where: Where, computerInFront: (device: string) => boolean): PushPick {
  if (where?.who === 'computer') {
    const device = where.device;
    return (t) => t.id === device;
  }
  return (t) => t.kind !== 'computer' || (where === null && !computerInFront(t.id));
}

/**
 * The 60 s groups and where news goes, by where the owner is looking (notify-rules.js route, attention/presence.ts):
 *   desktop  when no AIB window has focus (Presence.focused), the chat is not open in any visible AIB window (Presence.openOnPc:
 *            it is already in front of the owner), no phone shows that chat, and the desktop app's choices want this kind; one
 *            notification per group (a newer one replaces the older), its click opens the chat (one) or the inbox.
 *   push     to the paired phones whose Push switch is on, unless the owner is active at the PC (Presence.active) or a phone page
 *            is on screen: then each visible phone's page gets it as a banner instead (the one showing that chat already sees it;
 *            a finished turn there also marks the chat read on the PC). A banner no phone got (the page was hidden before its next
 *            poll) goes out the usual way when that phone's time on screen ends.
 */
export class Notifier {
  #desktop: Group | null = null;
  #push: Group | null = null;
  readonly clock: () => number;
  #off: () => void;
  /** Sends for phones whose time on screen ended, in order. */
  #queue: Promise<void> = Promise.resolve();

  constructor(readonly options: NotifierOptions) {
    this.clock = options.clock ?? Date.now;
    this.#off = options.presence.onPhoneEnded((e) => {
      if (!e.undelivered.length) return;
      const fires = e.undelivered.map(bare);
      const desktop = e.undelivered.filter((u) => u.desktopSkipped).map(bare);
      this.#queue = this.#queue.then(() => this.#send(desktop, fires, fires)).catch(() => {});
    });
  }

  /** Stops listening to the presence model (the watcher stopped). */
  close(): void {
    this.#off();
  }

  /** Everything queued so far has been sent (tests). */
  settled(): Promise<void> {
    return this.#queue;
  }

  async fire(fires: Fire[]): Promise<void> {
    const presence = this.options.presence;
    const view = { pcFocused: presence.focused(), pcActive: presence.active(), phones: presence.phones().map((p) => p.chat) };
    const where = presence.where();
    const inFront = (device: string) => presence.deviceFocused(device);
    const desktop: Fire[] = [];
    const push: Fire[] = [];
    for (const f of fires) {
      const r = routeWhere(f.kind, f.chat, view, where, inFront);
      if (r.desktop) desktop.push(f);
      if (r.push) push.push(f);
      if (r.banner) {
        // a phone banner names the chat only, never the request (as a push)
        presence.hold(bare({ ...f, what: undefined }), !r.desktop && !view.pcFocused);
        this.options.record?.({ to: 'banner', text: { kind: f.kind, title: f.title, chat: f.chat }, fires: [f] });
      }
      if (r.read) {
        this.options.record?.({ to: 'read', text: { key: f.key }, fires: [f] });
        try {
          this.options.markRead?.(f.key);
        } catch { /* the read position is a nicety */ }
      }
    }
    await this.#send(desktop, push, fires);
  }

  async #send(desktopFires: Fire[], pushFires: Fire[], fires: Fire[]): Promise<void> {
    const now = this.clock();
    const entries = (list: Fire[]): GroupEntry[] =>
      list.map((f) => ({ key: f.key, title: f.title, kind: f.kind, ...(f.reason ? { reason: f.reason } : {}), chat: f.chat }));
    // The desktop notification also carries the project and the request ("shopfront · Run npm install stripe@18.0.0"); a push
    // never does (notify-rules.js pushText: titles only).
    const desktopEntries = (list: Fire[]): GroupEntry[] =>
      entries(list).map((e, i) => ({
        ...e,
        ...(list[i].project ? { project: list[i].project } : {}),
        ...(list[i].what ? { what: list[i].what } : {}),
      }));
    const prefs = RULES.appPrefs(this.options.viewPrefs.public().prefs['studio-notifications-app']);
    const show = this.options.desktop();
    const presence = this.options.presence;
    const where = presence.where();
    const inFront = (device: string) => presence.deviceFocused(device);
    if (presence.focused()) this.#desktop = null; // AIB in front: the group has done its job (the page's comeBack)
    else if (show && where?.who !== 'computer') { // at another computer: the PC stays quiet (phase 2)
      const open = this.options.presence.openOnPc(); // chats open in any visible window are in front of the owner already
      const wanted = desktopEntries(desktopFires.filter((f) => !INBOX.isOpen(f.key, open))).filter((i) =>
        RULES.desktopWants(i.kind, prefs)
      );
      if (wanted.length) {
        this.#desktop = RULES.addToGroup(this.#desktop, wanted, now).group;
        const d = RULES.describe(this.#desktop);
        const text = { title: d.title, body: d.body, target: d.target, test: false, silent: d.silent };
        this.options.record?.({ to: 'desktop', text, fires });
        try {
          await show(text);
        } catch (error) {
          log.info('attention: desktop notification failed (%s)', error instanceof Error ? error.message : error);
        }
      }
    }
    const push = this.options.push();
    if (!push) return;
    // at a computer whose page is in front, or working at the PC: the news is in front of you already
    if (where?.who === 'computer' ? inFront(where.device) : presence.active()) {
      this.#push = null;
      return;
    }
    if (!pushFires.length) return;
    this.#push = RULES.addToGroup(this.#push, entries(pushFires), now).group;
    const text = RULES.pushText(this.#push);
    const to = pushPick(where, inFront);
    this.options.record?.({ to: 'push', text, fires, ...(where?.who === 'computer' ? { device: where.device } : {}) });
    try {
      // one chat's push carries its row key: the phone's buttons act on it (remote/push_acts.ts); the record stays the words only
      const one = this.#push.entries.length === 1 ? this.#push.entries[0].key : '';
      await push(one ? { ...text, key: one } : text, to);
    } catch (error) {
      log.info('attention: push failed (%s)', error instanceof Error ? error.message : error);
    }
  }
}

// ---- the web server's watcher ---------------------------------------------------------------------------------------------------

/** What startAttention needs of the web context (web/server.ts WebContext). */
export interface AttentionContext extends WatchSources {
  stateDir: string;
  presence: Presence;
  readState: Pick<ReadState, 'update'>;
  desktopNotify: { show: DesktopShow } | null;
  inbox?: Pick<InboxService, 'look'>;
  phone: {
    on: boolean;
    titles: { titles: Map<string, string>; seeList?: (listing: unknown) => void };
    push: { any(): boolean; send(m: PushText, to?: PushPick): Promise<unknown> };
  };
}

/**
 * The watcher main.ts starts once the server listens, in every mode: desktop notifications in the desktop app (ctx.desktopNotify),
 * pushes to the paired phones while Phone access is on. Tests (AGENT_STUDIO_TEST=1) may name a file in AIB_TEST_ATTENTION_LOG that
 * gets one JSON line per notification or push sent, instead of reading the OS.
 */
export function startAttention(ctx: AttentionContext, options: { pollMs?: number; authCheck?: WatcherOptions['authCheck'] } = {}): AttentionWatcher {
  const logFile = Deno.env.get('AGENT_STUDIO_TEST') === '1' ? Deno.env.get('AIB_TEST_ATTENTION_LOG') ?? '' : '';
  const notifier = new Notifier({
    desktop: () => (ctx.desktopNotify ? (req) => ctx.desktopNotify!.show(req) : null),
    push: () => (ctx.phone.on && ctx.phone.push.any() ? (text, to) => ctx.phone.push.send(text, to) : null),
    presence: ctx.presence,
    viewPrefs: ctx.viewPrefs,
    // read now: a phone showed the chat when its turn ended (the PC's unread dot and the watcher agree)
    markRead: (key) => void ctx.readState.update({ set: { [key]: { seenAt: Date.now() } } }).catch(() => {}),
    record: logFile
      ? (what) => {
        try {
          Deno.writeTextFileSync(logFile, JSON.stringify({ ...what, at: Date.now() }) + '\n', { append: true });
        } catch { /* a test log only */ }
      }
      : undefined,
  });
  let sending: Promise<void> = Promise.resolve();
  const watcher = new AttentionWatcher(
    { ...ctx, firstPrompt: (id) => ctx.phone.titles.titles.get(id) ?? '' },
    {
      stateDir: ctx.stateDir,
      pollMs: options.pollMs,
      ...(options.authCheck ? { authCheck: options.authCheck } : {}),
      afterPoll: () => ctx.presence.sweep(),
      onList: (listing) => ctx.phone.titles.seeList?.(listing),
      // in order, without holding up the next look (a slow push service never delays a "needs you")
      onFire: (fires) => {
        sending = sending.then(() => notifier.fire(fires)).catch(() => {});
      },
    },
  );
  const stop = watcher.stop.bind(watcher);
  watcher.stop = async () => {
    notifier.close();
    await stop();
  };
  watcher.start();
  return watcher;
}
