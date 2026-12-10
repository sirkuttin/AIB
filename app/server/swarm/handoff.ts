/**
 * The hand-off ledger (<state>/swarm-handoffs.json): which piece of unlanded work (a subagent's or a helper's copy that ended with work
 * that is not in main) was handed to which chat. Owner rule 2026-11-24: "the main agent should take care of 100% of this". The swarm
 * (service.ts #handOff) wakes the chat that started the work, or the project's main chat when that one is gone, with ONE plain line and
 * writes the entry here; an id with an entry is never told again, across restarts. The Changes tab reads it to say "Being handled by
 * <chat>" (project_changes.ts); the unlanded_work tool's land / diff / discard resolve the piece.
 */
import { readSection, updateSection } from '../lifecycle/store.ts';
import { isDict } from '../core/py.ts';

export const HANDOFF_FILE = 'swarm-handoffs.json'; // until the migration script has run; after it the ledger is the `handoffs` section of work-items.json (lifecycle/store.ts)

export interface Handoff {
  /** The subagent record's id (sa_...) or the helper's id (h_...). */
  id: string;
  kind: 'subagent' | 'helper';
  title: string;
  /** The chat it was handed to (its lasting name `provider:sessionId` and the live id at that time) and its name when told. */
  to: { live: string; lasting: string; name: string };
  /** Why it was handed over: stopped / failed / kept / orphan / done. */
  why: string;
  files: number;
  at: number;
  /** After the main agent discarded it: the branch that keeps its work, and the reason it gave. */
  discarded?: { branch: string; reason: string; at: number };
}

export function readHandoffs(stateDir: string): Record<string, Handoff> {
  if (!stateDir) return {};
  const out: Record<string, Handoff> = {};
  for (const [id, v] of Object.entries(readSection(stateDir, 'handoffs'))) if (isDict(v) && isDict(v.to)) out[id] = v as unknown as Handoff;
  return out;
}

/** Change the ledger in one step (synchronous: nothing else in this process can write in between). */
export function updateHandoffs(stateDir: string, change: (items: Record<string, Handoff>) => void): Record<string, Handoff> {
  let items: Record<string, Handoff> = {};
  updateSection<Record<string, any>>(stateDir, 'handoffs', (records) => {
    items = {};
    for (const [id, v] of Object.entries(records)) if (isDict(v) && isDict(v.to)) items[id] = v as unknown as Handoff;
    change(items);
    for (const id of Object.keys(records)) delete records[id];
    Object.assign(records, items);
  });
  return items;
}
