/**
 * Lifecycle S4, scenario lead_three_jobs_update_e2e (agent-work-lifecycle design 9, I1, I2, I8, I10): the owner's three listed leads
 * (Level, Design, Tech) each take three jobs, and a feed update replaces AIB in the middle of job 2.
 *
 * Through a REAL keeper (built with Go), real AIB (Aib + Swarm, real git), fake agents, temp folders. No windows.
 *   1. the main chat starts three listed leads; each does job 1; the landings are held (another landing holds the target), and the
 *      main agent messages the Level lead for job 2 DURING its job-1 landing: the message waits, then reaches the same chat on a fresh copy;
 *   2. the other two leads are messaged after they land; all three are mid-job-2 (a turn that runs, work committed in the copy);
 *   3. the update: the first AIB goes away without a word, a new AIB takes the chats over and a new swarm reads the same records:
 *        - every item's state (stateOf) is EQUAL to what it was before, none is working in the record with no session, none is stale;
 *        - every session has its subagent control in force (I2), nothing is "unproven", the invariant checker agrees;
 *        - the three leads are still one listed record and one open chat each (never closed, never duplicated);
 *   4. the job-2 turns end and job 2 lands for all three; job 3 goes by message to the same chats and lands too;
 *   5. the invariant checker is clean with the live list at the end.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { assertInvariants } from './_invariants.ts';
import { makeRepo, runGit, write } from './_worktree_fixtures.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { KeeperLink } from '../../app/server/keeper/link.ts';
import { keeperBinary, KeeperClient, readKeeperInfo } from '../../app/server/keeper/client.ts';
import { pidAlive } from '../../app/server/host/host_client.ts';
import { checkInvariants } from '../../app/server/lifecycle/invariants.ts';
import { factsOfHelper, stateOf } from '../../app/server/lifecycle/state.ts';
import { hiddenFromLists, type Helper } from '../../app/server/swarm/registry.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { setSwarmEnabled } from '../../app/server/swarm/settings.ts';
import { pathOf } from '../../app/server/state/paths.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const LEADS = [
  { title: 'Level lead', owns: 'level' },
  { title: 'Design lead', owns: 'design' },
  { title: 'Tech lead', owns: 'tech' },
];
const brief = (lead: { title: string; owns: string }, extra: Json = {}): Json => ({
  title: lead.title, job: 'tests', goal: `Be the ${lead.title}: first job.`, owns: [`${lead.owns}/**`],
  done_when: 'the job is done', reply_with: 'one line', test_cmd: 'none: a test', ...extra,
});

class Lab {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-leads-update-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  readonly aibs: Aib[] = [];
  readonly swarms: Swarm[] = [];

  constructor() {
    setSwarmEnabled(this.state, true);
    runGit(this.project, 'config', 'user.name', 't');
    runGit(this.project, 'config', 'user.email', 't@t');
  }

  aib(): Aib {
    const keeper = new KeeperLink({ dataDir: this.state, orphan: null, extraArgs: ['--exit-after', '2s', '--orphan-after', '30s'] });
    const aib = new Aib({ claudeLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: this.state, port: 0, ownersDir: null }, { keeper, keeperForNew: true });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) =>
      new Connection([NODE, FAKE_UNIQUE, '--models', '--held-turn', '--not-claude'], cwd, provider, { ...(options ?? {}), env: { ...(options?.env ?? {}), PYTHONUTF8: '1' } });
    this.aibs.push(aib);
    return aib;
  }

  swarm(aib: Aib): Swarm {
    const swarm = new Swarm({ stateDir: this.state, host: aib, settings: aib.settings });
    swarm.openMs = 30_000;
    swarm.autoLandHelpers = true;
    this.swarms.push(swarm);
    return swarm;
  }

  /** The AIB stops without a word (a feed update replaces it): its chats keep running in the keeper. */
  async crash(aib: Aib, swarm: Swarm): Promise<void> {
    await swarm.stopWatching();
    aib.keeper!.disconnect();
    for (const c of aib.connections.values()) c.sessionLease?.release();
    aib.reconnectStop.set();
    await aib.historyClient()?.shutdown().catch(() => {});
  }

  async [Symbol.asyncDispose](): Promise<void> {
    for (const s of this.swarms) await s.stopWatching().catch(() => {});
    for (const a of this.aibs.reverse()) await a.close().catch(() => {});
    const info = readKeeperInfo(this.state);
    if (info && pidAlive(info.pid)) {
      try {
        const client = await KeeperClient.connect(info);
        await client.shutdown(true).catch(() => {});
        client.close();
      } catch { /* gone */ }
      await until(() => !pidAlive(info.pid), 'keeper exit', 5).catch(() => Deno.kill(info.pid, 'SIGKILL'));
    }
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
  const deadline = Date.now() + 20_000;
  while (c.busy && Date.now() < deadline) {
    for (const key of [...c.permissions.keys()]) c.permission(key, 'yes');
    await pause(50);
  }
  assert(!c.busy, 'the turn ended');
}

const inMain = (lab: Lab, file: string) => runGit(lab.project, 'ls-tree', '-r', '--name-only', 'main').split(/\r?\n/).includes(file);

/** The lead's work: a committed file in its own copy (the fake agent does no work of its own). */
function work(h: Helper, file: string): void {
  write(h.worktree.path, file, `${file}\n`);
  runGit(h.worktree.path, 'add', '--', file);
  runGit(h.worktree.path, 'commit', '-q', '-m', `job: ${file}`);
}

/** What the page and the agents read for each item: its lifecycle state, its listing, and whether it has an open chat. */
function snapshot(lab: Lab, aib: Aib, swarm: Swarm): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const h of swarm.registry.all()) {
    if (h.kind === 'subagent') continue;
    const chat = aib.connections.get(h.chat.live);
    out[h.title] = {
      state: stateOf(factsOfHelper(h, !!chat && !chat.closed)),
      registry: h.state,
      listed: !!h.listed,
      hidden: hiddenFromLists(h),
      open: !!chat && !chat.closed,
      jobs: h.reports.length,
    };
  }
  return out;
}

Deno.test({
  ...T,
  name: 'three listed leads x three jobs; job 2 messaged during job 1\'s landing; a feed update mid-job-2: every state equal, control in force, no stale Working, job 2 lands',
  async fn() {
    await keeperBinary();
    await using lab = new Lab();
    let a = lab.aib();
    let swarm = lab.swarm(a);
    const main = await a.connect('claude', lab.project, null, {});

    // 1. the user asks for three listed leads
    const gate0 = pathOf(lab.dir, 'gate-user-turn');
    await main.prompt(`gate:${gate0}`);
    assert(main.busy);
    const ids: string[] = [];
    for (const lead of LEADS) {
      const started = await swarm.tool(main.id, 'start_helper', brief(lead, { chat: true }));
      assertEquals(started[0], 200, JSON.stringify(started[1]));
      ids.push(String((started[1] as Json).helper));
    }
    Deno.writeTextFileSync(gate0, '');
    await settle(main);
    for (const id of ids) await until(() => swarm.registry.get(id)?.state === 'working', 'a lead working', 40);
    const chatOf = (id: string, aib: Aib = a) => {
      const c = aib.connections.get(swarm.registry.get(id)!.chat.live);
      assert(c && !c.closed, `${id}: its chat is open`);
      return c;
    };
    for (const id of ids) await settle(chatOf(id));

    // job 1 of each lead is committed; another landing holds the target, so all three landings queue
    assertEquals(main.landingLock('other-landing', 'test', 'Another landing', 600_000), '');
    for (const [i, id] of ids.entries()) work(swarm.registry.get(id)!, `${LEADS[i].owns}/job1.txt`);
    await swarm.poll();
    for (const id of ids) await until(async () => { await swarm.poll(); return !!swarm.registry.get(id)?.landing; }, 'the landing queued', 30);
    // job 2 for the Level lead is messaged while its job-1 landing only WAITS (queued behind another landing): it is delivered at once
    // (owner 2026-12-14: a message never waits behind a waiting landing), and job 1 still lands on release
    const during = await swarm.tool(main.id, 'message_helper', { helper: ids[0], text: 'second job for the Level lead' });
    assertEquals(during[0], 200, JSON.stringify(during[1]));
    assert(!String((during[1] as Json).delivered).startsWith('queued'), JSON.stringify(during[1]));
    assert(!inMain(lab, 'level/job1.txt'), 'job 1 is not landed yet');
    main.landingRelease('other-landing');
    const userTexts = (id: string) => chatOf(id).events.filter((e) => e.kind === 'user').map((e) => String((e.data as Json).text));
    {
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline && !(userTexts(ids[0]).some((t) => t.includes('second job for the Level lead')) && ids.every((_, i) => inMain(lab, `${LEADS[i].owns}/job1.txt`)))) {
        await swarm.poll();
        await pause(100);
      }
    }
    for (const [i] of ids.entries()) assert(inMain(lab, `${LEADS[i].owns}/job1.txt`), `${LEADS[i].title}: job 1 landed`);
    assert(userTexts(ids[0]).some((t) => t.includes('second job for the Level lead')), 'the message reached the same chat');
    await settle(chatOf(ids[0]));

    // 2. every lead is mid-job-2: the main agent messages it (the Level lead's first message was judged while the others landed, so it gets
    //    a nudge), the work is committed in the copy and the turn runs. One lead after the other, no poll between its message and its turn.
    for (const [i, id] of ids.entries()) {
      await until(async () => { await swarm.poll(); const h = swarm.registry.get(id)!; return (h.state === 'merged' || h.state === 'done') && !h.landing; }, `${LEADS[i].title} is free`, 60);
      const text = i === 0 ? 'carry on with job 2 of the Level lead' : `second job for the ${LEADS[i].title}`;
      const sent = await swarm.tool(main.id, 'message_helper', { helper: id, text });
      assertEquals(sent[0], 200, JSON.stringify(sent[1]));
      await settle(chatOf(id));
      work(swarm.registry.get(id)!, `${LEADS[i].owns}/job2.txt`);
      const gate = pathOf(lab.dir, `gate-job2-${i}`);
      await chatOf(id).prompt(`gate:${gate}`);
      assert(chatOf(id).busy, `${LEADS[i].title} works on job 2`);
    }
    await swarm.poll();
    for (const id of ids) assertEquals(swarm.registry.get(id)!.state, 'working', 'working on job 2');
    const before = snapshot(lab, a, swarm);
    for (const lead of LEADS) assertEquals(before[lead.title].state, 'working');
    await pause(800); // the keeper has every line of the turns

    // 3. the feed update: the first AIB goes away mid-job-2, a new one takes the chats over, a new swarm reads the same records
    await lab.crash(a, swarm);
    a = lab.aib();
    assertEquals(await a.adoptKeeper(), 4, 'the main chat and the three leads are taken over');
    swarm = lab.swarm(a);
    await swarm.poll();
    await swarm.poll();
    const after = snapshot(lab, a, swarm);
    assertEquals(after, before, 'every item has the state it had before the update');
    const live = (await a.liveList()) as { connections: Json[] };
    for (const c of live.connections.filter((x) => !x.closed)) {
      const control = c.control as Json;
      assertEquals(control.ok, true, `${String(c.provider)} ${String(c.id)}: its subagent control is in force (${String(control.why)})`);
      assertEquals(control.unproven, false);
    }
    const report = checkInvariants(lab.state, live as never, { strict: true });
    assertEquals(report.violations.filter((v) => v.id !== 'I4'), [], 'no invariant is broken right after the take-over (no stale Working, control in force)');
    assertEquals(swarm.registry.all().filter((h) => h.kind !== 'subagent').length, 3, 'still exactly the three leads');
    for (const id of ids) {
      const c = chatOf(id, a);
      assert(c.adopted && c.busy, `${id}: taken over, still on its job-2 turn`);
    }

    // 4. the job-2 turns end and job 2 lands; job 3 goes by message to the same chats and lands too
    for (const i of ids.keys()) Deno.writeTextFileSync(pathOf(lab.dir, `gate-job2-${i}`), '');
    for (const id of ids) await until(() => !chatOf(id, a).busy, 'the job-2 turn ended', 30);
    {
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline && !ids.every((_, i) => inMain(lab, `${LEADS[i].owns}/job2.txt`))) {
        await swarm.poll();
        await pause(100);
      }
    }
    for (const [i] of ids.entries()) assert(inMain(lab, `${LEADS[i].owns}/job2.txt`), `${LEADS[i].title}: job 2 landed after the update`);
    const mainB = a.connections.get(main.id)!;
    for (const [i, id] of ids.entries()) {
      await until(async () => { await swarm.poll(); const h = swarm.registry.get(id)!; return h.state === 'merged' && !h.landing; }, `${LEADS[i].title} landed`, 60);
      const sent = await swarm.tool(mainB.id, 'message_helper', { helper: id, text: `third job for the ${LEADS[i].title}` });
      assertEquals(sent[0], 200, JSON.stringify(sent[1]));
      await settle(chatOf(id, a));
      work(swarm.registry.get(id)!, `${LEADS[i].owns}/job3.txt`);
    }
    {
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline && !ids.every((_, i) => inMain(lab, `${LEADS[i].owns}/job3.txt`))) {
        await swarm.poll();
        await pause(100);
      }
    }
    for (const [i] of ids.entries()) assert(inMain(lab, `${LEADS[i].owns}/job3.txt`), `${LEADS[i].title}: job 3 landed`);
    for (const h of swarm.registry.all().filter((x) => x.kind !== 'subagent')) {
      assert(h.listed && !h.ended, `${h.title}: still the owner's listed chat, never closed by AIB`);
    }
    assertEquals(swarm.registry.all().filter((h) => h.kind !== 'subagent').length, 3);

    // 5. the invariant checker, with the live list
    assertInvariants(lab.state, (await a.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'a lead whose agent died during the update is stopped (AIB restarted) once its session is not there, never Working with no session, its work kept and not landed by itself',
  async fn() {
    await keeperBinary();
    await using lab = new Lab();
    let a = lab.aib();
    let swarm = lab.swarm(a);
    const main = await a.connect('claude', lab.project, null, {});
    const gate0 = pathOf(lab.dir, 'gate-user-turn');
    await main.prompt(`gate:${gate0}`);
    const started = await swarm.tool(main.id, 'start_helper', brief(LEADS[0], { chat: true }));
    assertEquals(started[0], 200, JSON.stringify(started[1]));
    const id = String((started[1] as Json).helper);
    Deno.writeTextFileSync(gate0, '');
    await settle(main);
    await until(() => swarm.registry.get(id)?.state === 'working', 'the lead working', 40);
    const lead = a.connections.get(swarm.registry.get(id)!.chat.live)!;
    await settle(lead);
    work(swarm.registry.get(id)!, 'level/job1.txt');
    await lead.prompt(`gate:${pathOf(lab.dir, 'never')}`); // the job runs
    assert(lead.busy);
    await pause(800);
    const pid = lead.process!.pid;
    await lab.crash(a, swarm);
    Deno.kill(pid, 'SIGKILL'); // the lead's agent dies while no AIB is there to see it (an update, a crash of the session)
    await pause(1500);
    a = lab.aib();
    assertEquals(await a.adoptKeeper(), 1, 'only the main chat has a live agent to take over');
    swarm = lab.swarm(a);
    swarm.sessionConfirmS = 0.5; // the grace of a take-over, shortened for the test
    await swarm.poll();
    assertEquals(swarm.registry.get(id)!.state, 'working', 'inside the grace it is not judged yet');
    await pause(900);
    await until(async () => {
      await swarm.poll();
      return swarm.registry.get(id)!.state === 'stopped';
    }, 'the lead with no session is stopped', 20);
    const h = swarm.registry.get(id)!;
    assertEquals(stateOf(factsOfHelper(h, false)), 'stopped', 'state 8: stopped, with its work kept');
    assert(h.reason.includes('AIB restarted'), h.reason);
    assert(h.listed && !hiddenFromLists(h), "still the owner's listed lead");
    for (let i = 0; i < 4; i++) {
      await swarm.poll();
      await pause(150);
    }
    assert(!inMain(lab, 'level/job1.txt'), 'a stopped item never lands by itself');
    assert(!swarm.registry.get(id)!.landing, 'and is not queued for landing');
    const report = checkInvariants(lab.state, (await a.liveList()) as never, { strict: true });
    assertEquals(report.violations.filter((v) => v.id !== 'I4'), [], 'no stale Working remains');
  },
});
