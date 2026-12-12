/**
 * Each chat's own model / mode / effort picks, kept in the state folder keyed by 'provider:sessionId'.
 *
 * Owner rule 2026-12-10: a chat's picks belong to the chat. An agent that is started again for a saved chat (an update's restart,
 * Continue, reopening an ended chat, a history session) answers session/load with ITS defaults, so AIB sends the saved picks again
 * before the chat is ready (Connection.applyStartPicks). Written when a chat opens and when the person (or the agent) changes a pick.
 *
 *   chat-picks.json: {"version": 1, "chats": {"claude:<session id>": {"model"?, "mode"?, "effort"?, "at": seconds}}}
 * Once the migration script has run (design agent-work-lifecycle S5) the same map is the `picks` section of work-items.json
 * (lifecycle/store.ts); until then this file is read and written as before.
 */
import { getLogger } from '../core/log.ts';
import { LEGACY, readSection, storeInfo, updateSection, workPath } from '../lifecycle/store.ts';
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

/**
 * What the chat is set to AND what it was told to change to: a model / mode / effort chosen while a turn runs waits in the chat's
 * pending changes until the turn ends, so the saved picks take the pending value at once (an update right after keeps it).
 */
export function picksWithPending(settings: unknown, pending: Iterable<{ kind: string; configId: unknown; value: unknown }>): Picks {
  const out = picksOf(settings);
  const found = extract(settings);
  for (const change of pending) {
    if (typeof change.value !== 'string' || !change.value) continue;
    for (const kind of KINDS) {
      const o = found[kind];
      if (!o) continue;
      if (change.kind === 'mode' ? o.kind === 'mode' : o.kind === 'config' && o.configId === change.configId) out[kind] = change.value;
    }
  }
  return out;
}

export class ChatPicks {
  readonly path: string | null;
  chats: Record<string, Entry> = {};
  clock: () => number = () => Date.now() / 1000;

  constructor(readonly stateDir: string | null) {
    this.path = stateDir
      ? (storeInfo(stateDir).mode === 'old' ? `${stateDir}${stateDir.includes('\\') ? '\\' : '/'}${FILE}` : workPath(stateDir))
      : null;
    if (!stateDir) return;
    const chats = readSection(stateDir, 'picks');
    if (isDict(chats)) this.chats = { ...chats } as unknown as Record<string, Entry>;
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
    if (this.stateDir) {
      try {
        const mine = this.chats;
        // another process may have saved picks since this one read them: its chats stay, this chat's entry is the newest
        this.chats = updateSection<Record<string, Entry>>(this.stateDir, 'picks', (records) => {
          for (const [k, v] of Object.entries(records)) if (!mine[k]) mine[k] = v;
          for (const k of Object.keys(records)) delete records[k];
          for (const [k, v] of Object.entries(mine)) records[k] = v;
          const all = Object.keys(records);
          for (const k of all.slice(0, Math.max(0, all.length - MAX_CHATS))) delete records[k];
        });
      } catch (error) {
        log.warning(`Chat picks could not be saved: ${error}`);
      }
    }
    return true;
  }
}
