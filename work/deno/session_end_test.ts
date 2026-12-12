/**
 * Windows shutdown, restart and sign-in (2026-12-12: Windows Update rebooted the PC at 03:29 and AIB did nothing about it).
 *   - the session-end messages: QUERYENDSESSION is never blocked, ENDSESSION(true) starts the same quit as "Quit AIB"
 *   - a real tray window (hidden, no icon) gets the messages and tells the main thread (Windows only)
 *   - RegisterApplicationRestart is asked for `--start-in-tray`, after an update restart only
 *   - Settings > Start AIB when I sign in: on by default, writes and removes the HKCU Run value through a writer the test gives (the
 *     real registry is never touched)
 */
import { assert, assertEquals } from './_assert.ts';
import {
  fireSessionEnd,
  onSessionEnd,
  registerRestart,
  RESTART_AFTER_UPDATE_ONLY,
  sessionEndMessage,
  WM_ENDSESSION,
  WM_QUERYENDSESSION,
} from '../../app/server/desktop/session_end.ts';
import { startWindowsTray } from '../../app/server/desktop/tray_win.ts';
import { trayIconBytes } from '../../app/server/desktop/tray_icon.ts';
import { logonCommand, LogonStart, logonStartEnabled, realLogonWriter, RUN_VALUE, type RunWriter } from '../../app/server/platform/logon_start.ts';
import { makeContext, WebServer } from '../../app/server/web/server.ts';
import type { LiveBackend } from '../../app/server/host/backend.ts';
import type { UpdateService } from '../../app/server/desktop/updater.ts';
import type { Source } from '../../app/server/transcripts/monitor.ts';

Deno.test('session end messages: a shutdown is never blocked; only a confirmed end starts the quit', () => {
  assertEquals(sessionEndMessage(WM_QUERYENDSESSION, 0n), { reply: 1n, quit: true, wait: false });
  assertEquals(sessionEndMessage(WM_ENDSESSION, 1n), { reply: 0n, quit: true, wait: true });
  assertEquals(sessionEndMessage(WM_ENDSESSION, 0n), { reply: 0n, quit: false, wait: false }, 'a cancelled shutdown quits nothing');
  assertEquals(sessionEndMessage(0x0200, 0n), null);
});

Deno.test('session end handlers run on fire; a throwing one does not stop the next; they can be removed', () => {
  const calls: string[] = [];
  const off1 = onSessionEnd(() => {
    calls.push('a');
    throw new Error('boom');
  });
  const off2 = onSessionEnd(() => calls.push('b'));
  fireSessionEnd();
  off1();
  fireSessionEnd();
  off2();
  fireSessionEnd();
  assertEquals(calls, ['a', 'b', 'b']);
});

Deno.test({
  name: 'a real tray window answers QUERYENDSESSION with yes and tells the main thread; a cancelled ENDSESSION tells nothing',
  ignore: Deno.build.os !== 'windows',
  async fn() {
    let ended = 0;
    // hidden: the window exists but no tray icon is added (nothing on the owner's screen)
    const tray = await startWindowsTray(trayIconBytes(16), 'AIB test', [], () => {}, () => {}, () => {}, {
      hidden: true,
      onSessionEnd: () => ended++,
    });
    assert(tray, 'the tray window started');
    const user = Deno.dlopen('user32.dll', { SendMessageW: { parameters: ['pointer', 'u32', 'usize', 'isize'], result: 'isize' } });
    try {
      const hwnd = Deno.UnsafePointer.create(tray.hwnd);
      assertEquals(user.symbols.SendMessageW(hwnd, WM_ENDSESSION, 0n, 0n), 0n); // cancelled
      await new Promise((r) => setTimeout(r, 200));
      assertEquals(ended, 0);
      assertEquals(user.symbols.SendMessageW(hwnd, WM_QUERYENDSESSION, 0n, 0n), 1n, 'AIB never blocks a shutdown');
      for (let i = 0; i < 50 && ended === 0; i++) await new Promise((r) => setTimeout(r, 50));
      assertEquals(ended, 1);
    } finally {
      user.close();
      tray.remove();
      await new Promise((r) => setTimeout(r, 100));
    }
  },
});

Deno.test('RegisterApplicationRestart is asked for the tray start, after an update restart only; a refusal or a throw is just false', () => {
  const asked: [string, number][] = [];
  assertEquals(registerRestart((line, flags) => (asked.push([line, flags]), 0)), true);
  assertEquals(asked, [['--start-in-tray', RESTART_AFTER_UPDATE_ONLY]]);
  assertEquals(RESTART_AFTER_UPDATE_ONLY, 1 | 2, 'RESTART_NO_CRASH | RESTART_NO_HANG: not after a crash or a hang');
  assertEquals(registerRestart(() => 0x80070057), false);
  assertEquals(registerRestart(() => {
    throw new Error('no kernel32');
  }), false);
});

function recordingWriter(initial?: string, fail = false) {
  const log: string[] = [];
  let value = initial;
  const writer: RunWriter = {
    name: 'recording',
    read: () => value,
    set: (command) => {
      if (fail) throw new Error('Windows refused the registry value (error 5)');
      log.push('set ' + command);
      value = command;
    },
    remove: () => {
      log.push('remove');
      value = undefined;
    },
  };
  return { writer, log, value: () => value };
}

Deno.test('start at login: the Run value starts AIB in the tray; off removes it; applying twice writes once', () => {
  const exe = 'C:\\Users\\me\\AppData\\Local\\Programs\\AIB\\AIB.exe';
  const r = recordingWriter();
  const logon = new LogonStart(r.writer, exe);
  assertEquals(logonCommand(exe), `"${exe}" --start-in-tray`);
  let s = logon.apply(true);
  assertEquals([s.on, s.registered, s.error, s.backend], [true, true, '', 'recording']);
  assertEquals(r.value(), `"${exe}" --start-in-tray`);
  logon.apply(true);
  assertEquals(r.log.length, 1);
  s = logon.apply(false);
  assertEquals([s.on, s.registered, r.value()], [false, false, undefined]);
  logon.apply(false);
  assertEquals(r.log, [`set "${exe}" --start-in-tray`, 'remove']);
  // an entry left by an older install path is replaced
  const stale = recordingWriter('"D:\\old\\AIB.exe" --start-in-tray');
  new LogonStart(stale.writer, exe).apply(true);
  assertEquals(stale.value(), `"${exe}" --start-in-tray`);
  assertEquals(RUN_VALUE, 'AIB');
});

Deno.test('start at login: a refusal is reported, never thrown; no writer (a source run, a test) takes no part', () => {
  const failing = recordingWriter(undefined, true);
  const s = new LogonStart(failing.writer, 'x.exe').apply(true);
  assert(s.error.includes('refused'), s.error);
  assertEquals(s.registered, false);
  const none = new LogonStart(null, 'x.exe').apply(true);
  assertEquals([none.on, none.registered, none.backend], [true, false, 'none']);
  const env = (k: string) => (k === 'AGENT_STUDIO_TEST' ? '1' : undefined);
  assertEquals(realLogonWriter(env, 'windows', 'C:\\AIB\\AIB.exe'), null, 'a test run never writes the registry');
  assertEquals(realLogonWriter(() => undefined, 'linux', '/opt/AIB/AIB'), null);
  assertEquals(realLogonWriter(() => undefined, 'windows', 'C:\\deno\\deno.exe'), null, 'a source run would register the deno program');
});

Deno.test('Settings route: start at login is on by default, the switch writes and removes the Run value, the saved value applies at start', async () => {
  const stateDir = await Deno.makeTempDir({ prefix: 'aib-logon-' });
  const r = recordingWriter();
  const make = () =>
    makeContext({
      stateDir,
      host: { liveList: () => Promise.resolve({ connections: [] }) } as unknown as LiveBackend,
      updates: {} as UpdateService,
      webInstanceId: 'test',
      cliPort: 0,
      transcripts: {} as Source,
      claudeProjects: stateDir,
      ompSessions: stateDir,
      shutdown: () => {},
      keepAwakeBackend: null,
      logonStartWriter: r.writer,
    });
  const ctx = make();
  const server = new WebServer(ctx);
  const port = await server.listen(0);
  const origin = `http://127.0.0.1:${port}`;
  const headers = { 'X-Studio-Token': ctx.token, Origin: origin, 'Content-Type': 'application/json' };
  const send = (body: unknown) => fetch(`${origin}/api/live/settings`, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    const first = await (await fetch(`${origin}/api/live/settings`, { headers })).json();
    assertEquals([first.logonStart.enabled, first.logonStart.backend], [true, 'recording'], 'on by default');
    assertEquals(first.settings.server.startAtLogin, undefined, 'Settings keeps its exact shape');
    let d = await (await send({ logonStart: { enabled: false } })).json();
    assertEquals([d.logonStart.enabled, d.logonStart.registered, r.value()], [false, false, undefined]);
    d = await (await send({ logonStart: { enabled: true } })).json();
    assertEquals([d.logonStart.enabled, d.logonStart.registered], [true, true]);
    assert(String(r.value()).endsWith('--start-in-tray'), String(r.value()));
    const bad = await send({ logonStart: { enabled: 'yes' } });
    await bad.body?.cancel();
    assert(bad.status >= 400, 'only true or false');
    await (await send({ logonStart: { enabled: false } })).body?.cancel();
  } finally {
    await server.close();
  }
  const next = make();
  assertEquals(logonStartEnabled(stateDir), false, 'the saved value is read at the next start');
  assertEquals(next.logonStart.apply(logonStartEnabled(stateDir)).registered, false);
});
