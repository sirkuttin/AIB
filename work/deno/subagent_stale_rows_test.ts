/**
 * Subagent rows stuck "running" after the subagent ended (owner, 2026-11-30, WSL chat: "4 working", two finished 19 h ago):
 *   ended   AIB's own record (done, merged, stopped) tells Activity the subagent ended (activity().ended), whatever the parent's
 *           stream last said and whatever files its worktree keeps; a resumed (running) record does not
 *   stale   a record still "running" whose SubagentStop was lost, with its transcript quiet for STALE_RUNNING_S, is closed at the
 *           parent's turn end; a recent one is left alone
 * The page half: work/test_subagents_ui.js.
 */
import { gitCommand } from '../../tools/git_env.ts';
import { assert, assertEquals } from './_assert.ts';
import { readSubagents, type SubagentChat, STALE_RUNNING_S, SubagentWorktrees, unlandedOf } from '../../app/server/subagents/service.ts';
import { join } from '../../app/server/platform/path.ts';

function git(cwd: string, ...args: string[]): string {
  const out = gitCommand({ args: ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], cwd, stdout: 'piped', stderr: 'piped' })
    .outputSync();
  if (!out.success) throw new Error(`git ${args.join(' ')}: ${new TextDecoder().decode(out.stderr)}`);
  return new TextDecoder().decode(out.stdout);
}
function repo(dir: string): string {
  Deno.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  Deno.writeTextFileSync(join(dir, 'tracked.txt'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}
function claudeFiles(config: string, session: string, agentId: string, ageS: number) {
  const dir = join(config, 'projects', 'C--some-project', session, 'subagents');
  Deno.mkdirSync(dir, { recursive: true });
  Deno.writeTextFileSync(join(dir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'x', toolUseId: 'toolu_x' }));
  const transcript = join(dir, `agent-${agentId}.jsonl`);
  Deno.writeTextFileSync(transcript, JSON.stringify({ type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [] } }) + '\n');
  const t = new Date(Date.now() - ageS * 1000);
  Deno.utimeSync(transcript, t, t);
}
const cleanup = (project: string, state: string) => {
  for (const r of Object.values(readSubagents(state))) {
    try {
      git(project, 'worktree', 'remove', '--force', r.path);
    } catch { /* gone */ }
  }
};

Deno.test('activity: ended records say so; a running one does not', async () => {
  const dir = Deno.makeTempDirSync({ prefix: 'aib-subended-' });
  const project = repo(join(dir, 'proj'));
  const state = join(dir, 'state');
  const chat: SubagentChat = {
    id: 'e1e1e1e1aa', provider: 'claude', lasting: 'claude:s1', folder: project, project,
    hooks: { readOnly: new Set(['Explore']), userWorktreeHook: false },
  };
  const service = new SubagentWorktrees(state, join(state, 'worktrees'), (id) => (id === chat.id ? chat : null));
  try {
    for (const a of ['agRun', 'agDone', 'agStop']) {
      await service.hook('pre-tool', chat.id, { tool_name: 'Agent', tool_use_id: `toolu_${a}`, tool_input: { prompt: 'x', description: a, run_in_background: true } });
      await service.hook('worktree-create', chat.id, { name: `agent-${a}` });
    }
    await service.acpEnded(chat.id, 'agDone', 'end_turn');
    await service.acpEnded(chat.id, 'agStop', 'cancelled');
    const words = service.activity(chat.id);
    assertEquals(words.agRun.ended, undefined, 'a running subagent is not ended');
    assert((words.agDone.ended ?? 0) > 0, 'a done one is');
    assert((words.agStop.ended ?? 0) > 0, 'a stopped one is');
    assertEquals(words.agRun.unlanded, undefined, 'a running one has nothing waiting to land');
    assertEquals(words.agDone.unlanded, 'waiting', 'a done one whose work has not landed waits to land');
    assertEquals(words.agStop.unlanded, undefined, 'a stopped one keeps its own word');
  } finally {
    await new Promise((r) => setTimeout(r, 300));
    cleanup(project, state);
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test('unlandedOf: done or queued = waiting, failed to land = failed, merged or discarded = cleared', () => {
  assertEquals(unlandedOf({ state: 'done' }), { unlanded: 'waiting' });
  assertEquals(unlandedOf({ state: 'done', landing: {} }), { unlanded: 'waiting' });
  assertEquals(unlandedOf({ state: 'done', landing: { waitsFor: 'touched-dirty' } }), { unlanded: 'failed' });
  assertEquals(unlandedOf({ state: 'failed' }), { unlanded: 'failed' });
  assertEquals(unlandedOf({ state: 'merged' }), {});
  assertEquals(unlandedOf({ state: 'discarded' }), {});
  assertEquals(unlandedOf({ state: 'working' }), {});
});

Deno.test('stale: a running record whose stop was lost and whose transcript is long quiet is closed at the turn end; a recent one is not', async () => {
  const dir = Deno.makeTempDirSync({ prefix: 'aib-substale-' });
  const project = repo(join(dir, 'proj'));
  const state = join(dir, 'state');
  const config = join(dir, 'claude');
  const session = 'b16e40ca-fbee-46c2-9e61-388e4b23cb4e';
  const chat: SubagentChat = {
    id: 'f2f2f2f2aa', provider: 'claude', lasting: `claude:${session}`, folder: project, project,
    hooks: { readOnly: new Set(['Explore']), userWorktreeHook: false, configDir: config },
  };
  const make = () => new SubagentWorktrees(state, join(state, 'worktrees'), (id) => (id === chat.id ? chat : null));
  const service = make();
  try {
    for (const a of ['agOld', 'agNew']) {
      await service.hook('pre-tool', chat.id, { tool_name: 'Agent', tool_use_id: `toolu_${a}`, tool_input: { prompt: 'x', description: a, run_in_background: true } });
      await service.hook('worktree-create', chat.id, { name: `agent-${a}` });
      await service.hook('post-agent', chat.id, { tool_name: 'Agent', tool_use_id: `toolu_${a}`, tool_response: { agentId: a, status: 'async_launched' } });
    }
    claudeFiles(config, session, 'agOld', STALE_RUNNING_S + 600);
    claudeFiles(config, session, 'agNew', 60);
    await new Promise((r) => setTimeout(r, 300));
    // agOld was bound long ago
    const old = Object.values(readSubagents(state)).find((r) => r.agentId === 'agOld')!;
    const file = join(state, 'subagent-worktrees.json');
    const json = JSON.parse(Deno.readTextFileSync(file));
    json.subagents[old.id].boundAt = Date.now() / 1000 - STALE_RUNNING_S - 3600;
    Deno.writeTextFileSync(file, JSON.stringify(json));
    const fresh = make();
    await fresh.turnEnded(chat.id);
    const by = (a: string) => Object.values(readSubagents(state)).find((r) => r.agentId === a)!;
    assertEquals(by('agOld').state, 'stopped', 'the stale one is closed');
    assertEquals(by('agNew').state, 'running', 'a recent one stays');
    assert((fresh.activity(chat.id).agOld.ended ?? 0) > 0, 'and Activity shows it ended');
  } finally {
    await new Promise((r) => setTimeout(r, 300));
    cleanup(project, state);
    Deno.removeSync(dir, { recursive: true });
  }
});
