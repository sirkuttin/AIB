/**
 * AIB's MCP tools survive OpenCode unloading its project folder (2026-12-07: AIB's helper/doc/publish tools vanished from OpenCode chats).
 *
 * Cause: OpenCode 2.2.7 adds the MCP servers of ACP session/new / session/load only once, at runtime. After 60 minutes idle (the test
 * shortens it: experimental.location_idle_timeout "20 seconds") it unloads the project folder, which stops the server for good, and the
 * next prompt reloads the folder without it. Servers in OpenCode's CONFIG are started again on every reload. The fix
 * (acp/opencode_config.ts): AIB's servers go in the `mcp` section of OPENCODE_CONFIG_CONTENT and session/new lists none.
 *
 * The REAL `opencode acp` (AIB_OPENCODE_EXE, else the one AIB installed) on the stub model API (loopback, dummy key), a temp HOME and
 * XDG_* folders outside the home folder (never the owner's ~/.config/opencode or ~/.local/share/opencode), checked by AIB's test auth
 * guard. The config is the one AIB builds (withOpenCodeDeny) with only the idle time shortened. Prompt 1, idle past the unload,
 * prompt 2: the stub model API's dump of each request shows which tools it offered, and the MCP server's own log (STUB_MCP_LOG) shows
 * whether a server process runs (OpenCode keeps the tool list in the model request after the unload, so the list alone proves nothing). About 2 minutes. Skipped without node or OpenCode.
 *
 * AIB_E2E_OPENCODE_OLD=1 runs the pre-fix route (servers in session/new, none in the config) and expects the tools to be GONE: it shows
 * the test can fail (and that OpenCode still behaves this way).
 */
import { assert, assertEquals, Json, WORK_DIR } from './_e2e.ts';
import { join, NODE_EXE, Stub, T, Temp } from './_e2e_real.ts';
import { assertTestAuth } from '../../app/server/acp/test_auth_guard.ts';
import { withOpenCodeDeny } from '../../app/server/acp/opencode_config.ts';
import type { McpServer } from '../../app/server/acp/breadth.ts';

function opencodeExe(): string | null {
  const named = Deno.env.get('AIB_OPENCODE_EXE');
  const found: string[] = [];
  if (named) found.push(named);
  const local = Deno.env.get('LOCALAPPDATA');
  if (local) {
    try {
      const root = join(local, 'AIB', 'agents', 'opencode');
      for (const e of Deno.readDirSync(root)) found.push(join(root, e.name, 'node_modules', '@opencode', 'cli-windows-x64', 'bin', 'opencode.exe'));
    } catch { /* not installed */ }
  }
  return found.find((p) => {
    try {
      return Deno.statSync(p).isFile;
    } catch {
      return false;
    }
  }) ?? null;
}
const OPENCODE = opencodeExe();

const dec = new TextDecoder();
const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(temp: Temp, old: boolean): Promise<{ offered: boolean[]; starts: number; alive: number }> {
  Deno.mkdirSync(temp.join('stub', 'dump'), { recursive: true });
  const stub = await Stub.start(temp.join('stub'), undefined, ['--dump', temp.join('stub', 'dump')]);
  let agent: Deno.ChildProcess | null = null;
  try {
    const run = temp.path;
    for (const d of ['home', 'cfg', 'data', 'cache', 'state', 'proj', 'tmp']) Deno.mkdirSync(join(run, d), { recursive: true });
    const home = join(run, 'home');
    const mcpLog = join(run, 'mcp.log');
    const server: McpServer = {
      name: 'studio_artifact',
      command: NODE_EXE!,
      args: [join(WORK_DIR, 'stub_mcp_server.js')],
      env: [{ name: 'STUB_MCP_LOG', value: mcpLog }],
    };
    const base = {
      model: 'anthropic/stub-model',
      autoupdate: false,
      share: 'disabled',
      provider: {
        anthropic: {
          options: { baseURL: `${stub.url}/v1`, apiKey: 'stub-dummy-key' },
          models: { 'stub-model': { name: 'stub', tool_call: true, limit: { context: 200000, output: 4096 } } },
        },
      },
    };
    const built = JSON.parse(withOpenCodeDeny(JSON.stringify(base), true, old ? [] : [server])!) as Json;
    (built.experimental as Json).location_idle_timeout = '20 seconds'; // the test only: AIB itself sets false
    const env: Record<string, string> = {
      SystemRoot: Deno.env.get('SystemRoot') ?? '',
      PATH: Deno.env.get('PATH') ?? '',
      TEMP: temp.join('tmp'),
      TMP: temp.join('tmp'),
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(home, 'AppData', 'Local'),
      XDG_CONFIG_HOME: join(run, 'cfg'),
      XDG_DATA_HOME: join(run, 'data'),
      XDG_CACHE_HOME: join(run, 'cache'),
      XDG_STATE_HOME: join(run, 'state'),
      OPENCODE_CONFIG_CONTENT: JSON.stringify(built),
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      ANTHROPIC_API_KEY: 'stub-dummy-key',
    };
    assertTestAuth('opencode', [OPENCODE!, 'acp'], env);
    agent = new Deno.Command(OPENCODE!, { args: ['acp'], env, clearEnv: true, cwd: join(run, 'proj'), stdin: 'piped', stdout: 'piped', stderr: 'null' }).spawn();
    const agentIn = agent.stdin.getWriter();
    const answers = new Map<number, Json>();
    let nextId = 0;
    const send = (message: Json) => agentIn.write(new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'));
    (async () => {
      let buffer = '';
      for await (const chunk of agent!.stdout) {
        buffer += dec.decode(chunk);
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          let message: Json;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if ('id' in message && !('method' in message)) answers.set(message.id as number, message);
          else if ('id' in message) await send({ id: message.id as number, result: { outcome: { outcome: 'cancelled' } } });
        }
      }
    })().catch(() => {});
    const request = async (method: string, params: Json, seconds = 90): Promise<Json> => {
      const number = ++nextId;
      await send({ id: number, method, params });
      const deadline = Date.now() + seconds * 1000;
      while (!answers.has(number)) {
        if (Date.now() > deadline) throw new Error(`no answer to ${method}`);
        await sleepMs(50);
      }
      return answers.get(number)!;
    };
    await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    // what AIB sends: no servers in session/new when they are in the config
    const acpServers = old ? [{ name: server.name, command: server.command, args: server.args, env: server.env }] : [];
    const session = await request('session/new', { cwd: join(run, 'proj'), mcpServers: acpServers });
    assert('result' in session, JSON.stringify(session));
    const sessionId = (session.result as Json).sessionId;
    const prompt = async (text: string) => {
      const done = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
      assert('result' in done, JSON.stringify(done));
    };
    await prompt('first prompt');
    await sleepMs(100_000); // past the 20 s timeout and OpenCode's minute sweep: the folder is unloaded
    await prompt('second prompt');
    const lines = (() => {
      try {
        return Deno.readTextFileSync(mcpLog).split(String.fromCharCode(10));
      } catch {
        return [];
      }
    })();
    const starts = lines.filter((l) => l.startsWith('start')).length;
    const alive = starts - lines.filter((l) => l.startsWith('exit')).length;
    // OpenCode lists MCP tools in its `execute` tool's description ("tools.studio_artifact.publish(): ..."), not as separate model tools
    const requests = [...Deno.readDirSync(temp.join('stub', 'dump'))].filter((e) => e.name.endsWith('.json')).map((e) => Deno.readTextFileSync(temp.join('stub', 'dump', e.name))).filter((t) => t.includes('first prompt'));
    assert(requests.length > 0, 'the stub saw no model request for the prompts');
    const offers = (t: string) => t.includes('tools.studio_artifact.publish');
    const later = requests.filter((t) => t.includes('second prompt'));
    const before = requests.filter((t) => !t.includes('second prompt'));
    assert(later.length > 0, 'the stub saw no model request for the second prompt');
    return { offered: [before.some(offers), later.some(offers)], starts, alive };
  } finally {
    try {
      agent?.kill('SIGKILL'); // only the process this test started
    } catch { /* gone */ }
    await agent?.status.catch(() => {});
    await stub.stop();
  }
}

Deno.test({
  name: 'OpenCode MCP: AIB tools in the config are still offered after OpenCode unloads the idle folder',
  ignore: !(NODE_EXE && OPENCODE) || Deno.env.get('AIB_E2E_OPENCODE_OLD') === '1',
  ...T,
  async fn() {
    using temp = new Temp('aib-ocmcp-');
    const { offered, starts, alive } = await run(temp, false);
    assert(offered[0], 'prompt 1 offers the studio_artifact tools');
    assert(starts >= 2, `the folder was unloaded and the server started again (starts: ${starts})`);
    assertEquals(alive, 1, 'one server process runs after the reload');
    assert(offered[1], 'prompt 2 (after the unload) offers the studio_artifact tools');
  },
});

Deno.test({
  name: 'OpenCode MCP (old route, session/new only): the tools are gone after the unload',
  ignore: !(NODE_EXE && OPENCODE) || Deno.env.get('AIB_E2E_OPENCODE_OLD') !== '1',
  ...T,
  async fn() {
    using temp = new Temp('aib-ocmcp-old-');
    // (the tool list text in the model request is kept across the unload, so the server process is what shows the loss)
    const { offered, starts, alive } = await run(temp, true);
    assert(offered[0], 'prompt 1 offers the tools');
    assertEquals(starts, 1, 'the server is not started again after the unload');
    assertEquals(alive, 0, 'no server runs after the unload (the bug)');
  },
});
