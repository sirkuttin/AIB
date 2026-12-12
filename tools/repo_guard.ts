/**
 * Test runs must never change the real repo's shared state. Before and after a run, tools/test.ts snapshots the shared .git/config and
 * the registered worktrees, and fails the run when the config changed or a test left a worktree of its own registered (a temp-folder one
 * or a studio/sub-test* branch). Other sessions add their own worktrees during a run, so those are not flagged.
 */
import { gitCommand } from './git_env.ts';

export interface RepoSnapshot {
  /** The shared git dir (the main repo's .git, also from inside a worktree). */
  commonDir: string;
  config: string;
  /** `git worktree list --porcelain` blocks, one string per worktree. */
  worktrees: string[];
}

function git(cwd: string, args: string[]): string {
  try {
    const r = gitCommand({ args, cwd, stdout: 'piped', stderr: 'null', stdin: 'null' }).outputSync();
    return r.success ? new TextDecoder().decode(r.stdout).trim() : '';
  } catch {
    return '';
  }
}

/** Null when `root` is not in a git repo. */
export function snapshotRepo(root: string): RepoSnapshot | null {
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common) return null;
  let config = '';
  try {
    config = Deno.readTextFileSync(`${common}/config`);
  } catch { /* no config file */ }
  const worktrees = git(root, ['worktree', 'list', '--porcelain']).split(/\r?\n\r?\n/).map((b) => b.trim()).filter(Boolean);
  return { commonDir: common, config, worktrees };
}

const norm = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

function isTestWorktree(block: string, tmp: string): boolean {
  const path = /^worktree (.+)$/m.exec(block)?.[1] ?? '';
  const branch = /^branch (.+)$/m.exec(block)?.[1] ?? '';
  return (tmp !== '' && norm(path).startsWith(norm(tmp) + '/')) || /studio\/sub-test/.test(branch);
}

/** Human-readable problems between two snapshots; empty when the run left the repo alone. */
export function repoChanges(
  before: RepoSnapshot,
  after: RepoSnapshot,
  tmp = Deno.env.get('TEMP') ?? Deno.env.get('TMPDIR') ?? '/tmp',
): string[] {
  const out: string[] = [];
  if (before.config !== after.config) {
    const was = new Set(before.config.split(/\r?\n/));
    const now = new Set(after.config.split(/\r?\n/));
    const added = [...now].filter((l) => l.trim() && !was.has(l));
    const removed = [...was].filter((l) => l.trim() && !now.has(l));
    out.push(
      `${after.commonDir}/config changed during the run. Added lines: ${JSON.stringify(added)}. Removed lines: ${JSON.stringify(removed)}.`,
    );
  }
  const had = new Set(before.worktrees);
  for (const block of after.worktrees) {
    if (!had.has(block) && isTestWorktree(block, tmp)) {
      out.push(`a test worktree is now registered on the real repo: ${block.replace(/\r?\n/g, ' | ')}`);
    }
  }
  return out;
}

/** The text printed with a failure: what changed and how to put it back by hand (this tool never edits the shared repo). */
export function restoreHelp(problems: string[], before: RepoSnapshot): string {
  return [
    'TEST RUN CHANGED THE REAL REPO (a test ran git against it instead of its temp repo).',
    ...problems.map((p) => '  - ' + p),
    'To restore, by hand, from a plain shell with no GIT_* variables set:',
    `  - config: put ${before.commonDir}/config back to its content before the run (core.bare must be false; user.name/user.email as they were).`,
    '  - worktrees: git worktree list; for a leftover test worktree: git worktree remove --force <path>, then git branch -D <branch>.',
    '  - commits with a wrong author: git log --format="%h %an %s", then repair with the owner.',
  ].join('\n');
}

// ---- the always-on guard: no subprocess, only file reads (work/deno/_repo_guard.ts runs it in every `deno test` process) ----------------

const read = (p: string): string => {
  try {
    return Deno.readTextFileSync(p).trim();
  } catch {
    return '';
  }
};

/** The config lines that decide what a repo is (core.*, user.*), under their section header; branch/remote noise from other sessions is ignored. */
export function sensitiveConfig(config: string): string {
  const keep: string[] = [];
  let on = false;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('[')) on = /^\[(core|user|extensions)\b/i.test(line);
    if (on) keep.push(line);
  }
  return keep.join('\n');
}

/** Like snapshotRepo, from file reads only. The config is reduced to its core/user lines. Null when `root` has no repo. */
export function snapshotRepoFast(root: string): RepoSnapshot | null {
  let common = '';
  try {
    const dotGit = `${root}/.git`;
    if (Deno.statSync(dotGit).isDirectory) common = dotGit;
    else {
      const gitdir = /^gitdir:\s*(.+)$/m.exec(read(dotGit))?.[1]?.trim();
      if (!gitdir) return null;
      const rel = read(`${gitdir}/commondir`);
      common = rel ? (/^([A-Za-z]:|[\\/])/.test(rel) ? rel : `${gitdir}/${rel}`) : gitdir;
    }
  } catch {
    return null;
  }
  try {
    common = Deno.realPathSync(common);
  } catch { /* keep as read */ }
  common = common.replaceAll('\\', '/');
  const worktrees: string[] = [];
  try {
    for (const e of Deno.readDirSync(`${common}/worktrees`)) {
      const where = read(`${common}/worktrees/${e.name}/gitdir`).replaceAll('\\', '/').replace(/\/\.git$/, '');
      const head = /^ref:\s*(.+)$/m.exec(read(`${common}/worktrees/${e.name}/HEAD`))?.[1] ?? '';
      worktrees.push(`worktree ${where}\nbranch ${head}`);
    }
  } catch { /* no linked worktrees */ }
  worktrees.sort();
  return { commonDir: common, config: sensitiveConfig(read(`${common}/config`)), worktrees };
}
