/**
 * The git side of handing unlanded work to the main agent (swarm/service.ts #judge and the unlanded_work tool), run natively where
 * the repository is: in the web process for a Windows or Linux project, in the distro's helper for a WSL project (`subagent.work`).
 * Read-only except `keepWork`, which only adds a branch. Nothing here touches the worktree's files or the folder.
 *
 *   workStatus  what the copy holds that main does not: the files its work changed (a snapshot of the worktree, uncommitted work
 *               included, against its start S) and whether main has that work already (landed.ts, by content).
 *   workDiff    the same work as a patch: a short stat and the start of the patch for the chat, the whole patch in a file the main
 *               agent can `git apply` in its own folder (merge by hand).
 *   keepWork    discard: the work (uncommitted included) is committed on a branch `studio/discarded/<name>` so it stays recoverable;
 *               the caller then removes the copy through the normal release.
 */
import * as wt from './worktrees.ts';
import { branchLanded } from './landed.ts';
import { porcelainPaths } from './merge.ts';
import { pyStr } from '../core/py.ts';
import { dirname } from '../platform/ospath.ts';
import { worktreeSignature } from './worktree_signature.ts';

export interface WorkSpec {
  /** The copy's worktree, the repository folder it came from, its start S (the snapshot) and its branch. */
  path: string;
  folder: string;
  start: string;
  branch: string;
  title: string;
  /** A folder for temporary files (AIB's state folder, or the helper's data folder). */
  scratchDir: string;
}

const nul = (t: string) => t.split('\0').filter(Boolean);
/** How much of a patch goes into the chat's tool answer: the rest is in the patch file. */
export const PATCH_SHOWN = 24_000;

async function snapshot<T>(spec: WorkSpec, use: (head: string) => Promise<T>): Promise<T> {
  Deno.mkdirSync(spec.scratchDir, { recursive: true });
  const scratch = Deno.makeTempDirSync({ prefix: '.unlanded-', dir: spec.scratchDir });
  try {
    return await use(await wt.snapshotCommit(spec.path, scratch));
  } finally {
    try {
      Deno.removeSync(scratch, { recursive: true });
    } catch { /* gone */ }
  }
}

/** The start to diff against: S, else the branch's merge-base with main for an old record. */
async function startOf(spec: WorkSpec): Promise<string> {
  if (spec.start) return spec.start;
  const target = await wt.mainBranch(spec.folder, '');
  const base = target ? pyStr((await wt.git(['merge-base', `refs/heads/${target}`, 'HEAD'], spec.path, { check: false })).stdout).trim() : '';
  return base || 'HEAD';
}

export interface WorkState {
  files: string[];
  landed: boolean;
  target: string;
  /** True when this answer is "not read yet" (the poll's budget was spent): files and landed are then empty, never a verdict. */
  pending?: true;
}

/**
 * Status is polled for every finished copy, and a read costs a snapshot (`git add -A` into a fresh index over the whole copy) plus a
 * status. With 22 copies of a 2.2 GB repository that saturated the distro, so the polls are bounded (owner D2, 2026-12-12):
 *   - a copy's answer is kept while its signature stays (start, branch, HEAD, index time, folder time, main's tip) and for TTL_MS at most
 *     (an in-place edit of a tracked file changes none of those);
 *   - a changed copy is read again, PER_WINDOW of them per WINDOW_MS, one at a time; the rest answer `pending` and the next poll meets them;
 *   - one asking waits WAIT_MS at most: a slower read goes on, alone, and its answer is kept for the next poll.
 * The WSL helper answers requests concurrently (rpc.ts), so a status never queues another call: what could starve it was the load of
 * many snapshots at once, which the one-at-a-time rule removes.
 */
export const statusLimits = { TTL_MS: 300_000, WINDOW_MS: 15_000, PER_WINDOW: 2, WAIT_MS: 20_000, clock: () => Date.now() };
/** Reads made, answered from the kept answer, or put off (tests read it). */
export const workStatusRuns = { computed: 0, cached: 0, deferred: 0 };
interface Kept {
  sig: string;
  at: number;
  result: WorkState;
}
const KEPT = new Map<string, Kept>();
const RUNNING = new Map<string, Promise<WorkState>>();
let windowAt = 0;
let windowUsed = 0;
/** Forget every kept answer and the window (tests). */
export function resetWorkStatus(): void {
  KEPT.clear();
  RUNNING.clear();
  windowAt = 0;
  windowUsed = 0;
  statusLimits.clock = () => Date.now();
  workStatusRuns.computed = workStatusRuns.cached = workStatusRuns.deferred = 0;
}

async function readStatus(spec: WorkSpec, target: string): Promise<WorkState> {
  const start = await startOf(spec);
  const blob = async (rev: string, f: string) => pyStr((await wt.git(['rev-parse', '-q', '--verify', `${rev}:${f}`], spec.folder, { check: false })).stdout).trim();
  const { files, same } = await snapshot(spec, async (head) => {
    const files = nul((await wt.git(['diff', '--name-only', '-z', '--no-renames', start, head], spec.path, { check: false })).stdout);
    // every file it changed is in main as the copy holds it now (merged by hand, or landed squashed): its work is in main
    let same = !!target && files.length > 0;
    for (const f of files) {
      if (!same) break;
      same = (await blob(head, f)) === (await blob(`refs/heads/${target}`, f));
    }
    return { files, same };
  });
  let landed = same;
  if (!landed && target && spec.branch) {
    const verdict = await branchLanded(spec.folder, spec.branch, target, { title: spec.title });
    landed = verdict.landed && (await porcelainPaths(spec.path)).size === 0;
  }
  return { files, landed, target };
}

/** The target branch and its tip in one cheap git call (main, else master: as wt.mainBranch picks). */
async function targetTip(folder: string): Promise<{ target: string; tip: string }> {
  const out = pyStr((await wt.git(['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/main', 'refs/heads/master'], folder, { check: false })).stdout);
  const tips = new Map(out.split('\n').map((l) => l.trim().split(' ')).filter((p) => p.length === 2).map((p) => [p[0], p[1]] as const));
  for (const name of ['main', 'master']) if (tips.has(name)) return { target: name, tip: tips.get(name)! };
  return { target: '', tip: '' };
}

export async function workStatus(spec: WorkSpec, options: { unbounded?: boolean } = {}): Promise<WorkState> {
  if (!spec.path || !wt.lexists(spec.path) || !spec.folder || !wt.lexists(spec.folder)) return { files: [], landed: false, target: '' };
  const { target, tip } = await targetTip(spec.folder);
  const sig = [spec.start, spec.branch, spec.title, tip, worktreeSignature(spec.path)].join('|');
  const kept = KEPT.get(spec.path);
  const now = statusLimits.clock();
  const sameSig = !!kept && kept.sig === sig;
  if (sameSig && now - kept!.at < statusLimits.TTL_MS) {
    workStatusRuns.cached++;
    return kept!.result;
  }
  // only a signature that still matches may be answered from an old answer: a changed copy's old "landed" must never release it
  const unread = (): WorkState => (sameSig ? kept!.result : { files: [], landed: false, target, pending: true });
  let run = RUNNING.get(spec.path);
  if (!run) {
    if (now - windowAt >= statusLimits.WINDOW_MS) {
      windowAt = now;
      windowUsed = 0;
    }
    if (!options.unbounded && (windowUsed >= statusLimits.PER_WINDOW || RUNNING.size > 0)) {
      workStatusRuns.deferred++;
      return unread();
    }
    windowUsed++;
    workStatusRuns.computed++;
    const path = spec.path;
    run = readStatus(spec, target).then((result) => {
      KEPT.set(path, { sig, at: statusLimits.clock(), result });
      return result;
    }).finally(() => RUNNING.delete(path));
    RUNNING.set(path, run);
    run.catch(() => {}); // a read nobody waits for any more: its failure is the next poll's to meet
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => timer = setTimeout(() => resolve(null), statusLimits.WAIT_MS));
  try {
    const result = await Promise.race([run, late]);
    if (result) return result;
    workStatusRuns.deferred++;
    return unread();
  } finally {
    clearTimeout(timer);
  }
}

export interface WorkDiff {
  files: string[];
  stat: string;
  /** The first PATCH_SHOWN characters of the patch. */
  patch: string;
  truncated: boolean;
  patchFile: string;
  target: string;
}

export async function workDiff(spec: WorkSpec, patchFile: string): Promise<WorkDiff> {
  const start = await startOf(spec);
  const target = await wt.mainBranch(spec.folder, '');
  return await snapshot(spec, async (head) => {
    const files = nul((await wt.git(['diff', '--name-only', '-z', '--no-renames', start, head], spec.path, { check: false })).stdout);
    const stat = pyStr((await wt.git(['diff', '--stat', '--no-renames', start, head], spec.path, { check: false })).stdout).trim();
    const raw = await wt.rawGit(['diff', '--binary', '--no-renames', start, head], spec.path);
    Deno.mkdirSync(dirname(patchFile), { recursive: true });
    Deno.writeFileSync(patchFile, raw.out);
    const text = new TextDecoder().decode(raw.out);
    return { files, stat, patch: text.slice(0, PATCH_SHOWN), truncated: text.length > PATCH_SHOWN, patchFile, target };
  });
}

/** Commit the copy's work (uncommitted included) on `studio/discarded/<name>`. Returns the branch, or throws. */
export async function keepWork(spec: WorkSpec, name: string): Promise<{ branch: string; sha: string }> {
  const branch = `studio/discarded/${name.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80)}`;
  const sha = await snapshot(spec, async (head) => {
    // the snapshot commit is S plus the work as one commit: a branch at it holds everything the copy held
    await wt.git(['branch', '-f', branch, head], spec.folder);
    return head;
  });
  return { branch, sha };
}
