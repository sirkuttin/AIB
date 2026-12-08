/**
 * OpenCode has no hook AIB can use and, in a mode that does not ask, no permission request for allow/conn_io.ts to refuse (2026-12-02:
 * an OpenCode chat linked its worktree to aib-shared and ran `git worktree remove --force`). It does have its own deny list, so AIB
 * hands it the shell_guard rule as deny rules, in every mode, through OPENCODE_CONFIG_CONTENT (inline config, merged over the user's
 * own files, which stay untouched): `permissions` (OpenCode 2, opencode.ai/docs/permissions: ordered rules, the last match wins, a
 * deny cannot be overridden by an approval saved with "allow always") and the older `permission.bash` map (still accepted by 2).
 * UNCONFIRMED against a real run (no installs): that OPENCODE_CONFIG_CONTENT is still read by 2.x, and that a 1.x OpenCode accepts
 * the unknown `permissions` key.
 */
import { sharedGuardGlobs } from '../allow/shell_guard.ts';
import { killByNameGlobs } from '../allow/kill_by_name.ts';
import type { McpServer } from './breadth.ts';
import { factsOf, mcpRouteOf } from '../agents/agent_table.ts';
import { nativeOffConfigEnabled } from './native_off_env.ts';

export const OPENCODE_CONFIG_ENV = 'OPENCODE_CONFIG_CONTENT';

/**
 * OpenCode's native `task` tool is denied in a chat that has AIB's helper tool (parallel work goes to AIB's helpers). It was off by
 * default from 2026-12-07 because AIB's tools vanished from OpenCode chats; the cause was found (see opencodeUsable) and fixed, so
 * it is on again. AIB_OPENCODE_DENY_TASK=0 turns it off.
 */
export function opencodeDenyTaskEnabled(): boolean {
  return nativeOffConfigEnabled();
}

/** The environment variables the inline config goes in for this agent (table configEnv: OpenCode's; Kilo's own plus OpenCode's). */
export const configEnvOf = (provider: string): readonly string[] => factsOf(provider)?.configEnv ?? [];

export function isOpenCodeProvider(provider: string): boolean {
  return mcpRouteOf(provider) === 'opencode-config'; // agents/agent_table.ts mcpRoute
}

/** The JSON text for OPENCODE_CONFIG_CONTENT: `current` (an inline config already in the environment) plus the deny rules last. */
export function withOpenCodeDeny(current: string | undefined, helperTool = true, servers: McpServer[] = []): string | null {
  let base: Record<string, unknown> = {};
  if (current && current.trim()) {
    try {
      const parsed = JSON.parse(current);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      base = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const globs = [...sharedGuardGlobs(), ...killByNameGlobs()]; // aib-shared links, worktree remove, kill by name
  const rules = Array.isArray(base.permissions) ? [...base.permissions] : [];
  for (const resource of globs) rules.push({ action: 'shell', resource, effect: 'deny' });
  const old = base.permission;
  const oldObject = old && typeof old === 'object' && !Array.isArray(old) ? old as Record<string, unknown> : {};
  const bash = oldObject.bash && typeof oldObject.bash === 'object' ? { ...(oldObject.bash as Record<string, unknown>) } : {};
  for (const g of globs) bash[g] = 'deny';
  // Native subagents off (foreground and background launches both go through the `task` tool): parallel work goes to AIB's helper
  // tool, which gives it a worktree, an Activity row and landing (same line as Maki and Copilot, subagents/native_off.ts).
  // Only when this chat really has the helper tool: a chat without it (no AIB tool server, a helper chat that cannot lead helpers)
  // keeps its native `task`, so it never ends up with neither.
  if (helperTool) rules.push({ action: 'task', resource: '*', effect: 'deny' });
  return JSON.stringify({
    ...base,
    permissions: rules,
    permission: { ...oldObject, bash, ...(helperTool ? { task: 'deny' } : {}) },
    experimental: { ...asObject(base.experimental), location_idle_timeout: false },
    ...(servers.length ? { mcp: { ...asObject(base.mcp), ...opencodeMcp(servers) } } : {}),
  });
}

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

const record = (items: { name: string; value: string }[]): Record<string, string> => Object.fromEntries(items.map((i) => [i.name, i.value]));

/**
 * Why the servers go in the config and not in ACP session/new: OpenCode 2.2.7 adds the MCP servers of session/new and session/load
 * once, at runtime. After 60 minutes idle it unloads the project folder, which stops AIB's forwarder for good, and the next prompt
 * reloads the folder WITHOUT them: AIB's tools (helper, doc, publish) vanished. Servers in the config are started again on every
 * reload. (Same idea as Codex: acp/codex_mcp.ts.) `experimental.location_idle_timeout: false` also keeps the folder from unloading.
 * The first server of a name wins.
 */
export function opencodeUsable(servers: McpServer[]): McpServer[] {
  const given = new Set<string>();
  return servers.filter((s) => !given.has(s.name) && given.add(s.name));
}

/** AIB's servers as OpenCode `mcp` entries: `{type: "local", command: [...], environment, enabled}` / `{type: "remote", url, headers, enabled}`. */
export function opencodeMcp(servers: McpServer[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of opencodeUsable(servers)) {
    out[s.name] = 'type' in s
      ? { type: 'remote', url: s.url, headers: record(s.headers), enabled: true }
      : { type: 'local', command: [s.command, ...s.args], environment: record(s.env), enabled: true };
  }
  return out;
}

/** `env` with the deny rules for an OpenCode chat; `env` itself for any other agent. */
export function withOpenCodeGuard(
  provider: string,
  env: Record<string, string>,
  inherited?: string,
  helperTool = true,
  servers: McpServer[] = [],
): Record<string, string> {
  if (!isOpenCodeProvider(provider)) return env;
  const names = configEnvOf(provider);
  const merged = withOpenCodeDeny(names.map((n) => env[n]).find((v) => v) ?? inherited, helperTool, servers);
  return merged === null ? env : { ...env, ...Object.fromEntries(names.map((n) => [n, merged])) };
}
