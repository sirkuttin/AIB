/**
 * Copilot (GitHub Copilot CLI): AIB's shell deny rules as the agent's own launch flags. Copilot runs every command without asking in its
 * autopilot mode (and with allow-all on), where no permission request reaches AIB, so the guard has to be inside its own launch. Its
 * `--deny-tool=shell(<command start>:*)` flag is that: "Deny rules win over every allow, including --allow-all-tools" (`copilot help
 * permissions`), proven on Copilot CLI 1.0.109 over ACP against a stub model (aib-shared/research/agent-cli-facts-2026-12-08.md):
 *   --allow-all-tools --deny-tool='shell(git worktree remove:*)'   `git worktree remove x` is refused, `git worktree add` still runs
 *   --allow-all-tools --deny-tool='shell(git worktree)'            also refused (too wide: `git worktree add` and list go too)
 *   --allow-all-tools --deny-tool='shell(git)'                     does NOT match `git worktree remove x` (the tool part is a command, not a prefix)
 * One flag per rule with `=` (the space form is variadic and would swallow what follows). Like Vibe's list (acp/vibe_deny.ts) this matches
 * the START of a command: `git -C x worktree remove` and a link made by `ln -s` or `New-Item` are not covered, and a PID kill stays allowed.
 * Copilot also refuses `taskkill /IM` and `Stop-Process -Name` by itself.
 */
import { factsOf } from '../agents/agent_table.ts';
import { VIBE_DENY_PREFIXES } from './vibe_deny.ts';

/** The command starts AIB denies for Copilot (the same list as Vibe's: shell_guard.ts and kill_by_name.ts rules, as far as a start can say them). */
export const COPILOT_DENY_PREFIXES: readonly string[] = VIBE_DENY_PREFIXES;

/** The launch flags that carry the deny rules into the agent (`--deny-tool=shell(<start>:*)`, one per rule). */
export function copilotDenyFlags(): string[] {
  return COPILOT_DENY_PREFIXES.map((p) => `--deny-tool=shell(${p}:*)`);
}

/** The deny flags of an agent's table row (`denyFlag`), [] for an agent that takes none. */
export function denyFlagsOf(provider: string): string[] {
  return factsOf(provider)?.denyFlag === 'copilot' ? copilotDenyFlags() : [];
}

/**
 * The launch command with the agent's deny flags placed right after `--acp`, or the command unchanged when the agent takes none, they are
 * already there, or the command is not one the flags can be placed in (no `--acp`: not the Copilot program AIB knows). Never changes the input.
 */
export function withLaunchDeny(provider: string, command: readonly string[]): string[] {
  const flags = denyFlagsOf(provider);
  if (!flags.length) return [...command];
  const missing = flags.filter((f) => !command.includes(f));
  if (!missing.length) return [...command];
  const at = command.indexOf('--acp', 1);
  if (at < 1) return [...command];
  return [...command.slice(0, at + 1), ...missing, ...command.slice(at + 1)];
}
