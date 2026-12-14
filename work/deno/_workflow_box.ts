/**
 * The FULL box of the workflow scenarios: _helper_box.ts (a real Aib over a temp state folder and a real git project, fake agents) plus
 * every outward surface the owner looks at, built the way production builds them (main.ts):
 *   - the real in-process web server (makeContext + WebServer) over the same Aib and the same stores;
 *   - startAttention (the AttentionWatcher and Notifier) with AIB_TEST_ATTENTION_LOG set to a temp file, and a test desktop
 *     notifier, so every desktop notification and phone push is recorded instead of shown;
 *   - the inbox service, presence, read state;
 *   - the Swarm made through web/aib_routes.ts swarmOf(ctx) (its own settings, naming, announce hook and watcher), never by hand.
 * Not a test file. Windowless: nothing is shown on any screen, no port other than the box's own (port 0) is opened.
 *
 * WHEN TO USE IT: a test of an owner workflow ("the head has three leads, they land, the owner is told, the owner clicks, ...") that
 * has to prove what the owner SEES. The lighter Box in _helper_box.ts is for helper rules that need no outward surface.
 *
 * WHY ASSERTIONS ARE ON WHAT THE OWNER SEES: the bugs the owner kept finding passed tests that called swarm.poll() and read registry
 * flags such as `reports.delivered`. A flag can say "delivered" while the head chat never received the text, or received it cut, and
 * a registry can say "waiting" while no notification, inbox row or tray count ever shows it. So assert on the head chat's own
 * transcript (headTranscript), the notifications and pushes that were sent (attentionLog), the inbox as the page reads it (inbox), the
 * tray number (trayCount) and Activity as the page reads it (swarmView). Registry state is for steering a test, never for the verdict.
 *
 * Accessors: headTranscript(chatId), attentionLog(), inbox(), trayCount(), swarmView(chatId?). Helpers: get(path), post(path, body),
 * quiet() (let the watcher and notifier finish what they have). Option `prepareFixtures: true` also runs the agents' real connect-time
 * setup on the fakes (AIB_TEST_PREPARE_FIXTURES=1, in a throwaway home) for tests about hooks and holds. The watcher's settle (20 s in
 * production, before a finished turn or a question is announced) is 1 s here (option settleMs); a test of the real wait sets it.
 */
import { Box } from "./_helper_box.ts";
import { pause } from "./_connection.ts";
import { pathOf } from "../../app/server/state/paths.ts";
import {
  makeContext,
  type WebContext,
  WebServer,
} from "../../app/server/web/server.ts";
import { swarmOf } from "../../app/server/web/aib_routes.ts";
import {
  type AttentionWatcher,
  startAttention,
} from "../../app/server/attention/watcher.ts";
import { blockedCount } from "../../app/server/attention/inbox_rules.ts";
import { DesktopNotifications } from "../../app/server/desktop/notify.ts";
import type { UpdateService } from "../../app/server/desktop/updater.ts";
import type { Connection } from "../../app/server/acp/connection.ts";

type Json = Record<string, unknown>;

/** One line of AIB_TEST_ATTENTION_LOG: `to` is desktop, push, banner or read; `fires` are the decisions behind it. */
export interface Sent {
  to: string;
  text: Json;
  fires: {
    kind: string;
    reason?: string;
    chat: string;
    key: string;
    title?: string;
    what?: string;
  }[];
  at: number;
  device?: string;
}

const HOME_VARS = [
  "HOME",
  "USERPROFILE",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "GEMINI_CLI_HOME",
];
const ENV = [
  "AIB_TEST_ATTENTION_LOG",
  "AIB_TEST_SETTLE_MS",
  "AIB_TEST_PREPARE_FIXTURES",
  ...HOME_VARS,
];

export class WorkflowBox extends Box {
  ctx!: WebContext;
  web!: WebServer;
  port = 0;
  watcher!: AttentionWatcher;
  /** What the test desktop notifier was asked to show: [title, body]. */
  readonly shown: [string, string][] = [];
  readonly logFile: string;
  #before = new Map<string, string | undefined>();
  #web = false;

  constructor(
    readonly options: { prepareFixtures?: boolean; settleMs?: number } = {},
  ) {
    super({ swarm: false });
    this.logFile = pathOf(this.dir, "attention.log");
    for (const name of ENV) this.#before.set(name, Deno.env.get(name));
    Deno.env.set("AIB_TEST_ATTENTION_LOG", this.logFile);
    Deno.env.set("AIB_TEST_SETTLE_MS", String(options.settleMs ?? 1000)); // production waits 20 s before it announces a finished turn or a question
    if (options.prepareFixtures) {
      Deno.env.set("AIB_TEST_PREPARE_FIXTURES", "1");
      const home = pathOf(this.dir, "home");
      Deno.mkdirSync(home, { recursive: true });
      for (const name of HOME_VARS) Deno.env.set(name, home);
    }
  }

  /** The server, the watcher and the swarm up, as main.ts brings them up. Call once, right after `new`. */
  async start(): Promise<this> {
    const state = this.state;
    this.ctx = makeContext({
      stateDir: state,
      host: this.aib,
      updates: {} as UpdateService,
      webInstanceId: this.aib.instanceId,
      cliPort: 0,
      // no saved transcripts in this data folder (the page's /api/sessions)
      transcripts: {
        root: state,
        sessions: () => Promise.resolve([]),
        agents: () => Promise.resolve([]),
        sessionCwd: () => Promise.resolve(null),
      } as never,
      claudeProjects: state,
      ompSessions: state,
      shutdown: () => {},
      stores: {
        conversations: this.aib.conversations,
        projectPrefs: this.aib.projectPrefs,
        readState: this.aib.readState,
        settings: this.aib.settings,
      },
      keepAwakeBackend: null,
      logonStartWriter: null,
    });
    this.ctx.desktopNotify = new DesktopNotifications(
      {
        mechanism: "test",
        show: (
          title,
          body,
        ) => (this.shown.push([title, body]), Promise.resolve({ shown: true })),
      },
      () => {},
    );
    this.web = new WebServer(this.ctx);
    this.port = await this.web.listen(0);
    this.#web = true;
    this.watcher = startAttention(this.ctx, { pollMs: 200 });
    this.swarm = swarmOf(this.ctx);
    this.swarm.ctx.announce = (news) => this.watcher.announce(news);
    this.swarm.openMs = 30_000;
    return this;
  }

  // ---- what the owner sees --------------------------------------------------------------------------------------------------

  /** The user turns the chat received, in order (what an agent is told: the owner's words, AIB's reports and notices). */
  headTranscript(chatId: string): string[] {
    const chat = this.aib.connections.get(chatId) as Connection | undefined;
    if (!chat) throw new Error(`no open chat ${chatId}`);
    return chat.events.filter((e) => e.kind === "user").map((e) =>
      String((e.data as Json | undefined)?.text ?? "")
    );
  }

  /** Every notification and push the watcher sent so far (parsed AIB_TEST_ATTENTION_LOG lines). */
  attentionLog(): Sent[] {
    let text = "";
    try {
      text = Deno.readTextFileSync(this.logFile);
    } catch { /* nothing sent yet */ }
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Sent);
  }

  /** The "needs you" decisions among the sent notifications (one per desktop/push line's fire), for a chat when given. */
  needsSent(chat?: string): Sent["fires"] {
    return this.attentionLog().filter((s) =>
      s.to === "desktop" || s.to === "push"
    ).flatMap((s) => s.fires)
      .filter((f) => f.kind === "needs" && (!chat || f.chat === chat));
  }

  /** GET /api/live/inbox as the page reads it (a fresh look). */
  async inbox(): Promise<Json> {
    const [status, body] = await this.get("/api/live/inbox?fresh=1");
    if (status !== 200) {
      throw new Error(`inbox ${status}: ${JSON.stringify(body)}`);
    }
    return body;
  }

  /** The tray's "needs you" number (main.ts trayCounts: the chats open in a window are left out). */
  async trayCount(): Promise<number> {
    const list = await this.aib.liveList() as { connections?: Json[] };
    return blockedCount(
      (list.connections ?? []) as never,
      {},
      Date.now() / 1000,
      this.ctx.presence.openOnPc(),
    );
  }

  /** GET /api/live/swarm (Activity's source; its states come from lifecycle stateOf), for one chat's helpers when given. */
  async swarmView(chatId?: string): Promise<Json> {
    const [status, body] = await this.get(
      `/api/live/swarm${
        chatId ? `?conversationId=${encodeURIComponent(chatId)}` : ""
      }`,
    );
    if (status !== 200) {
      throw new Error(`swarm ${status}: ${JSON.stringify(body)}`);
    }
    return body;
  }

  async get(path: string): Promise<[number, Json]> {
    return await this.#call("GET", path);
  }

  async post(path: string, body: Json = {}): Promise<[number, Json]> {
    return await this.#call("POST", path, body);
  }

  async #call(
    method: string,
    path: string,
    body?: Json,
  ): Promise<[number, Json]> {
    const headers: Record<string, string> = {
      "X-Studio-Token": this.ctx.token,
      Origin: `http://127.0.0.1:${this.port}`,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: Json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch { /* not JSON */ }
    return [r.status, json];
  }

  /** Let the watcher look twice and the notifier send what it has (a notification is sent after the look that decided it). */
  async quiet(ms = 700): Promise<void> {
    await pause(ms);
    await this.swarm.poll();
    await this.watcher.poll();
    await pause(100);
  }

  override async [Symbol.asyncDispose](): Promise<void> {
    await this.watcher?.stop().catch(() => {});
    if (this.#web) {
      await this.ctx.phone.close().catch(() => {});
      await this.ctx.artifacts?.stop().catch(() => {});
      await this.web.close().catch(() => {});
    }
    for (const [name, value] of this.#before) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
    await super[Symbol.asyncDispose]();
  }
}
