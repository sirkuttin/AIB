'use strict';
const { PAGE: APP_DIR } = require('./_paths');
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path');
const U = require(path.join(APP_DIR, 'subagents-ui.js'));
const NOW = 10000;

test('live state decides the group; idle, completed, failed and stopped are finished', () => {
  const g = (s) => U.classify({ live: true, state: s });
  for (const s of ['running', 'working', { state: 'running' }, 'in-progress', 'queued'])
    assert.equal(g(s).group, 'working');
  for (const s of ['idle', 'completed', 'failed', 'cancelled', 'stopped', 'Available'])
    assert.equal(g(s).group, 'finished');
  assert.equal(g('failed').kind, 'failed');
  assert.equal(g({ state: 'idle' }).label, 'Idle');
});
test('saved data is only "probably running" when recent, unfinished and without an end marker', () => {
  assert.deepEqual(
    { ...U.classify({ active: true, finished: null }) },
    { group: 'working', kind: 'probable', label: 'Probably running' },
  );
  assert.equal(U.classify({ active: true, finished: true }).group, 'finished');
  assert.equal(U.classify({ active: true, completedMarker: true }).group, 'finished');
  assert.equal(U.classify({ active: true, failed: true }).kind, 'failed');
  assert.equal(U.classify({ active: false, finished: null }).group, 'finished');
});
test('names: description is the title and a type-like title becomes the secondary label', () => {
  let n = U.names({ live: true, key: 'x1', title: 'general-purpose', description: 'W3c HUD 16:9' });
  assert.equal(n.title, 'W3c HUD 16:9');
  assert.equal(n.type, 'general-purpose');
  n = U.names({
    key: 'claude/p/s/subagents/agent-abc.jsonl',
    name: 'Verify slice 06',
    agentId: 'abc',
    agentType: 'fork',
    description: 'Verify slice 06',
  });
  assert.equal(n.title, 'Verify slice 06');
  assert.equal(n.type, 'fork');
  assert.match(n.tip, /Id: abc/);
});
test('names: unnamed falls back to the first prompt, then to the id', () => {
  let n = U.names({ key: 'k', name: 'abc123', agentId: 'abc123', firstPrompt: 'Audit the importer\nand more' });
  assert.equal(n.title, 'Audit the importer');
  n = U.names({ live: true, key: 'a27d21b6-0000', name: 'Subagent a27d21b6' });
  assert.equal(n.title, 'Subagent a27d21b6');
  n = U.names({ live: true, key: 'a27d21b6-0000', name: 'Subagent a27d21b6', firstPrompt: 'Fix the HUD' });
  assert.equal(n.title, 'Fix the HUD');
});
test('model: groups, failed first in finished, elapsed and finished-ago text', () => {
  const rows = [
    { key: 'a', live: true, state: 'running', name: 'Alpha', created: NOW - 250 },
    { key: 'b', live: true, state: 'idle', name: 'Beta', created: NOW - 900, since: NOW - 180 },
    { key: 'c', live: true, state: 'failed', name: 'Gamma', created: NOW - 900, since: NOW - 3600 * 3 },
    { key: 'd', live: false, active: false, finished: true, name: 'Delta', modified: NOW - 10 },
  ];
  const m = U.model(rows, NOW);
  assert.deepEqual(
    m.working.map((i) => i.key),
    ['a'],
  );
  assert.equal(m.working[0].when, 'running 4m');
  assert.deepEqual(
    m.finished.map((i) => i.key),
    ['c', 'd', 'b'],
  );
  assert.equal(m.failed, 1);
  assert.equal(m.finished[2].when, '3m ago');
  assert.equal(m.finished[1].when, 'just now');
  assert.equal(m.finished[0].when, '3h ago');
  assert.equal(U.heading(m), '1 working · 3 finished');
});
test('enrich records finish time only when the state changes', () => {
  const old = { state: 'running', since: 5 };
  const same = { state: 'running', since: 5 };
  U.enrich(same, old, {}, 9);
  assert.equal(same.since, 5);
  const changed = { state: 'idle', since: 5 };
  U.enrich(changed, old, { title: 'T', agentType: 'general-purpose' }, 9);
  assert.equal(changed.since, 9);
  assert.equal(changed.title, 'T');
  assert.equal(changed.agentType, 'general-purpose');
});
test('noteEvent keeps the first prompt of a live child', () => {
  const c = {};
  const ev = (t) => ({ data: { update: { sessionUpdate: 'user_message_chunk', content: { text: t } } } });
  U.noteEvent(c, ev('Do the thing'));
  U.noteEvent(c, ev('later'));
  assert.equal(c.firstPrompt, 'Do the thing');
});
test('top list is working then failed; other finished rows are collapsed into done', () => {
  const rows = [
    { key: 'a', live: true, state: 'running', name: 'Alpha', created: NOW - 250 },
    { key: 'b', live: true, state: 'idle', name: 'Beta', created: NOW - 900, since: NOW - 180 },
    { key: 'c', live: true, state: 'failed', name: 'Gamma', created: NOW - 900, since: NOW - 300 },
    { key: 'd', live: true, state: 'completed', name: 'Delta', created: NOW - 900, since: NOW - 10 },
  ];
  const m = U.model(rows, NOW);
  assert.deepEqual(
    m.top.map((i) => i.key),
    ['a', 'c'],
  );
  assert.deepEqual(
    m.done.map((i) => i.key),
    ['d', 'b'],
  );
});
test('steer-on-send: a working helper marked as gone to the background says so; a finished one does not', () => {
  const m = U.model(
    [
      { key: 'a', live: true, state: 'running', name: 'Alpha', created: NOW - 60, background: true },
      { key: 'b', live: true, state: 'running', name: 'Beta', created: NOW - 60 },
      { key: 'c', live: true, state: 'idle', name: 'Gamma', created: NOW - 60, background: true },
    ],
    NOW,
  );
  const by = Object.fromEntries([...m.top, ...m.done].map((i) => [i.key, i.background]));
  assert.deepEqual(by, { a: true, b: false, c: false });
});

test("AIB's own end record wins over a stream that still says running (merged + running never show together)", () => {
  const stuck = { live: true, state: 'running', created: 1000, since: 1000 };
  const ended = (landing, at = 5000) => ({ ...stuck, worktree: { where: 'Own worktree', landing, ended: at } });
  assert.equal(U.classify(stuck).group, 'working');
  for (const landing of ['Merged · 7 files · 9 new files kept in its worktree', 'No changes', 'Lands when the turn ends'])
    assert.equal(U.classify(ended(landing)).group, 'finished', landing);
  assert.equal(U.classify({ ...stuck, worktree: { where: 'Own worktree', landing: 'x', ended: 5000, state: 'stopped' } }).kind, 'stopped');
  // the stream moved after AIB's end (resumed): working again
  assert.equal(U.classify({ ...ended('Merged · 1 file'), since: 5100 }).group, 'working');
  // no end record: unchanged
  assert.equal(U.classify({ ...stuck, worktree: { where: 'Own worktree', landing: 'Lands when the turn ends' } }).group, 'working');
  // the frozen "Running: ..." line only shows on a working row
  const m = U.model([{ ...ended('No changes'), key: 'k', activity: 'Running: cat /proc/loadavg' }], 9000, '', true);
  const all = [...m.top, ...m.done];
  assert.equal(all.length, 1);
  assert.equal(all[0].group, 'finished');
  assert.equal(all[0].activity, '');
  // worktreeWords passes the end second through
  assert.equal(U.worktreeWords({ live: true }, { on: true }, { where: 'Own worktree', landing: 'No changes', ended: 4000 }, 0).ended, 4000);
});

test('the row is labelled from the lifecycle state of the server: unlanded work stays above the fold, landed folds', () => {
  const base = (key, wt, extra = {}) => ({
    key,
    live: true,
    state: 'idle',
    created: 1000,
    since: 2000,
    worktree: { where: 'Own worktree', ended: 5000, landing: '', ...wt },
    ...extra,
  });
  const rows = [
    base('w', { state: 'finished-unlanded', reason: 'its tests are still running' }),
    base('f', { state: 'not-landed', reason: 'it conflicts with the branch', work: 'sa_f' }),
    base('s', { state: 'stopped', files: 3, reason: 'the turn was stopped', work: 'sa_s' }),
    base('e', { state: 'stopped', files: 0 }),
    base('l', { state: 'closed', files: 2, landing: 'Landed · 2 files' }),
    base('o', { state: 'closed', landing: 'No changes' }),
  ];
  const m = U.model(rows, 9000, '', true);
  const top = Object.fromEntries(m.top.map((i) => [i.key, i.outcome]));
  assert.deepEqual(top, { w: 'Waiting to land', f: 'Not landed', s: 'Stopped, not landed' });
  assert.deepEqual(m.done.map((i) => i.key).sort(), ['e', 'l', 'o']);
  const label = (k) => m.top.find((i) => i.key === k).label;
  assert.equal(label('w'), 'Waiting to land: its tests are still running');
  assert.equal(label('f'), 'Not landed: it conflicts with the branch');
  assert.equal(label('s'), 'Stopped, not landed (3 files): the turn was stopped');
  assert.equal(m.done.find((i) => i.key === 'e').label, 'Stopped');
  // the Land / Diff / Discard icons: only not-landed and stopped-with-changes rows
  assert.deepEqual(Object.fromEntries([...m.top, ...m.done].map((i) => [i.key, i.acts])), { w: '', f: 'sa_f', s: 'sa_s', e: '', l: '', o: '' });
  // a failed row with no changes keeps its own word
  assert.equal(U.classify(base('x', { state: 'stopped', files: 0 }, { failed: true })).kind, 'failed');
  // landing: working, with the waiting message said
  const landing = U.classify(base('g', { state: 'landing', queued: 1 }));
  assert.deepEqual([landing.group, landing.label, landing.detail], ['working', 'Landing…', '1 message waiting']);
  // worktreeWords passes the state through (the phone shares it)
  const w = U.worktreeWords({ live: true }, { on: true }, { where: 'Own worktree', landing: '', state: 'not-landed', reason: 'x', files: 2, work: 'sa_1' }, 0);
  assert.deepEqual([w.state, w.reason, w.files, w.work], ['not-landed', 'x', 2, 'sa_1']);
  assert.equal(U.worktreeWords({ live: true }, { on: true }, { where: 'Own worktree', landing: '' }, 0).state, undefined);
});

test('a listed helper working again shows under its own name with no "Add to chat list"; an unlisted one offers it', () => {
  const row = (listed) => ({
    key: 'helper:h_1', live: true, helper: true, helperId: 'h_1', listed, state: 'working', name: 'Design lead', title: 'Design lead',
    fullName: 'Design lead (Codex)', agentType: 'Codex', created: NOW - 60, since: 0,
  });
  const m = (listed) => U.model([row(listed)], NOW, '');
  const listedRows = m(true).working;
  assert.equal(listedRows.length, 1, 'one row, never a second for the same helper');
  assert.equal(listedRows[0].title, 'Design lead');
  assert.equal(listedRows[0].canList, false, 'listed: no "Add to chat list"');
  assert.equal(m(false).working[0].canList, true, 'not listed: the button is offered');
});

test('a lead that works shows "running" from the turn the server says began, not from its creation; an idle one is not running', () => {
  const lead = { key: 'lead', live: true, state: 'working', name: 'Lead job', created: NOW - 14 * 3600 - 2400 };
  const working = { ...lead, worktree: { where: '', landing: '', state: 'working', reason: '', files: 0, queued: 0, work: 'h1', since: NOW - 90 } };
  const m = U.model([working], NOW);
  assert.equal(m.working[0].when, 'running 1m');
  assert.equal(U.model([lead], NOW).working[0].when, 'running 14h 40m', 'with no state from the server the old fallback stays');
  const idle = { ...lead, state: 'completed', since: NOW - 1500, worktree: { where: '', landing: '', state: 'landed-idle', reason: '', files: 0, queued: 0, work: 'h1', since: NOW - 1500 } };
  const i = U.model([idle], NOW);
  assert.equal(i.working.length, 0, 'an idle lead is not in the working group');
  assert.match(i.finished[0].when, /^25m ago$/);
});
