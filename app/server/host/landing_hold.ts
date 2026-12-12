/**
 * Design 3.3 (R9, I5b): while a landing holds a chat's folder, an edit or shell call of that chat's MAIN agent that needs no approval
 * (its agent's pre-tool hook is the only place AIB sees it) waits in the hook until the landing lets go. The wait is bounded by the
 * forwarder's own deadline (keeper/hookforward.go hookDeadline, 10 s: past it the call fails closed), so it stays under it; a landing
 * holds a chat for seconds. A subagent's call (it carries an agent_id) works in its own worktree and is never held.
 */
import type { Aib } from './aib.ts';

export const HOOK_HOLD_MS = 8000;
/** Claude's pre-hold hook (keeper/hookhold.go) has its own 60 s forwarder bound; the wait ends a little before it. */
export const CLAUDE_HOLD_MS = 55_000;
/** Calls that never change files or run a command. Anything else (an unknown tool too) is held. */
const READ_ONLY = /^(read|grep|glob|ls|list|search|find|view|cat|webfetch|websearch|web_search|fetch|todowrite|toolsearch|think)/i;

export const isHoldable = (tool: string): boolean => !!tool && !READ_ONLY.test(tool);

/** Resolves when `conversation` is not held by a landing (at once when it is not), or after HOOK_HOLD_MS. */
export async function holdForLanding(aib: Aib, conversation: string, tool: string, subagentCall: boolean, maxMs = HOOK_HOLD_MS): Promise<void> {
  if (subagentCall || !isHoldable(tool)) return;
  const connection = aib.connections.get(conversation);
  if (!connection?.landing) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, maxMs);
    connection.$landingWaiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
