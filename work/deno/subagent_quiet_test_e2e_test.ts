/**
 * Lifecycle S4, scenario subagent_quiet_test_e2e (design I8, R4): a Claude subagent has no process of its own, it runs inside the parent
 * CLI. "The parent is alive" proves nothing about it, and its own events are the only sign of life:
 *   - a subagent running a 10-minute quiet test (its transcript last moved 10 minutes ago) is NOT marked stopped, and never lands
 *     half-finished work;
 *   - one whose SubagentStop was lost (nothing heard for more than 15 minutes, the meta file still says it runs) becomes stopped (lost)
 *     at the next liveness sweep, never lands by itself, and shows as the state `stopped` (kept for the main agent);
 *   - a hook of its own counts as a sign of life (a 20-minute-old transcript with a pre-tool hook a minute ago stays running);
 *   - a LATE natural end (its transcript ends with end_turn after it was marked lost) moves it on to done, and it lands then;
 *   - a user's own stop is not undone by a later end event; a lost run's late end is.
 * Real AIB (fake parent chat), real git, the swarm's landing, the invariant checker at the end. No keeper, no windows.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { assertInvariants } from './_invariants.ts';
import { makeRepo, runGit, write } from './_worktree_fixtures.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { readSubagents, type SubagentRecord } from '../../app/server/subagents/service.ts';
import { checkInvariants } from '../../app/server/lifecycle/invariants.ts';
import { SUBAGENT_QUIET_S } from '../../app/server/lifecycle/run_writer.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';

const T = { sanitizeResources: false, sanitizeOps: false };

class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-sub-quiet-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  readonly config = pathOf(this.dir, 'claude-config');
  readonly aib: Aib;
  readonly swarm: Swarm;
  readonly #config = Deno.env.get('CLAUDE_CONFIG_DIR');
  n = 0;

  constructor() {
    Deno.env.set('CLAUDE_CONFIG_DIR', this.config); // where Claude Code's own subagent files are read (never the owner's)
    runGit(this.project, 'config', 'user.name', 't');
    runGit(this.project, 'config', 'user.email', 't@t');
    runGit(this.project, 'config', 'core.autocrlf', 'false');
    const aib = new Aib({ stateDir: this.state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) =>
      new Connection([NODE, FAKE_UNIQUE, '--models'], cwd, provider, { ...(options ?? {}), env: { ...(options?.env ?? {}), PYTHONUTF8: '1' } });
    this.aib = aib;
    this.swarm = new Swarm({ stateDir: this.state, host: aib, settings: aib.settings });
  }

  /** A running Claude subagent: its worktree with `file` changed, its record, and Claude Code's own files (`quietS` seconds old). */
  subagent(chat: string, file: string, session: string, quietS: number, more: Partial<SubagentRecord> = {}): { id: string; agentId: string; path: string } {
    const n = ++this.n;
    const root = this.aib.subagents!.root;
    const hash = wt.repoHash(this.project);
    const slug = `sub-quiet${n}`;
    const path = pathOf(root, hash, slug);
    Deno.mkdirSync(pathOf(root, hash), { recursive: true });
    const s = runGit(this.project, 'rev-parse', 'HEAD').trim();
    runGit(this.project, 'worktree', 'add', '-q', '-b', `studio/${slug}`, path, s);
    runGit(this.project, 'worktree', 'lock', '--reason', 'AIB subagent', path);
    write(path, file, `${file}\n`);
    const id = `sa_quiet${n}`;
    const agentId = `agquiet${n}`;
    const record: SubagentRecord = {
      id, kind: 'subagent', chat, lasting: `claude:${session}`, project: this.project, folder: this.project, slug, branch: `studio/${slug}`, path,
      snapshot: s, tree: '', state: 'running', toolUseId: `toolu_${n}`, agentId, agentType: 'general-purpose', description: `quiet ${n}`,
      createdAt: Date.now() / 1000 - quietS - 60, boundAt: Date.now() / 1000 - quietS - 60, ...more,
    };
    const all = readSubagents(this.state);
    all[id] = record;
    Deno.writeTextFileSync(pathOf(this.state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: all }));
    this.claudeFiles(session, agentId, { finished: false, ageS: quietS });
    return { id, agentId, path };
  }

  /** Claude Code's files for a subagent: agent-<id>.meta.json and its transcript. */
  claudeFiles(session: string, agentId: string, o: { finished: boolean; stop?: string; ageS: number }): void {
    const dir = pathOf(this.config, 'projects', 'C--quiet-project', session, 'subagents');
    Deno.mkdirSync(dir, { recursive: true });
    Deno.writeTextFileSync(pathOf(dir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'x', toolUseId: 'toolu_x', ...(o.finished ? { finished: true } : {}) }));
    const lines = [
      { type: 'user', message: { role: 'user', content: 'run the long test' } },
      { type: 'assistant', message: { role: 'assistant', stop_reason: o.stop ?? 'tool_use', content: [{ type: 'text', text: 'running' }] } },
    ];
    const transcript = pathOf(dir, `agent-${agentId}.jsonl`);
    Deno.writeTextFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const t = new Date(Date.now() - o.ageS * 1000);
    Deno.utimeSync(transcript, t, t);
  }

  rec(id: string): SubagentRecord | undefined {
    return readSubagents(this.state)[id];
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.swarm.stopWatching();
    await this.aib.close().catch(() => {});
    if (this.#config === undefined) Deno.env.delete('CLAUDE_CONFIG_DIR');
    else Deno.env.set('CLAUDE_CONFIG_DIR', this.#config);
    for (let i = 0; i < 20; i++) {
      try {
        Deno.removeSync(this.dir, { recursive: true });
        return;
      } catch {
        await pause(200);
      }
    }
  }
}

const log = (project: string) => runGit(project, 'log', '--format=%s', '-n', '20');

Deno.test({
  ...T,
  name: 'a Claude subagent running a 10-minute quiet test is not stopped; one with a lost SubagentStop becomes stopped (lost) and never lands; its late end moves it on',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await until(() => !main.busy, 'the parent is idle', 10);
    main.subagentHooks = { settings: { hooks: { PreToolUse: [] } }, readOnly: [], userWorktreeHook: '', off: '' }; // hooks given: its hooks are answered
    const service = box.aib.subagents!;

    // ---- the quiet test: 10 minutes without a transcript line is a long test, not a lost subagent
    const quiet = box.subagent(main.id, 'quiet.txt', 's-quiet', 10 * 60);
    // ---- the lost one: the meta file still says it runs, nothing moved for 16 minutes (its SubagentStop never came)
    const lost = box.subagent(main.id, 'lost.txt', 's-lost', 16 * 60);
    // ---- a hook of its own a minute ago is a sign of life, whatever the transcript says
    const heard = box.subagent(main.id, 'heard.txt', 's-heard', 20 * 60);
    const hook = await service.hook('pre-shell', main.id, { agent_id: heard.agentId, tool_name: 'Bash', tool_input: { command: 'echo' } });
    assertEquals(hook.status, 200, 'a hook of its own arrives');
    // the parent is alive and idle the whole time: that is no proof of anything for its subagents
    assertEquals(await service.livenessSweep() >= 1, true, 'the sweep stopped the lost one');
    assertEquals(box.rec(quiet.id)?.state, 'running', 'a 10-minute quiet test is NOT marked stopped');
    assertEquals(box.rec(lost.id)?.state, 'stopped', 'nothing heard for 16 minutes: stopped');
    assert(box.rec(lost.id)?.stoppedWhy?.startsWith('lost'), `the reason says it was lost: ${box.rec(lost.id)?.stoppedWhy}`);
    assert(box.rec(lost.id)?.lostAt, 'the stop is a lost run (a late end can move it on)');
    assertEquals(box.rec(heard.id)?.state, 'running', 'a hook of its own keeps it running');

    // never lands: not half-finished (the quiet test), not lost
    for (let i = 0; i < 3; i++) await box.swarm.poll();
    await pause(500);
    assert(!log(box.project).includes('AIB: subagent'), `nothing landed: ${log(box.project)}`);
    assertEquals(box.rec(quiet.id)?.state, 'running');
    assert(wt.lexists(lost.path), 'the lost one keeps its worktree and its work');
    const report = checkInvariants(box.state, null, { strict: false });
    assertEquals(report.violations, []);
    assert(report.states.stopped >= 1, `the lost subagent shows as state stopped: ${JSON.stringify(report.states)}`);
    assert(report.states.working >= 1);

    // ---- the quiet test goes on past 15 minutes: lost at the next sweep (nothing heard of it), still never landed
    box.claudeFiles('s-quiet', quiet.agentId, { finished: false, ageS: SUBAGENT_QUIET_S + 60 });
    await service.livenessSweep();
    assertEquals(box.rec(quiet.id)?.state, 'stopped');
    for (let i = 0; i < 2; i++) await box.swarm.poll();
    assert(!log(box.project).includes('AIB: subagent'));

    // ---- the late natural end of the lost one: Claude Code's own record now says it finished at end_turn
    box.claudeFiles('s-lost', lost.agentId, { finished: true, stop: 'end_turn', ageS: 30 });
    await service.livenessSweep();
    const late = box.rec(lost.id);
    assertEquals(late?.state, 'done', 'a late natural end moves a lost run on to done');
    assertEquals(late?.lostAt, undefined);
    try {
      await until(async () => {
        await box.swarm.poll();
        return log(box.project).includes('AIB: subagent');
      }, 'the late-ended subagent lands like any finished one', 20);
    } catch (error) {
      throw new Error(`${error}: ${JSON.stringify(box.swarm.registry.get(lost.id))} ${JSON.stringify(box.rec(lost.id))}`);
    }
    assertEquals(runGit(box.project, 'show', '--name-only', '--format=', 'HEAD').trim(), 'lost.txt');
    assert(!wt.lexists(pathOf(box.project, 'quiet.txt')), 'the other lost one (the quiet test that ran past 15 minutes) did not land');

    // ---- a stop the user made is not a lost run: a later end does not move it
    const user = box.subagent(main.id, 'user.txt', 's-user', 60);
    await service.agentStopped(main.id, user.agentId, 'the main agent stopped it');
    assertEquals(box.rec(user.id)?.state, 'stopped');
    assertEquals(box.rec(user.id)?.lostAt, undefined, 'a stop by hand is not "lost"');
    box.claudeFiles('s-user', user.agentId, { finished: true, stop: 'end_turn', ageS: 5 });
    await service.livenessSweep();
    assertEquals(box.rec(user.id)?.state, 'stopped', 'its late end does not undo a stop somebody made');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});
