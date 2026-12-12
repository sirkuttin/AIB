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

/** Why a landing was refused for good (registry reasons that are not an agent's own failure): a failed item with one of these is not-landed. */
const LANDING_FAILURES = new Set(['protected', 'conflicts', 'scratch', 'no branch', 'touched-dirty']);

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

/** What its open chat does now (attention state): '' when the chat is not open or unknown. */
export type ChatRun = '' | 'working' | 'idle' | 'needs_you';

/** A helper (or a subagent entry of the helper registry) as facts. `chatOpen`: its chat is live (only a chat item has one). `chatRun`: what that chat does now. */
export function factsOfHelper(h: Helper, chatOpen = false, chatRun: ChatRun = ''): Facts {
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
      // the record says it works, but its open chat has been idle since (the end of its turn was never reported, or a restart cut it):
      // the chat is the truth, so the row says what the chat does, never "running" for hours
      if (chatRun === 'idle' && h.state === 'working' && !h.landing) run = 'idle';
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
      if (h.state === 'failed' && (subagent || LANDING_FAILURES.has(h.reason))) {
        // the run ended fine and its landing was refused for good (a subagent never fails as an agent: that is a stopped record)
        run = subagent || h.ended || (!chatOpen && !h.listed) ? 'closed' : 'idle';
        work = 'not-landed';
        break;
      }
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
  if (landing) {
    const l = h.landing!;
    // A refusal that cannot pass (the user's uncommitted files: only a person commits them) needs the main agent. A queued entry past its
    // 5-minute deadline (`notLandedAt`) is still retried every minute because its reason can pass (the chat works, a background run,
    // a held gate): it stays finished-unlanded ("Waiting to land") and becomes landed when it lands. Refusals for good clear the entry.
    if (l.waitsFor === 'touched-dirty') work = 'not-landed';
    else if (l.stage === 'queued' && run !== 'stopped') work = work === 'none' || work === 'landed' ? work : 'unlanded'; // waiting its turn: finished-unlanded
    else work = 'landing';
  }
  const queuedMessages = h.waitingMessages?.length ?? 0;
  return { run, work, endedHow, ...(queuedMessages ? { queuedMessages } : {}) };
}

/** What the page and the phone get per item: the state, why (a refusal, a stop), how many files, how many messages wait, and the item's id. */
export interface WorkView {
  work: string;
  state: WorkState;
  reason: string;
  files: number;
  queued: number;
  /** When this state began (unix seconds; 0 when unknown): Activity says "running 3m" from it, never from the item's creation. */
  since: number;
}

/** The words of a refusal reason (registry reasons), as the page shows them after "Not landed:". */
export function reasonWords(reason: string): string {
  switch (reason) {
    case 'protected':
      return 'it changed protected files';
    case 'conflicts':
      return 'it conflicts with the branch';
    case 'scratch':
      return 'only new files at the top of its worktree (kept there)';
    case 'no branch':
      return "the folder isn't on a branch";
    default:
      return reason;
  }
}

/**
 * The state of one helper or subagent entry, with its reason and file count (S3: Activity, the phone and the chat list read this, never
 * the wording). `files`: what the caller knows (a handoff's count for work that ended unlanded); an entry's own landed count wins.
 */
export function workViewOf(h: Helper, o: { chatOpen?: boolean; files?: number; chat?: { state?: string; busySince?: string; turnEndedAt?: string } } = {}): WorkView {
  const run: ChatRun = o.chat ? (o.chat.state === 'working' ? 'working' : o.chat.state === 'needs_you' ? 'needs_you' : o.chat.turnEndedAt ? 'idle' : '') : '';
  const facts = factsOfHelper(h, o.chatOpen ?? false, run);
  const state = stateOf(facts);
  let reason = '';
  if (state === 'not-landed') {
    reason = h.landing?.waitsFor === 'touched-dirty' ? 'files it changed have uncommitted edits' : reasonWords(h.reason || '');
  } else if (state === 'finished-unlanded' || state === 'landing') reason = h.landing?.lastRefusal ?? '';
  else if (state === 'stopped') reason = h.landing?.lastRefusal || h.reason || '';
  return { work: h.id, state, reason, files: h.sub?.files ?? o.files ?? 0, queued: facts.queuedMessages ?? 0, since: sinceOf(h, state, o.chat) };
}

const secondsOf = (iso: unknown): number => (typeof iso === 'string' ? (Date.parse(iso) || 0) / 1000 : 0);

/** When the item entered its state: a working chat's turn start, an idle chat's turn end, else the record's own end or landing time. */
function sinceOf(h: Helper, state: WorkState, chat?: { busySince?: string; turnEndedAt?: string }): number {
  if (state === 'working') return secondsOf(chat?.busySince) || 0;
  const landing = h.landing?.stage === 'queued' ? h.landing.queuedAt : 0;
  if (state === 'finished-unlanded' || state === 'not-landed') return landing || h.endedAt || secondsOf(chat?.turnEndedAt) || 0;
  if (state === 'landed-idle' || state === 'closed') return h.merge?.at || h.endedAt || secondsOf(chat?.turnEndedAt) || 0;
  if (state === 'stopped') return h.endedAt || 0;
  return 0;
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
