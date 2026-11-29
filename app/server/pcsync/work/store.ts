/**
 * Work together mode, what is kept on disk (<state>/pcsync/work/):
 *   allow.json         the per-PC switch "Let <PC> run work here" (off by default), with the mutual-trust wording shown when it was set
 *   peer-<id>.json     per paired PC: its runs (state, last seq sent, last seq taken in) and the outbox of messages not yet acked
 * Everything is bounded: at most MAX_RUNS runs and MAX_OUTBOX messages (MAX_OUTBOX_BYTES of JSON) per PC. A file that cannot be read is
 * set aside (readJsonFile) and the store starts empty; the next digest repairs what it can.
 */
import { inDir } from '../../state/base.ts';
import { readJsonFile, saveJson } from '../../state/json.ts';

export const MAX_RUNS = 500;
export const MAX_OUTBOX = 1000;
export const MAX_OUTBOX_BYTES = 4 * 1024 * 1024;
/** A message not acked after this long is given up on (the run is marked lost). */
export const MESSAGE_TTL_MS = 7 * 24 * 3600 * 1000;
/** A finished run with nothing in flight is forgotten after this long. */
export const RUN_KEEP_MS = 7 * 24 * 3600 * 1000;
export const TERMINAL = new Set(['done', 'failed', 'stopped', 'refused', 'discarded', 'lost']);

export interface RunRec {
  run: string;
  /** 'local': this PC started it; 'peer': the other PC did (its start needed the switch). */
  origin: 'local' | 'peer';
  state: string;
  /** Last seq sent / last seq taken in (handled). */
  out: number;
  in: number;
  updated: number;
}
export interface OutMsg {
  run: string;
  seq: number;
  op: string;
  data: Record<string, unknown>;
  created: number;
  tries: number;
  /** Not sent again before this time (ms). */
  next: number;
}
export interface PeerWork {
  runs: Record<string, RunRec>;
  outbox: OutMsg[];
  /** What the peer's last hello announced (so the UI can say "update AIB on <PC>" while it is offline). */
  caps: string[];
}

export interface AllowRecord {
  allow: boolean;
  /** The PC's name when the owner chose, and when. */
  name: string;
  changed: number;
  /** The wording the owner saw, stored with the choice: pairing for work is mutual trust. */
  trust: string;
}

export const trustText = (name: string): string =>
  `Allowing ${name} to run work here is mutual trust. ${name} can start work on this PC, and ${name}'s reports reach this PC's agents too, ` +
  `so a compromised ${name} could reach this PC. Allow only a PC you would give your own login to.`;

const WORK_DIR = 'work';
const safeId = (id: string): string => id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export class WorkStore {
  readonly dir: string;
  #allow: Record<string, AllowRecord> | null = null;
  #peers = new Map<string, PeerWork>();

  constructor(readonly stateDir: string) {
    this.dir = inDir(inDir(stateDir, 'pcsync'), WORK_DIR);
  }

  // ---- the switch ----------------------------------------------------------------------------------------------------------------
  #loadAllow(): Record<string, AllowRecord> {
    if (this.#allow) return this.#allow;
    const out: Record<string, AllowRecord> = {};
    const [status, data] = readJsonFile(inDir(this.dir, 'allow.json'));
    if (status === 'ok' && isObj(data) && isObj(data.peers)) {
      for (const [id, raw] of Object.entries(data.peers)) {
        if (!isObj(raw)) continue;
        out[id] = {
          allow: raw.allow === true,
          name: typeof raw.name === 'string' ? raw.name.slice(0, 80) : '',
          changed: Number(raw.changed) || 0,
          trust: typeof raw.trust === 'string' ? raw.trust.slice(0, 600) : '',
        };
      }
    }
    return (this.#allow = out);
  }

  allowed(peerId: string): boolean {
    return this.#loadAllow()[peerId]?.allow === true;
  }

  allowRecord(peerId: string): AllowRecord | null {
    return this.#loadAllow()[peerId] ?? null;
  }

  setAllow(peerId: string, name: string, allow: boolean): AllowRecord {
    const all = this.#loadAllow();
    const rec: AllowRecord = { allow, name, changed: Date.now(), trust: trustText(name) };
    all[peerId] = rec;
    Deno.mkdirSync(this.dir, { recursive: true });
    saveJson(inDir(this.dir, 'allow.json'), { version: 1, peers: all }, 'work-allow-');
    return rec;
  }

  // ---- runs and outbox -------------------------------------------------------------------------------------------------------------
  peer(peerId: string): PeerWork {
    let pw = this.#peers.get(peerId);
    if (pw) return pw;
    pw = { runs: {}, outbox: [], caps: [] };
    const [status, data] = readJsonFile(inDir(this.dir, `peer-${safeId(peerId)}.json`));
    if (status === 'ok' && isObj(data)) {
      if (isObj(data.runs)) {
        for (const [id, raw] of Object.entries(data.runs).slice(0, MAX_RUNS)) {
          if (!isObj(raw) || typeof raw.state !== 'string') continue;
          pw.runs[id] = {
            run: id,
            origin: raw.origin === 'peer' ? 'peer' : 'local',
            state: raw.state.slice(0, 24),
            out: Number(raw.out) || 0,
            in: Number(raw.in) || 0,
            updated: Number(raw.updated) || 0,
          };
        }
      }
      if (Array.isArray(data.outbox)) {
        for (const raw of data.outbox.slice(0, MAX_OUTBOX)) {
          if (!isObj(raw) || typeof raw.run !== 'string' || typeof raw.op !== 'string' || !isObj(raw.data)) continue;
          pw.outbox.push({
            run: raw.run,
            seq: Number(raw.seq) || 0,
            op: raw.op,
            data: raw.data,
            created: Number(raw.created) || Date.now(),
            tries: Number(raw.tries) || 0,
            next: 0, // after a restart everything is due at once
          });
        }
      }
      if (Array.isArray(data.caps)) pw.caps = data.caps.filter((c): c is string => typeof c === 'string').slice(0, 16);
    }
    this.#peers.set(peerId, pw);
    return pw;
  }

  save(peerId: string): void {
    const pw = this.peer(peerId);
    Deno.mkdirSync(this.dir, { recursive: true });
    saveJson(inDir(this.dir, `peer-${safeId(peerId)}.json`), { version: 1, ...pw }, 'work-peer-');
  }

  outboxBytes(peerId: string): number {
    let n = 0;
    for (const m of this.peer(peerId).outbox) n += JSON.stringify(m.data).length + 100;
    return n;
  }

  /** Forget runs that finished long ago and have nothing in flight. */
  prune(peerId: string, now = Date.now()): void {
    const pw = this.peer(peerId);
    const busy = new Set(pw.outbox.map((m) => m.run));
    let changed = false;
    for (const [id, r] of Object.entries(pw.runs)) {
      if (TERMINAL.has(r.state) && !busy.has(id) && now - r.updated > RUN_KEEP_MS) {
        delete pw.runs[id];
        changed = true;
      }
    }
    if (changed) this.save(peerId);
  }

  /** A removed peer takes its runs, outbox and switch with it. */
  dropPeer(peerId: string): void {
    this.#peers.delete(peerId);
    try {
      Deno.removeSync(inDir(this.dir, `peer-${safeId(peerId)}.json`));
    } catch { /* none */ }
    const all = this.#loadAllow();
    if (peerId in all) {
      delete all[peerId];
      saveJson(inDir(this.dir, 'allow.json'), { version: 1, peers: all }, 'work-allow-');
    }
  }
}
