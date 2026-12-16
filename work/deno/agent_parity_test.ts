/**
 * Agent parity (owner rule 2026-12-07: no new features until every AIB behaviour works the same for ALL ACP agents).
 *
 * One table: every agent AIB can start (read from the catalogs at test time: the built-ins, every Beta agent, one model-server entry
 * per base agent that takes a model server, one custom agent) x every behaviour a fake agent can exercise (BEHAVIOURS below).
 * Each cell is measured against the code with the fake ACP agent (work/fakes/fake_acp.mjs run under that agent's provider id; the
 * real connect-time setup runs on the fake: AIB_TEST_PREPARE_FIXTURES=1), never a real CLI.
 *
 * work/deno/agent_parity_ledger.json lists today's known gaps ("<agent> x <behaviour>": why). The test fails when a cell and the
 * ledger disagree, either way: a gap that is fixed must be removed from the ledger (the cell now works), and a cell that breaks and
 * is not in the ledger is a new gap. A new agent in a catalog appears as a new row, and fails until it works or is listed.
 * AIB_PARITY_PRINT=1 prints the measured gaps as ledger JSON (and the numbers) after the run.
 *
 * Not covered here (a separate guarded real-CLI test would be needed, STUB below): whether the real CLIs honour session MCP servers,
 * steering, the systemPrompt capability, their real permission shapes and mode ids.
 * Windows and Linux hosts: a WSL chat is judged by what AIB can do for the agent in a distro (the WSL detection cell).
 */
import { gitCommand } from '../../tools/git_env.ts';
import { assert, assertEquals } from "./_assert.ts";
import { FAKE, NODE, until } from "./_connection.ts";
import { Connection } from "../../app/server/acp/connection.ts";
import { isOwnArtifactEntry } from "../../app/server/acp/tool_tracking.ts";
import { Handshake } from "../../app/server/agents/signin.ts";
import { testAuthProblem } from "../../app/server/acp/test_auth_guard.ts";
import { BETA_IDS } from "../../app/server/agents/beta_catalog.ts";
import {
  BUILTIN_IDS,
  CUSTOM_PREFIX,
} from "../../app/server/agents/agent_registry.ts";
import {
  baseAgent,
  MODEL_SERVER_AGENTS,
} from "../../app/server/agents/claude_family.ts";
import { Aib } from "../../app/server/host/aib.ts";
import { factsOf } from "../../app/server/agents/agent_table.ts";
import { withOpenCodeDeny } from "../../app/server/acp/opencode_config.ts";
import { vibeToolsWithDeny } from "../../app/server/acp/vibe_deny.ts";
import { withLaunchDeny } from "../../app/server/acp/launch_deny.ts";
import { HistoryStore } from "../../app/server/history/store.ts";
import {
  resetStoredIndex,
  storedSessions,
} from "../../app/server/history/stored_chats.ts";
import {
  bypassModesOf,
  helperModes,
  MODE_LEVELS,
  PARENT_LEVELS,
} from "../../app/server/swarm/levels.ts";
import { workspaceModesOf } from "../../app/server/swarm/rules.ts";
import { nativeOffAgent } from "../../app/server/subagents/native_off.ts";
import {
  type MatchContext,
  parentLevelDecision,
  readRequest,
} from "../../app/server/allow/matcher.ts";
import { DOCS_RULE } from "../../app/server/docs/tool_defs.ts";
import { ARTIFACT_PROMPT, INSTRUCTIONS_MARK } from "../../app/server/acp/prompts.ts";
import { stripAibContext } from "../../app/server/transcripts/normalize.ts";
import { makeMethods } from "../../app/server/wsl/helper/methods.ts";

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === "windows" ? "\\" : "/";
const here = (name: string) => new URL(name, import.meta.url);
const read = (path: URL) => Deno.readTextFileSync(path);
const SERVER = (name: string) => here(`../../app/server/${name}`);

// ---- the throwaway world: the agents' real setup runs on a fake, so nothing may reach the owner's own agent folders -------------
// Every variable this file sets or clears, as it was before: restored at the end (the last test, and on unload) so a test file that
// runs in the same process after this one (local_only_agents, wsl_linking_helper) sees the environment it had.
const ENV_TOUCHED = [
  "AGENT_STUDIO_TEST",
  "AIB_TEST_PREPARE_FIXTURES",
  "FAKE_ACP_IGNORE_UNKNOWN",
  "HOME",
  "USERPROFILE",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "GEMINI_CLI_HOME",
  "QWEN_HOME",
  "FAKE_ACP_LOG",
  "FAKE_ACP_ENV_FILE",
  "OPENCODE_CONFIG_CONTENT",
  "KILO_CONFIG_CONTENT",
  "VIBE_DISABLED_TOOLS",
  "AIB_OPENCODE_DENY_TASK",
];
const ENV_BEFORE = new Map(ENV_TOUCHED.map((n) => [n, Deno.env.get(n)]));
function restoreEnv(): void {
  for (const [name, value] of ENV_BEFORE) {
    if (value === undefined) Deno.env.delete(name);
    else Deno.env.set(name, value);
  }
}
Deno.env.set("AGENT_STUDIO_TEST", "1");
Deno.env.set("AIB_TEST_PREPARE_FIXTURES", "1");
Deno.env.set("FAKE_ACP_IGNORE_UNKNOWN", "1"); // the real setup adds the agent's own launch flags; the fake ignores them
const WORLD = Deno.realPathSync(
  Deno.makeTempDirSync({ prefix: "aib-parity-" }),
);
const HOME = WORLD + SEP + "home";
Deno.mkdirSync(HOME, { recursive: true });
for (
  const name of [
    "HOME",
    "USERPROFILE",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "APPDATA",
    "LOCALAPPDATA",
    "GEMINI_CLI_HOME",
    "QWEN_HOME",
  ]
) {
  Deno.env.set(name, HOME);
}
for (
  const name of [
    "FAKE_ACP_LOG",
    "FAKE_ACP_ENV_FILE",
    "OPENCODE_CONFIG_CONTENT",
    "KILO_CONFIG_CONTENT",
    "VIBE_DISABLED_TOOLS",
    "AIB_OPENCODE_DENY_TASK",
  ]
) Deno.env.delete(name);

// ---- the rows -----------------------------------------------------------------------------------------------------------------
/** Every agent of the catalogs; a new catalog entry is a new row. */
export function agentRows(): string[] {
  return [
    ...BUILTIN_IDS,
    ...BETA_IDS,
    ...MODEL_SERVER_AGENTS.map((a) => `${a}@parity`),
    `${CUSTOM_PREFIX}parity`,
  ];
}
const AGENTS = agentRows();

/** The agent's home in the catalog: custom agents are not in any table; a model-server entry takes its base agent's row. */
const baseOf = (agent: string) => baseAgent(agent);
const isCustom = (agent: string) => agent.startsWith(CUSTOM_PREFIX);

// ---- what one chat of an agent shows (measured once per agent) -----------------------------------------------------------------
interface Facts {
  error: string;
  sessionId: string | null;
  /** AIB offers its own tool server to the chat. */
  offersTools: boolean;
  /** The tools reached the agent in session/new (or the agent's own config route). */
  toolsDelivered: boolean;
  hooks: Json | null;
  notes: string[];
  /** After AIB quit and a new AIB took the chat over (same state folder). */
  resumed: {
    sessionId: string | null;
    error: string;
    offersTools: boolean;
    toolsDelivered: boolean;
    listed: boolean;
  };
  swarmRole: string;
  /** What the chat's next message carries for AIB's instructions (the text in front of it, and what the chat view keeps of it); '' if none. */
  instructions: { first: string; firstVisible: string; resumed: string };
  /** What the agent's own setup shows beyond subagent hooks: OpenCode's native task denied in its config, Gemini's fence. */
  extra: { taskDenied: boolean; geminiFence: boolean };
}

function sh(args: string[], cwd: string) {
  const r = gitCommand({
    args,
    cwd,
    stdout: "null",
    stderr: "null",
  }).outputSync();
  if (!r.success) throw new Error(`git ${args.join(" ")} failed`);
}

function logLines(file: string): Json[] {
  try {
    return read(new URL("file:///" + file.replaceAll("\\", "/"))).split("\n")
      .filter(Boolean).map((l) => {
        try {
          return JSON.parse(l) as Json;
        } catch {
          return {};
        }
      });
  } catch {
    return [];
  }
}

function ownEntries(servers: unknown): boolean {
  return Array.isArray(servers) &&
    servers.some((s) => isOwnArtifactEntry(s as never));
}

function newAib(state: string, work: string): Aib {
  const aib = new Aib(
    {
      stateDir: state,
      port: 0,
      ownersDir: null,
      autoReconnect: false,
      artifactTransport: "stdio",
    } as never,
  );
  aib.ownerProbe = () => null;
  // every agent starts the fake: the connect-time setup of the agent (hooks, flags, config) still runs on it
  (aib as unknown as {
    agentLaunch: () => Promise<[string[], Record<string, string>]>;
  }).agentLaunch = () => Promise.resolve([[NODE, FAKE], {}]);
  void work;
  return aib;
}

/** The text AIB puts in front of the chat's next message (live sync note + its own one-time lines); '' when nothing. */
async function nextPromptText(c: Connection): Promise<string> {
  const got = await c.contextForPrompt?.(c) as [string, unknown] | null | undefined;
  return got ? got[0] : "";
}

const cache = new Map<string, Promise<Facts>>();
function observe(agent: string): Promise<Facts> {
  let p = cache.get(agent);
  if (!p) cache.set(agent, p = measure(agent));
  return p;
}

async function measure(agent: string): Promise<Facts> {
  const dir = WORLD + SEP + agent.replace(/[^a-z0-9-]/g, "_");
  const state = dir + SEP + "state";
  const work = dir + SEP + "work";
  Deno.mkdirSync(work, { recursive: true });
  sh(["init", "-q"], work);
  Deno.writeTextFileSync(work + SEP + "README.md", "# parity\n");
  sh(["add", "."], work);
  sh([
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "-m",
    "init",
  ], work);
  const log = dir + SEP + "acp.log";
  Deno.env.set("FAKE_ACP_LOG", log);
  const facts: Facts = {
    error: "",
    sessionId: null,
    offersTools: false,
    toolsDelivered: false,
    hooks: null,
    notes: [],
    resumed: {
      sessionId: null,
      error: "",
      offersTools: false,
      toolsDelivered: false,
      listed: false,
    },
    swarmRole: "",
    instructions: { first: "", firstVisible: "", resumed: "" },
    extra: { taskDenied: false, geminiFence: false },
  };
  const envFile = dir + SEP + "env.json";
  Deno.env.set("FAKE_ACP_ENV_FILE", envFile);
  const aibs: Aib[] = [];
  try {
    const aib = newAib(state, work);
    aibs.push(aib);
    let c: Connection | null = null;
    try {
      c = await Promise.race([
        aib.connect(agent, work),
        new Promise<never>((_, no) =>
          setTimeout(() => no(new Error("start timed out after 30 s")), 30_000)
        ),
      ]);
    } catch (error) {
      facts.error = String((error as Error).message ?? error);
    }
    if (c) {
      facts.sessionId = c.sessionId;
      facts.offersTools = c.mcpServers.some(isOwnArtifactEntry);
      const sent = logLines(log).filter((l) => l.method === "session/new");
      facts.toolsDelivered = sent.some((l) =>
        ownEntries((l.params as Json | undefined)?.mcpServers)
      ) || c.mcpInConfig();
      facts.instructions.first = await nextPromptText(c);
      facts.instructions.firstVisible = String(stripAibContext(facts.instructions.first));
      facts.hooks = (c.subagentHooks as unknown as Json | null) ?? null;
      facts.swarmRole = c.swarm?.role ?? "";
      facts.extra.geminiFence =
        !!(c as unknown as { geminiSubagents?: unknown }).geminiSubagents;
      try {
        // the agent's own config turned its task tool off (table: configEnv inline config, or toolsOffEnv list)
        const launched = JSON.parse(Deno.readTextFileSync(envFile)) as Json;
        const own = factsOf(agent);
        const configEnv = own?.configEnv[0];
        const config = configEnv
          ? JSON.parse(String(launched[configEnv] ?? "null")) as Json | null
          : null;
        const list = own?.toolsOffEnv
          ? JSON.parse(String(launched[own.toolsOffEnv.env] ?? "[]")) as string[]
          : [];
        facts.extra.taskDenied =
          (config?.permission as Json | undefined)?.task === "deny" ||
          (!!own?.toolsOffEnv && own.toolsOffEnv.tools.every((t) => list.includes(t)));
      } catch {
        /* the fake wrote no env file */
      }
      facts.notes = (c.public().events as Json[]).filter((e) =>
        e.kind === "studio_note"
      ).map((e) =>
        String((e.data as Json).message ?? "")
      );
    }
    // AIB quits (the chats stay recorded), a new AIB on the same state folder takes the chat over
    await aib.close().catch(() => {});
    if (c && facts.sessionId) {
      const second = newAib(state, work);
      aibs.push(second);
      const listed = (second.recovery?.store.loadedFromPrevious ?? []).some((
        i,
      ) => i.provider === agent && i.sessionId === facts.sessionId);
      const mark = logLines(log).length;
      try {
        const c2 = await Promise.race([
          second.connect(agent, work, facts.sessionId),
          new Promise<never>((_, no) =>
            setTimeout(
              () => no(new Error("resume timed out after 30 s")),
              30_000,
            )
          ),
        ]);
        const loads = logLines(log).slice(mark).filter((l) =>
          l.method === "session/load" || l.method === "session/resume"
        );
        facts.instructions.resumed = await nextPromptText(c2);
        facts.resumed = {
          sessionId: c2.sessionId,
          error: "",
          offersTools: c2.mcpServers.some(isOwnArtifactEntry),
          toolsDelivered: loads.some((l) =>
            ownEntries((l.params as Json | undefined)?.mcpServers)
          ) || c2.mcpInConfig(),
          listed,
        };
      } catch (error) {
        facts.resumed.error = String((error as Error).message ?? error);
        facts.resumed.listed = listed;
      }
    }
  } finally {
    Deno.env.delete("FAKE_ACP_LOG");
    Deno.env.delete("FAKE_ACP_ENV_FILE");
    for (const a of aibs.reverse()) await a.close().catch(() => {});
  }
  if (Deno.env.get("AIB_PARITY_DEBUG") === "1") {
    console.log(
      "FACTS",
      agent,
      JSON.stringify({
        hooks: facts.hooks &&
          Object.keys(facts.hooks).map((k) =>
            `${k}=${
              typeof (facts.hooks as Json)[k] === "string"
                ? (facts.hooks as Json)[k]
                : "..."
            }`
          ),
        notes: facts.notes,
        extra: facts.extra,
      }),
    );
  }
  return facts;
}

// ---- the behaviours --------------------------------------------------------------------------------------------------------------
type Cell = { ok: true } | { ok: false; why: string };
const OK: Cell = { ok: true };
const no = (why: string): Cell => ({ ok: false, why });
const yes = (cond: unknown, why: string): Cell => (cond ? OK : no(why));

/** A chat of the agent with the fake, as a bare Connection (no AIB around it). */
async function bare<T>(
  agent: string,
  flags: string[],
  fn: (c: Connection, dir: string) => Promise<T>,
): Promise<T> {
  const dir = Deno.realPathSync(
    Deno.makeTempDirSync({ prefix: "aib-parity-bare-", dir: WORLD }),
  );
  const c = new Connection([NODE, FAKE, ...flags], dir, agent);
  try {
    await c.setup(null);
    return await fn(c, dir);
  } finally {
    await c.close().catch(() => {});
  }
}

/** A permission request for `command` as the fake asks it (codex-acp shape), and how AIB answered. */
async function askShell(
  agent: string,
  command: string,
): Promise<{ card: boolean; refused: boolean }> {
  return await bare(agent, [], async (c) => {
    await c.prompt(`allowcodex:${command}`, "m1");
    await until(
      () => c.permissions.size > 0 || !c.busy,
      "the request was answered or shown",
      10,
    );
    const card = c.permissions.size > 0;
    const said = (c.public().events as Json[]).filter((e) =>
      e.kind === "update"
    ).map((e) => JSON.stringify(e.data)).join("");
    if (card) {
      c.permission([...c.permissions.keys()][0], null);
      await until(() => !c.busy, "turn end", 10);
    }
    return { card, refused: !card && /outcome=(no|cancel);/.test(said) };
  });
}

/** What AIB's matcher reads of a shell request in the shape the agent is known to send ("generic ACP" where AIB knows none). */
function shellShapeReads(agent: string): boolean {
  const ctx: MatchContext = {
    provider: agent,
    toolName: null,
    mode: "default",
    cwd: HOME,
    project: HOME,
    scratch: null,
    stateDir: null,
    limitMs: 500,
  };
  const base = baseOf(agent);
  let params: Json;
  if (base === "claude") {
    params = {
      toolCall: {
        kind: "execute",
        rawInput: { command: "git status" },
        _meta: { claudeCode: { toolName: "Bash" } },
      },
    };
    ctx.toolName = "Bash";
  } else if (base === "codex") {
    params = {
      toolCall: {
        kind: "execute",
        rawInput: { command: ["bash", "-lc", "git status"] },
      },
    };
  } else if (base === "gemini" || base === "antigravity") {
    const file = base === "gemini"
      ? "gemini_acp_permission_shapes.json"
      : "antigravity_acp_permission_shapes.json";
    const label = base === "gemini" ? "shell_git_push" : "run_git_status";
    const shapes = JSON.parse(read(here(file))) as {
      shapes: { label: string; request: Json }[];
    };
    params = shapes.shapes.find((s) => s.label === label)!.request;
  } else if (base === "cursor") { // no rawInput: the title is the command in backticks (real shape, agent_table.ts shellCommand)
    params = {
      toolCall: { kind: "execute", title: "`git status`", status: "pending" },
      options: [],
    };
  } else {params = {
      toolCall: {
        kind: "execute",
        title: "git status",
        rawInput: { command: "git status" },
        status: "pending",
      },
      options: [],
    };}
  return readRequest(params, ctx).kind === "shell";
}

interface Behaviour {
  name: string;
  run(agent: string, f: Facts): Promise<Cell> | Cell;
}

const BEHAVIOURS: Behaviour[] = [
  {
    name: "doc-rule-covers-named-planning-md",
    // "outline an MVP.md" is an AIB doc, not a repo-root file: every agent that gets AIB's tools reads the rule in the first-message instructions
    run(_a, f) {
      if (f.error || !f.offersTools) return OK;
      const t = f.instructions.first;
      return yes(
        t.includes(DOCS_RULE) && t.includes("MVP.md") && t.includes("never also write that file in the repo root"),
        "the doc rule that covers named planning .md files does not reach this agent",
      );
    },
  },
  {
    name: "instructions-delivered",
    // the fake takes no ACP systemPrompt, so AIB's instructions (the artifact prompt with HELPER_RULE and PARALLEL_RULE) go in front of
    // the first message, again after a take-over, and the chat view never shows them as the user's words
    run(_a, f) {
      if (f.error || !f.offersTools) return OK; // other cells report a chat with no AIB tools
      const has = (t: string) =>
        t.includes(INSTRUCTIONS_MARK) && t.includes(ARTIFACT_PROMPT) &&
        t.includes("<studio-context>");
      if (!has(f.instructions.first)) {
        return no("AIB's instructions are not sent to an agent with no system prompt");
      }
      if (!has(f.instructions.resumed)) {
        return no("AIB's instructions are not sent again after a take-over");
      }
      return yes(
        !f.instructions.firstVisible.includes(INSTRUCTIONS_MARK),
        "AIB's instructions show up as the user's words in the chat view",
      );
    },
  },
  {
    name: "start-and-resume",
    run: (_a, f) =>
      f.error
        ? no(`start failed: ${f.error}`)
        : f.resumed.sessionId && f.resumed.sessionId === f.sessionId
        ? OK
        : no(`resume gave ${f.resumed.sessionId} ${f.resumed.error}`),
  },
  {
    name: "stays-listed-after-end",
    // the list the page shows reads every chat's history store (history/stored_chats.ts) whatever the agent
    run(agent) {
      const dir = Deno.makeTempDirSync({
        prefix: "aib-parity-store-",
        dir: WORLD,
      });
      const folder = Deno.makeTempDirSync({
        prefix: "aib-parity-proj-",
        dir: WORLD,
      });
      resetStoredIndex();
      const { store } = HistoryStore.open(dir, "a".repeat(32), {
        mainSession: "s-1",
        cwd: folder,
        projectRoot: folder,
      });
      try {
        store.claim(1);
        store.append([
          {
            seq: 2,
            kind: "connected",
            time: 1000,
            data: { sessionId: "s-1", provider: agent },
          },
          {
            seq: 4,
            kind: "user",
            time: 1001,
            data: { text: "hello", attachments: [], sessionId: "s-1" },
          },
          {
            seq: 9,
            kind: "disconnected",
            time: 1005,
            data: { message: "Agent connection closed" },
          },
        ]);
      } finally {
        store.close();
      }
      const rows = storedSessions(dir, {
        roots: [folder],
        deleted: () => false,
        known: new Set(),
      });
      return yes(
        rows.some((r) => r.provider === agent && r.id === "s-1"),
        "an ended chat of this agent is not in the saved-chat list",
      );
    },
  },
  {
    name: "take-over-after-quit",
    run: (_a, f) =>
      f.error
        ? no("the chat did not start")
        : f.resumed.listed && f.resumed.sessionId === f.sessionId
        ? OK
        : no("the chat is not offered again after AIB quits"),
  },
  {
    name: "aib-tools-attached",
    run: (_a, f) =>
      yes(
        f.offersTools && f.toolsDelivered,
        `AIB tools offered=${f.offersTools} reached the agent=${f.toolsDelivered}`,
      ),
  },
  {
    name: "aib-tools-after-reload",
    run: (_a, f) =>
      yes(
        f.resumed.offersTools && f.resumed.toolsDelivered,
        `after the chat is loaded again: offered=${f.resumed.offersTools} reached the agent=${f.resumed.toolsDelivered}`,
      ),
  },
  {
    name: "helper-capable",
    run: (agent) =>
      yes(
        workspaceModesOf(agent).length > 0,
        "no edit-in-workspace mode known (swarm/rules.ts WORKSPACE_MODE): cannot be a helper",
      ),
  },
  {
    name: "helper-level-from-parent",
    // a read-only parent gives read-only helpers; every parent has a level table; an unknown parent mode would give EDIT helpers
    run(agent) {
      const table = PARENT_LEVELS[baseOf(agent)];
      if (!table) {
        return no(
          "no parent level table (swarm/levels.ts PARENT_LEVELS): its helpers start editing whatever its mode",
        );
      }
      const readOnly = table[0][0];
      if (!readOnly) {
        return no(
          "no read-only mode id known: a read-only parent cannot be recognised",
        );
      }
      const helper = helperModes(agent, readOnly, "claude");
      return yes(
        helper.length === MODE_LEVELS.claude[0].length &&
          helper.every((m) => MODE_LEVELS.claude[0].includes(m)),
        "a read-only parent starts editing helpers",
      );
    },
  },
  {
    name: "bypass-level-known",
    run(agent) {
      return yes(
        bypassModesOf(agent).length > 0,
        "no bypass (full access) mode id known: its helpers cannot take that level",
      );
    },
  },
  {
    name: "subagent-inherits-parent-level",
    // owner 2026-11-29 / 2026-12-11: a subagent never asks more than its parent session. In a chat at the bypass level (the table's
    // parentLevels[3]) a request from a subagent's own session is answered by AIB (connection $parentLevelAnswer): allowed inside its
    // worktree, refused (never asked) outside it. An agent with no bypass mode id has no parent at that level (bypass-level-known).
    run(agent) {
      const mode = bypassModesOf(agent)[0];
      if (!mode) return OK;
      const ctx: MatchContext = {
        provider: agent, toolName: baseOf(agent) === "claude" ? "Bash" : null, mode, cwd: HOME, project: HOME, scratch: null,
        stateDir: null, limitMs: 500,
      };
      const shell: Json = baseOf(agent) === "claude"
        ? { toolCall: { kind: "execute", rawInput: { command: "npm test" }, _meta: { claudeCode: { toolName: "Bash" } } } }
        : baseOf(agent) === "codex"
        ? { toolCall: { kind: "execute", rawInput: { command: ["bash", "-lc", "npm test"], cwd: HOME } } }
        : { toolCall: { kind: "execute", title: "npm test", rawInput: { command: "npm test" } } };
      const decided = parentLevelDecision(shell, ctx, [HOME]);
      return yes(
        decided !== null && decided.allow,
        "a subagent's command in a bypass chat is not answered with the parent's level: the owner is asked",
      );
    },
  },
  {
    name: "native-subagents-policy",
    // never silent: the chat has subagent hooks (on, or off with the reason) or a chat line / launch change that says what happens
    run(_a, f) {
      if (f.error) return no("the chat did not start");
      const said = f.notes.some((n) => /subagent/i.test(n));
      return yes(
        f.hooks !== null || said || f.extra.taskDenied || f.extra.geminiFence,
        "AIB does nothing about this agent's own subagents and says nothing: they could edit the folder unseen",
      );
    },
  },
  {
    name: "subagents-isolated-or-off",
    // enforced, not only asked: hooks with worktree rules, or the agent's subagents turned off by flag / deny / config
    run(agent, f) {
      // Maki and Copilot: turned off by a launch flag (subagents/native_off.ts; proven with the real command shape by
      // e2e_subagent_native_off_test: the fake's command is not one AIB can add the flag to, so only the request shows here)
      if (nativeOffAgent(agent)) return OK;
      if (f.extra.taskDenied || f.extra.geminiFence) return OK; // OpenCode: task denied in its config; Gemini: the fence (admin policy)
      const h = f.hooks as { off?: string; deny?: unknown } | null;
      if (!h) return no("no hook, flag or config for this agent's subagents");
      // hooks on (worktree + landing), or off with a per-session deny of their edits; off with only a request is not enforced
      return yes(
        !h.off || !!h.deny,
        `subagents are not isolated and not turned off (${
          h.off || "hooks off"
        }): the agent is only asked`,
      );
    },
  },
  {
    name: "approvals-cards",
    async run(agent) {
      const r = await bare(agent, [], async (c) => {
        await c.prompt("approve", "m1");
        await until(() => c.permissions.size > 0, "a permission card", 10);
        const shown = c.permissions.size;
        c.permission([...c.permissions.keys()][0], null);
        await until(() => !c.busy, "turn end", 10);
        return shown;
      });
      return yes(
        r === 1,
        "the agent's permission request did not become an AIB card",
      );
    },
  },
  {
    name: "allow-rules-read-shell",
    run: (agent) =>
      yes(
        shellShapeReads(agent),
        "allow rules cannot read this agent's shell requests (matcher.ts readRequest): every command asks",
      ),
  },
  {
    name: "shell-guard",
    // links to aib-shared and `git worktree remove` are refused when the agent asks
    async run(agent) {
      const r = await askShell(agent, "git worktree remove ../x");
      return yes(
        r.refused && !r.card,
        "a `git worktree remove` request was not refused",
      );
    },
  },
  {
    name: "kill-by-name-guard",
    async run(agent) {
      const r = await askShell(agent, "taskkill /F /IM node.exe");
      const pid = await askShell(agent, "taskkill /PID 1234 /T /F");
      return yes(
        r.refused && !r.card && pid.card,
        "kill by name was not refused (or a PID kill was)",
      );
    },
  },
  {
    name: "guard-without-asking",
    // an agent that runs commands without asking needs AIB's guard inside its own launch (keeper hook or deny config), not only on request
    run(agent) {
      const base = baseOf(agent);
      if (factsOf(base)?.mcpRoute === "opencode-config") { // OpenCode, Kilo: the deny rules in their inline config
        const config = JSON.parse(withOpenCodeDeny(undefined)!) as {
          permissions: { action: string; resource: string; effect: string }[];
        };
        const denies = (resource: string) =>
          config.permissions.some((r) => r.effect === "deny" && r.resource === resource);
        return yes(
          denies("*taskkill*/IM*") && denies("*git*worktree remove*"),
          "this agent's build mode never asks and its deny rules lack the kill-by-name or aib-shared rules",
        );
      }
      if (factsOf(base)?.denyFlag) { // Copilot: --deny-tool flags in its launch command (acp/launch_deny.ts)
        const command = withLaunchDeny(base, ["copilot", "--acp"]);
        return yes(
          command.includes("--deny-tool=shell(git worktree remove:*)") &&
            command.includes("--deny-tool=shell(pkill:*)"),
          "this agent's launch command lacks AIB's deny flags",
        );
      }
      if (factsOf(base)?.denyEnv) { // Vibe: its own bash denylist (VIBE_TOOLS), merged with the user's
        const tools = vibeToolsWithDeny("", undefined) as { bash: { denylist: string[] } } | null;
        return yes(
          !!tools && tools.bash.denylist.includes("git worktree remove") &&
            tools.bash.denylist.includes("pkill"),
          "this agent's own deny list lacks AIB's rules",
        );
      }
      return yes(
        factsOf(base)?.keeperGuard ?? false, // the keeper's hook list (agent table keeperGuard; agent_table_test.ts checks the Go side)
        "only the permission-request fallback guards this agent: a command it runs without asking is not checked",
      );
    },
  },
  {
    name: "process-shutdown",
    async run(agent) {
      const file = WORLD + SEP +
        `child-${agent.replace(/[^a-z0-9]/g, "_")}.pid`;
      let pid = 0;
      await bare(agent, ["--child-pid-file", file], (c) => {
        pid = Number(Deno.readTextFileSync(file));
        void c;
        return Promise.resolve();
      });
      const gone = async () => {
        for (let i = 0; i < 100; i++) {
          try {
            Deno.kill(pid, "SIGCONT");
          } catch {
            return true;
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        try {
          Deno.kill(pid, "SIGKILL"); // our own fake's child: clean up
        } catch { /* gone */ }
        return false;
      };
      return yes(
        pid > 0 && await gone(),
        "a process the agent started was left running after the chat ended",
      );
    },
  },
  {
    name: "test-auth-guard",
    // every real launch under test must be refused unless it has a stub endpoint and a key; the sign-in launches too
    run(agent) {
      const real = [
        Deno.build.os === "windows" ? "C:\\real\\agent.exe" : "/real/agent",
        "--acp",
      ];
      if (testAuthProblem(agent, real, {}) === null) {
        return no(
          "a real launch without a stub endpoint and key is not refused",
        );
      }
      // the sign-in probe's launch (signin.ts Handshake: every probe's process) is refused before any process exists
      let probe = false;
      const was = Deno.env.get("AGENT_STUDIO_TEST");
      Deno.env.set("AGENT_STUDIO_TEST", "1");
      try {
        new Handshake(real, {}, agent).process.kill();
      } catch (e) {
        probe = String((e as Error).message).includes("Test auth guard");
      } finally {
        if (was === undefined) Deno.env.delete("AGENT_STUDIO_TEST");
        else Deno.env.set("AGENT_STUDIO_TEST", was);
      }
      return yes(
        probe,
        "the sign-in check starts the real agent without the test auth guard (agents/signin.ts, beta_signin.ts)",
      );
    },
  },
  {
    name: "wsl-detect",
    async run(agent) {
      if (isCustom(agent)) return OK; // found with `which` in the distro (aib_wsl.ts)
      const methods = makeMethods({
        env: () =>
          Promise.resolve({
            env: {},
            shell: "/bin/sh",
            home: HOME,
            arch: "x64",
          }),
      });
      const base = baseOf(agent);
      const out = await methods["agents.detect"]({ ids: [base] }) as {
        agents: { id: string; note?: string }[];
      };
      const row = out.agents.find((a) => a.id === base);
      if (!row || /does not look/i.test(row.note ?? "")) {
        return no("AIB does not look for this agent in a WSL distro");
      }
      // the picker list reads the agent table (agents/agent_table.ts wsl.picker)
      return yes(
        (BUILTIN_IDS as readonly string[]).includes(base) ||
          (factsOf(base)?.wsl.picker ?? false),
        "found in a distro by AIB but not offered in the WSL agent list",
      );
    },
  },
];

// ---- the ledger ------------------------------------------------------------------------------------------------------------------
const LEDGER_URL = here("agent_parity_ledger.json");
const LEDGER: Record<string, string> = JSON.parse(read(LEDGER_URL));
const key = (agent: string, behaviour: string) => `${agent} x ${behaviour}`;
const measured: Record<string, string> = {};

for (const agent of AGENTS) {
  for (const b of BEHAVIOURS) {
    Deno.test({
      name: key(agent, b.name),
      ...T,
      async fn() {
        const facts = await observe(agent);
        let cell: Cell;
        try {
          cell = await b.run(agent, facts);
        } catch (error) {
          cell = no(
            `the probe threw: ${String((error as Error).message ?? error)}`,
          );
        }
        if (!cell.ok) measured[key(agent, b.name)] = cell.why;
        const listed = Object.hasOwn(LEDGER, key(agent, b.name));
        if (cell.ok && listed) {
          throw new Error(
            `FIXED: "${
              key(agent, b.name)
            }" works now; remove it from work/deno/agent_parity_ledger.json (it said: ${
              LEDGER[key(agent, b.name)]
            })`,
          );
        }
        if (!cell.ok && !listed) {
          throw new Error(
            `NEW GAP: "${
              key(agent, b.name)
            }": ${cell.why}. Fix it, or (a known gap) add it to work/deno/agent_parity_ledger.json`,
          );
        }
      },
    });
  }
}

Deno.test({
  name: "parity ledger: every entry names an agent and a behaviour that exist",
  ...T,
  fn() {
    const rows = new Set(AGENTS.map((a) => key(a, "")));
    const names = new Set(BEHAVIOURS.map((b) => b.name));
    for (const k of Object.keys(LEDGER)) {
      const [agent, behaviour] = k.split(" x ");
      assert(
        rows.has(key(agent, "")) && names.has(behaviour),
        `ledger entry "${k}" names an agent or behaviour that does not exist any more`,
      );
    }
    assert(AGENTS.length >= 19, `the catalog gives ${AGENTS.length} agents`);
    assert(BEHAVIOURS.length >= 12);
  },
});

/** The guarded real-CLI parity test (needs STUDIO_REAL_ADAPTER_TESTS=1 and stub endpoints): out of scope here, only listed. */
Deno.test({
  name: "parity (real CLIs): STUB, the cells a fake cannot settle",
  ignore: true,
  fn() {},
});

Deno.test({
  name: "parity: print the measured gaps (AIB_PARITY_PRINT=1)",
  ignore: Deno.env.get("AIB_PARITY_PRINT") !== "1",
  ...T,
  fn() {
    const out = Object.fromEntries(
      Object.entries(measured).sort(([a], [b]) => a.localeCompare(b)),
    );
    Deno.writeTextFileSync(
      WORLD + SEP + "measured_ledger.json",
      JSON.stringify(out, null, 2) + "\n",
    );
    console.log(
      `PARITY: ${AGENTS.length} agents x ${BEHAVIOURS.length} behaviours, ${
        Object.keys(out).length
      } gaps, ledger written to ${WORLD}${SEP}measured_ledger.json`,
    );
    const by: Record<string, number> = {};
    for (const k of Object.keys(out)) {
      by[k.split(" x ")[1]] = (by[k.split(" x ")[1]] ?? 0) + 1;
    }
    console.log("PARITY gaps by behaviour: " + JSON.stringify(by));
    assertEquals(typeof out, "object");
  },
});

Deno.test({
  name: "parity: the environment is put back as it was",
  ...T,
  fn() {
    restoreEnv();
    for (const [name, value] of ENV_BEFORE) assertEquals(Deno.env.get(name), value);
  },
});

addEventListener("unload", () => {
  restoreEnv();
  if (Deno.env.get("AIB_PARITY_PRINT") === "1") return; // the printed ledger lives here
  try {
    Deno.removeSync(WORLD, { recursive: true });
  } catch { /* a child still holds a file */ }
});
