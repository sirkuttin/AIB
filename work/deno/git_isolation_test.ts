/**
 * Tests and tools never touch a repo other than their own (2026-12-07 incident: a test's `git init` and `git config user.name t` ran
 * with GIT_DIR / GIT_INDEX_FILE inherited from a worktree hook and changed the real AIB repo).
 *   - with GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE set in the parent, every test git helper touches only its temp repo
 *   - tools/repo_guard.ts notices a changed shared config or a registered test worktree
 *   - landing refuses a repo marked bare and a folder that is not a work tree (merge.ts landTargetProblem)
 *   - static: no test or tool spawns git except through tools/git_env.ts
 */
import { assert, assertEquals } from './_assert.ts';
import { cleanGitEnv, gitCommand } from '../../tools/git_env.ts';
import { repoChanges, restoreHelp, snapshotRepo } from '../../tools/repo_guard.ts';
import { makeRepo, runGit, tryGit } from './_worktree_fixtures.ts';
import { runGit as e2eRunGit } from './_e2e.ts';
import { git as repoGit } from './_git_repo.ts';
import { landTargetProblem } from '../../app/server/worktrees/merge.ts';

const temp = (prefix: string) => Deno.realPathSync(Deno.makeTempDirSync({ prefix }));
const cleanup = (...dirs: string[]) => {
  for (const d of dirs) {
    try {
      Deno.removeSync(d, { recursive: true });
    } catch { /* a git process may still hold a file for a moment on Windows */ }
  }
};
const read = (p: string) => {
  try {
    return Deno.readTextFileSync(p);
  } catch {
    return '';
  }
};

function withEnv<T>(vars: Record<string, string>, fn: () => T): T {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(vars)) Deno.env.set(k, v);
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(old)) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
}

Deno.test('cleanGitEnv drops every GIT_* variable and keeps the rest', () => {
  const out = cleanGitEnv({ GIT_DIR: 'x', git_index_file: 'y', GIT_CONFIG_COUNT: '1', GIT_CEILING_DIRECTORIES: 'z', GIT_COMMON_DIR: 'c', GIT_OBJECT_DIRECTORY: 'o', GIT_WORK_TREE: 'w', GIT_AUTHOR_DATE: 'd', PATH: 'p', GITHUB_TOKEN: 't' });
  assertEquals(out, { GIT_AUTHOR_DATE: 'd', PATH: 'p', GITHUB_TOKEN: 't' }); // author/committer identity and dates are not repo selectors
});

Deno.test('GIT_DIR / GIT_INDEX_FILE in the parent env: the test git helpers touch only their temp repo', () => {
  const decoy = temp('aib-iso-decoy-');
  const box = temp('aib-iso-box-');
  try {
    runGit(decoy, 'init', '-q', '-b', 'main');
    const gitdir = `${decoy}/.git`;
    const before = read(`${gitdir}/config`);
    const head = read(`${gitdir}/HEAD`);
    withEnv({ GIT_DIR: gitdir, GIT_INDEX_FILE: `${gitdir}/index`, GIT_WORK_TREE: decoy }, () => {
      const repo = makeRepo(`${box}/a`);
      runGit(repo, 'config', 'user.name', 'zzz');
      assertEquals(tryGit(repo, 'rev-parse', '--is-inside-work-tree')[1].trim(), 'true');
      const e2e = `${box}/b`;
      Deno.mkdirSync(e2e);
      e2eRunGit(e2e, 'init', '-q');
      Deno.mkdirSync(`${box}/c`);
      repoGit(`${box}/c`, 'init', '-q');
      assert(Deno.statSync(`${box}/a/.git`).isDirectory, 'repo a has its own .git');
      assert(Deno.statSync(`${box}/b/.git`).isDirectory, 'repo b has its own .git');
      assert(Deno.statSync(`${box}/c/.git`).isDirectory, 'repo c has its own .git');
    });
    assertEquals(read(`${gitdir}/config`), before, 'the decoy repo config is untouched');
    assertEquals(read(`${gitdir}/HEAD`), head);
    assertEquals(runGit(decoy, 'rev-list', '--all', '--count', '--max-count=5').trim(), '0');
  } finally {
    cleanup(decoy, box);
  }
});

Deno.test('gitCommand keeps a GIT_* the caller passes on purpose', () => {
  const dir = temp('aib-iso-explicit-');
  try {
    runGit(dir, 'init', '-q');
    const idx = `${dir}/custom-index`;
    const r = withEnv({ GIT_INDEX_FILE: `${dir}/inherited-index` }, () =>
      gitCommand({ args: ['add', '-A'], cwd: dir, env: { GIT_INDEX_FILE: idx }, stdout: 'null', stderr: 'null' }).outputSync());
    assert(r.success);
    assertEquals(read(`${dir}/inherited-index`), '');
    assert(Deno.statSync(idx).isFile);
  } finally {
    cleanup(dir);
  }
});

Deno.test('repo_guard: a changed shared config or a registered temp worktree is reported', () => {
  const dir = temp('aib-iso-guard-');
  const other = temp('aib-iso-guard-wt-');
  try {
    const repo = makeRepo(`${dir}/r`);
    const before = snapshotRepo(repo)!;
    assert(before, 'snapshot of a repo');
    assertEquals(repoChanges(before, snapshotRepo(repo)!, other), []);
    runGit(repo, 'config', 'core.bare', 'true');
    const problems = repoChanges(before, snapshotRepo(repo)!, other);
    assertEquals(problems.length, 1);
    assert(problems[0].includes('config changed') && problems[0].includes('bare = true'), problems[0]);
    assert(restoreHelp(problems, before).includes('core.bare must be false'));
    runGit(repo, 'config', 'core.bare', 'false');
    // a worktree inside the temp folder is flagged
    const wt = `${other}/sub-test1`;
    runGit(repo, 'worktree', 'add', '-q', '-b', 'studio/sub-test1', wt);
    const clean = snapshotRepo(repo)!;
    const flagged = repoChanges({ ...clean, config: clean.config, worktrees: before.worktrees }, clean, other);
    assertEquals(flagged.length, 1);
    assert(flagged[0].includes('sub-test1'), flagged[0]);
    assertEquals(repoChanges({ ...clean, worktrees: before.worktrees }, clean, `${dir}/elsewhere`).length, 1, 'the branch name also marks a test worktree');
    assertEquals(snapshotRepo(temp('aib-iso-norepo-')), null);
  } finally {
    cleanup(dir, other);
  }
});

Deno.test('landing refuses a repo marked bare and a folder that is not a work tree', async () => {
  const dir = temp('aib-iso-land-');
  const plain = temp('aib-iso-plain-');
  try {
    const repo = makeRepo(`${dir}/r`);
    assertEquals(await landTargetProblem(repo, null), '');
    assertEquals(await landTargetProblem(repo, repo), '');
    runGit(repo, 'config', 'core.bare', 'true');
    const bare = await landTargetProblem(repo, repo);
    assert(bare.includes('core.bare=true') && bare.includes('Nothing was landed'), bare);
    runGit(repo, 'config', 'core.bare', 'false');
    const notTree = await landTargetProblem(repo, plain);
    assert(notTree.includes('not a work tree'), notTree);
  } finally {
    cleanup(dir, plain);
  }
});

Deno.test('static: no test or tool spawns git without tools/git_env.ts', () => {
  const root = new URL('../../', import.meta.url);
  const bad: string[] = [];
  const walk = (dir: URL) => {
    for (const e of Deno.readDirSync(dir)) {
      const url = new URL(e.name + (e.isDirectory ? '/' : ''), dir);
      if (e.isDirectory) {
        if (/^(node_modules|\.git|vendor|[a-z-]*fixture)$/.test(e.name)) continue;
        walk(url);
        continue;
      }
      // work/hook_*.js are the recorder scripts agents' hooks run inside their own worktree: they need their inherited environment
      if (!/\.(ts|mjs|js)$/.test(e.name) || url.pathname.endsWith('/tools/git_env.ts') || /^hook_.*\.js$/.test(e.name)) continue;
      const text = Deno.readTextFileSync(url);
      const rel = url.pathname.slice(root.pathname.length);
      const isTs = e.name.endsWith('.ts');
      // Deno: a Command whose program is git is only allowed inside gitCommand()
      if (/Deno\.Command\(\s*['"`]git(\.exe)?['"`]/.test(text)) bad.push(`${rel}: a direct Deno Command for git (use gitCommand from tools/git_env.ts)`);
      // node: execFileSync/spawn('git', ...) must be given an env without GIT_*
      if (!isTs && /(execFileSync|execFile|spawnSync|spawn)\(\s*['"`]git['"`]/.test(text) && !/startsWith\(['"]GIT_['"]\)/.test(text)) {
        bad.push(`${rel}: spawns git without stripping GIT_* from its env`);
      }
    }
  };
  for (const d of ['work/', 'tools/']) walk(new URL(d, root));
  assertEquals(bad, []);
});
