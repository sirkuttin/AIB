/**
 * Agent tiers (app/server/agents/tiers.ts): every catalog agent has a tier; the full tier is Claude Code, Codex, Gemini, OpenCode
 * (owner decision 2026-12-09); the limits the app shows are exactly the parity ledger's gaps (agent_parity_ledger.json), both ways.
 */
import { assert, assertEquals } from "./_assert.ts";
import { AGENT_LIST } from "../../app/server/agents/agent_table.ts";
import {
  BETA_LIMITED_LABEL,
  CUSTOM_GAPS,
  GAP_ORDER,
  gapsOf,
  tierOf,
  tierView,
} from "../../app/server/agents/tiers.ts";

const T = { sanitizeResources: false, sanitizeOps: false };

const ledger: Record<string, string> = JSON.parse(
  Deno.readTextFileSync(new URL("./agent_parity_ledger.json", import.meta.url)),
);
/** The ledger's cells grouped by agent: "maki@parity x bypass-level-known" counts for maki. */
function ledgerGaps(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const key of Object.keys(ledger)) {
    const [agent, gap] = key.split(" x ");
    const id = agent.replace(/@parity$/, "");
    if (!out.has(id)) out.set(id, new Set());
    out.get(id)!.add(gap);
  }
  return out;
}

Deno.test({
  name: "tiers: every catalog agent has a tier; full = Claude Code, Codex, Gemini, OpenCode",
  ...T,
  fn() {
    for (const a of AGENT_LIST) assert(a.tier === "full" || a.tier === "limited", `${a.id}: tier`);
    assertEquals(
      AGENT_LIST.filter((a) => a.tier === "full").map((a) => a.id).sort(),
      ["claude", "codex", "gemini", "opencode"],
    );
    assertEquals(tierOf("claude@strata"), "full"); // a model-server entry takes its base agent's tier
    assertEquals(tierOf("custom-mine"), "limited");
    assertEquals(tierView("codex"), { tier: "full", label: "", limits: "" });
  },
});

Deno.test({
  name: "tiers: the limits shown are exactly the parity ledger's gaps",
  ...T,
  fn() {
    const fromLedger = ledgerGaps();
    for (const a of AGENT_LIST) {
      const shown = new Set<string>(gapsOf(a.id));
      assertEquals(
        [...shown].sort(),
        [...(fromLedger.get(a.id) ?? [])].sort(),
        `${a.id}: gaps from the table vs the ledger`,
      );
      if (a.tier === "full") assertEquals(shown.size, 0, `${a.id}: the full tier has no gaps`);
    }
    // a custom agent: every gap the ledger lists for it
    assertEquals([...CUSTOM_GAPS].sort(), [...(fromLedger.get("custom-parity") ?? [])].sort());
    const known = new Set<string>(AGENT_LIST.map((a) => a.id));
    for (const id of fromLedger.keys()) assert(known.has(id) || id === "custom-parity", `ledger names an unknown agent: ${id}`);
    for (const set of fromLedger.values()) {
      for (const g of set) assert((GAP_ORDER as readonly string[]).includes(g), `a gap without words: ${g}`);
    }
  },
});

Deno.test({
  name: "tiers: the label text says each limit in words",
  ...T,
  fn() {
    const cursor = tierView("cursor");
    assertEquals(cursor.tier, "limited");
    assertEquals(cursor.label, BETA_LIMITED_LABEL);
    assert(cursor.limits.startsWith("Beta, limited: asks before commands (no deny rules); its own subagents edit this folder directly"));
    assert(!tierView("kilo").limits.includes("subagents"), "Kilo's subagents are denied by AIB");
    assertEquals(tierView("vibe").limits, "Beta, limited.");
    assert(tierView("custom-x").limits.includes("cannot run as a helper"));
  },
});
