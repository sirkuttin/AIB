/**
 * A helper starts at the permission level of the chat that started it (server/swarm/levels.ts): never below edit-in-its-own-copy,
 * except a read-only parent whose helpers start read-only; an unknown parent mode gives the edit level; a level the helper's provider
 * does not offer gives the closest lower one, never a broader one.
 */
import { assert, assertEquals } from './_assert.ts';
import { AGENT_LIST } from '../../app/server/agents/agent_table.ts';
import { FAKE_UNIQUE, NODE, until } from './_connection.ts';
import { makeRepo, runGit } from './_worktree_fixtures.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { resolveMode } from '../../app/server/agents/mode_ids.ts';
import { BETA_IDS } from '../../app/server/agents/beta_catalog.ts';
import { helperModes, levelOf, PARENT_LEVELS } from '../../app/server/swarm/levels.ts';
import { pickProvider, workspaceModesOf } from '../../app/server/swarm/rules.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { setSwarmEnabled } from '../../app/server/swarm/settings.ts';
import { pathOf } from '../../app/server/state/paths.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };

Deno.test('levels: every known mode id has one level; unknown is null', () => {
  const cases: [string, string, number][] = [
    ['claude', 'plan', 0], ['claude', 'default', 1], ['claude', 'acceptEdits', 2], ['claude', 'bypassPermissions', 3],
    ['codex', 'read-only', 0], ['codex', 'auto', 2], ['codex', 'workspace-write', 2], ['codex', 'full-access', 3], ['codex', 'agent-full-access', 3],
    ['gemini', 'default', 1], ['gemini', 'autoEdit', 2], ['gemini', 'yolo', 3], ['claude@strata', 'bypassPermissions', 3],
  ];
  for (const [p, m, l] of cases) assertEquals(levelOf(p, m), l, `${p} ${m}`);
  assertEquals(levelOf('claude', 'mystery'), null);
  assertEquals(levelOf('nobody', 'default'), null);
  assertEquals(levelOf('claude', ''), null);
});

Deno.test('helperModes: parent level x helper provider; the floor; plan parent; unknown; missing level -> lower', () => {
  const first = (pp: string, pm: string | null, h: string) => helperModes(pp, pm, h)[0];
  // bypass parent: the helper's full-access id, whatever the parent's provider
  for (const [pp, pm] of [['claude', 'bypassPermissions'], ['codex', 'full-access'], ['gemini', 'yolo']] as const) {
    assertEquals(first(pp, pm, 'claude'), 'bypassPermissions');
    assertEquals(first(pp, pm, 'codex'), 'agent-full-access');
    assertEquals(first(pp, pm, 'gemini'), 'yolo');
  }
  // edit parents (and an unknown or missing mode) give the edit ids, then the lower levels
  for (const [pp, pm] of [['claude', 'acceptEdits'], ['codex', 'auto'], ['claude', 'mystery'], ['claude', null]] as const) {
    assertEquals(helperModes(pp, pm, 'claude').slice(0, 1), ['acceptEdits']);
    assertEquals(helperModes(pp, pm, 'codex').slice(0, 2), ['workspace-write', 'auto']);
    assertEquals(helperModes(pp, pm, 'gemini').slice(0, 1), ['autoEdit']);
  }
  // an ask parent: the helper asks too (owner 2026-12-12: exactly the parent's level)
  for (const [pp, pm] of [['claude', 'default'], ['gemini', 'default']] as const) {
    assertEquals(helperModes(pp, pm, 'claude')[0], 'default');
    assertEquals(levelOf('claude', helperModes(pp, pm, 'claude')[0]), 1);
  }
  // a plan parent: read-only helpers, no edit fallback
  assertEquals(helperModes('claude', 'plan', 'codex'), ['read-only']);
  assertEquals(helperModes('codex', 'read-only', 'claude'), ['plan']);
  // the fallback list of a bypass parent ends at the edit level (a provider without full access gets edit, never broader)
  assertEquals(helperModes('claude', 'bypassPermissions', 'codex').slice(0, 4), ['agent-full-access', 'full-access', 'workspace-write', 'auto']);
  assertEquals(resolveMode(['read-only', 'workspace-write', 'agent'], helperModes('claude', 'bypassPermissions', 'codex')), 'workspace-write');
  assertEquals(resolveMode(['read-only', 'agent', 'agent-full-access'], helperModes('claude', 'acceptEdits', 'codex')), 'read-only', 'never broader');
  assertEquals(helperModes('claude', 'default', 'unknown'), []);
  assertEquals(helperModes('claude', 'bypassPermissions', 'codex@strata')[0], 'agent-full-access');
});

Deno.test('opencode helpers: build is the edit level, plan the read-only one; a bypass parent gets build, never broader', () => {
  assertEquals(levelOf('opencode', 'plan'), 0);
  assertEquals(levelOf('opencode', 'build'), 2);
  assertEquals(workspaceModesOf('opencode'), ['build']);
  for (const [pp, pm] of [['claude', 'bypassPermissions'], ['codex', 'auto'], ['opencode', 'build'], ['claude', null]] as const) {
    assertEquals(helperModes(pp, pm, 'opencode')[0], 'build', `${pp} ${pm}`);
  }
  assertEquals(helperModes('claude', 'plan', 'opencode'), ['plan']);
  assertEquals(helperModes('opencode', 'plan', 'codex'), ['read-only']);
  assertEquals(helperModes('opencode', 'build', 'claude').slice(0, 2), ['bypassPermissions', 'acceptEdits']);
  const named = pickProvider('other', () => '', true, 'opencode', 'opencode/deepseek-v4.1-flash-free');
  assertEquals(named, { provider: 'opencode', model: 'opencode/deepseek-v4.1-flash-free', rule: '', picked_by: 'main agent', skipped: [] });
});

Deno.test('every provider of the catalog has a parent-level entry (a new provider cannot silently fall back)', () => {
  for (const id of ['claude', 'codex', ...BETA_IDS]) assertEquals(id in PARENT_LEVELS, true, `no PARENT_LEVELS entry for ${id}`);
});

Deno.test('opencode build parent: helpers start at full access (no per-command approvals); plan parent: read-only', () => {
  assertEquals(helperModes('opencode', 'build', 'claude')[0], 'bypassPermissions');
  assertEquals(helperModes('opencode', 'build', 'codex')[0], 'agent-full-access');
  assertEquals(helperModes('opencode', 'plan', 'claude'), ['plan']);
  assertEquals(helperModes('opencode', 'plan', 'codex'), ['read-only']);
  assertEquals(helperModes('qwen', 'yolo', 'claude')[0], 'bypassPermissions');
  assertEquals(helperModes('maki', 'build', 'claude')[0], 'acceptEdits'); // unknown mode: the edit level
});

class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-levels-test-' }));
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
  /** Start a Codex helper from a Claude chat in `mode`; returns the helper's record and its live mode. */
  async helperFrom(mode: string): Promise<{ recordMode: string; liveMode: unknown; state: string; reason: string }> {
    const main = await this.aib.connect('claude', this.project, null, { ownCopy: true, picks: { mode } });
    const [code, out] = await this.swarm.tool(main.id, 'start_helper', {
      title: 'Login tests', job: 'tests', goal: 'Make the login tests pass.', owns: ['test/login/**'],
      done_when: 'the tests pass', reply_with: 'cause', test_cmd: 'none: not needed',
    });
    assertEquals(code, 200, JSON.stringify(out));
    const id = String((out as Json).helper);
    await until(() => this.swarm.registry.get(id)?.state !== 'starting', 'the helper opened or failed', 30);
    const record = this.swarm.registry.get(id)!;
    const chat = this.aib.connections.get(record.chat.live);
    return { recordMode: record.chat.mode, liveMode: chat && (chat.settings.modes as Json).currentModeId, state: record.state, reason: record.reason };
  }
  async [Symbol.asyncDispose](): Promise<void> {
    await this.swarm.stopWatching();
    await this.aib.close().catch(() => {});
    try {
      Deno.removeSync(this.dir, { recursive: true });
    } catch { /* a process may still hold it */ }
  }
}

Deno.test({
  ...T,
  name: 'swarm: a helper started from a bypass chat gets the bypass-level mode (Codex agent-full-access); from a default chat the ask mode',
  async fn() {
    await using bypass = new Box();
    const a = await bypass.helperFrom('bypassPermissions');
    assertEquals(a.state, 'working', a.reason);
    assertEquals([a.recordMode, a.liveMode], ['agent-full-access', 'agent-full-access']);
    await using plain = new Box();
    const b = await plain.helperFrom('default');
    assertEquals(b.state, 'working', b.reason);
    assertEquals([b.recordMode, b.liveMode].map((m) => levelOf('codex', String(m))), [0, 0], 'Codex offers no ask mode: the closest lower level, never a broader one');
    await using plan = new Box();
    const c = await plan.helperFrom('plan');
    assertEquals([c.state, c.recordMode], ['working', 'read-only']);
  },
});

Deno.test('helper-capable is table-driven: a workspace mode and a helper level table go together, and the mode is the edit level', () => {
  for (const a of AGENT_LIST) {
    assertEquals(a.workspaceModes.length > 0, a.helperLevels !== null, `${a.id}: workspaceModes and helperLevels are both given or both empty`);
    if (!a.helperLevels) continue;
    for (const m of a.workspaceModes) assert(a.helperLevels[2].includes(m) || a.helperLevels[3].includes(m), `${a.id}: ${m} is an edit-level mode`);
    assert(helperModes(a.id, null, a.id).length > 0, `${a.id}: an unknown parent gets edit-level helper modes`);
  }
  for (const id of ['qwen', 'vibe', 'antigravity']) assert(AGENT_LIST.find((a) => a.id === id)!.workspaceModes.length > 0, id);
});
