/**
 * D2 scenario 4 (2026-12-12): a lead whose record still says "working" (its turn's end was never reported) while its open chat has been
 * idle for minutes showed "running 14h 40m" in Activity: the time counted from creation, and "running" showed on an idle chat.
 * The server now gives the row stateOf's state and when that state began (workViewOf `since`, from the chat's own attention).
 * The page half (the row's text) is in work/test_subagents_ui.js.
 */
import { assert, assertEquals } from './_assert.ts';
import { workViewOf } from '../../app/server/lifecycle/state.ts';
import type { Helper } from '../../app/server/swarm/registry.ts';

const NOW = Date.now() / 1000;
const iso = (secondsAgo: number) => new Date((NOW - secondsAgo) * 1000).toISOString();

const lead = (over: Partial<Helper> = {}): Helper =>
  ({
    id: 'h_lead',
    title: 'Lead job',
    project: '/p',
    parent: { live: 'main', lasting: '' },
    chat: { live: 'c1', lasting: '', provider: 'claude', model: '', mode: '' },
    worktree: { path: '', branch: 'studio/h', base: 'main', start: '' },
    state: 'working',
    reason: '',
    createdAt: NOW - (14 * 3600 + 40 * 60),
    turnEndedAt: 'x',
    cursor: 0,
    reports: [],
    merge: null,
    notes: [],
    listed: true,
    ...over,
  }) as unknown as Helper;

Deno.test('4. a lead whose record says working while its open chat idles shows its real state and when it began, not 14 hours', () => {
  const idleSince = 25 * 60; // its turn ended 25 minutes ago
  const view = workViewOf(lead(), { chatOpen: true, chat: { state: 'idle', turnEndedAt: iso(idleSince) } });
  assert(view.state !== 'working', `an idle chat is not "working" (got ${view.state})`);
  assertEquals(view.state, 'landed-idle');
  assert(Math.abs(NOW - view.since - idleSince) < 5, `the time counts from the turn's end (${NOW - view.since} s ago)`);
});

Deno.test('4. a lead that really works shows working, and its time counts from the turn that runs now', () => {
  const view = workViewOf(lead(), { chatOpen: true, chat: { state: 'working', busySince: iso(90), turnEndedAt: iso(3600) } });
  assertEquals(view.state, 'working');
  assert(Math.abs(NOW - view.since - 90) < 5, `from this turn's start (${NOW - view.since} s ago)`);
});

Deno.test('4. a helper whose chat is not open keeps the record state (no guess from a chat that is not there)', () => {
  const view = workViewOf(lead(), { chatOpen: false });
  assertEquals(view.state, 'working');
});
