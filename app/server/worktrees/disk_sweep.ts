/**
 * Disk bound for AIB's own leftovers (backlog "AIB ISSUE (disk, 2026-11-30)", part A). Two sweeps, both run on the hourly timer
 * (main.ts) and by the WSL helper over its own data folder:
 *
 *   worktree folders   `<state>/worktrees/<repo hash>/{sub-*, helper-*}` (and `.gem-*` / `.cx-*` chat folders holding `sub-*`): the
 *                      FOLDER goes once its work is landed or discarded; the branch stays (the unlanded-work flow and `git branch`
 *                      still find it). Kept, always: a folder an open chat works in, one a subagent record (any state; a "done" one whose work the content-based landed check finds in main is dropped with its folder, "landed under other commits") or a chat
 *                      copy record names, a helper that is not merged/discarded, one with uncommitted changes (untracked files count),
 *                      one whose changes are not in main yet, one touched in the last hour, one that is not a plain folder at its own path.
 *   chat scratch       `<state>/scratch/<connection id>`: removed when no open chat uses it and nothing in it changed for 14 days.
 *
 * Every delete goes through removeWorktreeSafe (safe_remove.ts) / unlinkLinks (every junction and link inside is unlinked first, the link only; then a
 * backup of the project's local-only files, then git's removal), and scratch folders are unlinked the same way before the recursive
 * delete, so nothing here ever follows a link into aib-shared or a project. Bounded: a capped number of removals and of folders
 * examined per pass (oldest first; a folder that was kept is not looked at again until it changes or 6 hours pass), cheap stat calls,
 * one git status per examined folder. Each removal is logged once, with its size. `dryRun` selects without deleting.
 */
import * as wt from './worktrees.ts';
import { workStatus } from './subagent_work.ts';
import { porcelainPaths, repoLock } from './merge.ts';
import { dropSubagentRecord, readSubagents } from '../subagents/service.ts';
import { removeWorktreeSafe, unlinkLinks } from './safe_remove.ts';
import { ownWorkReason } from '../subagents/own_work.ts';
import type { SubagentRecord } from '../subagents/service.ts';
import { readHelpers } from '../swarm/registry.ts';
import { logLine } from './cleanup.ts';
import { getLogger } from '../core/log.ts';
import { normcase } from '../platform/ospath.ts';
import { pathOf } from '../state/paths.ts';

const log = getLogger('disk-sweep');

export const SWEEP = {
  /** Removals per pass, per kind. */
  CAP: 10,
  /** Folders looked at (git status) per pass. */
  EXAMINE: 40,
  /** A folder touched this recently is never looked at: its agent may be starting or finishing. */
  MIN_AGE_S: 3600,
  /** A kept folder is looked at again when it changed, or after this long. */
  RECHECK_MS: 6 * 3600 * 1000,
  SCRATCH_DAYS: 14,
};

const NAME = /^(sub|helper)-[\w.-]+$/;
const CHAT_FOLDER = /^\.(gem|cx)-[A-Za-z0-9_-]{1,64}$/;

export interface Found {
  path: string;
  /** Repository folder the worktree belongs to ('' for scratch). */
  main: string;
  why: string;
  bytes: number;
}
export interface Kept {
  path: string;
  why: string;
}
export interface SweepResult {
  removed: Found[];
  /** Selected but not removed (dry run, or the cap was reached). */
  would: Found[];
  kept: Kept[];
  examined: number;
}

export interface SweepOptions {
  now?: () => number;
  /** Folders (worktree paths, chat cwds) open chats work in now. */
  live?: Iterable<string>;
  /** Connection ids of the open chats (their scratch folders stay). */
  liveChats?: Iterable<string>;
  dryRun?: boolean;
  cap?: number;
  examine?: number;
}

const checked = new Map<string, { mtime: number; at: number; why: string }>();

const norm = (p: string) => normcase(wt.norm(p));

function mtimeOf(path: string): number {
  try {
    return Deno.lstatSync(path).mtime?.getTime() ?? 0;
  } catch {
    return 0;
  }
}

/** Disk use by file sizes, never following a link; bounded by entries. */
export function sizeOfTree(path: string, limit = 300_000): number {
  let n = 0, total = 0;
  const walk = (dir: string) => {
    let entries: Deno.DirEntry[];
    try {
      entries = [...Deno.readDirSync(dir)];
    } catch {
      return;
    }
    for (const e of entries) {
      if (++n > limit) return;
      const full = pathOf(dir, e.name);
      try {
        const st = Deno.lstatSync(full);
        if (st.isSymlink) continue;
        if (st.isDirectory) walk(full);
        else total += st.size;
      } catch { /* gone */ }
    }
  };
  walk(path);
  return total;
}

const mb = (b: number) => (b / 1048576).toFixed(1) + ' MB';

/** The repository folder a worktree's `.git` file points at ('' when it is not a linked worktree). */
export function mainOf(path: string): string {
  try {
    const text = Deno.readTextFileSync(pathOf(path, '.git'));
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
    if (!m) return '';
    const dir = m[1].replace(/\\/g, '/');
    const at = dir.lastIndexOf('/.git/worktrees/');
    return at > 0 ? wt.fsPath(dir.slice(0, at)) : '';
  } catch {
    return '';
  }
}

/** Plain folder (not a link) at its own real path, directly where AIB puts worktrees. */
function plainFolder(path: string): boolean {
  try {
    const st = Deno.lstatSync(path);
    if (!st.isDirectory || st.isSymlink) return false;
    return normcase(Deno.realPathSync(path)) === normcase(wt.fsPath(path));
  } catch {
    return false;
  }
}

function candidates(root: string): string[] {
  const out: string[] = [];
  const names = (dir: string) => {
    try {
      return [...Deno.readDirSync(dir)].filter((e) => e.isDirectory && !e.isSymlink).map((e) => e.name);
    } catch {
      return [];
    }
  };
  for (const hash of names(root)) {
    if (hash.startsWith('.')) continue;
    const dir = pathOf(root, hash);
    for (const name of names(dir)) {
      if (NAME.test(name)) out.push(pathOf(dir, name));
      else if (CHAT_FOLDER.test(name)) for (const sub of names(pathOf(dir, name))) if (/^sub-[\w.-]+$/.test(sub)) out.push(pathOf(dir, name, sub));
    }
  }
  return out;
}

/**
 * Discarded work (subagent_work.ts keepWork): the folder, uncommitted files included, is exactly what a `studio/discarded/*` branch holds
 * (the tree of a snapshot of the folder now equals that branch's tree), so nothing is lost by removing the folder.
 */
async function keptAsDiscarded(path: string, main: string, tmp: string): Promise<boolean> {
  const refs = (await wt.git(['for-each-ref', '--format=%(objectname)', 'refs/heads/studio/discarded/'], main, { check: false })).stdout
    .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!refs.length) return false;
  Deno.mkdirSync(tmp, { recursive: true });
  const scratch = Deno.makeTempDirSync({ prefix: '.discarded-', dir: tmp });
  try {
    const head = await wt.snapshotCommit(path, scratch);
    const tree = (await wt.git(['rev-parse', `${head}^{tree}`], path, { check: false })).stdout.trim();
    if (!tree) return false;
    for (const sha of refs) {
      if ((await wt.git(['rev-parse', `${sha}^{tree}`], main, { check: false })).stdout.trim() === tree) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    try {
      Deno.removeSync(scratch, { recursive: true });
    } catch { /* gone */ }
  }
}

async function judge(
  path: string,
  o: { tmp: string; live: Set<string>; held: Map<string, string>; done: Map<string, SubagentRecord>; helpers: Map<string, string>; now: number },
): Promise<{ ok: true; main: string; why: string; record?: string } | { ok: false; why: string }> {
  const key = norm(path);
  if (o.live.has(key)) return { ok: false, why: 'an open chat works there' };
  const held = o.held.get(key);
  const rec = o.done.get(key);
  if (held && !rec) return { ok: false, why: held };
  const helper = o.helpers.get(key);
  if (helper !== undefined && helper !== 'merged' && helper !== 'discarded') return { ok: false, why: `helper is ${helper}` };
  if (o.now - mtimeOf(path) < SWEEP.MIN_AGE_S * 1000) return { ok: false, why: 'touched in the last hour' };
  if (!plainFolder(path)) return { ok: false, why: 'not a plain folder at its own path' };
  const main = mainOf(path);
  if (!main || !wt.lexists(main)) return { ok: false, why: 'not a linked git worktree' };
  if (await keptAsDiscarded(path, main, o.tmp)) return { ok: true, main, why: 'discarded (work kept on its studio/discarded branch)' };
  try {
    if ((await porcelainPaths(path)).size) return { ok: false, why: 'uncommitted changes' };
  } catch {
    return { ok: false, why: 'git status failed' };
  }
  if (helper) return { ok: true, main, why: `helper ${helper}` };
  const head = (await wt.git(['symbolic-ref', '-q', '--short', 'HEAD'], path, { check: false })).stdout.trim();
  if (!head) return { ok: false, why: 'no branch' };
  const status = await workStatus({ path, folder: main, start: '', branch: head, title: '', scratchDir: o.tmp }, { unbounded: true }); // the pass has its own cap
  if (status.pending) return { ok: false, why: 'its status is not read yet' }; // the poll's budget was spent: the next pass reads it
  if (rec) { // a "done" record whose landing never marked it: the content-based landed check says it is in main
    if (ownWorkReason(rec)) return { ok: false, why: held ?? 'subagent record (done)' };
    if (status.files.length === 0 || status.landed) return { ok: true, main, why: 'landed under other commits', record: rec.id };
    return { ok: false, why: held ?? 'subagent record (done)' };
  }
  if (status.files.length === 0) return { ok: true, main, why: 'no changes' };
  if (status.landed) return { ok: true, main, why: 'landed' };
  return { ok: false, why: 'work not in main yet' };
}

/** Remove one worktree folder (the branch stays). True when it is gone. */
async function removeFolder(path: string, main: string): Promise<boolean> {
  return (await removeWorktreeSafe(path, main)).removed; // links first (re-checked), backup, plain delete, prune; in use: the next pass
}

export async function sweepWorktreeFolders(stateDir: string, options: SweepOptions = {}): Promise<SweepResult> {
  const now = (options.now ?? Date.now)();
  const result: SweepResult = { removed: [], would: [], kept: [], examined: 0 };
  const root = pathOf(stateDir, 'worktrees');
  const live = new Set([...(options.live ?? [])].map(norm));
  const held = new Map<string, string>();
  const finished = new Map<string, SubagentRecord>();
  for (const r of Object.values(readSubagents(stateDir))) {
    if (!r?.path) continue;
    held.set(norm(String(r.path)), `subagent record (${r.state})`);
    // only AIB's own finished subagent: never a user-hook, WSL mirror, adopted or Antigravity one
    if (r.state === 'done' && !r.userHook && !r.wsl && !r.adopted && !r.agy) finished.set(norm(String(r.path)), r);
  }
  const registry = new wt.Registry(stateDir);
  for (const r of Object.values(registry.all())) if (r?.path) held.set(norm(String(r.path)), 'chat copy record');
  const helpers = new Map<string, string>();
  for (const h of Object.values(readHelpers(stateDir))) if (h?.worktree?.path) helpers.set(norm(String(h.worktree.path)), String(h.state));

  const all = candidates(root).map((p) => ({ p, m: mtimeOf(p) })).sort((a, b) => a.m - b.m);
  const cap = options.cap ?? SWEEP.CAP;
  const room = options.examine ?? SWEEP.EXAMINE;
  for (const { p, m } of all) {
    if (result.removed.length >= cap || result.examined >= room) break;
    const memo = checked.get(p);
    if (!options.dryRun && memo && memo.mtime === m && now - memo.at < SWEEP.RECHECK_MS) continue;
    result.examined++;
    const verdict = await judge(p, { tmp: pathOf(stateDir, 'disk-sweep-tmp'), live, held, done: finished, helpers, now });
    if (!verdict.ok) {
      if (!options.dryRun) checked.set(p, { mtime: m, at: now, why: verdict.why });
      result.kept.push({ path: p, why: verdict.why });
      continue;
    }
    const found: Found = { path: p, main: verdict.main, why: verdict.why, bytes: sizeOfTree(p) };
    if (options.dryRun) {
      result.would.push(found);
      continue;
    }
    const done = await repoLock(verdict.main).run(async () => {
      // again under the lock: nothing may have changed since the check
      try {
        const discarded = verdict.why.startsWith('discarded');
        if (discarded ? !(await keptAsDiscarded(p, verdict.main, pathOf(stateDir, 'disk-sweep-tmp'))) : (await porcelainPaths(p)).size) return false;
      } catch {
        return false;
      }
      const gone = await removeFolder(p, verdict.main);
      if (gone && verdict.record) dropSubagentRecord(stateDir, verdict.record, 'done'); // the record is merged: it goes like a landed one (branch kept)
      return gone;
    });
    if (done) {
      checked.delete(p);
      result.removed.push(found);
      logLine(stateDir, `disk sweep: removed worktree folder ${p} (${mb(found.bytes)}; ${found.why}; branch kept)`);
    } else result.kept.push({ path: p, why: 'in use or changed' });
  }
  return result;
}

/** The scratch folder's newest change: itself and its direct entries (cheap). */
function touchedAt(dir: string): number {
  let newest = mtimeOf(dir);
  try {
    for (const e of Deno.readDirSync(dir)) if (!e.isSymlink) newest = Math.max(newest, mtimeOf(pathOf(dir, e.name)));
  } catch { /* gone */ }
  return newest;
}

export function sweepScratch(stateDir: string, options: SweepOptions = {}): SweepResult {
  const now = (options.now ?? Date.now)();
  const result: SweepResult = { removed: [], would: [], kept: [], examined: 0 };
  const root = pathOf(stateDir, 'scratch');
  const open = new Set([...(options.liveChats ?? [])].map((c) => String(c).replace(/[^A-Za-z0-9_-]/g, '_')));
  let names: string[] = [];
  try {
    names = [...Deno.readDirSync(root)].filter((e) => e.isDirectory && !e.isSymlink && /^[A-Za-z0-9_-]+$/.test(e.name)).map((e) => e.name);
  } catch {
    return result;
  }
  const cap = (options.cap ?? SWEEP.CAP) * 2;
  const dated = names.map((n) => ({ n, t: touchedAt(pathOf(root, n)) })).sort((a, b) => a.t - b.t);
  for (const { n, t } of dated) {
    if (result.removed.length >= cap) break;
    const dir = pathOf(root, n);
    result.examined++;
    if (open.has(n)) {
      result.kept.push({ path: dir, why: 'chat is open' });
      continue;
    }
    if (now - t < SWEEP.SCRATCH_DAYS * 86_400_000) {
      result.kept.push({ path: dir, why: 'changed in the last 14 days' });
      continue;
    }
    const found: Found = { path: dir, main: '', why: 'untouched 14 days, chat not open', bytes: sizeOfTree(dir) };
    if (options.dryRun) {
      result.would.push(found);
      continue;
    }
    try {
      unlinkLinks(dir); // the links only, before anything is deleted
      Deno.removeSync(dir, { recursive: true });
    } catch (error) {
      result.kept.push({ path: dir, why: error instanceof Error ? error.message : 'in use' });
      continue;
    }
    result.removed.push(found);
    logLine(stateDir, `disk sweep: removed scratch folder ${dir} (${mb(found.bytes)}; ${found.why})`);
  }
  return result;
}

/** Both sweeps; never throws. */
export async function diskSweep(stateDir: string, options: SweepOptions = {}): Promise<{ worktrees: SweepResult; scratch: SweepResult }> {
  const empty = (): SweepResult => ({ removed: [], would: [], kept: [], examined: 0 });
  let worktrees = empty(), scratch = empty();
  try {
    worktrees = await sweepWorktreeFolders(stateDir, options);
  } catch (error) {
    log.exception(error, 'Sweeping worktree folders failed');
  }
  try {
    scratch = sweepScratch(stateDir, options);
  } catch (error) {
    log.exception(error, 'Sweeping scratch folders failed');
  }
  return { worktrees, scratch };
}

/** The hourly timer (first run a few minutes after start, so the take-over is done); `stop()` ends it. */
export function startDiskSweep(
  stateDir: string,
  open: () => Promise<{ live: string[]; liveChats: string[] }>,
  options: { everyMs?: number; firstMs?: number } = {},
): { runOnce(): Promise<void>; stop(): void } {
  let running: Promise<void> | null = null;
  const runOnce = (): Promise<void> => {
    running ??= (async () => {
      try {
        const now = await open().catch(() => null);
        if (!now) return; // chats unknown: nothing is removed
        await diskSweep(stateDir, now);
      } finally {
        running = null;
      }
    })();
    return running;
  };
  const timers: number[] = [];
  const first = setTimeout(() => {
    void runOnce();
    const t = setInterval(() => void runOnce(), options.everyMs ?? 3600_000);
    Deno.unrefTimer(t as unknown as number);
    timers.push(t as unknown as number);
  }, options.firstMs ?? 3 * 60_000);
  Deno.unrefTimer(first as unknown as number);
  timers.push(first as unknown as number);
  return {
    runOnce,
    stop() {
      for (const t of timers.splice(0)) {
        clearTimeout(t);
        clearInterval(t);
      }
    },
  };
}
