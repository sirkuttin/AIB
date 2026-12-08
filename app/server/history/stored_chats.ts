/**
 * Closed chats from AIB's own records: every chat's history store (<state>/history/<chatId>.sqlite) says which conversation it holds
 * (provider + session), when it last moved and what was first said in it. The page lists saved chats from the Claude Code / OMP
 * transcripts only; a chat of any other agent (OpenCode, Codex, Gemini, ...) that was ended in AIB left only its store, so it vanished
 * from the list. This reads that small index data (never a scan of the whole history on a poll):
 *
 *   - one index entry per store file, read again only when the file (or its WAL) changed; at most INDEX_PER_CALL files are read in one
 *     call (the rest on the next poll), so a first list over hundreds of stores cannot stall a request
 *   - the folder comes from the store's meta (cwd and projectRoot, written whenever the chat opens its store); an older store has
 *     none, and its folder is inferred from the absolute paths its first tool calls and artifacts name, matched against the added
 *     projects (the next time that chat is opened in AIB it records its folder)
 *   - the title is the first thing said in the chat (the page shows a rename over it)
 */
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

type Json = Record<string, unknown>;
const isDict = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export const INDEX_PER_CALL = 24;
/** The tail one chat page reads: events and bytes (the newest ones; older history stays in the store). */
export const TAIL_EVENTS = 2500;
export const TAIL_BYTES = 8 * 1024 * 1024;
const PATH_EVENTS = 60;
const PATH_STRINGS = 120;

interface Entry {
  sig: string;
  chat: string;
  provider: string;
  session: string;
  cwd: string;
  projectRoot: string;
  title: string;
  created: number;
  lastTime: number;
  last: number;
  size: number;
  paths: string[];
}

const cache = new Map<string, Entry | null>();

const normal = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

function clip(text: string, n: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

/** Absolute path strings inside one parsed event (bounded). */
function collectPaths(value: unknown, out: string[], depth = 0): void {
  if (out.length >= PATH_STRINGS || depth > 7) return;
  if (typeof value === 'string') {
    if (value.length < 400 && (/^[A-Za-z]:[\\/]/.test(value) || /^\/[^/\s]/.test(value))) out.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value.slice(0, 40)) collectPaths(v, out, depth + 1);
  } else if (isDict(value)) {
    for (const v of Object.values(value).slice(0, 40)) collectPaths(v, out, depth + 1);
  }
}

function readEntry(path: string, chat: string, sig: string, size: number): Entry | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const connected = db.prepare("SELECT data FROM events WHERE kind = 'connected' AND session IS NULL ORDER BY seq DESC LIMIT 12").all() as { data: string }[];
    let provider = '';
    let session = '';
    for (const row of connected) {
      const d = (JSON.parse(row.data) as { data?: Json }).data ?? {};
      if (typeof d.provider === 'string' && typeof d.sessionId === 'string' && d.sessionId) {
        provider = d.provider;
        session = d.sessionId;
        break;
      }
    }
    // where the chat runs: kept in the store's meta since this was added; an older store has none (its folder is inferred)
    const meta = db.prepare("SELECT key, value FROM meta WHERE key IN ('cwd', 'projectRoot')").all() as { key: string; value: string }[];
    const cwd = meta.find((m) => m.key === 'cwd')?.value ?? '';
    const projectRoot = meta.find((m) => m.key === 'projectRoot')?.value ?? cwd;
    if (!provider) return null;
    const first = db.prepare("SELECT data FROM events WHERE kind = 'user' AND session IS NULL ORDER BY seq LIMIT 1").get() as { data: string } | undefined;
    if (!first) return null; // nothing was ever said: nothing to list
    const said = ((JSON.parse(first.data) as { data?: Json }).data ?? {}).text;
    const top = (db.prepare('SELECT seq AS s, time AS t FROM events ORDER BY seq DESC LIMIT 1').get() ?? { s: 0, t: 0 }) as { s: number; t: number };
    const bottom = (db.prepare('SELECT time AS t FROM events ORDER BY seq LIMIT 1').get() ?? { t: 0 }) as { t: number };
    const paths: string[] = [];
    if (!cwd) {
      const rows = db.prepare("SELECT data FROM events WHERE kind = 'artifact' OR data LIKE '%\"toolCallId\"%' ORDER BY seq LIMIT ?").all(PATH_EVENTS) as { data: string }[];
      for (const row of rows) {
        try {
          collectPaths(JSON.parse(row.data), paths);
        } catch { /* a row that is not JSON adds no path */ }
      }
    }
    return {
      sig,
      chat,
      provider,
      session,
      cwd,
      projectRoot,
      title: clip(typeof said === 'string' ? said : '', 120),
      created: Number(bottom.t) || 0,
      lastTime: Number(top.t) || 0,
      last: Number(top.s) || 0,
      size,
      paths,
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch { /* closed */ }
  }
}

/** The path inside root? (root and path as typed: Windows or Linux, any case on Windows.) */
function inside(path: string, root: string): boolean {
  const p = normal(path);
  const r = normal(root);
  return p === r || p.startsWith(r + '/');
}

/** The added project that most of a store's paths sit in ('' when none): an older store has no folder of its own. */
export function inferFolder(paths: string[], roots: string[]): string {
  const score = new Map<string, number>();
  for (const root of roots) {
    // a WSL project is a ref `wsl://<distro>/<path>`: its chats name the Linux path
    const wsl = /^wsl:\/\/[^/]+(\/.*)$/i.exec(root);
    const want = wsl ? wsl[1] : root;
    let hits = 0;
    for (const p of paths) if (inside(p, want)) hits++;
    if (hits) score.set(root, hits);
  }
  let best = '';
  let top = 0;
  for (const [root, hits] of score) {
    if (hits > top || (hits === top && root.length > best.length)) {
      best = root;
      top = hits;
    }
  }
  return best;
}

export interface StoredListOptions {
  /** The added projects' folders (a store with no folder of its own is placed in one of these). */
  roots: string[];
  /** 'provider:session' of the conversation marks (deleted ones are left out). */
  deleted: (provider: string, session: string) => boolean;
  /** Conversations the transcripts already list: 'provider:session'. */
  known: Set<string>;
}

function indexDir(dir: string): Entry[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.sqlite$/.test(n));
  } catch {
    return [];
  }
  const live = new Set<string>();
  const found: Entry[] = [];
  let read = 0;
  for (const name of names) {
    const path = join(dir, name);
    live.add(path);
    let sig = '';
    let size = 0;
    try {
      const main = statSync(path);
      size = main.size;
      let wal = '';
      try {
        const w = statSync(path + '-wal');
        wal = `${w.size}:${w.mtimeMs}`;
      } catch { /* no WAL: the store is closed */ }
      sig = `${main.size}:${main.mtimeMs}:${wal}`;
    } catch {
      continue;
    }
    let entry = cache.get(path);
    if (entry === undefined || (entry !== null && entry.sig !== sig) || (entry === null && sigOfNull.get(path) !== sig)) {
      if (read >= INDEX_PER_CALL) continue; // the rest next poll
      read++;
      entry = readEntry(path, name.slice(0, -'.sqlite'.length), sig, size);
      cache.set(path, entry);
      sigOfNull.set(path, sig);
    }
    if (entry) found.push(entry);
  }
  for (const key of [...cache.keys()]) {
    if (key.startsWith(dir) && !live.has(key)) {
      cache.delete(key);
      sigOfNull.delete(key);
    }
  }
  return found;
}
const sigOfNull = new Map<string, string>();

/** The closed chats of AIB's own records as session cards (the shape of the transcript cards), newest data first per conversation. */
export function storedSessions(dir: string, options: StoredListOptions): Json[] {
  const best = new Map<string, Entry>();
  for (const entry of indexDir(dir)) {
    const key = `${entry.provider}:${entry.session}`;
    const old = best.get(key);
    if (!old || entry.lastTime > old.lastTime) best.set(key, entry);
  }
  const out: Json[] = [];
  for (const [key, e] of best) {
    if (options.known.has(key) || options.deleted(e.provider, e.session)) continue;
    const cwd = e.cwd || inferFolder(e.paths, options.roots);
    if (!cwd) continue;
    out.push({
      provider: e.provider,
      id: e.session,
      key: `store:${key}`,
      source: 'aib',
      chat: e.chat,
      cwd,
      projectRoot: e.projectRoot || cwd,
      title: e.title,
      name: e.title,
      created: e.created,
      modified: e.lastTime,
      size: e.size,
      last: null,
      hasMessages: true,
      subagentCount: 0,
    });
  }
  return out;
}

/**
 * The newest events of one conversation's store (its own chat, not its helpers), oldest first, parsed. Read only, from a second
 * handle (WAL: safe beside the writer). `more`: older events stay in the store.
 */
export function storedTail(dir: string, provider: string, session: string): { events: Json[]; first: number; last: number; more: boolean } | null {
  let best: Entry | null = null;
  for (const entry of indexDir(dir)) {
    if (entry.provider !== provider || entry.session !== session) continue;
    if (!best || entry.lastTime > best.lastTime) best = entry;
  }
  if (!best) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(join(dir, `${best.chat}.sqlite`), { readOnly: true });
    const rows = db.prepare('SELECT seq, data, bytes FROM events WHERE session IS NULL ORDER BY seq DESC LIMIT ?').all(TAIL_EVENTS + 1) as {
      seq: number;
      data: string;
      bytes: number;
    }[];
    let more = rows.length > TAIL_EVENTS;
    const kept: typeof rows = [];
    let bytes = 0;
    for (const row of rows.slice(0, TAIL_EVENTS)) {
      bytes += row.bytes;
      if (bytes > TAIL_BYTES && kept.length) {
        more = true;
        break;
      }
      kept.push(row);
    }
    kept.reverse();
    const events: Json[] = [];
    for (const row of kept) {
      try {
        const event = JSON.parse(row.data);
        if (isDict(event)) events.push(event);
      } catch { /* a damaged row is skipped */ }
    }
    return { events, first: kept[0]?.seq ?? 0, last: kept.at(-1)?.seq ?? 0, more };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch { /* closed */ }
  }
}

/** Tests: forget what was indexed. */
export function resetStoredIndex(): void {
  cache.clear();
  sigOfNull.clear();
}
