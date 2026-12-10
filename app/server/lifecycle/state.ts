/**
 * The one function from facts to "what state is this piece of work in" (agent-work-lifecycle design 2.2, slice S0).
 *
 * Pure: no files, no clock, no process. Activity, the chat list, helper_status, work_list, the phone payloads and the invariant checker
 * all call stateOf (the page and the other callers move onto it in later slices; S0 adds the function and the checker only).
 *
 * Two axes: `run` (is the chat or run alive) and the latest job's `work` (did its files land). The nine states:
 *   starting, working, waiting-for-input, finished-unlanded, landing, landed-idle, not-landed, stopped, closed.
 * The landing rule (design 2.2 R2): only a job that ended NATURALLY auto-lands. A stopped, failed, lost or restart-cut item is `stopped`
 * with its work kept, and lands only through the main agent (`work_land`) or the user's Land icon.
 */
import type { Helper } from '../swarm/registry.ts';
import type { SubagentRecord } from '../subagents/service.ts';

export type Run = 'starting' | 'working' | 'waiting' | 'idle' | 'stopped' | 'closed';
export type Work = 'none' | 'unlanded' | 'landing' | 'landed' | 'not-landed' | 'discarded';
export type EndedHow = 'natural' | 'stopped' | 'failed' | 'lost';
export type WorkState =
  | 'starting'
  | 'working'
  | 'waiting-for-input'
  | 'finished-unlanded'
  | 'landing'
  | 'landed-idle'
  | 'not-landed'
  | 'stopped'
  | 'closed';

export const RUNS: readonly Run[] = ['starting', 'working', 'waiting', 'idle', 'stopped', 'closed'];
export const WORKS: readonly Work[] = ['none', 'unlanded', 'landing', 'landed', 'not-landed', 'discarded'];
export const ENDED_HOWS: readonly EndedHow[] = ['natural', 'stopped', 'failed', 'lost'];
export const STATES: readonly WorkState[] = [
  'starting',
  'working',
  'waiting-for-input',
  'finished-unlanded',
  'landing',
  'landed-idle',
  'not-landed',
  'stopped',
  'closed',
];

/** The facts stateOf needs. `endedHow` is how the latest job's run ended (natural when missing); `queuedMessages` are messages waiting. */
export interface Facts {
  run: Run;
  work: Work;
  endedHow?: EndedHow;
  queuedMessages?: number;
}

const idleOrClosed = (f: Facts) => f.run === 'idle' || f.run === 'closed';
const terminal = (w: Work) => w === 'landed' || w === 'none' || w === 'discarded';

/**
 * The table of design 2.2 as predicates. Each (run, work, endedHow, queuedMessages) combination matches exactly one row; stateOf throws
 * when that is not so (a bug in this table, found by the exhaustive test, never by a user).
 */
const ROWS: [WorkState, (f: Facts, natural: boolean) => boolean][] = [
  ['starting', (f) => f.run === 'starting'],
  ['working', (f) => f.run === 'working' && !(f.work === 'landing' && (f.queuedMessages ?? 0) > 0)],
  ['waiting-for-input', (f) => f.run === 'waiting'],
  ['finished-unlanded', (f, natural) => idleOrClosed(f) && f.work === 'unlanded' && natural],
  [
    'landing',
    (f) => f.work === 'landing' && (idleOrClosed(f) || f.run === 'stopped' || (f.run === 'working' && (f.queuedMessages ?? 0) > 0)),
  ],
  ['landed-idle', (f) => f.run === 'idle' && terminal(f.work)],
  ['not-landed', (f) => idleOrClosed(f) && f.work === 'not-landed'],
  ['stopped', (f, natural) => (f.run === 'stopped' && f.work !== 'landing') || (idleOrClosed(f) && f.work === 'unlanded' && !natural)],
  ['closed', (f) => f.run === 'closed' && terminal(f.work)],
];

/** The state of one item. Throws when the facts match no row or more than one (an impossible table). */
export function stateOf(facts: Facts): WorkState {
  const natural = (facts.endedHow ?? 'natural') === 'natural';
  const hit = ROWS.filter(([, matches]) => matches(facts, natural)).map(([state]) => state);
  if (hit.length !== 1) throw new Error(`stateOf: ${JSON.stringify(facts)} matches ${hit.length} states (${hit.join(', ')})`);
  return hit[0];
}

// ---- today's records -> facts (the adapter; S5 replaces it with the new store) ------------------------------------------

/** A helper (or a subagent entry of the helper registry) as facts. `chatOpen`: its chat is live (only a chat item has one). */
export function factsOfHelper(h: Helper, chatOpen = false): Facts {
  const subagent = h.kind === 'subagent';
  const landing = !!h.landing;
  const merged = !!h.merge;
  const undone = !!h.merge?.undo && !h.merge?.again;
  let run: Run;
  let work: Work;
  let endedHow: EndedHow = 'natural';
  switch (h.state) {
    case 'starting':
    case 'working':
    case 'waiting':
      run = h.state;
      work = 'none';
      break;
    case 'done':
      run = subagent || h.ended || (!chatOpen && !h.listed) ? 'closed' : 'idle';
      work = h.sub?.empty ? 'none' : 'unlanded';
      break;
    case 'merged':
      run = subagent || h.ended || h.cleanedAt || (!chatOpen && !h.listed) ? 'closed' : 'idle';
      work = undone ? 'unlanded' : 'landed';
      break;
    case 'stopped':
    case 'failed':
      run = 'stopped';
      work = merged && !undone ? 'landed' : h.sub?.empty ? 'none' : 'unlanded';
      endedHow = h.state === 'failed' ? 'failed' : 'stopped';
      break;
    case 'discarded':
      run = 'closed';
      work = 'discarded';
      break;
    default:
      throw new Error(`factsOfHelper: unknown helper state ${String(h.state)}`);
  }
  if (landing) work = 'landing';
  return { run, work, endedHow };
}

/** A subagent runtime record (subagent-worktrees.json) as facts, or null when it is not a piece of work yet (spare, prepared). */
export function factsOfSubagent(r: SubagentRecord): Facts | null {
  switch (r.state) {
    case 'preparing':
      return { run: 'starting', work: 'none' };
    case 'running':
    case 'user-hook':
      return { run: 'working', work: 'none' };
    case 'done':
      return { run: 'closed', work: 'unlanded', endedHow: 'natural' };
    case 'stopped':
      return { run: 'stopped', work: 'unlanded', endedHow: 'stopped' };
    default:
      return null;
  }
}
