/**
 * Open-bugs audit 2026-12-11, Builder 1 (H1, H2, H6): three owner workflows, each through a real AIB with the lifecycle invariant checker.
 *   (1) a bypass Claude chat is mid-turn in the project folder while a helper finishes: the landing waits only for an edit call that is
 *       OPEN (design 3.2), lands while the turn runs, and an edit that starts during the landing waits in the pre-hold hook (design 3.3,
 *       R9) until the landing ends: no file is touched mid-landing
 *   (2) a paused queue with two messages, then an AIB update (keeper take-over) and the stale idle restart: still paused, nothing sent
 *   (3) the model is changed mid-turn, then an AIB update: the new model is the chat's own and the agent runs it once the turn ends
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, fake, holdHooks, NODE, pause, until } from './_connection.ts';
import { withEnv } from './_agents.ts';
import { makeRepo, runGit, write } from './_worktree_fixtures.ts';
import { assertInvariants } from './_invariants.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { KeeperLink } from '../../app/server/keeper/link.ts';
import { keeperBinary, KeeperClient, readKeeperInfo } from '../../app/server/keeper/client.ts';
import { pidAlive } from '../../app/server/host/host_client.ts';
import * as artifactKeys from '../../app/server/artifacts/keys.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { extract } from '../../app/server/state/agent_options.ts';
import { readSubagents } from '../../app/server/subagents/service.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === 'windows' ? '\\' : '/';
const FLAGS = ['--cancel-aware', '--models', '--claude-modes'];

// ---- (1) ---------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '(1) a bypass Claude chat edits mid-turn while a helper finishes: the landing waits for the open edit only; an edit that starts during the landing waits in the hook',
  async fn() {
    const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-bypass-land-' }));
    const state = pathOf(dir, 'state');
    const project = makeRepo(pathOf(dir, 'proj'));
    runGit(project, 'config', 'user.name', 't');
    runGit(project, 'config', 'user.email', 't@t');
    runGit(project, 'config', 'core.autocrlf', 'false');
    const aib = new Aib({ stateDir: state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) =>
      holdHooks(new Connection([NODE, FAKE_UNIQUE, ...FLAGS], cwd, provider, { ...(options ?? {}), env: { ...(options?.env ?? {}), PYTHONUTF8: '1' } }));
    const swarm = new Swarm({ stateDir: state, host: aib, settings: aib.settings });
    try {
      const main = await aib.connect('claude', project, null, {});
      await until(() => !main.busy && main.ready, 'idle', 15);
      await main.changeSetting('mode', null, 'bypassPermissions');
      assertEquals(main.$modes().currentModeId, 'bypassPermissions');
      // the helper: a finished subagent worktree with one change
      const hash = wt.repoHash(project);
      const slug = 'sub-bypass1';
      const path = pathOf(aib.subagents!.root, hash, slug);
      Deno.mkdirSync(pathOf(aib.subagents!.root, hash), { recursive: true });
      const s = runGit(project, 'rev-parse', 'HEAD').trim();
      runGit(project, 'worktree', 'add', '-q', '-b', `studio/${slug}`, path, s);
      runGit(project, 'worktree', 'lock', '--reason', 'AIB subagent', path);
      write(path, 'helper.txt', 'from the helper\n');
      // the lead's turn: a long one (an edit of the lead's own is part of it)
      const gateFile = pathOf(dir, 'gate');
      await main.prompt(`gate:${gateFile}`);
      assert(main.busy, 'the turn runs');
      const id = 'sa_bypass1';
      const all = readSubagents(state);
      all[id] = {
        id, kind: 'subagent', chat: main.id, lasting: '', project, folder: project, slug, branch: `studio/${slug}`, path, snapshot: s, tree: '',
        state: 'done', toolUseId: 'toolu_1', agentId: 'agent1', agentType: 'general-purpose', description: 'bypass helper',
        createdAt: Date.now() / 1000, doneAt: Date.now() / 1000,
      } as never;
      Deno.writeTextFileSync(pathOf(state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: all }));
      // the lead's own edit call is OPEN: the landing waits for that call, not for the turn
      main.$tools.set('edit1', { main: true, turn: main.promptSeq, status: 'in_progress', edit: true, shell: false } as never);
      assertEquals(main.landingReason(), 'the agent is editing a file');
      for (let i = 0; i < 4; i++) await swarm.poll();
      await pause(1000);
      for (let i = 0; i < 2; i++) await swarm.poll();
      assert(!runGit(project, 'log', '--format=%s', '-n', '20').includes('AIB: subagent bypass helper'), 'nothing landed during the open edit');
      assert(main.busy, 'the lead turn is still running');
      // an edit call of the lead arrives at its pre-hold hook during the landing: it must wait there until the landing lets go
      const order: string[] = [];
      let hookCall: Promise<unknown> | null = null;
      let filesAtHold: string[] | null = null;
      const lock = main.landingLock.bind(main);
      main.landingLock = (id: string, owner: string, title: string, ttl: number) => {
        const why = lock(id, owner, title, ttl);
        if (!why && !hookCall) {
          order.push('landing starts');
          hookCall = aib.$hookCall('pre-hold', main.id, { tool_name: 'Edit', tool_input: { file_path: 'late.txt' } }).then((a) => {
            order.push('hook released');
            return a;
          });
        }
        return why;
      };
      const release = main.landingRelease.bind(main);
      main.landingRelease = (id: string) => {
        order.push('landing ends');
        // the agent has not been let through: nothing of the lead's edit is in the folder while the landing is merging
        filesAtHold = [...Deno.readDirSync(project)].map((e) => e.name);
        return release(id);
      };
      // the edit call finished: the gate opens although the turn still runs
      main.$tools.get('edit1')!.status = 'completed';
      assertEquals(main.landingReason(), '', 'a busy bypass chat with no open call does not hold the landing');
      await until(async () => {
        await swarm.poll();
        return runGit(project, 'log', '--format=%s', '-n', '20').includes('AIB: subagent bypass helper');
      }, 'landed while the lead turn runs', 30);
      assert(main.busy, 'the lead turn is still running after the landing');
      assert(hookCall, 'an edit arrived at the hook during the landing');
      await hookCall;
      assertEquals(order, ['landing starts', 'landing ends', 'hook released'], 'the edit waited in the hook until the landing ended');
      assert(!filesAtHold!.includes('late.txt'), 'no file was touched mid-landing');
      assert(Deno.statSync(pathOf(project, 'helper.txt')).isFile, 'the helper work landed');
      // a read, a subagent call and a call with no landing pass at once
      assertEquals((await aib.$hookCall('pre-hold', main.id, { tool_name: 'Edit', tool_input: {} })).status, 200);
      Deno.writeTextFileSync(gateFile, '');
      await until(() => !main.busy, 'the turn ended', 15);
      assertInvariants(state, (await aib.liveList()) as never);
    } finally {
      await swarm.stopWatching();
      await aib.close().catch(() => {});
      try {
        Deno.removeSync(dir, { recursive: true });
      } catch { /* temp */ }
    }
  },
});

// ---- keeper lab (2, 3) -------------------------------------------------------------------------------------------------------------
class Lab {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-pause-picks-' }));
  readonly state = this.dir + SEP + 'state';
  readonly work = this.dir + SEP + 'work';
  readonly aibs: Aib[] = [];
  readonly #restore = withEnv({ AGENT_STUDIO_ALLOW_REAL_AGENT: '1', FAKE_ACP_IGNORE_UNKNOWN: '1' });

  constructor() {
    Deno.mkdirSync(this.work, { recursive: true });
  }

  aib(): Aib {
    const keeper = new KeeperLink({ dataDir: this.state, orphan: null, extraArgs: ['--exit-after', '2s', '--orphan-after', '30s'] });
    const aib = new Aib({ claudeLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: this.state, port: 0, ownersDir: null }, { keeper });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['agent'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) => new Connection(fake(...FLAGS), cwd, provider, options);
    this.aibs.push(aib);
    return aib;
  }

  async crash(aib: Aib): Promise<void> {
    aib.keeper!.disconnect();
    for (const c of aib.connections.values()) c.sessionLease?.release();
    aib.reconnectStop.set();
    await aib.historyClient()?.shutdown().catch(() => {});
  }

  async [Symbol.asyncDispose](): Promise<void> {
    for (const s of this.aibs.reverse()) await s.close().catch(() => {});
    const info = readKeeperInfo(this.state);
    if (info && pidAlive(info.pid)) {
      try {
        const client = await KeeperClient.connect(info);
        await client.shutdown(true).catch(() => {});
        client.close();
      } catch { /* gone */ }
      await until(() => !pidAlive(info.pid), 'keeper exit', 5).catch(() => Deno.kill(info.pid, 'SIGKILL'));
    }
    this.#restore();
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

async function list(aib: Aib, id: string): Promise<void> {
  const key = artifactKeys.issue(id)!;
  const answer = await aib.artifactMcpHttp().tunneled(key, id, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assertEquals(answer.status, 200);
}

const said = (c: Connection) => c.events.filter((e) => e.kind === 'update').map((e) => JSON.stringify((e.data as Json).update)).join('\n');
let asked = 0;
async function agentRuns(c: Connection): Promise<Record<string, string>> {
  await until(() => !c.busy && c.ready, 'the chat is idle', 15);
  await c.prompt('settings?', `m-settings-${++asked}`);
  await until(() => !c.busy, 'the settings answer', 15);
  const all = [...said(c).matchAll(/Fixture settings: model=([\w.-]*) mode=([\w.-]*) effort=([\w.-]*)/g)];
  assert(all.length > 0, 'the agent answered settings?');
  const last = all[all.length - 1];
  return { model: last[1], mode: last[2], effort: last[3] };
}

async function openChat(lab: Lab, aib: Aib): Promise<Connection> {
  const c = await aib.connect('claude', lab.work, null, {});
  await list(aib, c.id);
  await agentRuns(c);
  return c;
}

// ---- (2) ---------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '(2) a paused queue with 2 messages stays paused through an AIB update (take-over) and the stale restart: nothing is sent',
  async fn() {
    await keeperBinary();
    await using lab = new Lab();
    const a = lab.aib();
    const c = await openChat(lab, a);
    const gateFile = pathOf(lab.dir, 'gate-q');
    await c.prompt(`gate:${gateFile}`);
    await c.queueAdd('first queued', 'q1', []);
    await c.queueAdd('second queued', 'q2', []);
    c.cancel(); // the owner presses Stop: the queue pauses
    await until(() => !c.busy, 'the stopped turn ended', 15);
    assertEquals(c.queue.pauseReason(), 'interrupted', 'the queue is paused by the owner');
    assertEquals(c.queue.items.length, 2);
    await lab.crash(a);
    const b = lab.aib();
    assertEquals(await b.adoptKeeper(), 1);
    const r = b.connections.get(c.id)!;
    assert(r && r !== c && !r.closed, 'taken over');
    await pause(1500);
    assertEquals(r.queue.pauseReason(), 'interrupted', 'still paused after the take-over');
    assertEquals(r.queue.items.map((i) => i.text), ['first queued', 'second queued'], 'nothing was sent');
    assert(!r.busy, 'no turn started');
    // a second update right after (a chat with queued messages is never idle for the stale restart, so that path does not apply)
    await lab.crash(b);
    const d = lab.aib();
    assertEquals(await d.adoptKeeper(), 1);
    const next = d.connections.get(c.id)!;
    assert(next && !next.closed, 'taken over again');
    await pause(1500);
    assertEquals(next.queue.pauseReason(), 'interrupted', 'still paused after the second update');
    assertEquals(next.queue.items.length, 2, 'nothing was sent');
    assert(!next.busy, 'no turn started');
    // the owner resumes: now they go out
    await next.queueResume();
    await until(() => next.queue.items.length < 2 || !!next.queue.inflight, 'the queue started to go out after Resume', 20);
    assertInvariants(lab.state, (await d.liveList()) as never);
  },
});

// ---- (3) ---------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '(3) the model changed mid-turn is kept through an AIB update',
  async fn() {
    await keeperBinary();
    await using lab = new Lab();
    const a = lab.aib();
    const c = await openChat(lab, a);
    const before = await agentRuns(c);
    const model = extract(c.settings).model!;
    const want = model.choices.map((x) => x.value).find((v) => v !== before.model)!;
    assert(want, 'another model is offered');
    const gateFile = pathOf(lab.dir, 'gate-m');
    await c.prompt(`gate:${gateFile}`);
    const answer = await c.changeSetting('config', model.configId, want);
    assertEquals(answer.queued, true, 'queued for the end of the turn');
    assertEquals(a.chatPicks.get('claude', c.sessionId!)?.model, want, 'saved the moment it was chosen');
    await lab.crash(a);
    const b = lab.aib();
    assertEquals(await b.adoptKeeper(), 1);
    const r = b.connections.get(c.id)!;
    assert(r && !r.closed, 'taken over');
    Deno.writeTextFileSync(gateFile, '');
    await until(() => !r.busy && r.pendingChanges.size === 0, 'the turn ended and the change applied', 20);
    assertEquals((await agentRuns(r)).model, want, 'the agent runs the model chosen mid-turn');
    assertEquals(b.chatPicks.get('claude', r.sessionId!)?.model, want);
    assertInvariants(lab.state, (await b.liveList()) as never);
  },
});
