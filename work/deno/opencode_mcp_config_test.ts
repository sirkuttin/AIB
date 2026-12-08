/**
 * OpenCode's MCP servers go in the `mcp` section of OPENCODE_CONFIG_CONTENT, not in ACP session/new (2026-12-07: OpenCode 2.2.7 adds
 * session/new servers only once, at runtime; after it unloads an idle folder AIB's tools were gone). Also `experimental.location_idle_timeout:
 * false`. The shape follows OpenCode's config: local `{type, command: [...], environment, enabled}`, remote `{type, url, headers, enabled}`.
 * The real-OpenCode proof is e2e_opencode_mcp_idle_test.ts.
 */
import { assert, assertEquals } from './_assert.ts';
import { fake, type Json, pause } from './_connection.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { opencodeMcp, opencodeUsable, withOpenCodeDeny, withOpenCodeGuard } from '../../app/server/acp/opencode_config.ts';
import type { McpServer } from '../../app/server/acp/breadth.ts';

const own: McpServer = { name: 'studio_artifact', command: 'keeper', args: ['mcp-forward', 'addr.json'], env: [{ name: 'MCP_FORWARD_HEADERS', value: 'h' }] };
const mine: McpServer = { name: 'mine', command: 'node', args: ['m.js'], env: [] };
const remote: McpServer = { type: 'http', name: 'web', url: 'http://127.0.0.1:1/mcp', headers: [{ name: 'Authorization', value: 'Bearer x' }] };

Deno.test('opencode config: servers become `mcp` entries in OpenCode schema, the user\'s own stay, same name = AIB wins', () => {
  const user = JSON.stringify({ model: 'm', mcp: { theirs: { type: 'local', command: ['x'] }, mine: { type: 'local', command: ['old'] } } });
  const config = JSON.parse(withOpenCodeDeny(user, true, [own, mine, remote, { ...mine, command: 'second' }])!) as Json;
  const mcp = config.mcp as Record<string, Json>;
  assertEquals(mcp.studio_artifact, {
    type: 'local',
    command: ['keeper', 'mcp-forward', 'addr.json'],
    environment: { MCP_FORWARD_HEADERS: 'h' },
    enabled: true,
  });
  assertEquals(mcp.mine, { type: 'local', command: ['node', 'm.js'], environment: {}, enabled: true });
  assertEquals(mcp.web, { type: 'remote', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer x' }, enabled: true });
  assertEquals(mcp.theirs, { type: 'local', command: ['x'] }, "the user's own server stays");
  assertEquals(config.model, 'm');
  assertEquals(Object.keys(opencodeMcp([own, own])), ['studio_artifact']);
  assertEquals(opencodeUsable([own, { ...own, command: 'b' }, mine]).map((s) => s.name), ['studio_artifact', 'mine']);
});

Deno.test('opencode config: no servers = no `mcp` key; the idle unload is off, other experimental keys stay', () => {
  const none = JSON.parse(withOpenCodeDeny(undefined)!) as Json;
  assert(!('mcp' in none));
  assertEquals((none.experimental as Json).location_idle_timeout, false);
  const kept = JSON.parse(withOpenCodeDeny('{"experimental":{"location_idle_timeout":"20 seconds","other":1}}', true, [own])!) as Json;
  assertEquals(kept.experimental, { location_idle_timeout: false, other: 1 });
  assertEquals(JSON.parse(withOpenCodeGuard('opencode', {}, undefined, true, [own]).OPENCODE_CONFIG_CONTENT).mcp.studio_artifact.type, 'local');
  assertEquals(withOpenCodeGuard('claude', {}, undefined, true, [own]), {}, 'another agent gets nothing');
});

async function launch(servers: McpServer[]): Promise<{ params: Json; env: Json; c: Connection }> {
  const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-ocmcp-' }));
  const sep = Deno.build.os === 'windows' ? '\\' : '/';
  const log = dir + sep + 'agent.log';
  const envFile = dir + sep + 'env.json';
  const c = new Connection(fake('--replay-history'), dir, 'opencode', { env: { FAKE_ACP_LOG: log, FAKE_ACP_ENV_FILE: envFile }, start: false });
  c.mcpServers = servers;
  c.startProcess();
  try {
    await c.setup(null);
    await pause(100);
    const calls = Deno.readTextFileSync(log).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Json).filter((m) => m.method === 'session/new');
    const env = JSON.parse(Deno.readTextFileSync(envFile)) as Json;
    return { params: calls[0].params as Json, env, c };
  } finally {
    await c.close();
    try {
      Deno.removeSync(dir, { recursive: true });
    } catch { /* a child still holds a file */ }
  }
}

Deno.test('opencode chat: session/new lists no servers (no duplicate), the launch config has them, the record keeps them', async () => {
  const { params, env, c } = await launch([own, mine]);
  assertEquals(params.mcpServers, []);
  const config = JSON.parse(String(env.OPENCODE_CONFIG_CONTENT)) as Json;
  assertEquals(Object.keys(config.mcp as Json).sort(), ['mine', 'studio_artifact']);
  assertEquals((config.experimental as Json).location_idle_timeout, false);
  assert(c.mcpInConfig());
  assertEquals(c.mcpServers.map((s) => s.name), ['studio_artifact', 'mine']);
});

Deno.test('opencode chat without servers: session/new stays as it was, no `mcp` in the config', async () => {
  const { params, env, c } = await launch([]);
  assertEquals(params.mcpServers, []);
  assert(!('mcp' in JSON.parse(String(env.OPENCODE_CONFIG_CONTENT))));
  assert(!c.mcpInConfig());
});
