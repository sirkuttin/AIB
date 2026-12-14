/**
 * Owner's real night (D2, 2026-12-13), proven at the level the owner SEES (full box, _workflow_box.ts): a head chat with a listed lead.
 * The lead's work lands (merged). AIB's own notice then starts a turn in the lead, and it ends on a question after a long plan.
 * The owner saw nothing for hours. Asserted here:
 *   - the HEAD chat's own transcript got a report that holds the whole question (not cut, not bundled);
 *   - the attention log (the desktop notification the watcher sent) holds exactly one "needs" for the question;
 *   - the inbox, as the page reads it, shows the lead's question as a row that needs the owner.
 * The click target of that notification is notification_routing's own test, not this one.
 *
 * Run (from app): deno test -A ../work/deno/workflow_head_lead_question_e2e_test.ts
 */
import { assert, assertEquals } from "./_assert.ts";
import { pause, until } from "./_connection.ts";
import { runGit, write } from "./_worktree_fixtures.ts";
import { WorkflowBox } from "./_workflow_box.ts";
import type { Connection } from "../../app/server/acp/connection.ts";
import { pathOf } from "../../app/server/state/paths.ts";

const T = { sanitizeResources: false, sanitizeOps: false };
const PAD = "plan detail ".repeat(700); // ~8400 characters before the question
const QUESTION =
  "Plan B moves the whole level loader. Shall I go ahead with plan B?";

async function settle(c: Connection): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (c.busy && Date.now() < deadline) {
    for (const key of [...c.permissions.keys()]) c.permission(key, "yes");
    await pause(50);
  }
  assert(!c.busy, "the turn ended");
}

Deno.test({
  ...T,
  name:
    "workflow: a landed lead's notice-started turn ends on a question: the head's transcript has it whole, one notification, one inbox row",
  async fn() {
    await using box = await new WorkflowBox().start();
    box.swarm.autoLandHelpers = true;
    // the head chat and a listed lead (the owner's chat), started in the user's turn
    const main = await box.aib.connect(
      "claude",
      box.project,
      null,
      {},
    ) as Connection;
    const gate = pathOf(box.dir, "gate-head");
    await main.prompt(`gate:${gate}`);
    const { id, chat } = await box.helperOf(main, {
      chat: true,
      title: "Level lead",
    });
    Deno.writeTextFileSync(gate, "");
    await settle(main);
    await settle(chat);
    // the lead's job lands (merged), every report so far is delivered
    const h = box.swarm.registry.get(id)!;
    write(h.worktree.path, "level/job1.txt", "job 1\n");
    runGit(h.worktree.path, "add", "--", "level/job1.txt");
    runGit(h.worktree.path, "commit", "-q", "-m", "job 1");
    await until(
      async () => {
        await box.swarm.poll();
        const x = box.swarm.registry.get(id)!;
        return x.state === "merged" && !x.landing &&
          x.reports.every((r) => r.delivered);
      },
      "the lead landed",
      60,
    );
    await pause(1100); // turn ends are told to the second
    await box.quiet();
    const headBefore = box.headTranscript(main.id).length;
    const sentBefore = box.needsSent(chat.id).length;

    // 03:31: an AIB notice starts a turn in the landed lead; it ends on a question
    const [code] = await box.aib.liveCall("steer", {
      id: chat.id,
      text: `say:${PAD}\n\n${QUESTION}`,
      clientMessageId: "notice-d2",
    });
    assertEquals(code, 200);
    await settle(chat);

    // the head chat's transcript: the report with the whole question
    await until(
      async () => {
        await box.swarm.poll();
        for (const key of [...main.permissions.keys()]) {
          main.permission(key, "yes"); // the fake head asks to approve each report turn
        }
        return box.headTranscript(main.id).slice(headBefore).some((t) =>
          t.includes(QUESTION)
        );
      },
      "the head chat received the question",
      20,
    );
    const got = box.headTranscript(main.id).slice(headBefore).filter((t) =>
      t.includes(QUESTION)
    );
    assertEquals(got.length, 1, "the head received the question once");
    assert(
      !got[0].includes("characters cut from the middle"),
      "the question is not cut out of a long report",
    );
    assert(
      got[0].includes("Level lead"),
      `the report names the lead: ${got[0].slice(0, 200)}`,
    );

    // the owner's notification: exactly one "needs" for the lead's question
    await until(
      () => box.needsSent(chat.id).length > sentBefore,
      "a needs-you notification for the question",
      20,
    );
    await box.quiet(1500); // a duplicate would come within a poll or two
    const needs = box.needsSent(chat.id).slice(sentBefore);
    assertEquals(
      needs.map((f) => [f.kind, f.reason]),
      [["needs", "asks"]],
      `one "needs" for the question: ${
        JSON.stringify(box.attentionLog().slice(-4))
      }`,
    );
    assertEquals(
      box.shown.length,
      box.attentionLog().filter((s) => s.to === "desktop").length,
      "what the notifier was asked to show is what was logged",
    );

    // the inbox the page reads: the lead's question is a row that needs the owner
    const inbox = await box.inbox();
    const rows = (inbox.rows ?? []) as { key?: string; section?: string }[];
    const mine = rows.filter((r) => r.key === `claude:${chat.sessionId}`);
    assertEquals(
      mine.map((r) => r.section),
      ["needs"],
      `one Needs-you inbox row for the lead: ${
        JSON.stringify(inbox).slice(0, 1200)
      }`,
    );
    assert((await box.trayCount()) >= 1, "the tray counts it");
  },
});
