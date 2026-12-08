/**
 * Native subagents off through the agent's own config, one table-driven path (agents/agent_table.ts):
 *   - 'deny'    OpenCode and Kilo: `permission.task: deny` in their inline config (acp/opencode_config.ts, table `configEnv`)
 *   - 'env-off' Vibe: the `task` tool listed in VIBE_DISABLED_TOOLS (table `toolsOffEnv`; checked against vibe's own config layer:
 *               VIBE_<FIELD> is parsed as JSON for a list, and `disabled_tools` is concatenated with the user's own list)
 * The rule for all of them (OpenCode precedent, commit 68af3cba): the native tool goes off ONLY when this chat has AIB's helper tool
 * (Connection.hasHelperTool). Without it the agent keeps its native subagents and is asked not to edit files with them: an agent never
 * ends up with neither. AIB_OPENCODE_DENY_TASK=0 turns every one of them off (one switch).
 */
import { factsOf, subagentControlOf } from '../agents/agent_table.ts';

/** The config path turns this agent's native subagents off (when the chat has the helper tool). */
export function nativeOffByConfig(provider: string): boolean {
  const control = subagentControlOf(provider);
  return control === 'deny' || control === 'env-off';
}

/** Agents whose subagents AIB neither isolates nor turns off: shown in the chat as asked-for only. */
export const nativeAskedOnly = (provider: string): boolean => subagentControlOf(provider) === 'none';

/** Kill switch for the whole config path. */
export function nativeOffConfigEnabled(): boolean {
  return Deno.env.get('AIB_OPENCODE_DENY_TASK') !== '0';
}

/** `env` with the agent's tool-off variable set (Vibe), keeping the tools already listed in it (`inherited`: the server's own value). */
export function withToolsOff(provider: string, env: Record<string, string>, inherited: string | undefined, helperTool: boolean): Record<string, string> {
  const off = factsOf(provider)?.toolsOffEnv;
  if (!off || !helperTool) return env;
  let current: unknown[] = [];
  const text = (env[off.env] ?? inherited ?? '').trim();
  if (text) {
    try {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) return env; // not a list: left as it is
      current = parsed;
    } catch {
      return env;
    }
  }
  const list = [...current.filter((v): v is string => typeof v === 'string')];
  for (const t of off.tools) if (!list.includes(t)) list.push(t);
  return { ...env, [off.env]: JSON.stringify(list) };
}

/** The server's own value of the agent's tool-off variable (what its user set before AIB started it). */
export function toolsOffInherited(provider: string): string | undefined {
  const name = factsOf(provider)?.toolsOffEnv?.env;
  return name ? Deno.env.get(name) : undefined;
}
