/**
 * Scenario (2026-12-12): a builder runs ONE test file with plain `deno test` (not tools/test.ts). An old test that runs `git init` while
 * the environment still names a worktree's git dir (what `git bisect run` exports) flips core.bare=true in the shared repo's config.
 * The guard every test file imports (work/deno/_repo_guard.ts, via _assert.ts) must fail that run, name the change and say how to restore;
 * a clean run stays green; the check reads files only (no git subprocess per test).
 */
import { assert, assertEquals } from './_assert.ts';
import { makeRepo, runGit } from './_worktree_fixtures.ts';
import { snapshotRepoFast } from '../../tools/repo_guard.ts';

const temp = (prefix: string) => Deno.realPathSync(Deno.makeTempDirSync({ prefix }));
const ASSERT_URL = new URL('./_assert.ts', import.meta.url).href;
const GIT_ENV_URL = new URL('../../tools/git_env.ts', import.meta.url).href;

/** Runs a one-test file under `deno test` with the guard pointed at `root`; `body` is the test body. */
async function runChild(box: string, root: string, body: string, env: Record<string, string> = {}) {
  const file = `${box}/child_test.ts`;
  Deno.writeTextFileSync(file, `import ${JSON.stringify(ASSERT_URL)};\nDeno.test('child', async () => {\n${body}\n});\n`);
  const r = await new Deno.Command(Deno.execPath(), {
    args: ['test', '-A', '--no-check', file],
    cwd: box,
    env: { AIB_REPO_GUARD_ROOT: root, ...env },
    stdout: 'piped',
    stderr: 'piped',
  }).output();
  const dec = new TextDecoder();
  return { code: r.code, out: dec.decode(r.stdout) + dec.decode(r.stderr) };
}

const GIT_INIT_WITH_INHERITED_GIT_DIR = (gitdir: string, elsewhere: string) => `
  const { gitCommand } = await import(${JSON.stringify(GIT_ENV_URL)});
  const r = gitCommand({ args: ['init', '-q'], cwd: ${JSON.stringify(elsewhere)}, env: { GIT_DIR: ${JSON.stringify(gitdir)} }, stdout: 'null', stderr: 'null' }).outputSync();
  if (!r.success) throw new Error('git init failed');`;

Deno.test('a test that flips core.bare in the shared repo fails its own run, naming the change', async () => {
  const box = temp('aib-guard-');
  try {
    const main = makeRepo(`${box}/main`);
    const wt = `${box}/wt`;
    runGit(main, 'worktree', 'add', '-q', '-b', 'b1', wt);
    const gitdir = `${main}/.git/worktrees/wt`;
    Deno.mkdirSync(`${box}/elsewhere`);
    // the builder's checkout is a worktree: the guard must watch the SHARED config
    const clean = await runChild(box, wt, `// touches nothing`);
    assertEquals(clean.code, 0, clean.out);
    assert(!clean.out.includes('REPO GUARD'), clean.out);

    const bad = await runChild(box, wt, GIT_INIT_WITH_INHERITED_GIT_DIR(gitdir, `${box}/elsewhere`));
    assert(bad.code !== 0, 'the run must fail when the shared config changed:\n' + bad.out);
    assert(bad.out.includes('REPO GUARD') && bad.out.includes('child_test.ts'), bad.out);
    assert(/bare\s*=\s*true/.test(bad.out), bad.out);
    assert(bad.out.includes('core.bare must be false'), bad.out);
  } finally {
    try {
      Deno.removeSync(box, { recursive: true });
    } catch { /* a git process may still hold a file for a moment on Windows */ }
  }
});

Deno.test('the guard is off with AIB_REPO_GUARD=0 and ignores branch/remote noise in the config', async () => {
  const box = temp('aib-guard2-');
  try {
    const main = makeRepo(`${box}/main`);
    Deno.mkdirSync(`${box}/elsewhere`);
    const noise = await runChild(
      box,
      main,
      `Deno.writeTextFileSync(${JSON.stringify(main + '/.git/config')}, Deno.readTextFileSync(${JSON.stringify(main + '/.git/config')}) + '\\n[branch "zzz"]\\n\\tremote = origin\\n');`,
    );
    assertEquals(noise.code, 0, noise.out);
    const gitdir = `${main}/.git`;
    const off = await runChild(box, main, `Deno.writeTextFileSync(${JSON.stringify(gitdir + '/config')}, Deno.readTextFileSync(${JSON.stringify(gitdir + '/config')}).replace('bare = false', 'bare = true'));`, { AIB_REPO_GUARD: '0' });
    assertEquals(off.code, 0, off.out);
    runGit(main, 'config', 'core.bare', 'false');
  } finally {
    try {
      Deno.removeSync(box, { recursive: true });
    } catch { /* ignore */ }
  }
});

Deno.test('the snapshot is file reads only and sees a linked worktree through its .git file', () => {
  const box = temp('aib-guard3-');
  try {
    const main = makeRepo(`${box}/main`);
    runGit(main, 'worktree', 'add', '-q', '-b', 'b2', `${box}/wt`);
    const fromWt = snapshotRepoFast(`${box}/wt`)!;
    const fromMain = snapshotRepoFast(main)!;
    assertEquals(fromWt.commonDir.toLowerCase(), fromMain.commonDir.toLowerCase());
    assertEquals(fromMain.worktrees.length, 1);
    assert(fromMain.config.includes('bare = false'), fromMain.config);
    assertEquals(snapshotRepoFast(temp('aib-guard-none-')), null);
  } finally {
    try {
      Deno.removeSync(box, { recursive: true });
    } catch { /* ignore */ }
  }
});
