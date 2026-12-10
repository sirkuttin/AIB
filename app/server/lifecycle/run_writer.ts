/**
 * The one writer of `run` (agent work lifecycle design 2.3 and I8, slice S4).
 *
 * The agent host only EMITS events (opened, turn ended, subagent ended, attention, stop, gone, quiet); the lifecycle side applies them
 * here, in order, and drops stale ones. Every caller that changes a run (the swarm's poll for chat items, the subagent service for
 * in-process subagents) asks `nextRun` what the transition is, so there is no second table of transitions to disagree with this one.
 *
 * Pure: no files, no clock. `RunWriter` only holds the last state and the sequence per item.
 *
 *   starting -> working          the session opened (with its control in force) and the first prompt went
 *   starting -> stopped (lost)   START_TIMEOUT_S passed with no `opened` (closed, "did not start")
 *   working  <-> waiting         attention
 *   working  -> idle / closed    a NATURAL end; the job is queued for landing
 *   any live -> stopped          Stop, TaskStop, crash, API error, liveness lost, AIB restart with the process dead: never queued
 *   stopped  -> idle / closed    a LATE natural end of the same run (its sequence is newer than the stop's), queued as a natural end
 *   idle / stopped -> working    any message, a resume
 */
import type { EndedHow, Run } from './state.ts';

/** `starting` older than this with no `opened` is closed (did not start). */
export const START_TIMEOUT_S = 120;
/** A chat item in working or waiting has its session confirmed within this long (a take-over's grace). */
export const SESSION_CONFIRM_S = 60;
/** An in-process subagent (Claude, Codex, Qwen) is live while its parent runs and its transcript or a hook of its own moved this recently. */
export const SUBAGENT_QUIET_S = 15 * 60;

export type RunEvent =
  | { kind: 'opened' }
  | { kind: 'attention'; needsYou: boolean }
  | { kind: 'message' }
  | { kind: 'natural-end' }
  | { kind: 'stop'; how: Exclude<EndedHow, 'natural' | 'lost'> }
  | { kind: 'gone' }
  | { kind: 'start-timeout' }
  | { kind: 'quiet' }
  | { kind: 'close' };

export interface RunState {
  run: Run;
  /** How the latest job's run ended (natural when it has not). */
  endedHow: EndedHow;
  /** The sequence of the last event applied. */
  seq: number;
  /** The sequence of the event that stopped it (a late natural end must be newer). */
  stoppedAt?: number;
  /** Whether it was an item that closes at its natural end (a subagent) rather than idles (a chat). */
  closesAtEnd?: boolean;
}

export interface Transition {
  next: RunState;
  /** The event changed the state. */
  applied: boolean;
  /** The job is queued for landing (idempotent on (item, job): the queue keys it). */
  enqueue: boolean;
  /** The root's main agent is woken once (a stop with changes). */
  wake: boolean;
  /** Why it was not applied, or the plain reason it moved. */
  reason: string;
}

export const initialRun = (closesAtEnd = false): RunState => ({ run: 'starting', endedHow: 'natural', seq: 0, closesAtEnd });

const LIVE: ReadonlySet<Run> = new Set<Run>(['starting', 'working', 'waiting']);

/** The transition table of design 2.3. `seq`: the event's sequence (greater than the last applied one, else it is stale and dropped). */
export function nextRun(cur: RunState, event: RunEvent, seq: number): Transition {
  const stay = (reason: string): Transition => ({ next: cur, applied: false, enqueue: false, wake: false, reason });
  if (seq <= cur.seq) return stay('stale: an event with a newer sequence was already applied');
  const to = (run: Run, extra: Partial<RunState> = {}, flags: { enqueue?: boolean; wake?: boolean } = {}, reason = ''): Transition => ({
    next: { ...cur, run, seq, ...extra },
    applied: true,
    enqueue: !!flags.enqueue,
    wake: !!flags.wake,
    reason,
  });
  switch (event.kind) {
    case 'opened':
      return cur.run === 'starting' ? to('working') : stay('it is not starting');
    case 'attention':
      if (cur.run === 'working' && event.needsYou) return to('waiting');
      if (cur.run === 'waiting' && !event.needsYou) return to('working');
      return stay('no change');
    case 'message':
      // any message opens a new job: a stopped, idle or closed item works again (never refused, I1)
      return cur.run === 'idle' || cur.run === 'stopped' || cur.run === 'closed'
        ? to('working', { endedHow: 'natural', stoppedAt: undefined })
        : stay('it already works');
    case 'natural-end':
      if (LIVE.has(cur.run)) return to(cur.closesAtEnd ? 'closed' : 'idle', { endedHow: 'natural' }, { enqueue: true });
      // a LATE natural end of a run that was stopped by liveness (never one the user stopped): newer than the stop, so it counts
      if (cur.run === 'stopped' && cur.endedHow === 'lost' && cur.stoppedAt !== undefined && seq > cur.stoppedAt) {
        return to(cur.closesAtEnd ? 'closed' : 'idle', { endedHow: 'natural', stoppedAt: undefined }, { enqueue: true }, 'a late end of a run that was lost');
      }
      return stay('it already ended');
    case 'stop':
      return LIVE.has(cur.run) ? to('stopped', { endedHow: event.how, stoppedAt: seq }, { wake: true }) : stay('it is not running');
    case 'gone': // AIB restarted and the process is dead: stopped, work kept, never landed by itself
      return LIVE.has(cur.run) ? to('stopped', { endedHow: 'stopped', stoppedAt: seq }, { wake: true }, 'AIB restarted') : stay('it is not running');
    case 'start-timeout':
      return cur.run === 'starting' ? to('closed', { endedHow: 'failed' }, {}, 'did not start') : stay('it is not starting');
    case 'quiet':
      return cur.run === 'working' || cur.run === 'waiting'
        ? to('stopped', { endedHow: 'lost', stoppedAt: seq }, { wake: true }, 'lost: nothing heard from it')
        : stay('it is not running');
    case 'close':
      return cur.run === 'idle' ? to('closed') : stay('only an idle item closes');
  }
}

let lastStamp = 0;
/**
 * The next sequence number: milliseconds since the epoch, never repeated or going back in this process, so a number written in a record
 * (a stop's) is still smaller than every event stamped after an AIB restart.
 */
export function stampSeq(): number {
  lastStamp = Math.max(lastStamp + 1, Date.now());
  return lastStamp;
}

/** Holds the state and the sequence per item, and stamps events that come without one. */
export class RunWriter {
  readonly #items = new Map<string, RunState>();

  /** The next sequence number (events from this process are stamped in the order they arrive). */
  stamp(): number {
    return stampSeq();
  }

  get(id: string): RunState | undefined {
    return this.#items.get(id);
  }

  /** Start tracking an item at a known run (a record read from the store). */
  seed(id: string, run: Run, endedHow: EndedHow = 'natural', closesAtEnd = false): RunState {
    const state: RunState = { run, endedHow, seq: this.stamp(), closesAtEnd };
    if (run === 'stopped') state.stoppedAt = state.seq;
    this.#items.set(id, state);
    return state;
  }

  /** Apply one event. `seq` from the source when it has one; else stamped now. */
  apply(id: string, event: RunEvent, seq = this.stamp()): Transition {
    const cur = this.#items.get(id) ?? this.seed(id, 'starting');
    const t = nextRun(cur, event, seq);
    if (t.applied) this.#items.set(id, t.next);
    return t;
  }

  forget(id: string): void {
    this.#items.delete(id);
  }
}
