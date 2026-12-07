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

export const OPENCODE_CONFIG_ENV = 'OPENCODE_CONFIG_CONTENT';

export function isOpenCodeProvider(provider: string): boolean {
  return provider === 'opencode';
}

/** The JSON text for OPENCODE_CONFIG_CONTENT: `current` (an inline config already in the environment) plus the deny rules last. */
export function withOpenCodeDeny(current: string | undefined): string | null {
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
  const globs = sharedGuardGlobs();
  const rules = Array.isArray(base.permissions) ? [...base.permissions] : [];
  for (const resource of globs) rules.push({ action: 'shell', resource, effect: 'deny' });
  const old = base.permission;
  const oldObject = old && typeof old === 'object' && !Array.isArray(old) ? old as Record<string, unknown> : {};
  const bash = oldObject.bash && typeof oldObject.bash === 'object' ? { ...(oldObject.bash as Record<string, unknown>) } : {};
  for (const g of globs) bash[g] = 'deny';
  // Native subagents off (foreground and background launches both go through the `task` tool): parallel work goes to AIB's helper
  // tool, which gives it a worktree, an Activity row and landing (same line as Maki and Copilot, subagents/native_off.ts).
  rules.push({ action: 'task', resource: '*', effect: 'deny' });
  return JSON.stringify({ ...base, permissions: rules, permission: { ...oldObject, bash, task: 'deny' } });
}

/** `env` with the deny rules for an OpenCode chat; `env` itself for any other agent. */
export function withOpenCodeGuard(provider: string, env: Record<string, string>, inherited?: string): Record<string, string> {
  if (!isOpenCodeProvider(provider)) return env;
  const merged = withOpenCodeDeny(env[OPENCODE_CONFIG_ENV] ?? inherited);
  return merged === null ? env : { ...env, [OPENCODE_CONFIG_ENV]: merged };
}
