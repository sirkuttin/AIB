/**
 * OpenCode: native `task` is denied only where the chat really has AIB's helper tool (AIB_OPENCODE_DENY_TASK=0 turns it off; it was
 * opt-in 2026-12-07 until AIB's tools stayed after OpenCode unloads an idle folder: AIB's servers are in the OpenCode config now).
 * Also: the chat's session setup lists AIB's tool server whatever the project's tool-server chip says, and the one-time
 * "built-in subagents are off" line is part of the one instructions fallback (told per opening, again after a resume). Temp folders only; fake agent.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE, FAKE_UNIQUE, NODE, until } from './_connection.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { OPENCODE_CONFIG_ENV, withOpenCodeDeny, withOpenCodeGuard } from '../../app/server/acp/opencode_config.ts';
import { artifactToolCommand } from '../../app/server/artifacts/mcp.ts';
import { Aib } from '../../app/server/host/aib.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === 'windows' ? '\\' : '/';
const FLAG = 'AIB_OPENCODE_DENY_TASK';

Deno.test('opencode config: without the helper tool native task stays allowed (no deny), shell rules stay', () => {
  const config = JSON.parse(withOpenCodeDeny(undefined, false)!) as Json;
  assertEquals((config.permission as Json).task, undefined);
  assert(!(config.permissions as Json[]).some((r) => r.action === 'task'));
  assert((config.permissions as Json[]).some((r) => r.action === 'shell' && r.effect === 'deny'));
  assertEquals(JSON.parse(withOpenCodeGuard('opencode', {}, undefined, false)[OPENCODE_CONFIG_ENV]).permission.task, undefined);
  assertEquals(JSON.parse(withOpenCodeGuard('opencode', {}, undefined, true)[OPENCODE_CONFIG_ENV]).permission.task, 'deny');
});

Deno.test({
  name: 'opencode launch: task is denied only with the helper tool (own tool server, main chat) and the switch not off',
  ...T,
  async fn() {
    const run = async (own: boolean, role: 'main' | 'helper') => {
      const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-ochelper-' }));
      const file = dir + SEP + 'env.json';
      const c = new Connection([NODE, FAKE], dir, 'opencode', { env: { FAKE_ACP_ENV_FILE: file }, start: false });
      c.swarm = { role };
      if (own) c.mcpServers = [{ name: 'studio_artifact', ...artifactToolCommand(), env: [] } as never];
      c.startProcess();
      try {
        await c.setup(null);
        await until(() => { try { return Deno.statSync(file).isFile; } catch { return false; } }, 'the env file');
        return (JSON.parse(String((JSON.parse(Deno.readTextFileSync(file)) as Json).OPENCODE_CONFIG_CONTENT)) as Json).permission as Json;
      } finally {
        await c.close();
        try { Deno.removeSync(dir, { recursive: true }); } catch { /* held */ }
      }
    };
    Deno.env.delete(FLAG);
    assertEquals((await run(true, 'main')).task, 'deny', 'default: denied');
    Deno.env.set(FLAG, '0');
    try {
      assertEquals((await run(true, 'main')).task, undefined, 'switched off: native task stays');
      Deno.env.delete(FLAG);
      assertEquals((await run(false, 'main')).task, undefined, 'no AIB tool server: native task stays');
      assertEquals((await run(true, 'helper')).task, undefined, 'a helper chat cannot lead helpers: native task stays');
    } finally {
      Deno.env.delete(FLAG);
    }
  },
});

Deno.test({
  name: "opencode chat: setup lists AIB's tool server whatever the chip says; the subagents-off note is told once per opening, again after a resume",
  ...T,
  async fn() {
    const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-ochelper-aib-' }));
    const state = dir + SEP + 'state';
    const work = dir + SEP + 'app';
    Deno.mkdirSync(work, { recursive: true });
    const aibs: Aib[] = [];
    const make = () => {
      const aib = new Aib({ stateDir: state, port: 0, ownersDir: null, autoReconnect: false, artifactTransport: 'stdio' } as never);
      aib.ownerProbe = () => null;
      aib.connectionFactory = (_command, cwd, _provider, options) =>
        new Connection([NODE, FAKE_UNIQUE, '--cancel-aware'], cwd, 'opencode', { ...options });
      aibs.push(aib);
      return aib;
    };
    Deno.env.delete(FLAG);
    try {
      const aib = make();
      // the project's tool server choice: another server off (the "Tools 1 of 12" chip)
      aib.toolServers?.store.update(aib.toolServers.keyOf(work)!, { server: 'some-other', on: false });
      const c = await aib.connect('claude', work);
      assertEquals(c.provider, 'opencode');
      assert(c.$sessionMcp.some((s) => s.name === 'studio_artifact'), "session/new lists AIB's tool server (the helper tool)");
      assert(c.hasHelperTool());
      const ctx = async () => (await c.contextForPrompt!(c)) as [string, unknown] | null;
      const first = await ctx();
      assert(first && first[0].includes('Built-in subagents') && first[0].includes('`helper`'), 'the note names the replacement');
      await c.contextSent!(c, first![1]);
      assertEquals(await ctx(), null, 'said once');
      c.artifactPrompt(c.$sessionMcp); // a resume or take-over opens the session again: the instructions are told again
      const again = await ctx();
      assert(again && again[0].includes('Built-in subagents'), 'told again after a resume');
      await c.contextSent!(c, again![1]);
      Deno.env.set(FLAG, '0'); // switch off: nothing was denied, so no note
      const quiet = new Connection([NODE, FAKE], work, 'opencode', { start: false });
      quiet.swarm = { role: 'main' };
      quiet.mcpServers = c.mcpServers;
      let told = '';
      quiet.promptFallback = (t) => {
        told = t;
      };
      quiet.artifactPrompt(quiet.mcpServers);
      assert(!told.includes('Built-in subagents'), 'no note when the task tool was not denied');
    } finally {
      Deno.env.delete(FLAG);
      for (const a of aibs.reverse()) await a.close().catch(() => {});
      try { Deno.removeSync(dir, { recursive: true }); } catch { /* held */ }
    }
  },
});
