/**
 * A landed helper that is still open as a chat gets its next job in the same chat (owner 2026-12-09: the main agent started a second
 * "Design lead" because the first one was merged and could not be messaged). Its copy goes back to the current tip of the target
 * branch: the old branch tip is already in the target, so nothing is lost. Runs on Windows paths here and on Linux paths in the WSL
 * helper (helper.refresh), with the same code. The `aib-shared` link is taken away first and put back after (a reset never follows a
 * link into the main folder's real shared folder). A copy that still has work of its own (edits, or commits the target lacks) is
 * left exactly as it is: the next landing takes that work too.
 */
import * as wt from '../worktrees/worktrees.ts';
import * as merge from '../worktrees/merge.ts';
import { linkSharedFor, unlinkSharedFor } from '../worktrees/shared_link.ts';
import { pyStrip } from '../core/py.ts';

export interface RefreshSpec {
  /** AIB's state folder (the worktree lock and the worktree registry live there). */
  data: string;
  /** The worktree registry key, when known. */
  key?: string;
  path: string;
  project: string;
  branch: string;
  /** The branch the helper lands on. */
  target: string;
  /** The helper's branch tip right after its merge, and the commit the merge made: either proves the branch holds nothing new. */
  branchTip?: string;
  landed?: string;
}

export interface RefreshResult {
  /** fresh: the copy now starts at the target's tip; kept: it still holds work of its own and was left as it was; refused: nothing was done. */
  state: 'fresh' | 'kept' | 'refused';
  /** The commit the copy starts from now (its new "start"). */
  start: string;
  why: string;
}

const strip = (text: string) => pyStrip(text);

export async function refreshCopy(spec: RefreshSpec): Promise<RefreshResult> {
  const { path, project, branch, target } = spec;
  const refused = (why: string): RefreshResult => ({ state: 'refused', start: '', why });
  if (!wt.lexists(path) || !wt.lexists(project)) return refused('its working copy is gone');
  const tip = await merge.rev(project, `refs/heads/${target}`);
  if (!tip) return refused(`the branch ${target} was not found`);
  const registry = new wt.Registry(spec.data);
  const found = spec.key ? null : registry.find(path, null);
  const key = spec.key || found?.key || '';
  const record = (key ? registry.get(key) : null) ?? found;
  const lock = wt.worktreeLock(spec.data, record ?? { branch, path, project }, 10);
  try {
    await lock.acquire();
  } catch {
    return refused('AIB is busy with its working copy');
  }
  try {
    const head = strip((await wt.git(['symbolic-ref', '-q', 'HEAD'], path, { check: false })).stdout);
    if (head !== `refs/heads/${branch}`) return refused('its working copy is not on its own branch');
    const mine = await merge.rev(path, 'HEAD');
    const clean = !strip((await wt.git(['status', '--porcelain', '--untracked-files=no'], path, { check: false })).stdout);
    const nothingNew = !mine || mine === tip || mine === spec.branchTip || (await merge.isAncestor(project, mine, `refs/heads/${target}`)) ||
      (!!spec.landed && (await wt.git(['diff', '--quiet', spec.landed, mine], project, { check: false })).returncode === 0);
    if (!clean || !nothingNew) {
      return { state: 'kept', start: record ? String(record.snapshot ?? '') : '', why: clean ? 'it has commits the target lacks' : 'it has edits not committed yet' };
    }
    if (!(await unlinkSharedFor(path, project))) return refused('its aib-shared link could not be taken away');
    try {
      await wt.git(['reset', '--hard', '-q', tip], path);
    } finally {
      await linkSharedFor(path, project).catch(() => 'blocked');
    }
    if (record && key) {
      await wt.pinUserBase(project, record, tip).catch(() => {});
      await registry.update(key, {
        snapshot: tip,
        user: tip,
        diffBase: tip,
        userHead: await merge.rev(project, 'HEAD'),
        mergeConflicts: [],
        pendingSync: [],
        syncConflicts: [],
        syncMerged: {},
        syncKept: {},
        syncNotes: [],
        turnSynced: [],
        mergedAt: 0,
      });
    }
    return { state: 'fresh', start: tip, why: '' };
  } finally {
    lock.release();
  }
}
