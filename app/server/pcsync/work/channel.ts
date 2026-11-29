/**
 * Work together mode, the work channel: reliable, ordered, de-duplicated messages between two paired AIBs over the sync link
 * (which itself is fire-and-forget: no ids, no acks, no resend).
 *
 *  - Capability gating: a work frame is sent only to a peer whose hello listed `work1` (LinkManager.sendWork). Queued messages for an
 *    older peer simply wait (and `enqueue` says so while the link is up); an older AIB never sees a frame it would drop the link for.
 *  - Persisted outbox: every message is `(run, seq)`, written to disk before the first send, and stays until acked. It survives a
 *    restart of either side. Unacked messages are resent with backoff, and all at once when the link comes up.
 *  - Receive: messages of a run are taken strictly in order. A message already taken (seq <= in) is only re-acked; one that skips ahead
 *    is ignored until the sender resends in order. A handler runs once per message, and the ack goes out only after it returned and
 *    the new `in` was written to disk, so a handler that threw is retried (handlers must be idempotent on `(run, seq)`: a crash between
 *    the handler and the write runs it again).
 *  - The receiver is the only judge of scope: a run the other PC starts needs this PC's switch ("Let <PC> run work here", off by
 *    default); without it the start is refused and the sender marks the run refused. Messages on a run THIS PC started (reports) need
 *    no switch, but a message for an unknown run other than a start is refused.
 *  - Reconciliation: every digestMs while linked each PC sends a digest of its runs (state, last seq sent, last seq taken in). The
 *    other treats `in` as an ack (so lost acks heal), resends what the peer does not have, and reports a state difference to
 *    `hooks.onMismatch` ("what do you have open / what did you finish") so a later phase can pull.
 */
import type { Peer } from '../peers.ts';
import { CAP_WORK } from '../frames.ts';
import { checkWorkFrame, type DigestRun, MAX_DIGEST, type RefuseReason, RUN_ID, type WorkFrame, type WorkMsg, workOps } from './frames.ts';
import {
  type AllowRecord,
  MAX_OUTBOX,
  MAX_OUTBOX_BYTES,
  MAX_RUNS,
  MESSAGE_TTL_MS,
  type OutMsg,
  type RunRec,
  TERMINAL,
  WorkStore,
} from './store.ts';

export interface WorkTimings {
  /** How often due messages are resent and expired ones dropped. */
  tickMs: number;
  /** Resend backoff per message: min, doubling to max. */
  backoffMin: number;
  backoffMax: number;
  /** A digest goes out this often while linked (and at once when the link comes up). */
  digestMs: number;
  /** At most this many unacked messages of one run are on the wire. */
  window: number;
  /** Bounds per paired PC (tests lower them). */
  maxOutbox: number;
  maxOutboxBytes: number;
  maxRuns: number;
}
export const DEFAULT_WORK_TIMINGS: WorkTimings = {
  tickMs: 2000,
  backoffMin: 2000,
  backoffMax: 60_000,
  digestMs: 60_000,
  window: 32,
  maxOutbox: MAX_OUTBOX,
  maxOutboxBytes: MAX_OUTBOX_BYTES,
  maxRuns: MAX_RUNS,
};

export interface WorkHost {
  peers(): Peer[];
  send(peerId: string, frame: WorkFrame): 'sent' | 'no_link' | 'no_cap';
  connected(peerId: string): boolean;
  /** The caps of the peer's current link (null when unlinked). */
  caps(peerId: string): string[] | null;
  log(message: string): void;
}
export interface WorkHooks {
  /** The peer refused a run (its switch is off, ...): its queued messages were dropped. */
  onRefused?(peer: Peer, run: string, reason: RefuseReason): void;
  /** A run's state differs between the two PCs (or only one has it). Called after each digest; a later phase pulls. */
  onMismatch?(peer: Peer, run: string, mine: RunRec | null, theirs: DigestRun | null): void;
  /** A message was never acked within MESSAGE_TTL_MS; the run is marked lost. */
  onExpired?(peer: Peer, run: string): void;
  /** Tests: true drops an incoming frame as if the network lost it, without a link drop. */
  dropIncoming?(peer: Peer, frame: WorkFrame): boolean;
}
export type WorkHandler = (peer: Peer, msg: WorkMsg) => void | Promise<void>;

export class WorkError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const MAX_PENDING_FRAMES = 200;

export class WorkChannel {
  readonly store: WorkStore;
  readonly timings: WorkTimings;
  hooks: WorkHooks;
  #handlers = new Map<string, WorkHandler>();
  #chains = new Map<string, Promise<void>>();
  #pending = new Map<string, number>();
  #lastDigest = new Map<string, number>();
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(stateDir: string, readonly host: WorkHost, timings: Partial<WorkTimings> = {}, hooks: WorkHooks = {}) {
    this.store = new WorkStore(stateDir);
    this.timings = { ...DEFAULT_WORK_TIMINGS, ...timings };
    this.hooks = hooks;
  }

  /** Later phases register what an op does when it arrives. At-least-once: be idempotent on `(msg.run, msg.seq)`. */
  on(op: string, handler: WorkHandler): void {
    this.#handlers.set(op, handler);
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.#tick(), this.timings.tickMs);
    Deno.unrefTimer(this.#timer as unknown as number);
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  // ---- the switch ----------------------------------------------------------------------------------------------------------------
  allowed(peerId: string): boolean {
    return this.store.allowed(peerId);
  }

  /** "Let <PC> run work here". Only the owner's own action may call this (there is no route for an agent to it). */
  setAllow(peerId: string, allow: boolean): AllowRecord {
    const peer = this.host.peers().find((p) => p.id === peerId);
    if (!peer) throw new WorkError('no_peer', 'That PC is not paired for sync.');
    return this.store.setAllow(peerId, peer.name, allow);
  }

  // ---- sending -------------------------------------------------------------------------------------------------------------------
  /**
   * Queue one message of a run for a peer (written to disk before this returns) and send it when it can be. A run this PC starts must
   * begin with `work.start`. Throws WorkError: no_peer, peer_cannot (the link is up and the peer did not announce work1), bad_message,
   * unknown_run, too_many_runs, queue_full.
   */
  enqueue(peerId: string, run: string, op: string, data: Record<string, unknown>): { seq: number } {
    if (!this.host.peers().some((p) => p.id === peerId)) throw new WorkError('no_peer', 'That PC is not paired for sync.');
    if (!RUN_ID.test(run)) throw new WorkError('bad_message', 'Bad run id.');
    const caps = this.host.caps(peerId);
    if (caps && !caps.includes(CAP_WORK)) {
      throw new WorkError('peer_cannot', 'That PC runs an AIB that cannot do work together yet. Update AIB there.');
    }
    const pw = this.store.peer(peerId);
    let rec = pw.runs[run];
    const check = checkWorkFrame({ t: 'work', m: 'msg', run, seq: 1, op, data });
    if (!check.ok) throw new WorkError('bad_message', check.error);
    if (!rec) {
      if (op !== 'work.start') throw new WorkError('unknown_run', 'A run begins with work.start.');
      this.store.prune(peerId);
      if (Object.keys(pw.runs).length >= this.timings.maxRuns) {
        throw new WorkError('too_many_runs', 'Too many runs with that PC are still open or recent.');
      }
      rec = pw.runs[run] = { run, origin: 'local', state: 'open', out: 0, in: 0, updated: Date.now() };
    }
    if (
      pw.outbox.length >= this.timings.maxOutbox ||
      this.store.outboxBytes(peerId) + JSON.stringify(data).length > this.timings.maxOutboxBytes
    ) {
      if (rec.out === 0) delete pw.runs[run];
      throw new WorkError('queue_full', 'Too many messages are waiting for that PC.');
    }
    const seq = ++rec.out;
    rec.updated = Date.now();
    pw.outbox.push({ run, seq, op, data, created: Date.now(), tries: 0, next: 0 });
    this.store.save(peerId);
    this.#flush(peerId);
    return { seq };
  }

  /** A run's state, as the next digest will say it (a later phase sets 'done', 'landed'...). */
  setRunState(peerId: string, run: string, state: string): void {
    const rec = this.store.peer(peerId).runs[run];
    if (!rec || rec.state === state) return;
    rec.state = state;
    rec.updated = Date.now();
    this.store.save(peerId);
  }

  runs(peerId: string): RunRec[] {
    return Object.values(this.store.peer(peerId).runs);
  }

  /** What Settings > Work together will show for a PC. */
  status(peerId: string): { allow: boolean; linked: boolean; caps: string[]; canWork: boolean; queued: number; runs: number } {
    const pw = this.store.peer(peerId);
    const live = this.host.caps(peerId);
    const caps = live ?? pw.caps;
    return {
      allow: this.allowed(peerId),
      linked: this.host.connected(peerId),
      caps,
      canWork: caps.includes(CAP_WORK),
      queued: pw.outbox.length,
      runs: Object.keys(pw.runs).length,
    };
  }

  dropPeer(peerId: string): void {
    this.store.dropPeer(peerId);
    this.#lastDigest.delete(peerId);
    this.#chains.delete(peerId);
    this.#pending.delete(peerId);
  }

  #backoff(tries: number): number {
    return Math.min(this.timings.backoffMax, this.timings.backoffMin * 2 ** Math.max(0, tries - 1));
  }

  /** Send what is due (everything with `force`), in order, at most `window` unacked messages per run. */
  #flush(peerId: string, force = false): void {
    if (!this.host.connected(peerId)) return;
    const pw = this.store.peer(peerId);
    const now = Date.now();
    const first = new Map<string, number>();
    for (const m of pw.outbox) first.set(m.run, Math.min(first.get(m.run) ?? Infinity, m.seq));
    const ordered = [...pw.outbox].sort((a, b) => (a.run < b.run ? -1 : a.run > b.run ? 1 : a.seq - b.seq));
    for (const m of ordered) {
      if (m.seq >= first.get(m.run)! + this.timings.window) continue;
      if (!force && m.next > now) continue;
      const result = this.host.send(peerId, { t: 'work', m: 'msg', run: m.run, seq: m.seq, op: m.op, data: m.data });
      if (result !== 'sent') return; // no link, or an older peer: it waits (never a frame the peer would refuse)
      m.tries++;
      m.next = now + this.#backoff(m.tries);
    }
  }

  #sendDigest(peerId: string): void {
    const pw = this.store.peer(peerId);
    const runs = Object.values(pw.runs).sort((a, b) => b.updated - a.updated).slice(0, MAX_DIGEST);
    this.host.send(peerId, {
      t: 'work',
      m: 'digest',
      runs: runs.map((r) => ({ run: r.run, state: r.state, out: r.out, in: r.in })),
    });
    this.#lastDigest.set(peerId, Date.now());
  }

  #tick(): void {
    const now = Date.now();
    for (const peer of this.host.peers()) {
      const pw = this.store.peer(peer.id);
      const old = pw.outbox.filter((m) => now - m.created > MESSAGE_TTL_MS);
      if (old.length) {
        for (const run of new Set(old.map((m) => m.run))) {
          pw.outbox = pw.outbox.filter((m) => m.run !== run);
          const rec = pw.runs[run];
          if (rec) {
            rec.state = 'lost';
            rec.updated = now;
          }
          this.hooks.onExpired?.(peer, run);
        }
        this.store.save(peer.id);
      }
      if (!this.host.connected(peer.id)) continue;
      this.#flush(peer.id);
      if (now - (this.#lastDigest.get(peer.id) ?? 0) >= this.timings.digestMs) this.#sendDigest(peer.id);
    }
  }

  // ---- link events ---------------------------------------------------------------------------------------------------------------
  /** A link came up: remember what the peer announced, resend everything unacked at once, and say what this PC has. */
  onUp(peer: Peer): void {
    const pw = this.store.peer(peer.id);
    const caps = this.host.caps(peer.id) ?? [];
    if (caps.join() !== pw.caps.join()) {
      pw.caps = caps;
      this.store.save(peer.id);
    }
    if (!caps.includes(CAP_WORK)) return;
    this.#flush(peer.id, true);
    this.#sendDigest(peer.id);
  }

  onDown(_peer: Peer): void {
    // nothing is lost: the outbox is on disk and goes out again when the link is back
  }

  /** A validated work frame from a peer that announced work1. Handled in arrival order per peer. */
  onFrame(peer: Peer, frame: WorkFrame): void {
    if (this.hooks.dropIncoming?.(peer, frame)) return;
    const pending = this.#pending.get(peer.id) ?? 0;
    if (pending >= MAX_PENDING_FRAMES) return; // the sender resends; never an unbounded queue
    this.#pending.set(peer.id, pending + 1);
    const chain = (this.#chains.get(peer.id) ?? Promise.resolve()).then(() => this.#handle(peer, frame)).catch((error) => {
      this.host.log(`work frame from ${peer.name} failed: ${error instanceof Error ? error.message : error}`);
    }).finally(() => this.#pending.set(peer.id, (this.#pending.get(peer.id) ?? 1) - 1));
    this.#chains.set(peer.id, chain);
  }

  async #handle(peer: Peer, f: WorkFrame): Promise<void> {
    switch (f.m) {
      case 'msg':
        return await this.#receive(peer, f);
      case 'ack':
        return this.#acked(peer, f.run, f.seq);
      case 'refuse':
        return this.#refused(peer, f.run, f.reason);
      case 'digest':
        return this.#digest(peer, f.runs);
    }
  }

  #acked(peer: Peer, run: string, seq: number): void {
    const pw = this.store.peer(peer.id);
    const before = pw.outbox.length;
    pw.outbox = pw.outbox.filter((m) => !(m.run === run && m.seq <= seq));
    if (pw.outbox.length !== before) {
      this.store.save(peer.id);
      this.#flush(peer.id); // the window moved
    }
  }

  #refused(peer: Peer, run: string, reason: RefuseReason): void {
    const pw = this.store.peer(peer.id);
    const rec = pw.runs[run];
    if (!rec || rec.origin !== 'local' || rec.state === 'refused') return; // a repeated refusal (a resend crossed it) says nothing new
    pw.outbox = pw.outbox.filter((m) => m.run !== run);
    rec.state = 'refused';
    rec.updated = Date.now();
    this.store.save(peer.id);
    this.hooks.onRefused?.(peer, run, reason);
  }

  #refuse(peer: Peer, run: string, seq: number, reason: RefuseReason): void {
    this.host.send(peer.id, { t: 'work', m: 'refuse', run, seq, reason });
  }

  async #receive(peer: Peer, f: Extract<WorkFrame, { m: 'msg' }>): Promise<void> {
    const pw = this.store.peer(peer.id);
    let rec: RunRec | undefined = pw.runs[f.run];
    let created = false;
    if (!rec) {
      if (f.op !== 'work.start' || f.seq !== 1) return this.#refuse(peer, f.run, f.seq, 'unknown_run');
      if (!this.allowed(peer.id)) return this.#refuse(peer, f.run, f.seq, 'off');
      if (Object.keys(pw.runs).length >= this.timings.maxRuns) {
        this.store.prune(peer.id);
        if (Object.keys(pw.runs).length >= this.timings.maxRuns) return this.#refuse(peer, f.run, f.seq, 'too_many');
      }
      rec = { run: f.run, origin: 'peer', state: 'open', out: 0, in: 0, updated: Date.now() };
      created = true;
    } else if (rec.origin === 'peer' && !this.allowed(peer.id)) {
      return this.#refuse(peer, f.run, f.seq, 'off');
    }
    if (f.seq <= rec.in) return this.#ack(peer, f.run, rec.in); // a duplicate: only say again that it is held
    if (f.seq !== rec.in + 1) return this.#ack(peer, f.run, rec.in); // skipped ahead: wait for the resend in order
    // an op no phase of this AIB knows is refused; a known op whose handler is not registered yet (startup) is retried by the sender
    if (!workOps().includes(f.op)) return this.#refuse(peer, f.run, f.seq, 'unsupported');
    const handler = this.#handlers.get(f.op);
    if (!handler) return;
    try {
      await handler(peer, { run: f.run, seq: f.seq, op: f.op, data: f.data });
    } catch (error) {
      this.host.log(`work ${f.op} from ${peer.name} failed (it will be retried): ${error instanceof Error ? error.message : error}`);
      return;
    }
    // the run record may have been dropped or replaced while the handler ran (peer removed)
    if (!this.host.peers().some((p) => p.id === peer.id)) return;
    if (created) pw.runs[f.run] = rec;
    rec.in = f.seq;
    rec.updated = Date.now();
    this.store.save(peer.id);
    this.#ack(peer, f.run, rec.in);
  }

  #ack(peer: Peer, run: string, seq: number): void {
    this.host.send(peer.id, { t: 'work', m: 'ack', run, seq });
  }

  #digest(peer: Peer, runs: DigestRun[]): void {
    const pw = this.store.peer(peer.id);
    const theirs = new Map(runs.map((r) => [r.run, r]));
    let purged = false;
    const resend = new Set<string>();
    for (const run of new Set(pw.outbox.map((m) => m.run))) {
      const held = theirs.get(run)?.in ?? 0;
      const before = pw.outbox.length;
      pw.outbox = pw.outbox.filter((m) => !(m.run === run && m.seq <= held)); // their `in` is an ack: a lost ack heals here
      if (pw.outbox.length !== before) purged = true;
      if (pw.outbox.some((m) => m.run === run)) resend.add(run);
    }
    if (purged) this.store.save(peer.id);
    for (const m of pw.outbox) if (resend.has(m.run)) m.next = 0;
    this.#flush(peer.id);
    for (const [run, t] of theirs) {
      const mine = pw.runs[run] ?? null;
      if (!mine || mine.state !== t.state) this.hooks.onMismatch?.(peer, run, mine, t);
    }
    for (const mine of Object.values(pw.runs)) {
      if (!theirs.has(mine.run) && !TERMINAL.has(mine.state)) this.hooks.onMismatch?.(peer, mine.run, mine, null);
    }
  }
}

export type { OutMsg };
