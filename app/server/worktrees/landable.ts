/**
 * The `-landable` branches of a repository (merge.ts landableBranch): the clean one-commit copy a conflicting landing leaves for the
 * main agent to merge by hand. It is a hand-off, not a work item: nothing lands from it and nothing retries from it. Once the main
 * agent has merged it by hand (a different commit with the same content) or the work reached the target another way, the copy holds
 * nothing new and goes. Decided by CONTENT (landed.ts branchLanded), never by commit identity: a hand merge never makes the landable
 * commit itself part of the target, so an ancestor check alone kept these for ever (D2 2026-12-12: three stale copies).
 *
 * One rule for Windows folders (swarm/service.ts) and WSL ones (the distro's helper.landables, helper/helpers.ts).
 */
import * as wt from './worktrees.ts';
import * as merge from './merge.ts';
import { branchLanded } from './landed.ts';

/** Our own branches only: studio/helper-<id>[-n]-landable (helpers) and studio/sub-<chat>-<n>-landable (subagents). */
export const LANDABLE_BRANCH = /^studio\/(?:helper|sub)-[A-Za-z0-9_-]{1,40}(?:-\d{1,6})?-landable$/;

/**
 * The landed.ts verdicts that are exact (commit identity, patch identity, the very files): a landable copy is dropped only on these.
 * The looser ones (`lines`: its added lines are somewhere in main's files; `rewritten`: a commit with its subject is in main) can
 * match a small new file by accident, and a copy dropped by mistake is work the main agent can no longer find.
 */
const EXACT = new Set(['ancestor', 'cherry', 'content']);

export interface LandableVerdict {
  branch: string;
  tip: string;
  /** dropped: removed now. would-drop: a dry run. kept: its work is not in the target (or it could not be read). */
  action: 'dropped' | 'would-drop' | 'kept';
  /** Why: ancestor, the exact verdict of landed.ts (cherry, content), source-merged or source-landed, or why it is kept. */
  why: string;
  targets: string[];
}

/** The branches a landing here could have been for: the project's main branch and the branch the folder is on. */
async function targetsOf(project: string, asked: string): Promise<string[]> {
  const out = new Set<string>();
  if (asked) out.add(asked);
  else {
    const main = await wt.mainBranch(project, '');
    if (main) out.add(main);
    const cur = (await wt.git(['symbolic-ref', '--short', '-q', 'HEAD'], project, { check: false })).stdout.trim();
    if (cur) out.add(cur);
  }
  return [...out];
}

/**
 * The landable copy is the work of its own branch (`studio/x-landable` of `studio/x`) as that branch stood when the landing
 * conflicted. When the real branch, as of that moment, is in the target (merged by hand, in whatever shape, and edited since), the
 * copy holds nothing new even though later edits mean its files no longer match: 'source-merged' (that commit is in the target) or
 * 'source-landed' (landed.ts says the whole branch is). '' when it is not, or the branch is gone.
 */
async function sourceInTarget(project: string, landable: string, tip: string, target: string): Promise<string> {
  const source = landable.replace(/-landable$/, '');
  const sourceTip = await merge.rev(project, `refs/heads/${source}`);
  if (!sourceTip) return '';
  const made = (await wt.git(['log', '-1', '--format=%ct', tip], project, { check: false })).stdout.trim();
  if (!/^\d+$/.test(made)) return '';
  const then = (await wt.git(['rev-list', '-1', `--before=${Number(made) + 5}`, sourceTip], project, { check: false })).stdout.trim();
  if (then && (await merge.isAncestor(project, then, `refs/heads/${target}`))) return 'source-merged';
  if (then === sourceTip) {
    const v = await branchLanded(project, source, target, { title: '' });
    if (v.landed && EXACT.has(v.why)) return 'source-landed';
  }
  return '';
}

/**
 * Look at every `-landable` branch of `project` and drop the ones whose work is in the target already. `skip`: a branch name to leave
 * alone. `dry`: drop nothing, only say what would go. At most `limit` branches are looked at per call (the rest the next time).
 */
export async function settleLandables(
  project: string,
  options: { target?: string; dry?: boolean; limit?: number; skip?: (branch: string) => boolean } = {},
): Promise<LandableVerdict[]> {
  if (!project || !wt.lexists(project)) return [];
  const listed = await wt.git(['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/studio/'], project, { check: false });
  if (listed.returncode !== 0) return [];
  const names = listed.stdout.split(/\r?\n/).map((l) => l.trim().split(' ')).filter(([n]) => n && LANDABLE_BRANCH.test(n)).slice(0, options.limit ?? 40);
  if (!names.length) return [];
  const targets = await targetsOf(project, options.target ?? '');
  const done: LandableVerdict[] = [];
  for (const [branch, tip] of names) {
    if (options.skip?.(branch)) continue;
    const verdict = async (): Promise<[boolean, string]> => {
      let why = '';
      for (const target of targets) {
        const targetTip = await merge.rev(project, `refs/heads/${target}`);
        if (!targetTip) return [false, `${target} is not here`];
        if (await merge.isAncestor(project, tip, `refs/heads/${target}`)) { why ||= 'ancestor'; continue; }
        const v = await branchLanded(project, branch, target, { title: '' });
        if (v.landed && EXACT.has(v.why)) { why ||= v.why; continue; }
        const via = await sourceInTarget(project, branch, tip, target);
        if (via) { why ||= via; continue; }
        return [false, v.why === 'unknown' ? `could not be compared with ${target}` : `its work is not in ${target} (${v.files.slice(0, 3).join(', ') || 'unlanded'})`];
      }
      return [targets.length > 0, why];
    };
    let ok = false, why = '';
    try {
      [ok, why] = await verdict();
    } catch (error) {
      why = error instanceof Error ? error.message : String(error);
    }
    if (!ok) {
      done.push({ branch, tip, action: 'kept', why, targets });
      continue;
    }
    if (options.dry) {
      done.push({ branch, tip, action: 'would-drop', why, targets });
      continue;
    }
    // never a branch that moved while we looked (a new conflicting landing rebuilt it)
    const moved = (await merge.rev(project, `refs/heads/${branch}`)) !== tip;
    const gone = !moved && (await wt.git(['update-ref', '-d', `refs/heads/${branch}`, tip], project, { check: false })).returncode === 0;
    done.push({ branch, tip, action: gone ? 'dropped' : 'kept', why: gone ? why : 'it changed while it was looked at', targets });
  }
  return done;
}
