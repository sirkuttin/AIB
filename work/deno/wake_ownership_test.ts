/**
 * Opening a saved chat is enough (owner, 2026-12-22), the server side of work/deno/wake_on_open_e2e_test.ts: which announcement
 * notes still count after a reboot, Claude Code's own session registry, and a WSL chat through the fake distro (a real Windows
 * keeper standing in for the distro's): connected quietly it is sent nothing, the picks changed beforehand go in first, and it is
 * not one to reopen after a restart until something is sent.
 */
import { assert, assertEquals } from './_assert.ts';
import { fake, pause, until } from './_connection.ts';
import { Box } from './_helper_box.ts';
import { FakeWslHost } from './_wsl_fake.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { KeeperLink } from '../../app/server/keeper/link.ts';
import { keeperBinary, KeeperClient, readKeeperInfo } from '../../app/server/keeper/client.ts';
import { pidAlive } from '../../app/server/host/host_client.ts';
import { setWslHostResolver } from '../../app/server/wsl/access.ts';
import { announcementPrefix, FORMAT_NAME, iso, OwnershipProbe, OwnerRegistry, type ProcessFacts } from '../../app/server/ownership/probe.ts';
import { liveOnWindows, type SessionRecord } from '../../app/server/ownership/claude_sessions.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === 'windows' ? '\\' : '/';
const NOW = 2_000_000_000, OLD = NOW - 11 * 86400, BOOT = NOW - 600;

function note(dir: string, id: string, fields: { pid: number; pidStart?: number | null; heartbeat: number; client?: string }): string {
  const path = `${dir}${SEP}${announcementPrefix('claude', id)}--other.json`;
  Deno.writeTextFileSync(path, JSON.stringify({
    format: FORMAT_NAME, version: 1, provider: 'claude', sessionId: id,
    client: { name: fields.client ?? 'agent-studio', version: '1', instanceId: 'other' },
    pid: fields.pid, pidStart: fields.pidStart ? iso(fields.pidStart) : null, hostname: Deno.hostname(),
    heartbeatAt: iso(fields.heartbeat), ttlSeconds: 30,
  }));
  return path;
}

const exists = (path: string) => {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
};

/** pid 10: an unreadable system process (svchost). 20: a readable program that started at boot. 30: a running AIB. */
const FACTS: ProcessFacts = {
  alive: (pid) => (pid === 10 ? null : true),
  startTime: (pid) => (pid === 10 ? null : pid === 30 ? OLD - 100 : BOOT),
  name: (pid) => ({ 10: 'svchost.exe', 20: 'notepad.exe', 30: 'AIB.exe', 40: 'deno.exe' })[pid] ?? null,
};

Deno.test('announcements after a reboot: a note whose pid belongs to something else never blocks; a fresh or really stale one does', () => {
  const dir = Deno.makeTempDirSync({ prefix: 'aib-wake-notes-' });
  try {
    const registry = new OwnerRegistry(dir, { clock: () => NOW, processes: FACTS });
    const probe = new OwnershipProbe({ registry, inspectProcesses: false, lockProbe: () => [] });
    const verdict = (id: string) => probe.assess('claude', id, { deep: false }).verdict;
    const cases: [string, Parameters<typeof note>[2], string, boolean][] = [
      // name, note, verdict, AIB removes its file
      ['svchost', { pid: 10, pidStart: OLD - 100, heartbeat: OLD }, 'no_evidence', true],
      ['readable-later', { pid: 20, heartbeat: OLD }, 'no_evidence', true],
      ['later-aib-program', { pid: 40, pidStart: OLD - 100, heartbeat: OLD }, 'no_evidence', true],
      ['other-client-unreadable', { pid: 10, heartbeat: OLD, client: 'other-app' }, 'no_evidence', false],
      ['other-client-reused', { pid: 20, heartbeat: OLD, client: 'other-app' }, 'no_evidence', false],
      ['fresh', { pid: 30, pidStart: OLD - 100, heartbeat: NOW - 5 }, 'owned_elsewhere', false],
      ['running-but-quiet', { pid: 30, pidStart: OLD - 100, heartbeat: NOW - 600 }, 'possibly_active', false],
      ['other-client-fresh', { pid: 10, heartbeat: NOW - 5, client: 'other-app' }, 'owned_elsewhere', false],
      ['unreadable-just-stale', { pid: 10, heartbeat: NOW - 60, client: 'other-app' }, 'possibly_active', false],
    ];
    for (const [id, fields, expected, removed] of cases) {
      const path = note(dir, id, fields);
      assertEquals(verdict(id), expected, id);
      assertEquals(!exists(path), removed, `${id}: removed`);
    }
    // the list's hints follow the same verdict
    assertEquals(Object.keys(probe.hints()).sort(), ['claude:fresh', 'claude:other-client-fresh', 'claude:running-but-quiet', 'claude:unreadable-just-stale']);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("Claude Code's session registry after a reboot: a record whose pid went to another program does not hold the chat", () => {
  const record = (more: Partial<SessionRecord>): SessionRecord => ({
    pid: 1, sessionId: 's', entrypoint: 'claude-vscode', status: 'idle', procStart: '134393593631346064', pidDomain: '', cwd: '', startedAt: 0, ...more,
  });
  const facts = (name: string, started: number | null) => ({ alive: () => (started === null ? null : true), startTime: () => started, name: () => name });
  assert(!liveOnWindows(record({}), facts('svchost.exe', null)), 'an unreadable system process is not Claude Code');
  assert(liveOnWindows(record({}), facts('claude.exe', null)), 'an unreadable claude.exe (run as administrator) still holds');
  assert(!liveOnWindows(record({ procStart: '', startedAt: OLD * 1000 }), facts('node.exe', BOOT)), 'a process younger than the record did not write it');
  assert(liveOnWindows(record({ procStart: '', startedAt: (BOOT + 10) * 1000 }), facts('node.exe', BOOT)), 'a running Claude Code holds');
});

// ---- WSL, through the fake distro --------------------------------------------------------------------------------------------

Deno.env.set('AIB_WSL_ROOT', '/tmp/aib-wsl-test-fake');
const REF = 'wsl://ubuntu/home/u/app';

Deno.test({
  name: 'WSL: a saved chat opened after a reboot connects with no prompt, its picks first, and is not reopened by itself until used',
  ...T,
  ignore: Deno.build.os !== 'windows',
  async fn() {
    await keeperBinary();
    const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-wake-wsl-' }));
    const state = `${dir}${SEP}state`, work = `${dir}${SEP}app`, owners = `${dir}${SEP}owners`, log = `${dir}${SEP}agent.log`;
    for (const d of [state, work, owners]) Deno.mkdirSync(d, { recursive: true });
    const host = new FakeWslHost(`${dir}${SEP}linux-keeper`, 'Ubuntu', { FAKE_ACP_LOG: log });
    host.folders.set('/home/u/app', work);
    host.folders.set('/home/u', dir);
    setWslHostResolver((d) => (d === 'ubuntu' ? host : null));
    const keeper = new KeeperLink({ dataDir: state, orphan: null, extraArgs: ['--exit-after', '2s', '--orphan-after', '30s'] });
    const aib = new Aib({ claudeLauncher: import.meta.filename!, codexLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: state, port: 0, ownersDir: owners }, { keeper });
    aib.ownerProbe = () => null;
    aib.connectionFactory = (_command, cwd, provider, options) => {
      const wsl = options?.wsl ? { ...options.wsl, program: undefined } : options?.wsl;
      return new Connection(fake('--cancel-aware', '--breadth', '--models', '--claude-modes'), cwd, provider, { ...options, wsl });
    };
    const received = () => {
      try {
        return Deno.readTextFileSync(log).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Json);
      } catch {
        return [];
      }
    };
    try {
      // AIB's own note from before the reboot: its pid is now the System process
      const stale = `${owners}${SEP}${announcementPrefix('claude', 'fake-session')}--cut.json`;
      Deno.writeTextFileSync(stale, JSON.stringify({
        format: FORMAT_NAME, version: 1, provider: 'claude', sessionId: 'fake-session',
        client: { name: 'agent-studio', version: '1', instanceId: 'cut' }, pid: 4, hostname: Deno.hostname(),
        heartbeatAt: iso(Date.now() / 1000 - 11 * 86400), ttlSeconds: 30,
      }));
      const [status, answer] = await aib.liveCall('connect', { provider: 'claude', cwd: REF, resume: 'fake-session', quiet: true, picks: { model: 'terra-5' } });
      assertEquals(status, 200, JSON.stringify(answer));
      const c = aib.connections.get(String((answer as Json).id))!;
      assert(c.ready && c.quiet && (c.public() as Json).quiet === true);
      assert(!exists(stale), 'the dead note is gone');
      await pause(500);
      assert(!received().some((m) => m.method === 'session/prompt'), 'nothing was sent');
      assertEquals(received().filter((m) => m.method === 'session/set_config_option').map((m) => (m.params as Json).value), ['terra-5']);
      assertEquals(aib.chatPicks.get('claude', 'fake-session')?.model, 'terra-5', 'the pick is the chat\'s own now');
      assertEquals(aib.store?.conversations.has('claude:fake-session') ?? false, false, 'looked at only: not to be reopened after a restart');
      assertEquals((await aib.liveCall('prompt', { id: c.id, text: 'settings?', clientMessageId: 'm1' }))[0], 200);
      await until(() => !c.busy, 'turn end', 20);
      assertEquals(c.quiet, false);
      assertEquals(aib.store?.conversations.has('claude:fake-session') ?? false, true);
      assertEquals(received().filter((m) => m.method === 'session/prompt').length, 1);
    } finally {
      await aib.close().catch(() => {});
      setWslHostResolver(null);
      await host.stopKeeper();
      const info = readKeeperInfo(state);
      if (info && pidAlive(info.pid)) {
        try {
          const client = await KeeperClient.connect(info);
          await client.shutdown(true).catch(() => {});
          client.close();
        } catch { /* gone */ }
      }
      for (let i = 0; i < 20; i++) {
        try {
          Deno.removeSync(dir, { recursive: true });
          break;
        } catch {
          await pause(200);
        }
      }
    }
  },
});

Deno.test({
  name: 'a head chat opened with a helper report waiting is sent nothing; the report goes after the owner\'s next message',
  ...T,
  async fn() {
    await using box = new Box();
    const head = await box.main('default', {});
    await head.prompt('mcp', 'first');
    await until(() => !head.busy, 'the first turn', 20);
    const { id } = await box.helperOf(head);
    const session = head.sessionId!;
    await head.close();
    await box.swarm.registry.update(id, (cur) => cur ? { ...cur, reports: [{ n: 1, at: 1, text: 'the helper report', delivered: false, how: '' }] } : null);
    const [status, answer] = await box.aib.liveCall('connect', { provider: 'claude', cwd: box.project, resume: session, quiet: true });
    assertEquals(status, 200, JSON.stringify(answer));
    const opened = box.aib.connections.get(String((answer as Json).id))!;
    await box.swarm.poll();
    await pause(500);
    await box.swarm.poll();
    const sent = () => opened.events.filter((e) => e.kind === 'user').map((e) => String((e.data as Json).text));
    assert(!sent().some((t) => t.includes('the helper report')), 'nothing sent on open: ' + sent().join(' | '));
    await opened.prompt('mcp', 'second');
    await until(() => !opened.busy, 'the turn', 20);
    await box.swarm.poll();
    await until(() => sent().some((t) => t.includes('the helper report')), 'the report follows', 20);
  },
});
