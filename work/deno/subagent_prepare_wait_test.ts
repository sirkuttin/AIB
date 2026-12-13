/**
 * The first editing subagent of a chat is not refused while its worktree is still being built (2026-12-12: on the 2.2 GB repo every
 * first Agent call got "AIB is still preparing a worktree"; the second or third try worked).
 *   - a build that takes longer than the old 8 s budget: the first Agent call waits and gets its worktree
 *   - after that call, the next spare is built in the background; a second subagent takes it at once (the build takes 5 s: not waited for)
 *   - a spare built before main moved is brought to the new snapshot before it is handed out (never a stale base)
 *   - the wait fits in the forwarder's deadline and the hook's timeout
 */
import { gitCommand } from '../../tools/git_env.ts';
import { assert, assertEquals } from './_assert.ts';
import { HOOK_TIMEOUT_S } from '../../app/server/subagents/claude_config.ts';
import { PREPARE_BUDGET_MS, readSubagents, type SubagentChat, SubagentWorktrees } from '../../app/server/subagents/service.ts';
import { join } from '../../app/server/platform/path.ts';

function git(cwd: string, ...args: string[]): string {
  const out = gitCommand({ args: ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], cwd, stdout: 'piped', stderr: 'piped' })
    .outputSync();
  if (!out.success) throw new Error(`git ${args.join(' ')}: ${new TextDecoder().decode(out.stderr)}`);
  return new TextDecoder().decode(out.stdout);
}

const read = (p: string) => Deno.readTextFileSync(p).replaceAll('\r\n', '\n');

/** Remove the temp folder; a background spare build may still hold a file for a moment. */
async function cleanup(dir: string): Promise<void> {
  for (let i = 0;; i++) {
    try {
      return Deno.removeSync(dir, { recursive: true });
    } catch (error) {
      if (i >= 40) throw error;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

function setup(prefix: string) {
  const dir = Deno.makeTempDirSync({ prefix });
  const state = join(dir, 'state'), root = join(state, 'worktrees');
  const project = join(dir, 'proj');
  Deno.mkdirSync(project, { recursive: true });
  git(project, 'init', '-q', '-b', 'main');
  Deno.writeTextFileSync(join(project, 'tracked.txt'), 'one\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'first');
  const chat: SubagentChat = {
    id: 'aa11bb22cc',
    provider: 'claude',
    lasting: 'claude:s7',
    folder: project,
    project,
    hooks: { readOnly: new Set(), userWorktreeHook: false },
  };
  const service = new SubagentWorktrees(state, root, (id) => (id === chat.id ? chat : null));
  const pre = async (toolUseId: string) => {
    const answer = await service.hook('pre-tool', chat.id, { tool_name: 'Agent', tool_use_id: toolUseId, tool_input: { prompt: 'x', subagent_type: 'general-purpose' } });
    return JSON.parse(answer.body)?.hookSpecificOutput ?? {};
  };
  const spares = () => Object.values(readSubagents(state)).filter((r) => r.state === 'spare');
  const waitSpare = async () => {
    for (let i = 0; i < 300 && !spares().length; i++) await new Promise((r) => setTimeout(r, 100));
    assertEquals(spares().length, 1, 'one spare is built in the background');
  };
  return { dir, state, project, chat, service, pre, spares, waitSpare };
}

Deno.test('the wait for a worktree fits the forwarder deadline (25 s) and the hook timeout', async () => {
  assert(PREPARE_BUDGET_MS > 8000, 'longer than the old budget that refused every first call');
  assert(PREPARE_BUDGET_MS <= 25000 - 2000, 'under the keeper forwarder deadline (keeper/hookforward.go hookDeadline) with a margin');
  assert(25 < HOOK_TIMEOUT_S, 'the forwarder deadline is under the hook timeout');
  const { dir, service } = setup('aib-prepwait-const-');
  try {
    assertEquals(service.prepareBudgetMs, PREPARE_BUDGET_MS);
  } finally {
    await cleanup(dir);
  }
});

Deno.test('a slow first build (8.5 s, over the old budget): the first Agent call waits and is not refused; the second takes the spare', async () => {
  const { dir, service, pre, spares, waitSpare } = setup('aib-prepwait-slow-');
  try {
    service.testBuildDelayMs = 8500;
    const started = performance.now();
    const first = await pre('toolu_1');
    assert(performance.now() - started >= 8500, 'it waited for the build');
    assertEquals(first.permissionDecision, undefined, 'not refused');
    assertEquals(first.updatedInput?.isolation, 'worktree', `got ${JSON.stringify(first)}`);
    const bound = await service.hook('worktree-create', 'aa11bb22cc', { name: 'agent-a1' });
    assertEquals(bound.status, 200);

    // the next spare is built in the background (slow again) and the second call takes it at once
    await waitSpare(); // the background build (also slow) finishes while the main agent works
    const spare = spares()[0];
    service.testBuildDelayMs = 5000; // a build now would take 5 s: the call must not build
    const t = performance.now();
    const second = await pre('toolu_2');
    const took = performance.now() - t;
    assertEquals(second.updatedInput?.isolation, 'worktree');
    assert(took < 3000, `the second subagent used the pre-built spare instantly (took ${Math.round(took)} ms)`);
    const bound2 = await service.hook('worktree-create', 'aa11bb22cc', { name: 'agent-a2' });
    assertEquals(bound2.body, spare.path, 'the pre-built spare was handed out');
    assertEquals(read(join(bound2.body, 'tracked.txt')), 'one\n');
  } finally {
    service.testBuildDelayMs = 0;
    await new Promise((r) => setTimeout(r, 6500)); // the background spare build (5 s delay) ends
    await cleanup(dir);
  }
});

Deno.test('a spare built before main moved is refreshed to the new snapshot, never handed out stale', async () => {
  const { dir, project, service, pre, waitSpare, spares } = setup('aib-prepwait-stale-');
  try {
    await pre('toolu_1');
    await service.hook('worktree-create', 'aa11bb22cc', { name: 'agent-a1' });
    await waitSpare();
    const spare = spares()[0];
    assertEquals(read(join(spare.path, 'tracked.txt')), 'one\n');
    // main moves: a new commit, and an uncommitted edit
    Deno.writeTextFileSync(join(project, 'tracked.txt'), 'two\n');
    git(project, 'commit', '-q', '-am', 'second');
    Deno.writeTextFileSync(join(project, 'dirty.txt'), 'uncommitted\n');
    Deno.writeTextFileSync(join(project, 'tracked.txt'), 'three\n');
    const answer = await pre('toolu_2');
    assertEquals(answer.updatedInput?.isolation, 'worktree');
    const bound = await service.hook('worktree-create', 'aa11bb22cc', { name: 'agent-a2' });
    assertEquals(bound.body, spare.path, 'the spare was reused, after being refreshed');
    assertEquals(read(join(bound.body, 'tracked.txt')), 'three\n', 'the new commit and the uncommitted edit');
    assertEquals(read(join(bound.body, 'dirty.txt')), 'uncommitted\n');
  } finally {
    await new Promise((r) => setTimeout(r, 500));
    await cleanup(dir);
  }
});
