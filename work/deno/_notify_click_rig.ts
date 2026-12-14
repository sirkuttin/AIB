/**
 * The pieces of the notification click path rig, shared by notify_click_path_test.ts and the owner-workflow e2e test
 * (workflow_head_leads_notify_click_e2e_test.ts): a real DesktopApp on a fake shell with fake windows (whose page answer is the real
 * notify-ui.js openFromDesktop, K6), the real startWindowsToasts over a fake AIB-keeper toast helper, and an INFO log capture.
 * Not a test file. Nothing is shown on any screen, no registry key is written.
 */
import { createRequire } from 'node:module';
import { assert } from './_assert.ts';
import { addHandler, type Handler, removeHandler, rootState, setLevel } from '../../app/server/core/log.ts';
import {
  DesktopApp,
  type DesktopOptions,
  PAGE_AUTH_PROBE,
  PAGE_PROBE,
  type Shell,
  type WindowHandle,
} from '../../app/server/desktop/window.ts';
import { WINDOWS_FILE } from '../../app/server/desktop/windows.ts';
import { trayIconPng } from '../../app/server/desktop/tray_icon.ts';
import { startWindowsToasts } from '../../app/server/desktop/toast_act.ts';
import type { SpawnToastHelper } from '../../app/server/desktop/toast.ts';

type Json = Record<string, unknown>;
/** The page's own notify-ui.js (its openFromDesktop answers K6 as the real page does), driven with a host stub per window. */
const N = createRequire(import.meta.url)('../../app/page/notify-ui.js') as {
  openFromDesktop(t: unknown): unknown;
  _state: { host: unknown };
};

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const BASE = 'http://127.0.0.1:8891';

export async function until(what: string, ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await tick(10);
  }
}

/** INFO lines of this process while a test runs. */
export function captureLog() {
  const lines: string[] = [];
  const handler: Handler = { emit: (l) => void lines.push(l), close() {} };
  const before = rootState().level;
  addHandler(handler);
  setLevel(20);
  return { lines, stop: () => (removeHandler(handler), setLevel(before)) };
}

let hwnds = 500;
export class FakeWindow implements WindowHandle {
  closed = false;
  visible = true;
  href = '';
  size: [number, number] = [0, 0];
  pos: [number, number] = [0, 0];
  hwnd = BigInt(++hwnds);
  handlers = new Map<string, (() => void)[]>();
  /** The page's K6 answer to a chat key: 'mine' when this window may show it. */
  mayOpen: (key: string) => boolean = () => true;
  opened: unknown[] = [];
  constructor(readonly options: { title: string; width: number; height: number }) {
    this.size = [options.width, options.height];
  }
  close() {
    this.closed = true;
  }
  nativeHandle() {
    return this.closed ? null : this.hwnd;
  }
  state() {
    return { minimized: false, maximized: false };
  }
  maximize() {}
  navigate(url: string) {
    this.href = url;
  }
  show() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  focus() {}
  setTitle() {}
  isClosed() {
    return this.closed;
  }
  getSize() {
    return this.size;
  }
  getPosition() {
    return this.pos;
  }
  setSize(w: number, h: number) {
    this.size = [w, h];
  }
  setPosition(x: number, y: number) {
    this.pos = [x, y];
  }
  bind() {}
  on(event: string, fn: () => void) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]);
  }
  emit(event: string) {
    for (const fn of this.handlers.get(event) ?? []) fn();
  }
  isVisible() {
    return this.visible;
  }
  evaluate(code: string) {
    if (code === PAGE_PROBE) return Promise.resolve(this.href ? JSON.stringify({ href: this.href, title: '' }) : undefined);
    if (code === PAGE_AUTH_PROBE) return Promise.resolve(JSON.stringify({ auth: true, session: '', waiting: false }));
    const open = /openFromDesktop\((.*)\);return r===/.exec(code);
    if (open) {
      const target = JSON.parse(open[1]) as { type: string; key?: string };
      N._state.host = {
        mayOpen: (key: string) => this.mayOpen(key),
        openChat: (key: string) => this.opened.push({ type: 'chat', key }),
        openInbox: (key?: string) => this.opened.push(key ? { type: 'inbox', key } : { type: 'inbox' }),
      };
      const r = N.openFromDesktop(target);
      return Promise.resolve(r === true || r === 'mine' ? 'mine' : r === 'no' ? 'no' : false);
    }
    return Promise.resolve(code === 'location.href' ? this.href : undefined);
  }
}

/** The app as main.ts makes it, on a fake shell (a window list saved before it starts: `saved`). */
export async function makeApp(dir: string, saved?: unknown) {
  if (saved !== undefined) await Deno.writeTextFile(`${dir}/${WINDOWS_FILE}`, JSON.stringify(saved));
  const windows: FakeWindow[] = [];
  const fronts: (bigint | null)[] = [];
  const balloons: string[] = [];
  const shell: Shell = {
    createWindow: (o) => {
      const w = new FakeWindow(o);
      windows.push(w);
      return w;
    },
    createKeeper: () => new FakeWindow({ title: 'AIB', width: 1, height: 1 }),
    createTray: () => {},
    removeTray: () => {},
    ask: () => Promise.resolve(false),
    openExternal: () => {},
    bringToFront: (hwnd) => (fronts.push(hwnd ?? null), { found: true, restored: false, foreground: true }),
    notifier: { mechanism: 'fake-balloon', show: (t) => (balloons.push(t), Promise.resolve({ shown: true, code: 1 })) },
  };
  const options: DesktopOptions = {
    url: `${BASE}/`,
    stateDir: dir,
    trayIcon: trayIconPng(),
    busyCount: () => Promise.resolve(0),
    quit: () => Promise.resolve(),
    saveDelayMs: 0,
    watchdogMs: 0,
    trayPollMs: 0,
  };
  const app = new DesktopApp(shell, options);
  await app.start();
  const byId = (id: string) => app.windows.get(id)!.handle as FakeWindow;
  for (const e of app.windows.open()) {
    (e.handle as FakeWindow).href = e.url.replace(/#.*$/, '');
    (e.handle as FakeWindow).emit('load');
  }
  await tick();
  return { app, shell, windows, fronts, balloons, byId };
}

/** A fake `AIB-keeper toast`: answers register and show; `click` is what the COM activator hands back. */
export function fakeHelper() {
  const shown: { tag: string; xml: string }[] = [];
  let say: (m: Json) => void = () => {};
  const spawn: SpawnToastHelper = (onMessage) => {
    say = onMessage;
    return {
      send(m) {
        if (m.op === 'register') queueMicrotask(() => onMessage({ op: 'ready' }));
        if (m.op === 'show') {
          shown.push({ tag: String(m.tag), xml: String(m.xml) });
          queueMicrotask(() => onMessage({ op: 'shown', id: m.id }));
        }
      },
      close() {},
    };
  };
  return { spawn, shown, click: (args: string, inputs: Json = {}) => say({ op: 'activated', args, inputs }) };
}

export const noInbox = {
  inbox: { watch: () => () => {}, latest: () => null, look: () => Promise.resolve({ rows: [] }) },
  conversations: {},
  host: {},
};

/** The launch (body click) arguments of the toast just shown. */
export const launchOf = (xml: string) => {
  const m = /<toast launch="([^"]*)"/.exec(xml);
  assert(m, 'the toast has a launch attribute');
  return m![1].replace(/&amp;/g, '&');
};

export async function withToasts(dir: string, app: DesktopApp, helper: ReturnType<typeof fakeHelper>) {
  const route = startWindowsToasts(noInbox as never, app.notifications, {
    stateDir: dir,
    program: 'unused',
    launch: '',
    icon: new Uint8Array(),
    quietState: () => null,
    spawn: helper.spawn,
    pendingEveryMs: 50,
    firstWaitMs: 50,
    settleMs: 0,
  })!;
  assert(route, 'the toast route is on');
  await route.toasts.start();
  return route;
}
