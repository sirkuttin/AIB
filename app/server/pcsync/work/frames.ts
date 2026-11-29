/**
 * Work together mode, the work frame (pcsync/work/). A separate frame type on the paired link, with its own validator, so work
 * messages never share the file-sync op validator (whose ROOT_KEYS ban `cwd` and `base`) and never reach a peer that did not announce
 * `work1` in its hello (an older AIB drops the whole link on an unknown frame).
 *
 *   { t:'work', m:'msg',    run, seq, op, data }   one message of a run; `(run, seq)` is its id, seq counts 1, 2, 3 per run and direction
 *   { t:'work', m:'ack',    run, seq }             "I hold everything of this run up to seq" (cumulative)
 *   { t:'work', m:'refuse', run, seq, reason }     the receiver will not take this run (switch off, unknown run, too many runs...)
 *   { t:'work', m:'digest', runs:[{run,state,out,in}] }  what each PC has open or finished, sent while linked; mismatches are pulled
 *
 * Bytes never travel here: a message may carry a `blob` ({id,size,sha}) that the receiver downloads from /pcsync/blob/<id>.
 * Everything is bounded: a frame is one message of at most MAX_DATA bytes of JSON, a digest names at most MAX_DIGEST runs.
 */
import type { Checked } from '../frames.ts';

export const MAX_DATA = 64 * 1024;
export const MAX_DIGEST = 500;
const MAX_DEPTH = 6;
const MAX_NODES = 600;
const MAX_TEXT = 8192;

export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{5,79}$/;
export const BLOB_ID = /^[A-Za-z0-9_-]{16,64}$/;
export const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40,64}$/;
const KEY = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const STATE = /^[a-z][a-z0-9_-]{0,23}$/;
const OP = /^work\.[a-z][a-z0-9_-]{0,31}$/;
const REASONS = ['off', 'unknown_run', 'too_many', 'unsupported', 'bad'] as const;
export type RefuseReason = typeof REASONS[number];

export interface WorkMsg {
  run: string;
  seq: number;
  op: string;
  data: Record<string, unknown>;
}
export interface DigestRun {
  run: string;
  state: string;
  /** The last seq this PC sent for the run. */
  out: number;
  /** The last seq this PC took in (handled) for the run. */
  in: number;
}
export type WorkFrame =
  | ({ t: 'work'; m: 'msg' } & WorkMsg)
  | { t: 'work'; m: 'ack'; run: string; seq: number }
  | { t: 'work'; m: 'refuse'; run: string; seq: number; reason: RefuseReason }
  | { t: 'work'; m: 'digest'; runs: DigestRun[] };

const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
const whole = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const hasControl = (v: string) => [...v].some((c) => c < ' ' || c === '\u007f');
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !hasControl(v);

/** Per-op checks of `data` (null = fine, else why not). Later phases add theirs with `registerWorkOp`. */
export type OpCheck = (data: Record<string, unknown>) => string | null;
const OPS = new Map<string, OpCheck>();
export const registerWorkOp = (op: string, check: OpCheck = () => null): void => void OPS.set(op, check);
export const workOps = (): string[] => [...OPS.keys()];

/** A place chosen by the owner's record (never an absolute path): text without control characters or dot segments. */
const placeText = (v: unknown): boolean =>
  text(v, 300) && !/[\\:]/.test(v) && !v.startsWith('/') && (v === '' || v.split('/').every((s) => s !== '' && s !== '.' && s !== '..'));

const blobOk = (v: unknown): string | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'bad blob';
  const b = v as Record<string, unknown>;
  if (typeof b.id !== 'string' || !BLOB_ID.test(b.id)) return 'bad blob id';
  if (!whole(b.size, 2 ** 40) || b.size < 1) return 'bad blob size';
  if (typeof b.sha !== 'string' || !SHA256.test(b.sha)) return 'bad blob checksum';
  return null;
};

registerWorkOp('work.start', (d) => {
  if (d.kind !== 'job' && d.kind !== 'helper') return 'bad kind';
  if (typeof d.project !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(d.project)) return 'bad project';
  for (const k of ['at', 'base']) if (d[k] !== undefined && (typeof d[k] !== 'string' || !COMMIT.test(d[k] as string))) return `bad ${k}`;
  for (const k of ['where', 'cwd']) if (d[k] !== undefined && !placeText(d[k])) return `bad ${k}`;
  if (d.template !== undefined && (typeof d.template !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(d.template))) {
    return 'bad template';
  }
  if (d.tags !== undefined && (!Array.isArray(d.tags) || d.tags.length > 16 || d.tags.some((t) => !text(t, 24)))) return 'bad tags';
  if (d.blob !== undefined) return blobOk(d.blob);
  return null;
});
registerWorkOp('work.event', (d) => (text(d.kind, 24) ? (d.text === undefined || text(d.text, 4000) ? null : 'bad text') : 'bad kind'));
registerWorkOp('work.finish', (d) => {
  if (!['done', 'failed', 'stopped'].includes(d.state as string)) return 'bad state';
  if (d.at !== undefined && (typeof d.at !== 'string' || !COMMIT.test(d.at))) return 'bad at';
  return d.blob !== undefined ? blobOk(d.blob) : null;
});
registerWorkOp('work.stop', (d) => (d.reason === undefined || text(d.reason, 200) ? null : 'bad reason'));
/** "A blob is ready" (a git bundle, a job output): the receiver downloads it from the blob route. */
registerWorkOp('work.blob', (d) => {
  const why = blobOk(d);
  if (why) return why;
  return d.name === undefined || (text(d.name, 80) && !/[\\/]/.test(d.name as string)) ? null : 'bad name';
});

/** JSON-only data: bounded depth, node count, text length and key names; no prototype tricks. */
function checkData(value: unknown, depth = 0, count = { n: 0 }): string | null {
  if (++count.n > MAX_NODES) return 'data too large';
  if (value === null || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : 'bad number';
  if (typeof value === 'string') return value.length > MAX_TEXT ? 'text too long' : null;
  if (depth >= MAX_DEPTH) return 'data too deep';
  if (Array.isArray(value)) {
    for (const v of value) {
      const why = checkData(v, depth + 1, count);
      if (why) return why;
    }
    return null;
  }
  if (typeof value !== 'object') return 'bad data';
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!KEY.test(k) || k === '__proto__') return `bad key "${k.slice(0, 20)}"`;
    const why = checkData(v, depth + 1, count);
    if (why) return why;
  }
  return null;
}

/**
 * Validate one work frame. A structurally broken frame is refused (the link closes, as for any bad frame); an op this AIB does not
 * know is NOT a structural error: it parses, and the receiver answers `refuse: unsupported`, so a newer peer never drops the link.
 */
export function checkWorkFrame(f: Record<string, unknown>): Checked<WorkFrame> {
  const run = f.run;
  switch (f.m) {
    case 'msg': {
      if (typeof run !== 'string' || !RUN_ID.test(run)) return bad('bad run id');
      if (!whole(f.seq, 2 ** 31) || f.seq < 1) return bad('bad seq');
      if (typeof f.op !== 'string' || !OP.test(f.op)) return bad('bad work op');
      if (!f.data || typeof f.data !== 'object' || Array.isArray(f.data)) return bad('bad work data');
      if (JSON.stringify(f.data).length > MAX_DATA) return bad('work data too big');
      const why = checkData(f.data);
      if (why) return bad(why);
      const check = OPS.get(f.op);
      if (check) {
        const problem = check(f.data as Record<string, unknown>);
        if (problem) return bad(`${f.op}: ${problem}`);
      }
      return { ok: true, value: { t: 'work', m: 'msg', run, seq: f.seq, op: f.op, data: f.data as Record<string, unknown> } };
    }
    case 'ack':
      if (typeof run !== 'string' || !RUN_ID.test(run) || !whole(f.seq, 2 ** 31)) return bad('bad ack');
      return { ok: true, value: { t: 'work', m: 'ack', run, seq: f.seq } };
    case 'refuse':
      if (typeof run !== 'string' || !RUN_ID.test(run) || !whole(f.seq, 2 ** 31)) return bad('bad refusal');
      if (!REASONS.includes(f.reason as RefuseReason)) return bad('bad refusal reason');
      return { ok: true, value: { t: 'work', m: 'refuse', run, seq: f.seq, reason: f.reason as RefuseReason } };
    case 'digest': {
      if (!Array.isArray(f.runs) || f.runs.length > MAX_DIGEST) return bad('bad digest');
      const runs: DigestRun[] = [];
      for (const r of f.runs) {
        if (!r || typeof r !== 'object') return bad('bad digest');
        const d = r as Record<string, unknown>;
        if (typeof d.run !== 'string' || !RUN_ID.test(d.run) || typeof d.state !== 'string' || !STATE.test(d.state)) {
          return bad('bad digest');
        }
        if (!whole(d.out, 2 ** 31) || !whole(d.in, 2 ** 31)) return bad('bad digest');
        runs.push({ run: d.run, state: d.state, out: d.out, in: d.in });
      }
      return { ok: true, value: { t: 'work', m: 'digest', runs } };
    }
    default:
      return bad('bad work frame');
  }
}
