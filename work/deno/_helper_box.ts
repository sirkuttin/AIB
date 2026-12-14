/**
 * The whole-AIB box of the helper scenarios (helper_parent_level_scenario_test.ts, chat_kind_parity_test.ts,
 * helper_kinds_scenario_test.ts): a real Aib and Swarm over a temp state folder and a real git project, with fake agents.
 * Not a test file.
 */
import { assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { makeRepo, runGit, write } from './_worktree_fixtures.ts';
import { readSubagents } from '../../app/server/subagents/service.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { setSwarmEnabled } from '../../app/server/swarm/settings.ts';
import { pathOf } from '../../app/server/state/paths.ts';

type Json = Record<string, unknown>;

export class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-hlevel-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  readonly aib: Aib;
  swarm!: Swarm;
  /** A chat started while this is on refuses every setting (a mode the agent will not take). */
  refuse = false;
  /** `swarm: false`: the caller builds the Swarm (the full box in _workflow_box.ts builds it the production way). */
  constructor(opts: { swarm?: boolean } = {}) {
    setSwarmEnabled(this.state, true);
    runGit(this.project, 'config', 'user.name', 't');
    runGit(this.project, 'config', 'user.email', 't@t');
    const aib = new Aib({ claudeLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: this.state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) =>
      new Connection(
        [NODE, FAKE_UNIQUE, ...(provider === 'codex' ? ['--codex-modes', 'v2.6'] : ['--claude-modes']), ...(this.refuse ? ['--reject-config'] : [])],
        cwd,
        provider,
        options ?? {},
      );
    this.aib = aib;
    if (opts.swarm !== false) {
      this.swarm = new Swarm({ stateDir: this.state, host: aib, settings: aib.settings });
      this.swarm.openMs = 30_000;
    }
  }
  async main(mode: string, extra: Json = { ownCopy: true }): Promise<Connection> {
    return await this.aib.connect('claude', this.project, null, { ...extra, picks: { mode } }) as Connection;
  }
  #n = 0;
  async helperOf(main: Connection, extra: Json = {}): Promise<{ id: string; chat: Connection }> {
    const n = ++this.#n;
    const [code, out] = await this.swarm.tool(main.id, 'start_helper', {
      title: 'Login tests', job: 'tests', goal: 'Make the login tests pass.', owns: [`test/login${n}/**`],
      done_when: 'the tests pass', reply_with: 'cause', test_cmd: 'none: not needed', ...extra,
    });
    assertEquals(code, 200, JSON.stringify(out));
    const id = String((out as Json).helper);
    await until(() => this.swarm.registry.get(id)?.state !== 'starting', 'the helper opened or failed', 30);
    const record = this.swarm.registry.get(id)!;
    assertEquals(record.state, 'working', record.reason);
    return { id, chat: this.aib.connections.get(record.chat.live) as Connection };
  }
  modeOf(c: Connection): string {
    return String((c.settings.modes as Json).currentModeId);
  }
  /** The chat's two subagents ask (5 calls). Cards left open are answered `answer` (reject), then the outcomes the agent saw are read. */
  async subagentCalls(chat: Connection, shape: 'claude' | 'codex', answer = 'reject_once'): Promise<{ asked: string[]; got: Record<string, string> }> {
    const file = pathOf(this.dir, `outcomes-${shape}-${chat.id}-${Math.random().toString(36).slice(2)}.json`);
    if (chat.busy) chat.cancel(); // the helper's brief turn is held by the fake
    await until(() => !chat.busy, 'the first turn to end', 20);
    await chat.prompt(`sub-asks:${shape}:${file}`, `sub-${chat.id}-${Math.random().toString(36).slice(2)}`);
    const asked = new Set<string>();
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        if (Deno.statSync(file).isFile) break;
      } catch { /* not yet */ }
      await pause(80);
      for (const [key, p] of [...chat.permissions]) {
        asked.add(JSON.stringify(p.params));
        chat.permission(key, answer);
      }
    }
    return { asked: [...asked], got: JSON.parse(Deno.readTextFileSync(file)) };
  }
  #subs = 0;
  /**
   * A native subagent of `chat` as subagents/service.ts leaves it: a worktree next to `folder` (default: the project folder) and its
   * record, `file` written and committed in it. `state` 'done' lets AIB land it (onto the chat's folder branch, or the helper's).
   */
  subagent(chat: string, file: string, body: string, opts: { folder?: string; state?: 'done' | 'running' | 'stopped' } = {}): { id: string; path: string } {
    const n = ++this.#subs;
    const folder = opts.folder ?? this.project;
    const root = this.aib.subagents!.root;
    const slug = `sub-box${n}-${Math.random().toString(36).slice(2, 6)}`;
    const path = pathOf(root, wt.repoHash(this.project), slug);
    Deno.mkdirSync(pathOf(root, wt.repoHash(this.project)), { recursive: true });
    const s = runGit(folder, 'rev-parse', 'HEAD').trim();
    runGit(this.project, 'worktree', 'add', '-q', '-b', `studio/${slug}`, path, s);
    runGit(this.project, 'worktree', 'lock', '--reason', 'AIB subagent', path);
    write(path, file, body);
    runGit(path, 'add', '-A');
    runGit(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'sub work');
    const id = `sa_box${n}${Math.random().toString(36).slice(2, 6)}`;
    const all = readSubagents(this.state);
    const state = opts.state ?? 'done';
    all[id] = {
      id, kind: 'subagent', chat, lasting: '', project: this.project, folder, slug, branch: `studio/${slug}`, path, snapshot: s, tree: '',
      state, toolUseId: `toolu_box${n}`, agentId: `agentbox${n}`, agentType: 'general-purpose', description: `sub ${n}`,
      createdAt: Date.now() / 1000, ...(state === 'done' ? { doneAt: Date.now() / 1000 } : state === 'stopped' ? { stoppedAt: Date.now() / 1000, stoppedWhy: 'the turn was stopped' } : {}),
    } as never;
    Deno.writeTextFileSync(pathOf(this.state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: all }));
    return { id, path };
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
