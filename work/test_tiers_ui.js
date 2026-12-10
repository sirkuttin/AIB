'use strict';
const { PAGE: APP_DIR } = require('./_paths');
// Agent tiers on the page (server/agents/tiers.ts writes the words; the page only shows them): the registry keeps tier and limits, a
// full-tier Beta agent (Gemini, OpenCode) is listed with the tested ones, the chip says "Beta, limited" for a limited agent only.
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const AC = require(path.join(APP_DIR, 'agent-choice.js'));
const chips = require(path.join(APP_DIR, 'composer-chips.js'));

const LIMITS = 'Beta, limited: asks before commands (no deny rules); its own subagents edit this folder directly.';
const rows = [
  { id: 'claude', name: 'Claude Code', builtin: true, enabled: true, found: true, tier: 'full', tierLabel: '', tierLimits: '' },
  { id: 'gemini', name: 'Gemini CLI', beta: true, enabled: true, found: true, tier: 'full', tierLabel: '', tierLimits: '' },
  { id: 'cursor', name: 'Cursor CLI', beta: true, enabled: true, found: true, tier: 'limited', tierLabel: 'Beta, limited', tierLimits: LIMITS },
];

test('the registry keeps the tier: full-tier Beta agents sit with the tested ones, limited ones under "Beta, limited"', () => {
  const m = AC.mergeRegistry(rows);
  const by = (id) => m.all.find((a) => a.id === id);
  assert.equal(by('claude').tier, 'full');
  assert.equal(by('gemini').tier, 'full');
  assert.equal(by('gemini').group, '');
  assert.equal(by('cursor').tier, 'limited');
  assert.equal(by('cursor').group, 'Beta, limited');
  assert.equal(by('cursor').tierLimits, LIMITS);
  const items = AC.menuItems(m.all);
  assert.equal(items.find((i) => i.value === 'gemini').limits, '');
  assert.equal(items.find((i) => i.value === 'cursor').limits, LIMITS);
});

test('a row with no tier (older server): built-ins are full, every other agent is limited', () => {
  const m = AC.mergeRegistry([{ id: 'claude', name: 'Claude Code', enabled: true }, { id: 'custom-mine', name: 'Mine', enabled: true, found: true }]);
  assert.equal(m.all.find((a) => a.id === 'claude').tier, 'full');
  assert.equal(m.all.find((a) => a.id === 'custom-mine').tier, 'limited');
});

test('the chat chip says Beta, limited with the limits in its tooltip; a full-tier chat has neither', () => {
  const limited = chips.describe({ agent: 'Cursor CLI', agentId: 'cursor', tier: 'limited', tierLabel: 'Beta, limited', tierLimits: LIMITS }).chips[0];
  assert.equal(limited.id, 'agent');
  assert.match(limited.value, /Cursor CLI .* Beta, limited$/);
  assert.ok(limited.title.includes(LIMITS));
  const full = chips.describe({ agent: 'Claude Code', agentId: 'claude', tier: 'full', tierLabel: '', tierLimits: '' }).chips[0];
  assert.equal(full.value, 'Claude Code');
  assert.equal(full.title, 'Claude Code');
});
