/**
 * Owner workflows w1 and w13 (workflow_ledger.json), proven at the level the owner SEES, in one run:
 *   w1  a head chat starts 3 listed leads -> they work, land and keep working -> reports and questions reach the head -> the owner is
 *       notified -> clicks -> lands on the right chat in the right window.
 *   w13 a notification click with 2+ windows or a pop-out goes to the right window.
 *
 * The full box (_workflow_box.ts: real Aib, Swarm, web server, attention watcher; fake agents; real git) plus the click rig of
 * notify_click_path_test.ts (_notify_click_rig.ts: a real DesktopApp on a fake shell, the real startWindowsToasts over a fake toast
 * helper, the real notify-ui.js answering for each window). The box's desktop notifier IS the app's DesktopNotifications, so every
 * notification the watcher decides goes through the real toast route, and the click uses the toast the watcher's own target made.
 * No hand-made target.
 *
 *   1. two windows: the main window and project window W2 (owns project P); the head chat lives in P;
 *   2. the head starts 3 listed leads (A, B, C); each lands job 1 (merged); each then gets job 2 by a message from the head;
 *   3. A ends job 2 with a status report and no question; B ends with a real question; C ends job 2 with a report, lands, and then an
 *      AIB notice starts a turn in the landed C, which ends with a report;
 *   4. the head's transcript has exactly one report per lead turn, B's question whole and uncut; the attention log has exactly one "needs"
 *      (B's question) and none for the reports; the inbox count equals the tray count;
 *   5. the click on B's notification goes through the toast click path: W2 answers "mine" and shows B's row; the main window never takes it;
 *      a pop-out of B's chat, once open, gets the chat itself; assertInvariants at the end.
 *
 * Run (from app): deno test -A ../work/deno/workflow_head_leads_notify_click_e2e_test.ts
 */
import { assert, assertEquals } from "./_assert.ts";
import { pause, until } from "./_connection.ts";
import { assertInvariants } from "./_invariants.ts";
import { runGit, write } from "./_worktree_fixtures.ts";
import { WorkflowBox } from "./_workflow_box.ts";
import {
  captureLog,
  fakeHelper,
  launchOf,
  makeApp,
  until as untilClick,
  withToasts,
} from "./_notify_click_rig.ts";
import { WINDOWS_FILE } from "../../app/server/desktop/windows.ts";
import type { Connection } from "../../app/server/acp/connection.ts";
import { pathOf } from "../../app/server/state/paths.ts";
import { blockedCount } from "../../app/server/attention/inbox_rules.ts";

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const PAD = "plan detail ".repeat(700); // ~8400 characters before the question
const QUESTION =
  "Plan B moves the whole level loader. Shall I go ahead with plan B?";
const LEADS = [
  { name: "A", title: "Level lead", owns: "level" },
  { name: "B", title: "Design lead", owns: "design" },
  { name: "C", title: "Tech lead", owns: "tech" },
];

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
    "workflow w1+w13: head with 3 listed leads, reports and one question reach the head, one notification, its click lands on the right chat in the right window",
  async fn() {
    await using box = await new WorkflowBox().start();
    box.swarm.autoLandHelpers = true;
    const appDir = Deno.makeTempDirSync({ prefix: "aib-wf-click-" });
    const cap = captureLog();
    // 1. two windows: the main window and W2, which owns project P (the box's project)
    const P = { key: "p:wfproj", name: "wfproj", path: box.project };
    const m = await makeApp(appDir, {
      v: 1,
      lastFocused: "m",
      windows: [
        { id: "m", kind: "main", width: 1000, height: 700 },
        { id: "w2", kind: "project", project: P, width: 900, height: 700 },
      ],
    });
    assert(Deno.statSync(pathOf(appDir, WINDOWS_FILE)).isFile);
    const helper = fakeHelper();
    const route = await withToasts(appDir, m.app, helper);
    // the box's desktop notifier is the real app's: the watcher's notifications go through the real toast route
    box.ctx.desktopNotify = m.app.notifications;
    // The owner's defaults: the flood guard (6 per 30 s) is on and the setting is "Needs you + To review" (notifyFor "both"), so the
    // lead reports are finished-turn notifications that group with B's question within 60 s. B's click must still open B's chat.
    // the page's answer (K6): a project window owns the chats of its project; the main window does not show them
    const ownKeys = new Set<string>();
    m.byId("w2").mayOpen = (key) => ownKeys.has(key);
    m.byId("m").mayOpen = (key) => !ownKeys.has(key);
    try {
      // 2. the head (in P) starts three listed leads
      const main = await box.aib.connect(
        "claude",
        box.project,
        null,
        {},
      ) as Connection;
      // W2 shows chats (the owner reads them there, the window not in front): the watcher leaves a chat that is open in a window out
      // of the desktop notifications, as in production. While the fixture chats set up (their first turns ask to approve, the fake
      // head asks to approve every report turn) all are "open" there; when the night starts only the head stays, so only the chats the
      // owner is not looking at can notify him. W2 never reports the leads open again.
      let openKeys: string[] = [`claude:${main.sessionId}`];
      const showHead = () =>
        box.ctx.presence.reportWindow({
          w: "w2",
          kind: "project",
          project: { key: P.key, name: P.name },
          focused: false,
          idleMs: 0,
          open: openKeys,
        });
      showHead();
      const gate = pathOf(box.dir, "gate-head");
      await main.prompt(`gate:${gate}`);
      const leads: { id: string; chat: Connection; key: string }[] = [];
      for (const l of LEADS) {
        const { id, chat } = await box.helperOf(main, {
          chat: true,
          title: l.title,
          owns: [`${l.owns}/**`],
        });
        leads.push({ id, chat, key: `claude:${chat.sessionId}` });
        openKeys.push(`claude:${chat.sessionId}`);
        showHead();
      }
      Deno.writeTextFileSync(gate, "");
      await settle(main);
      for (const l of leads) await settle(l.chat);
      ownKeys.add(`claude:${main.sessionId}`);
      for (const l of leads) ownKeys.add(l.key);
      for (const l of leads) {
        assert(
          box.swarm.registry.get(l.id)!.listed,
          `${l.id} is a listed lead`,
        );
      }
      const headPoll = async () => {
        showHead();
        await box.swarm.poll();
        for (const key of [...main.permissions.keys()]) {
          main.permission(key, "yes"); // the fake head asks to approve each report turn
        }
      };
      const job = (i: number, n: number) => {
        const h = box.swarm.registry.get(leads[i].id)!;
        write(h.worktree.path, `${LEADS[i].owns}/job${n}.txt`, `job ${n}\n`);
        runGit(h.worktree.path, "add", "--", `${LEADS[i].owns}/job${n}.txt`);
        runGit(h.worktree.path, "commit", "-q", "-m", `job ${n}`);
      };
      const landed = async (i: number) =>
        await until(
          async () => {
            await headPoll();
            const x = box.swarm.registry.get(leads[i].id)!;
            return x.state === "merged" && !x.landing &&
              x.reports.every((r) => r.delivered);
          },
          `${LEADS[i].title} landed`,
          60,
        );
      // job 1 of each lead lands
      for (const i of leads.keys()) job(i, 1);
      for (const i of leads.keys()) await landed(i);
      await pause(1100); // turn ends are told to the second
      // the head has read all three job-1 reports (its report turns are approved as they come); then the owner's night starts
      await until(
        async () => {
          await headPoll();
          return !main.busy &&
            box.headTranscript(main.id).filter((t) =>
                t.startsWith("[AIB helper report")
              ).length >= 3;
        },
        "the head read the three job-1 reports",
        30,
      );
      await box.quiet();
      openKeys = [`claude:${main.sessionId}`]; // the night starts: the owner reads the head only
      showHead();
      const headBefore = box.headTranscript(main.id).length;
      const sentBefore = box.attentionLog().length;

      // 3. job 2, one lead after the other (the head's message), then the lead's turn
      const reportOf = (marker: string) =>
        box.headTranscript(main.id).slice(headBefore).filter((t) =>
          t.includes(marker)
        );
      const message = async (i: number, text: string) => {
        const sent = await box.swarm.tool(main.id, "message_helper", {
          helper: leads[i].id,
          text,
        });
        assertEquals(sent[0], 200, JSON.stringify(sent[1]));
      };
      const reported = (marker: string) =>
        until(
          async () => {
            await headPoll();
            return reportOf(marker).length > 0;
          },
          `the head got the report holding "${marker.slice(0, 30)}"`,
          30,
        );
      const A_DONE = "A-JOB2-STATUS: the level loader is done and committed.";
      const C_DONE = "C-JOB2-STATUS: the tech tooling is done and committed.";
      const C_NOTICE =
        "C-NOTICE-STATUS: nothing more to change after the landing.";
      // A: a status report, no question
      await message(0, `say:${A_DONE}`);
      await settle(leads[0].chat);
      job(0, 2);
      await reported(A_DONE);
      await landed(0);
      await pause(1100);
      // B: a real question after a long plan
      await message(1, `say:${PAD}\n\n${QUESTION}`);
      await settle(leads[1].chat);
      await reported(QUESTION);
      await pause(1100);
      // C: job 2 with a report, it lands; then an AIB notice starts a turn in the landed lead, and it ends with a report
      await message(2, `say:${C_DONE}`);
      await settle(leads[2].chat);
      job(2, 2);
      await reported(C_DONE);
      await landed(2);
      await pause(1100);
      const [code] = await box.aib.liveCall("steer", {
        id: leads[2].chat.id,
        text: `say:${C_NOTICE}`,
        clientMessageId: "notice-c",
      });
      assertEquals(code, 200);
      await settle(leads[2].chat);
      await reported(C_NOTICE);
      await box.quiet(1500); // a duplicate report or notification would come within a poll or two
      await headPoll();

      // 4. what the head received: one report per lead turn, B's question whole
      for (const marker of [A_DONE, C_DONE, C_NOTICE]) {
        assertEquals(
          reportOf(marker).length,
          1,
          `the head got "${marker.slice(0, 20)}" exactly once: ${
            JSON.stringify(reportOf(marker).map((t) => t.slice(0, 120)))
          }`,
        );
      }
      const q = reportOf(QUESTION);
      assertEquals(q.length, 1, "the head got B's question exactly once");
      assert(
        !q[0].includes("characters cut from the middle"),
        "the question is not cut out of a long report",
      );
      assert(
        q[0].includes(LEADS[1].title),
        `the report names the lead: ${q[0].slice(0, 200)}`,
      );
      assert(
        !reportOf(C_DONE)[0].includes(C_NOTICE) &&
          !reportOf(C_NOTICE)[0].includes(C_DONE),
        "C's two turns are two reports, not a bundle",
      );
      assert(
        !reportOf(A_DONE)[0].includes(QUESTION),
        "A's report is A's alone",
      );

      // the attention log: exactly one "needs" among the leads, B's question; none for A's or C's reports
      const needs = box.attentionLog().slice(sentBefore).filter((s) =>
        s.to === "desktop" || s.to === "push"
      ).flatMap((s) => s.fires).filter((f) => f.kind === "needs");
      const leadNeeds = needs.filter((f) => f.chat !== main.id);
      assertEquals(
        leadNeeds.map((f) => [f.chat, f.reason]),
        [[leads[1].chat.id, "asks"]],
        `one "needs" for B's question and none for the reports: ${
          JSON.stringify(box.attentionLog().slice(sentBefore))
        }`,
      );
      // (the fake head asks to approve every report turn, a fixture habit answered at once; they are the only other "needs" there is)
      assertEquals(
        needs.filter((f) => f.chat === main.id && f.reason !== "approval"),
        [],
        "the head chat had no other kind of needs",
      );
      const desktop = box.attentionLog().filter((s) => s.to === "desktop");
      // (the flood guard may drop a finished-turn notification, never one that needs the owner)
      assert(
        helper.shown.length <= desktop.length,
        "the toast route shows no more than the watcher sent",
      );

      // the inbox the page reads equals the tray number
      const inbox = await box.inbox();
      const rows = (inbox.rows ?? []) as { key?: string; section?: string }[];
      const needRows = rows.filter((r) => r.section === "needs");
      assertEquals(
        needRows.map((r) => r.key),
        [leads[1].key],
        `B's question is the one Needs-you row: ${
          JSON.stringify(inbox).slice(0, 1200)
        }`,
      );
      const list = await box.aib.liveList() as { connections?: Json[] };
      assertEquals(
        needRows.length,
        blockedCount(
          (list.connections ?? []) as never,
          {},
          Date.now() / 1000,
          box.ctx.presence.openOnPc(),
        ),
        "the inbox count equals the tray count",
      );
      assertEquals(await box.trayCount(), needRows.length);

      // 5. the click on B's notification: the toast the watcher's own target made
      // B's question may be folded into a group of finished-turn notices (60 s): every notification that carries B's question (the
      // last one is the group as the owner sees it) must target B's chat.
      const sentB = desktop.filter((s) =>
        s.fires.some((f) => f.kind === "needs" && f.chat === leads[1].chat.id)
      );
      assert(sentB.length > 0, "B's question was notified");
      const target = (sentB[sentB.length - 1].text as Json).target as Json;
      assertEquals(
        target?.key,
        leads[1].key,
        "the watcher's target is B's chat",
      );
      const toast = [...helper.shown].reverse().find((t) =>
        launchOf(t.xml).includes(encodeURIComponent(leads[1].key)) ||
        launchOf(t.xml).includes(leads[1].key)
      );
      assert(toast, "the toast of B's notification was shown (never dropped)");
      const launch = launchOf(toast.xml);
      assert(
        launch.includes(encodeURIComponent(leads[1].key)) ||
          launch.includes(leads[1].key),
        `the toast's click carries B's chat: ${launch}`,
      );
      for (const w of m.windows) w.opened.length = 0;
      helper.click(launch);
      await untilClick(
        "a window opened it",
        () => m.windows.some((w) => w.opened.length > 0),
      );
      assertEquals(
        m.byId("w2").opened,
        [{ type: "inbox", key: leads[1].key }],
        "W2, the owner of project P, answers mine and shows B's row",
      );
      assertEquals(m.byId("m").opened, [], "the main window never takes it");
      const log = cap.lines.join("\n");
      for (
        const step of [
          "toast click received",
          "toast click open",
          "notify click",
          "opened inbox, now, w2",
        ]
      ) {
        assert(log.includes(step), `the click log has "${step}":\n${log}`);
      }

      // a pop-out of B's chat, once open, gets the chat itself
      const out = await m.app.desktopWindows.open(
        { chat: { key: leads[1].key, project: P.key, title: LEADS[1].title } },
        "w2",
      );
      const pop = m.byId(out.w);
      pop.href = `http://127.0.0.1:8891/`;
      pop.emit("load");
      for (const w of m.windows) w.opened.length = 0;
      helper.click(launch);
      await untilClick(
        "the pop-out opened it",
        () => m.windows.some((w) => w.opened.length > 0),
      );
      assertEquals(
        pop.opened,
        [{ type: "chat", key: leads[1].key }],
        "the pop-out gets the chat itself",
      );
      assertEquals(
        m.byId("w2").opened,
        [],
        "W2 is not used while a pop-out shows the chat",
      );
      assertEquals(m.byId("m").opened, [], "the main window never takes it");

      assertInvariants(box.state, (await box.aib.liveList()) as never);
    } finally {
      cap.stop();
      route.stop();
      m.app.stop();
      await pause(20);
      await Deno.remove(appDir, { recursive: true }).catch(() => {});
    }
  },
});
