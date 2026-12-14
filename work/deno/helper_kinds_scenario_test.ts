/**
 * Owner rule 2026-12-11: "With respect to the main chat, a helper needs to work identically to a subagent. To the helper chat itself,
 * it should be able to do everything and work like a main chat session would in our app."
 *
 * Scenario through a real AIB (Aib, Swarm, real git, fake agents, the lifecycle invariant checker at the end):
 *   main chat -> an UNLISTED helper and a LISTED lead (both helpers of the main chat); each starts 2 native subagents that finish,
 *   then each uses its own AIB tools like a main chat:
 *     - the tool list it is served: publish, artifacts, doc, drawing (a main chat's), the helper tool's work and merge actions, no
 *       start action and no merge_into_project (the owner's two exceptions);
 *     - its subagents' finished work lands on ITS branch (never on the project's main branch), by itself, the way a main chat's lands
 *       on the main chat's branch;
 *     - a third subagent that was stopped is handled through its own unlanded_work (list, then land): it lands on its branch;
 *     - its own work is still unlanded: the main chat's work_list sees the helper's work, and the helper's own list shows only its subagents;
 *   and the main chat counts both helpers as working while they work.
 * Windows paths; the WSL flow is wsl_helpers_test.ts (fakes).
 */
import { assert, assertEquals } from './_assert.ts';
import { pause, until } from './_connection.ts';
import { runGit } from './_worktree_fixtures.ts';
import { assertInvariants } from './_invariants.ts';
import { Box } from './_helper_box.ts';
import { servedToolList } from '../../app/server/artifacts/mcp.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const files = (cwd: string): string[] => runGit(cwd, 'ls-tree', '-r', '--name-only', 'HEAD').split(/\r?\n/);
const actionsOf = (ctx: Json): string[] => {
  const t = servedToolList(ctx as never).find((x) => x.name === 'helper') as Json | undefined;
  return (((t?.inputSchema as Json | undefined)?.properties as Json | undefined)?.action as Json | undefined)?.enum as string[] ?? [];
};
const namesOf = (ctx: Json): string[] => servedToolList(ctx as never).map((t) => String(t.name));

Deno.test({
  ...T,
  name: 'main -> unlisted helper and listed lead: each starts 2 subagents and uses its AIB tools like a main chat; its subagents land like a main chat\'s',
  async fn() {
    await using box = new Box();
    // default mode: the fake's brief turn asks for approval and waits (a bypass head decides a helper's own requests by itself, so the turn would end at once)
    const main = await box.main('default');
    const plain = await box.helperOf(main, { title: 'Plain helper' });
    const lead = await box.helperOf(main, { title: 'Design lead' });
    await box.swarm.registry.patch(lead.id, { listed: true, byUser: true, listedAt: Date.now() / 1000 } as never);
    await box.swarm.poll();
    assertEquals(Number(main.attention().helpers), 2, 'the main chat counts both helpers as working with its subagents');

    // the tools each kind is served: a main chat's artifact tools, the helper tool without `start`, no merge_into_project
    const mainTools = namesOf({ main: true, worktree: true, restricted: false });
    for (const kind of ['plain', 'lead']) {
      const ctx = { nested: true, worktree: false, restricted: false };
      const names = namesOf(ctx);
      for (const n of ['publish', 'artifacts', 'doc', 'drawing', 'helper']) assert(names.includes(n) && mainTools.includes(n), `${kind}: ${n}`);
      assert(!names.includes('merge_into_project'), `${kind}: its work is landed by the chat that started it`);
      const actions = actionsOf(ctx);
      for (const a of ['work_list', 'work_land', 'work_diff', 'work_discard', 'merge']) assert(actions.includes(a), `${kind}: ${a}`);
      assert(!actions.includes('start'), `${kind}: a helper cannot start helpers`);
    }

    const mainBranch = (): string[] => files(box.project);
    for (const [kind, h] of [['plain', plain], ['lead', lead]] as const) {
      const record = box.swarm.registry.get(h.id)!;
      if (h.chat.busy) h.chat.cancel(); // the brief's turn is held by the fake
      await until(() => !h.chat.busy, `${kind} idle`, 20);
      // 2 subagents of this chat finish: they land on THIS chat's branch by themselves (like a main chat's on its own)
      const a = box.subagent(h.chat.id, `${kind}-a.txt`, 'a\n', { folder: record.worktree.path });
      const b = box.subagent(h.chat.id, `${kind}-b.txt`, 'b\n', { folder: record.worktree.path });
      const deadline = Date.now() + 40_000;
      while (Date.now() < deadline) {
        await box.swarm.poll();
        const now = files(record.worktree.path);
        if (now.includes(`${kind}-a.txt`) && now.includes(`${kind}-b.txt`)) break;
        await pause(150);
      }
      const onBranch = files(record.worktree.path);
      assert(onBranch.includes(`${kind}-a.txt`) && onBranch.includes(`${kind}-b.txt`), `${kind}: both subagents landed on its branch: ${onBranch.join(',')}`);
      assert(!mainBranch().includes(`${kind}-a.txt`), `${kind}: the subagent work did not reach the project's main branch by itself`);
      assertEquals(box.swarm.registry.get(a.id)?.state, 'merged', `${kind}: first subagent merged`);
      assertEquals(box.swarm.registry.get(b.id)?.state, 'merged', `${kind}: second subagent merged`);

      // a third subagent was stopped: it waits for its chat's own tools (list, then land), exactly as for a main chat
      const c = box.subagent(h.chat.id, `${kind}-c.txt`, 'c\n', { folder: record.worktree.path, state: 'stopped' });
      const listed = await box.swarm.tool(h.chat.id, 'unlanded_work', { action: 'list' });
      assertEquals(listed[0], 200, `${kind}: ${JSON.stringify(listed[1])}`);
      const landed = await box.swarm.tool(h.chat.id, 'unlanded_work', { action: 'land', work: c.id });
      assertEquals(landed[0], 200, `${kind}: land ${JSON.stringify(landed[1])}`);
      const again = Date.now() + 40_000;
      while (Date.now() < again && !files(record.worktree.path).includes(`${kind}-c.txt`)) {
        await box.swarm.poll();
        await pause(150);
      }
      assert(files(record.worktree.path).includes(`${kind}-c.txt`), `${kind}: the stopped subagent landed on its branch after work_land`);
      assert(!mainBranch().includes(`${kind}-c.txt`), `${kind}: still not on the project's main branch`);
    }

    // the helpers' own work is the main chat's to land: it sees both helpers' work, not their subagents' (those are on the helpers' branches)
    assertInvariants(box.state, (await box.aib.liveList()) as never);
  },
});
