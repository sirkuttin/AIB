/**
 * Owner 2026-12-11: "Why can't I see the subagents list of the leads? By leads I mean the helpers in the left sidebar."
 *
 * A lead is a helper chat the owner listed in the left chat list. It starts its own native subagents (Claude's Agent tool); AIB
 * records them like a main chat's (swarm-helpers.json: 26 and 25 subagent records of two real leads), but Activity never read a lead's
 * chat: a listed helper is no section of its own and was never asked for its subagents.
 *
 * Scenario (headless Chrome or Edge, a real AIB, scripted chats; skipped without a browser): main chat -> a listed lead helper -> the
 * lead starts 2 subagents:
 *   - both show in Activity under the lead's row (one level: the card's --depth is 1), with their state (working, then finished);
 *   - the same when the lead's own chat is open (focus moves only the accent; nothing is added, moved or resized);
 *   - the lead never becomes a section of its own;
 *   - the phone's chat answer for the lead lists the same two subagents (helpersOf of its state).
 * The lifecycle invariant checker runs at the end.
 *
 * Run (from app): deno test -A ../work/deno/lead_subagents_activity_e2e_test.ts
 */
import { assert, assertEquals } from './_assert.ts';
import { browserPath, Lab, ownerProblems, sleep } from './_scroll_lab.ts';
import { assertInvariants } from './_invariants.ts';
import { Registry } from '../../app/server/swarm/registry.ts';
import { helpersOf } from '../../app/server/remote/payloads.ts';

type Json = Record<string, unknown>;
const NOW = Date.now() / 1000;
const SEC = (key: string) => `#projectActivity > .sp-grp[data-key=${JSON.stringify(key)}]`;

const lead = (id: string, chatId: string, chatKey: string, parentId: string, parentKey: string, project: string, listed = true): Json => ({
  id,
  title: 'Design lead',
  project,
  parent: { live: parentId, lasting: parentKey },
  chat: { live: chatId, lasting: chatKey, provider: 'claude', model: '', mode: 'auto', label: 'Claude Code' },
  brief: { goal: 'g', owns: [], avoid: [], done_when: 'd', reply_with: 'r', test_cmd: 'none', read_only: false, context_files: [] },
  picked_by: 'main agent',
  rule: '',
  why: '',
  worktree: { path: '', branch: `studio/helper-${id}`, base: 'main', start: '' },
  state: 'working',
  reason: '',
  createdAt: NOW - 300,
  turnEndedAt: 'x', // a scripted chat: the swarm watcher never reports it
  cursor: 0,
  reports: [],
  merge: null,
  notes: [],
  ...(listed ? { listed: true, byUser: true, listedAt: NOW - 300 } : {}), // an unlisted helper is hidden from the chat lists, a lead is listed
});

const agentCall = (i: number) => ({
  u: { sessionUpdate: 'tool_call', toolCallId: `agent-${i}`, title: 'Agent', kind: 'think', status: 'pending', _meta: { claudeCode: { toolName: 'Agent' } } },
});
const subStarts = (name: string, title: string) => ({
  u: { sessionUpdate: 'subagent_update', sessionId: name, title, capabilities: { cancel: {} }, state: { state: 'running' } },
});
const subEnds = (name: string, title: string) => ({
  u: { sessionUpdate: 'subagent_update', subagent: { sessionId: name, description: title, state: 'completed' } },
});

interface Rows {
  section: boolean;
  leadAt: number;
  kids: { key: string; at: number; depth: string; working: boolean }[];
  leadSection: boolean;
  width: number;
}
const READ = (main: string, lead: string) => `(() => {
  const sec = document.querySelector(${JSON.stringify(SEC(main))});
  const out = { section: !!sec, leadAt: -1, kids: [], leadSection: !!document.querySelector(${JSON.stringify(SEC(lead))}) || !!document.querySelector('#projectActivity .sp-idle[data-key=' + JSON.stringify(${JSON.stringify(lead)}) + ']'), width: document.getElementById('subagentsPane').getBoundingClientRect().width };
  if (!sec) return out;
  const cards = [...sec.querySelectorAll('.subagent-card')];
  cards.forEach((b, at) => {
    const t = b.querySelector('.sa-title');
    if (t && t.textContent === 'Design lead') out.leadAt = at;
    else if (/^child-/.test(b.dataset.key || '')) out.kids.push({ key: b.dataset.key, at, depth: b.style.getPropertyValue('--depth'), working: b.classList.contains('sa-working') });
  });
  return out;
})()`;

// Owner rule 2026-12-11: a helper chat starts its own subagents like a main chat, listed or not: both kinds show the same.
for (const listed of [true, false]) {
Deno.test({
  name: `lead_subagents_activity_e2e: ${listed ? "a listed lead's" : "an UNLISTED helper's"} 2 subagents show under its row in Activity (main view and its chat open), then finished; the phone lists them`,
  ignore: !browserPath,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const lab = await Lab.open(1600, 900, undefined, { fastList: true });
    try {
      const page = lab.page;
      const registry = new Registry(lab.fx.state);
      // a second Lab in one browser run sometimes misses the first click on a sidebar row: click again (the same real click)
      const selectChat = async (c: { key: string }) => {
        for (let i = 0; ; i++) {
          try {
            return await lab.select(c);
          } catch (error) {
            if (i >= 2) throw error;
          }
        }
      };
      const main = await lab.chat();
      await main.start();
      main.say('MAINEND');
      const lc = await lab.chat();
      await lc.start();
      lc.say('LEADEND');
      const id = 'h_lead0001';
      await registry.update(id, () => lead(id, lc.id, lc.key, main.id, main.key, lab.fx.workspace, listed) as never);
      // the lead starts two native subagents (the Agent tool), the way a main chat does
      lc.step(agentCall(1), subStarts('child-1', 'Alpha job'), agentCall(2), subStarts('child-2', 'Beta job'));
      await selectChat(main);
      const read = (): Promise<Rows> => page.eval<Rows>(READ(main.key, lc.key));
      const wait = async (what: string, ok: (r: Rows) => boolean): Promise<Rows> => {
        let r: Rows | null = null;
        const until = Date.now() + 30_000;
        while (Date.now() < until) {
          r = await read();
          if (ok(r)) return r;
          await sleep(250);
        }
        throw new Error(`${what}: ${JSON.stringify(r)}`);
      };
      const both = (working: boolean) => (r: Rows) =>
        r.section && r.leadAt >= 0 && r.kids.length === 2 && r.kids.every((k) => k.at > r.leadAt && k.depth === '1' && k.working === working);

      // (b) the project-wide Activity: both under the lead's row, working
      const first = await wait('both subagents under the lead, working', both(true));
      assert(!first.leadSection, 'the lead is a row, never a section of its own');
      // (a) the lead's own chat open: the same rows, nothing added or resized
      if (listed) await lab.select(lc);
      else { // an unlisted helper has no sidebar row: its chat opens from its main chat's Activity row or a direct link
        const find = `StudioChat.state.conversations.find((c) => c.key === ${JSON.stringify(lc.key)} || (c.live && c.live.id === ${JSON.stringify(lc.id)}))`;
        await page.waitFor(`!!${find}`, 20000, "helper chat listed in the page");
        await page.eval(`StudioChat.openConversation(${find})`);
        await page.waitFor(`!!document.querySelector("#messages > *")`, 20000, "helper chat open");
      }
      const open = await wait('the same with the lead open', both(true));
      assertEquals(open.width, first.width, 'the right panel keeps its width when the open chat changes');
      assertEquals(open.kids.map((k) => k.key), first.kids.map((k) => k.key), 'same rows, same order');
      assert(!open.leadSection, 'still no section of its own for the lead');

      // the phone's answer for the lead lists the same two subagents (its helpers list reads the chat's own state)
      const st = await lab.web.state(lc.id);
      const phone = helpersOf((st as Json).subagents, (st as Json).subagentWorktrees);
      assertEquals(phone.helpers.map((h) => h.title).sort(), ['Alpha job', 'Beta job'], JSON.stringify(phone));

      // they finish: still under the lead's row, as finished (never dropped), and the lead ends
      lc.step(subEnds('child-1', 'Alpha job'), subEnds('child-2', 'Beta job'));
      lc.end();
      await registry.patch(id, { state: 'done', endedAt: NOW } as never);
      await selectChat(main);
      const done = await wait('finished rows still under the lead', (r) => r.section && r.kids.length + (r.leadAt >= 0 ? 1 : 0) >= 1 && r.kids.every((k) => !k.working));
      assert(!done.leadSection, 'no section for the lead after it finished');
      const after = helpersOf(((await lab.web.state(lc.id)) as Json).subagents);
      assertEquals(after.helpers.map((h) => h.state === 'completed').length, 2, JSON.stringify(after));
      assert(page.errors.length === 0, `console errors: ${page.errors.join(' | ')}`);
      assertInvariants(lab.fx.state);
      const owner = await ownerProblems(page);
      assert(!owner, owner);
    } finally {
      await lab.close();
    }
  },
});
}
