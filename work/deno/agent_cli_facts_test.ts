/**
 * Real-CLI facts behind the agent table (agents/agent_table.ts) for the agents the parity ledger worked on: Copilot, Maki, Kilo, Goose,
 * Antigravity, Kimi, Cline, Cursor. Each test starts the REAL program (skipped, with a note, when it is not installed) and confirms the
 * mode ids, bypass mode, edit level, permission-request shape and deny mechanism the table records. Research note with every probe:
 * aib-shared/research/agent-cli-facts-2026-12-08.md.
 *
 * Where a program is found: the env var AIB_CLI_<ID> (a program path, or a JSON array for `node <entry>`), else AIB's own install or PATH
 * (agents/beta_agents.ts resolveBeta). Isolation (owner rules): every launch goes through acp/test_auth_guard.ts (a loopback stub endpoint and
 * a dummy key, never a sign-in), the process gets a CLEARED environment with HOME / APPDATA / XDG_* / TEMP in a throw-away folder outside
 * the home folder, nothing is read from the owner's agent folders, keyring or accounts, and no window opens (stdio is piped).
 */
import { assert, assertEquals } from './_assert.ts';
import { agentTempDirSync } from './_agent_tmp.ts';
import { acpProbe, stubModelApi } from './_e2e.ts';
import { resolveBeta } from '../../app/server/agents/beta_agents.ts';
import { assertTestAuth } from '../../app/server/acp/test_auth_guard.ts';
import { withLaunchDeny } from '../../app/server/acp/launch_deny.ts';
import { AGENT_TABLE } from '../../app/server/agents/agent_table.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const WIN = Deno.build.os === 'windows';
const SEP = WIN ? '\\' : '/';
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- finding the program ---------------------------------------------------------------------------------------------------------
async function findCli(id: string): Promise<string[] | null> {
  const over = Deno.env.get(`AIB_CLI_${id.toUpperCase()}`);
  if (over) return over.trim().startsWith('[') ? JSON.parse(over) as string[] : [over];
  try {
    const launch = await resolveBeta(id);
    return launch.found && launch.base.length ? launch.base : null;
  } catch {
    return null;
  }
}

// ---- the throw-away world --------------------------------------------------------------------------------------------------------
const WORLD = Deno.realPathSync(agentTempDirSync('aib-cli-facts-'));
let counter = 0;
interface Box {
  home: string;
  cwd: string;
  env: Record<string, string>;
}
/** A fresh home and project folder with a cleared environment: nothing of the owner's reaches the agent. */
function box(extra: Record<string, string> = {}): Box {
  const root = `${WORLD}${SEP}b${++counter}`;
  const home = `${root}${SEP}home`;
  const cwd = `${root}${SEP}project`;
  for (const d of [home, cwd, `${home}${SEP}AppData${SEP}Roaming`, `${home}${SEP}AppData${SEP}Local`, `${home}${SEP}tmp`]) Deno.mkdirSync(d, { recursive: true });
  const keep: Record<string, string> = {};
  for (const k of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'WINDIR', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']) {
    const v = Deno.env.get(k);
    if (v !== undefined) keep[k] = v;
  }
  const env: Record<string, string> = {
    ...keep,
    HOME: home,
    USERPROFILE: home,
    APPDATA: `${home}${SEP}AppData${SEP}Roaming`,
    LOCALAPPDATA: `${home}${SEP}AppData${SEP}Local`,
    XDG_CONFIG_HOME: `${home}${SEP}.config`,
    XDG_DATA_HOME: `${home}${SEP}.local${SEP}share`,
    XDG_STATE_HOME: `${home}${SEP}.local${SEP}state`,
    XDG_CACHE_HOME: `${home}${SEP}.cache`,
    TEMP: `${home}${SEP}tmp`,
    TMP: `${home}${SEP}tmp`,
    TMPDIR: `${home}${SEP}tmp`,
    GH_CONFIG_DIR: `${home}${SEP}gh`,
    CLOUDSDK_CONFIG: `${home}${SEP}gcloud`,
    ...extra,
  };
  return { home, cwd, env };
}

/** The stub model API (work/stub_model_api.js): an Anthropic-compatible endpoint on loopback, optionally scripted. */
class Stub {
  child!: Deno.ChildProcess;
  port = 0;
  async start(script?: unknown): Promise<this> {
    const args = [stubModelApi, '--port', '0', '--stdin'];
    if (script) {
      const file = `${WORLD}${SEP}stub-${++counter}.json`;
      Deno.writeTextFileSync(file, JSON.stringify(script));
      args.push('--script', file);
    }
    this.child = new Deno.Command('node', { args, stdin: 'piped', stdout: 'piped', stderr: 'null' }).spawn();
    const reader = this.child.stdout.getReader();
    let text = '';
    const deadline = Date.now() + 15000;
    while (!/STUB_PORT=(\d+)/.test(text) && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec(value);
    }
    reader.releaseLock();
    void this.child.stdout.cancel().catch(() => {});
    this.port = Number(/STUB_PORT=(\d+)/.exec(text)?.[1] ?? 0);
    assert(this.port > 0, 'the stub model API did not start');
    return this;
  }
  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }
  async stop(): Promise<void> {
    try {
      await this.child.stdin.close();
    } catch { /* gone */ }
    try {
      this.child.kill();
    } catch { /* gone */ }
    await this.child.status.catch(() => {});
  }
}

// ---- a minimal ACP client: initialize, session/new, set_mode ---------------------------------------------------------------------
interface Reply {
  init: Json;
  session: Json;
  setMode: (id: string) => Promise<Json>;
  close: () => Promise<void>;
}
async function acpSession(provider: string, program: string[], args: string[], b: Box, probeEnv?: Record<string, string>): Promise<Reply | { error: string }> {
  const command = [...program, ...args];
  assertTestAuth(provider, command, { ...b.env, ...probeEnv }); // refuses before any process exists unless the auth is the test's stub
  const child = new Deno.Command(command[0], { args: command.slice(1), cwd: b.cwd, env: { ...b.env, ...probeEnv }, clearEnv: true, stdin: 'piped', stdout: 'piped', stderr: 'null' })
    .spawn();
  const writer = child.stdin.getWriter();
  const waiting = new Map<number, (m: Json) => void>();
  let buffered = '';
  const pump = (async () => {
    for await (const chunk of child.stdout) {
      buffered += dec(chunk);
      let at: number;
      while ((at = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, at).trim();
        buffered = buffered.slice(at + 1);
        try {
          const m = JSON.parse(line) as Json;
          if (typeof m.id === 'number' && waiting.has(m.id) && m.method === undefined) {
            waiting.get(m.id)!(m);
            waiting.delete(m.id);
          } else if (m.id !== undefined && m.method) { // an agent request: refuse (cancel), never allow
            void writer.write(new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'cancelled' } } }) + '\n'));
          }
        } catch { /* not JSON-RPC */ }
      }
    }
  })();
  let id = 0;
  const call = (method: string, params: Json, ms = 40000) =>
    new Promise<Json>((resolve) => {
      const my = ++id;
      waiting.set(my, resolve);
      void writer.write(new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: my, method, params }) + '\n'));
      setTimeout(() => resolve({ error: { message: `timeout: ${method}` } }), ms);
    });
  const close = async () => {
    try {
      child.kill();
    } catch { /* gone */ }
    await child.status.catch(() => {});
    await pump.catch(() => {});
  };
  const init = await call('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true } },
    clientInfo: { name: 'aib-cli-facts', version: '0' },
  });
  const session = await call('session/new', { cwd: b.cwd, mcpServers: [] });
  if (!session.result) {
    await close();
    return { error: JSON.stringify(session.error ?? session) };
  }
  const result = session.result as Json;
  return {
    init: (init.result ?? {}) as Json,
    session: result,
    setMode: async (modeId: string) => await call('session/set_mode', { sessionId: result.sessionId, modeId }, 15000),
    close,
  };
}
const modeIds = (r: Reply): string[] => (((r.session.modes as Json | undefined)?.availableModes ?? []) as Json[]).map((m) => String(m.id));
const configValues = (r: Reply, id: string): string[] => {
  const o = ((r.session.configOptions ?? []) as Json[]).find((x) => x.id === id);
  return ((o?.options ?? []) as Json[]).map((x) => String(x.value));
};
function ok(r: Reply | { error: string }): Reply {
  assert('session' in r, `session/new failed: ${'error' in r ? r.error : ''}`);
  return r;
}

async function helpOf(program: string[], args: string[], b: Box): Promise<string> {
  const out = await new Deno.Command(program[0], { args: [...program.slice(1), ...args], cwd: b.cwd, env: b.env, clearEnv: true, stdin: 'null', stdout: 'piped', stderr: 'piped' }).output();
  return dec(out.stdout) + dec(out.stderr);
}

/** One scripted ACP prompt through work/acp_probe.js (a native program with --exe): the events file lists every request and update. */
async function promptEvents(program: string[], args: string[], b: Box, words: string, probeEnv: Record<string, string>, provider: string): Promise<Json[]> {
  assertTestAuth(provider, [...program, ...args], { ...b.env, ...probeEnv });
  const events = `${b.home}${SEP}events.jsonl`;
  const out = await new Deno.Command('node', {
    args: [acpProbe, '--events', events, '--exe', '--graceful', '3', '--args', JSON.stringify(args), program[0], 'new', b.cwd, words],
    env: { ...b.env, ...probeEnv },
    clearEnv: true,
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }).output();
  assert(out.code === 0, `acp_probe failed: ${dec(out.stdout)} ${dec(out.stderr)}`);
  try {
    return Deno.readTextFileSync(events).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Json);
  } catch {
    return [];
  }
}
const skip = (id: string) => console.log(`skipped: ${id} is not installed (set AIB_CLI_${id.toUpperCase()} or install it)`);
const sameSet = (a: readonly string[], b: readonly string[]) => assertEquals([...a].sort(), [...b].sort());

// ---- Copilot ---------------------------------------------------------------------------------------------------------------------
Deno.test({
  name: 'Copilot (real CLI): modes agent / plan / autopilot, the table levels, --deny-tool refuses a command even with --allow-all-tools, request shape',
  ...T,
  async fn() {
    const cli = await findCli('copilot');
    if (!cli) return skip('copilot');
    const stub = await new Stub().start({
      rules: [
        { when: 'run the guard test', in: 'last', once: true, reply: { text: 'running', tools: [{ id: 'toolu_g1', name: 'powershell', input: { command: 'git worktree remove x', description: 'guard test', initial_wait: 5 } }] } },
        { when: 'toolu_g1', in: 'last', once: true, reply: { text: 'done' } },
      ],
    });
    try {
      const probeEnv = { COPILOT_PROVIDER_BASE_URL: stub.url, COPILOT_PROVIDER_TYPE: 'anthropic', COPILOT_PROVIDER_API_KEY: 'dummy', COPILOT_MODEL: 'stub-model', COPILOT_OFFLINE: 'true' };
      const base = box();
      const env = { ...probeEnv, COPILOT_HOME: `${base.home}${SEP}.copilot` };
      const modes = ok(await acpSession('copilot', cli, ['--acp', '--no-auto-update'], base, env));
      try {
        const levels = AGENT_TABLE.copilot.parentLevels;
        sameSet(modeIds(modes), [...levels[0], ...levels[1], ...levels[3]]); // #plan, #agent, #autopilot: exactly the table's ids
        assertEquals(AGENT_TABLE.copilot.workspaceModes.length, 0); // none of them edits inside the folder without asking
        assert(configValues(modes, 'allow_all').includes('on'), 'the allow_all config option');
      } finally {
        await modes.close();
      }
      const help = await helpOf(cli, ['--help'], base);
      assert(help.includes('--deny-tool') && help.includes('--allow-all-tools'), 'help lists the deny and allow-all flags');
      // asking: the request is an `execute` with the command in rawInput.command (the table's shellCommand)
      const asked = await promptEvents(cli, ['--acp', '--no-auto-update'], box(), 'run the guard test', env, 'copilot');
      const request = asked.find((e) => e.request === 'session/request_permission');
      const call = ((request?.params as Json | undefined)?.toolCall ?? {}) as Json;
      assertEquals([call.kind, (call.rawInput as Json | undefined)?.command], ['execute', 'git worktree remove x']);
      assertEquals(AGENT_TABLE.copilot.shellCommand, 'rawInput.command');
    } finally {
      await stub.stop();
    }
    // allow-all (what autopilot does): the command runs, unless AIB's deny flags are in the launch command
    const ran = async (args: string[]) => {
      const s2 = await new Stub().start({
        rules: [
          { when: 'run the guard test', in: 'last', once: true, reply: { text: 'running', tools: [{ id: 'toolu_g1', name: 'powershell', input: { command: 'git worktree remove x', description: 'guard test', initial_wait: 5 } }] } },
          { when: 'toolu_g1', in: 'last', once: true, reply: { text: 'done' } },
        ],
      });
      try {
        const b = box();
        const events = await promptEvents(cli, args, b, 'run the guard test', {
          COPILOT_PROVIDER_BASE_URL: s2.url,
          COPILOT_PROVIDER_TYPE: 'anthropic',
          COPILOT_PROVIDER_API_KEY: 'dummy',
          COPILOT_MODEL: 'stub-model',
          COPILOT_OFFLINE: 'true',
          COPILOT_HOME: `${b.home}${SEP}.copilot`,
        }, 'copilot');
        const text = JSON.stringify(events);
        return { completed: text.includes('"status":"completed"'), refused: text.includes('"status":"failed"') && !text.includes('exit code') };
      } finally {
        await s2.stop();
      }
    };
    const open = await ran(['--acp', '--no-auto-update', '--allow-all-tools']);
    assertEquals(open, { completed: true, refused: false }, 'allow-all runs the command (the gap the flags close)');
    const guarded = await ran(withLaunchDeny('copilot', ['copilot', '--acp', '--no-auto-update', '--allow-all-tools']).slice(1));
    assertEquals(guarded, { completed: false, refused: true }, 'AIB\'s --deny-tool flags refuse it in allow-all');
  },
});

// ---- Maki ------------------------------------------------------------------------------------------------------------------------
Deno.test({
  name: 'Maki (real CLI): modes build / plan, build writes inside the folder without asking and asks for bash (rawInput.command), --yolo is a flag',
  ...T,
  async fn() {
    const cli = await findCli('maki');
    if (!cli) return skip('maki');
    const b = box();
    const write = `${b.cwd}${SEP}inside.txt`;
    const stub = await new Stub().start({
      rules: [
        { when: 'run the guard test', in: 'last', once: true, reply: { text: 'w', tools: [{ id: 'toolu_w1', name: 'write', input: { path: write, content: 'hi' } }] } },
        { when: 'toolu_w1', in: 'last', once: true, reply: { text: 'b', tools: [{ id: 'toolu_b1', name: 'bash', input: { command: 'git worktree remove x', description: 'guard' } }] } },
        { when: 'toolu_b1', in: 'last', once: true, reply: { text: 'done' } },
      ],
    });
    try {
      const env = { ANTHROPIC_BASE_URL: stub.url, ANTHROPIC_API_KEY: 'dummy-key-not-real' };
      const s = ok(await acpSession('maki', cli, ['acp'], b, env));
      try {
        sameSet(modeIds(s), [...AGENT_TABLE.maki.parentLevels[0], ...AGENT_TABLE.maki.parentLevels[2]]); // plan + build, nothing at the bypass level
        assertEquals(AGENT_TABLE.maki.workspaceModes, ['build']);
      } finally {
        await s.close();
      }
      assert((await helpOf(cli, ['--help'], b)).includes('--yolo'), '--yolo is a launch flag');
      const events = await promptEvents(cli, ['acp'], b, 'run the guard test', env, 'maki');
      assert(Deno.statSync(write).isFile, 'build wrote inside the folder without a request');
      const requests = events.filter((e) => e.request === 'session/request_permission').map((e) => ((e.params as Json).toolCall ?? {}) as Json);
      assertEquals(requests.length, 1, 'only the bash command asked');
      assertEquals([requests[0].kind, (requests[0].rawInput as Json).command], ['execute', 'git worktree remove x']);
    } finally {
      await stub.stop();
    }
  },
});

// ---- Kilo ------------------------------------------------------------------------------------------------------------------------
Deno.test({
  name: 'Kilo (real CLI): the mode config option is code / debug / plan / ask / orchestrator, no session modes, no bypass mode',
  ...T,
  async fn() {
    const cli = await findCli('kilo');
    if (!cli) return skip('kilo');
    const b = box();
    const config = JSON.stringify({ provider: { stub: { npm: '@ai-sdk/openai-compatible', name: 'stub', options: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'dummy' }, models: { m: { name: 'm' } } } }, model: 'stub/m' });
    const s = ok(await acpSession('kilo', cli, ['acp'], b, { KILO_CONFIG_CONTENT: config, OPENCODE_CONFIG_CONTENT: config, KILO_DISABLE_AUTOUPDATE: '1' }));
    try {
      assertEquals(modeIds(s), []);
      const t = AGENT_TABLE.kilo;
      sameSet(configValues(s, 'mode'), [...t.parentLevels[0], ...t.parentLevels[2]]); // plan, ask, orchestrator | code, debug
      assertEquals(t.workspaceModes, ['code']);
      assertEquals(t.parentLevels[3], []); // YOLO is a session permission rule, not a mode id
    } finally {
      await s.close();
    }
  },
});

// ---- Goose -----------------------------------------------------------------------------------------------------------------------
Deno.test({
  name: 'Goose (real CLI): modes auto (the default, no asking) / approve / smart_approve, no read-only mode',
  ...T,
  async fn() {
    const cli = await findCli('goose');
    if (!cli) return skip('goose');
    const b = box();
    const s = ok(await acpSession('goose', cli, ['acp'], b, { OPENAI_HOST: 'http://127.0.0.1:9', OPENAI_API_KEY: 'dummy', GOOSE_PROVIDER: 'openai', GOOSE_MODEL: 'stub', GOOSE_DISABLE_KEYRING: '1' }));
    try {
      const t = AGENT_TABLE.goose.parentLevels;
      sameSet(modeIds(s), [...t[1], ...t[3]]);
      assertEquals((s.session.modes as Json).currentModeId, 'auto'); // the default mode runs everything without asking
      assertEquals(t[3], ['auto']);
      assertEquals(t[0], []);
    } finally {
      await s.close();
    }
  },
});

// ---- Antigravity -----------------------------------------------------------------------------------------------------------------
Deno.test({
  name: 'Antigravity (real CLI): ACP modes default / accept-edits / plan, auto is a real id that is refused where it is not rolled out',
  ...T,
  async fn() {
    const cli = await findCli('antigravity');
    if (!cli) return skip('antigravity');
    const b = box({ GEMINI_API_KEY: 'dummy-not-a-real-key', GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:9' });
    const gemDir = `${b.home}${SEP}gemini-home`;
    Deno.mkdirSync(`${gemDir}${SEP}antigravity-cli`, { recursive: true });
    Deno.writeTextFileSync(`${gemDir}${SEP}antigravity-cli${SEP}settings.json`, '{"modelProvider": "gemini"}');
    const s = ok(await acpSession('antigravity', cli, ['acp', '--disable-telemetry', '--gemini-dir', gemDir], b));
    try {
      const t = AGENT_TABLE.antigravity.parentLevels;
      sameSet(modeIds(s), [...t[0], ...t[1], ...t[2]]);
      const auto = await s.setMode('auto');
      assertEquals(t[3], ['auto']);
      // the id is known to the program: either it is accepted, or the refusal names the Auto mode (an unknown id says "Unknown mode")
      assert(auto.error === undefined || /Auto mode is not available/.test(JSON.stringify(auto.error)), JSON.stringify(auto));
      const unknown = await s.setMode('not-a-mode');
      assert(/Unknown mode/.test(JSON.stringify(unknown.error)), JSON.stringify(unknown));
    } finally {
      await s.close();
    }
    assert((await helpOf(cli, ['--help'], b)).includes('--dangerously-skip-permissions'));
  },
});

// ---- Kimi ------------------------------------------------------------------------------------------------------------------------
Deno.test({
  name: 'Kimi (real CLI): modes default / plan / auto / yolo; auto and yolo are the table\'s bypass ids',
  ...T,
  async fn() {
    const cli = await findCli('kimi');
    if (!cli) return skip('kimi');
    const b = box();
    const s = ok(await acpSession('kimi', cli, ['acp'], b, { KIMI_MODEL_BASE_URL: 'http://127.0.0.1:9/v1', KIMI_MODEL_API_KEY: 'dummy', KIMI_MODEL_NAME: 'stub', KIMI_MODEL_PROVIDER_TYPE: 'openai', KIMI_CODE_HOME: `${b.home}${SEP}kimi-code`, KIMI_DISABLE_TELEMETRY: '1', KIMI_CODE_NO_AUTO_UPDATE: '1' }));
    try {
      const t = AGENT_TABLE.kimi.parentLevels;
      sameSet(modeIds(s), [...t[0], ...t[1], ...t[3]]);
      assertEquals(t[3], ['auto', 'yolo']);
      for (const id of modeIds(s)) assertEquals((await s.setMode(id)).error, undefined, id);
    } finally {
      await s.close();
    }
  },
});

// ---- Cline -----------------------------------------------------------------------------------------------------------------------
Deno.test({
  name: 'Cline (real CLI): a provider on loopback in its own folders, ACP asks for a sign-in method before a session, help lists --hooks-dir / --yolo / --acp',
  ...T,
  async fn() {
    const cli = await findCli('cline');
    if (!cli) return skip('cline');
    const b = box();
    const data = `${b.home}${SEP}cdata`;
    const conf = `${b.home}${SEP}cconf`;
    const set = await new Deno.Command(cli[0], { args: [...cli.slice(1), 'auth', '-p', 'openai', '-k', 'dummy', '-m', 'stub', '-b', 'http://127.0.0.1:9/v1', '--data-dir', data, '--config', conf], cwd: b.cwd, env: b.env, clearEnv: true, stdin: 'null', stdout: 'piped', stderr: 'piped' }).output();
    assert(set.code === 0, dec(set.stderr));
    const r = await acpSession('cline', cli, ['--acp', '--data-dir', data, '--config', conf], b);
    // no session without the ACP `authenticate` call (the methods are sign-ins, none takes a key): the table keeps its levels from the source
    assert('error' in r && /Authentication required/.test(r.error), JSON.stringify(r));
    const help = await helpOf(cli, ['--help'], b);
    for (const flag of ['--hooks-dir', '--yolo', '--acp', '--data-dir']) assert(help.includes(flag), flag);
    assertEquals(AGENT_TABLE.cline.parentLevels, [['plan'], ['act'], [], []]);
  },
});

// ---- Cursor ----------------------------------------------------------------------------------------------------------------------
Deno.test({
  name: 'Cursor (real CLI): help lists --mode plan|ask and --yolo; its bundle holds the agent / plan / ask modes and the backtick title of a shell request',
  ...T,
  async fn() {
    const cli = await findCli('cursor');
    if (!cli) return skip('cursor');
    const b = box({ CURSOR_API_ENDPOINT: 'http://127.0.0.1:9', CURSOR_API_KEY: 'dummy', CURSOR_CONFIG_DIR: `${WORLD}${SEP}cursor-config` });
    assertTestAuth('cursor', cli, b.env);
    const help = await helpOf(cli, ['--help'], b);
    for (const flag of ['--mode', '--yolo', '--force', '--plan']) assert(help.includes(flag), flag);
    assert(/choices: "plan", "ask"/.test(help.replace(/\s+/g, ' ')), 'the CLI start modes are plan and ask');
    // the ACP code is inside the installed package: read it (no process, no network)
    const entry = cli.find((a) => /index\.js$/.test(a)) ?? '';
    const dir = entry ? entry.slice(0, Math.max(entry.lastIndexOf('/'), entry.lastIndexOf('\\'))) : '';
    const bundle = dir ? `${dir}${SEP}6910.index.js` : '';
    let text = '';
    try {
      text = Deno.readTextFileSync(bundle);
    } catch { /* another layout: the strings below are checked only where the file is */ }
    if (text) {
      assert(text.includes('{id:"agent",name:"Agent"') && text.includes('{id:"plan",name:"Plan"') && text.includes('{id:"ask",name:"Ask"'), 'ACP modes');
      assert(text.includes('title:`\\`${e.details.command.replaceAll("`","\\\\`")}\\``,kind:"execute"'), 'a shell request is a backtick title, kind execute, no rawInput');
    }
    assertEquals(AGENT_TABLE.cursor.parentLevels, [['plan', 'ask'], ['agent'], [], []]);
    assertEquals(AGENT_TABLE.cursor.shellCommand, 'title-backticks');
  },
});
