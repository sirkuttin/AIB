/**
 * Owner bug 2026-12-11: "I have helpers spun up with bypass permissions and they are spinning up subagents that need my approvals."
 * Owner rule (2026-11-29): a helper has the permission level of the chat that started it; a subagent never asks more than its parent
 * session. The subagent's own session is in its default mode, so its tool calls came to AIB as requests, and AIB (which treats every
 * request it sees in a bypass chat as one the agent flagged) asked the owner.
 *
 * Scenario, through a real AIB (Aib, Swarm, fake agents): a main chat in bypass starts a helper (gets bypass); the helper's two native
 * subagents run shell commands and edit files in their worktrees: zero cards (desktop and phone show cards from `permissions`), the
 * calls are answered allow. The hard blocks still deny, never ask: an edit outside the worktree, kill by name. A main chat in default
 * mode: its helper's subagent calls ask exactly as the parent would. The same for a bypass Claude chat's own subagents.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, until } from './_connection.ts';
import { makeRepo, runGit } from './_worktree_fixtures.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { setSwarmEnabled } from '../../app/server/swarm/settings.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { assertInvariants } from './_invariants.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };

class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-subinherit-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  readonly aib: Aib;
  readonly swarm: Swarm;
  constructor() {
    setSwarmEnabled(this.state, true);
    runGit(this.project, 'config', 'user.name', 't');
    runGit(this.project, 'config', 'user.email', 't@t');
    const aib = new Aib({ claudeLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: this.state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) =>
      new Connection([NODE, FAKE_UNIQUE, ...(provider === 'codex' ? ['--codex-modes', 'v2.6'] : ['--claude-modes'])], cwd, provider, options ?? {});
    this.aib = aib;
    this.swarm = new Swarm({ stateDir: this.state, host: aib, settings: aib.settings });
    this.swarm.openMs = 30_000;
  }
  async main(mode: string): Promise<Connection> {
    return await this.aib.connect('claude', this.project, null, { ownCopy: true, picks: { mode } }) as Connection;
  }
  async helperOf(main: Connection): Promise<Connection> {
    const [code, out] = await this.swarm.tool(main.id, 'start_helper', {
      title: 'Login tests', job: 'tests', goal: 'Make the login tests pass.', owns: ['test/login/**'],
      done_when: 'the tests pass', reply_with: 'cause', test_cmd: 'none: not needed',
    });
    assertEquals(code, 200, JSON.stringify(out));
    const id = String((out as Json).helper);
    await until(() => this.swarm.registry.get(id)?.state !== 'starting', 'the helper opened or failed', 30);
    const record = this.swarm.registry.get(id)!;
    assertEquals(record.state, 'working', record.reason);
    return this.aib.connections.get(record.chat.live) as Connection;
  }
  /** The chat's two subagents ask (5 calls); the outcomes the agent saw once all were answered, or null when some still wait. */
  async subagentCalls(chat: Connection, shape: 'claude' | 'codex', waitForAll: boolean): Promise<Record<string, string> | null> {
    const file = pathOf(this.dir, `outcomes-${shape}-${chat.id}.json`);
    if (chat.busy) chat.cancel(); // the helper's brief turn is held by the fake
    await until(() => !chat.busy, 'the first turn to end', 20);
    await chat.prompt(`sub-asks:${shape}:${file}`, `sub-${chat.id}`);
    if (waitForAll) {
      await until(() => { try { return Deno.statSync(file).isFile; } catch { return false; } }, 'every subagent request answered', 20);
      return JSON.parse(Deno.readTextFileSync(file));
    }
    await until(() => chat.permissions.size > 0 && [...chat.permissions.values()].some((p) => JSON.stringify(p.params).includes('outside-')), 'the cards', 20);
    return null;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    await this.swarm.stopWatching();
    await this.aib.close().catch(() => {});
    try {
      Deno.removeSync(this.dir, { recursive: true });
    } catch { /* a process may still hold it */ }
  }
}

const ALLOWED = ['echo hi > out.txt', 'Edit made.txt', 'npm test'];
const REFUSED = ['Edit outside', 'pkill node'];

function assertBypassOutcomes(got: Record<string, string>, chat: Connection): void {
  for (const label of ALLOWED) assertEquals(got[label], 'allow_once', `${label}: answered allow, not asked`);
  for (const label of REFUSED) assertEquals(got[label], 'reject_once', `${label}: a hard block denies, never asks`);
  assertEquals(chat.permissions.size, 0, 'no card reached the owner (desktop or phone)');
}

Deno.test({
  ...T,
  name: 'subagent-inherits-parent-level: bypass main -> helper (bypass) -> 2 subagents: zero cards, hard blocks deny (Codex helper)',
  async fn() {
    await using box = new Box();
    const main = await box.main('bypassPermissions');
    const helper = await box.helperOf(main);
    assertEquals((helper.settings.modes as Json).currentModeId, 'agent-full-access');
    const got = await box.subagentCalls(helper, 'codex', true);
    assertBypassOutcomes(got!, helper);
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'subagent-inherits-parent-level: a bypass Claude chat (and its Claude-shaped requests): subagents never ask',
  async fn() {
    await using box = new Box();
    const main = await box.main('bypassPermissions');
    const got = await box.subagentCalls(main, 'claude', true);
    assertBypassOutcomes(got!, main);
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'subagent-inherits-parent-level: default main -> its helper (edit level): subagents ask as the parent would, not auto-allowed',
  async fn() {
    await using box = new Box();
    const main = await box.main('default');
    const helper = await box.helperOf(main);
    assertEquals((helper.settings.modes as Json).currentModeId, 'workspace-write');
    await box.subagentCalls(helper, 'codex', false);
    const asked = [...helper.permissions.values()].map((p) => JSON.stringify(p.params));
    assert(asked.some((s) => s.includes('outside-')), 'a call the parent would ask about reaches the owner');
    assert(!asked.some((s) => s.includes('made.txt')), 'an edit in its worktree is the helper level: not asked');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'subagent-inherits-parent-level: a default Claude chat: its subagents ask',
  async fn() {
    await using box = new Box();
    const main = await box.main('default');
    await box.subagentCalls(main, 'claude', false);
    const asked = [...main.permissions.values()].map((p) => JSON.stringify(p.params));
    assert(asked.some((s) => s.includes('npm test')), 'a subagent command asks in a default chat');
  },
});
