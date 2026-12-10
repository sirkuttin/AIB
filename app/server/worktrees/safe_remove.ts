/**
 * The one way AIB removes a worktree, an AIB copy or a recut folder (agent-work-lifecycle design 3.6, slice S0, I14).
 *
 * Why: `git worktree remove` (with or without --force) and a recursive delete both FOLLOW a junction or symlink on Windows. A worktree
 * holds a link to the project's aib-shared folder (and often to node_modules); following it emptied the real aib-shared once. So AIB
 * never runs `git worktree remove`. The order is:
 *   1. the aib-shared link goes (the link only: unlinkSharedFor);
 *   2. every other junction or symlink goes, non-recursively (unlinkLinks);
 *   3. the folder is scanned again and, if any link is still there, nothing is deleted (refused, logged, the folder kept);
 *   4. a backup of the local-only files (backupBeforeRemoval), then `git worktree unlock`;
 *   5. a plain recursive delete (it has no link left to follow);
 *   6. `git worktree prune` drops git's record.
 * The same function runs inside a WSL distro (the helper imports this module): it uses only Deno file calls and wt.git.
 */
import { getLogger } from '../core/log.ts';
import { pathOf } from '../state/paths.ts';
import { backupBeforeRemoval } from './local_backup.ts';
import { unlinkSharedFor } from './shared_link.ts';
import * as wt from './worktrees.ts';

const log = getLogger('aib.worktrees.safe_remove');

export interface SafeRemoveOptions {
  /** Refuse (keep the folder) when the worktree has uncommitted or untracked files or is locked: what a plain `git worktree remove` did. */
  onlyIfClean?: boolean;
  /** Zip the project's local-only files before anything is deleted (default true). */
  backup?: boolean;
  /** Run `git worktree prune` at the end (default true). */
  prune?: boolean;
}

export interface SafeRemoveResult {
  /** The folder is gone (or never existed). */
  removed: boolean;
  /** Why it stayed, when it did. */
  reason: string;
}

/**
 * Every junction and symbolic link inside `dir` is removed (the link only, never what it points at). Throws when one cannot be removed.
 * The .git file of a worktree is a plain file, so it is left alone.
 */
export function unlinkLinks(dir: string): void {
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(dir)];
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = pathOf(dir, entry.name);
    let st: Deno.FileInfo;
    try {
      st = Deno.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymlink) {
      try {
        Deno.removeSync(full); // non-recursive: the link or junction itself
      } catch (error) {
        log.warning('Could not unlink %s before removing a worktree: %s', full, error instanceof Error ? error.message : error);
        throw error; // never go on to a delete that would follow it
      }
    } else if (st.isDirectory) unlinkLinks(full);
  }
}

/** Every junction or symlink still inside `dir` (never followed). */
export function linksIn(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string) => {
    let entries: Deno.DirEntry[];
    try {
      entries = [...Deno.readDirSync(d)];
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = pathOf(d, entry.name);
      let st: Deno.FileInfo;
      try {
        st = Deno.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymlink) found.push(full);
      else if (st.isDirectory) walk(full);
    }
  };
  walk(dir);
  return found;
}

/** Whether git lists `path` as a locked worktree of `project`. */
async function lockedIn(path: string, project: string): Promise<boolean> {
  const listed = await wt.git(['worktree', 'list', '--porcelain'], project, { check: false });
  if (listed.returncode !== 0) return false;
  let current = '';
  for (const line of listed.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) current = line.slice('worktree '.length).trim();
    else if (/^locked\b/.test(line) && current && wt.same(current, path)) return true;
  }
  return false;
}

/** Remove the worktree or AIB copy folder `path` of `project` as described at the top. Never throws; says why it kept the folder. */
export async function removeWorktreeSafe(path: string, project: string, options: SafeRemoveOptions = {}): Promise<SafeRemoveResult> {
  const projectOk = !!project && wt.lexists(project);
  const prune = async () => {
    if (options.prune !== false && projectOk) await wt.git(['worktree', 'prune'], project, { check: false });
  };
  if (!wt.lexists(path)) {
    await prune();
    return { removed: true, reason: '' };
  }
  try {
    if (options.onlyIfClean && projectOk) {
      const status = await wt.git(['status', '--porcelain'], path, { check: false });
      if (status.returncode === 0 && status.stdout.trim()) return { removed: false, reason: 'it has uncommitted or new files' };
      if (await lockedIn(path, project)) return { removed: false, reason: 'it is locked' };
    }
    if (!(await unlinkSharedFor(path, project))) return { removed: false, reason: "its aib-shared link couldn't be removed" };
    unlinkLinks(path);
    const left = linksIn(path);
    if (left.length) {
      log.error('Not removing %s: a link is still inside it (%s)', path, left[0]);
      return { removed: false, reason: `a link is still inside it: ${left[0]}` };
    }
    if (options.backup !== false && projectOk) await backupBeforeRemoval(path, project);
    if (projectOk) await wt.git(['worktree', 'unlock', path], project, { check: false });
    wt.rmtree(path);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    log.warning('Could not remove %s: %s', path, text);
    return { removed: false, reason: text };
  }
  await prune();
  return wt.lexists(path) ? { removed: false, reason: 'in use' } : { removed: true, reason: '' };
}
