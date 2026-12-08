/**
 * Native subagents off through the agent's own config: one table-driven path (agents/agent_table.ts: subagents 'deny' / 'env-off',
 * configEnv, toolsOffEnv; acp/native_off_env.ts, acp/opencode_config.ts). Per-agent config generation comes from the table, and the
 * "never neither" rule (OpenCode precedent, commit 68af3cba) is checked for every agent: its native subagents are off (hooks, fence,
 * flag, or config WITH the helper tool) or the agent is asked not to edit with them, never nothing.
 * Temp folders only; the fake ACP agent; no real CLI.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE, NODE, until } from './_connection.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { AGENT_LIST, subagentControlOf } from '../../app/server/agents/agent_table.ts';
import { nativeOffByConfig, nativeAskedOnly, withToolsOff } from '../../app/server/acp/native_off_env.ts';
import { configEnvOf, withOpenCodeGuard } from '../../app/server/acp/opencode_config.ts';
import { NATIVE_ASKED_NOTE, nativeSubagentLine, OPENCODE_SUBAGENTS_OFF_NOTE } from '../../app/server/acp/prompts.ts';
import { artifactToolCommand } from '../../app/server/artifacts/mcp.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === 'windows' ? '\\' : '/';
const FLAG = 'AIB_OPENCODE_DENY_TASK';

/** The environment a launch of this agent gets for a chat with / without the helper tool, from the config path alone. */
function launchEnv(provider: string, helperTool: boolean): Record<string, string> {
  let env = withOpenCodeGuard(provider, {}, undefined, helperTool);
  env = withToolsOff(provider, env, undefined, helperTool);
  return env;
}

/** Does this launch environment turn the agent's native subagents off? */
function turnedOff(provider: string, env: Record<string, string>): boolean {
  const facts = AGENT_LIST.find((a) => a.id === provider)!;
  for (const name of facts.configEnv) {
    const config = env[name] ? JSON.parse(env[name]) as Json : null;
    if ((config?.permission as Json | undefined)?.task !== 'deny') return false;
  }
  if (facts.toolsOffEnv) {
    const list = env[facts.toolsOffEnv.env] ? JSON.parse(env[facts.toolsOffEnv.env]) as string[] : [];
    if (!facts.toolsOffEnv.tools.every((t) => list.includes(t))) return false;
  }
  return facts.configEnv.length > 0 || !!facts.toolsOffEnv;
}

Deno.test('native off by config: every config agent turns its subagents off with the helper tool, keeps them without (never neither)', () => {
  const config = AGENT_LIST.filter((a) => a.subagents === 'deny' || a.subagents === 'env-off');
  assertEquals(config.map((a) => a.id).sort(), ['kilo', 'opencode', 'vibe'], 'the agents on the config path');
  for (const a of config) {
    assert(nativeOffByConfig(a.id), a.id);
    assert(a.configEnv.length > 0 || a.toolsOffEnv, `${a.id}: the table names where its config goes`);
    assert(turnedOff(a.id, launchEnv(a.id, true)), `${a.id}: off with the helper tool`);
    assert(!turnedOff(a.id, launchEnv(a.id, false)), `${a.id}: native subagents stay without the helper tool`);
    assertEquals(nativeSubagentLine(a.id, true), OPENCODE_SUBAGENTS_OFF_NOTE, `${a.id}: told the helper tool replaces them`);
    assertEquals(nativeSubagentLine(a.id, false), NATIVE_ASKED_NOTE, `${a.id}: asked when they stay`);
  }
});

Deno.test('native off by config: the never-neither rule holds for every agent in the table and for a custom agent', () => {
  for (const id of [...AGENT_LIST.map((a) => a.id), 'custom-x']) {
    const control = subagentControlOf(id);
    for (const helperTool of [true, false]) {
      let enforced: boolean;
      if (control === 'deny' || control === 'env-off') enforced = turnedOff(id, launchEnv(id, helperTool));
      else enforced = control !== 'none'; // hooks, hooks-key, fence, off-flag: on in every chat (their own setup)
      const asked = nativeSubagentLine(id, enforced) !== '';
      const line = nativeSubagentLine(id, enforced);
      // off: the replacement is named; kept: the agent is asked; the others (hooks, fence, flag) have their own prompt lines
      assert(
        enforced || asked,
        `${id} (helper tool: ${helperTool}): subagents neither off nor asked about`,
      );
      if (control === 'none') assertEquals(line, NATIVE_ASKED_NOTE, `${id}: asked only`);
      if (control === 'deny' || control === 'env-off') {
        assertEquals(line, enforced ? OPENCODE_SUBAGENTS_OFF_NOTE : NATIVE_ASKED_NOTE, `${id}`);
      }
    }
  }
  assert(nativeAskedOnly('custom-x') && nativeAskedOnly('cursor') && !nativeAskedOnly('vibe'));
});

Deno.test('native off by config: Kilo gets OpenCode\'s config in both names; Vibe keeps the user\'s own disabled tools', () => {
  assertEquals([...configEnvOf('kilo')].sort(), ['KILO_CONFIG_CONTENT', 'OPENCODE_CONFIG_CONTENT']);
  const kilo = withOpenCodeGuard('kilo', { KILO_CONFIG_CONTENT: JSON.stringify({ model: 'm' }) }, undefined, true);
  assertEquals(kilo.KILO_CONFIG_CONTENT, kilo.OPENCODE_CONFIG_CONTENT);
  assertEquals((JSON.parse(kilo.KILO_CONFIG_CONTENT) as Json).model, 'm', "the user's own inline config stays");
  assertEquals(withToolsOff('vibe', {}, '["grep","task"]', true).VIBE_DISABLED_TOOLS, '["grep","task"]');
  assertEquals(withToolsOff('vibe', {}, '["grep"]', true).VIBE_DISABLED_TOOLS, '["grep","task"]');
  assertEquals(withToolsOff('vibe', {}, undefined, true).VIBE_DISABLED_TOOLS, '["task"]');
  assertEquals(withToolsOff('vibe', {}, 'not json', true), {}, 'a value AIB cannot read is left alone');
  assertEquals(withToolsOff('vibe', {}, undefined, false), {}, 'no helper tool: nothing turned off');
  assertEquals(withToolsOff('claude', {}, undefined, true), {}, 'another agent gets nothing');
});

Deno.test({
  name: 'native off by config launch: Kilo and Vibe start with their subagents off only in a main chat with AIB\'s tool server',
  ...T,
  async fn() {
    const run = async (provider: string, own: boolean, role: 'main' | 'helper') => {
      const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-nativeoff-' }));
      const file = dir + SEP + 'env.json';
      const c = new Connection([NODE, FAKE], dir, provider, { env: { FAKE_ACP_ENV_FILE: file }, start: false });
      c.swarm = { role };
      if (own) c.mcpServers = [{ name: 'studio_artifact', ...artifactToolCommand(), env: [] } as never];
      c.startProcess();
      try {
        await c.setup(null);
        await until(() => { try { return Deno.statSync(file).isFile; } catch { return false; } }, 'the env file');
        const got = JSON.parse(Deno.readTextFileSync(file)) as Json;
        return {
          kilo: ((JSON.parse(String(got.KILO_CONFIG_CONTENT ?? 'null')) as Json | null)?.permission as Json | undefined)?.task,
          vibe: got.VIBE_DISABLED_TOOLS,
        };
      } finally {
        await c.close();
        try { Deno.removeSync(dir, { recursive: true }); } catch { /* held */ }
      }
    };
    Deno.env.delete(FLAG);
    try {
      assertEquals((await run('kilo', true, 'main')).kilo, 'deny');
      assertEquals((await run('vibe', true, 'main')).vibe, '["task"]');
      assertEquals((await run('kilo', false, 'main')).kilo, undefined, 'no AIB tool server: native task stays');
      assertEquals((await run('vibe', false, 'main')).vibe, null);
      assertEquals((await run('vibe', true, 'helper')).vibe, null, 'a helper chat cannot lead helpers: native task stays');
      Deno.env.set(FLAG, '0');
      assertEquals((await run('vibe', true, 'main')).vibe, null, 'switched off');
      assertEquals((await run('kilo', true, 'main')).kilo, undefined, 'switched off');
    } finally {
      Deno.env.delete(FLAG);
    }
  },
});
