/**
 * Workflow w3 (owner 2026-12-14), proven at the level the owner SEES (full box, _workflow_box.ts): a head chat at bypassPermissions
 * with a listed lead (a helper). The lead's OWN session asks a Bash `rm -f $S/*`, a Skill and an AskUserQuestion; one of its
 * subagents asks a Bash edit and a Skill; and a hard-blocked `git worktree remove x` is asked. Asserted:
 *   - at bypass the Bash, subagent and Skill requests reach the owner nowhere: no inbox row, no "needs" in the attention log (desktop
 *     and push), tray count unchanged, no card in the lead's chat; each tool completes for the agent;
 *   - the hard block is denied with a reason, no card; the lead's AskUserQuestion shows exactly ONCE (inbox, attention log, tray);
 *   - the head lowered to ask (default): the lead follows, its Bash card is in its chat, in the attention log and the inbox, and the
 *     owner allows it through POST /api/live/permission (what the page calls), the tool completes;
 *   - the head raised back to bypass: asking again reaches nobody but the question.
 *
 * Run (from app): deno test -A ../work/deno/workflow_bypass_helper_e2e_test.ts
 */
import { assert, assertEquals } from "./_assert.ts";
import { pause, until } from "./_connection.ts";
import { WorkflowBox } from "./_workflow_box.ts";
import type { Connection } from "../../app/server/acp/connection.ts";
import { pathOf } from "../../app/server/state/paths.ts";

const T = { sanitizeResources: false, sanitizeOps: false };
type Json = Record<string, unknown>;
const RM = "rm -f $S/*";
const ASK = "AskUserQuestion";

const cards = (c: Connection) =>
  [...c.permissions].map(([key, p]) => ({
    key,
    title: String(
      (p.params as Record<string, Record<string, unknown>>).toolCall.title,
    ),
  }));

/** Start a turn of the fake that asks; returns where the outcomes (what the agent saw) will be written. */
async function ask(
  box: WorkflowBox,
  chat: Connection,
  kind: "main" | "sub",
): Promise<string> {
  const file = pathOf(
    box.dir,
    `${kind}-${Math.random().toString(36).slice(2)}.json`,
  );
  if (chat.busy) chat.cancel(); // the lead's brief turn is held by the fake
  await until(() => !chat.busy, "the lead's turn to end", 20);
  await chat.prompt(
    `${kind}-asks:claude:${file}`,
    `${kind}-${Math.random().toString(36).slice(2)}`,
  );
  return file;
}

async function outcomes(file: string): Promise<Record<string, string>> {
  await until(
    () => {
      try {
        return Deno.statSync(file).isFile;
      } catch {
        return false;
      }
    },
    "the agent saw every outcome",
    20,
  );
  return JSON.parse(Deno.readTextFileSync(file));
}

/** Answer a card the way the page does. */
async function answer(
  box: WorkflowBox,
  chat: Connection,
  key: string,
  option: string,
) {
  const [code] = await box.post("/api/live/permission", {
    id: chat.id,
    key,
    option,
  });
  assertEquals(code, 200, `answer ${key}`);
}

Deno.test({
  ...T,
  name:
    "workflow: bypass head, helper works: its own requests never reach the owner (inbox, notifications, tray); at ask they do",
  async fn() {
    await using box = await new WorkflowBox().start();
    const head = await box.main("bypassPermissions");
    const { chat } = await box.helperOf(head, {
      provider: "claude",
      why: "w3",
    });
    const mine = `claude:${chat.sessionId}`;
    const leadRows = async () =>
      (((await box.inbox()).rows ?? []) as { key?: string; section?: string }[])
        .filter((r) => r.key === mine).map((r) => r.section);
    // the fake ends its turn without a word after a rejected question, which AIB rightly shows as "stalled": not a permission, left out
    const leadNeeds = () =>
      box.needsSent(chat.id).filter((f) => f.reason !== "stalled");
    const leadKinds = async () =>
      (((await box.inbox()).rows ?? []) as { key?: string; kind?: string }[])
        .filter((r) => r.key === mine).map((r) => r.kind);
    assertEquals(
      box.modeOf(chat),
      "bypassPermissions",
      "the lead follows the head",
    );
    if (chat.busy) chat.cancel();
    await until(() => !chat.busy, "the lead's first turn to end", 20);
    // the head's own turns (the fake head asks to approve each report) are the head's business: finish them first so the
    // owner-visible numbers below are the lead's alone
    let pumping = true;
    const pump = (async () => {
      while (pumping) {
        for (const key of [...head.permissions.keys()]) {
          head.permission(key, "yes");
        }
        await pause(30);
      }
    })();
    try {
      const headDone = () =>
        until(
          () => !head.busy && head.permissions.size === 0,
          "the head's own turns to end",
          20,
        );
      await headDone();
      await box.quiet();
      await headDone();
      const calm = async (ms = 700) => {
        await box.quiet(ms);
        await headDone();
        await box.quiet(300);
      };
      const rows0 = await leadRows();
      assert(!rows0.includes("needs"), "no needs row before");
      const tray0 = await box.trayCount();
      const needs0 = leadNeeds().length;

      // 1) a subagent of the lead asks (Bash edit, Skill, and a question AIB refuses): nothing reaches the owner
      const subFile = await ask(box, chat, "sub");
      const sub = await outcomes(subFile);
      assertEquals(
        sub["echo hi > out.txt"],
        "allow_once",
        "the subagent Bash completes",
      );
      assertEquals(sub["Skill"], "allow_once", "the subagent Skill completes");
      assertEquals(chat.permissions.size, 0, "no card in the lead's chat");
      await calm(1500);
      assert(
        !(await leadRows()).includes("needs"),
        "no needs-you inbox row for the lead (a finished turn may show as review)",
      );
      assertEquals(leadNeeds().length, needs0, "no needs notification or push");
      assertEquals(await box.trayCount(), tray0, "tray unchanged");

      // 2) the lead's OWN session asks Bash rm, a hard block, a Skill and a question
      const mainFile = await ask(box, chat, "main");
      await until(
        () => cards(chat).some((c) => c.title === ASK),
        "the question card",
        20,
      );
      await pause(300);
      assertEquals(
        cards(chat).map((c) => c.title),
        [ASK],
        "only the question is a card in the lead's chat",
      );
      await until(
        () => leadNeeds().length > needs0,
        "a needs for the question",
        20,
      );
      await calm(1500);
      assertEquals(
        leadNeeds().slice(needs0).length,
        1,
        `exactly one needs for the lead: ${
          JSON.stringify(box.attentionLog().slice(-4))
        }`,
      );
      assertEquals(
        await leadRows(),
        ["needs"],
        "exactly one needs-you inbox row",
      );
      assertEquals(
        await box.trayCount(),
        tray0 + 1,
        "the tray counts the question once",
      );
      const askKind = (await leadKinds())[0];
      // the hard block: denied with a reason, never a card
      const note = chat.events.find((e) =>
        e.kind === "studio_note" &&
        String((e.data as Json).message).includes("git worktree remove")
      );
      assert(note, "the chat shows why AIB refused the hard-blocked command");
      await answer(box, chat, cards(chat)[0].key, "reject_once");
      const got = await outcomes(mainFile);
      assertEquals(got[RM], "allow_once", "the own-worktree rm completes");
      assertEquals(got["Skill"], "allow_once", "the Skill completes");
      assertEquals(
        got["worktree remove"],
        "reject_once",
        "the hard block is denied",
      );
      assertEquals(
        got[ASK],
        "reject_once",
        "the question was answered by the owner (the test)",
      );
      await calm();
      assertEquals(chat.permissions.size, 0, "the answered card is gone");
      assert(
        !(await leadKinds()).includes(askKind),
        "the answered question leaves the inbox as a question",
      );

      // 3) the head lowered to ask: the lead follows and its Bash reaches the owner
      let [code] = await box.post("/api/live/mode", {
        id: head.id,
        modeId: "default",
      });
      assertEquals(code, 200);
      await until(
        async () => (await box.swarm.poll(), box.modeOf(chat) === "default"),
        "the lead follows the head down",
        30,
      );
      const needs1 = leadNeeds().length;
      const file3 = await ask(box, chat, "main");
      await until(
        () => cards(chat).some((c) => c.title === RM),
        "the Bash card at ask level",
        20,
      );
      await until(
        () => leadNeeds().length > needs1,
        "a needs for the Bash card",
        20,
      );
      assert((await leadRows()).includes("needs"), "the inbox shows it");
      assert(
        (await leadKinds()).includes("approval"),
        `the inbox row is an approval: ${JSON.stringify(await leadKinds())}`,
      );
      assert((await box.trayCount()) >= tray0 + 1, "the tray counts it");
      const bash = cards(chat).find((c) => c.title === RM)!;
      await answer(box, chat, bash.key, "allow_once"); // the owner allows once, as the page does
      // whatever else the lead asked at this level is rejected so the turn can end
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        try {
          if (Deno.statSync(file3).isFile) break;
        } catch { /* not yet */ }
        for (const c of cards(chat)) {
          await answer(box, chat, c.key, "reject_once");
        }
        await pause(80);
      }
      const got3 = await outcomes(file3);
      assertEquals(
        got3[RM],
        "allow_once",
        "the Bash tool completes after the owner allowed it",
      );

      // 4) the head back at bypass: nothing reaches the owner again
      [code] = await box.post("/api/live/mode", {
        id: head.id,
        modeId: "bypassPermissions",
      });
      assertEquals(code, 200);
      await until(
        async () => (await box.swarm.poll(),
          box.modeOf(chat) === "bypassPermissions"),
        "the lead follows the head up",
        30,
      );
      await calm();
      const needs2 = leadNeeds().length;
      const file4 = await ask(box, chat, "main");
      await until(
        () => cards(chat).some((c) => c.title === ASK),
        "the question card",
        20,
      );
      await pause(300);
      assertEquals(
        cards(chat).map((c) => c.title),
        [ASK],
        "again only the question is a card",
      );
      await answer(box, chat, cards(chat)[0].key, "reject_once");
      const got4 = await outcomes(file4);
      assertEquals(got4[RM], "allow_once", "the Bash completes without asking");
      await calm(1500);
      assertEquals(
        leadNeeds().slice(needs2).length,
        1,
        "only the question made a needs this time",
      );
    } finally {
      pumping = false;
      await pump;
    }
  },
});
