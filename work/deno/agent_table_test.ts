/**
 * The agent table (app/server/agents/agent_table.ts): one complete entry per catalog agent, and every per-agent list that is still code
 * (not data) agrees with it. A missing agent, a missing field or an extra field is a failure here, never a default.
 */
import { assert, assertEquals } from "./_assert.ts";
import {
  AGENT_KEYS,
  AGENT_LIST,
  AGENT_TABLE,
  type AgentFacts,
  factsOf,
  MODEL_SERVER_AGENTS,
} from "../../app/server/agents/agent_table.ts";
import { BETA_IDS } from "../../app/server/agents/beta_catalog.ts";
import { BUILTIN_IDS } from "../../app/server/agents/agent_registry.ts";
import { connectHookOf } from "../../app/server/host/aib_connect_hooks.ts";
import { BETA_IDS as ELIGIBLE_BETA_IDS } from "../../app/server/agents/eligibility.ts";
import {
  baseAgent,
  MODEL_SERVER_AGENTS as FAMILY_MODEL_SERVER_AGENTS,
} from "../../app/server/agents/claude_family.ts";
import { USE_WITH } from "../../app/server/agents/model_servers.ts";
import { testAuthProblem } from "../../app/server/acp/test_auth_guard.ts";
import { MODE_LEVELS, PARENT_LEVELS } from "../../app/server/swarm/levels.ts";
import { WORKSPACE_MODE } from "../../app/server/swarm/rules.ts";
import { REACH } from "../../app/server/toolservers/apply.ts";

const T = { sanitizeResources: false, sanitizeOps: false };
const here = (name: string) => new URL(name, import.meta.url);

/** Every field an entry must have (the `AgentFacts` type, written out so the check is at run time too). */
const FIELDS = [
  "id",
  "kind",
  "tier",
  "helperLevels",
  "parentLevels",
  "workspaceModes",
  "subagents",
  "nativeOff",
  "restoresHooks",
  "settlesEndedSubagents",
  "wslSubagents",
  "mcpRoute",
  "requestShape",
  "shellCommand",
  "keeperGuard",
  "testAuthRank",
  "signinProbe",
  "wsl",
  "toolServers",
  "connectHook",
  "configEnv",
  "toolsOffEnv",
  "denyEnv",
  "denyFlag",
  "modelServer",
  "limits",
].sort();

Deno.test({
  name: "agent table: one entry for every catalog agent, none extra",
  ...T,
  fn() {
    const catalog = [...BUILTIN_IDS, ...BETA_IDS];
    assertEquals([...AGENT_KEYS].sort(), [...catalog].sort());
    assertEquals(
      AGENT_LIST.filter((a) => a.kind === "beta").map((a) => a.id),
      [...BETA_IDS],
      "the table lists the Beta agents in the catalog's order",
    );
    assertEquals(
      AGENT_LIST.filter((a) => a.kind === "builtin").map((a) => a.id),
      [...BUILTIN_IDS],
    );
  },
});

Deno.test({
  name:
    "agent table: every entry is complete (every field set, nothing extra, no undefined)",
  ...T,
  fn() {
    for (const key of AGENT_KEYS) {
      const entry = AGENT_TABLE[key] as unknown as Record<string, unknown>;
      assertEquals(Object.keys(entry).sort(), FIELDS, `${key}: its fields`);
      for (const f of FIELDS) {
        assert(entry[f] !== undefined, `${key}.${f} is undefined`);
      }
      const a = AGENT_TABLE[key] as AgentFacts;
      assertEquals(a.id, key);
      assertEquals(a.parentLevels.length, 4, `${key}: parentLevels has 4 levels`);
      if (a.helperLevels) assertEquals(a.helperLevels.length, 4);
      assertEquals(
        Object.keys(a.wsl).sort(),
        ["detect", "picker", "signinStatus"],
        `${key}.wsl`,
      );
      assertEquals(
        Object.keys(a.toolServers).sort(),
        ["discover", "launch", "reach"],
        `${key}.toolServers`,
      );
      if (a.toolServers.reach) {
        assertEquals(
          Object.keys(a.toolServers.reach).sort(),
          ["level", "name", "rank", "text"],
        );
      }
      if (a.modelServer) {
        assertEquals(Object.keys(a.modelServer).sort(), ["kinds", "label"]);
      }
      assert(
        a.nativeOff === null || a.nativeOff === key,
        `${key}: nativeOff names itself or is null`,
      );
      assert(
        a.helperLevels === null || a.workspaceModes.length > 0,
        `${key}: a helper mode table needs a workspace mode`,
      );
      assert(
        (a.subagents === "off-flag") === (a.nativeOff !== null),
        `${key}: off-flag and nativeOff go together`,
      );
    }
  },
});

Deno.test({
  name: "agent table: the lists read from it give what the table says",
  ...T,
  fn() {
    assertEquals([...ELIGIBLE_BETA_IDS], [...BETA_IDS]);
    assertEquals(
      [...FAMILY_MODEL_SERVER_AGENTS],
      [...MODEL_SERVER_AGENTS],
    );
    assertEquals(
      USE_WITH.map((u) => u.agent),
      [...MODEL_SERVER_AGENTS],
    );
    for (const key of AGENT_KEYS) {
      const a = AGENT_TABLE[key] as AgentFacts;
      assertEquals(factsOf(key)?.id, key);
      assertEquals(PARENT_LEVELS[key], a.parentLevels);
      assertEquals(MODE_LEVELS[key] ?? null, a.helperLevels);
      assertEquals(WORKSPACE_MODE[key] ?? [], a.workspaceModes);
      assertEquals(
        REACH.find((r) => r.agent === key)?.reach ?? null,
        a.toolServers.reach?.level ?? null,
      );
      assertEquals(
        connectHookOf(key) !== connectHookOf("custom-x"),
        a.connectHook,
        `${key}: the connect hook map and the table disagree`,
      );
      const real = [
        Deno.build.os === "windows" ? "C:\\real\\agent.exe" : "/real/agent",
        "--acp",
      ];
      // an agent with no test auth rule is refused with "no test auth rule"; one with a rule names its own missing setup
      const why = testAuthProblem(key, real, {}) ?? "";
      assertEquals(
        /no test auth rule/.test(why),
        a.testAuthRank === null,
        `${key}: ${why}`,
      );
    }
    assertEquals(factsOf("qwen@strata")?.id, "qwen");
    assertEquals(factsOf("custom-x"), null);
    assertEquals(baseAgent("maki@x"), "maki");
  },
});

Deno.test({
  name:
    "agent table: the keeper's Go hook list guards the agents the table says",
  ...T,
  fn() {
    const go = Deno.readTextFileSync(here("../../keeper/hookforward.go"));
    // the event prefixes the forwarder knows: <prefix>-pre-tool / gemini-before-tool; Claude's are the bare pre-tool / pre-shell
    const prefixes = new Set(
      [...go.matchAll(/"([a-z]+)-(?:pre-tool|before-tool)":\s*true/g)].map((
        m,
      ) => m[1]),
    );
    const byId: Record<string, string> = {
      codex: "codex",
      gemini: "gemini",
      qwen: "qwen",
      antigravity: "agy",
    };
    const expected = AGENT_LIST.filter((a) =>
      a.keeperGuard && a.id !== "claude"
    ).map((a) => byId[a.id]);
    assert(
      expected.every((p) => p !== undefined),
      "a keeperGuard agent has no event prefix known to this test: add it here and to keeper/hookforward.go",
    );
    assertEquals([...prefixes].sort(), [...expected].sort());
    assert(go.includes('"pre-tool"'), "Claude's pre-tool event");
    assert(AGENT_TABLE.claude.keeperGuard);
  },
});
