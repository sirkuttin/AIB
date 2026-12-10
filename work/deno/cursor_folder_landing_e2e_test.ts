/**
 * Agent work lifecycle S2 (design 3.2, review R8, invariant I5): a chat whose agent has subagents AIB can neither see nor isolate
 * (control `none`: Cursor, Goose, Cline, Kimi) works in the project folder. Its own subagents edit with calls AIB cannot see, so a
 * helper landing into that folder waits for the WHOLE turn, not only for an open edit call ("AIB-enforced by holding the turn").
 * An agent with hooks (Claude) is not held by its running turn: the same landing goes through while its turn runs (a_stale_marker
 * scenario of one_landing_path_e2e_test.ts).
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { makeRepo, runGit, write } from './_worktree_fixtures.ts';
import { assertInvariants } from './_invariants.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { readSubagents, type SubagentRecord } from '../../app/server/subagents/service.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';

const T = { sanitizeResources: false, sanitizeOps: false };

class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-cursor-landing-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  readonly aib: Aib;
  readonly swarm: Swarm;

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
    this.swarm = new Swarm({ stateDir: this.state, host: aib, settings: aib.settings });
  }

  /** A finished builder's worktree and record whose parent chat is `chat`. */
  builder(chat: string, file: string, body: string): string {
    const root = this.aib.subagents!.root;
    const hash = wt.repoHash(this.project);
    const slug = 'sub-test1';
    const path = pathOf(root, hash, slug);
    Deno.mkdirSync(pathOf(root, hash), { recursive: true });
    const s = runGit(this.project, 'rev-parse', 'HEAD').trim();
    runGit(this.project, 'worktree', 'add', '-q', '-b', `studio/${slug}`, path, s);
    runGit(this.project, 'worktree', 'lock', '--reason', 'AIB subagent', path);
    write(path, file, body);
    const id = 'sa_test1';
    const all = readSubagents(this.state);
    all[id] = {
      id, kind: 'subagent', chat, lasting: '', project: this.project, folder: this.project, slug, branch: `studio/${slug}`, path, snapshot: s, tree: '',
      state: 'done', toolUseId: 'toolu_1', agentId: 'agent1', agentType: 'general-purpose', description: 'sub 1', createdAt: Date.now() / 1000, doneAt: Date.now() / 1000,
    } as SubagentRecord;
    Deno.writeTextFileSync(pathOf(this.state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: all }));
    return id;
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

Deno.test({
  ...T,
  name: 'cursor_folder_landing: a landing into the folder of a Cursor (none-control) chat waits for its whole turn; it lands the moment the turn ends',
  async fn() {
    await using box = new Box();
    const main = await box.aib.connect('cursor', box.project, null, {});
    await until(() => !main.busy, 'idle', 15);
    const gate = pathOf(box.dir, 'cursor-turn');
    await main.prompt(`gate:${gate}`);
    assert(main.busy, "the Cursor chat's turn runs");
    const id = box.builder(main.id, 'sub.txt', 'from the builder\n');
    for (let i = 0; i < 3; i++) await box.swarm.poll();
    assert(!log(box.project).includes('AIB: subagent sub 1'), 'landed under a running Cursor turn');
    const L = box.swarm.registry.get(id)?.landing;
    assertEquals(L?.stage, 'queued');
    assert(String(L?.lastRefusal).includes('waiting for its turn to end'), String(L?.lastRefusal));
    // its turn ends: the next poll lands it
    Deno.writeTextFileSync(gate, '');
    await until(() => !main.busy, 'the turn ended', 15);
    await box.swarm.poll();
    await until(() => log(box.project).includes('AIB: subagent sub 1'), 'landed after the turn', 15);
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});
