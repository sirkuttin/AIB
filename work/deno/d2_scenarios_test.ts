/**
 * Owner scenarios from the real project D2 (2026-12-12), where builders sat in Activity looking broken. Each walks the owner's steps
 * through a real AIB (Aib, Swarm, real git, the fake agent as the lead) and ends with the lifecycle invariant checker:
 *   1. a landing that waits past 5 minutes behind a reason that can pass says "Waiting to land", never "Not landed", and is landed when it lands
 *   2. a stopped subagent that is messaged and finishes naturally lands; one that stays stopped never does
 *   3. a message queued for a helper survives an AIB restart (take-over), and is dropped with the sender told only when the helper is gone
 *   4. (stale_running_row_test.ts) a lead whose record says working while its chat idles shows its real state and time
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { makeRepo, read, runGit, write } from './_worktree_fixtures.ts';
import { assertInvariants } from './_invariants.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import type { Helper } from '../../app/server/swarm/registry.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { readSubagents, type SubagentRecord } from '../../app/server/subagents/service.ts';
import { LAND_DEADLINE_S } from '../../app/server/worktrees/landing_queue.ts';
import { workViewOf } from '../../app/server/lifecycle/state.ts';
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

// ---- 1. "Not landed" while it is only waiting -----------------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '1. a landing that waits past 5 minutes behind the lead\'s open edit says "Waiting to land" (never "Not landed"), the lead is told in the same words, and it is landed when it lands',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const lines = told(box);
    const release = await holdEdit(main); // the lead's edit call stays open: the gate holds the landing
    const a = box.subagent(main.id, 'late.txt', 'late\n', 'done', { description: 'Late one' });
    const t0 = Date.now();
    box.swarm.clock = () => t0;
    await polls(box, 2);
    box.swarm.clock = () => t0 + (LAND_DEADLINE_S + 10) * 1000; // five minutes pass, the main chat is still mid-edit
    await polls(box, 3);
    const L = box.swarm.registry.get(a.id)?.landing;
    assert(L?.notLandedAt, 'the 5-minute judgement was made (the lead is told once)');
    assertEquals(L?.stage, 'queued', 'AIB goes on trying every minute');
    const view = workViewOf(box.swarm.registry.get(a.id)!);
    assertEquals([view.state, view.reason], ['finished-unlanded', 'the agent is editing a file'], 'the row says Waiting to land: <reason>');
    const wake = lines.filter((l) => l.op !== 'prompt-context' && l.text.includes('Late one'));
    assertEquals(wake.length, 1, JSON.stringify(lines));
    assert(wake[0].text.includes('still waiting to land') && !wake[0].text.includes('did not land'), 'the message matches the state: ' + wake[0].text);
    // the reason passes: the next minute's try lands it, and the row is landed, not "not landed"
    await release();
    box.swarm.clock = () => t0 + (LAND_DEADLINE_S + 100) * 1000;
    await polls(box, 2);
    await until(() => log(box.project).includes('AIB: subagent Late one'), 'landed after the reason passed', 15);
    await until(() => !box.swarm.registry.get(a.id)?.landing, 'the entry is cleared', 15);
    const after = workViewOf(box.swarm.registry.get(a.id)!);
    assert(after.state !== 'not-landed' && after.state !== 'finished-unlanded', `after landing the row is landed, not ${after.state}`);
    assertEquals(box.swarm.registry.get(a.id)?.state, 'merged');
    await invariants(box);
  },
});

// ---- 2. a stopped subagent resumed by a message lands again --------------------------------------------------------------------------------
Deno.test({
  ...T,
  name: '2. a stopped subagent that is messaged and then finishes naturally lands; one that stays stopped never does',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('claude', box.project, null, {});
    await settle(main);
    const woken = box.subagent(main.id, 'woken.txt', 'woken\n', 'stopped', { description: 'Woken one', commit: true });
    const quiet = box.subagent(main.id, 'quiet.txt', 'quiet\n', 'stopped', { description: 'Quiet one', commit: true });
    await polls(box, 3);
    assertEquals(box.swarm.registry.get(woken.id)?.state, 'stopped', 'taken up as stopped');
    assert(!exists(pathOf(box.project, 'woken.txt')), 'a stopped subagent does not land by itself');
    // the main agent messages it (SendMessage): it runs again, then ends naturally (its SubagentStop)
    const agentId = readSubagents(box.state)[woken.id].agentId!;
    await box.aib.subagents!.claudeTool(main.id, 'SendMessage', 'toolu_msg', { to: agentId }, 'completed');
    assertEquals(readSubagents(box.state)[woken.id].state, 'running', 'the message woke the stopped subagent');
    await pause(20);
    await box.aib.subagents!.agentEnded(main.id, agentId);
    assertEquals(readSubagents(box.state)[woken.id].state, 'done');
    await polls(box, 3);
    await until(() => log(box.project).includes('AIB: subagent Woken one'), 'the resumed subagent landed at its natural end', 20);
    assertEquals(read(box.project, 'woken.txt'), 'woken\n');
    await polls(box, 3);
    assert(!exists(pathOf(box.project, 'quiet.txt')), 'the one that stayed stopped never landed');
    assertEquals(box.swarm.registry.get(quiet.id)?.state, 'stopped');
    await invariants(box);
  },
});

// ---- 3. a queued message survives the restart -------------------------------------------------------------------------------------------
/** The agent host's chat list as a restart shows it: the take-over runs, and the helper's chat is not in the list until it is reopened. */
function restartView(box: Box, helperChat: string) {
  const own = box.aib.liveList.bind(box.aib);
  const view = { takingOver: true, hidden: true };
  box.aib.liveList = async () => {
    const list = (await own()) as Json;
    const connections = (list.connections as Json[]).filter((c) => !(view.hidden && c.id === helperChat));
    return { ...list, connections, takingOver: view.takingOver } as never;
  };
  return view;
}

async function queuedHelper(box: Box, text: string) {
  const main = await box.aib.connect('claude', box.project, null, {});
  await settle(main);
  const chat = await box.aib.connect('claude', box.project, null, {});
  await settle(chat);
  const lead = await box.lead(main.id, chat.id, 'lead.txt', 'lead\n');
  await box.swarm.registry.update(lead.id, (h) => (h ? { ...h, listed: false, byUser: false, waitingMessages: [{ text, at: Date.now() / 1000 }] } : null));
  return { main, chat, lead };
}

Deno.test({
  ...T,
  name: '3a. a message queued for a helper waits through the take-over at an AIB restart and is delivered once its chat is back',
  async fn() {
    await using box = new Box();
    const { chat, lead } = await queuedHelper(box, 'please also cover the empty case');
    const lines = told(box);
    const view = restartView(box, chat.id);
    await polls(box, 3); // AIB just started: the take-over is still reopening the helper chats
    assertEquals(box.swarm.registry.get(lead.id)?.waitingMessages?.length, 1, 'the message is still queued, not dropped');
    view.takingOver = false; // the take-over is done, but this chat is not back yet (reopened a few seconds later)
    await polls(box, 2);
    assertEquals(box.swarm.registry.get(lead.id)?.waitingMessages?.length, 1, 'a chat expected back keeps its message');
    view.hidden = false; // the chat is back
    await polls(box, 2);
    assert(lines.some((l) => l.id === chat.id && l.text.includes('please also cover the empty case')), 'delivered to the helper: ' + JSON.stringify(lines));
    assertEquals(box.swarm.registry.get(lead.id)?.waitingMessages?.length ?? 0, 0);
    await invariants(box);
  },
});

Deno.test({
  ...T,
  name: '3b. a message for a helper that is truly gone is dropped, and the sender is told',
  async fn() {
    await using box = new Box();
    const { main, chat, lead } = await queuedHelper(box, 'one more thing');
    const lines = told(box);
    restartView(box, chat.id).takingOver = false; // its chat stays closed
    box.swarm.clock = () => Date.now() + 20 * 60 * 1000; // long after the restart: it is not coming back
    await polls(box, 3);
    assertEquals(box.swarm.registry.get(lead.id)?.waitingMessages?.length ?? 0, 0);
    const told2 = lines.filter((l) => l.id === main.id && l.text.includes('was not delivered'));
    assert(told2.length >= 1, 'the sender is told: ' + JSON.stringify(lines));
    await invariants(box);
  },
});

