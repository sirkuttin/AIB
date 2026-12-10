/**
 * Agent work lifecycle S2 (design 3, review R6 R8 R9 R11): ONE landing path, one gate. The scenarios of the design (a)-(g), through a
 * real AIB (Aib, Swarm, real git, the fake agent as the lead), with the lifecycle invariant checker at the end of each:
 *   (a) a builder finishes while the lead runs a long turn and a stale background marker sits on it: it lands in under a minute
 *   (b) a conflict: not landed, in work_list, the lead woken once
 *   (c) a resumed subagent lands again
 *   (d) the parent chat is closed: it still lands, and the outcome reaches the project's main chat when one opens
 *   (e) the lead's work was merged by hand: landed (by hand) within 2 minutes, the OPEN lead keeps its worktree
 *   (f) a copy chat's merge_into_project goes through the same queue and the same target guard
 *   (g) a take-over mid-landing finishes the journal once; a distro that went away mid-landing is waited for (wsl_helpers_test.ts)
 * Plus the deadline (5 minutes, queued only), the natural-end rule and the lead's own chat locked during its landing (S1 review gaps 4
 * and 5), and the pure gate (R8, R9).
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { makeRepo, read, runGit, write } from './_worktree_fixtures.ts';
import { assertInvariants } from './_invariants.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { readHandoffs } from '../../app/server/swarm/handoff.ts';
import type { Helper } from '../../app/server/swarm/registry.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { readSubagents, type SubagentRecord } from '../../app/server/subagents/service.ts';
import { chatReason, type ChatFacts, gate } from '../../app/server/worktrees/landing_gate.ts';
import { deadlineDue, enqueueEntry, LAND_DEADLINE_S, retryDue, TargetLocks } from '../../app/server/worktrees/landing_queue.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };

class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-one-landing-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  readonly aib: Aib;
  swarm: Swarm;
  n = 0;

  constructor() {
    runGit(this.project, 'config', 'user.name', 't');
    runGit(this.project, 'config', 'user.email', 't@t');
    runGit(this.project, 'config', 'core.autocrlf', 'false');
    const aib = new Aib({ stateDir: this.state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) =>
      new Connection([NODE, FAKE_UNIQUE, '--models'], cwd, provider, { ...(options ?? {}), env: { ...(options?.env ?? {}), PYTHONUTF8: '1' } });
    this.aib = aib;
    this.swarm = this.newSwarm();
  }

  newSwarm(): Swarm {
    return new Swarm({ stateDir: this.state, host: this.aib, settings: this.aib.settings });
  }

  /** A subagent's worktree and record as subagents/service.ts makes them (S = the folder's HEAD), with `file` changed in it. */
  subagent(
    chat: string,
    file: string,
    body: string,
    state: 'done' | 'stopped' | 'running' = 'done',
    more: Partial<SubagentRecord> & { files?: Record<string, string>; commit?: boolean } = {},
  ): { id: string; path: string } {
    const n = ++this.n;
    const root = this.aib.subagents!.root;
    const hash = wt.repoHash(this.project);
    const slug = `sub-test${n}`;
    const path = pathOf(root, hash, slug);
    Deno.mkdirSync(pathOf(root, hash), { recursive: true });
    const s = runGit(this.project, 'rev-parse', 'HEAD').trim();
    runGit(this.project, 'worktree', 'add', '-q', '-b', `studio/${slug}`, path, s);
    runGit(this.project, 'worktree', 'lock', '--reason', 'AIB subagent', path);
    const { files, commit, ...fields } = more;
    if (file) write(path, file, body);
    for (const [name, text] of Object.entries(files ?? {})) write(path, name, text);
    if (commit) {
      runGit(path, 'add', '-A');
      runGit(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'sub work');
    }
    const id = `sa_test${n}`;
    const all = readSubagents(this.state);
    all[id] = {
      id,
      kind: 'subagent',
      chat,
      lasting: '',
      project: this.project,
      folder: this.project,
      slug,
      branch: `studio/${slug}`,
      path,
      snapshot: s,
      tree: '',
      state,
      toolUseId: `toolu_${n}`,
      agentId: `agent${n}`,
      agentType: 'general-purpose',
      description: `sub ${n}`,
      createdAt: Date.now() / 1000,
      ...(state === 'done' ? { doneAt: Date.now() / 1000 } : state === 'stopped' ? { stoppedAt: Date.now() / 1000, stoppedWhy: 'the turn was stopped' } : {}),
      ...fields,
    };
    Deno.writeTextFileSync(pathOf(this.state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: all }));
    return { id, path };
  }

  /** A finished lead's copy (a helper record) whose chat is the open chat `chatLive`, listed. */
  async lead(parent: string, chatLive: string, file: string, body: string): Promise<{ id: string; path: string; branch: string }> {
    const n = ++this.n;
    const hash = wt.repoHash(this.project);
    const id = `h_test${String(n).padStart(4, '0')}`;
    const path = pathOf(this.state, 'worktrees', hash, `helper-test${n}`);
    Deno.mkdirSync(pathOf(this.state, 'worktrees', hash), { recursive: true });
    const start = runGit(this.project, 'rev-parse', 'HEAD').trim();
    const branch = `studio/helper-test${n}`;
    runGit(this.project, 'worktree', 'add', '-q', '-b', branch, path, start);
    write(path, file, body);
    runGit(path, 'add', '-A');
    runGit(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'lead work');
    await new wt.Registry(this.state).put(`k${n}`, { path, project: this.project, branch, status: 'ready', session: '' } as never);
    const now = Date.now() / 1000;
    const rec = {
      id,
      title: `lead ${n}`,
      project: this.project,
      parent: { live: parent, lasting: '' },
      chat: { live: chatLive, lasting: '', provider: 'claude', model: '', mode: '' },
      brief: { goal: '', owns: [], avoid: [], done_when: '', reply_with: '', test_cmd: '', read_only: false, context_files: [] },
      picked_by: 'main agent',
      rule: '',
      why: '',
      worktree: { path, branch, base: 'main', start },
      state: 'done',
      reason: '',
      createdAt: now,
      endedAt: now,
      turnEndedAt: '',
      cursor: 0,
      reports: [],
      merge: null,
      notes: [],
      listed: true,
      byUser: true,
    } as unknown as Helper;
    await this.swarm.registry.update(id, () => rec);
    return { id, path, branch };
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

const log = (project: string) => runGit(project, 'log', '--format=%s', '-n', '20');
const exists = (p: string) => {
  try {
    Deno.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};
const notes = (c: Connection) => c.events.filter((e) => e.kind === 'studio_note').map((e) => String((e.data as Json).message));

async function settle(c: Connection): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (c.busy && Date.now() < deadline) {
    for (const key of [...c.permissions.keys()]) c.permission(key, 'yes');
    await pause(50);
  }
  assert(!c.busy, 'the turn ended');
}

/** A turn of the fake agent that runs until the returned function is called. */
async function holdTurn(box: Box, c: Connection, name: string): Promise<() => Promise<void>> {
  const gateFile = pathOf(box.dir, `gate-${name}`);
  await c.prompt(`gate:${gateFile}`);
  assert(c.busy, 'the turn runs');
  return async () => {
    Deno.writeTextFileSync(gateFile, '');
    await until(() => !c.busy, 'the held turn ended', 15);
  };
}

/** An edit call of the main agent that stays open (a Claude-style Edit waiting for its approval). */
async function holdEdit(c: Connection): Promise<() => Promise<void>> {
  await c.prompt('allowedit:src/held.ts');
  await until(() => c.permissions.size > 0, 'the edit call is open', 15);
  return () => settle(c);
}

/** Every line that reaches a chat: steer / queue wakes and next-prompt lines. */
function told(box: Box): { op: string; id: string; text: string }[] {
  const out: { op: string; id: string; text: string }[] = [];
  const own = box.aib.liveCall.bind(box.aib);
  box.aib.liveCall = (name, body) => {
    if (name === 'steer' || name === 'queue') out.push({ op: name, id: String((body as Json).id), text: String((body as Json).text) });
    if (name === 'prompt-context') out.push({ op: name, id: String((body as Json).id), text: String((body as Json).line) });
    return own(name, body);
  };
  return out;
}

async function polls(box: Box, n = 3): Promise<void> {
  for (let i = 0; i < n; i++) await box.swarm.poll();
}

const invariants = async (box: Box) => assertInvariants(box.state, (await box.aib.liveList()) as never);

// ---- (a) ----------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '(a) a builder finishes while the lead runs a long turn behind a stale background marker: it lands in under a minute',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const release = await holdTurn(box, main, 'long');
    // the stale marker of 2026-12-08: a background shell whose processes nothing can list, and a background subagent
    const now = main.$now();
    const tool = (task: string, extra: Json = {}) => ({ task, state: 'running', procs: null, stoppable: false, since: now, at: now, endedAt: null, ...extra });
    main.$bgShells.set('task1', null);
    main.$shellSince.set('task1', now - 20);
    main.$bgTools.set('toolu_shell', tool('task1') as never);
    main.$bgTools.set('toolu_agent', tool('helper:x', { helper: 'x' }) as never);
    const t0 = Date.now();
    box.subagent(main.id, 'a.txt', 'a\n');
    await polls(box, 2);
    await until(() => log(box.project).includes('AIB: subagent sub 1'), 'landed behind the marker', 30);
    assert(Date.now() - t0 < 60_000, 'landed in under a minute');
    assert(main.busy, "the lead's turn was still running: it did not have to end first");
    await release();
    await invariants(box);
  },
});

// ---- (b) ----------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '(b) a conflict: not landed, listed in work_list, the lead woken once',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const lines = told(box);
    const { id } = box.subagent(main.id, 'tracked.txt', 'the subagent version\n', 'done', { description: 'Clash' });
    write(box.project, 'tracked.txt', 'the main version\n');
    runGit(box.project, 'commit', '-q', '-am', 'main moved on');
    await polls(box, 2);
    await until(() => lines.some((l) => l.text.includes('did not land')), 'the conflict wake', 15);
    await settle(main);
    await polls(box, 4);
    assertEquals(lines.filter((l) => l.text.includes('Clash') && l.op !== 'prompt-context').length, 1, JSON.stringify(lines));
    assertEquals(readHandoffs(box.state)[id]?.why, 'conflict');
    const [, list] = await box.swarm.tool(main.id, 'unlanded_work', { action: 'list' });
    assertEquals(((list as Json).items as Json[]).map((i) => i.work), [id], 'work_list shows it');
    assertEquals(box.swarm.registry.get(id)?.state, 'failed');
    await invariants(box);
  },
});

// ---- (c) ----------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '(c) a resumed subagent lands again, with one queue entry per finish',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const { id, path } = box.subagent(main.id, 'first.txt', 'one\n', 'done', { files: { 'notes.md': 'scratch\n' } });
    await polls(box, 1);
    await until(() => log(box.project).includes('AIB: subagent sub 1'), 'first finish landed', 15);
    await until(() => box.swarm.registry.get(id)?.state === 'merged' && !box.swarm.registry.get(id)?.landing, 'first landing settled', 15);
    const first = box.swarm.registry.get(id)!;
    const all = readSubagents(box.state);
    all[id] = { ...all[id], state: 'running', continuedAt: Date.now() / 1000 };
    Deno.writeTextFileSync(pathOf(box.state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: all }));
    await pause(20);
    write(path, 'second.txt', 'two\n');
    runGit(path, 'add', 'second.txt');
    runGit(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'second work');
    const done = readSubagents(box.state);
    done[id] = { ...done[id], state: 'done', doneAt: Date.now() / 1000 + 1 };
    Deno.writeTextFileSync(pathOf(box.state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: done }));
    await polls(box, 2);
    await until(() => exists(pathOf(box.project, 'second.txt')), 'the second finish landed', 15);
    assertEquals(read(box.project, 'second.txt'), 'two\n');
    assert((box.swarm.registry.get(id)?.sub?.doneAt ?? 0) > (first.sub?.doneAt ?? 0), 'a new job, a new entry');
    await invariants(box);
  },
});

// ---- (d) ----------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: "(d) the parent chat is closed: the work still lands, and the project's main chat is told when it is open",
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const { id } = box.subagent(main.id, 'closed.txt', 'work while the parent was away\n', 'done', { lasting: `claude:${main.sessionId}` });
    await main.close();
    await polls(box, 3);
    await until(() => log(box.project).includes('AIB: subagent sub 1'), 'landed with the parent closed', 15);
    assertEquals(read(box.project, 'closed.txt'), 'work while the parent was away\n');
    await until(() => !readSubagents(box.state)[id], 'its worktree released', 15);
    // another main chat of the project opens: it is the root now (design I13) and can be told
    const other = await box.aib.connect('claude', box.project, null, {});
    await settle(other);
    await invariants(box);
  },
});

// ---- (e) ----------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '(e) the lead work was merged by hand: landed (by hand) within 2 minutes; the OPEN lead keeps its worktree and starts from main',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const leadChat = await box.aib.connect('claude', box.project, null, {});
    await settle(leadChat);
    const lead = await box.lead(main.id, leadChat.id, 'hand.txt', 'by hand\n');
    const t0 = Date.now() + (LAND_DEADLINE_S + 10) * 1000; // past its parent's own time to decide
    box.swarm.clock = () => t0;
    await polls(box, 2);
    assertEquals(box.swarm.registry.get(lead.id)?.state, 'done', 'not in main yet: unchanged');
    write(box.project, 'hand.txt', 'by hand\n'); // the main agent made the same change by hand
    runGit(box.project, 'add', 'hand.txt');
    runGit(box.project, 'commit', '-q', '-m', 'merged by hand');
    box.swarm.clock = () => t0 + 90_000; // under 2 minutes later
    await polls(box, 2);
    const h = box.swarm.registry.get(lead.id)!;
    assertEquals([h.state, h.reason], ['merged', 'merged by hand']);
    assert(exists(lead.path), 'the open lead keeps its worktree');
    assertEquals(h.worktree.start, runGit(box.project, 'rev-parse', 'main').trim(), 'its next job starts from main');
    assert(!leadChat.closed, 'its chat is still open');
    await invariants(box);
  },
});

// ---- (f) ----------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: "(f) a copy chat's merge_into_project and a helper's landing share one target: only one lands at a time, the other waits queued",
  async fn() {
    await using box = new Box();
    const { mergeFromToolQueued, targetLocks, readQueue } = await import('../../app/server/worktrees/landing_queue.ts');
    const merge = await import('../../app/server/worktrees/merge.ts');
    const copy = await box.aib.connect('claude', box.project, null, { ownCopy: true } as never);
    await settle(copy);
    assert(copy.worktree, 'an Own-copy chat');
    write(copy.cwd, 'feature.txt', 'from the copy\n');
    runGit(copy.cwd, 'add', '--', 'feature.txt');
    runGit(copy.cwd, 'commit', '-q', '-m', 'copy work');
    const aib = merge.liveMergeAib(box.state, { liveState: (id, after) => box.aib.liveState(id, after), liveCall: (name, body) => box.aib.liveCall(name, body) });
    // another landing holds the project folder: the merge waits in the queue, it does not run beside it
    assertEquals(targetLocks.acquire(box.project, 'swarm:other'), '');
    const queued = await mergeFromToolQueued(aib, copy.id);
    assertEquals(queued.state, 'queued', JSON.stringify(queued));
    assertEquals(readQueue(box.state).size, 1, 'one entry in the one queue');
    assertEquals(runGit(box.project, 'ls-tree', '-r', '--name-only', 'main').includes('feature.txt'), false, 'nothing landed beside the other landing');
    targetLocks.release(box.project, 'swarm:other');
    await box.swarm.copyMerges.poll();
    assertEquals(readQueue(box.state).size, 0, 'the entry is gone once it landed');
    assertEquals(read(box.project, 'feature.txt'), 'from the copy\n');
    assertEquals(targetLocks.size, 0, 'the target is let go');
    await invariants(box);
  },
});

// ---- (g) ----------------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '(g) a take-over mid-landing finishes the journal once (branch moved) and never twice',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const release = await holdTurn(box, main, 'edit-gate');
    main.$tools.set('t1', { main: true, turn: main.promptSeq, status: 'in_progress', edit: true, shell: false } as never); // an open edit: the landing is queued
    const a = box.subagent(main.id, 'a.txt', 'a\n');
    await polls(box, 1);
    assertEquals(box.swarm.registry.get(a.id)?.landing?.stage, 'queued');
    const tip = runGit(box.project, 'rev-parse', 'main').trim();
    write(box.project, 'a.txt', 'a\n');
    runGit(box.project, 'add', 'a.txt');
    runGit(box.project, 'commit', '-q', '-m', 'AIB: subagent sub 1');
    const landed = runGit(box.project, 'rev-parse', 'main').trim();
    await box.swarm.registry.update(a.id, (h) => (h ? { ...h, landing: { ...h.landing!, stage: 'moved', landed, tipBefore: tip } } : null));
    main.$tools.clear();
    await release();
    await box.swarm.stopWatching();
    box.swarm = box.newSwarm(); // the new web process after a take-over
    await polls(box, 3);
    const done = box.swarm.registry.get(a.id)!;
    assertEquals([done.state, done.landing ?? null, done.merge?.landed], ['merged', null, landed]);
    assertEquals(notes(main).filter((n) => n.includes('finished after a restart')).length, 1, 'told once');
    assertEquals(log(box.project).split('\n').filter((l) => l === 'AIB: subagent sub 1').length, 1, 'landed once');
    await invariants(box);
  },
});

// ---- the deadline, the natural end, the lead's own chat ------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: 'the deadline counts only while the entry is queued: 5 minutes behind the gate is not-landed (told once, in work_list), a running landing never is',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const lines = told(box);
    const release = await holdEdit(main);
    const a = box.subagent(main.id, 'late.txt', 'late\n', 'done', { description: 'Late one' });
    const t0 = Date.now();
    box.swarm.clock = () => t0;
    await polls(box, 2);
    assertEquals(box.swarm.registry.get(a.id)?.landing?.notLandedAt, undefined, 'not judged yet');
    box.swarm.clock = () => t0 + (LAND_DEADLINE_S + 10) * 1000;
    await polls(box, 3);
    const L = box.swarm.registry.get(a.id)?.landing;
    assert(L?.notLandedAt, 'past the deadline: not-landed');
    assertEquals(L?.stage, 'queued', 'AIB goes on trying');
    const wakes = lines.filter((l) => l.op !== 'prompt-context' && l.text.includes('Late one'));
    assertEquals(wakes.length, 1, JSON.stringify(lines));
    assert(wakes[0].text.includes('did not land within 5 minutes') && wakes[0].text.includes(`work "${a.id}"`), wakes[0].text);
    const [, list] = await box.swarm.tool(main.id, 'unlanded_work', { action: 'list' });
    assertEquals(((list as Json).items as Json[]).map((i) => i.work), [a.id]);
    await polls(box, 3);
    assertEquals(lines.filter((l) => l.op !== 'prompt-context' && l.text.includes('Late one')).length, 1, 'told once per reason');
    // the open call is done: the next minute's try lands it
    await release();
    box.swarm.clock = () => t0 + (LAND_DEADLINE_S + 100) * 1000;
    await polls(box, 2);
    await until(() => log(box.project).includes('AIB: subagent Late one'), 'landed after the reason passed', 15);
    await invariants(box);
  },
});

Deno.test({
  ...T,
  name: 'pure rules: idempotent enqueue on (item, job, what), the deadline only while queued, one landing per target',
  fn() {
    const entry = (over: Json = {}) => ({ what: 'merge', stage: 'queued', queuedAt: 100, job: 1, ...over });
    assertEquals(enqueueEntry(null, entry())?.job, 1);
    assertEquals(enqueueEntry(entry(), entry()), null, 'the same (job, what) twice is one entry');
    assertEquals(enqueueEntry(entry(), entry({ what: 'undo' }))?.what, 'undo', 'a different ask replaces a queued one');
    assertEquals(enqueueEntry(entry({ stage: 'moved' }), entry({ what: 'undo' })), null, 'a running landing is never touched');
    assertEquals(deadlineDue(entry(), 100 + LAND_DEADLINE_S + 1), true);
    assertEquals(deadlineDue(entry(), 100 + LAND_DEADLINE_S - 1), false);
    assertEquals(deadlineDue(entry({ stage: 'stashed' }), 100 + 100 * LAND_DEADLINE_S), false, 'never mid-journal (R11)');
    assertEquals(deadlineDue(entry({ notLandedAt: 5 }), 100 + 100 * LAND_DEADLINE_S), false, 'judged once');
    assertEquals(retryDue(entry({ notLandedAt: 400, tryAt: 400 }), 430), false, 'a not-landed entry is tried again after a minute');
    assertEquals(retryDue(entry({ notLandedAt: 400, tryAt: 400 }), 461), true);
    const locks = new TargetLocks();
    assertEquals(locks.acquire('C:\\proj', 'a'), '');
    assertEquals(locks.acquire('c:\\proj\\', 'b'), 'a', 'the same folder: one at a time');
    locks.release('C:\\proj', 'a');
    assertEquals(locks.acquire('C:\\proj', 'b'), '');
  },
});

const facts = (over: Partial<ChatFacts> = {}): ChatFacts => ({
  closed: false,
  busy: false,
  openCall: '',
  listedShellAges: [],
  subagentsNone: false,
  holdPath: true,
  autoApprove: false,
  ...over,
});

Deno.test({
  ...T,
  name: 'the gate: R8 a none-control chat holds by its whole turn, R9 a holdless auto-approve chat too; a hold-path turn, a stale marker, a closed chat never do',
  fn() {
    assertEquals(chatReason(facts({ busy: true })), '', 'a running turn of an agent with a hold path is not a reason');
    assertEquals(chatReason(facts({ busy: true, openCall: 'edit' })), 'the agent is editing a file');
    assertEquals(chatReason(facts({ busy: true, openCall: 'shell' })), 'the agent is running a command');
    assert(chatReason(facts({ busy: true, subagentsNone: true, holdPath: false })).includes('waiting for its turn to end'), 'R8');
    assertEquals(chatReason(facts({ busy: false, subagentsNone: true, holdPath: false })), '', 'idle: nothing to wait for');
    assert(chatReason(facts({ busy: true, holdPath: false, autoApprove: true })).includes('waiting for its turn to end'), 'R9');
    assertEquals(chatReason(facts({ busy: true, holdPath: false, autoApprove: false })), '', 'it asks before it edits: the answers are held');
    assertEquals(chatReason(facts({ listedShellAges: [30] })), 'a background process is running');
    assertEquals(chatReason(facts({ listedShellAges: [3601] })), '', 'a listed shell past 60 minutes does not hold');
    assertEquals(gate({ chats: [facts(), facts({ busy: true, openCall: 'edit' })] }), 'the agent is editing a file');
    assertEquals(gate({ chats: [], gitBusy: 'git is busy' }), 'git is busy');
    assertEquals(gate({ chats: [], otherLanding: 'another landing' }), 'another landing');
  },
});

Deno.test({
  ...T,
  name: 'only a natural end lands by itself: a cancelled lead turn with changes is stopped, not landed, and the main agent is woken once',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const lines = told(box);
    const leadChat = await box.aib.connect('claude', box.project, null, {});
    await settle(leadChat);
    const lead = await box.lead(main.id, leadChat.id, 'half.txt', 'half\n');
    await box.swarm.registry.update(lead.id, (h) => (h ? { ...h, state: 'working', endedAt: undefined, worktree: { ...h.worktree, landOn: 'main' }, chat: { ...h.chat } } : null));
    // the owner cancels its turn in its own chat
    const release = await holdTurn(box, leadChat, 'lead-turn');
    leadChat.cancel();
    await until(() => !leadChat.busy, 'the cancelled turn ended', 15);
    void release;
    box.swarm.autoLandHelpers = true;
    await polls(box, 4);
    assert(!exists(pathOf(box.project, 'half.txt')), 'a cancelled turn never lands by itself');
    assertEquals(box.swarm.registry.get(lead.id)?.state, 'stopped', JSON.stringify(leadChat.attention()));
    assertEquals(box.swarm.registry.get(lead.id)?.landing ?? null, null, 'no entry');
    const handoffs = lines.filter((l) => l.op !== 'prompt-context' && l.text.includes('unlanded_work'));
    assert(handoffs.length <= 1, JSON.stringify(lines));
    await invariants(box);
  },
});

// ---- own processes: verified, not trusted (2026-12-10: a builder stopped its background shells, no process was left, it still waited) --
import { OWN_WORK } from '../../app/server/subagents/own_work.ts';
import type { ProcSource } from '../../app/server/platform/proc_env.ts';

/** Fake processes: `listed` are the ones a process list shows; `running` are those that really run (a listed one that is not running is a stale entry). */
function fakeProcs(): { source: ProcSource; add(pid: number, cookie: string, running: boolean): void; remove(pid: number): void } {
  const listed = new Map<number, string>();
  const running = new Set<number>();
  return {
    source: {
      list: () => [...listed.keys()].map((pid) => ({ pid, parentPid: 1, started: Date.now() / 1000 })),
      cookies: () => new Map(listed),
      alive: (pid) => running.has(pid),
    },
    add: (pid, cookie, run) => {
      listed.set(pid, cookie);
      if (run) running.add(pid);
    },
    remove: (pid) => {
      listed.delete(pid);
      running.delete(pid);
    },
  };
}

async function withProcs<R>(fake: ReturnType<typeof fakeProcs>, fn: () => Promise<R>): Promise<R> {
  const saved = { ...OWN_WORK };
  Object.assign(OWN_WORK, { source: fake.source, recheckS: 0 });
  try {
    return await fn();
  } finally {
    Object.assign(OWN_WORK, saved);
  }
}

Deno.test({
  ...T,
  name: '(own) a builder finishes after its background shell was stopped (marker left, no process): it lands in under a minute',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const fake = fakeProcs();
    await withProcs(fake, async () => {
      const t0 = Date.now();
      fake.add(4343, `${main.id}.agent1.toolu_bg`, false); // listed, but it no longer runs
      box.subagent(main.id, 'own.txt', 'own\n');
      await polls(box, 2);
      await until(() => log(box.project).includes('AIB: subagent sub 1'), 'landed behind a stale marker', 30);
      assert(Date.now() - t0 < 60_000, 'landed in under a minute');
      await invariants(box);
    });
  },
});

Deno.test({
  ...T,
  name: '(own) a builder whose test process really runs waits, then lands when it exits',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const fake = fakeProcs();
    await withProcs(fake, async () => {
      fake.add(4344, `${main.id}.agent1.toolu_bg`, true);
      box.subagent(main.id, 'own2.txt', 'own2\n');
      await polls(box, 3);
      assert(!log(box.project).includes('AIB: subagent sub 1'), 'landed under its running tests');
      fake.remove(4344);
      await polls(box, 2);
      await until(() => log(box.project).includes('AIB: subagent sub 1'), 'landed once it exited', 30);
      await invariants(box);
    });
  },
});
