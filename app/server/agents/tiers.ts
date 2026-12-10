/**
 * Agent tiers (owner decision 2026-12-09): full support = Claude Code, Codex, Gemini, OpenCode (tested against the real CLI); every
 * other agent, including a custom one, is "Beta, limited". The app shows the label and the limits wherever an agent is named.
 *
 * ONE source of truth: the label and the limits text are generated here from the agent table (agent_table.ts), never written per
 * agent. The limits are the parity gaps: the cells only the tools themselves could fix (work/deno/agent_parity_ledger.json). The
 * test (work/deno/agent_tiers_test.ts) holds the gaps computed here to that ledger, both ways.
 *
 * Leaf module: imports only the agent table. Read by the PC's agent list, the phone's New chat and the WSL list.
 */
import { AGENT_LIST, type AgentFacts, factsOf } from './agent_table.ts';

export type Tier = 'full' | 'limited';

/** The names the parity ledger uses ("<agent> x <gap>"). */
export type Gap =
  | 'guard-without-asking'
  | 'subagents-isolated-or-off'
  | 'helper-capable'
  | 'bypass-level-known'
  | 'helper-level-from-parent';

export const BETA_LIMITED_LABEL = 'Beta, limited';

/** The limit, in plain words, for each gap; listed in the order they are shown. */
export const GAP_WORDS: Readonly<Record<Gap, string>> = {
  'guard-without-asking': 'asks before commands (no deny rules)',
  'subagents-isolated-or-off': 'its own subagents edit this folder directly',
  'helper-capable': 'cannot run as a helper',
  'bypass-level-known': 'its helpers cannot run in full-access mode',
  'helper-level-from-parent': 'has no read-only mode',
};
export const GAP_ORDER: readonly Gap[] = Object.keys(GAP_WORDS) as Gap[];

/** An agent AIB knows nothing about (a custom agent): every gap holds (the ledger's "custom-parity" row). */
export const CUSTOM_GAPS: readonly Gap[] = GAP_ORDER;

/** The gaps of a table entry, derived from its facts. */
export function gapsOfFacts(a: AgentFacts): Gap[] {
  const out: Gap[] = [];
  // no guard of AIB's own inside the agent's launch (keeper hook, inline config, launch flag, config variable)
  if (!a.keeperGuard && a.configEnv.length === 0 && a.denyEnv === null && a.denyFlag === null) out.push('guard-without-asking');
  // its subagents are neither isolated nor turned off in every sign-in (Antigravity: only with an API key)
  if (a.subagents === 'none' || a.subagents === 'hooks-key') out.push('subagents-isolated-or-off');
  if (a.workspaceModes.length === 0) out.push('helper-capable');
  if (a.parentLevels[3].length === 0) out.push('bypass-level-known');
  if (a.parentLevels[0].length === 0) out.push('helper-level-from-parent');
  return out;
}

/** The gaps of an agent id (a model-server entry takes its base agent's; a custom or unknown agent has all of them). */
export function gapsOf(provider: string): readonly Gap[] {
  const a = factsOf(provider);
  return a ? gapsOfFacts(a) : CUSTOM_GAPS;
}

/** The tier of an agent id: the table's; a custom or unknown agent is limited. */
export function tierOf(provider: string): Tier {
  return factsOf(provider)?.tier ?? 'limited';
}

/** "Beta, limited: asks before commands (no deny rules); its own subagents edit this folder directly." */
export function limitsText(gaps: readonly Gap[], provider = ''): string {
  const keyOnly = factsOf(provider)?.subagents === 'hooks-key'; // Antigravity: isolated only when an API key is saved
  const words = GAP_ORDER.filter((g) => gaps.includes(g)).map((g) =>
    g === 'subagents-isolated-or-off' && keyOnly ? GAP_WORDS[g] + ' unless an API key is saved' : GAP_WORDS[g]
  );
  return `${BETA_LIMITED_LABEL}${words.length ? ': ' + words.join('; ') : ''}.`;
}

export interface TierView {
  tier: Tier;
  /** 'Beta, limited' for the limited tier, '' for full */
  label: string;
  /** The label and the limits as one sentence; '' for full */
  limits: string;
}

/** What the app shows for an agent id: nothing for the full tier. */
export function tierView(provider: string): TierView {
  const tier = tierOf(provider);
  if (tier === 'full') return { tier, label: '', limits: '' };
  return { tier, label: BETA_LIMITED_LABEL, limits: limitsText(gapsOf(provider), provider) };
}

/** Every catalog agent's tier, for the test. */
export const TIERS: Readonly<Record<string, Tier>> = Object.fromEntries(AGENT_LIST.map((a) => [a.id, a.tier]));

/** The three fields every agent row of the API carries (PC list, phone, WSL list): tier, tierLabel, tierLimits (`limits` is taken: Codex's usage limits). */
export function tierRow(provider: string): { tier: Tier; tierLabel: string; tierLimits: string } {
  const v = tierView(provider);
  return { tier: v.tier, tierLabel: v.label, tierLimits: v.limits };
}
