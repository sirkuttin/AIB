/**
 * Lifecycle S4 units: the one writer of `run` (lifecycle/run_writer.ts: the transition table of design 2.3 with sequence numbers), the I2
 * proof per control type (lifecycle/control.ts), and the `starting` exit of I8 (a helper that never opened is closed after 120 s).
 */
import { assert, assertEquals } from './_assert.ts';
import { makeRepo, runGit } from './_worktree_fixtures.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { initialRun, nextRun, RunWriter, START_TIMEOUT_S, type RunState } from '../../app/server/lifecycle/run_writer.ts';
import { proofFromNote, proofNote, proveControl, hooksFacts } from '../../app/server/lifecycle/control.ts';
import { withOpenCodeGuard } from '../../app/server/acp/opencode_config.ts';
import { withToolsOff } from '../../app/server/acp/native_off_env.ts';
import { vibeToolsWithDeny } from '../../app/server/acp/vibe_deny.ts';
import { withLaunchDeny } from '../../app/server/acp/launch_deny.ts';
import { COPILOT_FLAG, MAKI_FLAG, nativeOffCommand } from '../../app/server/subagents/native_off.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { setSwarmEnabled } from '../../app/server/swarm/settings.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import type { Helper } from '../../app/server/swarm/registry.ts';

const run = (run: RunState['run'], more: Partial<RunState> = {}): RunState => ({ run, endedHow: 'natural', seq: 10, ...more });

Deno.test('run writer: the transitions of design 2.3', () => {
  // starting -> working on opened; a stale event (older sequence) is dropped
  assertEquals(nextRun(initialRun(), { kind: 'opened' }, 5).next.run, 'working');
  assertEquals(nextRun(run('starting'), { kind: 'opened' }, 3).applied, false, 'stale: dropped');
  // starting times out to closed (did not start)
  const timeout = nextRun(run('starting'), { kind: 'start-timeout' }, 11);
  assertEquals([timeout.next.run, timeout.next.endedHow, timeout.reason], ['closed', 'failed', 'did not start']);
  assertEquals(nextRun(run('working'), { kind: 'start-timeout' }, 11).applied, false, 'only a starting item times out');
  // working <-> waiting
  assertEquals(nextRun(run('working'), { kind: 'attention', needsYou: true }, 11).next.run, 'waiting');
  assertEquals(nextRun(run('waiting'), { kind: 'attention', needsYou: false }, 11).next.run, 'working');
  // a natural end enqueues; a chat idles, a subagent closes
  const chat = nextRun(run('working'), { kind: 'natural-end' }, 11);
  assertEquals([chat.next.run, chat.enqueue], ['idle', true]);
  const sub = nextRun(run('working', { closesAtEnd: true }), { kind: 'natural-end' }, 11);
  assertEquals([sub.next.run, sub.enqueue], ['closed', true]);
  // every other end is stopped, never enqueued, and wakes the root once
  for (const ev of [{ kind: 'stop', how: 'stopped' }, { kind: 'stop', how: 'failed' }, { kind: 'gone' }, { kind: 'quiet' }] as const) {
    for (const from of ev.kind === 'quiet' ? (['working', 'waiting'] as const) : (['starting', 'working', 'waiting'] as const)) {
      const t = nextRun(run(from), ev, 11);
      assertEquals([t.next.run, t.enqueue, t.wake], ['stopped', false, true], `${ev.kind} from ${from}`);
    }
  }
  assertEquals(nextRun(run('working'), { kind: 'quiet' }, 11).next.endedHow, 'lost');
  // a LATE natural end moves a LOST run on (newer than the stop), as a natural end; a stop somebody made is not undone
  const lost = nextRun(run('working', { closesAtEnd: true }), { kind: 'quiet' }, 20).next;
  const late = nextRun(lost, { kind: 'natural-end' }, 30);
  assertEquals([late.applied, late.next.run, late.next.endedHow, late.enqueue], [true, 'closed', 'natural', true]);
  assertEquals(nextRun(lost, { kind: 'natural-end' }, 15).applied, false, 'an end older than the stop is stale');
  const byHand = nextRun(run('working', { closesAtEnd: true }), { kind: 'stop', how: 'stopped' }, 20).next;
  assertEquals(nextRun(byHand, { kind: 'natural-end' }, 30).applied, false, 'a stop by hand is final until a message');
  // any message opens a new job (never refused); a working item stays
  for (const from of ['idle', 'stopped', 'closed'] as const) assertEquals(nextRun(run(from), { kind: 'message' }, 11).next.run, 'working');
  assertEquals(nextRun(run('working'), { kind: 'message' }, 11).applied, false);
  // idle closes (unlisted helpers); nothing else does
  assertEquals(nextRun(run('idle'), { kind: 'close' }, 11).next.run, 'closed');
  assertEquals(nextRun(run('working'), { kind: 'close' }, 11).applied, false);
});

Deno.test('run writer: one writer holds the state and drops stale events; stamps never repeat or go back', () => {
  const w = new RunWriter();
  const a = w.stamp();
  const b = w.stamp();
  assert(b > a);
  w.seed('x', 'working', 'natural', true);
  const quiet = w.apply('x', { kind: 'quiet' });
  assertEquals([quiet.applied, w.get('x')!.run, w.get('x')!.endedHow], [true, 'stopped', 'lost']);
  assertEquals(w.apply('x', { kind: 'natural-end' }, 1).applied, false, 'an event with an old sequence is dropped');
  const late = w.apply('x', { kind: 'natural-end' });
  assertEquals([late.applied, w.get('x')!.run], [true, 'closed']);
});

Deno.test('control proof (I2): each control type is proven from what the agent was given, and not proven without it', () => {
  // hooks: given, or the deny rules stand in; a failed setup is not in force; no record is not decided
  const hooksOk = hooksFacts({ settings: { hooks: { PreToolUse: [{}] } }, off: '' });
  assertEquals(proveControl('claude', { command: [], hooks: hooksOk }).ok, true);
  assertEquals(proveControl('claude', { command: [], hooks: hooksFacts({ settings: null, off: 'Git Bash not found', deny: { permissions: {} } }) }).ok, true);
  const failed = proveControl('claude', { command: [], hooks: hooksFacts({ settings: null, off: 'AIB could not set up its hooks (closed)' }) });
  assertEquals(failed.ok, false);
  assertEquals(proveControl('codex', { command: [], hooks: null }).ok, true, 'no record: not decided');
  // fence
  assertEquals(proveControl('gemini', { command: [], fence: true }).ok, true);
  assertEquals(proveControl('gemini', { command: [], fence: false }).ok, false);
  // deny (OpenCode, Kilo): the spawn env carries the guard and the task deny
  const env = withOpenCodeGuard('opencode', {}, undefined, true);
  assertEquals(proveControl('opencode', { command: [], env, helperTool: true }).ok, true);
  assertEquals(proveControl('opencode', { command: [], env: {}, helperTool: true }).ok, false, 'no inline config: off');
  const noTask = withOpenCodeGuard('opencode', {}, undefined, false);
  assertEquals(proveControl('opencode', { command: [], env: noTask, helperTool: true }).ok, false, 'the guard without the task deny, in a chat with the helper tool: off');
  assertEquals(proveControl('opencode', { command: [], env: noTask, helperTool: false }).ok, true, 'no helper tool: the native task stays (never neither)');
  const kilo = withOpenCodeGuard('kilo', {}, undefined, true);
  assertEquals(proveControl('kilo', { command: [], env: kilo, helperTool: true }).ok, true);
  assertEquals(proveControl('kilo', { command: [], env: { KILO_CONFIG_CONTENT: kilo.KILO_CONFIG_CONTENT }, helperTool: true }).ok, false, 'one of its two config variables missing');
  // off-flag: Copilot needs its off flag AND every deny flag; Maki its off flag
  const copilot = withLaunchDeny('copilot', nativeOffCommand('copilot', ['copilot', '--acp'])!);
  assertEquals(proveControl('copilot', { command: copilot }).ok, true);
  assertEquals(proveControl('copilot', { command: ['copilot', '--acp', COPILOT_FLAG] }).ok, false, 'the off flag without the deny flags');
  assertEquals(proveControl('copilot', { command: copilot.filter((a) => !a.startsWith('--deny-tool=shell(mklink')) }).ok, false, 'one deny flag missing');
  assertEquals(proveControl('maki', { command: nativeOffCommand('maki', ['maki', 'acp'])! }).ok, true);
  assertEquals(proveControl('maki', { command: ['maki', 'acp'] }).ok, false);
  assertEquals(MAKI_FLAG, '--disallowed-tools=task');
  // env-off (Vibe): task off AND the deny list
  let venv = withToolsOff('vibe', {}, undefined, true);
  venv = { ...venv, VIBE_TOOLS: JSON.stringify(vibeToolsWithDeny('', undefined)) };
  assertEquals(proveControl('vibe', { command: [], env: venv, helperTool: true }).ok, true);
  assertEquals(proveControl('vibe', { command: [], env: { VIBE_DISABLED_TOOLS: '["task"]' }, helperTool: true }).ok, false, 'no deny list');
  assertEquals(proveControl('vibe', { command: [], env: { VIBE_TOOLS: venv.VIBE_TOOLS }, helperTool: true }).ok, false, 'task not off');
  // none: waived, and said so
  const none = proveControl('cursor', { command: [] });
  assert(none.ok && none.why.startsWith('waived'));
});

Deno.test('control proof: the stored record is read back at a take-over; no record or a proof that says "off" is unproven; flags are checked against the keeper command', () => {
  const good = proveControl('maki', { command: nativeOffCommand('maki', ['maki', 'acp'])! });
  const note = proofNote(good);
  assertEquals(proofFromNote('maki', note, ['maki', MAKI_FLAG, 'acp'])?.ok, true);
  assertEquals(proofFromNote('maki', note, ['maki', 'acp'])?.ok, false, 'the keeper\'s own spawn record shows the flag is not there');
  assertEquals(proofFromNote('maki', undefined), null, 'an older note: unproven');
  assertEquals(proofFromNote('maki', { control: 'deny', ok: true }), null, 'a record for another control');
  assertEquals(proofFromNote('opencode', { control: 'deny', ok: false, why: 'x' })?.ok, false);
  assertEquals(proofFromNote('cursor', undefined)?.ok, true, 'none is waived');
});

Deno.test({
  name: 'I8: a helper that is starting for more than 120 s with nothing opening it did not start (closed, with the reason)',
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-starting-' }));
    const state = pathOf(dir, 'state');
    const project = makeRepo(pathOf(dir, 'proj'));
    setSwarmEnabled(state, true);
    runGit(project, 'config', 'user.name', 't');
    runGit(project, 'config', 'user.email', 't@t');
    const aib = new Aib({ stateDir: state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    const swarm = new Swarm({ stateDir: state, host: aib, settings: aib.settings });
    try {
      const make = (id: string, age: number) =>
        swarm.registry.update(id, () =>
          <Helper> <unknown> {
            id, title: id, project, parent: { live: 'p', lasting: 'claude:p' }, chat: { live: '', lasting: '', provider: 'claude', model: '', mode: '' },
            state: 'starting', reason: '', createdAt: Date.now() / 1000 - age, brief: { title: id }, picked_by: 'main agent', rule: '', why: '',
            worktree: { path: project, branch: 'b', base: 'main', start: 'x' }, reports: [], notes: [], cursor: 0, turnEndedAt: '', merge: null,
          });
      await make('h_young', 30);
      await make('h_old', START_TIMEOUT_S + 30);
      await swarm.poll();
      assertEquals(swarm.registry.get('h_young')!.state, 'starting', 'a recent start is left alone');
      const old = swarm.registry.get('h_old')!;
      assertEquals(old.state, 'failed');
      assert(old.reason.includes('did not start'), old.reason);
    } finally {
      await swarm.stopWatching();
      await aib.close().catch(() => {});
      try {
        Deno.removeSync(dir, { recursive: true });
      } catch { /* held */ }
    }
  },
});
