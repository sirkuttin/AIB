/**
 * Owner decisions 2026-12-12 ("1a 2a"): a helper works toward its main chat exactly like a subagent.
 *   1a. A helper's permission level is its main chat's level EXACTLY (ask asks, plan reads, edit edits, bypass bypasses).
 *   2a. A helper's finished work lands in the project by itself through the one landing queue, with no merge_helper; only a turn that
 *       ended naturally lands (stopped or failed: Not landed). A listed lead keeps its open chat and takes its next job by message.
 *
 * Scenarios through a real AIB (Aib, Swarm, real git, fake agents), the main chat working in its OWN COPY (the case that used to wait
 * for merge_helper):
 *   1. main in ask mode -> its helper asks before an edit;
 *   2. main in bypass, mid-turn -> its helper finishes naturally and lands by itself (the pre-tool hook holds the main chat's next call);
 *   3. a helper stopped mid-work -> Not landed, never lands by itself;
 *   4. a listed lead lands its job by itself, stays open, and lands the next job given by message.
 */
import { assert, assertEquals } from './_assert.ts';
import { holdHooks, pause, until } from './_connection.ts';
import { runGit, write } from './_worktree_fixtures.ts';
import { assertInvariants } from './_invariants.ts';
import { Box } from './_helper_box.ts';
import type { Connection } from '../../app/server/acp/connection.ts';
import { pathOf } from '../../app/server/state/paths.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const CLAUDE = { provider: 'claude', why: 'helper auto-land scenario' };

/** The way production runs a Claude chat: a landing holds its next edit or shell call in the hook. */
function withHooks(box: Box): void {
  const make = box.aib.connectionFactory;
  box.aib.connectionFactory = (...args: Parameters<typeof make>) => {
    const c = make(...args);
    return args[2] === 'claude' ? holdHooks(c) : c;
  };
}

const inMain = (box: Box, file: string) => runGit(box.project, 'ls-tree', '-r', '--name-only', 'main').split(/\r?\n/).includes(file);

/** The helper's work: a committed file in its own copy (the fake agent does no work of its own). */
function work(box: Box, id: string, file: string): void {
  const h = box.swarm.registry.get(id)!;
  write(h.worktree.path, file, `${file}\n`);
  runGit(h.worktree.path, 'add', '--', file);
  runGit(h.worktree.path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', `job: ${file}`);
}

/** Its brief turn asks once (the fake's approval); answered, the turn ends the natural way. */
async function finish(c: Connection): Promise<void> {
  await until(() => {
    for (const key of [...c.permissions.keys()]) c.permission(key, 'yes');
    return !c.busy;
  }, 'the helper turn to end', 20);
}

async function pollUntil(box: Box, what: string, done: () => boolean, seconds = 60): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    await box.swarm.poll();
    if (done()) return;
    await pause(120);
  }
  throw new Error(`Not reached in time: ${what}`);
}

Deno.test({
  ...T,
  name: 'helper of an ask-mode chat asks before an edit, like a subagent of that chat',
  async fn() {
    await using box = new Box();
    const main = await box.main('default');
    const { chat } = await box.helperOf(main, CLAUDE);
    assertEquals(box.modeOf(chat), 'default', 'the main chat asks: so does its helper');
    const r = await box.subagentCalls(chat, 'claude');
    assert(r.asked.some((s) => s.includes('outside-')), 'the call the main chat would ask about reaches the owner as a card, as for a subagent');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'helper of a bypass chat in its own copy lands by itself when it finishes naturally while the main chat is mid-turn',
  async fn() {
    await using box = new Box();
    withHooks(box);
    const main = await box.main('bypassPermissions');
    const gate = pathOf(box.dir, 'main-gate');
    await main.prompt(`gate:${gate}`);
    assert(main.busy, 'the main chat is mid-turn');
    const { id, chat } = await box.helperOf(main, CLAUDE);
    assertEquals(box.modeOf(chat), 'bypassPermissions');
    work(box, id, 'auto/made.txt');
    await finish(chat);
    await pollUntil(box, 'the helper landed by itself', () => inMain(box, 'auto/made.txt') && box.swarm.registry.get(id)?.state === 'merged');
    assert(main.busy, 'the main chat was never waited for: its turn is still running');
    assert(!box.swarm.registry.get(id)!.landing, 'the landing is over');
    Deno.writeTextFileSync(gate, '');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'helper stopped mid-work: Not landed, and it does not land by itself',
  async fn() {
    await using box = new Box();
    withHooks(box);
    const main = await box.main('bypassPermissions');
    const { id, chat } = await box.helperOf(main, CLAUDE);
    work(box, id, 'stopped/made.txt');
    chat.cancel(); // the owner stops it: the turn did not end naturally
    await until(() => !chat.busy, 'the stopped helper idle', 20);
    await pollUntil(box, 'the helper is stopped', () => box.swarm.registry.get(id)?.state === 'stopped');
    for (let i = 0; i < 15; i++) {
      await box.swarm.poll();
      await pause(100);
    }
    const h = box.swarm.registry.get(id)!;
    assertEquals(h.state, 'stopped');
    assert(!h.landing, 'nothing is queued');
    assert(!inMain(box, 'stopped/made.txt'), 'its work did not land');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'listed lead of a chat in its own copy: its job lands by itself, the chat stays open, the next job lands too',
  async fn() {
    await using box = new Box();
    withHooks(box);
    const main = await box.main('bypassPermissions');
    const gate = pathOf(box.dir, 'user-turn');
    await main.prompt(`gate:${gate}`); // the user's turn: a listed chat may be asked for now
    const started = await box.swarm.tool(main.id, 'start_helper', {
      title: 'Level lead', job: 'tests', goal: 'Be the level lead.', owns: ['level/**'], done_when: 'done', reply_with: 'one line',
      test_cmd: 'none: a test', chat: true, ...CLAUDE,
    });
    assertEquals(started[0], 200, JSON.stringify(started[1]));
    const id = String((started[1] as Json).helper);
    Deno.writeTextFileSync(gate, '');
    await until(() => box.swarm.registry.get(id)?.state === 'working', 'the lead working', 30);
    const chatOf = () => box.aib.connections.get(box.swarm.registry.get(id)!.chat.live) as Connection;
    await finish(chatOf());
    work(box, id, 'level/job1.txt');
    await pollUntil(box, 'job 1 landed', () => inMain(box, 'level/job1.txt') && box.swarm.registry.get(id)?.state === 'merged');
    const after = box.swarm.registry.get(id)!;
    assert(after.listed && !after.ended, 'the lead is still listed and not ended');
    assert(chatOf() && !chatOf().closed, 'its chat is still open');
    const lasting = after.chat.lasting;
    const sent = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'second job' });
    assertEquals(sent[0], 200, JSON.stringify(sent[1]));
    assertEquals(box.swarm.registry.get(id)!.chat.lasting, lasting, 'the same chat');
    await finish(chatOf());
    work(box, id, 'level/job2.txt');
    await pollUntil(box, 'job 2 landed', () => inMain(box, 'level/job2.txt') && box.swarm.registry.get(id)?.state === 'merged');
    assert(!chatOf().closed, 'still open after the second job');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});
