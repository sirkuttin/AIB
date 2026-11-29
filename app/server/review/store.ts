/**
 * The Review store and the aib-shared budget (work together mode phase P1a; aib-shared/designs/work-together/design.md section 5).
 *
 * aib-shared/ (a project's folder shared by every agent, never committed, linked into every builder worktree, synced between PCs)
 * grew to 4.9 GB in one project, nearly all of it review pictures and videos agents saved for the owner. So:
 *   - the Review store is a folder per project OUTSIDE the project (`<AIB state>/review/<id>`; a WSL project: the distro's
 *     `~/.local/share/aib/review/<id>`), never synced, never linked into worktrees. Agents are told its path (AIB_REVIEW).
 *   - aib-shared has a size budget (default 500 MB). `measure` is a bounded walk (entries and time capped); the caller caches it.
 *   - `plan` lists what a "Move to Review" would move (media, and big non-text files; oldest first); `move` does it after the owner
 *     approves, keeping relative paths and writing a journal; `undo` puts a move back (offered for 30 days). Nothing is ever deleted:
 *     a cross-drive move deletes the original only after the copy's size and hash match.
 *
 * Everything here works on real paths of the machine it runs on (Windows AIB, or the WSL helper with Linux paths), so a WSL
 * project's move happens inside its distro and never crosses the Windows boundary.
 */
import { createHash } from 'node:crypto';
import * as osp from '../platform/ospath.ts';

export const DEFAULT_BUDGET_MB = 500;
/** The walk of `measure`: at most this many entries and this long (a result over either is a lower bound, `truncated`). */
export const MEASURE_MAX_ENTRIES = 20_000;
export const MEASURE_MAX_MS = 2_000;
/** The walk of `plan` (asked for by the owner, never polled). */
export const PLAN_MAX_ENTRIES = 500_000;
export const PLAN_MAX_MS = 30_000;
/** Files changed more recently than this stay (an agent may be writing them now). */
export const RECENT_MS = 24 * 3600 * 1000;
/** A non-text file this big is offered too. */
export const BIG_BYTES = 50 * 1024 * 1024;
/** How long Move back is offered. */
export const UNDO_DAYS = 30;
/** The entries a plan answers by name (the rest are counted). */
export const PLAN_LIST = 40;

const MEDIA = /\.(png|jpe?g|webp|gif|bmp|tiff?|mp4|webm|mov|mkv|avi|m4v)$/i;
/** Never moved, whatever their size or place: notes, briefs, data, code and pages. */
const KEEP = /\.(md|markdown|txt|json|jsonl|ya?ml|toml|csv|tsv|xml|sql|log|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rs|go|cs|java|sh|ps1|ini|cfg|lock)$/i;

export type Reason = 'media' | 'big';
export interface Entry {
  rel: string;
  size: number;
  mtimeMs: number;
  reason: Reason;
}

export interface Measure {
  bytes: number;
  files: number;
  truncated: boolean;
  /** When the walk ran. */
  at: number;
}

/** Each real file under `dir`: relative path with '/', size, mtime. Links are never followed. Stops at the caps (returns false). */
async function walk(dir: string, caps: { entries: number; ms: number }, each: (rel: string, size: number, mtimeMs: number) => void): Promise<boolean> {
  const end = Date.now() + caps.ms;
  let seen = 0;
  const stack: string[] = [''];
  while (stack.length) {
    const rel = stack.pop()!;
    try {
      for await (const e of Deno.readDir(rel ? osp.join(dir, ...rel.split('/')) : dir)) {
        if (++seen > caps.entries || (seen % 128 === 0 && Date.now() > end)) return false;
        if (e.isSymlink) continue;
        const child = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory) {
          stack.push(child);
          continue;
        }
        if (!e.isFile) continue;
        try {
          const st = await Deno.stat(osp.join(dir, ...child.split('/')));
          each(child, st.size, st.mtime ? st.mtime.getTime() : 0);
        } catch { /* gone while walking */ }
      }
    } catch { /* an unreadable folder is skipped */ }
  }
  return true;
}

/** The size of a folder by a bounded walk (a missing folder is 0 bytes). */
export async function measure(dir: string, caps = { entries: MEASURE_MAX_ENTRIES, ms: MEASURE_MAX_MS }): Promise<Measure> {
  let bytes = 0, files = 0;
  const complete = await walk(dir, caps, (_rel, size) => {
    bytes += size;
    files++;
  });
  return { bytes, files, truncated: !complete, at: Date.now() };
}

/** Folders and files starting with '.' (sync bins, conflict bookkeeping) are never offered. */
const hidden = (rel: string) => rel.split('/').some((p) => p.startsWith('.'));

export interface Plan {
  moves: number;
  moveBytes: number;
  stays: number;
  stayBytes: number;
  truncated: boolean;
  /** Counts and bytes by file type ('png', 'mp4', ...) of what would move. */
  byType: Record<string, { files: number; bytes: number }>;
  /** By top folder of aib-shared ('review', 'designs', '' for files at the top), what would move. */
  byFolder: Record<string, { files: number; bytes: number }>;
  /** The oldest PLAN_LIST of what would move. */
  oldest: Entry[];
}

/** What a move would take (every entry, oldest first) and the totals. */
export async function entries(dir: string, now = Date.now(), caps = { entries: PLAN_MAX_ENTRIES, ms: PLAN_MAX_MS }): Promise<{ list: Entry[]; plan: Plan }> {
  const list: Entry[] = [];
  const plan: Plan = { moves: 0, moveBytes: 0, stays: 0, stayBytes: 0, truncated: false, byType: {}, byFolder: {}, oldest: [] };
  const complete = await walk(dir, caps, (rel, size, mtimeMs) => {
    let reason: Reason | null = null;
    if (!hidden(rel) && now - mtimeMs >= RECENT_MS) {
      if (MEDIA.test(rel)) reason = 'media';
      else if (size >= BIG_BYTES && !KEEP.test(rel)) reason = 'big';
    }
    if (!reason) {
      plan.stays++;
      plan.stayBytes += size;
      return;
    }
    list.push({ rel, size, mtimeMs, reason });
    plan.moves++;
    plan.moveBytes += size;
    const ext = (/\.([^./]+)$/.exec(rel)?.[1] ?? 'other').toLowerCase();
    const t = plan.byType[ext] ??= { files: 0, bytes: 0 };
    t.files++;
    t.bytes += size;
    const top = rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : '';
    const f = plan.byFolder[top] ??= { files: 0, bytes: 0 };
    f.files++;
    f.bytes += size;
  });
  plan.truncated = !complete;
  list.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.rel < b.rel ? -1 : 1));
  plan.oldest = list.slice(0, PLAN_LIST);
  return { list, plan };
}

// ---- the move ------------------------------------------------------------------------------------------------------------------

export interface Journal {
  id: string;
  /** The folder inside the Review store the files went to ('aib-shared-2026-11-28'). */
  folder: string;
  at: number;
  state: 'moving' | 'done' | 'undone';
  files: number;
  bytes: number;
  items: { rel: string; size: number }[];
  /** Files that were not put back by undo, with why. */
  skipped?: { rel: string; why: string }[];
}

const journalDir = (review: string) => osp.join(review, '_moves');
const journalPath = (review: string, id: string) => osp.join(journalDir(review), id + '.json');

function writeJournal(review: string, j: Journal): void {
  Deno.mkdirSync(journalDir(review), { recursive: true });
  const path = journalPath(review, j.id);
  const tmp = path + '.tmp';
  Deno.writeTextFileSync(tmp, JSON.stringify(j));
  Deno.renameSync(tmp, path);
}

export function readJournals(review: string): Journal[] {
  const out: Journal[] = [];
  try {
    for (const e of Deno.readDirSync(journalDir(review))) {
      if (!e.isFile || !e.name.endsWith('.json')) continue;
      try {
        const j = JSON.parse(Deno.readTextFileSync(osp.join(journalDir(review), e.name))) as Journal;
        if (j && typeof j.id === 'string' && Array.isArray(j.items)) out.push(j);
      } catch { /* unreadable: ignored */ }
    }
  } catch { /* no journals */ }
  return out.sort((a, b) => b.at - a.at);
}

async function sha(path: string): Promise<string> {
  const h = createHash('sha256');
  const file = await Deno.open(path, { read: true });
  try {
    const buf = new Uint8Array(1 << 20);
    for (;;) {
      const n = await file.read(buf);
      if (!n) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    file.close();
  }
  return h.digest('hex');
}

const exists = async (p: string) => {
  try {
    await Deno.lstat(p);
    return true;
  } catch {
    return false;
  }
};

/**
 * Moves one file from `from` to `to`, never deleting anything before it is safely at `to`: a rename where the folders share a
 * drive, else a copy whose size and hash are checked before the original goes. Returns 'moved', 'there' (already moved) or a
 * refusal text. Idempotent, so a move that stopped half way continues.
 */
export async function moveFile(from: string, to: string): Promise<'moved' | 'there' | string> {
  const src = await exists(from), dst = await exists(to);
  if (!src && dst) return 'there';
  if (!src) return 'The file is gone';
  await Deno.mkdir(osp.dirname(to), { recursive: true });
  if (dst) { // both: a copy that was made but whose original was not yet removed, or a different file
    if ((await Deno.stat(from)).size === (await Deno.stat(to)).size && await sha(from) === await sha(to)) {
      await Deno.remove(from);
      return 'moved';
    }
    return 'A different file is already there';
  }
  try {
    await Deno.rename(from, to);
    return 'moved';
  } catch { /* another drive: copy below */ }
  const part = to + '.aib-part';
  try {
    await Deno.copyFile(from, part);
    if ((await Deno.stat(part)).size !== (await Deno.stat(from)).size || await sha(part) !== await sha(from)) {
      await Deno.remove(part);
      return 'The copy did not match';
    }
    await Deno.rename(part, to);
    await Deno.remove(from);
    return 'moved';
  } catch (error) {
    try {
      await Deno.remove(part);
    } catch { /* none */ }
    return error instanceof Error ? error.message : String(error);
  }
}

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

export interface MoveResult {
  id: string;
  folder: string;
  moved: number;
  bytes: number;
  failed: { rel: string; why: string }[];
}

/**
 * Moves what `plan` would move from `shared` into `review/<folder>/`, keeping relative paths. The list is recomputed here (the
 * owner approved the preview; a file that changed since stays). A journal in the Review store lists every file first, so a crash
 * continues: calling it again finishes an unfinished move before starting a new one.
 */
export async function move(shared: string, review: string, now = Date.now(), id = crypto.randomUUID().slice(0, 8)): Promise<MoveResult> {
  const open = readJournals(review).find((j) => j.state === 'moving');
  let j: Journal;
  if (open) j = open;
  else {
    const { list } = await entries(shared, now);
    if (!list.length) return { id: '', folder: '', moved: 0, bytes: 0, failed: [] }; // nothing to move: no journal
    const folder = await uniqueFolder(review, `aib-shared-${dayOf(now)}`);
    j = {
      id,
      folder,
      at: now,
      state: 'moving',
      files: list.length,
      bytes: list.reduce((a, e) => a + e.size, 0),
      items: list.map((e) => ({ rel: e.rel, size: e.size })),
    };
    writeJournal(review, j);
  }
  const failed: { rel: string; why: string }[] = [];
  let moved = 0, bytes = 0;
  for (const item of j.items) {
    const from = osp.join(shared, ...item.rel.split('/'));
    const to = osp.join(review, j.folder, ...item.rel.split('/'));
    const r = await moveFile(from, to);
    if (r === 'moved' || r === 'there') {
      moved++;
      bytes += item.size;
    } else failed.push({ rel: item.rel, why: r });
  }
  j.state = 'done';
  j.skipped = failed.length ? failed : undefined;
  writeJournal(review, j);
  return { id: j.id, folder: j.folder, moved, bytes, failed };
}

async function uniqueFolder(review: string, base: string): Promise<string> {
  let name = base;
  for (let n = 2; await exists(osp.join(review, name)); n++) name = `${base}-${n}`;
  return name;
}

/** The moves that can still be put back (done, not undone, newer than UNDO_DAYS). */
export function undoable(review: string, now = Date.now()): Journal[] {
  return readJournals(review).filter((j) => j.state === 'done' && now - j.at < UNDO_DAYS * 24 * 3600 * 1000);
}

export interface UndoResult {
  restored: number;
  bytes: number;
  skipped: { rel: string; why: string }[];
}

/** Puts every file of move `id` back where it was. A file whose place has a different file now stays in the Review store. */
export async function undo(shared: string, review: string, id: string, now = Date.now()): Promise<UndoResult> {
  const j = undoable(review, now).find((x) => x.id === id);
  if (!j) throw new Error('That move cannot be put back any more');
  const skipped: { rel: string; why: string }[] = [];
  let restored = 0, bytes = 0;
  for (const item of j.items) {
    const from = osp.join(review, j.folder, ...item.rel.split('/'));
    const to = osp.join(shared, ...item.rel.split('/'));
    if (!await exists(from) && await exists(to)) { // already back
      restored++;
      bytes += item.size;
      continue;
    }
    if (await exists(to) && await exists(from)) {
      skipped.push({ rel: item.rel, why: 'A file is already there' });
      continue;
    }
    const r = await moveFile(from, to);
    if (r === 'moved' || r === 'there') {
      restored++;
      bytes += item.size;
    } else skipped.push({ rel: item.rel, why: r });
  }
  await pruneEmpty(osp.join(review, j.folder));
  j.state = 'undone';
  j.skipped = skipped.length ? skipped : undefined;
  writeJournal(review, j);
  return { restored, bytes, skipped };
}

/** Removes the empty folders under `dir` (and `dir`), never a file. */
async function pruneEmpty(dir: string): Promise<boolean> {
  let empty = true;
  try {
    for await (const e of Deno.readDir(dir)) {
      if (e.isDirectory && !e.isSymlink && await pruneEmpty(osp.join(dir, e.name))) continue;
      empty = false;
    }
    if (empty) await Deno.remove(dir);
  } catch {
    return false;
  }
  return empty;
}
