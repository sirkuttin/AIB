/**
 * Owner bug 2026-12-09 (D2Roguerected): three "lead" helpers the owner asked for as visible chats (Level, Design, Tech). Each did a
 * first job and AIB landed it; the main agent then could not give them their next job (the helper `message` action refused merged
 * helpers), so it started duplicate helpers, and the owner saw idle leads on the left and the duplicates running on the right.
 *
 * The owner's workflow end to end, through a real AIB (Aib, Swarm, real git, fake agents), nothing stubbed on the chat side:
 *   1. the main chat starts three listed lead chats on the user's turn;
 *   2. each does a first job and lands: still one open chat per lead, listed, nothing duplicated;
 *   3. a second job by `message`: the same chat works again (listed, one record), on a fresh copy of main, and lands again;
 *   4. AIB restarts (the chats are opened again): a third job still goes to the same chats and lands;
 *   5. the main agent never gets a second helper for a role that has an open lead; a discarded or closed lead is refused plainly.
 * Windows paths here; the WSL flow is wsl_helpers_test.ts (leadFollowUp over the fake distro, and the real distro e2e).
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, holdHooks, NODE, pause, until } from './_connection.ts';
import { makeRepo, runGit, write } from './_worktree_fixtures.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { hiddenFromLists, type Helper } from '../../app/server/swarm/registry.ts';
import { newLanding } from '../../app/server/swarm/service.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { setSwarmEnabled } from '../../app/server/swarm/settings.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { removeWorktreeSafe } from '../../app/server/worktrees/safe_remove.ts';

const pathExists = (p: string): boolean => {
  try {
    Deno.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};
import { HELPER_RULE } from '../../app/server/acp/prompts.ts';
import { assertInvariants } from './_invariants.ts';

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

class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-leads-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  aib!: Aib;
  swarm!: Swarm;
  #agents = 0;

  constructor() {
    setSwarmEnabled(this.state, true);
    runGit(this.project, 'config', 'user.name', 't');
    runGit(this.project, 'config', 'user.email', 't@t');
    this.boot();
  }

  /** A fresh AIB over the same state folder: what a restart of the app gives (its chats are opened again by the test). */
  boot(): void {
    const aib = new Aib({ stateDir: this.state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) => {
      const log = pathOf(this.dir, `agent-${++this.#agents}.log`);
      const env = { ...(options?.env ?? {}), FAKE_ACP_LOG: log, PYTHONUTF8: '1' };
      const c = new Connection([NODE, FAKE_UNIQUE, '--models'], cwd, provider, { ...(options ?? {}), env });
      return provider === 'claude' ? holdHooks(c) : c; // a Claude chat as production runs it: a landing holds its calls in the hook (R9)
    };
    this.aib = aib;
    this.swarm = new Swarm({ stateDir: this.state, host: aib, settings: aib.settings });
    this.swarm.openMs = 30_000;
    this.swarm.autoLandHelpers = true;
  }

  async restart(): Promise<void> {
    await this.swarm.stopWatching();
    await this.aib.close().catch(() => {});
    this.boot();
  }

  /** The user's turn in the main chat, held open: while it runs, `chat: true` is allowed (AIB checks that the user started the turn). */
  async userTurn(main: Connection): Promise<() => Promise<void>> {
    const gate = pathOf(this.dir, `gate-${Math.random().toString(36).slice(2)}`);
    await main.prompt(`gate:${gate}`);
    assert(main.busy, 'the main chat runs the user turn');
    return async () => {
      Deno.writeTextFileSync(gate, '');
      await settle(main);
    };
  }

  helpers(): Helper[] {
    return this.swarm.registry.all().filter((h) => h.kind !== 'subagent');
  }

  chatOf(h: Helper): Connection {
    const live = this.swarm.registry.get(h.id)!.chat.live;
    const c = this.aib.connections.get(live);
    assert(c && !c.closed, `${h.title}: its chat is open`);
    return c;
  }

  /** The state the left list and Activity read: one listed record per lead, never hidden, one chat each. */
  assertOneChatPerLead(): void {
    const all = this.helpers();
    assertEquals(all.map((h) => h.title).sort(), LEADS.map((l) => l.title).sort(), 'exactly the three leads, no duplicate helper of any role');
    for (const h of all) {
      assert(h.listed && h.byUser, `${h.title} is the owner's listed chat`);
      assertEquals(hiddenFromLists(h), false, `${h.title} shows on the left`);
      assert(!h.ended, `${h.title}: AIB did not end its chat`);
      this.chatOf(h);
    }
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
  const deadline = Date.now() + 20_000;
  while (c.busy && Date.now() < deadline) {
    for (const key of [...c.permissions.keys()]) c.permission(key, 'yes');
    await pause(50);
  }
  assert(!c.busy, 'the turn ended');
}

const inMain = (box: Box, file: string) => runGit(box.project, 'ls-tree', '-r', '--name-only', 'main').split(/\r?\n/).includes(file);

/** The lead's work: a committed file in its own copy (the fake agent does no work of its own). */
function work(h: Helper, file: string): void {
  write(h.worktree.path, file, `${file}\n`);
  runGit(h.worktree.path, 'add', '--', file);
  runGit(h.worktree.path, 'commit', '-q', '-m', `job: ${file}`);
}

async function landed(box: Box, ids: string[], reports: Map<string, number>, what: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await box.swarm.poll();
    const done = ids.every((id) => {
      const h = box.swarm.registry.get(id)!;
      return h.state === 'merged' && !h.landing && h.reports.length > (reports.get(id) ?? 0) && h.reports.every((r) => r.delivered);
    });
    if (done) return;
    await pause(100);
  }
  throw new Error(`${what}: not landed in time: ${JSON.stringify(ids.map((id) => [id, box.swarm.registry.get(id)?.state]))}`);
}

Deno.test({
  ...T,
  name: "the owner's lead workflow: three listed leads land, take second and third jobs by message in the same chats, across a restart; never a duplicate",
  async fn() {
    await using box = new Box();
    let main = await box.aib.connect('claude', box.project, null, {});
    const mainSession = main.sessionId!;

    // 1. the user asks for three leads they can see: three listed chats
    const release = await box.userTurn(main);
    const ids: string[] = [];
    for (const lead of LEADS) {
      const started = await box.swarm.tool(main.id, 'start_helper', brief(lead, { chat: true }));
      assertEquals(started[0], 200, JSON.stringify(started[1]));
      ids.push(String((started[1] as Json).helper));
    }
    await release();
    for (const id of ids) await until(() => box.swarm.registry.get(id)?.state === 'working', 'a lead working', 30);
    for (const id of ids) await settle(box.chatOf(box.swarm.registry.get(id)!));
    box.assertOneChatPerLead();

    // 2. each does its first job and lands; each is still one open, listed chat
    const reports = new Map<string, number>();
    for (const [i, id] of ids.entries()) work(box.swarm.registry.get(id)!, `${LEADS[i].owns}/job1.txt`);
    await landed(box, ids, reports, 'job 1');
    for (const [i] of ids.entries()) assert(inMain(box, `${LEADS[i].owns}/job1.txt`), `${LEADS[i].title}: job 1 is in main`);
    box.assertOneChatPerLead();
    const chatIds = ids.map((id) => box.swarm.registry.get(id)!.chat.lasting);

    // 3. the main agent gives each lead a second job with `message`: the same chat works again, on a fresh copy of main
    for (const [i, id] of ids.entries()) {
      reports.set(id, box.swarm.registry.get(id)!.reports.length);
      const before = box.swarm.registry.get(id)!;
      const sent = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: `second job for the ${LEADS[i].title}` });
      assertEquals(sent[0], 200, JSON.stringify(sent[1]));
      const now = box.swarm.registry.get(id)!;
      assertEquals(now.state, 'working', `${now.title} works again`);
      assertEquals(now.merge, null, 'a new landing cycle');
      assertEquals(now.chat.lasting, before.chat.lasting, 'the same chat');
      assertEquals(now.worktree.branch, before.worktree.branch);
      assertEquals(hiddenFromLists(now), false);
      assert(now.listed, 'still listed: Activity shows it under its own name, without "Add to chat list"');
      // a fresh copy of main: it holds what every lead landed so far, and starts from main's tip
      assertEquals(runGit(now.worktree.path, 'rev-parse', 'HEAD').trim(), runGit(box.project, 'rev-parse', 'main').trim(), 'starts from main now');
      for (const [j] of LEADS.entries()) assert(inMain(box, `${LEADS[j].owns}/job1.txt`));
      await settle(box.chatOf(now));
      box.assertOneChatPerLead();
    }
    for (const [i, id] of ids.entries()) work(box.swarm.registry.get(id)!, `${LEADS[i].owns}/job2.txt`);
    await landed(box, ids, reports, 'job 2');
    for (const [i] of ids.entries()) assert(inMain(box, `${LEADS[i].owns}/job2.txt`), `${LEADS[i].title}: job 2 landed`);
    box.assertOneChatPerLead();

    // 4. AIB restarts; the chats are opened again; a third job still goes to the same chats and lands
    await box.restart();
    main = await box.aib.connect('claude', box.project, mainSession, {});
    for (const lasting of chatIds) {
      const h = box.helpers().find((x) => x.chat.lasting === lasting)!;
      await box.aib.connect(h.chat.provider, h.worktree.path, lasting.slice(lasting.indexOf(':') + 1), {});
    }
    await box.swarm.poll();
    for (const [i, id] of ids.entries()) {
      reports.set(id, box.swarm.registry.get(id)!.reports.length);
      const sent = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: `third job for the ${LEADS[i].title}` });
      assertEquals(sent[0], 200, JSON.stringify(sent[1]));
      assertEquals(box.swarm.registry.get(id)!.chat.lasting, chatIds[i], 'still the same chat');
      await settle(box.chatOf(box.swarm.registry.get(id)!));
    }
    for (const [i, id] of ids.entries()) work(box.swarm.registry.get(id)!, `${LEADS[i].owns}/job3.txt`);
    await landed(box, ids, reports, 'job 3');
    for (const [i] of ids.entries()) assert(inMain(box, `${LEADS[i].owns}/job3.txt`), `${LEADS[i].title}: job 3 landed`);
    box.assertOneChatPerLead();

    // 5. the main agent never gets a second helper for a role with an open lead; the refusal says what to do
    for (const title of ['Design lead: kill-rate gap and threat spikes', 'Tech lead', 'Level lead - next pass']) {
      for (const chat of [false, true]) {
        const release2 = chat ? await box.userTurn(main) : async () => {};
        const again = await box.swarm.tool(main.id, 'start_helper', brief({ title, owns: 'extra' }, chat ? { chat: true } : {}));
        await release2();
        assert(again[0] >= 400, `${title} (chat ${chat}) is refused: ${JSON.stringify(again[1])}`);
        const said = String((again[1] as Json).error);
        assert(said.includes('message') && said.includes('Do not start a second helper'), said);
      }
    }
    assertEquals(box.helpers().length, 3, 'still exactly the three leads');
    // a role with no lead yet is still started as before
    const other = await box.swarm.tool(main.id, 'start_helper', brief({ title: 'Sound lead', owns: 'sound' }));
    assertEquals(other[0], 200, JSON.stringify(other[1]));
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'message to a landed helper: discarded and closed ones are refused in plain words; a landed unlisted helper whose chat was ended says to start a new one',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const release = await box.userTurn(main);
    const started = await box.swarm.tool(main.id, 'start_helper', brief(LEADS[1], { chat: true }));
    await release();
    const id = String((started[1] as Json).helper);
    await until(() => box.swarm.registry.get(id)?.state === 'working', 'working', 30);
    await settle(box.chatOf(box.swarm.registry.get(id)!));
    work(box.swarm.registry.get(id)!, 'design/a.txt');
    await landed(box, [id], new Map(), 'first job');
    const h = box.swarm.registry.get(id)!;
    // closed chat of a helper that is not a listed lead: nothing to message (a listed lead reopens, see its own test)
    await box.swarm.registry.patch(id, { listed: false, chat: { ...h.chat, live: '', lasting: 'claude:nope' } });
    const closed = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'next' });
    assert(closed[0] >= 400);
    assert(String((closed[1] as Json).error).includes('Start a new helper'), JSON.stringify(closed[1]));
    await box.swarm.registry.patch(id, { listed: true, chat: h.chat });
    // discarded
    await box.swarm.registry.patch(id, { state: 'discarded' });
    const gone = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'next' });
    assert(gone[0] >= 400 && String((gone[1] as Json).error).includes('discarded'), JSON.stringify(gone[1]));
  },
});

Deno.test({
  ...T,
  name: "owner rule 2026-12-14: a message to a lead whose landing only WAITS (queued) is delivered at once; the earlier work still lands correctly",
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const release = await box.userTurn(main);
    const started = await box.swarm.tool(main.id, 'start_helper', brief(LEADS[0], { chat: true }));
    await release();
    const id = String((started[1] as Json).helper);
    await until(() => box.swarm.registry.get(id)?.state === 'working', 'working', 30);
    await settle(box.chatOf(box.swarm.registry.get(id)!));
    work(box.swarm.registry.get(id)!, 'level/job1.txt');
    // the head's own long job (another landing lock stands in for a background process) keeps this lead's landing queued
    assertEquals(main.landingLock('other-landing', 'test', 'Another landing', 600_000), '');
    await box.swarm.poll();
    await until(() => box.swarm.registry.get(id)?.landing?.stage === 'queued', 'the landing queued', 20);
    const lead = box.swarm.registry.get(id)!;
    const userTexts = () => box.chatOf(lead).events.filter((e) => e.kind === 'user').map((e) => String((e.data as Json).text));
    const sent = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'wind down now' });
    assertEquals(sent[0], 200, JSON.stringify(sent[1]));
    assert(!String((sent[1] as Json).delivered).startsWith('queued'), `delivered, not held: ${JSON.stringify(sent[1])}`);
    assertEquals(box.swarm.registry.get(id)!.waitingMessages ?? [], [], 'nothing waits in the record');
    assert(userTexts().some((t) => t.includes('wind down now')), 'the lead got it at once, while its landing still waited');
    assert(!inMain(box, 'level/job1.txt'), 'not landed yet');
    // the wait ends: the earlier work lands (the lead is idle again after its short turn; its branch holds the job)
    await settle(box.chatOf(lead));
    main.landingRelease('other-landing');
    await landed(box, [id], new Map(), 'job 1');
    assert(inMain(box, 'level/job1.txt'), 'the earlier work landed');
    assertEquals(box.swarm.registry.get(id)!.waitingMessages ?? [], [], 'delivered once');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: "owner rule 2026-12-14: a message during the landing's real merge seconds is held and delivered right after; old queued ones flush while a landing only waits",
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const release = await box.userTurn(main);
    const started = await box.swarm.tool(main.id, 'start_helper', brief(LEADS[0], { chat: true }));
    await release();
    const id = String((started[1] as Json).helper);
    await until(() => box.swarm.registry.get(id)?.state === 'working', 'working', 30);
    await settle(box.chatOf(box.swarm.registry.get(id)!));
    const lead = box.swarm.registry.get(id)!;
    const userTexts = () => box.chatOf(lead).events.filter((e) => e.kind === 'user').map((e) => String((e.data as Json).text));
    // the merge is running (stage 'landing'): the message is held in the record with a plain answer
    await box.swarm.registry.patch(id, { landing: { ...newLanding('merge', 'tool', Date.now(), 0), stage: 'landing' } });
    const held = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'during the merge' });
    assertEquals(held[0], 200, JSON.stringify(held[1]));
    assert(String((held[1] as Json).delivered).includes('few seconds while its work lands'), JSON.stringify(held[1]));
    assertEquals(box.swarm.registry.get(id)!.waitingMessages?.length, 1, 'held');
    assert(!userTexts().some((t) => t.includes('during the merge')), 'not delivered while the merge runs');
    // the landing is only waiting now, with an older held message in the record: both are flushed at the next poll
    await box.swarm.registry.update(id, (cur) => (cur ? { ...cur, landing: { ...newLanding('merge', 'tool', Date.now(), 0), waitsFor: 'its turn' }, waitingMessages: [...(cur.waitingMessages ?? []), { text: 'older held one', at: Date.now() / 1000 }] } : null));
    assertEquals(main.landingLock('other-landing', 'test', 'Another landing', 600_000), '');
    const flushed = () => userTexts().some((t) => t.includes('during the merge')) && (box.swarm.registry.get(id)!.waitingMessages ?? []).length === 0;
    for (let i = 0; i < 40 && !flushed(); i++) {
      await box.swarm.poll();
      await pause(100);
    }
    assert(flushed(), JSON.stringify([userTexts(), box.swarm.registry.get(id)!.waitingMessages]));
    // the second one went the normal way too (steered into the first one's running turn): nothing waits any more
    assertEquals(box.swarm.registry.get(id)!.waitingMessages ?? [], [], 'the queue is empty');
    main.landingRelease('other-landing');
  },
});

Deno.test('the helper rule tells the main agent to give follow-up work to the existing helper with message', () => {
  assert(/message/.test(HELPER_RULE) && /never a new helper/.test(HELPER_RULE), HELPER_RULE);
  assert(/reported or landed stays open/.test(HELPER_RULE), HELPER_RULE);
});

Deno.test({
  ...T,
  name: "during a lead's landing its OWN chat is locked too (an owner prompt typed in it waits), together with every chat of the folder",
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const release = await box.userTurn(main);
    const started = await box.swarm.tool(main.id, 'start_helper', brief(LEADS[0], { chat: true }));
    await release();
    const id = String((started[1] as Json).helper);
    await until(() => box.swarm.registry.get(id)?.state === 'working', 'working', 30);
    const leadChat = box.chatOf(box.swarm.registry.get(id)!);
    await settle(leadChat);
    const locked: string[] = [];
    const own = box.aib.liveCall.bind(box.aib);
    box.aib.liveCall = (name, body) => {
      if (name === 'landing-lock') locked.push(String((body as Json).id));
      return own(name, body);
    };
    work(box.swarm.registry.get(id)!, 'level/own.txt');
    await landed(box, [id], new Map(), 'the landing');
    assert(inMain(box, 'level/own.txt'));
    assert(locked.includes(main.id), "the folder's chat was locked");
    assert(locked.includes(leadChat.id), "the lead's own chat was locked");
    assertEquals(leadChat.landing, null, 'and let go');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'each job of a lead keeps its own result and Undo: undoing job 1 after job 2 landed reverts only job 1',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const release = await box.userTurn(main);
    const started = await box.swarm.tool(main.id, 'start_helper', brief(LEADS[0], { chat: true }));
    await release();
    const id = String((started[1] as Json).helper);
    await until(() => box.swarm.registry.get(id)?.state === 'working', 'working', 30);
    await settle(box.chatOf(box.swarm.registry.get(id)!));
    const reports = new Map<string, number>();
    work(box.swarm.registry.get(id)!, 'level/job1.txt');
    await landed(box, [id], reports, 'job 1');
    const job1 = box.swarm.registry.get(id)!.merge!;
    reports.set(id, box.swarm.registry.get(id)!.reports.length);
    const sent = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'second job' });
    assertEquals(sent[0], 200, JSON.stringify(sent[1]));
    const mid = box.swarm.registry.get(id)!;
    assertEquals(mid.merge, null, 'job 2 has no result yet');
    assertEquals(mid.jobs?.length, 1, 'job 1 keeps its result');
    assertEquals(mid.jobs![0].merge.landed, job1.landed);
    assertEquals(mid.worktree.start, runGit(box.project, 'rev-parse', 'main').trim(), 'the lead starts from the current main');
    await settle(box.chatOf(mid));
    work(box.swarm.registry.get(id)!, 'level/job2.txt');
    await landed(box, [id], reports, 'job 2');
    const job2 = box.swarm.registry.get(id)!.merge!;
    assert(job2.landed !== job1.landed, 'two different landings');
    assert(inMain(box, 'level/job1.txt') && inMain(box, 'level/job2.txt'));

    // Undo of job 1 (the page sends the job number): only job 1's files go
    const undone = await box.swarm.undo(id, 1);
    assertEquals(undone[0], 200, JSON.stringify(undone[1]));
    assert(!inMain(box, 'level/job1.txt'), 'job 1 is reverted');
    assert(inMain(box, 'level/job2.txt'), 'job 2 stays');
    const now = box.swarm.registry.get(id)!;
    assert(now.jobs![0].merge.undo, 'job 1 is marked undone');
    assertEquals(now.merge?.landed, job2.landed, "job 2's result is untouched");
    assertEquals(now.merge?.undo, null, 'job 2 is not undone');
    assertEquals(now.state, 'merged', 'the lead still shows its latest job landed');
    // Merge again of job 1 puts it back, still without touching job 2
    const again = await box.swarm.mergeAgain(id, 1);
    assertEquals(again[0], 200, JSON.stringify(again[1]));
    assert(inMain(box, 'level/job1.txt') && inMain(box, 'level/job2.txt'));
    // no job number: the latest job (job 2)
    const last = await box.swarm.undo(id);
    assertEquals(last[0], 200, JSON.stringify(last[1]));
    assert(!inMain(box, 'level/job2.txt') && inMain(box, 'level/job1.txt'), 'the latest job goes, job 1 stays');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'a closed lead reopens when the main agent messages it, even after its copy was removed, and lands its next job; it never blocks its role',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    const release = await box.userTurn(main);
    const started = await box.swarm.tool(main.id, 'start_helper', brief(LEADS[1], { chat: true }));
    await release();
    const id = String((started[1] as Json).helper);
    await until(() => box.swarm.registry.get(id)?.state === 'working', 'working', 30);
    await settle(box.chatOf(box.swarm.registry.get(id)!));
    const reports = new Map<string, number>();
    work(box.swarm.registry.get(id)!, 'design/a.txt');
    await landed(box, [id], reports, 'job 1');
    const lead = box.swarm.registry.get(id)!;
    // the chat is closed (the owner closed it); AIB's cleanup may take the landed copy
    await box.chatOf(lead).close();
    for (let i = 0; i < 5; i++) {
      await box.swarm.poll();
      await pause(100);
    }
    // its copy is gone (AIB's cleanup, or the owner): removed the link-safe way
    await removeWorktreeSafe(lead.worktree.path, box.project);
    assert(!pathExists(lead.worktree.path), 'its copy is gone');
    // a new commit lands on main meanwhile: the reopened lead starts from it
    write(box.project, 'other.txt', 'x\n');
    runGit(box.project, 'add', '--', 'other.txt');
    runGit(box.project, 'commit', '-q', '-m', 'main moves on');
    reports.set(id, box.swarm.registry.get(id)!.reports.length);
    const sent = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'next job after you were closed' });
    assertEquals(sent[0], 200, JSON.stringify(sent[1]));
    const now = box.swarm.registry.get(id)!;
    assertEquals(now.state, 'working', 'it works again');
    assertEquals(now.chat.lasting, lead.chat.lasting, 'the same session');
    assert(now.listed, 'still listed');
    assertEquals(runGit(now.worktree.path, 'rev-parse', 'HEAD').trim(), runGit(box.project, 'rev-parse', 'main').trim(), 'a copy cut from the current main');
    await settle(box.chatOf(now));
    work(now, 'design/b.txt');
    await landed(box, [id], reports, 'job 2');
    assert(inMain(box, 'design/a.txt') && inMain(box, 'design/b.txt'));
    assertEquals(box.swarm.registry.get(id)!.jobs?.length, 1);
    assertEquals(box.helpers().length, 1, 'one lead, no duplicate');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});
