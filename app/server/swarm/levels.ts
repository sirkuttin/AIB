/**
 * Permission levels of the modes each agent offers, so a helper starts at the same level as the chat that started it (owner
 * 2026-11-29: "a helper obtains the same level permissions as the main agent that started it").
 *
 *   0 plan / read-only   1 ask (default)   2 edit inside the folder   3 bypass (full access)
 *
 * A helper works in its own copy of the project, so asking per edit there protects nothing: it is never below level 2, except when
 * the starting chat is read-only (plan), whose helpers start read-only. An unknown parent mode gives the edit level (the safe default,
 * logged once so a gap gets noticed).
 * A helper's provider that does not offer a level gets the closest LOWER level it offers, never a broader one.
 */
import { baseAgent } from '../agents/claude_family.ts';

export type Level = 0 | 1 | 2 | 3;
export const READ_ONLY: Level = 0;
export const EDIT: Level = 2;

/** Each agent's known mode ids by level, best first within a level. `agent` (Codex Auto review) is its own mode and is not mapped. */
export const MODE_LEVELS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  claude: [['plan'], ['default'], ['acceptEdits'], ['bypassPermissions']],
  // codex-acp 2.6+: read-only / workspace-write / agent / agent-full-access; older: read-only / auto / full-access
  codex: [['read-only'], [], ['workspace-write', 'auto'], ['agent-full-access', 'full-access']],
  gemini: [['plan'], ['default'], ['autoEdit'], ['yolo']],
  // opencode acp: build (the default agent: its tools run by the configured permissions, so it is the edit level) / plan (read-only)
  opencode: [['plan'], [], ['build'], []],
};

/**
 * The level of every mode a PARENT chat can be in, by what the chat really does: 3 = it runs shell commands without asking the owner,
 * 0 = read-only. Every provider of the catalog has an entry (a test checks it); a mode not listed is unknown and gives the edit level.
 * OpenCode build: AIB's config (acp/opencode_config.ts) only adds deny rules and OpenCode's default permission is allow, so build
 * runs bash without asking: bypass. The other agents' ids come from their docs and are UNCONFIRMED against real runs; where a mode
 * is not listed here the agent asks (copilot, cursor agent, cline act, maki build, kilo, kimi) so the edit level is the true level.
 */
export const PARENT_LEVELS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  ...MODE_LEVELS,
  opencode: [['plan'], [], [], ['build']],
  qwen: [['plan'], ['default'], ['auto-edit'], ['yolo']],
  copilot: [['https://agentclientprotocol.com/protocol/session-modes#plan'], [], [], []],
  cursor: [['plan', 'ask'], [], [], []],
  goose: [['chat'], ['approve', 'smart_approve'], [], ['auto']],
  vibe: [['plan'], ['default'], ['accept-edits'], ['auto-approve']],
  cline: [['plan'], [], [], []],
  kimi: [[], [], [], []],
  kilo: [['plan', 'architect', 'ask'], [], [], []],
  maki: [['plan'], [], [], []],
  antigravity: [['plan'], ['default'], ['accept-edits'], []],
};

const warned = new Set<string>();

/** The level of a PARENT chat's mode (see PARENT_LEVELS); null when unknown (logged once per provider and mode). */
export function parentLevelOf(provider: string, modeId: string | null | undefined): Level | null {
  const base = baseAgent(provider);
  const table = PARENT_LEVELS[base];
  const at = table && modeId ? table.findIndex((ids) => ids.includes(modeId)) : -1;
  if (at >= 0) return at as Level;
  const key = `${base}:${modeId ?? ''}`;
  if (!warned.has(key)) {
    warned.add(key);
    console.warn(`[swarm] unknown parent mode "${modeId ?? ''}" of ${base}: its helpers start at the edit level`);
  }
  return null;
}

/** The level of a mode id of an agent (`claude@strata` counts as `claude`); null when it is not known. */
export function levelOf(provider: string, modeId: string | null | undefined): Level | null {
  const table = MODE_LEVELS[baseAgent(provider)];
  if (!table || !modeId) return null;
  const at = table.findIndex((ids) => ids.includes(modeId));
  return at < 0 ? null : (at as Level);
}

/**
 * The mode ids a helper of `helper` may start in, best first (the connection takes the first one the agent offers): the parent's
 * level, then each lower level down to the floor. [] when AIB knows no mode for that provider (it cannot be a helper).
 */
export function helperModes(parentProvider: string, parentMode: string | null | undefined, helper: string): string[] {
  const table = MODE_LEVELS[baseAgent(helper)];
  if (!table) return [];
  const level = parentLevelOf(parentProvider, parentMode);
  if (level === READ_ONLY) return [...table[READ_ONLY]];
  const top = level === null || level < EDIT ? EDIT : level;
  const out: string[] = [];
  for (let l = top; l >= EDIT; l--) out.push(...table[l]);
  return out;
}

/** The current mode id in a live chat state (its session settings), or ''. */
export function currentModeOf(state: Record<string, unknown>): string {
  const settings = state.settings;
  const modes = settings && typeof settings === 'object' ? (settings as { modes?: unknown }).modes : null;
  const id = modes && typeof modes === 'object' ? (modes as { currentModeId?: unknown }).currentModeId : '';
  return typeof id === 'string' ? id : '';
}
