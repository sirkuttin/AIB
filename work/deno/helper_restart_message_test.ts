/**
 * Owner bugs 2026-11-29, through a real AIB with fake agents and real git:
 *  1. a stopped helper whose own chat runs a new turn (the user typed there) is working again in the registry, keeps its parent link,
 *     and its report and landing reach the parent like a first run;
 *  2. the helper tool's `message` action: steered into a running turn, a new turn (a restart) when idle, wrapped as from the main
 *     agent; refused for unknown, merged, discarded and empty.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { makeRepo, runGit, write } from './_worktree_fixtures.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { setSwarmEnabled } from '../../app/server/swarm/settings.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const BRIEF: Json = {
  title: 'Login tests', job: 'tests', goal: 'Make the login tests pass.', owns: ['test/login/**'],
  done_when: 'they pass', reply_with: 'one line', test_cmd: 'none: a test',
};

class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-helper-restart-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  readonly aib: Aib;
  readonly swarm: Swarm;
  readonly logs: string[] = [];

  constructor() {
    setSwarmEnabled(this.state, true);
    runGit(this.project, 'config', 'user.name', 't');
    runGit(this.project, 'config', 'user.email', 't@t');
    const aib = new Aib({ stateDir: this.state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) => {
      const log = pathOf(this.dir, `agent-${this.logs.length + 1}.log`);
      this.logs.push(log);
      const env = { ...(options?.env ?? {}), FAKE_ACP_LOG: log, PYTHONUTF8: '1' };
      return new Connection([NODE, FAKE_UNIQUE, '--models'], cwd, provider, { ...(options ?? {}), env });
    };
    this.aib = aib;
    this.swarm = new Swarm({ stateDir: this.state, host: aib, settings: aib.settings });
    this.swarm.openMs = 30_000;
    this.swarm.autoLandHelpers = true;
  }

  async startHelper(main: Connection): Promise<{ id: string; helper: Connection }> {
    const started = await this.swarm.tool(main.id, 'start_helper', BRIEF);
    assertEquals(started[0], 200, JSON.stringify(started[1]));
    const id = String((started[1] as Json).helper);
    await until(() => this.swarm.registry.get(id)?.state === 'working', 'the helper working', 30);
    const helper = this.aib.connections.get(this.swarm.registry.get(id)!.chat.live)!;
    await settle(helper);
    return { id, helper };
  }

  texts(c: Connection): string[] {
    return c.events.filter((e) => e.kind === 'user').map((e) => String((e.data as Json).text));
  }

  agentLog(): string {
    return this.logs.map((l) => {
      try {
        return Deno.readTextFileSync(l);
      } catch {
        return '';
      }
    }).join('\n');
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.swarm.stopWatching();
    await this.aib.close().catch(() => {});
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

async function settle(c: Connection): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (c.busy && Date.now() < deadline) {
    for (const key of [...c.permissions.keys()]) c.permission(key, 'yes');
    await pause(50);
  }
  assert(!c.busy, 'the turn ended');
}

/** A turn that runs until the returned function is called (the fake agent's gate: prompt). */
async function hold(box: Box, c: Connection, name: string): Promise<() => Promise<void>> {
  const gate = pathOf(box.dir, `gate-${name}`);
  await c.prompt(`gate:${gate}`);
  assert(c.busy, 'the turn runs');
  return async () => {
    Deno.writeTextFileSync(gate, '');
    await pause(300);
    await settle(c);
  };
}

Deno.test({
  ...T,
  name: 'bug 1: a stopped helper whose chat runs a turn again is working; its report reaches the parent and its work lands',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const { id, helper } = await box.startHelper(main);
    const stopped = await box.swarm.tool(main.id, 'stop_helper', { helper: id, reason: 'pausing' });
    assertEquals(stopped[0], 200, JSON.stringify(stopped[1]));
    await settle(helper);
    await box.swarm.poll();
    assertEquals(box.swarm.registry.get(id)!.state, 'stopped');
    const reportsBefore = box.swarm.registry.get(id)!.reports.length;
    // the owner types in the helper's own chat: a turn that holds
    const release = await hold(box, helper, 'restart');
    await box.swarm.poll();
    const mid = box.swarm.registry.get(id)!;
    assertEquals(mid.state, 'working', 'the entry follows its chat');
    assert(mid.parent.lasting.length > 0, 'the parent link stays');
    assertEquals(mid.endedAt, undefined);
    // it commits its file and ends the turn
    const path = mid.worktree.path;
    write(path, 'test/login/a.test.txt', 'fixed\n');
    runGit(path, 'add', '--', 'test/login/a.test.txt');
    runGit(path, 'commit', '-q', '-m', 'fix the login tests');
    await release();
    await box.swarm.poll();
    await until(async () => {
      await box.swarm.poll(); // the landing queue tries again on each poll (its first try can meet the parent's own report turn)
      const h = box.swarm.registry.get(id)!;
      return h.reports.length === reportsBefore + 1 && h.reports.every((r) => r.delivered) && h.state === 'merged';
    }, 'the report delivered and the work landed', 20);
    assert(runGit(box.project, 'ls-tree', '-r', '--name-only', 'main').includes('test/login/a.test.txt'), 'landed in the project');
  },
});

Deno.test({
  ...T,
  name: 'bug 1b: a restart with the worktree gone is said in the helper chat, not written elsewhere',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const { id, helper } = await box.startHelper(main);
    await box.swarm.tool(main.id, 'stop_helper', { helper: id });
    await settle(helper);
    await box.swarm.poll();
    const h = box.swarm.registry.get(id)!;
    // the agent's process holds the real folder open on Windows, so the record points at a folder that is not there
    const gone = pathOf(box.dir, 'gone-worktree');
    await box.swarm.registry.patch(id, { worktree: { ...h.worktree, path: gone } });
    assert(!wt.lexists(gone));
    const release = await hold(box, helper, 'gone');
    await box.swarm.poll();
    assertEquals(box.swarm.registry.get(id)!.state, 'working');
    await release();
    assert(box.agentLog().includes('is gone'), 'the helper was told its worktree is gone');
  },
});

Deno.test({
  ...T,
  name: 'bug 2: helper message action: steered mid-turn, a new turn (restart) when idle, wrapped as from the main agent; refusals',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const { id, helper } = await box.startHelper(main);
    // mid-turn
    const release = await hold(box, helper, 'msg');
    const mid = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'use the login fixture' });
    assertEquals(mid[0], 200, JSON.stringify(mid[1]));
    assertEquals((mid[1] as Json).ok, true);
    assert(String((mid[1] as Json).delivered).startsWith('into its running turn'), JSON.stringify(mid[1]));
    await release();
    await settle(helper);
    assert(box.agentLog().includes('[Message from your main agent'), 'wrapped as from the main agent');
    assert(box.agentLog().includes('use the login fixture'));
    assertEquals(box.swarm.registry.get(id)!.state, 'working');
    // stopped and idle: a new turn, so a restart
    await box.swarm.tool(main.id, 'stop_helper', { helper: id });
    await settle(helper);
    assertEquals(box.swarm.registry.get(id)!.state, 'stopped');
    const idle = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'carry on' });
    assertEquals(idle[0], 200, JSON.stringify(idle[1]));
    assertEquals((idle[1] as Json).delivered, 'as a new turn');
    assertEquals(box.swarm.registry.get(id)!.state, 'working', 'a message to a stopped helper restarts it');
    await settle(helper);
    assert(box.agentLog().includes('carry on'));
    // refusals
    const unknown = await box.swarm.tool(main.id, 'message_helper', { helper: 'h_nope', text: 'x' });
    assertEquals(unknown[0], 404);
    const empty = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: ' ' });
    assert(empty[0] >= 400);
    const other = await box.aib.connect('claude', box.project, null, {});
    const foreign = await box.swarm.tool(other.id, 'message_helper', { helper: id, text: 'x' });
    assertEquals(foreign[0], 403);
    // landed with its chat still open: the next job runs in the same chat (helper_leads_scenario_test.ts has the whole flow)
    await box.swarm.registry.patch(id, { state: 'merged' });
    const landed = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'next job' });
    assertEquals(landed[0], 200, JSON.stringify(landed[1]));
    assertEquals(box.swarm.registry.get(id)!.state, 'working');
    // discarded: closed for good
    await box.swarm.registry.patch(id, { state: 'discarded' });
    const r = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'x' });
    assert(r[0] >= 400, 'discarded');
    assert(String((r[1] as Json).error).includes('discarded'), JSON.stringify(r[1]));
  },
});
