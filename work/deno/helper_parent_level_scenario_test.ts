/**
 * Owner rule 2026-12-11: "With respect to the main chat, a helper needs to work identically to a subagent. To the helper chat itself,
 * it should be able to do everything and work like a main chat session would in our app."
 *
 * Scenarios through a real AIB (Aib, Swarm, real git, fake agents), nothing stubbed on the chat side:
 *   1. main -> helper -> its 2 native subagents at bypass, default and plan: the helper's level and each subagent call's outcome per step
 *      (bypass: nothing asks; default: asks as the parent would; plan: edits refused), the invariant checker at the end;
 *   2. the main chat lowers (then raises) its mode while its helper works: the helper and its subagents follow, mid-turn;
 *   3. a main chat in accept-edits: its own subagents' edits in their worktrees are not asked (every level, not only bypass);
 *   4. a helper reopened with a mode its agent refuses is closed again with a clear message, never run at another level;
 *   5. a helper's subagent finishes: it lands through the helper (onto the helper's branch), the helper's own tools retry it.
 */
import { assert, assertEquals } from './_assert.ts';
import { pause, until } from './_connection.ts';
import { runGit, write } from './_worktree_fixtures.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { assertInvariants } from './_invariants.ts';
import { currentModeOf } from '../../app/server/swarm/levels.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };

import { Box } from './_helper_box.ts';
export { Box };

const hit = (asked: string[], what: string) => asked.some((s) => s.includes(what));

Deno.test({
  ...T,
  name: 'helper levels: main -> helper -> subagents at bypass, default and plan: level and outcome of each call per step',
  async fn() {
    await using box = new Box();
    // bypass: nothing asks; a hard block still denies
    {
      const main = await box.main('bypassPermissions');
      const { chat } = await box.helperOf(main);
      assertEquals(box.modeOf(chat), 'agent-full-access');
      const r = await box.subagentCalls(chat, 'codex');
      assertEquals(r.asked, [], 'bypass: no card reaches the owner');
      for (const label of ['echo hi > out.txt', 'Edit made.txt', 'npm test']) assertEquals(r.got[label], 'allow_once', label);
      for (const label of ['Edit outside', 'pkill node']) assertEquals(r.got[label], 'reject_once', label);
    }
    // default (ask): the helper is at the parent's level exactly (owner 2026-12-12); a Claude helper asks like a subagent of that chat
    {
      const main = await box.main('default');
      const { chat } = await box.helperOf(main, { provider: 'claude', why: 'level scenario' });
      assertEquals(box.modeOf(chat), 'default');
      const r = await box.subagentCalls(chat, 'claude');
      assert(hit(r.asked, 'outside-'), 'default: the call the parent would ask about reaches the owner');
    }
    // default and a helper whose agent has no ask mode (Codex): the closest lower level, read-only, never a broader one
    {
      const main = await box.main('default');
      const { chat } = await box.helperOf(main);
      assertEquals(box.modeOf(chat), 'read-only');
      const r = await box.subagentCalls(chat, 'codex');
      assertEquals(r.got['Edit made.txt'], 'reject_once', 'read-only: an edit is refused');
    }
    // plan: the helper is read-only; a subagent's edits are refused (never asked), nothing is allowed that the parent could not do
    {
      const main = await box.main('plan');
      const { chat } = await box.helperOf(main);
      assertEquals(box.modeOf(chat), 'read-only');
      const r = await box.subagentCalls(chat, 'codex');
      assertEquals(r.got['Edit made.txt'], 'reject_once', 'plan: an edit in its worktree is refused');
      assertEquals(r.got['Edit outside'], 'reject_once', 'plan: an edit outside is refused');
      assert(!hit(r.asked, 'made.txt') && !hit(r.asked, 'outside-'), 'plan: edits are refused without a card');
    }
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'helper levels: main lowers its mode mid-work: the helper and its subagents follow (and follow it back up)',
  async fn() {
    await using box = new Box();
    const main = await box.main('bypassPermissions');
    const { id, chat } = await box.helperOf(main);
    assertEquals(box.modeOf(chat), 'agent-full-access');
    assert(chat.busy, 'the helper is working (its brief turn)');
    await main.changeSetting('mode', null, 'default');
    await box.swarm.poll();
    assertEquals(box.modeOf(chat), 'read-only', 'lowered at once, mid-turn (Codex has no ask mode: the closest lower level)');
    assertEquals(box.swarm.registry.get(id)!.chat.mode, 'read-only', 'its record follows');
    const low = await box.subagentCalls(chat, 'codex');
    assertEquals(low.got['Edit made.txt'], 'reject_once', 'its subagent now follows the lowered level (bypass would have allowed it)');
    await main.changeSetting('mode', null, 'plan');
    await box.swarm.poll();
    assertEquals(box.modeOf(chat), 'read-only');
    const plan = await box.subagentCalls(chat, 'codex');
    assertEquals(plan.got['Edit made.txt'], 'reject_once');
    // The helper's finished report is delivered to the main chat as a turn of its own (it may still be open here). A mode picked
    // during a turn is queued and takes effect when the turn ends (conn_turn.ts changeSetting), and the helper equals the main
    // chat's level as it stands, so end that turn first: the raise below then applies at once.
    if (main.busy) main.cancel();
    await until(() => !main.busy, 'the main chat is idle', 20);
    await main.changeSetting('mode', null, 'bypassPermissions');
    await box.swarm.poll();
    assertEquals(box.modeOf(chat), 'agent-full-access', 'raised again');
    const high = await box.subagentCalls(chat, 'codex');
    assertEquals(high.asked, []);
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'subagent levels: a chat in accept-edits (and a chat in the project folder): its subagents are decided at its level',
  async fn() {
    await using box = new Box();
    const edits = await box.main('acceptEdits');
    const a = await box.subagentCalls(edits, 'claude');
    assert(!hit(a.asked, 'made.txt'), 'accept-edits: an edit in the subagent worktree is not asked');
    assertEquals(a.got['Edit made.txt'], 'allow_once');
    assert(hit(a.asked, 'outside-'), 'accept-edits: an edit outside still asks like the parent');
    // a chat that works in the project folder (no copy of its own)
    const folder = await box.main('bypassPermissions', {});
    const b = await box.subagentCalls(folder, 'claude');
    assertEquals(b.asked, [], 'a project-folder chat at bypass: nothing asks');
    assertEquals(b.got['Edit made.txt'], 'allow_once');
    assertEquals(b.got['Edit outside'], 'reject_once');
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: 'reopen: a lead whose mode the agent refuses is closed again with a clear message, never run at another level',
  async fn() {
    await using box = new Box();
    const main = await box.main('bypassPermissions');
    // the user's turn is open in the main chat, so a lead (chat: true) is allowed
    const gate = pathOf(box.dir, 'gate-user');
    await main.prompt(`gate:${gate}`);
    const { id, chat } = await box.helperOf(main, { chat: true });
    Deno.writeTextFileSync(gate, '');
    await until(() => !main.busy, 'the main turn ended', 20);
    assertEquals(box.modeOf(chat), 'agent-full-access');
    chat.cancel();
    await until(() => !chat.busy, 'the lead idle', 20);
    await chat.close();
    const record = box.swarm.registry.get(id)!;
    assertEquals(record.chat.mode, 'agent-full-access');
    box.refuse = true; // the agent now takes no setting: its saved mode cannot be put back
    const sent = await box.swarm.tool(main.id, 'message_helper', { helper: id, text: 'next job' });
    assertEquals(sent[0], 409, JSON.stringify(sent[1]));
    const text = JSON.stringify(sent[1]);
    assert(text.includes('permission level') && text.includes('another level'), `a clear message: ${text}`);
    const open = [...box.aib.connections.values()].filter((c) => !c.closed && c.id !== main.id);
    assertEquals(open.length, 0, 'no chat runs at another level');
    box.refuse = false;
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

Deno.test({
  ...T,
  name: "a helper's subagent finishes: it lands on the helper's branch through the helper, and the helper has the tools to retry it",
  async fn() {
    await using box = new Box();
    const main = await box.main('bypassPermissions');
    const { id, chat } = await box.helperOf(main);
    const h = box.swarm.registry.get(id)!;
    chat.cancel();
    await until(() => !chat.busy, 'the helper idle', 20);
    // the helper's own tools (its own subagents' work): never start, the work actions and the subagent merge
    const tools = (await import('../../app/server/artifacts/mcp.ts')).servedToolList({ nested: true, restricted: false, worktree: false, main: false });
    const helperTool = tools.find((t) => t.name === 'helper') as Json | undefined;
    const actions = ((((helperTool?.inputSchema as Json)?.properties as Json)?.action as Json)?.enum ?? []) as string[];
    assert(actions.includes('work_land') && actions.includes('merge') && !actions.includes('start'), JSON.stringify(actions));
    // it handles the work of ITS subagents: the route does not refuse it as nested
    const listed = await box.swarm.tool(chat.id, 'unlanded_work', { action: 'list' });
    assertEquals(listed[0], 200, JSON.stringify(listed[1]));
    // a subagent of the helper wrote a file in its own worktree (a record AIB keeps like any chat's)
    const slug = 'sub-lead1';
    const subPath = pathOf(box.state, 'worktrees', 'subs', slug);
    Deno.mkdirSync(pathOf(box.state, 'worktrees', 'subs'), { recursive: true });
    runGit(h.worktree.path, 'worktree', 'add', '-q', '-b', `studio/${slug}`, subPath, 'HEAD');
    write(subPath, 'sub.txt', 'from the subagent\n');
    runGit(subPath, 'add', '-A');
    runGit(subPath, 'commit', '-q', '-m', 'sub work');
    const records = box.aib.subagents!;
    assert(!!records, 'the subagent records');
    const sid = 'sa_lead1';
    await records.addRecord({
      id: sid,
      kind: 'subagent',
      chat: chat.id,
      lasting: '',
      project: box.project,
      folder: h.worktree.path,
      slug,
      branch: `studio/${slug}`,
      path: subPath,
      snapshot: runGit(h.worktree.path, 'rev-parse', 'HEAD').trim(),
      tree: '',
      state: 'done',
      toolUseId: 'toolu_lead1',
      agentId: 'agentlead1',
      agentType: 'general-purpose',
      description: 'lead sub',
      createdAt: Date.now() / 1000,
      doneAt: Date.now() / 1000,
    } as never);
    box.swarm.autoLandHelpers = true;
    const deadline = Date.now() + 30_000;
    let landed = false;
    while (Date.now() < deadline && !landed) {
      await box.swarm.poll();
      landed = runGit(h.worktree.path, 'ls-tree', '-r', '--name-only', 'HEAD').split(/\r?\n/).includes('sub.txt');
      if (!landed) await pause(150);
    }
    assert(landed, "the subagent's file landed on the helper's branch");
    const onMain = runGit(box.project, 'ls-tree', '-r', '--name-only', 'main').split(/\r?\n/).includes('sub.txt');
    assert(!onMain, "it did not reach the project's main branch by itself: the helper's lead lands that");
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});

void currentModeOf;
