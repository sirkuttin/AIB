'use strict';
// Project files in the left sidebar (files-state.js + files-ui.js, with workspace-ui.js): the Chats | Files switch and its count,
// the lazy tree (ignored rows, filter, Changed toggle, badges from the Changes data), the scope menu, preview tabs, and the link
// rule for paths in replies. Fake DOM, no browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('./fake_dom.js');
const FS = require('../app/page/files-state.js');

const SCRIPTS = [
  'status-words.js',
  'ownership-ui.js',
  'notify-rules.js',
  'sidebar-ui.js',
  'workspace-state.js',
  'split-tree.js',
  'workspace-ui.js',
  'tool-views.js',
  'files-state.js',
  'files-ui.js',
];
const ROOT = 'C:/work/alpha';
const conv = (id, cwd, extra) =>
  Object.assign({ provider: 'claude', id, key: 'k-' + id, title: 'Title ' + id, cwd, created: 100, modified: 100 }, extra || {});
const entry = (path, o) => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return Object.assign({ name, path, dir: false, ignored: false, status: '', changed: 0, size: 10 }, o || {});
};
const LISTING = {
  '': [
    entry('data', { dir: true }),
    entry('node_modules', { dir: true, ignored: true }),
    entry('outputs', { dir: true, changed: 1 }),
    entry('scripts', { dir: true, changed: 2 }),
    entry('README.md'),
  ],
  data: [entry('data/sales-2026.csv')],
  outputs: [entry('outputs/bar-charts.html', { status: 'U' }), entry('outputs/logo.png')],
  scripts: [entry('scripts/make_charts.py', { status: 'U' }), entry('scripts/load_sales.py', { status: 'M' })],
  node_modules: [entry('node_modules/lib', { dir: true })],
};
const CHANGES = [
  { path: 'outputs/bar-charts.html', status: 'U', added: 86, removed: 0, binary: false },
  { path: 'scripts/make_charts.py', status: 'U', added: 54, removed: 0, binary: false },
  { path: 'scripts/load_sales.py', status: 'M', added: 6, removed: 2, binary: false },
];

function setup(o) {
  const opts = o || {};
  const shell = D.page({ store: opts.store, ids: ['wsProjectBtn', 'wsRenameProj', 'wsNewProject', 'new', 'connections'], width: opts.width || 1400 });
  shell.make('b', 'wsListName', shell.byId.wsProjectBtn);
  const find = shell.make('button', 'findChat');
  shell.body.insertBefore(find, shell.byId.connections);
  find.append(shell.make('span'));
  const ctx = D.load(shell, SCRIPTS);
  const calls = [];
  const focused = [];
  const opened = [];
  ctx.AgentChangesUI = {
    hunkRows: () => [],
    _live: () => ({
      data: () => ({ git: true, prefix: '', files: opts.changes || CHANGES }),
      chatId: () => 'claude:a1',
      focusFile: (p) => focused.push(p),
    }),
  };
  const registered = [],
    registeredIn = [];
  ctx.AgentArtifactsUI = {
    state: () => ({ list: opts.ownList || [{ id: 'art1', sourcePath: ROOT + '/outputs/bar-charts.html' }] }),
    open: (id) => (opened.push(id), !opts.openFails),
    registerFile: async (abs, chatId) => {
      registered.push(abs);
      registeredIn.push(chatId);
      if (opts.registerFail) throw new Error(opts.registerFail);
      (opts.arts = opts.arts || {})[chatId || 'claude:a1'] = [{ id: 'new1', sourcePath: abs }];
      opened.push('new1'); // the real one opens it in the right column
      return { id: 'new1' };
    },
  };
  const list = opts.list || [conv('a1', ROOT), conv('a2', ROOT), conv('b1', 'C:/work/beta')];
  const getJson = async (path, q) => {
    calls.push({ path, q: Object.assign({}, q) });
    if (path === '/api/live/files/list') {
      if (opts.hold) await opts.hold; // a slow listing
      const l = (opts.listing || LISTING)[q.dir];
      if (!l) throw Object.assign(new Error('Not found'), { status: 404 });
      const own = q.root === 'chat' ? list.find((c) => 'claude:' + c.id === q.id) : null;
      return Object.assign({ root: own ? own.cwd : ROOT, dir: q.dir, git: true, entries: l }, opts.localOnly ? { localOnly: opts.localOnly } : {});
    }
    if (path === '/api/live/files/search')
      return { root: ROOT, matches: [{ path: 'outputs/bar-charts.html', name: 'bar-charts.html', dir: 'outputs' }], total: 1 };
    if (path === '/api/live/files/read') {
      // a chat's own copy ('chat' root) is that chat's folder; the main folder is ROOT
      const own = q.root === 'chat' ? list.find((c) => 'claude:' + c.id === q.id) : null,
        base = own ? own.cwd : ROOT;
      return Object.assign({ root: base, path: q.path, abs: base + '/' + q.path, name: q.path.split('/').pop(), size: 20, binary: false, tooBig: false, image: false, page: /\.(html?|svg|md)$/.test(q.path), text: 'a = 1\nb = 2\n', lines: 2, viewUrl: opts.viewUrl && /\.(html?|svg|md)$/.test(q.path) ? '/view/' + q.path : '' }, (opts.reads || {})[q.path]);
    }
    if (path === '/api/live/files/outside') {
      const r = (opts.outside || {})[q.path];
      if (!r) throw Object.assign(new Error('This chat never named that file'), { status: 403 });
      const name = q.path.split(/[\\/]/).pop();
      return Object.assign({ path: q.path, abs: q.path, name, size: 12, binary: false, tooBig: false, image: false, page: false, text: q.peek ? null : 'x = 1\n', lines: 1, viewUrl: '' }, r);
    }
    if (path === '/api/live/review') return opts.review ? opts.review(q) : {};
    if (path === '/api/live/artifacts') return { artifacts: (opts.arts || {})[q.conversationId] || [] };
    if (path === '/api/live/artifacts/by-source') return { artifact: opts.bySource ? opts.bySource(JSON.parse(q.paths), q.conversationId) : null };
    return {};
  };
  const W = ctx.AgentWorkspaceUI;
  W.init({
    aliasKey: (c) => c.provider + ':' + c.id,
    titleOf: (c) => c.title || c.id,
    conversations: () => list,
    rerender() {
      W.sync(list, list[0]); // what the page does: draw the list again, which syncs the workspace
    },
    getJson,
    postJson: async () => ({}),
    open: () => true,
    showStart() {},
    notice() {},
    reload() {},
    quickPrompt() {},
  });
  const FU = ctx.AgentFilesUI;
  // notice: what chat.js passes (fail): the page's #error line, inside <main>, shows the message.
  const notice = (m) => {
    const e = shell.byId.error;
    if (!e) return;
    e.textContent = m;
    e.hidden = false;
  };
  const posts = [];
  const post = async (path, body) => {
    posts.push({ path, body: Object.assign({}, body) });
    return opts.post ? opts.post(path, body) : {};
  };
  FU.init({ aliasKey: (c) => c.provider + ':' + c.id, titleOf: (c) => c.title || c.id, getJson, post, notice, conversations: () => list, open: async () => {} });
  W.sync(list, list[0]);
  FU.sync(list[0]);
  return { shell, ctx, W, FU, calls, list, focused, opened, registered, registeredIn, posts };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const rows = (t) => t.shell.body.querySelectorAll('.fx-row').filter((r) => r.dataset.path);
const rowOf = (t, p) => rows(t).find((r) => r.dataset.path === p);

test('Files: a folder listed again keeps its rows (no "Loading…" blink) while the new listing comes; a call meanwhile lists it once more', async () => {
  const o = {};
  const t = setup(o);
  t.FU.setMode('files');
  await flush();
  assert.ok(rowOf(t, 'README.md'), 'listed');
  let release;
  o.hold = new Promise((r) => (release = r));
  const before = t.calls.filter((c) => c.path === '/api/live/files/list' && c.q.dir === '').length;
  // an agent wrote a file: the Changes data moves on and the open folders are listed again
  o.changes = CHANGES.concat([{ path: 'new.txt', status: 'U', added: 1, removed: 0, binary: false }]);
  t.FU.sync(t.list[0]);
  await flush();
  assert.equal(t.calls.filter((c) => c.path === '/api/live/files/list' && c.q.dir === '').length, before + 1, 'listed again');
  assert.ok(rowOf(t, 'README.md'), 'the rows stay while it is listed again');
  assert.ok(!t.shell.body.querySelectorAll('.fx-row').some((r) => r.textContent === 'Loading…'), 'no Loading row');
  // changed again while that listing runs: one more listing once it is back, so the newest state shows
  o.changes = o.changes.concat([{ path: 'other.txt', status: 'U', added: 1, removed: 0, binary: false }]);
  t.FU.sync(t.list[0]);
  await flush();
  assert.equal(t.calls.filter((c) => c.path === '/api/live/files/list' && c.q.dir === '').length, before + 1, 'not twice at once');
  o.hold = null;
  release();
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(t.calls.filter((c) => c.path === '/api/live/files/list' && c.q.dir === '').length, before + 2, 'once more afterwards');
  assert.ok(rowOf(t, 'README.md'));
});

test('the Chats | Files switch sits under Find, Find says "chat or file", and the Chats half counts this project\'s chats that need you', () => {
  // a chat whose last reply asks you something is blocked on you (the inbox's one number); a finished chat would not count
  const asks = (id) => ({ id: 'L-' + id, closed: false, busy: false, state: 'ready', attention: { state: 'idle', asksAt: '2026-11-13T10:00:00.000Z' } });
  const waiting = conv('a2', ROOT, { live: asks('a2') });
  const t = setup({ list: [conv('a1', ROOT, { yourTurn: true, yourTurnAt: 300 }), waiting, conv('b1', 'C:/work/beta', { live: asks('b1') })] });
  const sw = t.shell.body.querySelector('.sf-mode');
  assert.ok(sw, 'the switch exists');
  const kids = t.shell.body.children;
  assert.equal(kids.indexOf(sw), kids.indexOf(t.shell.byId.findChat) + 1, 'right under Find');
  assert.equal(t.shell.byId.findChat.querySelector('span').textContent, 'Find chat or file\u2026');
  const chats = sw.querySelector('.sf-mode-chats');
  assert.equal(chats.getAttribute('aria-pressed'), 'true');
  const badge = chats.querySelector('.ws-badge');
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '1', 'only this project: beta\'s waiting chat is not counted');
  // no Needs-you strip in Files mode, and no count on the switcher's folder icon (owner decisions)
  t.FU.setMode('files');
  assert.equal(t.shell.body.querySelectorAll('.sf-needs').length, 0);
  assert.equal(t.shell.byId.wsProjectBtn.querySelectorAll('.ws-badge').length, 0);
});

test('Ctrl+Shift+E toggles Chats and Files; the mode is remembered', () => {
  const t = setup();
  const key = (k) => t.shell.document.dispatch('keydown', { key: k, ctrlKey: true, shiftKey: true, altKey: false, metaKey: false });
  key('E');
  assert.equal(t.FU.mode(), 'files');
  assert.ok(t.shell.body.classList.contains('sf-files-mode'), 'the chat list hides (CSS on body.sf-files-mode)');
  assert.equal(t.shell.body.querySelector('#filesPane').hidden, false);
  assert.equal(t.shell.localStorage.getItem('aib-sidebar-mode'), 'files');
  key('E');
  assert.equal(t.FU.mode(), 'chats');
  assert.equal(t.shell.body.querySelector('#filesPane').hidden, true);
});

test('the tree is lazy: one folder per request; ignored entries are one dimmed row that still opens', async () => {
  const t = setup();
  t.FU.setMode('files');
  await flush();
  const lists = t.calls.filter((c) => c.path === '/api/live/files/list');
  assert.deepEqual(lists.map((c) => c.q.dir), [''], 'only the top folder so far');
  assert.equal(lists[0].q.id, 'claude:a1');
  assert.equal(lists[0].q.root, 'main', 'a chat without its own copy shows the project folder');
  assert.deepEqual(rows(t).map((r) => r.dataset.path), ['data', 'node_modules', 'outputs', 'scripts', 'README.md']);
  const nm = rowOf(t, 'node_modules');
  assert.ok(nm.classList.contains('ignored'));
  assert.equal(nm.title, 'node_modules\nIgnored by git', 'the tooltip says git, since .git/info/exclude counts too');
  assert.equal(nm.querySelector('.fx-tag').textContent, 'ignored');
  nm.click();
  await flush();
  assert.ok(t.calls.some((c) => c.q && c.q.dir === 'node_modules'), 'an ignored folder opens too (owner), still dimmed');
  rowOf(t, 'scripts').click();
  await flush();
  assert.deepEqual(t.calls.filter((c) => c.path === '/api/live/files/list').map((c) => c.q.dir), ['', 'node_modules', 'scripts']);
  assert.ok(rowOf(t, 'scripts/load_sales.py'), 'opened folder shows its files');
  assert.equal(rowOf(t, 'scripts/load_sales.py').style['--d'], '1', 'indented one level');
  const show = t.shell.body.querySelector('.fx-foot-link');
  assert.equal(show.textContent, 'Show ignored');
  show.click();
  rowOf(t, 'node_modules').click();
  await flush();
  assert.ok(t.calls.some((c) => c.q && c.q.dir === 'node_modules'), 'after Show ignored it opens');
});

test('badges come from the Changes data (A +86, M +6 −2); a badge opens that file in the Changes tab; folders say "n changed"; ⧉ marks artifacts', async () => {
  const t = setup();
  t.FU.setMode('files');
  await flush();
  assert.equal(rowOf(t, 'scripts').querySelector('.fx-dirchg').textContent, '2 changed');
  assert.equal(rowOf(t, 'outputs').querySelector('.fx-dirchg').textContent, '1 changed');
  rowOf(t, 'scripts').click();
  rowOf(t, 'outputs').click();
  await flush();
  assert.equal(rowOf(t, 'scripts/load_sales.py').querySelector('.fx-chg').textContent, 'M+6\u22122');
  assert.equal(rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-chg').textContent, 'A+86');
  assert.equal(rowOf(t, 'outputs/logo.png').querySelector('.fx-chg'), null);
  assert.ok(rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-art'), 'artifact marker');
  assert.equal(rowOf(t, 'outputs/logo.png').querySelector('.fx-art'), null);
  rowOf(t, 'scripts/load_sales.py').querySelector('.fx-chg').click();
  assert.deepEqual(t.focused, ['scripts/load_sales.py'], 'the Changes tab opens on that diff');
  rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-art').click();
  assert.deepEqual(t.opened, ['art1']);
});

test('the filter gives a flat list of matches with their folder; Changed n lists the changed files', async () => {
  const t = setup();
  t.FU.setMode('files');
  await flush();
  const changed = t.shell.body.querySelector('.fx-toggle');
  assert.equal(changed.textContent, 'Changed 3');
  changed.click();
  assert.equal(changed.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(rows(t).map((r) => r.dataset.path), ['outputs/bar-charts.html', 'scripts/load_sales.py', 'scripts/make_charts.py']);
  assert.equal(rowOf(t, 'scripts/make_charts.py').querySelector('.fx-dirpath').textContent, 'scripts');
  changed.click();
  const f = t.shell.body.querySelector('.fx-search');
  f.value = 'chart';
  f.dispatch('input');
  t.shell.window.runTimers();
  await flush();
  const s = t.calls.find((c) => c.path === '/api/live/files/search');
  assert.equal(s.q.q, 'chart');
  assert.deepEqual(rows(t).map((r) => r.dataset.path), ['outputs/bar-charts.html']);
  assert.equal(rowOf(t, 'outputs/bar-charts.html').querySelector('mark').textContent, 'chart');
  assert.equal(rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-dirpath').textContent, 'outputs');
  assert.match(t.shell.body.querySelector('.fx-foot-t').textContent, /^1 match/);
});

test('aib-shared is the second row, right under aib-docs, above dot-folders (owner 2026-11-18)', () => {
  const dir = (n, extra) => Object.assign({ dir: true, path: n, name: n }, extra || {});
  const cache = { '': [dir('.claude', { ignored: true }), dir('.github'), dir('aib-docs'), dir('aib-shared', { local: true }), dir('dist'), { dir: false, path: 'README.md', name: 'README.md' }] };
  const rows0 = FS.treeRows(cache, new Set(), {});
  assert.deepEqual(rows0.map((r) => r.path).slice(0, 3), ['aib-docs', 'aib-shared', '.claude']);
  // its own icon (owner pick C): only the top-level local-only aib-shared, never an ordinary folder of that name
  assert.equal(rows0[1].sharedFolder, true);
  assert.ok(!rows0.slice(2).some((r) => r.sharedFolder));
  const notLocal = { '': [dir('aib-shared')] };
  assert.ok(!FS.treeRows(notLocal, new Set(), {})[0].sharedFolder);
  // with no aib-docs folder yet, the "+ New doc" docs row still comes first
  const noDocs = { '': cache[''].filter((e) => e.path !== 'aib-docs') };
  assert.deepEqual(FS.treeRows(noDocs, new Set(), { newDoc: true }).map((r) => r.path).slice(0, 2), ['aib-docs', 'aib-shared']);
});

test('arrow keys move and open folders, Enter opens a file', () => {
  const cache = { '': LISTING[''], scripts: LISTING.scripts };
  const open = new Set(['scripts']);
  const r = FS.treeRows(cache, open, {});
  assert.deepEqual(FS.keyMove(r, 'data', 'ArrowDown'), { sel: 'node_modules' });
  assert.deepEqual(FS.keyMove(r, 'data', 'ArrowRight'), { sel: 'data', open: 'data' });
  assert.deepEqual(FS.keyMove(r, 'scripts', 'ArrowRight'), { sel: 'scripts/make_charts.py' });
  assert.deepEqual(FS.keyMove(r, 'scripts', 'ArrowLeft'), { sel: 'scripts', close: 'scripts' });
  assert.deepEqual(FS.keyMove(r, 'scripts/load_sales.py', 'ArrowLeft'), { sel: 'scripts' });
  assert.deepEqual(FS.keyMove(r, 'README.md', 'Enter'), { sel: 'README.md', activate: 'README.md' });
  assert.deepEqual(FS.keyMove(r, 'node_modules', 'ArrowRight'), { sel: 'node_modules', open: 'node_modules' }, 'an ignored folder opens too (owner)');
});

test('scope follows the open chat (its own copy when it has one); the menu lists copies and Follow, and unticking pins', async () => {
  const wt = conv('w1', 'C:/work/alpha/.claude/worktrees/feat', { projectRoot: ROOT, worktree: { branch: 'claude/feat' } });
  const t = setup({ list: [wt, conv('a1', ROOT), conv('a3', ROOT + '/.claude/worktrees/csv', { projectRoot: ROOT, worktree: { branch: 'codex/importer' }, title: 'Clean up CSV' })] });
  t.FU.setMode('files');
  await flush();
  const first = t.calls.find((c) => c.path === '/api/live/files/list');
  assert.deepEqual([first.q.id, first.q.root], ['claude:w1', 'chat'], "the chat's own copy");
  const btn = t.shell.body.querySelector('.fx-scope');
  assert.equal(btn.textContent, 'CopyTitle w1\u25BE', 'a copy is named after its chat');
  btn.click();
  const menu = t.shell.body.querySelector('.fx-menu');
  const items = menu.querySelectorAll('.fx-menu-it').map((b) => b.textContent);
  assert.deepEqual(items, ['\u2713Title w1This chat \u00b7 claude/feat', 'Main folderC:/work/alpha', 'Clean up CSVcodex/importer', 'ReviewPictures and videos agents saved for you', '\u2713Follow the open chat']);
  menu.querySelectorAll('.fx-menu-it')[1].click();
  await flush();
  const st = t.FU._state();
  assert.equal(st.following, false, 'choosing a scope pins it');
  assert.deepEqual([st.pinned.id, st.pinned.root], ['claude:w1', 'main']);
  assert.equal(t.shell.body.querySelector('.fx-scope').textContent, 'Folderalpha\u25BE');
  // opening another chat does not move a pinned scope
  t.FU.sync(t.list[1]);
  assert.equal(t.FU.currentScope().root, 'main');
  t.shell.body.querySelector('.fx-scope').click();
  t.shell.body.querySelector('.fx-menu').querySelectorAll('.fx-menu-it').pop().click();
  assert.equal(t.FU._state().following, true, 'Follow the open chat ticks again');
});

test("the scope button names a copy after its chat and follows a rename; a pinned copy too", async () => {
  const wt = conv('w1', 'C:/work/alpha/.claude/worktrees/feat', { projectRoot: ROOT, worktree: { branch: 'claude/feat' }, title: 'Steer build' });
  const csv = conv('a3', ROOT + '/.claude/worktrees/csv', { projectRoot: ROOT, worktree: { branch: 'codex/importer' }, title: 'Clean up CSV' });
  const t = setup({ list: [wt, conv('a1', ROOT), csv] });
  t.FU.setMode('files');
  await flush();
  const btn = () => t.shell.body.querySelector('.fx-scope');
  assert.equal(btn().textContent, 'CopySteer build\u25BE');
  wt.title = 'Steer build, server side';
  t.FU.sync(wt);
  await flush();
  assert.equal(btn().textContent, 'CopySteer build, server side\u25BE', 'a renamed chat shows its new name');
  btn().click();
  t.shell.body.querySelector('.fx-menu').querySelectorAll('.fx-menu-it')[2].click();
  await flush();
  assert.equal(btn().textContent, 'CopyClean up CSV\u25BE', "another chat's copy is named after that chat");
  csv.title = 'CSV importer';
  t.FU.sync(wt);
  await flush();
  assert.equal(btn().textContent, 'CopyCSV importer\u25BE', 'a pinned copy follows its chat being renamed');
});

test('preview tabs: a single click opens an italic preview tab that the next click replaces; double-click keeps it', async () => {
  const t = setup();
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'README.md').click();
  await flush();
  let tabs = t.shell.byId.chatTabs.querySelectorAll('.sf-ftab');
  assert.equal(tabs.length, 1);
  assert.ok(tabs[0].classList.contains('preview'), 'italic preview tab');
  assert.ok(tabs[0].classList.contains('on'));
  assert.ok(t.shell.body.classList.contains('sf-file-on'), 'the file shows in the middle');
  assert.equal(t.shell.byId.chatTabs.querySelectorAll('.ws-tab.on').length, 1, 'no chat tab is active while a file shows');
  rowOf(t, 'data').click();
  await flush();
  rowOf(t, 'data/sales-2026.csv').click();
  await flush();
  tabs = t.shell.byId.chatTabs.querySelectorAll('.sf-ftab');
  assert.equal(tabs.length, 1, 'the preview tab was replaced');
  assert.equal(tabs[0].querySelector('.ws-tab-title').textContent, 'sales-2026.csv');
  rowOf(t, 'data/sales-2026.csv').dispatch('dblclick');
  rowOf(t, 'README.md').click();
  await flush();
  tabs = t.shell.byId.chatTabs.querySelectorAll('.sf-ftab');
  assert.equal(tabs.length, 2, 'the kept tab stays, a new preview opens');
  assert.ok(!tabs[0].classList.contains('preview'));
  // the file view: breadcrumb, read only, line numbers, Open in editor visible
  const view = t.shell.body.querySelector('#fileView');
  assert.equal(view.hidden, false);
  assert.equal(view.querySelector('.sf-fv-crumb').querySelector('b').textContent, 'README.md');
  assert.deepEqual(view.querySelectorAll('.fx-no').map((n) => n.textContent), ['1', '2']);
  assert.match(view.querySelector('.fx-pv-foot').textContent, /Read-only/);
  // clicking a chat tab goes back to the chat
  t.shell.byId.chatTabs.querySelectorAll('.ws-tab').find((n) => !n.classList.contains('sf-ftab')).querySelector('.ws-tab-main').click();
  assert.ok(!t.shell.body.classList.contains('sf-file-on'));
});

test('link rule: a path to an existing file in the chat folder links (with :line), missing ones stay text, a repeat links once, nothing becomes an artifact', async () => {
  const t = setup();
  const D2 = t.shell.document;
  const p = D2.createElement('p');
  p.append(
    D2.createTextNode('They read data/sales-2026.csv and scripts/make_charts.py:12, not data/missing.csv or C:/elsewhere/x.py; again data/sales-2026.csv.'),
  );
  const box = D2.createElement('div');
  box.append(p);
  const n = await t.FU.linkPaths(box);
  assert.equal(n, 2);
  const links = box.querySelectorAll('a.fx-path');
  assert.deepEqual(links.map((a) => a.dataset.filePath), ['data/sales-2026.csv', 'scripts/make_charts.py']);
  assert.equal(links[1].dataset.line, '12');
  assert.ok(links[0].querySelector('.fx-pico'), 'file icon');
  assert.ok(links[0].querySelector('code'), 'code font');
  assert.match(box.textContent, /not data\/missing\.csv or C:\/elsewhere\/x\.py; again data\/sales-2026\.csv\./, 'missing, outside and repeat stay text');
  assert.ok(!t.calls.some((c) => /artifacts/.test(c.path)), 'no artifact call');
  // a click opens the file (beside the chat at 1280 px and wider), scrolled to the line; never an artifact
  t.shell.document.dispatch('click', { target: links[1], ctrlKey: false });
  await flush();
  const st = t.FU._state();
  assert.equal(st.beside.tabs.length, 1);
  assert.equal(st.beside.tabs[0].path, 'scripts/make_charts.py');
  assert.equal(st.beside.tabs[0].line, 12);
  assert.ok(t.shell.body.classList.contains('sf-beside-on'));
  assert.equal(t.FU.mode(), 'chats', 'the sidebar never switches modes on its own');
});

test('outside links: a reply path outside the folder that the chat named links (tooltip, read-only tab, image); unnamed ones and a repeat stay as they are', async () => {
  const PNG = 'C:\\Users\\me\\AppData\\Local\\Temp\\shots\\4-deleted.png',
    TXT = '/tmp/notes/log.txt',
    UNC = '\\\\srv\\share\\r.md',
    NOPE = 'C:\\Temp\\secret.png',
    WHERE = 'C:\\Users\\me\\AppData\\Local\\Temp\\shots';
  const t = setup({
    width: 1000,
    outside: {
      [PNG]: { image: true, viewUrl: '/api/live/files/view?x=1', outside: { kind: 'folder', text: WHERE } },
      [TXT]: { outside: { kind: 'folder', text: '/tmp/notes' } },
      [UNC]: { outside: { kind: 'folder', text: '\\\\srv\\share' } },
    },
  });
  const D2 = t.shell.document;
  const p = D2.createElement('p');
  p.append(D2.createTextNode('Shot: ' + PNG + ', log ' + TXT + ', share ' + UNC + ', never named ' + NOPE + ', again ' + TXT + '.'));
  const box = D2.createElement('div');
  box.append(p);
  const n = await t.FU.linkPaths(box);
  assert.equal(n, 3);
  const links = box.querySelectorAll('a.fx-path');
  assert.deepEqual(links.map((a) => a.dataset.abs), [PNG, TXT, UNC]);
  assert.ok(links[0].querySelector('.fx-pico') && links[0].querySelector('code'), 'same look as inside links');
  assert.equal(links[0].title.split('\n')[1], 'Outside this project · ' + WHERE + '. Opens read-only.');
  assert.ok(box.textContent.includes('never named ' + NOPE + ', again ' + TXT + '.'), 'unnamed stays text; the repeat in one paragraph stays text');
  const asked = t.calls.filter((c) => c.path === '/api/live/files/outside');
  assert.deepEqual(asked.map((c) => c.q.path).sort(), [PNG, TXT, UNC, NOPE].sort(), 'each path asked once');
  assert.ok(asked.every((c) => c.q.peek === 1 && c.q.id === 'claude:a1'));
  // a second pass (a redraw) is answered from the cache
  const p2 = D2.createElement('p');
  p2.append(D2.createTextNode('and ' + PNG));
  await t.FU.linkPaths(p2);
  assert.equal(t.calls.filter((c) => c.path === '/api/live/files/outside').length, 4, 'cached');
  assert.equal(p2.querySelectorAll('a.fx-path').length, 1);
  // click: the read-only outside tab
  t.shell.document.dispatch('click', { target: links[0], ctrlKey: false });
  await flush();
  await flush();
  const tab = t.FU._state().tabs.tabs[0];
  assert.equal(tab.scope.root, 'outside');
  assert.equal(tab.path, FS.slash(PNG));
  assert.equal(tab.scope.abs, PNG);
  assert.match(t.shell.body.querySelector('#fileView').querySelector('.sf-fv-from').textContent, /Outside this project/);
  // right-click: Copy path, no Show in Files
  t.shell.document.dispatch('contextmenu', { target: links[1], clientX: 1, clientY: 1 });
  const items = t.shell.body.querySelectorAll('.fx-menu-it').map((x) => x.textContent);
  assert.ok(items.includes('Copy path') && !items.includes('Show in Files'), items.join(','));
});

test('outside links: inline code holding only a path (spaces allowed) links; URLs, relative and ~ paths are not asked about; at most 12 asks per reply', async () => {
  const SP = 'C:\\Users\\me\\My Pictures\\a b.png';
  const t = setup({ outside: { [SP]: { outside: { kind: 'folder', text: 'C:\\Users\\me\\My Pictures' } } } });
  const D2 = t.shell.document;
  const p = D2.createElement('p');
  const code = D2.createElement('code');
  code.append(D2.createTextNode(SP));
  p.append(D2.createTextNode('open '), code, D2.createTextNode(' not https://x.com/a/b.png or ~/a.png or ./z.png or ' + ROOT + '/data/sales-2026.csv'));
  await t.FU.linkPaths(p);
  assert.equal(p.querySelector('a.fx-path').dataset.abs, SP);
  assert.equal(p.querySelectorAll('a.fx-path').length, 2, 'the in-folder file still links');
  assert.deepEqual(t.calls.filter((c) => c.path === '/api/live/files/outside').map((c) => c.q.path), [SP]);
  const many = D2.createElement('p');
  many.append(D2.createTextNode(Array.from({ length: 30 }, (_, i) => '/q/f' + i + '.txt').join(' ')));
  await t.FU.linkPaths(many);
  assert.equal(t.calls.filter((c) => c.path === '/api/live/files/outside' && /^\/q\//.test(c.q.path)).length, 12);
});

test('files-state: absCandidates finds absolute paths only', () => {
  const g = (s) => FS.absCandidates(s).map((x) => x.text + '|' + x.line);
  assert.deepEqual(g('see C:\\a\\b.png:7, \\\\s\\h\\c.md and /x/y/z.log.'), ['C:\\a\\b.png:7|7', '\\\\s\\h\\c.md|0', '/x/y/z.log|0']);
  assert.deepEqual(g('https://h.com/a/b.png ./a/b.png ~/a.png src/a/b.js x/y.txt'), []);
});

test('below 1280 px a clicked path opens as a tab; Ctrl+click asks the editor', async () => {
  const t = setup({ width: 1000 });
  const edits = [];
  t.ctx.AgentEditors = { openFile: (p, l) => edits.push([p, l]), fileEditor: () => ({ name: 'VS Code' }) };
  const D2 = t.shell.document;
  const p = D2.createElement('p');
  p.append(D2.createTextNode('see README.md:3'));
  await t.FU.linkPaths(p);
  const a = p.querySelector('a.fx-path');
  D2.dispatch('click', { target: a, ctrlKey: true });
  assert.deepEqual(edits, [[ROOT + '/README.md', 3]]);
  D2.dispatch('click', { target: a, ctrlKey: false });
  await flush();
  assert.equal(t.FU._state().beside.tabs.length, 0);
  assert.equal(t.FU._state().tabs.tabs[0].path, 'README.md');
  assert.equal(t.FU._state().tabs.tabs[0].preview, false, 'opened from a link: kept, not a preview');
});

test('files-state: badges, link candidates, dedupe and relTo', () => {
  assert.equal(FS.badgeOf({ status: 'U', added: 86, removed: 0 }).text, 'A +86');
  assert.equal(FS.badgeOf({ status: 'M', added: 6, removed: 2 }).text, 'M +6 \u22122');
  assert.equal(FS.badgeOf(null), null);
  const m = FS.changesMap([{ path: 'sub/a.js', status: 'M' }, { path: 'other/b.js', status: 'M' }], 'sub/');
  assert.deepEqual([...m.keys()], ['a.js']);
  const c = FS.pathCandidates('open a/b.py:7 and https://x.com/y/z.html or e.g. this.');
  assert.deepEqual(c.map((x) => [x.path, x.line]).filter((x) => !/^e\.g/.test(x[0])), [['a/b.py', 7]]);
  assert.equal(FS.relTo('C:\\work\\alpha\\x\\y.txt', 'C:\\work\\alpha'), 'x/y.txt');
  assert.equal(FS.relTo('../up.txt', 'C:/work/alpha'), null);
  assert.equal(FS.relTo('D:/other/y.txt', 'C:/work/alpha'), null);
  assert.equal(FS.relTo('.git/config', 'C:/work/alpha'), null);
  assert.equal(FS.dedupe(FS.pathCandidates('a.md then ./a.md then A.md'), 'C:/w').length, 1);
  assert.ok(FS.opensBeside(1280) && !FS.opensBeside(1279));
});

test("⧉ counts any chat of the project: a file another chat registered is marked, and opens in the open chat's viewer", async () => {
  // The open chat (a1) has no artifacts of its own; a2 made bar-charts.html. The Artifacts viewer only knows a1's list.
  const t = setup({ ownList: [], arts: { 'claude:a2': [{ id: 'other1', sourcePath: ROOT + '/outputs/bar-charts.html' }] } });
  t.FU.setMode('files');
  await flush();
  const asked = t.calls.filter((c) => c.path === '/api/live/artifacts').map((c) => c.q.conversationId);
  assert.ok(asked.includes('claude:a1') && asked.includes('claude:a2'), 'every chat of the project is asked');
  assert.ok(!asked.includes('claude:b1'), 'not chats of other projects');
  rowOf(t, 'outputs').click();
  await flush();
  const mark = rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-art');
  assert.ok(mark, 'marked although the open chat did not register it');
  mark.click();
  assert.deepEqual(t.opened, ['other1'], 'opened by id in the current viewer');
  // the file view has the button too
  rowOf(t, 'outputs/bar-charts.html').click();
  await flush();
  const b = t.shell.body.querySelector('#fileView').querySelectorAll('.fx-btn').find((x) => /Open in Artifacts/.test(x.textContent));
  assert.ok(b);
  b.click();
  await flush();
  assert.deepEqual(t.opened, ['other1', 'other1']);
  assert.deepEqual(t.registered, [], 'an existing artifact is never registered again');
});

test('Open in Artifacts shows for every page file; on one no chat registered it registers it in the open chat, then the ⧉ appears', async () => {
  const t = setup({ ownList: [] });
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'outputs').click();
  await flush();
  assert.equal(rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-art'), null, 'not an artifact yet: no marker');
  rowOf(t, 'outputs/bar-charts.html').click();
  await flush();
  const view = t.shell.body.querySelector('#fileView');
  const b = view.querySelectorAll('.fx-btn').find((x) => /Open in Artifacts/.test(x.textContent));
  assert.ok(b, 'shown for an html file');
  b.click();
  await flush();
  await flush();
  assert.deepEqual(t.registered, [ROOT + '/outputs/bar-charts.html'], 'registered in the open chat on click');
  assert.deepEqual(t.registeredIn, ['claude:a1'], 'the open chat works in this folder');
  assert.deepEqual(t.opened, ['new1'], 'and it is shown in the Artifacts tab');
  assert.ok(rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-art'), 'now marked');
  // not for a file that has no page
  rowOf(t, 'README.md').click();
  await flush();
  rowOf(t, 'scripts').click();
  await flush();
  rowOf(t, 'scripts/load_sales.py').click();
  await flush();
  const v2 = t.shell.body.querySelector('#fileView');
  assert.equal(v2.querySelectorAll('.fx-btn').filter((x) => /Open in Artifacts/.test(x.textContent)).length, 0, 'a .py file has no page');
});

const artBtn = (t) => t.shell.body.querySelector('#fileView').querySelectorAll('.fx-btn').find((x) => /Open in Artifacts/.test(x.textContent));
async function openHtml(t) {
  rowOf(t, 'outputs').click();
  await flush();
  rowOf(t, 'outputs/bar-charts.html').click();
  await flush();
  await flush();
}

test("Open in Artifacts from a file tab in another chat's copy registers it in THAT chat and shows it, not in the open chat", async () => {
  // The owner's case: chat a1 is open (main folder); the Files sidebar browses chat w1's copy (⎇ ec360be) and a file of it is a tab.
  const wt = conv('w1', ROOT + '/.claude/worktrees/proto', { projectRoot: ROOT, worktree: { branch: 'ec360be' }, title: 'Prototype' });
  const t = setup({ ownList: [], list: [conv('a1', ROOT), wt] });
  t.FU.setMode('files');
  await flush();
  t.shell.body.querySelector('.fx-scope').click();
  t.shell.body.querySelector('.fx-menu').querySelectorAll('.fx-menu-it').find((b) => /Prototype/.test(b.textContent)).click();
  await flush();
  await openHtml(t);
  assert.ok(t.shell.body.classList.contains('sf-file-on'), 'a file tab is showing, not the chat');
  const b = artBtn(t);
  assert.ok(b && !b.disabled, 'the button works here');
  assert.match(b.title, /"Prototype"/, 'its tooltip names the chat that will keep it');
  b.click();
  await flush();
  await flush();
  assert.deepEqual(t.registered, [ROOT + '/.claude/worktrees/proto/outputs/bar-charts.html']);
  assert.deepEqual(t.registeredIn, ['claude:w1'], "registered in the copy's chat: the open chat's folder does not hold the file");
  assert.deepEqual(t.opened, ['new1'], 'shown in the Artifacts tab');
  assert.equal(t.shell.body.querySelector('.sf-fv-alert'), null, 'no error');
  assert.ok(t.shell.body.classList.contains('sf-file-on'), 'the file tab stays open; the artifact shows in the right column');
});

test('Open in Artifacts with no chat working in the folder is disabled and its tooltip says why', async () => {
  // Only a worktree chat: its copy's files can be registered, the main folder's cannot (no chat works there).
  const wt = conv('w1', ROOT + '/.claude/worktrees/proto', { projectRoot: ROOT, worktree: { branch: 'ec360be' }, title: 'Prototype' });
  const t = setup({ ownList: [], list: [wt] });
  t.FU.setMode('files');
  await flush();
  t.shell.body.querySelector('.fx-scope').click();
  t.shell.body.querySelector('.fx-menu').querySelectorAll('.fx-menu-it').find((b) => /Main folder/.test(b.textContent)).click();
  await flush();
  await openHtml(t);
  const b = artBtn(t);
  assert.ok(b, 'still shown, so it is clear the feature exists');
  assert.equal(b.disabled, true);
  assert.match(b.title, /No chat works in this folder/);
  assert.deepEqual(t.registered, []);
});

test('a failed Open in Artifacts shows an alert in the file view (the page error line is hidden while a file shows); × dismisses it', async () => {
  const t = setup({ ownList: [], registerFail: 'That file does not exist.' });
  t.FU.setMode('files');
  await flush();
  await openHtml(t);
  artBtn(t).click();
  await flush();
  await flush();
  const alert = t.shell.body.querySelector('#fileView').querySelector('.sf-fv-alert');
  assert.ok(alert, 'a visible notice, never silence');
  assert.equal(alert.getAttribute('role'), 'alert');
  assert.match(alert.textContent, /Could not open in Artifacts: That file does not exist\./);
  alert.querySelector('.sf-fv-alert-x').click();
  assert.equal(t.shell.body.querySelector('#fileView').querySelector('.sf-fv-alert'), null);
});

test("an error notice raised while a file tab shows is visible: files.css's file-on rule spares the page's error and notice lines", async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { cssRules, declarationsFor } = require('./css_rules.js');
  const rules = cssRules(fs.readFileSync(path.join(__dirname, '../app/page/files.css'), 'utf8'));
  // Every "body.sf-file-on main > :not(#a):not(#b)…" rule that hides: the ids it spares.
  const hiders = rules
    .filter((r) => r.context === '' && /^body\.sf-file-on main > :not\(/.test(r.selector) && /^none/.test(r.declarations.display || ''))
    .map((r) => [...r.selector.matchAll(/:not\(#([\w-]+)\)/g)].map((m) => m[1]));
  assert.ok(hiders.length, 'the rule that swaps the chat for the file is there');
  const hiddenByCss = (el, body) =>
    body.classList.contains('sf-file-on') && el.parentNode && el.parentNode.tagName === 'MAIN' && hiders.some((ids) => !ids.includes(el.id));
  const visible = (el, body) => !el.hidden && !hiddenByCss(el, body);

  const t = setup({ openFails: true, arts: { 'claude:a1': [] } });
  const main = t.shell.body.querySelector('main');
  // the page's lines, as chat.html has them: direct children of <main>
  const mk = (id) => {
    const n = t.shell.make('div', id, main);
    n.hidden = true;
    return n;
  };
  const error = mk('error');
  mk('studioNotice');
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'outputs').click();
  await flush();
  rowOf(t, 'outputs/bar-charts.html').click();
  await flush();
  assert.ok(t.shell.body.classList.contains('sf-file-on'), 'a file tab is showing');
  assert.ok(hiddenByCss(t.shell.byId.messages, t.shell.body), 'the chat is hidden behind the file');
  // the ⧉ marker in the tree: its viewer refuses, which raises the page notice (no file-view alert on this path)
  rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-art').click();
  await flush();
  await flush();
  assert.match(error.textContent, /Could not open in Artifacts/);
  assert.ok(visible(error, t.shell.body), 'the error line shows over the file view');
  for (const id of ['studioNotice']) assert.ok(!hiddenByCss(t.shell.byId[id], t.shell.body), id + ' is spared too');
  assert.equal(declarationsFor(rules, 'body.sf-file-on main > #fileView').order, '1', 'the file view sits under the notices');
});

// ---- write / edit rows: the open-file icon and the clickable path ----------------------------------------------------------
const writeRow = (id, path, o) => ({
  role: 'tool',
  uid: id,
  call: Object.assign({ id, name: 'Write', input: { file_path: path, content: 'x = 1\n' }, result: { text: 'File written' } }, o || {}),
});
const editRow = (id, path) => ({
  role: 'tool',
  uid: id,
  call: { id, name: 'Edit', input: { file_path: path, old_string: 'a', new_string: 'b' }, result: { text: 'Edited' } },
});
const readRow = (id, path) => ({ role: 'tool', uid: id, call: { id, name: 'Read', input: { file_path: path }, result: { text: 'a' } } });
// A tool row the way chat.js draws it, inside `box` (#messages, #submessages or a split pane's .mirror-msgs).
async function drawRow(t, row, box) {
  const TV = t.ctx.ToolViews;
  const line = TV.line(row, () => (row.raw ? TV.render(row.raw) : TV.renderCall(row.call)));
  box.append(line);
  await flush();
  await flush();
  return line;
}
const actsOf = (line) => line.children.find((c) => c.classList.contains('tool-acts'));
const fileBtn = (line) => line.querySelector('.tool-file');
const withEditor = (t, edits) => {
  t.ctx.AgentEditors = {
    canOpenFile: () => true,
    fileTip: (l) => 'Open in VS Code' + (l ? ' at line ' + l : ''),
    fileEditor: () => ({ name: 'VS Code' }),
    openFile: (p, l) => edits.push([p, l]),
  };
};
const expand = (line) => line.querySelector('.tool-toggle').dispatch('click');

test('a write row in the main chat gets a visible open-file icon (tooltip, "Open <name>"), beside "editor ↗"; it opens the file view', async () => {
  const t = setup();
  const edits = [];
  withEditor(t, edits);
  const messages = t.shell.make('div', 'messages');
  const line = await drawRow(t, writeRow('w1', ROOT + '/scripts/make_charts.py'), messages);
  const b = fileBtn(line);
  assert.ok(b, 'the icon button is there');
  assert.equal(b.hidden, false, 'visible, not hover-only');
  assert.equal(b.getAttribute('aria-label'), 'Open make_charts.py');
  assert.match(b.title, /^Open make_charts\.py\n/);
  assert.ok(b.querySelector('.tool-file-ico'), 'an icon');
  // the editor button stays and says what it does; exactly one of each, file icon first
  const acts = actsOf(line);
  assert.deepEqual(acts.children.map((c) => c.className), ['tool-file', 'tool-open']);
  const ed = acts.querySelector('.tool-open');
  assert.equal(ed.textContent, 'editor ↗');
  assert.equal(ed.getAttribute('aria-label'), 'Open in VS Code');
  assert.equal(line.querySelectorAll('.art-preview').length, 0, 'no "Show file" button');
  // Tab order: the actions come before the opened detail
  assert.equal(line.children.at(-1).className.split(' ')[0], 'tool-detail');
  // a click opens the file (beside the chat at 1400 px); the row does not expand
  b.dispatch('click');
  await flush();
  assert.equal(t.FU._state().beside.tabs[0].path, 'scripts/make_charts.py');
  assert.doesNotMatch(line.className, /\bopen\b/);
  assert.deepEqual(edits, [], 'the icon never opens the editor');
  ed.dispatch('click');
  assert.deepEqual(edits, [[ROOT + '/scripts/make_charts.py', null]], '"editor ↗" opens the editor');
});

test('an edit row gets the icon too; read rows and failed writes do not', async () => {
  const t = setup({ width: 1000 });
  const box = t.shell.make('div', 'messages');
  const edit = await drawRow(t, editRow('e1', ROOT + '/scripts/load_sales.py'), box);
  assert.equal(fileBtn(edit).getAttribute('aria-label'), 'Open load_sales.py');
  fileBtn(edit).dispatch('click');
  await flush();
  assert.equal(t.FU._state().tabs.tabs[0].path, 'scripts/load_sales.py', 'below 1280 px: a tab');
  const read = await drawRow(t, readRow('r1', ROOT + '/README.md'), box);
  assert.equal(fileBtn(read), null, 'a read row has no open-file icon');
  const failed = await drawRow(t, writeRow('w2', ROOT + '/README.md', { result: { text: 'Error: denied', isError: true } }), box);
  assert.equal(fileBtn(failed), null, 'a failed write has none');
});

test('the path in an expanded write detail is a file link: click opens it, Ctrl+click opens the editor, right-click gives the link menu', async () => {
  const t = setup();
  const edits = [];
  withEditor(t, edits);
  const box = t.shell.make('div', 'messages');
  const line = await drawRow(t, writeRow('w3', ROOT + '/scripts/make_charts.py'), box);
  expand(line);
  const a = line.querySelector('.tool-detail').querySelector('a.fx-path');
  assert.ok(a, 'the path box became a link');
  assert.equal(a.dataset.filePath, 'scripts/make_charts.py');
  assert.ok(a.querySelector('.fx-pico'), 'file icon');
  assert.ok(a.querySelector('code').classList.contains('tool-path-text'), 'still the code box');
  t.shell.document.dispatch('click', { target: a, ctrlKey: true });
  assert.deepEqual(edits, [[ROOT + '/scripts/make_charts.py', 0]]);
  t.shell.document.dispatch('click', { target: a, ctrlKey: false });
  await flush();
  assert.equal(t.FU._state().beside.tabs[0].path, 'scripts/make_charts.py');
  t.shell.document.dispatch('contextmenu', { target: a, clientX: 20, clientY: 30 });
  const items = t.shell.body.querySelectorAll('.fx-menu-it').map((x) => x.textContent);
  assert.deepEqual(items.slice(0, 3), ['Open to the side', 'Show in Files', 'Copy path']);
  // a row already open when the check finishes is linked too
  const t2 = setup();
  const box2 = t2.shell.make('div', 'messages');
  const TV = t2.ctx.ToolViews;
  const row = writeRow('w4', ROOT + '/README.md');
  const l2 = TV.line(row, () => TV.renderCall(row.call));
  box2.append(l2);
  expand(l2);
  await flush();
  await flush();
  assert.ok(l2.querySelector('.tool-detail').querySelector('a.fx-path'));
});

test('a missing file or one outside the folder the chat never named: plain path, no open-file icon', async () => {
  const t = setup();
  const box = t.shell.make('div', 'messages');
  for (const p of [ROOT + '/data/missing.csv', 'C:/elsewhere/x.py']) {
    const line = await drawRow(t, writeRow('m-' + p, p), box);
    assert.equal(fileBtn(line), null, p);
    expand(line);
    assert.equal(line.querySelector('.tool-detail').querySelector('a.fx-path'), null, p);
    assert.equal(line.querySelector('code.tool-path-text').textContent, p);
  }
  const asked = t.calls.filter((c) => c.path === '/api/live/files/outside');
  assert.deepEqual(asked.map((c) => c.q.path), ['C:/elsewhere/x.py'], 'only the outside path is asked about, by the chat');
  assert.equal(asked[0].q.id, 'claude:a1');
});

test('outside the folder but named by the chat (a discovered chat): icon and link open it read only, labelled "Outside this project"', async () => {
  const OUT = 'C:/Users/me/AIB-keeper-terms/work/deno/keeper_terminal_test.ts';
  const t = setup({
    width: 1000,
    outside: { [OUT]: { outside: { kind: 'worktree', branch: 'keeper-terms', repo: 'AIB', text: '⎇ keeper-terms · git worktree of AIB' } } },
  });
  const box = t.shell.make('div', 'submessages'); // the subagent history view
  const line = await drawRow(t, writeRow('o1', OUT), box);
  const asked = t.calls.find((c) => c.path === '/api/live/files/outside');
  assert.equal(asked.q.id, 'claude:a1', 'a discovered chat is named by provider:session');
  assert.equal(asked.q.peek, 1);
  const b = fileBtn(line);
  assert.equal(b.getAttribute('aria-label'), 'Open keeper_terminal_test.ts');
  assert.match(b.title, /Outside this project · ⎇ keeper-terms · git worktree of AIB, read only/);
  b.dispatch('click');
  await flush();
  await flush();
  const tab = t.FU._state().tabs.tabs[0];
  assert.equal(tab.scope.root, 'outside');
  assert.equal(tab.path, OUT);
  const ftab = t.shell.byId.chatTabs.querySelectorAll('.sf-ftab')[0];
  assert.match(ftab.querySelector('.ws-tab-main').title, /Outside this project · ⎇ keeper-terms · git worktree of AIB/);
  const view = t.shell.body.querySelector('#fileView');
  const chip = view.querySelector('.sf-fv-from');
  assert.equal(chip.textContent, 'Outside this project· ⎇ keeper-terms · git worktree of AIB');
  assert.equal(view.querySelector('.fx-chg'), null, 'no change badge');
  assert.match(view.querySelector('.fx-pv-foot').textContent, /Read-only/);
  assert.ok(t.calls.some((c) => c.path === '/api/live/files/outside' && !c.q.peek), 'read through the outside route');
  assert.ok(!t.calls.some((c) => c.path === '/api/live/changes/file'), 'no Changes jump');
  // the path in the detail links the same way; its menu has no "Show in Files"
  expand(line);
  const a = line.querySelector('.tool-detail').querySelector('a.fx-path');
  assert.ok(a);
  t.shell.document.dispatch('contextmenu', { target: a, clientX: 1, clientY: 1 });
  const items = t.shell.body.querySelectorAll('.fx-menu-it').map((x) => x.textContent);
  assert.ok(!items.includes('Show in Files'), items.join(','));
});

test('folder label variants: worktree, ordinary repo, plain folder', async () => {
  const P = { wt: 'C:/x/wt/a.ts', repo: 'C:/x/repo/b.ts', plain: 'C:/x/plain/c.ts' };
  const t = setup({
    width: 1000,
    outside: {
      [P.wt]: { outside: { kind: 'worktree', text: '⎇ feat · git worktree of AIB' } },
      [P.repo]: { outside: { kind: 'repo', text: '⎇ main' } },
      [P.plain]: { outside: { kind: 'folder', text: 'C:\\x\\plain' } },
    },
  });
  const box = t.shell.make('div', 'messages');
  const want = {
    wt: 'Outside this project · ⎇ feat · git worktree of AIB',
    repo: 'Outside this project · ⎇ main',
    plain: 'Outside this project · C:\\x\\plain',
  };
  for (const k of Object.keys(P)) {
    const line = await drawRow(t, writeRow('l-' + k, P[k]), box);
    fileBtn(line).dispatch('click');
    await flush();
    await flush();
    const chip = t.shell.body.querySelector('#fileView').querySelector('.sf-fv-from');
    assert.equal(chip.textContent.replace('project·', 'project ·'), want[k], k);
    assert.ok(chip.title.startsWith(want[k]), k);
  }
});

test("split panes: a row in another pane is checked against that pane's chat", async () => {
  // b1's folder is C:/work/beta: a file in alpha is outside it, so the outside route is asked with b1's id.
  const t = setup({ outside: { [ROOT + '/README.md']: { outside: { kind: 'folder', text: ROOT } } } });
  const pane = t.shell.make('div');
  pane.className = 'mirror-msgs';
  pane.dataset.mirror = 'claude:b1';
  const line = await drawRow(t, writeRow('s1', ROOT + '/README.md'), pane);
  const asked = t.calls.filter((c) => c.path === '/api/live/files/outside');
  assert.deepEqual(asked.map((c) => c.q.id), ['claude:b1']);
  assert.equal(fileBtn(line).getAttribute('aria-label'), 'Open README.md');
});

test('no duplicate actions: one open-file icon however often the row is checked, and "Show file" is gone from artifacts-ui', async () => {
  const t = setup();
  const box = t.shell.make('div', 'messages');
  const line = await drawRow(t, writeRow('d1', ROOT + '/README.md'), box);
  await t.FU.toolFile(line, ROOT + '/README.md');
  assert.equal(line.querySelectorAll('.tool-file').length, 1);
  expand(line);
  await t.FU.toolFile(line, ROOT + '/README.md');
  assert.equal(line.querySelector('.tool-detail').querySelectorAll('a.fx-path').length, 1, 'the path is linked once');
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../app/page/artifacts-ui.js'), 'utf8');
  assert.ok(!/Show file|art-preview/.test(src), 'the old "Show file" button (same action as the icon) is removed');
});

// ---- open folders are remembered (beta.8) ------------------------------------------------------------------------------------
const reloaded = (t, o) => setup(Object.assign({ store: Object.fromEntries(t.shell.localStorage._data) }, o || {}));
const listed = (t) => t.calls.filter((c) => c.path === '/api/live/files/list').map((c) => c.q.dir);

test('open folders survive a reload and are listed again like a normal open', async () => {
  const t = setup();
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'scripts').click();
  rowOf(t, 'data').click();
  await flush();
  const t2 = reloaded(t);
  t2.FU.setMode('files');
  await flush();
  await flush();
  assert.deepEqual(listed(t2).sort(), ['', 'data', 'scripts']);
  assert.ok(rowOf(t2, 'scripts/load_sales.py') && rowOf(t2, 'data/sales-2026.csv'));
  rowOf(t2, 'data').click(); // closing is remembered too
  await flush();
  const t3 = reloaded(t2);
  t3.FU.setMode('files');
  await flush();
  await flush();
  assert.deepEqual(listed(t3).sort(), ['', 'scripts']);
});

test('open folders are per tree: the chat own copy and the main folder keep separate sets', async () => {
  const wt = conv('a3', ROOT + '/.claude/worktrees/csv', { projectRoot: ROOT, worktree: { branch: 'codex/importer' }, title: 'Clean up CSV' });
  const t = setup({ list: [wt, conv('a1', ROOT)] });
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'scripts').click();
  await flush();
  const saved = JSON.parse(t.shell.localStorage.getItem('aib-files-open-v1'));
  assert.equal(Object.keys(saved).length, 1);
  const other = reloaded(t, { list: [conv('a1', ROOT), conv('a9', ROOT)] });
  other.FU.setMode('files');
  await flush();
  assert.deepEqual(listed(other), [''], 'a different tree starts closed');
});

test('a remembered folder that no longer exists is dropped quietly', async () => {
  const t = setup();
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'scripts').click();
  rowOf(t, 'data').click();
  await flush();
  const listing = Object.assign({}, LISTING);
  delete listing.data;
  const t2 = reloaded(t, { listing });
  t2.FU.setMode('files');
  await flush();
  await flush();
  assert.ok(rowOf(t2, 'scripts/load_sales.py'));
  assert.ok(!t2.shell.body.querySelector('.fx-error'), 'no error row');
  const saved = Object.values(JSON.parse(t2.shell.localStorage.getItem('aib-files-open-v1')))[0];
  assert.deepEqual(saved, ['scripts']);
});

test('the remembered set is capped at 200 paths per tree, oldest dropped', async () => {
  const t = setup();
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'scripts').click();
  await flush();
  const key = Object.keys(JSON.parse(t.shell.localStorage.getItem('aib-files-open-v1')))[0];
  const paths = Array.from({ length: 230 }, (_, i) => 'd' + i);
  t.shell.localStorage.setItem('aib-files-open-v1', JSON.stringify({ [key]: paths }));
  const listing = Object.assign({}, LISTING);
  for (const p of paths) listing[p] = [];
  const t2 = reloaded(t, { listing });
  t2.FU.setMode('files');
  await flush();
  await flush();
  rowOf(t2, 'scripts').click();
  await flush();
  const got = JSON.parse(t2.shell.localStorage.getItem('aib-files-open-v1'))[key];
  assert.equal(got.length, 200, 'capped');
  assert.ok(got.includes('scripts') && !got.includes('d0'), 'the newest is kept, the oldest dropped');
});

test('aib-docs open state is remembered too', async () => {
  const listing = Object.assign({}, LISTING, { '': LISTING[''].concat(entry('aib-docs', { dir: true })), 'aib-docs': [entry('aib-docs/notes', { dir: true })] });
  const t = setup({ listing });
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'aib-docs').click();
  await flush();
  const t2 = reloaded(t, { listing });
  t2.FU.setMode('files');
  await flush();
  await flush();
  assert.ok(listed(t2).includes('aib-docs'), 'listed again on restore');
  assert.ok(rowOf(t2, 'aib-docs/notes') || rowOf(t2, 'aib-docs'), 'row present');
  assert.equal(JSON.parse(t2.shell.localStorage.getItem('aib-files-open-v1')) && Object.values(JSON.parse(t2.shell.localStorage.getItem('aib-files-open-v1')))[0].includes('aib-docs'), true);
});

test('⧉ stays on an archived artifact and goes from a deleted one (Recently deleted), even when an older list still has it live', async () => {
  const src = ROOT + '/outputs/bar-charts.html';
  // the Artifacts panel holds the deleted one; another chat's cached list (read before the Delete) still has it live
  const t = setup({ ownList: [{ id: 'art1', sourcePath: src, deletedAt: 9 }], arts: { 'claude:a2': [{ id: 'art1', sourcePath: src }] } });
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'outputs').click();
  await flush();
  assert.equal(rowOf(t, 'outputs/bar-charts.html').querySelector('.fx-art'), null, 'deleted: no marker');
  const a = setup({ ownList: [{ id: 'art1', sourcePath: src, archivedAt: 9 }] });
  a.FU.setMode('files');
  await flush();
  rowOf(a, 'outputs').click();
  await flush();
  assert.ok(rowOf(a, 'outputs/bar-charts.html').querySelector('.fx-art'), 'archived: still an artifact');
});

// ---- local-only folders (owner decisions 1a, 3, 4a) ---------------------------------------------------------------------------
const LOCAL = { main: 'C:\\work\\alpha', entries: ['aib-shared'], defaultState: 'on', sig: '1:1' };
const LOCAL_LISTING = Object.assign({}, LISTING, {
  '': LISTING[''].concat([entry('aib-shared', { dir: true, local: true, from: 'main', noExclude: 'already' })]).concat([
    entry('notes.md', { status: 'U' }),
    entry('README2.md', { noExclude: 'tracked' }),
  ]),
  'aib-shared': [entry('aib-shared/designs', { dir: true, local: true, from: 'main' }), entry('aib-shared/TASKS.md', { local: true, from: 'main' })],
  'aib-shared/designs': [entry('aib-shared/designs/x.html', { local: true, from: 'main' })],
});

test('files-state: local rows are never dim and open without Show ignored, at any depth; no stray row any more; flat rows', () => {
  const cache = {
    '': [entry('node_modules', { dir: true, ignored: true }), entry('aib-shared', { dir: true, local: true, strays: 2 })],
    'aib-shared': [entry('aib-shared/designs', { dir: true, local: true })],
  };
  const out = FS.treeRows(cache, new Set(['aib-shared', 'node_modules', 'aib-shared/designs']), { showIgnored: false, localNote: 'note' });
  const by = Object.fromEntries(out.map((r) => [r.path, r]));
  assert.equal(out[0].kind, 'localnote');
  assert.equal(out[0].text, 'note');
  assert.equal(by['node_modules'].canOpen, true, 'ignored folders open too (owner)');
  assert.equal(by['node_modules'].ignored, true);
  assert.equal(by['aib-shared'].canOpen, true);
  assert.equal(by['aib-shared'].open, true);
  assert.equal(by['aib-shared'].ignored, false);
  assert.equal(by['aib-shared'].local, true);
  assert.equal(by['aib-shared/!stray'], undefined, 'aib-shared/ is one folder (a link in a copy): nothing to warn about');
  assert.equal(by['aib-shared/designs'].canOpen, true, 'a sub-folder opens too');
  const flat = FS.flatRows(['aib-shared/TASKS.md', 'README.md'], { localOnly: LOCAL });
  assert.deepEqual(flat.map((r) => r.local), [true, false]);
  assert.equal(FS.isLocalRel(LOCAL, 'AIB-Shared/x.md'), true, 'Windows paths compare case-insensitively');
  assert.equal(FS.isLocalRel({ main: '/home/u/p', entries: ['aib-shared'] }, 'AIB-Shared/x.md'), false);
  assert.equal(FS.localNote({ defaultState: 'tracked' }), "aib-shared/ is committed in this project, so AIB doesn't keep it local only.");
  assert.equal(FS.localNote(LOCAL), '');
});

test('files-state: a WSL project\'s local-only part (main = its Linux main folder): Linux tooltip path, case-sensitive, Linux paths link', () => {
  const WSL = { main: '/home/u/app', entries: ['aib-shared'], defaultState: 'on' };
  assert.equal(
    FS.localTip({ name: 'x.png', path: 'aib-shared/review/x.png', kind: 'file' }, WSL),
    'x.png\nLocal only: never committed (listed in .git/info/exclude).\nThe same file in every chat: /home/u/app/aib-shared/review/x.png',
  );
  assert.equal(FS.isLocalRel(WSL, 'aib-shared/review/x.png'), true);
  assert.equal(FS.isLocalRel(WSL, 'AIB-Shared/review/x.png'), false, 'Linux paths compare case-sensitively');
  assert.equal(FS.localRel('/home/u/app/aib-shared/review/x.png', WSL), 'aib-shared/review/x.png', "the agent's full path links from a chat copy");
  assert.equal(FS.localRel('/home/u/app/src/a.ts', WSL), null);
  assert.equal(FS.excludeItem({ path: 'game/review', kind: 'dir' }, { root: 'chat', branch: 'studio/chat-1' }).disabled, false, 'Git exclude is offered');
});

test('files-state: the tooltip names the real path; Git exclude is greyed with its reason; full paths into aib-shared/ link from a copy', () => {
  assert.equal(
    FS.localTip({ name: 'aib-shared', path: 'aib-shared', kind: 'dir' }, LOCAL),
    'aib-shared\nLocal only: never committed (listed in .git/info/exclude).\nThe same folder in every chat: C:\\work\\alpha\\aib-shared',
  );
  assert.ok(FS.localTip({ name: 'TASKS.md', path: 'aib-shared/TASKS.md', kind: 'file' }, LOCAL).endsWith('file in every chat: C:\\work\\alpha\\aib-shared\\TASKS.md'));
  const copy = { root: 'chat', branch: 'studio/chat-1' };
  assert.deepEqual(FS.excludeItem({ path: 'notes.md', kind: 'file' }, { root: 'main' }), {
    text: 'Git exclude',
    disabled: false,
    sub: 'Never committed; shown in every chat',
  });
  assert.equal(FS.excludeItem({ path: 'notes.md', kind: 'file' }, copy).sub, 'Moves it to the main folder, never committed');
  assert.equal(FS.excludeItem({ path: 'README.md', noExclude: 'tracked' }).sub, "Git tracks this, so it can't be excluded");
  assert.equal(FS.excludeItem({ path: 'aib-shared', local: true }).sub, 'Already local only');
  assert.equal(FS.excludeItem({ path: 'aib-docs', docsFolder: true }).sub, 'Docs are committed');
  assert.equal(FS.excludeItem({ path: 'x', noExclude: 'no_git' }).sub, 'Not a git project');
  assert.equal(FS.excludeItem({ path: 'README.md', noExclude: 'tracked' }).disabled, true);
  assert.equal(FS.localRel('C:\\work\\alpha\\aib-shared\\TASKS.md', LOCAL), 'aib-shared/TASKS.md');
  assert.equal(FS.localRel('C:\\work\\alpha\\README.md', LOCAL), null, 'only local-only paths of main');
  const d = FS.dedupe([{ path: 'C:\\work\\alpha\\aib-shared\\TASKS.md', at: 0, len: 10 }], 'C:/wt/chat-1', LOCAL);
  assert.deepEqual(d.map((x) => x.rel), ['aib-shared/TASKS.md']);
});

test('Files: aib-shared has its own blue icon (no dot), the "local only" pill and the real-path tooltip; it opens without Show ignored', async () => {
  const t = setup({ listing: LOCAL_LISTING, localOnly: LOCAL });
  t.FU.setMode('files');
  await flush();
  const p = rowOf(t, 'aib-shared');
  assert.ok(p.classList.contains('local'));
  assert.ok(!p.classList.contains('ignored'));
  assert.ok(p.querySelector('.fx-sharedico'), 'its own stacked-folders icon (owner pick C)');
  assert.equal(p.querySelector('.fx-localdot'), null, 'the blue icon replaces the dot');
  assert.equal(p.querySelector('.fx-local').textContent, 'local only');
  assert.ok(p.title.includes('The same folder in every chat: C:\\work\\alpha\\aib-shared'), p.title);
  p.click();
  await flush();
  assert.ok(t.calls.some((c) => c.path === '/api/live/files/list' && c.q.dir === 'aib-shared'), 'listed without Show ignored');
  const tasks = rowOf(t, 'aib-shared/TASKS.md');
  assert.ok(tasks.classList.contains('local'));
  assert.equal(tasks.querySelector('.fx-local'), null, 'the pill only on the entry itself');
});

test('Files: right-click a file or folder -> Git exclude (greyed with its reason when it cannot); applied at once with a 10 s Undo in the foot', async () => {
  const t = setup({ listing: LOCAL_LISTING, localOnly: LOCAL, post: async (path, body) => (body.action === 'add' ? { ok: true, undo: 'tok1', path: body.path } : { ok: true }) });
  t.FU.setMode('files');
  await flush();
  const menuOf = (path) => {
    t.shell.document.body.querySelectorAll('.fx-menu').forEach((m) => m.remove());
    rowOf(t, path).dispatch('contextmenu', { clientX: 10, clientY: 20 });
    return t.shell.body.querySelector('.fx-menu');
  };
  // a tracked file: the item is there, greyed, with the reason
  let m = menuOf('README2.md');
  let it = m.querySelector('.fx-menu-excl');
  assert.equal(it.disabled, true);
  assert.equal(it.querySelector('.sub').textContent, "Git tracks this, so it can't be excluded");
  // a folder: New doc and Git exclude
  m = menuOf('outputs');
  assert.deepEqual(m.querySelectorAll('button').map((b) => b.querySelector('.fx-menu-t') ? b.querySelector('.fx-menu-t').textContent : b.textContent), ['New doc', 'Git exclude']);
  // the local folder itself: already local only
  assert.equal(menuOf('aib-shared').querySelector('.fx-menu-excl').querySelector('.sub').textContent, 'Already local only');
  // a file: applied at once
  m = menuOf('notes.md');
  it = m.querySelector('.fx-menu-excl');
  assert.equal(it.disabled, false);
  it.click();
  await flush();
  await flush();
  assert.deepEqual(t.posts[0], { path: 'files/exclude', body: { id: 'claude:a1', root: 'main', path: 'notes.md', action: 'add' } });
  const foot = t.shell.body.querySelector('.fx-foot-t');
  assert.equal(foot.textContent, 'Excluded notes.md');
  const undo = t.shell.body.querySelector('.fx-foot-undo');
  assert.equal(undo.hidden, false);
  assert.equal(undo.textContent, 'Undo');
  assert.ok(t.calls.filter((c) => c.path === '/api/live/files/list' && c.q.dir === '').length >= 2, 'the folder is listed again');
  undo.click();
  await flush();
  assert.deepEqual(t.posts[1], { path: 'files/exclude', body: { id: 'claude:a1', root: 'main', action: 'undo', undo: 'tok1' } });
  assert.equal(t.shell.body.querySelector('.fx-foot-undo').hidden, true);
  // the Undo goes after 10 s
  it = menuOf('notes.md').querySelector('.fx-menu-excl');
  it.click();
  await flush();
  await flush();
  assert.equal(t.shell.body.querySelector('.fx-foot-undo').hidden, false);
  t.ctx.runTimers();
  assert.equal(t.shell.body.querySelector('.fx-foot-undo').hidden, true);
  assert.notEqual(t.shell.body.querySelector('.fx-foot-t').textContent, 'Excluded notes.md');
});

test('Files: a refusal from the server is said in the foot, no Undo', async () => {
  const t = setup({
    listing: LOCAL_LISTING,
    localOnly: LOCAL,
    post: async () => {
      throw Object.assign(new Error("Git tracks this, so it can't be excluded"), { code: 'tracked' });
    },
  });
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'notes.md').dispatch('contextmenu', { clientX: 1, clientY: 1 });
  t.shell.body.querySelector('.fx-menu-excl').click();
  await flush();
  await flush();
  assert.equal(t.shell.body.querySelector('.fx-foot-t').textContent, "Git tracks this, so it can't be excluded");
  assert.ok(t.shell.body.querySelector('.fx-foot-t').classList.contains('fx-foot-err'));
  assert.equal(t.shell.body.querySelector('.fx-foot-undo').hidden, true);
});

test('Files: no stray row or move button (an old reply with strays shows nothing extra); a tracked aib-shared/ gets the note', async () => {
  const listing = Object.assign({}, LOCAL_LISTING, { '': [entry('aib-shared', { dir: true, local: true, strays: 1 })] });
  const t = setup({ listing, localOnly: LOCAL });
  t.FU.setMode('files');
  await flush();
  assert.equal(t.shell.body.querySelector('.fx-stray'), null);
  assert.ok(rowOf(t, 'aib-shared'), 'the folder row itself');
  const t2 = setup({ listing: LISTING, localOnly: { main: 'C:\\work\\alpha', entries: [], defaultState: 'tracked' } });
  t2.FU.setMode('files');
  await flush();
  assert.equal(t2.shell.body.querySelector('.fx-localnote').textContent, "aib-shared/ is committed in this project, so AIB doesn't keep it local only.");
});

test('Files: on window focus the local-only folders are listed again (another chat wrote there)', async () => {
  const listing = JSON.parse(JSON.stringify(LOCAL_LISTING));
  const t = setup({ listing, localOnly: LOCAL });
  t.FU.setMode('files');
  await flush();
  rowOf(t, 'aib-shared').click();
  await flush();
  assert.equal(rowOf(t, 'aib-shared/new.md'), undefined);
  listing['aib-shared'] = listing['aib-shared'].concat([entry('aib-shared/new.md', { local: true, from: 'main' })]); // a fresh reply
  for (const f of t.ctx.listeners.focus || []) f({});
  await flush();
  await flush();
  await flush();
  assert.ok(rowOf(t, 'aib-shared/new.md'), 'the new file shows with no click');
});

// ---- path links to artifacts and page files (owner: a linked file that is already an artifact opens that artifact) ---------------
const linkTo = async (t, text) => {
  const D2 = t.shell.document,
    p = D2.createElement('p');
  p.append(D2.createTextNode(text));
  await t.FU.linkPaths(p);
  return p.querySelector('a.fx-path');
};
const settle = async () => {
  for (let i = 0; i < 6; i++) await flush();
};
const segPressed = (t) =>
  t.shell.body
    .querySelector('#fileView')
    .querySelector('.fx-seg')
    .querySelectorAll('button')
    .find((b) => b.getAttribute('aria-pressed') === 'true').textContent;

test("path link: a file that is the open chat's artifact opens that artifact in the Artifacts tab, not the file view", async () => {
  const t = setup({ width: 1000 });
  const a = await linkTo(t, 'Open outputs/bar-charts.html to see it.');
  assert.ok(a, 'linked');
  t.shell.document.dispatch('click', { target: a, ctrlKey: false });
  await settle();
  assert.deepEqual(t.opened, ['art1'], 'the artifact opened by id');
  assert.equal(t.FU._state().tabs.tabs.length, 0, 'no file tab');
  assert.equal(t.FU._state().beside.tabs.length, 0, 'nothing beside');
  assert.deepEqual(t.registered, [], 'never registers');
});

test("path link: another chat's artifact of the file opens too, matched by source path whatever the case and slashes", async () => {
  const winPath = ROOT.toUpperCase().split('/').join('\\') + '\\OUTPUTS\\Bar-Charts.html';
  const t = setup({ width: 1000, ownList: [], arts: { 'claude:a2': [{ id: 'other1', sourcePath: winPath, updatedAt: 5 }] } });
  const a = await linkTo(t, 'See outputs/bar-charts.html');
  t.shell.document.dispatch('click', { target: a, ctrlKey: false });
  await settle();
  assert.deepEqual(t.opened, ['other1']);
  assert.equal(t.FU._state().tabs.tabs.length, 0);
});

test('path link (WSL): a file published by path from a distro opens its artifact, matched by the wsl:// ref (Linux case kept); another file or case does not', async () => {
  const REF = 'wsl://ubuntu/home/u/app';
  const mk = (wslSource) => ({ list: [conv('a1', REF), conv('a2', REF)], width: 1000, ownList: [{ id: 'wslart', sourcePath: null, wslSource, conversationId: 'claude:a1', updatedAt: 3 }] });
  const t = setup(mk(REF + '/outputs/bar-charts.html'));
  const a = await linkTo(t, 'See outputs/bar-charts.html');
  t.shell.document.dispatch('click', { target: a, ctrlKey: false });
  await settle();
  assert.deepEqual(t.opened, ['wslart'], 'the artifact opened, not the plain file');
  assert.equal(t.FU._state().tabs.tabs.length, 0, 'no file tab');
  const other = setup(mk(REF + '/outputs/Bar-Charts.html'));
  const b = await linkTo(other, 'See outputs/bar-charts.html');
  other.shell.document.dispatch('click', { target: b, ctrlKey: false });
  await settle();
  assert.deepEqual(other.opened, [], 'Linux paths are case-sensitive: a different case is another file');
});

test("path link: the open chat's artifact wins over another chat's for the same file; a deleted one never counts", async () => {
  const src = ROOT + '/outputs/bar-charts.html';
  const t = setup({
    width: 1000,
    ownList: [{ id: 'gone', sourcePath: src, deletedAt: 9 }],
    arts: { 'claude:a2': [{ id: 'other1', sourcePath: src, updatedAt: 5 }] },
  });
  const a = await linkTo(t, 'See outputs/bar-charts.html');
  t.shell.document.dispatch('click', { target: a, ctrlKey: false });
  await settle();
  assert.deepEqual(t.opened, ['other1'], 'the deleted one is skipped');
  const t2 = setup({
    width: 1000,
    ownList: [{ id: 'mine', sourcePath: src, conversationId: 'claude:a1', updatedAt: 1 }],
    arts: { 'claude:a2': [{ id: 'other1', sourcePath: src, updatedAt: 5 }] },
  });
  t2.FU.setMode('files'); // the other chats' lists load
  await settle();
  const b = await linkTo(t2, 'See outputs/bar-charts.html');
  t2.shell.document.dispatch('click', { target: b, ctrlKey: false });
  await settle();
  assert.deepEqual(t2.opened, ['mine']);
});

test("path link: an artifact no list on the page holds (a chat the page did not load) is found by AIB's server and opens", async () => {
  const asked = [];
  const t = setup({
    width: 1000,
    ownList: [],
    viewUrl: true,
    bySource: (paths, conv) => {
      asked.push({ paths, conv });
      return paths.some((x) => /outputs\/bar-charts\.html$/.test(x)) ? { id: 'far1', sourcePath: paths[0] } : null;
    },
  });
  const a = await linkTo(t, 'See outputs/bar-charts.html');
  t.shell.document.dispatch('click', { target: a, ctrlKey: false });
  await settle();
  assert.deepEqual(t.opened, ['far1'], 'the artifact opened, not the file');
  assert.equal(t.FU._state().tabs.tabs.length, 0, 'no file tab');
  assert.equal(asked[0].conv, 'claude:a1', 'the open chat is asked about first');
  assert.ok(asked[0].paths.every((x) => typeof x === 'string' && x), 'full paths only');
});

test('path link: a page file that is no artifact opens in the file view on Preview (Source one click away, Open in Artifacts kept)', async () => {
  const t = setup({ width: 1000, ownList: [], viewUrl: true });
  const a = await linkTo(t, 'See outputs/bar-charts.html');
  t.shell.document.dispatch('click', { target: a, ctrlKey: false });
  await settle();
  assert.deepEqual(t.opened, []);
  assert.equal(t.FU._state().tabs.tabs[0].path, 'outputs/bar-charts.html');
  const view = t.shell.body.querySelector('#fileView');
  assert.equal(segPressed(t), 'Preview');
  assert.ok(view.querySelector('iframe.sf-fv-page'), 'the page shows');
  assert.ok(view.querySelectorAll('.fx-btn').some((x) => /Open in Artifacts/.test(x.textContent)), 'Open in Artifacts stays');
  // Source is one click away and sticks on a redraw
  view.querySelector('.fx-seg').querySelectorAll('button').find((b) => b.textContent === 'Source').click();
  await settle();
  assert.equal(segPressed(t), 'Source');
  assert.equal(t.shell.body.querySelector('#fileView').querySelector('iframe.sf-fv-page'), null);
});

test('path link: a page file named with a line opens on Source at that line; an HTML file opened from the tree opens on Preview (owner rule: HTML files default to Preview)', async () => {
  const t = setup({ width: 1000, ownList: [], viewUrl: true });
  const a = await linkTo(t, 'See outputs/bar-charts.html:4');
  t.shell.document.dispatch('click', { target: a, ctrlKey: false });
  await settle();
  assert.equal(t.FU._state().tabs.tabs[0].line, 4);
  assert.equal(segPressed(t), 'Source');
  const t2 = setup({ width: 1000, ownList: [], viewUrl: true });
  t2.FU.setMode('files');
  await settle();
  rowOf(t2, 'outputs').click();
  await settle();
  rowOf(t2, 'outputs/bar-charts.html').click();
  await settle();
  assert.equal(segPressed(t2), 'Preview');
});

test('a WSL project: a picture previews from its link, a binary file says it cannot be shown as text (no editor button for a distro path)', async () => {
  const reads = {
    'outputs/logo.png': { image: true, text: null, binary: true, viewUrl: 'http://127.0.0.1:9/f/abc/logo.png' },
    'data/sales-2026.csv': { binary: true, text: null, viewUrl: '' },
  };
  const t = setup({ width: 1000, reads });
  // every path is a WSL ref here; what the stub does not name is a no-op
  const wsl = { isWsl: () => true, tooltip: (p) => p, distroName: () => 'Ubuntu', parse: () => ({ key: 'ubuntu' }) };
  t.ctx.AIBWsl = new Proxy(wsl, { get: (o, k) => (k in o ? o[k] : () => '') });
  t.FU.setMode('files');
  await settle();
  rowOf(t, 'outputs').click();
  await settle();
  rowOf(t, 'outputs/logo.png').click();
  await settle();
  const img = t.shell.body.querySelector('#fileView').querySelector('img.sf-fv-img');
  assert.ok(img, 'the picture shows');
  assert.equal(img.src, 'http://127.0.0.1:9/f/abc/logo.png');
  rowOf(t, 'data').click();
  await settle();
  rowOf(t, 'data/sales-2026.csv').click();
  await settle();
  const view = t.shell.body.querySelector('#fileView');
  assert.equal(view.querySelector('.fx-note').textContent, 'This is a binary file: it cannot be shown as text.');
  assert.ok(!view.querySelectorAll('.fx-note .fx-btn').length, 'no Open in editor: the editor cannot open a path inside the distro');
  assert.ok(!/Not available for WSL/.test(view.textContent));
});

test('a WSL project: a chat in its own copy says so on the scope pill (no "works in the project folder"); the folder reads "Ubuntu: …"', async () => {
  const wt = conv('w1', ROOT + '/wt/chat-1', { projectRoot: ROOT, worktree: { branch: 'studio/chat-1' }, title: 'Fix login' });
  const t = setup({ list: [wt, conv('a1', ROOT)] });
  const wsl = { isWsl: () => true, tooltip: (p) => 'Ubuntu: ' + p, distroName: () => 'Ubuntu', parse: () => ({ key: 'ubuntu' }) };
  t.ctx.AIBWsl = new Proxy(wsl, { get: (o, k) => (k in o ? o[k] : () => '') });
  t.FU.setMode('files');
  await flush();
  const first = t.calls.find((c) => c.path === '/api/live/files/list');
  assert.deepEqual([first.q.id, first.q.root], ['claude:w1', 'chat'], "the chat's own copy in the distro");
  const btn = t.shell.body.querySelector('.fx-scope');
  assert.equal(btn.textContent, 'CopyFix login▾');
  assert.match(btn.title, /^This chat's own copy on branch studio\/chat-1\nUbuntu: /);
  assert.ok(!/work in the project folder/.test(btn.title));
  btn.click();
  t.shell.body.querySelector('.fx-menu').querySelectorAll('.fx-menu-it')[1].click(); // Main folder
  await flush();
  assert.match(t.shell.body.querySelector('.fx-scope').title, /^The project folder\nUbuntu: /);
});

// ---- aib-shared budget and Move to Review (work together P1a) ----------------------------------------------------------------
const REVIEW_STATE = { dir: 'C:\state\review\alpha-1', bytes: 4.9e9, files: 9251, truncated: false, budgetMb: 500, over: true, checkedAt: 1, moves: [] };
const REVIEW_PLAN = {
  moves: 6814, moveBytes: 4.9e9, stays: 2437, stayBytes: 15e6, truncated: false,
  byType: { png: { files: 6769, bytes: 3e9 }, gif: { files: 29, bytes: 1e8 }, mp4: { files: 16, bytes: 1.8e9 } },
  byFolder: { review: { files: 6814, bytes: 4.9e9 } },
  oldest: [],
};

test('Files: aib-shared over its budget shows a warning pill and Move…; under budget it shows neither', async () => {
  const under = setup({ listing: LOCAL_LISTING, localOnly: LOCAL, review: () => Object.assign({}, REVIEW_STATE, { bytes: 15e6, over: false }) });
  under.FU.setMode('files');
  await flush();
  await flush();
  assert.equal(rowOf(under, 'aib-shared').querySelector('.fx-tag-warn'), null);
  assert.equal(rowOf(under, 'aib-shared').querySelector('.fx-sharedmove'), null);
  const t = setup({ listing: LOCAL_LISTING, localOnly: LOCAL, review: () => REVIEW_STATE });
  t.FU.setMode('files');
  await flush();
  await flush();
  const row = rowOf(t, 'aib-shared');
  assert.equal(row.querySelector('.fx-tag-warn').textContent, '4.9 GB');
  assert.ok(row.querySelector('.fx-tag-warn').title.includes('over its 500 MB budget'));
  assert.ok(row.querySelector('.fx-sharedmove'));
  assert.equal(t.calls.filter((c) => c.path === '/api/live/review').length, 1, 'asked once, not on every redraw');
  assert.equal(t.calls.find((c) => c.path === '/api/live/review').q.project, 'C:/work/alpha');
});

test('Files: Move… shows what moves and what stays; nothing is posted until Move to Review; Not now closes it', async () => {
  const t = setup({ listing: LOCAL_LISTING, localOnly: LOCAL, review: (q) => (q.plan ? Object.assign({}, REVIEW_STATE, { plan: REVIEW_PLAN }) : REVIEW_STATE) });
  t.FU.setMode('files');
  await flush();
  await flush();
  rowOf(t, 'aib-shared').querySelector('.fx-sharedmove').click();
  await flush();
  await flush();
  const offer = t.shell.body.querySelector('.fx-offer');
  assert.equal(offer.hidden, false);
  assert.ok(offer.textContent.includes('Moves 6,814 files, 4.9 GB'), offer.textContent);
  assert.ok(offer.textContent.includes('Stays: 2,437 files, 15 MB'), offer.textContent);
  assert.ok(offer.textContent.includes('Nothing is deleted'));
  assert.deepEqual(t.posts, []);
  offer.querySelector('.fx-offer-no').click();
  await flush();
  assert.equal(t.shell.body.querySelector('.fx-offer').hidden, true);
  assert.deepEqual(t.posts, []);
});

test('Files: Move to Review posts the move once; afterwards a Move back button stays visible and posts the undo', async () => {
  const done = { moved: 6814, bytes: 4.9e9, failed: [], state: Object.assign({}, REVIEW_STATE, { bytes: 15e6, over: false, moves: [{ id: 'ab12cd34', folder: 'aib-shared-2026-11-28', at: 5, files: 6814, bytes: 4.9e9 }] }) };
  const t = setup({
    listing: LOCAL_LISTING,
    localOnly: LOCAL,
    review: (q) => (q.plan ? Object.assign({}, REVIEW_STATE, { plan: REVIEW_PLAN }) : REVIEW_STATE),
    post: async (path, body) => (body.op === 'move' ? done : { restored: 6814, skipped: [], state: Object.assign({}, REVIEW_STATE, { over: true }) }),
  });
  t.FU.setMode('files');
  await flush();
  await flush();
  rowOf(t, 'aib-shared').querySelector('.fx-sharedmove').click();
  await flush();
  await flush();
  t.shell.body.querySelector('.fx-offer-go').click();
  await flush();
  await flush();
  assert.deepEqual(t.posts.map((p) => [p.path, p.body.op, p.body.project]), [['review', 'move', 'C:/work/alpha']]);
  assert.equal(rowOf(t, 'aib-shared').querySelector('.fx-sharedmove'), null, 'under budget again');
  const offer = t.shell.body.querySelector('.fx-offer');
  assert.ok(offer.textContent.includes('Moved 6,814 files (4.9 GB) to Review'), offer.textContent);
  offer.querySelector('.fx-offer-back').click();
  await flush();
  await flush();
  assert.deepEqual(t.posts.map((p) => [p.body.op, p.body.id]).slice(1), [['undo', 'ab12cd34']]);
});

test('Files: the scope menu offers Review, and its requests name the project, not a chat', () => {
  const menu = FS.scopeMenu(null, 'C:/work/alpha', [], null, true);
  const r = menu.find((m) => m.text === 'Review');
  assert.ok(r, 'a Review entry');
  assert.deepEqual(FS.scopeArgs(r.scope), { root: 'review', project: 'C:/work/alpha' });
  assert.deepEqual(FS.scopeLabel(r.scope), { lbl: 'Folder', name: 'Review' });
});
