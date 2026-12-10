/**
 * The one record store for agent work (design agent-work-lifecycle, slice S5): `<state>/work-items.json` holds, in sections,
 *   items     every helper, lead (listed chat), fork and subagent entry with its jobs[], landing journal, held messages and notes
 *   handoffs  the hand-off ledger (which unlanded work was given to which chat)
 *   picks     each chat's own model / mode / effort
 *   memo      the landed-by-content verdicts (a cache)
 * and `<state>/work-history.jsonl` holds the entries that left the live file (finished subagents), one JSON line each, so Undo and a
 * resume can still find them (Registry.get looks there when the live file has no such id).
 *
 * ROLLOUT (design 4.1, owner rule: migrations are scripts he runs, never app code). Until the script `work/migrate/migrate_work_store.ts`
 * has run, `work-items.json` does not exist and AIB keeps reading AND writing the four old files exactly as before
 * (swarm-helpers.json, swarm-handoffs.json, chat-picks.json, landed-memo.json): an update never starts with an empty registry. The
 * script writes `work-items.json` with `migratedFrom`; the app switches to it only when that file is there. With neither the old nor
 * the new files (a fresh install) the store starts new. An old file that cannot be read is never replaced by an empty one: reads give
 * nothing, and writes throw StoreUnreadable until the file is looked at.
 *
 * BOUNDS NEVER REFUSE A WRITE: over 200 items or 512 KB the writer trims long lists, moves finished subagent entries (oldest first) to
 * the history file and, if it is still over, shortens the text of finished entries; it logs once a minute and writes anyway.
 */
import { writeJsonAtomic } from '../core/fs.ts';
import { isDict } from '../core/py.ts';
import { getLogger } from '../core/log.ts';
import { dumpJson, readJsonFile, sleepSync } from '../state/json.ts';
import { pathOf } from '../state/paths.ts';

const log = getLogger('work-store');

export const WORK_FILE = 'work-items.json';
export const HISTORY_FILE = 'work-history.jsonl';
export const MIGRATE_SCRIPT = 'work/migrate/migrate_work_store.ts';

export type Section = 'items' | 'handoffs' | 'picks' | 'memo';
export const SECTIONS: readonly Section[] = ['items', 'handoffs', 'picks', 'memo'];

/** The old file of each section and how it wraps the section's records. */
export const LEGACY: Record<Section, { file: string; key: string; extra: Record<string, unknown>; prefix: string }> = {
  items: { file: 'swarm-helpers.json', key: 'helpers', extra: { version: 1 }, prefix: '.swarm-helpers-' },
  handoffs: { file: 'swarm-handoffs.json', key: 'items', extra: { version: 1 }, prefix: '.swarm-handoffs-' },
  picks: { file: 'chat-picks.json', key: 'chats', extra: { version: 1 }, prefix: '.chat-picks-' },
  memo: { file: 'landed-memo.json', key: 'items', extra: { v: 1 }, prefix: '.landed-memo-' },
};

export const MAX_ITEMS = 200;
export const MAX_BYTES = 512 * 1024;
export const MAX_FILES_LISTED = 50;
/** Compaction goes below the bound (4/5 of it), so the next few writes do not compact again. */
const TARGET_ITEMS = Math.floor(MAX_ITEMS * 0.8);
const TARGET_BYTES = Math.floor(MAX_BYTES * 0.8);
export const HISTORY_ROTATE_BYTES = 5 * 1024 * 1024;

export class StoreUnreadable extends Error {}

export type StoreMode = 'new' | 'old' | 'fresh';
export interface StoreInfo {
  mode: StoreMode;
  /** Non-empty: a file of the mode could not be read; nothing is written over it. */
  problem: string;
}

export interface WorkDoc {
  version: 1;
  /** 'fresh' (a new install), or the sha-256 of the old files the migration script converted. */
  migratedFrom: string;
  migratedAt: number;
  items: Record<string, Record<string, any>>;
  handoffs: Record<string, unknown>;
  picks: Record<string, unknown>;
  memo: Record<string, unknown>;
}

const workPath = (stateDir: string) => pathOf(stateDir, WORK_FILE);
const historyPath = (stateDir: string, generation = 0) => pathOf(stateDir, generation ? HISTORY_FILE.replace('.jsonl', `.${generation}.jsonl`) : HISTORY_FILE);

function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Which files AIB reads and writes for `stateDir`, and whether one of them is unreadable. */
export function storeInfo(stateDir: string): StoreInfo {
  if (exists(workPath(stateDir))) {
    const [status, raw] = readFresh(workPath(stateDir));
    if (status === 'ok' && isDict(raw)) return { mode: 'new', problem: '' };
    return { mode: 'new', problem: `${WORK_FILE} could not be read (${status})` };
  }
  let anyOld = false;
  for (const s of SECTIONS) {
    const file = pathOf(stateDir, LEGACY[s].file);
    if (!exists(file)) continue;
    anyOld = true;
    const [status] = readFresh(file);
    if (status === 'corrupt' || status === 'busy') return { mode: 'old', problem: `${LEGACY[s].file} could not be read (${status})` };
  }
  return { mode: anyOld ? 'old' : 'fresh', problem: '' };
}

const NOTED = new Set<string>();
/** Once per state folder: the old files are still in use. Returns the line (also logged), '' when the new store is in use. */
export function storeNotice(stateDir: string): string {
  if (!stateDir) return '';
  const info = storeInfo(stateDir);
  if (info.mode !== 'old') return '';
  const line = `Run ${MIGRATE_SCRIPT} to finish the update (AIB keeps using the old files until then)`;
  if (!NOTED.has(stateDir)) {
    NOTED.add(stateDir);
    log.warning('%s', line);
  }
  return line;
}

// ---- reading -----------------------------------------------------------------------------------------------------------------------
function readFresh(path: string): [string, unknown] {
  return readJsonFile(path);
}

interface Kept {
  sig: string;
  at: number;
  value: unknown;
}
const READ = new Map<string, Kept>();
const CACHE_MS = 5000;

function sigOf(path: string): string {
  try {
    const info = Deno.statSync(path);
    return `${info.size}:${info.mtime?.getTime() ?? 0}`;
  } catch {
    return '';
  }
}

/** A parsed file, kept while its size and time stay the same (at most CACHE_MS); [status, value]. */
function readCached(path: string): [string, unknown] {
  const sig = sigOf(path);
  const kept = READ.get(path);
  if (sig && kept && kept.sig === sig && Date.now() - kept.at < CACHE_MS) return ['ok', kept.value];
  const [status, value] = readFresh(path);
  if (status === 'ok' && sig) READ.set(path, { sig, at: Date.now(), value });
  else READ.delete(path);
  return [status, value];
}

/** The records of one section, from the file the mode names. {} when there is none or it cannot be read (see storeInfo). Never throws. */
export function readSection(stateDir: string, section: Section): Record<string, any> {
  try {
    if (!stateDir) return {};
    const nw = workPath(stateDir);
    if (exists(nw)) {
      const [status, raw] = readCached(nw);
      if (status === 'ok' && isDict(raw) && isDict(raw[section])) return raw[section] as Record<string, any>;
      return {};
    }
    const legacy = LEGACY[section];
    const [status, raw] = readCached(pathOf(stateDir, legacy.file));
    if (status === 'ok' && isDict(raw) && isDict(raw[legacy.key])) return raw[legacy.key] as Record<string, any>;
    return {};
  } catch {
    return {};
  }
}

// ---- writing -----------------------------------------------------------------------------------------------------------------------
const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 5_000;

/** The cross-process lock of the new file (the web process, the agent host and the keeper can all write it): an exclusive lock file. */
function withFileLock<T>(stateDir: string, path: string, work: () => T): T {
  const lock = path + '.lock';
  const start = Date.now();
  try {
    Deno.mkdirSync(stateDir, { recursive: true });
  } catch { /* exists */ }
  for (;;) {
    try {
      const file = Deno.openSync(lock, { write: true, createNew: true });
      file.close();
      break;
    } catch (error) {
      if (!(error instanceof Deno.errors.AlreadyExists) && !(error instanceof Deno.errors.PermissionDenied)) throw error;
      try {
        if (Date.now() - (Deno.statSync(lock).mtime?.getTime() ?? Date.now()) > LOCK_STALE_MS) Deno.removeSync(lock);
      } catch { /* gone */ }
      if (Date.now() - start > LOCK_WAIT_MS) {
        try {
          Deno.removeSync(lock); // a crashed holder: its lock is not respected longer than this
        } catch { /* gone */ }
      }
      sleepSync(15);
    }
  }
  try {
    return work();
  } finally {
    try {
      Deno.removeSync(lock);
    } catch { /* gone */ }
  }
}

function emptyDoc(migratedFrom: string): WorkDoc {
  return { version: 1, migratedFrom, migratedAt: Date.now() / 1000, items: {}, handoffs: {}, picks: {}, memo: {} };
}

/**
 * Change one section in one step (synchronous, so nothing in this process can write in between; the new file also holds a lock file
 * against other processes). `change` edits the records in place or returns a replacement. Throws StoreUnreadable instead of writing
 * over a file that cannot be read. Never refuses for size (see compact).
 */
export function updateSection<T extends Record<string, any>>(stateDir: string, section: Section, change: (records: T) => T | void): T {
  if (!stateDir) throw new StoreUnreadable('no state folder');
  const nw = workPath(stateDir);
  if (exists(nw)) return withFileLock(stateDir, nw, () => writeNew(stateDir, section, change));
  const legacy = LEGACY[section];
  const file = pathOf(stateDir, legacy.file);
  if (!exists(file) && !SECTIONS.some((s) => exists(pathOf(stateDir, LEGACY[s].file)))) {
    return withFileLock(stateDir, nw, () => writeNew(stateDir, section, change)); // fresh install: the new store
  }
  // the old file, as before the store existed (never over an unreadable one)
  READ.delete(file);
  const [status, raw] = readFresh(file);
  if (status === 'corrupt' || status === 'busy') throw new StoreUnreadable(`${legacy.file} could not be read (${status}); left as it is`);
  const records = (status === 'ok' && isDict(raw) && isDict(raw[legacy.key]) ? raw[legacy.key] : {}) as T;
  const next = change(records) ?? records;
  writeJsonAtomic(file, null, { prefix: legacy.prefix, suffix: '.tmp', text: dumpJson({ ...legacy.extra, [legacy.key]: next }) });
  return next;
}

function writeNew<T extends Record<string, any>>(stateDir: string, section: Section, change: (records: T) => T | void): T {
  const path = workPath(stateDir);
  READ.delete(path);
  let doc: WorkDoc;
  if (exists(path)) {
    const [status, raw] = readFresh(path);
    if (status !== 'ok' || !isDict(raw)) throw new StoreUnreadable(`${WORK_FILE} could not be read (${status}); left as it is`);
    doc = { ...emptyDoc('fresh'), ...(raw as Partial<WorkDoc>) } as WorkDoc;
    for (const s of SECTIONS) if (!isDict(doc[s])) (doc as unknown as Record<string, unknown>)[s] = {};
  } else doc = emptyDoc('fresh');
  const records = doc[section] as T;
  const next = change(records) ?? records;
  doc[section] = next;
  if (section === 'items') for (const h of Object.values(doc.items)) if (isDict(h)) capLists(h); // a long list is a count and the first 50, always
  let text = dumpJson(doc);
  if (section === 'items' && (Object.keys(doc.items).length > MAX_ITEMS || text.length > MAX_BYTES)) {
    const moved = compact(stateDir, doc);
    if (moved) text = dumpJson(doc);
  }
  writeJsonAtomic(path, null, { prefix: '.work-items-', suffix: '.tmp', text });
  return next;
}

// ---- bounds ------------------------------------------------------------------------------------------------------------------------
let overLoggedAt = 0;

const secs = (h: Record<string, any>): number => Number(h.merge?.at ?? h.endedAt ?? h.createdAt ?? 0);

/** A finished subagent entry whose worktree is gone: it has no chat, nothing to guard, and Undo finds it in the history. */
export function movable(h: Record<string, any>): boolean {
  if (!h || typeof h !== 'object' || h.kind !== 'subagent' || h.landing || h.listed) return false;
  if (h.state !== 'merged' && h.state !== 'discarded') return false;
  if (Array.isArray(h.sub?.kept) && h.sub.kept.length) return false;
  const path = String(h.worktree?.path ?? '');
  if (!path || path.startsWith('wsl://')) return true; // a user-hook or distro worktree: nothing here to look at
  return !exists(path);
}

/** The lists a landing can make long are kept as a count and the first MAX_FILES_LISTED. */
export function capLists(h: Record<string, any>): boolean {
  let changed = false;
  const cap = (obj: Record<string, any> | undefined, key: string, count: string) => {
    if (obj && Array.isArray(obj[key]) && obj[key].length > MAX_FILES_LISTED) {
      obj[count] = obj[key].length;
      obj[key] = obj[key].slice(0, MAX_FILES_LISTED);
      changed = true;
    }
  };
  cap(h.sub, 'kept', 'keptCount');
  cap(h, 'files', 'filesCount');
  cap(h.merge, 'files', 'filesCount');
  for (const job of Array.isArray(h.jobs) ? h.jobs : []) cap(job?.merge, 'files', 'filesCount');
  return changed;
}

const clip = (text: unknown, n: number) => (typeof text === 'string' && text.length > n ? text.slice(0, n) + '…' : text);

/** Shorter text for a finished entry: delivered notes go, delivered reports and the brief are clipped (counts and facts stay). */
export function shorten(h: Record<string, any>): void {
  if (Array.isArray(h.notes)) h.notes = h.notes.filter((n: any) => !n?.delivered).concat(h.notes.filter((n: any) => n?.delivered).slice(-2).map((n: any) => ({ ...n, text: clip(n.text, 200) })));
  if (Array.isArray(h.reports)) for (const r of h.reports) if (r?.delivered) r.text = clip(r.text, 300);
  if (isDict(h.brief)) for (const k of Object.keys(h.brief)) if (typeof h.brief[k] === 'string') h.brief[k] = clip(h.brief[k], 600);
}

function appendHistory(stateDir: string, entries: Record<string, any>[]): void {
  if (!entries.length) return;
  const path = historyPath(stateDir);
  try {
    if (Deno.statSync(path).size > HISTORY_ROTATE_BYTES) {
      try {
        Deno.removeSync(historyPath(stateDir, 1));
      } catch { /* none */ }
      Deno.renameSync(path, historyPath(stateDir, 1));
    }
  } catch { /* no history yet */ }
  const at = Date.now() / 1000;
  Deno.writeTextFileSync(path, entries.map((item) => dumpJson({ at, id: item.id, item })).join('\n') + '\n', { append: true });
  HISTORY.delete(stateDir);
}

/**
 * Bring the items section under the bounds (never refuses). Mutates `doc` and returns the entries that left it (for the history file);
 * writes nothing itself, so the migration script's dry run can use it.
 */
export function compactDoc(doc: WorkDoc): Record<string, any>[] {
  const items = doc.items as Record<string, Record<string, any>>;
  for (const h of Object.values(items)) if (isDict(h)) capLists(h);
  const size = () => dumpJson(doc).length;
  const over = () => Object.keys(items).length > MAX_ITEMS || size() > MAX_BYTES;
  const out: Record<string, any>[] = [];
  if (over()) {
    const old = Object.entries(items).filter(([, h]) => movable(h)).sort((x, y) => secs(x[1]) - secs(y[1]));
    // move the oldest first, measuring as we go (the size is computed once, then reduced by each entry's own size)
    let bytes = size();
    let count = Object.keys(items).length;
    for (const [key, h] of old) {
      if (count <= TARGET_ITEMS && bytes <= TARGET_BYTES) break;
      const copy = structuredClone(h);
      shorten(copy);
      out.push(copy);
      bytes -= dumpJson(h).length + 1;
      count--;
      delete items[key];
    }
  }
  if (over()) {
    for (const h of Object.values(items)) if (isDict(h) && (h.state === 'merged' || h.state === 'discarded') && !h.landing) shorten(h);
  }
  if (over() && Date.now() - overLoggedAt > 60_000) {
    overLoggedAt = Date.now();
    log.warning('work store: %d entries, %d KB: over the bound (%d, %d KB), nothing more can move to the history yet', Object.keys(items).length, Math.round(size() / 1024), MAX_ITEMS, MAX_BYTES / 1024);
  }
  return out;
}

/** compactDoc, with the moved entries appended to the history file first. Returns how many moved. */
export function compact(stateDir: string, doc: WorkDoc): number {
  const out = compactDoc(doc);
  appendHistory(stateDir, out);
  return out.length;
}

// ---- history -----------------------------------------------------------------------------------------------------------------------
const HISTORY = new Map<string, { sig: string; at: number; byId: Map<string, Record<string, any>> }>();

/** Every entry in the history files, newest line wins. Cached by file size and time. */
export function readHistory(stateDir: string): Map<string, Record<string, any>> {
  const sig = [0, 1].map((g) => sigOf(historyPath(stateDir, g))).join('|');
  const kept = HISTORY.get(stateDir);
  if (kept && kept.sig === sig && Date.now() - kept.at < 2000) return kept.byId;
  const byId = new Map<string, Record<string, any>>();
  if (sig !== '|') {
    for (const g of [1, 0]) {
      let text = '';
      try {
        text = Deno.readTextFileSync(historyPath(stateDir, g));
      } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line) continue;
        try {
          const row = JSON.parse(line);
          if (isDict(row) && isDict(row.item) && typeof row.id === 'string') byId.set(row.id, row.item as Record<string, any>);
        } catch { /* a torn last line */ }
      }
    }
  }
  HISTORY.set(stateDir, { sig, at: Date.now(), byId });
  return byId;
}

export function historyGet(stateDir: string, id: string): Record<string, any> | null {
  return readHistory(stateDir).get(id) ?? null;
}

/** Add lines to the history (the migration script). */
export function writeHistory(stateDir: string, entries: Record<string, any>[]): void {
  appendHistory(stateDir, entries);
}

export { historyPath, workPath };
