/** OpenCode's rules in Aib.connect (aib_connect_hooks.ts). */
import type { ConnectHook } from './aib_connect_hooks.ts';

export const opencodeConnectHook: ConnectHook = {
  // An OpenCode agent starts once the chat's MCP servers are known: they go in its OPENCODE_CONFIG_CONTENT (acp/opencode_config.ts),
  // read at its start, so a folder it unloads and reloads brings AIB's tools back
  startsLate: true,
};
