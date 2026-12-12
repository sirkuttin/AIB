'use strict';
/* Owner rule 2026-12-11: "To the helper chat itself, it should be able to do everything and work like a main chat session would."
   A helper chat starts its own native subagents like a main chat. Whether the owner listed the helper in the left list or not, those
   subagents show in the MAIN chat's Activity, one level under the helper's row, and they show the same when the helper's own chat is
   open (focus moves only the accent). The helper is never a section of its own. The same rows are read for a finished helper
   (they stay, as finished) and not for a discarded or failed one. */
const test = require('node:test'),
  assert = require('node:assert/strict');
const { makePage } = require('./chat_harness.js');

const NOW = 10000;
const chat = (id, extra = {}) => ({ provider: 'claude', id, key: 'claude:' + id, pk: 'p1', live: { id: 'L' + id, attention: { state: 'working' } }, ...extra });
const record = (id, extra = {}) => ({
  id, kind: 'helper', listed: false, hidden: true, title: 'Design helper', provider: 'claude', label: 'Claude Code', model: '',
  chat: 'Lh-' + id, chatKey: 'claude:h-' + id, parent: 'Lmain', parentKey: 'claude:main', state: 'working', createdAt: NOW - 300, ...extra,
});
const child = (key, name, state) => ({ key, agentId: key, name, state, live: true, created: NOW - 100, agentType: 'general-purpose' });

function setup(helpers) {
  const h = makePage({});
  Object.assign(h.context.window, {
    AgentWorkspaceUI: { panelProject: () => ({ key: 'p1', name: 'shop' }), projectKeyOf: (c) => c.pk, dotForKey: () => null, statusTextOf: () => null },
    AgentSidebarUI: { phrase: () => ({ kind: 'working' }) },
    ActivityUI: { splitHead: () => {}, splitCounts: () => [], splitNothing: () => false, renderStrip() {} },
  });
  const convs = [chat('main')];
  for (const r of helpers) {
    convs.push({
      provider: 'claude', id: 'h-' + r.id, key: r.chatKey, pk: 'p1',
      live: { id: r.chat, attention: { state: 'working' }, swarm: { role: 'helper', helperId: r.id, parent: 'Lmain' } },
    });
  }
  h.run(`conversations = ${JSON.stringify(convs)}`);
  h.run(`swarm.list = ${JSON.stringify(helpers)}`);
  return h;
}
const own = (h, helper, rows) =>
  h.run(`paneAct.set(${JSON.stringify(helper.chatKey)}, { kids: new Map(), rows: ${JSON.stringify(rows)}, commands: [], at: 1, cmdAt: 0, histAt: 0 })`);
const shape = (rows) => Array.from(rows, (r) => [r.agentId || r.key, r.parentAgentId || '', r.ownerKey || '']);

test('an UNLISTED helper: its own 2 subagents nest one level under its row in the main chat\'s Activity', () => {
  const helper = record('h1');
  const h = setup([helper]);
  own(h, helper, [child('child-1', 'Alpha job', 'working'), child('child-2', 'Beta job', 'working')]);
  const rows = h.run("helperRows('claude:main')");
  assert.deepEqual(
    shape(rows),
    [['lead:h1', '', ''], ['child-1', 'lead:h1', 'claude:h-h1'], ['child-2', 'lead:h1', 'claude:h-h1']],
    'the helper row, then its two subagents under it',
  );
  assert.equal(rows[0].helper, true);
  assert.equal(rows[0].listed, false, 'the helper is not in the left list');
  assert.deepEqual([...h.run('leadChatKeys()')], ['claude:h-h1'], 'its chat is read for its subagents');
  assert.deepEqual([...h.run("leadKeysOf('claude:main')")], ['claude:h-h1'], 'selecting its open chat selects the same rows');
});

test('the helper\'s own chat open: the same rows, in the same order (focus moves only the accent)', () => {
  const helper = record('h1');
  const h = setup([helper]);
  own(h, helper, [child('child-1', 'Alpha job', 'working'), child('child-2', 'Beta job', 'working')]);
  const before = shape(h.run("helperRows('claude:main')"));
  h.run(`current = ${JSON.stringify(helper.chatKey)}`);
  assert.deepEqual(shape(h.run("helperRows('claude:main')")), before);
  assert.deepEqual([...h.run('leadChatKeys()')], ['claude:h-h1']);
});

test('listed and unlisted helpers behave alike; a subagent of a subagent keeps its own parent', () => {
  const a = record('h1', { listed: true, hidden: false }), b = record('h2');
  const h = setup([a, b]);
  own(h, a, [child('a-1', 'A one', 'working')]);
  own(h, b, [child('b-1', 'B one', 'working'), { ...child('b-2', 'B two', 'working'), parentAgentId: 'b-1' }]);
  const rows = h.run("helperRows('claude:main')");
  assert.deepEqual(shape(rows), [
    ['lead:h1', '', ''], ['a-1', 'lead:h1', 'claude:h-h1'],
    ['lead:h2', '', ''], ['b-1', 'lead:h2', 'claude:h-h2'], ['b-2', 'b-1', 'claude:h-h2'],
  ]);
});

test('a finished unlisted helper keeps its subagents (as finished); a discarded or failed one is not read', () => {
  const done = record('h1', { state: 'done' }), gone = record('h2', { state: 'discarded' }), bad = record('h3', { state: 'failed' });
  const h = setup([done, gone, bad]);
  own(h, done, [child('d-1', 'Done job', 'completed')]);
  assert.deepEqual(shape(h.run("helperRows('claude:main')")).filter((r) => r[0] === 'd-1'), [['d-1', 'lead:h1', 'claude:h-h1']]);
  assert.deepEqual([...h.run('leadChatKeys()')], ['claude:h-h1'], 'only the finished one is read; discarded and failed helpers are not');
});

test('a helper of another main chat does not show its subagents here', () => {
  const mine = record('h1'), other = record('h2', { parent: 'Lother', parentKey: 'claude:other' });
  const h = setup([mine, other]);
  own(h, mine, [child('m-1', 'Mine', 'working')]);
  own(h, other, [child('o-1', 'Other', 'working')]);
  const ids = Array.from(h.run("helperRows('claude:main')"), (r) => r.agentId || r.key);
  assert.ok(ids.includes('m-1') && !ids.includes('o-1'), ids.join(','));
});
