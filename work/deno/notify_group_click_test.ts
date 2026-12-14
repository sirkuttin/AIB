/**
 * Owner: "notifications, when clicked, don't take us anywhere." Under the owner's DEFAULT notification setting (Needs you + To review,
 * the flood guard of 6 per 30 s on), several leads finish while one lead asks, all within 60 s. The watcher's Notifier folds them into
 * one group; the click on the toast it shows must still open the asking lead's chat in the window that owns it, and a group the flood
 * guard sees must never lose a "needs". A group of finished turns only opens the project window's inbox (one project) or the main
 * window's (several).
 *
 * The real Notifier -> the real DesktopNotifications (flood guard on) -> the real toast route over a fake toast helper -> the real
 * click path -> real DesktopApp windows answering with the page's own notify-ui.js (K6). Nothing is shown on any screen.
 *
 * Run (from app): deno test -A ../work/deno/notify_group_click_test.ts
 */
import { assert, assertEquals } from './_assert.ts';
import { captureLog, fakeHelper, launchOf, makeApp, until, withToasts } from './_notify_click_rig.ts';
import { Notifier, type Fire } from '../../app/server/attention/watcher.ts';
import { Presence } from '../../app/server/attention/presence.ts';
import { WINDOWS_FILE } from '../../app/server/desktop/windows.ts';

const T = { sanitizeResources: false, sanitizeOps: false };
const P = { key: 'p:grp', name: 'grp', path: 'C:\\grp' };

async function rig() {
  const dir = Deno.makeTempDirSync({ prefix: 'aib-grp-click-' });
  const cap = captureLog();
  const m = await makeApp(dir, {
    v: 1,
    lastFocused: 'm',
    windows: [
      { id: 'm', kind: 'main', width: 1000, height: 700 },
      { id: 'w2', kind: 'project', project: P, width: 900, height: 700 },
    ],
  });
  assert(Deno.statSync(`${dir}/${WINDOWS_FILE}`).isFile);
  const helper = fakeHelper();
  const route = await withToasts(dir, m.app, helper);
  const own = new Set<string>();
  m.byId('w2').mayOpen = (key) => own.has(key);
  m.byId('m').mayOpen = (key) => !own.has(key);
  let now = 10_000_000;
  const notifier = new Notifier({
    desktop: () => (req) => m.app.notifications.show(req), // the app's DesktopNotifications: the real flood guard
    push: () => null,
    presence: new Presence(() => now),
    viewPrefs: { public: () => ({ prefs: {} }) } as never, // the owner's defaults: notifyFor 'both'
    clock: () => now,
  });
  const tick = (ms: number) => void (now += ms);
  const stop = async () => {
    cap.stop();
    route.stop();
    notifier.close();
    m.app.stop();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  };
  return { m, helper, notifier, own, tick, stop };
}

const fire = (kind: 'needs' | 'turn', k: string, project: string, extra: Partial<Fire> = {}): Fire => ({
  key: `claude:${k}`,
  chat: `c-${k}`,
  kind,
  title: `Lead ${k}`,
  project,
  ...extra,
});

Deno.test({
  ...T,
  name: 'default settings: leads finish and one asks within 60 s; the asking lead\'s click opens its chat in the owning window',
  async fn() {
    const r = await rig();
    try {
      for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'asker']) r.own.add(`claude:${k}`);
      // eight leads finish one after another (the flood guard, 6 per 30 s, is spent), then one asks
      for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
        await r.notifier.fire([fire('turn', k, 'grp')]);
        r.tick(1000);
      }
      await r.notifier.fire([fire('needs', 'asker', 'grp', { reason: 'asks', what: 'Shall I go ahead with plan B?' })]);
      // the asker's notification was shown (never dropped by the flood guard), and it is the last toast
      const last = r.helper.shown[r.helper.shown.length - 1];
      assert(last, 'a toast was shown');
      const launch = launchOf(last.xml);
      assert(launch.includes('claude:asker') || launch.includes(encodeURIComponent('claude:asker')), `the toast carries the asking chat: ${launch}`);
      for (const w of r.m.windows) w.opened.length = 0;
      r.helper.click(launch);
      await until('a window opened it', () => r.m.windows.some((w) => w.opened.length > 0));
      assertEquals(r.m.byId('w2').opened, [{ type: 'inbox', key: 'claude:asker' }], 'the owning window shows the asking chat');
      assertEquals(r.m.byId('m').opened, [], 'the main window never takes it');
    } finally {
      await r.stop();
    }
  },
});

Deno.test({
  ...T,
  name: 'a group of finished turns: one project opens that project window\'s inbox; several projects open the main window\'s inbox',
  async fn() {
    const r = await rig();
    try {
      for (const k of ['a', 'b']) r.own.add(`claude:${k}`);
      await r.notifier.fire([fire('turn', 'a', 'grp')]);
      r.tick(1000);
      await r.notifier.fire([fire('turn', 'b', 'grp')]);
      for (const w of r.m.windows) w.opened.length = 0;
      r.helper.click(launchOf(r.helper.shown[r.helper.shown.length - 1].xml));
      await until('the project window opened it', () => r.m.windows.some((w) => w.opened.length > 0));
      assertEquals(r.m.byId('w2').opened, [{ type: 'inbox', key: 'claude:b' }], 'one project: its window');
      assertEquals(r.m.byId('m').opened, []);

      r.tick(120_000); // a new group
      await r.notifier.fire([fire('turn', 'x', 'other')]);
      r.tick(1000);
      await r.notifier.fire([fire('turn', 'y', 'third')]);
      for (const w of r.m.windows) w.opened.length = 0;
      r.helper.click(launchOf(r.helper.shown[r.helper.shown.length - 1].xml));
      await until('the main window opened it', () => r.m.windows.some((w) => w.opened.length > 0));
      assertEquals(r.m.byId('m').opened, [{ type: 'inbox' }], 'several projects: the main window\'s inbox, which lists all');
      assertEquals(r.m.byId('w2').opened, []);
    } finally {
      await r.stop();
    }
  },
});
