/**
 * The Review store and the aib-shared budget, AIB's side (review/store.ts does the file work; a WSL project's runs in its distro's
 * helper, `review.*`, so a move never crosses the Windows boundary).
 *   reviewDirOf    the project's Review folder (made): what agents are told as $AIB_REVIEW
 *   reviewState    aib-shared's size against the budget, from a cached bounded walk (never on a hot poll path: at most every
 *                  `settings.RECHECK_MS`; a stale answer is returned at once and rechecked in the background), and the moves
 *                  that can be put back
 *   reviewPlan     what Move to Review would move (the owner's preview; nothing changes)
 *   reviewMove / reviewUndo
 *   budgetMb / setBudgetMb   the per-project budget (default 500 MB) in `<state>/review-settings.json`
 */
import { projectKey } from '../artifacts/project_list.ts';
import * as osp from '../platform/ospath.ts';
import { hostWhenReady, peekState, peekWslHost, wslLoc } from '../wsl/access.ts';
import type { ReviewMoveInfo } from '../wsl/contract.ts';
import { reviewId } from './ids.ts';
import * as store from './store.ts';

/** Timings (a test makes them short). */
export const settings = { RECHECK_MS: 10 * 60_000 };

const MOVE_TIMEOUT_MS = 6 * 3600 * 1000;

export interface ReviewState {
  dir: string;
  bytes: number;
  files: number;
  /** The walk stopped at its caps: `bytes` is at least this much. */
  truncated: boolean;
  budgetMb: number;
  over: boolean;
  checkedAt: number;
  moves: ReviewMoveInfo[];
}

// ---- the budget setting --------------------------------------------------------------------------------------------------------

interface BudgetFile {
  defaultMb?: number;
  projects?: Record<string, number>;
}
const budgetPath = (stateDir: string) => osp.join(stateDir, 'review-settings.json');

function readBudgets(stateDir: string): BudgetFile {
  try {
    const v = JSON.parse(Deno.readTextFileSync(budgetPath(stateDir)));
    return v && typeof v === 'object' ? v as BudgetFile : {};
  } catch {
    return {};
  }
}

const sane = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 10_000_000;

export function budgetMb(stateDir: string, project: string): number {
  const f = readBudgets(stateDir);
  const own = f.projects && Object.hasOwn(f.projects, projectKey(project)) ? f.projects[projectKey(project)] : undefined;
  return sane(own) ? own : sane(f.defaultMb) ? f.defaultMb : store.DEFAULT_BUDGET_MB;
}

/** Sets this project's budget in MB (null: back to the default). */
export function setBudgetMb(stateDir: string, project: string, mb: number | null): void {
  const f = readBudgets(stateDir);
  const projects = { ...(f.projects ?? {}) };
  if (mb === null) delete projects[projectKey(project)];
  else if (!sane(mb)) throw new RangeError('The budget is a number of MB');
  else projects[projectKey(project)] = Math.round(mb);
  Deno.mkdirSync(stateDir, { recursive: true });
  const tmp = budgetPath(stateDir) + '.tmp';
  Deno.writeTextFileSync(tmp, JSON.stringify({ ...f, projects }));
  Deno.renameSync(tmp, budgetPath(stateDir));
  cache.delete(projectKey(project));
}

// ---- where -----------------------------------------------------------------------------------------------------------------------

/** A Windows project's Review folder: `<state>/review/<id>`, outside the project and never synced or linked. */
export function localReviewDir(stateDir: string, project: string): string {
  return osp.join(stateDir, 'review', reviewId(projectKey(project)));
}

/** The folder agents are told ($AIB_REVIEW) and the pages list: a Linux path for a WSL project. Made. */
export async function reviewDirOf(stateDir: string, project: string): Promise<string> {
  const wsl = wslLoc(project);
  if (wsl) return (await (await hostWhenReady(wsl.distro)).call('review.root', { project: wsl.linuxPath })).dir;
  const dir = localReviewDir(stateDir, project);
  Deno.mkdirSync(dir, { recursive: true });
  return dir;
}

const sharedOf = (project: string) => osp.join(project, 'aib-shared');

// ---- the state (cached) ---------------------------------------------------------------------------------------------------------

const cache = new Map<string, { at: number; state: ReviewState; refreshing?: Promise<unknown> }>();

async function compute(stateDir: string, project: string): Promise<ReviewState> {
  const mb = budgetMb(stateDir, project);
  const wsl = wslLoc(project);
  let dir: string, m: { bytes: number; files: number; truncated: boolean; at: number }, moves: ReviewMoveInfo[];
  if (wsl) {
    const host = peekWslHost(wsl.distro); // the size is looked at only while the distro runs: a check never starts it
    if (!host || peekState(host) !== 'ready') throw new Error(`${wsl.distro} is not running`);
    const a = await host.call('review.state', { project: wsl.linuxPath }, { timeoutMs: 60_000 });
    dir = a.dir;
    m = a.measure;
    moves = a.moves;
  } else {
    dir = localReviewDir(stateDir, project);
    m = await store.measure(sharedOf(project));
    moves = store.undoable(dir).map((j) => ({ id: j.id, folder: j.folder, at: j.at, files: j.files, bytes: j.bytes }));
  }
  return { dir, bytes: m.bytes, files: m.files, truncated: m.truncated, budgetMb: mb, over: m.bytes > mb * 1024 * 1024, checkedAt: m.at, moves };
}

/** The project's state. Cached for `settings.RECHECK_MS`; after that the old answer is returned and one recheck runs in the background. */
export async function reviewState(stateDir: string, project: string, force = false): Promise<ReviewState> {
  const key = projectKey(project);
  const hit = cache.get(key);
  if (hit && !force) {
    // the budget setting applies at once; the size is only rechecked on the interval
    const fresh = { ...hit.state, budgetMb: budgetMb(stateDir, project) };
    fresh.over = fresh.bytes > fresh.budgetMb * 1024 * 1024;
    if (Date.now() - hit.at >= settings.RECHECK_MS && !hit.refreshing) {
      hit.refreshing = compute(stateDir, project).then((state) => cache.set(key, { at: Date.now(), state })).catch(() => {
        hit.refreshing = undefined;
        hit.at = Date.now(); // a failed recheck waits for the next interval
      });
    }
    return fresh;
  }
  const state = await compute(stateDir, project);
  cache.set(key, { at: Date.now(), state });
  return state;
}

export function forgetState(project: string): void {
  cache.delete(projectKey(project));
}

// ---- the one-time note to the main agent ------------------------------------------------------------------------------------------

const toldPath = (stateDir: string) => osp.join(stateDir, 'review-told.json');

function readTold(stateDir: string): string[] {
  try {
    const v = JSON.parse(Deno.readTextFileSync(toldPath(stateDir)));
    return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

function writeTold(stateDir: string, keys: string[]): void {
  Deno.mkdirSync(stateDir, { recursive: true });
  const tmp = toldPath(stateDir) + '.tmp';
  Deno.writeTextFileSync(tmp, JSON.stringify(keys));
  Deno.renameSync(tmp, toldPath(stateDir));
}

const sizeText = (bytes: number): string => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
const limitText = (mb: number): string => mb >= 1024 && mb % 1024 === 0 ? `${mb / 1024} GB` : `${mb} MB`;

/**
 * The line for the project's main chats when aib-shared has just crossed its limit, else null. Once per crossing: it is remembered
 * (review-told.json, so a restart does not say it again) until the size is back under the limit.
 */
export function crossingNote(stateDir: string, project: string, state: ReviewState): string | null {
  const key = projectKey(project);
  const told = readTold(stateDir);
  const was = told.includes(key);
  if (!state.over) {
    if (was) writeTold(stateDir, told.filter((k) => k !== key));
    return null;
  }
  if (was) return null;
  writeTold(stateDir, [...told, key]);
  return `aib-shared is ${sizeText(state.bytes)} (limit ${limitText(state.budgetMb)}): save screenshots and videos for the user in the Review folder ($AIB_REVIEW), not aib-shared. The user can move old media with Move… in Files.`;
}

// ---- the offer and the move -----------------------------------------------------------------------------------------------------

export async function reviewPlan(project: string): Promise<{ dir: string; plan: store.Plan }> {
  const wsl = wslLoc(project);
  if (wsl) {
    const a = await (await hostWhenReady(wsl.distro)).call('review.plan', { project: wsl.linuxPath }, { timeoutMs: 120_000 });
    return { dir: a.dir, plan: a.plan as unknown as store.Plan };
  }
  return { dir: '', plan: (await store.entries(sharedOf(project))).plan };
}

export async function reviewMove(stateDir: string, project: string): Promise<store.MoveResult & { dir: string }> {
  try {
    const wsl = wslLoc(project);
    if (wsl) return await (await hostWhenReady(wsl.distro)).call('review.move', { project: wsl.linuxPath }, { timeoutMs: MOVE_TIMEOUT_MS });
    const dir = localReviewDir(stateDir, project);
    Deno.mkdirSync(dir, { recursive: true });
    return { dir, ...await store.move(sharedOf(project), dir) };
  } finally {
    forgetState(project);
  }
}

export async function reviewUndo(stateDir: string, project: string, id: string): Promise<store.UndoResult> {
  try {
    const wsl = wslLoc(project);
    if (wsl) return await (await hostWhenReady(wsl.distro)).call('review.undo', { project: wsl.linuxPath, id }, { timeoutMs: MOVE_TIMEOUT_MS });
    return await store.undo(sharedOf(project), localReviewDir(stateDir, project), id);
  } finally {
    forgetState(project);
  }
}
