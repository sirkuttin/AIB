/**
 * Owner's real night (D2 project, 2026-12-13, WSL Claude): a head chat had three leads. Their work landed by 03:00 (state merged).
 * AIB's own "landed in this folder" notices kept starting turns in the leads; one ended on a QUESTION (a plan that needed the head's
 * go). None of it reached the head for 8 hours: a merged lead was skipped by the poll, so its turn ends were never reported. When
 * the head finally messaged, one report covered everything since 03:00 and cut the question out of the middle.
 *
 * Through a real Aib + Swarm (real git, fake agents):
 *   - a landed lead's turn (an AIB notice sent to its chat) that ends on a question is reported to the head within a poll or two,
 *     with the whole question; a second turn end is a second report, not a bundle;
 *   - the user typing in a landed lead's chat is reported the same way;
 *   - the watchdog: a turn end nobody reported (a stopped lead) is reported to the head anyway, in short;
 * The question's notification (and attention-fired's notified/held record) is attention_helper_question_test.ts; restartIfStale and
 * the held response is in stale_restart_test.ts.
 */
import { assert, assertEquals } from './_assert.ts';
import { pause, until } from './_connection.ts';
import { runGit, write } from './_worktree_fixtures.ts';
import { Box } from './_helper_box.ts';
import type { Connection } from '../../app/server/acp/connection.ts';
import type { Helper } from '../../app/server/swarm/registry.ts';
import { pathOf } from '../../app/server/state/paths.ts';

const T = { sanitizeResources: false, sanitizeOps: false };
const PAD = 'plan detail '.repeat(700); // ~8400 characters before the question
const QUESTION = 'Plan B moves the whole level loader. Shall I go ahead with plan B?';

async function settle(c: Connection): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (c.busy && Date.now() < deadline) {
    for (const key of [...c.permissions.keys()]) c.permission(key, 'yes');
    await pause(50);
  }
  assert(!c.busy, 'the turn ended');
}

/** A landed lead: the head starts it as a listed chat, it does a job, AIB lands it (state merged), its chat stays open. */
async function landedLead(box: Box): Promise<{ main: Connection; lead: Helper; chat: Connection }> {
  box.swarm.autoLandHelpers = true;
  const main = await box.aib.connect('claude', box.project, null, {}) as Connection;
  const gate = pathOf(box.dir, `gate-${Math.random().toString(36).slice(2)}`);
  await main.prompt(`gate:${gate}`);
  const { id, chat } = await box.helperOf(main, { chat: true, title: 'Level lead' });
  Deno.writeTextFileSync(gate, '');
  await settle(main);
  await settle(chat);
  const h = box.swarm.registry.get(id)!;
  write(h.worktree.path, 'level/job1.txt', 'job 1\n');
  runGit(h.worktree.path, 'add', '--', 'level/job1.txt');
  runGit(h.worktree.path, 'commit', '-q', '-m', 'job 1');
  await until(async () => {
    await box.swarm.poll();
    const x = box.swarm.registry.get(id)!;
    return x.state === 'merged' && !x.landing && x.reports.every((r) => r.delivered);
  }, 'the lead landed', 60);
  await pause(1100); // turn ends are told to the second: the next turn ends in a later second than the one just reported (as it does by hours)
  return { main, lead: box.swarm.registry.get(id)!, chat };
}

/** What AIB's own notices do: a message into the idle lead's chat through the steer lane. */
const notice = (box: Box, chat: Connection, text: string) =>
  box.aib.liveCall('steer', { id: chat.id, text, clientMessageId: `notice-${Math.random().toString(36).slice(2)}` });

async function polls(box: Box, done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await box.swarm.poll();
    if (done()) return;
    await pause(100);
  }
  throw new Error(`${what}: not in time (${JSON.stringify(box.swarm.registry.all().map((h) => [h.id, h.state, h.reports.length]))})`);
}

Deno.test({
  ...T,
  name: "the night: a landed lead's notice-started turn ends on a question; the head gets the whole question in a report, and a second turn end is a second report",
  async fn() {
    await using box = new Box();
    const { lead, chat } = await landedLead(box);
    const before = lead.reports.length;
    // 03:31: an AIB notice starts a turn in the landed lead; it ends on a question, after a long plan
    const [code] = await notice(box, chat, `say:${PAD}\n\n${QUESTION}`);
    assertEquals(code, 200);
    await settle(chat);
    await polls(box, () => box.swarm.registry.get(lead.id)!.reports.length > before, 'the question is reported');
    const h1 = box.swarm.registry.get(lead.id)!;
    const first = h1.reports[h1.reports.length - 1];
    assert(first.text.includes(QUESTION), `the whole question is in the report: ${first.text.slice(-400)}`);
    assert(first.text.includes('state: waiting'), 'a turn ended on a question is "waiting"');
    assert(!first.text.slice(first.text.indexOf(QUESTION) - 300).includes('characters cut from the middle'), 'the question is not cut');
    await polls(box, () => box.swarm.registry.get(lead.id)!.reports.every((r) => r.delivered), 'delivered to the head');
    assertEquals(box.swarm.registry.get(lead.id)!.state, 'waiting');
    // a second turn end (the lead finished another batch) is a second report, never a bundle with the first
    const n = box.swarm.registry.get(lead.id)!.reports.length;
    await pause(1100); // turn ends are told to the second
    await notice(box, chat, 'say:Batch two is done and committed.');
    await settle(chat);
    await polls(box, () => box.swarm.registry.get(lead.id)!.reports.length > n, 'the second turn end is reported');
    const second = box.swarm.registry.get(lead.id)!.reports.at(-1)!;
    assert(second.text.includes('Batch two is done'), 'the second report holds the second turn');
    assert(!second.text.includes('plan detail'), 'not a bundle: the first turn is not in the second report');
    assertEquals(box.swarm.registry.get(lead.id)!.reports.length, n + 1, 'exactly one report for that turn end');
  },
});

Deno.test({
  ...T,
  name: "the user types in a landed lead's own chat: its turn end is reported to the head",
  async fn() {
    await using box = new Box();
    const { lead, chat } = await landedLead(box);
    const before = lead.reports.length;
    await chat.prompt('say:Typed by the owner: all four batches are in.', `typed-${Math.random().toString(36).slice(2)}`);
    await settle(chat);
    await polls(box, () => box.swarm.registry.get(lead.id)!.reports.length > before, 'the typed turn is reported');
    const r = box.swarm.registry.get(lead.id)!.reports.at(-1)!;
    assert(r.text.includes('all four batches are in'), r.text);
    await polls(box, () => box.swarm.registry.get(lead.id)!.reports.at(-1)!.delivered, 'delivered to the head');
  },
});

Deno.test({
  ...T,
  name: 'watchdog: a turn end nobody reported (a stopped lead) is reported to the head after the grace period, in short',
  async fn() {
    await using box = new Box();
    const { lead, chat } = await landedLead(box);
    box.swarm.unreportedMs = 150;
    // a lead in a state the poll does not report from
    await box.swarm.registry.update(lead.id, (cur) => (cur ? { ...cur, state: 'stopped', reason: 'its turn was stopped', endedAt: 1 } : cur));
    const before = box.swarm.registry.get(lead.id)!.reports.length;
    await notice(box, chat, 'say:Quick note: the loader is done.');
    await settle(chat);
    await box.swarm.poll(); // sees the turn end: starts the clock
    assertEquals(box.swarm.registry.get(lead.id)!.reports.length, before, 'not at once');
    await pause(300);
    await polls(box, () => box.swarm.registry.get(lead.id)!.reports.length > before, 'the watchdog reports it');
    const r = box.swarm.registry.get(lead.id)!.reports.at(-1)!;
    assert(r.text.includes('short report') && r.text.includes('the loader is done'), r.text);
    assertEquals(box.swarm.registry.get(lead.id)!.state, 'stopped', 'the watchdog changes no state');
  },
});
