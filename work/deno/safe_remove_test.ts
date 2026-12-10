/**
 * Slice S0 of the agent work lifecycle (design 3.6, I14): removeWorktreeSafe is the one way a worktree or copy folder is removed.
 *   - a worktree with an aib-shared junction AND a node_modules junction goes; both targets keep every file; git's record is dropped;
 *   - safe_cleanup_e2e (the owner's scenario): a helper lands and its chat closes, the disk sweep removes its folder, another worktree
 *     is recut afterwards; aib-shared and node_modules are intact at every step and the invariant checker is clean;
 *   - only-if-clean (the old non-force `git worktree remove`): a worktree with an uncommitted file stays.
 * Temp folders only; headless.
 */
import { assert, assertEquals } from './_assert.ts';
import { exists, runGit, Sandbox, write } from './_worktree_fixtures.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';
import { linksIn, removeWorktreeSafe } from '../../app/server/worktrees/safe_remove.ts';
import { sweepWorktreeFolders } from '../../app/server/worktrees/disk_sweep.ts';
import { join } from '../../app/server/platform/ospath.ts';
import { assertInvariants } from './_invariants.ts';

const LATER = () => Date.now() + 3 * 3600 * 1000;
const LINK = Deno.build.os === 'windows' ? 'junction' : 'dir';

function box(): Sandbox {
  const b = new Sandbox();
  Deno.mkdirSync(join(b.project, 'aib-shared'));
  write(join(b.project, 'aib-shared'), 'TASKS.md', 'tasks\n');
  write(join(b.project, 'aib-shared'), 'a.md', 'a\n');
  write(b.project, '.git/info/exclude', 'aib-shared\nnode_modules\n');
  return b;
}

/** A worktree like AIB makes one, with the aib-shared link and a node_modules junction to a folder of its own. */
function worktree(b: Sandbox, name: string, modules: string): string {
  const root = join(b.state, 'worktrees', wt.repoHash(b.project));
  Deno.mkdirSync(root, { recursive: true });
  const path = join(root, name);
  runGit(b.project, 'worktree', 'add', '-q', '-b', `studio/${name}`, path);
  Deno.symlinkSync(join(b.project, 'aib-shared'), join(path, 'aib-shared'), { type: LINK });
  Deno.symlinkSync(modules, join(path, 'node_modules'), { type: LINK });
  return path;
}

/** A real node_modules folder outside every worktree (inside the sandbox, so it goes with it). */
function modulesFolder(b: Sandbox): string {
  const dir = join(b.base, 'real_node_modules');
  Deno.mkdirSync(dir, { recursive: true });
  write(dir, 'pkg/index.js', 'module.exports = 1\n');
  write(dir, 'other.txt', 'other\n');
  return dir;
}

const names = (dir: string) => [...Deno.readDirSync(dir)].map((e) => e.name).sort();
const listed = (b: Sandbox, path: string) =>
  runGit(b.project, 'worktree', 'list', '--porcelain').replace(/\\/g, '/').includes(path.replace(/\\/g, '/'));

Deno.test('removeWorktreeSafe: aib-shared and node_modules junctions are unlinked, never followed; git forgets the worktree', async () => {
  using b = box();
  const modules = modulesFolder(b);
  const path = worktree(b, 'sub-aaaaaaaa-1', modules);
  write(path, 'work.txt', 'unmerged\n');
  assertEquals(linksIn(path).length, 2);
  const done = await removeWorktreeSafe(path, b.project);
  assertEquals(done, { removed: true, reason: '' });
  assert(!exists(path), 'the folder is gone');
  assert(!listed(b, path), "git's record is gone");
  assertEquals(names(join(b.project, 'aib-shared')), ['TASKS.md', 'a.md']);
  assertEquals(names(modules), ['other.txt', 'pkg']);
  assertEquals(Deno.readTextFileSync(join(modules, 'pkg', 'index.js')), 'module.exports = 1\n');
  // already gone: fine
  assertEquals((await removeWorktreeSafe(path, b.project)).removed, true);
});

Deno.test('removeWorktreeSafe: onlyIfClean keeps a worktree with an uncommitted file (what a plain `git worktree remove` did)', async () => {
  using b = box();
  const modules = modulesFolder(b);
  const path = worktree(b, 'sub-bbbbbbbb-1', modules);
  write(path, 'wip.txt', 'not committed\n');
  const kept = await removeWorktreeSafe(path, b.project, { onlyIfClean: true });
  assertEquals(kept.removed, false);
  assert(exists(join(path, 'wip.txt')), 'its file is still there');
  assertEquals(names(modules), ['other.txt', 'pkg']);
  Deno.removeSync(join(path, 'wip.txt'));
  assertEquals((await removeWorktreeSafe(path, b.project, { onlyIfClean: true })).removed, true);
  assertEquals(names(modules), ['other.txt', 'pkg']);
});

Deno.test('safe_cleanup_e2e: a helper lands and its chat closes; the sweep removes its folder; another worktree is recut; nothing real is touched', async () => {
  using b = box();
  const modules = modulesFolder(b);
  const shared = names(join(b.project, 'aib-shared'));
  const path = worktree(b, 'helper-cccccccc', modules);
  write(path, 'landed.txt', 'landed\n');
  runGit(path, 'add', 'landed.txt');
  runGit(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'helper work');
  runGit(b.project, '-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '--no-edit', '-q', 'studio/helper-cccccccc');
  const helper = {
    id: 'c',
    title: 'Cleanup helper',
    state: 'merged',
    project: b.project,
    parent: { live: 'main-1', lasting: 'claude:sm' },
    chat: { live: '', lasting: '', provider: 'codex', model: '', mode: 'auto' },
    worktree: { path, branch: 'studio/helper-cccccccc', base: '', start: '' },
    createdAt: 1,
    reports: [],
    notes: [],
    merge: { tipBefore: '', landed: '', commits: 1, at: 1, undo: null, again: null },
    ended: { at: 2, why: 'finished', processes: 0 },
  };
  Deno.writeTextFileSync(join(b.state, 'swarm-helpers.json'), JSON.stringify({ version: 1, helpers: { c: helper } }));
  assertInvariants(b.state);

  const swept = await sweepWorktreeFolders(b.state, { now: LATER });
  assertEquals(swept.removed.map((f) => f.path), [path]);
  assert(!exists(path));
  assertEquals(names(join(b.project, 'aib-shared')), shared, 'aib-shared intact after the sweep');
  assertEquals(names(modules), ['other.txt', 'pkg'], 'node_modules target intact after the sweep');

  // a later job: another worktree is cut for the helper and removed again
  const again = worktree(b, 'helper-cccccccc2', modules);
  assert(exists(again));
  assertEquals((await removeWorktreeSafe(again, b.project)).removed, true);
  assertEquals(names(join(b.project, 'aib-shared')), shared, 'aib-shared intact after the recut and its removal');
  assertEquals(names(modules), ['other.txt', 'pkg'], 'node_modules target intact after the recut and its removal');
  assertInvariants(b.state);
});
