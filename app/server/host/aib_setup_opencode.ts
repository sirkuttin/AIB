/**
 * OpenCode, Kilo and Vibe rules in Aib.connect (aib_connect_hooks.ts), and the "asked only" rule of agents AIB can neither isolate nor
 * turn off (Cursor, Goose, Cline, Kimi, custom agents).
 */
import type { ConnectHook } from './aib_connect_hooks.ts';
import { NATIVE_ASKED_CHAT_NOTE } from '../acp/prompts.ts';
import { offHooks } from './aib_helpers.ts';

export const opencodeConnectHook: ConnectHook = {
  // An OpenCode agent starts once the chat's MCP servers are known: they go in its OPENCODE_CONFIG_CONTENT (acp/opencode_config.ts),
  // read at its start, so a folder it unloads and reloads brings AIB's tools back. Kilo (the same config) and Vibe (its task tool
  // off in VIBE_DISABLED_TOOLS only with the helper tool: acp/native_off_env.ts) start late for the same reason.
  startsLate: true,
};

const NOT_ISOLATED = "AIB can't isolate or turn off this agent's subagents";

/** Subagents 'none': the chat says so once (new chat) and the instructions ask the agent to do the work itself; nothing is enforced. */
export const askedConnectHook: ConnectHook = {
  prepare() {
    return { hooks: offHooks(NOT_ISOLATED, NOT_ISOLATED), note: NATIVE_ASKED_CHAT_NOTE };
  },
  noteInNewChatOnly: true,
};
