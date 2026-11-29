'use strict';
/* Layout check in a real browser: the right panel's tabs (Activity | Changes | Artifacts | Docs) sit in the TOP window row, the
   row of the chat tabs, starting exactly at the panel's left edge; the chat tabs and the chat header span only the chat column;
   the panel's content starts right under the top row; the panel width does not change when another chat is chosen. Also with the
   panel hidden, in split view, and in the dark theme. Page = chat.html with its stylesheets and no scripts, the panel tabs built
   the way changes-ui.js builds them. Headless Chrome or Edge (CHROME_PATH to choose one; none installed = skipped).
   PANEL_APP (page folder), PANEL_SHOTS (folder) and PANEL_TAG are for taking before/after screenshots by hand. */
const { PAGE } = require('./_paths');
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const APP = process.env.PANEL_APP || PAGE;
const SHOTS = process.env.PANEL_SHOTS || '';
const TAG = process.env.PANEL_TAG || 'after';

function findBrowser() {
  return (
    [
      process.env.CHROME_PATH,
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ].find((p) => p && fs.existsSync(p)) || null
  );
}
const BROWSER = findBrowser();

const TAB = (on, key, title) =>
  `<div class="ws-tab${on ? ' on' : ''}" data-key="${key}"><button class="ws-tab-main" type="button" role="tab">` +
  `<span class="ws-tab-title">${title}</span></button><button class="ws-tab-x" type="button" aria-label="Close">×</button></div>`;
const PTAB = (id, label, extra = '') =>
  `<button class="pane-tab${id === 'changes' ? ' active' : ''}" type="button" role="tab" id="paneTab-${id}" data-tab="${id}" title="${label}">` +
  `<span class="pane-tab-ico pane-ico-${id}" aria-hidden="true"></span><span class="pane-tab-label">${label}</span>${extra}</button>`;
const PANE_TABS =
  '<div class="pane-tabs" id="paneTabs" role="tablist">' +
  PTAB('activity', 'Activity') +
  PTAB('changes', 'Changes', '<span class="pane-badge">3</span>') +
  PTAB('artifacts', 'Artifacts', '<span class="pane-badge">2</span>') +
  PTAB('docs', 'Docs') +
  '<button id="activityHide" type="button" class="activity-hide" aria-label="Hide Activity">×</button>' +
  '</div>';

function pageHtml() {
  let html = fs.readFileSync(path.join(APP, 'chat.html'), 'utf8');
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  html = html.replace(/href="\/([\w.-]+\.css)"/g, (_, f) => `href="${pathToFileURL(path.join(APP, f)).href}"`);
  html = html.replace(
    '<div id="chatTabs" class="ws-tabs"></div>',
    '<div id="chatTabs" class="ws-tabs"><div class="ws-tablist" role="tablist">' +
      TAB(true, 'a', 'Ad-free streaming and a long title here') +
      TAB(false, 'b', "What's new in the release") +
      '</div></div>',
  );
  // changes-ui.js moves the × into the tab row
  html = html.replace(/<button id="activityHide"[^>]*>×<\/button>/, '');
  html = html.replace('<div id="activityBody">', PANE_TABS + '<div id="activityBody">');
  html = html.replace('id="title" tabindex="0">Your conversations<', 'id="title" tabindex="0">Ad-free streaming<');
  return html;
}

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message));
      else resolve(m.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      pending.set(i, { resolve, reject });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  return { send, close: () => ws.close() };
}

let session = null;
async function open() {
  if (session) return session;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aib-panel-tabs-'));
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file, pageHtml());
  const proc = spawn(
    BROWSER,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${path.join(dir, 'profile')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  const portFile = path.join(dir, 'profile', 'DevToolsActivePort');
  const until = Date.now() + 20000;
  while (!fs.existsSync(portFile) || !fs.readFileSync(portFile, 'utf8').includes('\n')) {
    if (Date.now() > until) throw new Error('the browser did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  const port = fs.readFileSync(portFile, 'utf8').split('\n')[0].trim();
  let page;
  while (!page) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    page = list.find((t) => t.type === 'page');
    if (!page) await new Promise((r) => setTimeout(r, 100));
  }
  const c = await cdp(page.webSocketDebuggerUrl);
  const size = (width) =>
    c.send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 1, mobile: false });
  await size(1440);
  await c.send('Page.enable');
  await c.send('Page.navigate', { url: pathToFileURL(file).href });
  for (let i = 0; i < 100; i++) {
    const r = await c.send('Runtime.evaluate', {
      expression: "document.readyState === 'complete' && !!document.querySelector('.pane-tab')",
      returnByValue: true,
    });
    if (r.result.value) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const evaluate = async (fn) => {
    const r = await c.send('Runtime.evaluate', { expression: `(${fn})()`, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    const r = await c.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${TAG}-${name}.png`), Buffer.from(r.data, 'base64'));
  };
  session = {
    evaluate,
    size,
    shot,
    async close() {
      c.close();
      const exited = proc.exitCode !== null ? Promise.resolve() : new Promise((r) => proc.once('exit', r));
      proc.kill();
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000).unref())]);
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        /* still locked: left in the OS temp folder */
      }
    },
  };
  return session;
}
test.after(() => session && session.close());

function measure() {
  const r = (e) => {
    if (!e) return null;
    const b = e.getBoundingClientRect();
    return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, w: b.width, h: b.height };
  };
  const pane = document.getElementById('subagentsPane');
  const strip = document.getElementById('chatTabs');
  return {
    pane: r(pane),
    paneVisible: getComputedStyle(pane).display !== 'none',
    tabs: r(document.getElementById('paneTabs')),
    first: r(document.getElementById('paneTab-activity')),
    hide: r(document.querySelector('#paneTabs > .activity-hide')),
    gap: r(document.getElementById('paneTab-changes')).x - r(document.getElementById('paneTab-activity')).right,
    strip: strip.hidden ? null : r(strip),
    header: r(document.querySelector('main > header')),
    body: r(document.getElementById('activityBody')),
    width: window.innerWidth,
  };
}

const skip = BROWSER ? false : 'no Chrome or Edge installed';
const ok = (a, b, what) => assert.ok(Math.abs(a - b) <= 1, `${what}: ${a} vs ${b}`);

for (const theme of ['teal-light', 'teal-dark']) {
  test(`panel tabs sit in the top row at the panel's left edge (${theme})`, { skip }, async () => {
    const s = await open();
    await s.size(1440);
    await s.evaluate(`() => { document.documentElement.setAttribute('data-theme', '${theme}'); }`);
    await s.shot(theme === 'teal-dark' ? 'dark-wide' : 'light-wide');
    const m = await s.evaluate(measure);
    assert.ok(m.paneVisible);
    // the panel starts at the top of the window and its tab row is the strip's row
    ok(m.pane.y, 0, 'panel top');
    ok(m.tabs.y, m.strip.y, 'tab row top = chat tab strip top');
    ok(m.tabs.h, m.strip.h, 'tab row height = chat tab strip height');
    // split exactly at the panel's left edge: strip on the left, panel tabs on the right
    ok(m.tabs.x, m.pane.x, 'tabs start at the panel edge');
    ok(m.strip.right, m.pane.x, 'chat tab strip ends at the panel edge');
    // today's spacing, unchanged: the first tab box starts 9 px from the panel's left edge (label text 12 px), 2 px between tabs
    ok(m.first.x - m.pane.x, 9, 'first tab box: 1 px panel border + 8 px row padding (label text starts 12 px in)');
    ok(m.gap, 2, 'gap between tabs');
    // the hide button: in the tab row, right end, vertically centred
    assert.ok(m.hide, 'hide button in the tab row');
    ok(m.hide.y + m.hide.h / 2, m.tabs.y + m.tabs.h / 2, 'hide button centred');
    assert.ok(m.tabs.right - m.hide.right <= 9, 'hide button at the right end');
    // the chat header spans only the chat column, below the top row
    assert.ok(m.header.right <= m.pane.x + 1, 'header ends at the panel edge');
    assert.ok(m.header.y >= m.strip.bottom - 1, 'header is under the top row');
    // the panel content starts directly under the top row
    ok(m.body.y, m.tabs.bottom, 'panel content starts under the tab row');
  });
}

test('the panel width does not change when another chat is chosen', { skip }, async () => {
  const s = await open();
  await s.size(1440);
  const before = await s.evaluate(measure);
  await s.evaluate(`() => {
    document.querySelectorAll('.ws-tab').forEach((t) => t.classList.toggle('on'));
    document.getElementById('title').textContent = "What's new in the release, with a much longer title than before";
  }`);
  const after = await s.evaluate(measure);
  ok(after.pane.w, before.pane.w, 'panel width');
  ok(after.pane.x, before.pane.x, 'panel left edge');
  ok(after.tabs.x, before.tabs.x, 'panel tabs');
  ok(after.tabs.h, before.tabs.h, 'tab row height');
});

test('hidden panel: the chat tabs use the whole row, nothing of the panel shows', { skip }, async () => {
  const s = await open();
  await s.size(1440);
  await s.evaluate(`() => document.body.classList.add('activity-off')`);
  await new Promise((r) => setTimeout(r, 400)); // the margin eases over 0.18 s
  const m = await s.evaluate(measure);
  assert.equal(m.paneVisible, false);
  ok(m.strip.right, m.width, 'strip spans the window');
  await s.shot('light-hidden');
  await s.evaluate(`() => document.body.classList.remove('activity-off')`);
});

test('split view: still one group of panel tabs at the panel edge, in the top row', { skip }, async () => {
  const s = await open();
  await s.size(1440);
  await s.evaluate(`() => {
    document.body.classList.add('split-on');
    document.getElementById('chatTabs').hidden = true;
    const st = document.createElement('div');
    st.className = 'split-stage';
    st.id = 'splitStage';
    st.innerHTML = '<div class="ws-tabs pane-strip"></div><div class="ws-tabs pane-strip"></div>';
    document.querySelector('main').append(st);
  }`);
  await s.shot('light-split');
  const m = await s.evaluate(measure);
  ok(m.pane.y, 0, 'panel top');
  ok(m.tabs.x, m.pane.x, 'tabs at the panel edge');
  ok(m.tabs.h, 40, 'tab row height');
  assert.equal(await s.evaluate(`() => document.querySelectorAll('.pane-tabs').length`), 1);
});

test('narrow window (below 1100 px): the strip spans the window, panel tabs not in the top row', { skip }, async () => {
  const s = await open();
  await s.size(900);
  await s.evaluate(`() => {
    document.body.classList.remove('split-on');
    document.getElementById('chatTabs').hidden = false;
    document.getElementById('splitStage')?.remove();
  }`);
  const m = await s.evaluate(measure);
  ok(m.strip.right, m.width, 'strip spans the window');
  assert.ok(m.tabs.h === 0 || m.tabs.y >= m.strip.bottom, 'panel tabs are not in the top row');
  await s.size(1440);
});
