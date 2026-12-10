/**
 * Each chat's own model / mode / effort picks, kept in the state folder keyed by 'provider:sessionId'.
 *
 * Owner rule 2026-12-10: a chat's picks belong to the chat. An agent that is started again for a saved chat (an update's restart,
 * Continue, reopening an ended chat, a history session) answers session/load with ITS defaults, so AIB sends the saved picks again
 * before the chat is ready (Connection.applyStartPicks). Written when a chat opens and when the person (or the agent) changes a pick.
 *
 *   chat-picks.json: {"version": 1, "chats": {"claude:<session id>": {"model"?, "mode"?, "effort"?, "at": seconds}}}
 */
import { writeJsonAtomic } from '../core/fs.ts';
import { getLogger } from '../core/log.ts';
import { extract } from './agent_options.ts';

const log = getLogger('chat-picks');

export type PickKind = 'model' | 'mode' | 'effort';
export type Picks = Partial<Record<PickKind, string>>;
interface Entry extends Picks {
  at: number;
}

export const FILE = 'chat-picks.json';
export const MAX_CHATS = 1000;
const KINDS: readonly PickKind[] = ['model', 'mode', 'effort'];

const isDict = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The current model / mode / effort values in a session's settings. Pure. */
export function picksOf(settings: unknown): Picks {
  const found = extract(settings);
  const out: Picks = {};
  for (const kind of KINDS) {
    const value = found[kind]?.current;
    if (value) out[kind] = value;
  }
  return out;
}

export class ChatPicks {
  readonly path: string | null;
  chats: Record<string, Entry> = {};
  clock: () => number = () => Date.now() / 1000;

  constructor(stateDir: string | null) {
    this.path = stateDir ? `${stateDir}${stateDir.includes('\\') ? '\\' : '/'}${FILE}` : null;
    if (!this.path) return;
    try {
      const raw = JSON.parse(Deno.readTextFileSync(this.path));
      if (isDict(raw) && isDict(raw.chats)) this.chats = raw.chats as unknown as Record<string, Entry>;
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) log.warning(`Saved chat picks could not be read: ${error}`);
    }
  }

  static key(provider: string, sessionId: string): string {
    return `${provider}:${sessionId}`;
  }

  /** What this chat was last set to, or null. */
  get(provider: string, sessionId: string): Picks | null {
    const entry = this.chats[ChatPicks.key(provider, sessionId)];
    if (!isDict(entry)) return null;
    const out: Picks = {};
    for (const kind of KINDS) {
      const value = entry[kind];
      if (typeof value === 'string' && value) out[kind] = value;
    }
    return Object.keys(out).length ? out : null;
  }

  /** Save the picks (only the kinds given). `onlyIfMissing`: keep an entry that exists. True = written. */
  set(provider: string, sessionId: string, picks: Picks, onlyIfMissing = false): boolean {
    if (!provider || !sessionId || !KINDS.some((k) => picks[k])) return false;
    const key = ChatPicks.key(provider, sessionId);
    const before = this.chats[key];
    if (onlyIfMissing && before) return false;
    const next: Entry = { at: before?.at ?? 0 };
    for (const kind of KINDS) {
      const value = picks[kind] ?? before?.[kind];
      if (value) next[kind] = value;
    }
    if (before && KINDS.every((k) => before[k] === next[k])) return false;
    next.at = this.clock();
    delete this.chats[key]; // newest last
    this.chats[key] = next;
    const keys = Object.keys(this.chats);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CHATS))) delete this.chats[k];
    if (this.path) {
      try {
        writeJsonAtomic(this.path, { version: 1, chats: this.chats });
      } catch (error) {
        log.warning(`Chat picks could not be saved: ${error}`);
      }
    }
    return true;
  }
}
