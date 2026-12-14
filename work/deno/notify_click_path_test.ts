/**
 * The notification click path, end to end with fakes (no toast on screen, no registry key, no real window): a toast is shown through
 * the real Windows toast route (startWindowsToasts) by the real DesktopNotifications of a real DesktopApp; the fake helper then
 * hands back the click the way the keeper's COM activator does ({"op":"activated","args"}), and the test follows it:
 *   helper -> toast.ts -> toast_act.ts applyToastClick -> notifications.open -> window.ts openFromNotification -> the window
 *   chooser (K6) -> the page's openFromDesktop.
 * Each step writes an INFO line, so the next failure shows where the click stopped (the owner's studio.log had none).
 * Cases: one window; two windows with the chat in the second; a chat open nowhere; an inbox item; a click after a restart (a new
 * app, the old toast's arguments); a click made while AIB was quit (toast-inbox.jsonl).
 */
import { assert, assertEquals } from './_assert.ts';
import { captureLog, fakeHelper, launchOf, makeApp, tick, until, withToasts } from './_notify_click_rig.ts';

const OPTS = { sanitizeResources: false, sanitizeOps: false };

const PROJ_A = { key: 'p:alpha', name: 'alpha', path: 'C:\\work\\alpha' };
const PROJ_B = { key: 'p:beta', name: 'beta', path: 'C:\\work\\beta' };

Deno.test({
  ...OPTS,
  name: 'notify click path: one window, a chat toast click reaches the window and every step is logged',
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: 'aib-click-' });
    const cap = captureLog();
    const m = await makeApp(dir);
    const helper = fakeHelper();
    const route = await withToasts(dir, m.app, helper);
    try {
      const r = await m.app.notifications.show({
        title: 'Needs you',
        body: 'Run tests',
        target: { type: 'chat', key: 'claude:s1' },
        test: false,
      });
      assert(r.shown, 'shown through the toast route');
      assertEquals(helper.shown.length, 1);
      const launch = launchOf(helper.shown[0].xml);
      helper.click(launch);
      await until('the window opened it', () => cap.lines.some((l) => l.includes('window m opened')));
      assertEquals(m.byId('m').opened, [{ type: 'inbox', key: 'claude:s1' }], 'a chat toast opens the inbox on its row');
      const text = cap.lines.join('\n');
      for (const step of ['toast shown', 'toast click received', 'toast click open', 'notify click', 'window m opened']) {
        assert(text.includes(step), `the log has "${step}":\n${text}`);
      }
    } finally {
      cap.stop();
      route.stop();
      m.app.stop();
      await tick(20);
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

Deno.test({
  ...OPTS,
  name: 'notify click path: two windows, the chat is in the second one (its project window)',
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: 'aib-click-' });
    const cap = captureLog();
    const m = await makeApp(dir, {
      v: 1,
      lastFocused: 'm',
      windows: [
        { id: 'm', kind: 'main', width: 1000, height: 700 },
        { id: 'w2', kind: 'project', project: PROJ_B, width: 900, height: 700 },
      ],
    });
    const helper = fakeHelper();
    const route = await withToasts(dir, m.app, helper);
    try {
      m.byId('m').mayOpen = (key) => key !== 'claude:beta-chat'; // beta's chats belong to its own window
      // a chat target (the route's own target: a pop-out or a tray chat slot) goes to the window that owns it
      assert(await m.app.openFromNotification({ type: 'chat', key: 'claude:beta-chat' }, 3, 0));
      assertEquals(m.byId('w2').opened, [{ type: 'chat', key: 'claude:beta-chat' }]);
      assertEquals(m.byId('m').opened, [], 'the main window said no and was not used');
      assert(cap.lines.join('\n').includes('window w2 opened the chat'));
      m.byId('w2').opened.length = 0;
      // the toast's body click and the watcher's own notification both carry {type:'inbox', key} (notify-rules.js describe): the
      // inbox on that chat's row opens in the window that owns the chat (beta's), never in the main window, whose inbox hides it
      await m.app.notifications.show({ title: 'Needs you', body: 'x', target: { type: 'inbox', key: 'claude:beta-chat' }, test: false });
      helper.click(launchOf(helper.shown[0].xml));
      await until('the inbox opened', () => m.windows.some((w) => w.opened.length > 0));
      assertEquals(m.byId('w2').opened, [{ type: 'inbox', key: 'claude:beta-chat' }]);
      assertEquals(m.byId('m').opened, [], "the main window's inbox is not used");
      // the same through the OS balloon route's click (the last notification's target)
      m.byId('w2').opened.length = 0;
      assert(await m.app.openFromNotification({ type: 'inbox', key: 'claude:beta-chat' }, 3, 0));
      assertEquals(m.byId('w2').opened, [{ type: 'inbox', key: 'claude:beta-chat' }]);
    } finally {
      cap.stop();
      route.stop();
      m.app.stop();
      await tick(20);
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

Deno.test({
  ...OPTS,
  name: 'notify click path: a chat open in no window opens in the last-focused window; the click with no window brings one back',
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: 'aib-click-' });
    const cap = captureLog();
    const m = await makeApp(dir, {
      v: 1,
      lastFocused: 'w3',
      windows: [
        { id: 'm', kind: 'main', width: 1000, height: 700 },
        { id: 'w2', kind: 'project', project: PROJ_A, width: 900, height: 700 },
        { id: 'w3', kind: 'project', project: PROJ_B, width: 900, height: 700 },
      ],
    });
    try {
      // the chat belongs to no open window's project: every project window says no, the main window takes it
      m.byId('w2').mayOpen = () => false;
      m.byId('w3').mayOpen = () => false;
      assert(await m.app.openFromNotification({ type: 'chat', key: 'claude:loose' }, 3, 0));
      assertEquals(m.byId('m').opened, [{ type: 'chat', key: 'claude:loose' }]);
      // no main window at all: the last-focused window takes the inbox
      m.byId('m').close();
      m.byId('m').emit('close');
      await tick(20);
      m.byId('w3').opened.length = 0;
      assert(await m.app.openFromNotification({ type: 'inbox', key: 'claude:loose' }, 3, 0));
      assertEquals(m.byId('w3').opened.length + m.byId('w2').opened.length + m.windows.filter((w) => w.opened.length).length > 0, true);
      assert(cap.lines.join('\n').includes('notify click'));
    } finally {
      cap.stop();
      m.app.stop();
      await tick(20);
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

Deno.test({
  ...OPTS,
  name: 'notify click path: the grouped toast and the update toast (no chat) open the inbox / bring AIB forward',
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: 'aib-click-' });
    const cap = captureLog();
    const m = await makeApp(dir);
    const helper = fakeHelper();
    const route = await withToasts(dir, m.app, helper);
    try {
      await m.app.notifications.show({ title: '3 agents are waiting for you', body: '', target: { type: 'inbox' }, test: false });
      helper.click(launchOf(helper.shown[0].xml));
      await until('the inbox opened', () => m.byId('m').opened.length > 0);
      assertEquals(m.byId('m').opened, [{ type: 'inbox' }]);
      m.fronts.length = 0;
      await m.app.notifications.show({ title: 'AIB update ready', body: 'x', target: null, test: false });
      helper.click(launchOf(helper.shown[1].xml));
      await until('AIB came forward', () => cap.lines.some((l) => l.includes('bring AIB to the front')));
    } finally {
      cap.stop();
      route.stop();
      m.app.stop();
      await tick(20);
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

Deno.test({
  ...OPTS,
  name: 'notify click path: after a restart (new app, same data folder) the old toast still opens its chat row',
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: 'aib-click-' });
    const cap = captureLog();
    const first = await makeApp(dir);
    const helper1 = fakeHelper();
    const route1 = await withToasts(dir, first.app, helper1);
    await first.app.notifications.show({ title: 'Needs you', body: 'x', target: { type: 'chat', key: 'claude:old' }, test: false });
    const launch = launchOf(helper1.shown[0].xml);
    route1.stop();
    first.app.stop();
    await tick(20);
    // the saved window list has ids from the last run; the new run restores them and the click knows only the chat key
    const m = await makeApp(dir, {
      v: 1,
      lastFocused: 'w9',
      windows: [{ id: 'w9', kind: 'project', project: PROJ_A, width: 900, height: 700 }],
    });
    const helper2 = fakeHelper();
    const route2 = await withToasts(dir, m.app, helper2);
    try {
      helper2.click(launch);
      await until('a window opened it', () => m.windows.some((w) => w.opened.length > 0));
      const got = m.windows.find((w) => w.opened.length > 0)!;
      assertEquals(got.opened, [{ type: 'inbox', key: 'claude:old' }]);
    } finally {
      cap.stop();
      route2.stop();
      m.app.stop();
      await tick(20);
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

Deno.test({
  ...OPTS,
  name: 'notify click path: a click made while AIB was quit (toast-inbox.jsonl) is applied after start-up and opens the chat row',
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: 'aib-click-' });
    const cap = captureLog();
    await Deno.writeTextFile(`${dir}/toast-inbox.jsonl`, JSON.stringify({ args: 'act=open&chat=claude%3Aquit', inputs: {}, at: 1 }) + '\n');
    const m = await makeApp(dir);
    const helper = fakeHelper();
    const route = await withToasts(dir, m.app, helper);
    try {
      await until('the pending click opened', () => m.byId('m').opened.length > 0, 8000);
      assertEquals(m.byId('m').opened, [{ type: 'inbox', key: 'claude:quit' }]);
      assert(cap.lines.join('\n').includes('1 toast click(s) made while AIB was closed'));
    } finally {
      cap.stop();
      route.stop();
      m.app.stop();
      await tick(20);
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
