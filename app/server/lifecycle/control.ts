/**
 * I2 of the agent work lifecycle (design 5, slice S4): nothing runs with its subagent control off. This file is the read-only check,
 * one per control type of the agent table (agents/agent_table.ts `subagents`):
 *   hooks / hooks-key  the chat's hooks record is given (or its deny rules stand in), never "AIB could not set up its hooks"
 *   fence              Gemini's admin-policy fence is in place
 *   deny               OpenCode, Kilo: the spawn env's inline config carries the shell guard deny rules and, with the helper tool, `task: deny`
 *   off-flag           Copilot: the native-off flag AND the `--deny-tool` flags are in the launch command; Maki: its off flag
 *   env-off            Vibe: VIBE_DISABLED_TOOLS lists `task` and VIBE_TOOLS carries the deny prefixes
 *   none               waived (the ledger says so); I5 holds by the whole-turn gate instead
 *
 * A spawn is proven from what AIB handed to the process (command + environment) and the proof goes in the chat note, which the keeper
 * stores with the channel (the keeper's own list shows command and args, never the environment). A take-over reads that stored record
 * back (`proofFromNote`) and, for the flags, checks it against the command the keeper lists. A record that cannot be read, or says
 * "not in force", is `unproven`: the chat restarts with its control when it is idle (Aib.staleWhy 'control', the stale-chat restart),
 * and until then its target is held for its whole turn like a `none` agent's.
 */
import { factsOf, subagentControlOf, type SubagentControl } from '../agents/agent_table.ts';
import { killByNameGlobs } from '../allow/kill_by_name.ts';
import { sharedGuardGlobs } from '../allow/shell_guard.ts';
import { configEnvOf } from '../acp/opencode_config.ts';
import { copilotDenyFlags } from '../acp/launch_deny.ts';
import { VIBE_DENY_PREFIXES } from '../acp/vibe_deny.ts';
import { COPILOT_FLAG, MAKI_FLAG, nativeOffAgent } from '../subagents/native_off.ts';

/** What one control looks like right now: `ok` it is in force (or waived), `why` the plain reason when not (or the waiver). */
export interface ControlProof {
  control: SubagentControl;
  ok: boolean;
  why: string;
}

/** What AIB gave the agent: the facts every control is read from. */
export interface SpawnEvidence {
  command: readonly string[];
  env?: Readonly<Record<string, string>>;
  /** The chat has AIB's helper tool (deny and env-off only turn the native task tool off then; never neither). */
  helperTool?: boolean;
  /** AIB_OPENCODE_DENY_TASK is not 0 (the one switch of the config path). */
  denyTaskEnabled?: boolean;
  /** Hooks record: `given` (its agent runs AIB's hooks), `denied` (deny rules stand in), `off` the reason when neither. */
  hooks?: { given: boolean; denied: boolean; off: string } | null;
  /** Gemini's fence is in place. */
  fence?: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The start of the `off` text of a chat whose hook setup failed (host/aib_helpers.ts HOOKS_SETUP_FAILED; repeated so this file imports no host code). */
const SETUP_FAILED = 'AIB could not set up its hooks';

function parseJson(text: string | undefined): Record<string, unknown> | null {
  if (!text || !text.trim()) return null;
  try {
    const v = JSON.parse(text);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** `deny`: every inline config the agent reads (table configEnv) carries the guard rules, and the task deny when the chat has the helper tool. */
function proveDeny(provider: string, ev: SpawnEvidence): ControlProof {
  const names = configEnvOf(provider);
  const needTask = ev.helperTool !== false && ev.denyTaskEnabled !== false;
  const globs = [...sharedGuardGlobs(), ...killByNameGlobs()];
  for (const name of names) {
    const config = parseJson(ev.env?.[name]);
    if (!config) return { control: 'deny', ok: false, why: `${name} is not set to a config AIB wrote` };
    const permission = isObject(config.permission) ? config.permission : {};
    const bash = isObject(permission.bash) ? permission.bash : {};
    const rules = Array.isArray(config.permissions) ? config.permissions.filter(isObject) : [];
    if (!globs.every((g) => bash[g] === 'deny')) return { control: 'deny', ok: false, why: `${name} lacks the shell guard deny rules` };
    if (needTask) {
      const taskRule = rules.some((r) => r.action === 'task' && r.resource === '*' && r.effect === 'deny');
      if (permission.task !== 'deny' || !taskRule) return { control: 'deny', ok: false, why: `${name} does not deny the task tool` };
    }
  }
  return names.length
    ? { control: 'deny', ok: true, why: needTask ? '' : 'no helper tool in this chat: the native task tool stays (never neither)' }
    : { control: 'deny', ok: false, why: 'the agent has no inline config variable' };
}

/** `off-flag`: Copilot's native-off flag and every `--deny-tool` flag, or Maki's off flag, are in the launch command. */
function proveOffFlag(provider: string, ev: SpawnEvidence): ControlProof {
  const agent = nativeOffAgent(provider);
  const has = (flag: string) => ev.command.includes(flag);
  if (agent === 'maki') {
    return has(MAKI_FLAG) ? { control: 'off-flag', ok: true, why: '' } : { control: 'off-flag', ok: false, why: `the launch command lacks ${MAKI_FLAG}` };
  }
  if (agent === 'copilot') {
    if (!has(COPILOT_FLAG)) return { control: 'off-flag', ok: false, why: `the launch command lacks ${COPILOT_FLAG}` };
    const missing = copilotDenyFlags().filter((f) => !has(f));
    return missing.length
      ? { control: 'off-flag', ok: false, why: `the launch command lacks ${missing.length} --deny-tool flag(s)` }
      : { control: 'off-flag', ok: true, why: '' };
  }
  return { control: 'off-flag', ok: false, why: 'the agent has no off flag' };
}

/** `env-off` (Vibe): `task` in the tools-off list and the deny prefixes in VIBE_TOOLS' bash denylist. */
function proveEnvOff(provider: string, ev: SpawnEvidence): ControlProof {
  const facts = factsOf(provider);
  const off = facts?.toolsOffEnv;
  const denyName = facts?.denyEnv;
  const needTask = ev.helperTool !== false && ev.denyTaskEnabled !== false;
  if (needTask && off) {
    let list: unknown = null;
    try {
      list = JSON.parse(ev.env?.[off.env] ?? '');
    } catch { /* not JSON */ }
    if (!Array.isArray(list) || !off.tools.every((t) => (list as unknown[]).includes(t))) {
      return { control: 'env-off', ok: false, why: `${off.env} does not list ${off.tools.join(', ')}` };
    }
  }
  if (denyName) {
    const tools = parseJson(ev.env?.[denyName]);
    const bash = tools && isObject(tools.bash) ? tools.bash : null;
    const list = bash && Array.isArray(bash.denylist) ? bash.denylist : null;
    if (!list || !VIBE_DENY_PREFIXES.every((p) => list.includes(p))) return { control: 'env-off', ok: false, why: `${denyName} lacks the shell deny list` };
  }
  return { control: 'env-off', ok: true, why: needTask ? '' : 'no helper tool in this chat: the native task tool stays (never neither)' };
}

/** The hooks record as the proof reads it. */
export function hooksFacts(h: { settings?: { hooks?: unknown } | null; adopted?: boolean; deny?: unknown; off: string } | null | undefined) {
  if (!h) return null;
  const hooks = h.settings?.hooks;
  return { given: (isObject(hooks) && Object.keys(hooks).length > 0) || h.adopted === true, denied: isObject(h.deny), off: h.off };
}

/** Is this chat's control in force, from what AIB gave its agent? Never throws. */
export function proveControl(provider: string, ev: SpawnEvidence): ControlProof {
  const control = subagentControlOf(provider);
  switch (control) {
    case 'none':
      return { control, ok: true, why: "waived: AIB cannot see or turn off this agent's subagents" };
    case 'hooks':
    case 'hooks-key': {
      const h = ev.hooks;
      // no record: not decided (a chat taken over from a note older than the record, a fixture); a new chat never starts without its
      // hooks (aaa8c444), so this is the only place "unknown" is read as in force
      if (!h) return { control, ok: true, why: 'no hooks record (not decided)' };
      if (h.given || h.denied) return { control, ok: true, why: '' };
      if (h.off.startsWith(SETUP_FAILED)) return { control, ok: false, why: h.off };
      return { control, ok: true, why: h.off ? `not applicable: ${h.off}` : '' };
    }
    case 'fence':
      return ev.fence ? { control, ok: true, why: '' } : { control, ok: false, why: 'the Gemini fence is not in place' };
    case 'deny':
      return proveDeny(provider, ev);
    case 'off-flag':
      return proveOffFlag(provider, ev);
    case 'env-off':
      return proveEnvOff(provider, ev);
  }
}

// ---- the proof in the chat note (the keeper stores it with the channel's spawn) -------------------------------------------------

/** The proof as written in the `chat` note. */
export const proofNote = (p: ControlProof): Record<string, unknown> => ({ control: p.control, ok: p.ok, ...(p.why ? { why: p.why.slice(0, 300) } : {}) });

/**
 * A take-over's reading of the stored record: the proof when the note carries one for this agent's control, else null (a note older
 * than the record: unproven). A flag control is also checked against the command the keeper lists, so a note cannot claim a flag the
 * agent was not started with.
 */
export function proofFromNote(provider: string, raw: unknown, keeperCommand: readonly string[] = []): ControlProof | null {
  const control = subagentControlOf(provider);
  if (control === 'none') return { control, ok: true, why: 'waived' };
  if (!isObject(raw) || raw.control !== control || typeof raw.ok !== 'boolean') return null;
  const stored: ControlProof = { control, ok: raw.ok, why: typeof raw.why === 'string' ? raw.why : '' };
  if (control === 'off-flag' && stored.ok && keeperCommand.length) {
    const listed = proveOffFlag(provider, { command: keeperCommand });
    if (!listed.ok) return { control, ok: false, why: `the keeper's spawn record shows it: ${listed.why}` };
  }
  return stored;
}
