/**
 * OpenCode's shell guard (2026-12-02 aib-shared wipe): OpenCode has no hook and may never ask, so AIB gives it the shell_guard rule as
 * its own deny rules (acp/opencode_config.ts, OPENCODE_CONFIG_CONTENT), in every mode, from the same patterns as allow/shell_guard.ts.
 * Unit tests of the generated config; a fake agent proves AIB passes it on launch (direct, and a WSL chat through the keeper);
 * any other agent gets none. Temp folders only; the fake agent writes the environment it got.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE, FAKE_UNIQUE, NODE, until } from './_connection.ts';
import { FakeWslHost } from './_wsl_fake.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { OPENCODE_CONFIG_ENV, withOpenCodeDeny, withOpenCodeGuard } from '../../app/server/acp/opencode_config.ts';
import { sharedGuard, sharedGuardGlobs } from '../../app/server/allow/shell_guard.ts';
import { killByNameGlobs, killsByName } from '../../app/server/allow/kill_by_name.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { KeeperLink } from '../../app/server/keeper/link.ts';
import { keeperBinary, KeeperClient, readKeeperInfo } from '../../app/server/keeper/client.ts';
import { pidAlive } from '../../app/server/host/host_client.ts';
import { setWslHostResolver } from '../../app/server/wsl/access.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === 'windows' ? '\\' : '/';
Deno.env.set('AIB_WSL_ROOT', '/tmp/aib-wsl-test-ocguard');

/** A glob (`*` = any text) as a case-sensitive test. */
const matches = (glob: string, text: string) =>
  new RegExp('^' + glob.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*') + '$').test(text);
const denied = (config: Json, text: string) =>
  (config.permissions as Json[]).some((r) => r.action === 'shell' && r.effect === 'deny' && matches(String(r.resource), text));

// commands the shell guard refuses and a glob rule must refuse too (the incident's first)
const MUST_DENY = [
  'git worktree remove --force C:\\w\\wt',
  'git -C C:\\repo worktree remove C:\\w\\wt',
  'mklink /J C:\\w\\wt\\aib-shared C:\\repo\\aib-shared',
  'cmd /c mklink /D aib-shared C:\\x',
  'New-Item -ItemType Junction -Path wt\\aib-shared -Target C:\\repo\\aib-shared',
  'New-Item -Path aib-shared -ItemType SymbolicLink -Target C:\\x',
  'ni -ItemType Junction aib-shared C:\\x',
  'ln -s /home/u/app/aib-shared wt/aib-shared',
  'ln -sf /home/u/app/aib-shared wt/aib-shared',
  'ln --symbolic /x/aib-shared y',
  'wsl -d Ubuntu -- git worktree remove --force /tmp/wt',
];
const MUST_ALLOW = ['git status', 'git worktree list', 'git worktree add ../x', 'ln -s a b', 'mklink /J a b', 'ls aib-shared', 'cat aib-shared/TASKS.md'];

Deno.test('opencode config: deny rules for every shell_guard pattern, in both the V2 rules and the older bash map', () => {
  const config = JSON.parse(withOpenCodeDeny(undefined)!) as Json;
  const globs = sharedGuardGlobs();
  assert(globs.length > 20);
  const bash = (config.permission as Json).bash as Json;
  for (const g of globs) {
    assertEquals(bash[g], 'deny', g);
    assert((config.permissions as Json[]).some((r) => r.action === 'shell' && r.resource === g && r.effect === 'deny'), g);
  }
  for (const command of MUST_DENY) {
    assert(sharedGuard(command) !== '', 'the shell guard itself refuses ' + command);
    assert(denied(config, command), 'the OpenCode rules refuse ' + command);
  }
  for (const command of MUST_ALLOW) {
    assertEquals(sharedGuard(command), '', 'the shell guard lets ' + command + ' through');
    assert(!denied(config, command), 'the OpenCode rules let ' + command + ' through');
  }
});

Deno.test('opencode config: kill-by-name deny rules too (an agent in a mode that never asks)', () => {
  const config = JSON.parse(withOpenCodeDeny(undefined)!) as Json;
  const bash = (config.permission as Json).bash as Json;
  for (const g of killByNameGlobs()) {
    assertEquals(bash[g], 'deny', g);
    assert((config.permissions as Json[]).some((r) => r.action === 'shell' && r.resource === g && r.effect === 'deny'), g);
  }
  for (const command of ['taskkill /F /IM node.exe', 'taskkill /IM node.exe /F', 'Stop-Process -Name node', 'Get-Process node | Stop-Process', 'pkill -f node', 'killall node', 'wmic process where name="node.exe" delete']) {
    assert(killsByName(command), 'the kill-by-name rule itself refuses ' + command);
    assert(denied(config, command), 'the OpenCode rules refuse ' + command);
  }
  for (const command of ['taskkill /PID 1234 /T /F', 'Stop-Process -Id 12', 'kill 1234', 'git status', 'ls']) {
    assert(!denied(config, command), 'the OpenCode rules let ' + command + ' through');
  }
});

Deno.test('opencode config: an earlier inline config is kept, rules go last, bad JSON leaves env alone', () => {
  const current = JSON.stringify({ model: 'm', permissions: [{ action: 'shell', resource: '*', effect: 'allow' }], permission: { edit: 'ask', bash: { 'ls*': 'allow' } } });
  const config = JSON.parse(withOpenCodeDeny(current)!) as Json;
  assertEquals(config.model, 'm');
  const rules = config.permissions as Json[];
  assertEquals(rules[0], { action: 'shell', resource: '*', effect: 'allow' });
  assertEquals(rules[rules.length - 1].effect, 'deny', 'the last matching rule wins: ours are last');
  assertEquals((config.permission as Json).edit, 'ask');
  assertEquals(((config.permission as Json).bash as Json)['ls*'], 'allow');
  assertEquals(withOpenCodeDeny('not json'), null);
  assertEquals(withOpenCodeDeny('[]'), null);
  const env = { A: 'b' };
  assertEquals(withOpenCodeGuard('opencode', { [OPENCODE_CONFIG_ENV]: 'not json' }), { [OPENCODE_CONFIG_ENV]: 'not json' });
  assertEquals(withOpenCodeGuard('claude', env), env);
  assert('KILO_CONFIG_CONTENT' in withOpenCodeGuard('kilo', env), 'Kilo takes the same config (agent table configEnv)');
  assertEquals(withOpenCodeGuard('cursor', env), env);
  assert(OPENCODE_CONFIG_ENV in withOpenCodeGuard('opencode', env));
});

async function launched(provider: string): Promise<Json> {
  const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-ocguard-' }));
  const file = dir + SEP + 'env.json';
  const c = new Connection([NODE, FAKE], dir, provider, { env: { FAKE_ACP_ENV_FILE: file }, start: false });
  c.startProcess();
  try {
    await c.setup(null);
    await until(() => { try { return Deno.statSync(file).isFile; } catch { return false; } }, 'the env file');
    return JSON.parse(Deno.readTextFileSync(file)) as Json;
  } finally {
    await c.close();
    try { Deno.removeSync(dir, { recursive: true }); } catch { /* a child still holds a file */ }
  }
}

Deno.test({
  name: 'opencode launch: a direct OpenCode chat starts with the deny rules in OPENCODE_CONFIG_CONTENT; other agents get none',
  ...T,
  async fn() {
    const got = await launched('opencode');
    const config = JSON.parse(String(got.OPENCODE_CONFIG_CONTENT)) as Json;
    for (const command of MUST_DENY) assert(denied(config, command), command);
    const kilo = await launched('kilo');
    assert(denied(JSON.parse(String(kilo.KILO_CONFIG_CONTENT)) as Json, MUST_DENY[0]), 'Kilo gets the same deny rules in KILO_CONFIG_CONTENT');
    assertEquals((await launched('claude')).OPENCODE_CONFIG_CONTENT, null);
  },
});

class Lab {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-ocguard-wsl-' }));
  readonly state = this.dir + SEP + 'state';
  readonly work = this.dir + SEP + 'app';
  readonly envFile = this.dir + SEP + 'env.json';
  readonly host: FakeWslHost;
  readonly aibs: Aib[] = [];
  constructor() {
    Deno.mkdirSync(this.work, { recursive: true });
    this.host = new FakeWslHost(this.dir + SEP + 'linux-keeper', 'Ubuntu', {});
    this.host.folders.set('/home/u/app', this.work);
    setWslHostResolver((d) => (d === 'ubuntu' ? this.host : null));
  }
  aib(): Aib {
    const keeper = new KeeperLink({ dataDir: this.state, orphan: null, extraArgs: ['--exit-after', '2s', '--orphan-after', '30s'] });
    const aib = new Aib({ stateDir: this.state, port: 0, ownersDir: null }, { keeper });
    aib.ownerProbe = () => null;
    aib.connectionFactory = (_command, cwd, _provider, options) => {
      const wsl = options?.wsl ? { ...options.wsl, program: undefined } : options?.wsl;
      return new Connection([NODE, FAKE_UNIQUE, '--cancel-aware'], cwd, 'opencode', { ...options, wsl, env: { ...(options?.env ?? {}), FAKE_ACP_ENV_FILE: this.envFile } });
    };
    this.aibs.push(aib);
    return aib;
  }
  async [Symbol.asyncDispose](): Promise<void> {
    for (const s of this.aibs.reverse()) await s.close().catch(() => {});
    setWslHostResolver(null);
    await this.host.stopKeeper();
    const info = readKeeperInfo(this.state);
    if (info && pidAlive(info.pid)) {
      try {
        const client = await KeeperClient.connect(info);
        await client.shutdown(true).catch(() => {});
        client.close();
      } catch { /* gone */ }
      await until(() => !pidAlive(info.pid), 'keeper exit', 5).catch(() => Deno.kill(info.pid, 'SIGKILL'));
    }
    for (let i = 0; i < 20; i++) {
      try {
        Deno.removeSync(this.dir, { recursive: true });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  }
}

Deno.test({
  name: 'opencode launch: a WSL OpenCode chat (through the distro keeper) starts with the deny rules',
  ...T,
  async fn() {
    await keeperBinary();
    await using lab = new Lab();
    const aib = lab.aib();
    const c = await aib.connect('claude', 'wsl://ubuntu/home/u/app');
    assertEquals(c.provider, 'opencode');
    await until(() => { try { return Deno.statSync(lab.envFile).isFile; } catch { return false; } }, 'the env file', 10);
    const config = JSON.parse(String((JSON.parse(Deno.readTextFileSync(lab.envFile)) as Json).OPENCODE_CONFIG_CONTENT)) as Json;
    for (const command of MUST_DENY) assert(denied(config, command), command);
  },
});

Deno.test('opencode config: the native task tool (subagents, foreground and background) is denied, an earlier config kept', () => {
  for (const current of [undefined, '{"model":"x","permission":{"task":"allow"},"permissions":[{"action":"task","resource":"*","effect":"allow"}]}']) {
    const config = JSON.parse(withOpenCodeDeny(current)!) as Json;
    assertEquals((config.permission as Json).task, 'deny');
    const rules = config.permissions as Json[];
    assertEquals(rules[rules.length - 1], { action: 'task', resource: '*', effect: 'deny' }, 'the deny comes last: the last match wins');
  }
});

Deno.test('the helper rule tells every provider to use helpers for parallel work', async () => {
  const { PARALLEL_RULE, ARTIFACT_PROMPT, WSL_ARTIFACT_PROMPT } = await import('../../app/server/acp/prompts.ts');
  assert(PARALLEL_RULE.includes('parallel work') && PARALLEL_RULE.includes('worktree') && PARALLEL_RULE.includes('built-in subagents'));
  assert(ARTIFACT_PROMPT.includes(PARALLEL_RULE) && WSL_ARTIFACT_PROMPT.includes(PARALLEL_RULE));
});
