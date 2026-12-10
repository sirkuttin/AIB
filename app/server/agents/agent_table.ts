/**
 * THE agent table: one entry per catalog agent (the built-ins and every Beta agent) holding every per-agent fact that used to be
 * spread over about fourteen separate lists. Every list reads from here; a new agent is one entry here (plus its catalog row), and
 * agent_table_test.ts fails when an entry is missing or has a field left out. There are no optional fields and no defaults: a fact
 * that does not apply to an agent is written down as `null`, `false` or `[]` on purpose.
 *
 * No imports: a leaf module, read by claude_family.ts, swarm/, allow/, acp/, host/, wsl/ and toolservers/.
 *
 * Levels (helperLevels, parentLevels): the mode ids of each permission level, best first within a level:
 *   0 plan / read-only   1 ask (default)   2 edit inside the folder   3 bypass (full access)
 *
 * Facts that are code and not data stay in code (the per-agent rule bodies of the test auth guard, the connect-time hook functions,
 * the Go keeper's hook list); agent_table_test.ts checks that those agree with the table.
 */

export type AgentKey =
  | 'claude'
  | 'codex'
  | 'copilot'
  | 'opencode'
  | 'gemini'
  | 'qwen'
  | 'cursor'
  | 'goose'
  | 'vibe'
  | 'cline'
  | 'kimi'
  | 'kilo'
  | 'maki'
  | 'antigravity';

export type LevelIds = readonly [readonly string[], readonly string[], readonly string[], readonly string[]];
export type ApiKind = 'anthropic' | 'responses' | 'chat';
export type ToolServerReach = 'enforced' | 'partial' | 'none';

/** What AIB does about the agent's own subagents. */
export type SubagentControl =
  | 'hooks' // hooks with worktree rules and landing (Claude, Codex, Qwen)
  | 'hooks-key' // Antigravity: hooks only with an API key saved (its own --gemini-dir)
  | 'fence' // Gemini: the admin-policy fence and redirect
  | 'deny' // OpenCode, Kilo: its task tool denied in the inline config (configEnv), only when the chat has AIB's helper tool
  | 'off-flag' // Maki, Copilot: turned off by a launch flag
  | 'env-off' // Vibe: its task tool listed in a config environment variable (toolsOffEnv), only when the chat has AIB's helper tool
  | 'none'; // nothing (a gap: the parity ledger lists it)

/** How AIB's own tool server reaches the agent. */
export type McpRoute = 'acp' | 'codex-config' | 'opencode-config' | 'copilot-file';

/** The permission request shapes AIB's allow rules can read (allow/matcher.ts readRequest); 'generic' is the ACP common shape only. */
export type RequestShape = 'claude' | 'codex' | 'gemini' | 'antigravity' | 'generic';

/**
 * Where AIB's allow rules read the shell command of a permission request (allow/matcher.ts readRequest):
 * 'shape'             the recorded shape of requestShape ('claude' | 'codex' | 'gemini' | 'antigravity') carries it;
 * 'rawInput.command'  an ACP `execute` request whose rawInput.command is the command string (the argument name of the agent's own
 *                     shell tool; UNCONFIRMED against a recorded request: no real CLI is installed for tests);
 * null                the agent's request carries no command text AIB knows of: every command asks (honest gap).
 */
export type ShellCommandSource = 'shape' | 'rawInput.command' | 'title-backticks' | null;

export interface AgentFacts {
  readonly id: AgentKey;
  readonly kind: 'builtin' | 'beta';
  /**
   * Owner decision 2026-12-09: 'full' = Claude Code, Codex, Gemini, OpenCode (tested against the real CLI); every other agent is
   * 'limited' ("Beta, limited"): the app says so and shows its limits (agents/tiers.ts, generated from this table).
   */
  readonly tier: 'full' | 'limited';
  /** Helper mode table (swarm/levels.ts MODE_LEVELS); null: AIB knows no helper modes. */
  readonly helperLevels: LevelIds | null;
  /** The level of every mode a PARENT chat can be in (swarm/levels.ts PARENT_LEVELS). */
  readonly parentLevels: LevelIds;
  /** The mode ids that edit inside the workspace, most wanted first (swarm/rules.ts); [] cannot be a helper. */
  readonly workspaceModes: readonly string[];
  readonly subagents: SubagentControl;
  /** `maki` / `copilot`: the launch flag that turns subagents off (subagents/native_off.ts); null for the others. */
  readonly nativeOff: 'maki' | 'copilot' | null;
  /**
   * OpenCode family (mcpRoute 'opencode-config'): the environment variables whose inline JSON config AIB writes (MCP servers, the
   * shell_guard deny rules, the task deny; acp/opencode_config.ts). [] for every other agent.
   */
  readonly configEnv: readonly string[];
  /** 'env-off': the environment variable holding a JSON list of tool names to turn off, and the tools (acp/native_off_env.ts); null otherwise. */
  readonly toolsOffEnv: { readonly env: string; readonly tools: readonly string[] } | null;
  /**
   * The environment variable that carries AIB's shell deny rules into the agent's own settings (acp/vibe_deny.ts: Vibe's VIBE_TOOLS,
   * merged with the user's own tools table, never replacing it); null: no such path (the keeper hook list, the inline config, or none).
   */
  readonly denyEnv: string | null;
  /**
   * `copilot`: AIB adds its shell deny rules to the launch command as the agent's own `--deny-tool=shell(<command start>:*)` flags
   * (acp/launch_deny.ts; deny rules win over every allow rule and over --allow-all-tools, proven on Copilot CLI 1.0.109); null: no such path.
   */
  readonly denyFlag: 'copilot' | null;
  /** Take-over restores the chat's subagent hooks record (host/aib_keeper.ts). */
  readonly restoresHooks: boolean;
  /** Take-over settles subagents that ended while AIB was down (host/aib_keeper.ts). */
  readonly settlesEndedSubagents: boolean;
  /** The agent's subagent setup runs in a WSL distro (wsl/helper subagent.setup). */
  readonly wslSubagents: boolean;
  readonly mcpRoute: McpRoute;
  readonly requestShape: RequestShape;
  /** Where the shell command of this agent's permission requests is read for allow rules (see ShellCommandSource). */
  readonly shellCommand: ShellCommandSource;
  /** The keeper's hook forwarder guards this agent's shell commands (keeper/hookforward.go, hookforward_agy.go). */
  readonly keeperGuard: boolean;
  /** Position in the test auth guard's program-name guess (acp/test_auth_guard.ts); null: no rule, a real launch is refused. */
  readonly testAuthRank: number | null;
  /** Which sign-in probe checks the agent: agents/signin.ts (builtin) or agents/beta_signin.ts (beta). */
  readonly signinProbe: 'builtin' | 'beta';
  /** The WSL helper: finds the agent in a distro, offers it in the WSL agent list (Beta only), reads its sign-in. */
  readonly wsl: { readonly detect: boolean; readonly picker: boolean; readonly signinStatus: boolean };
  /** Per-project tool servers: launch args/env are built for the chat; the agent's own config is read; the card line (null: no line). */
  readonly toolServers: {
    readonly launch: boolean;
    readonly discover: boolean;
    readonly reach: { readonly rank: number; readonly name: string; readonly level: ToolServerReach; readonly text: string } | null;
  };
  /** Has an entry in the connect-time hook map (host/aib_connect_hooks.ts CONNECT_HOOKS). */
  readonly connectHook: boolean;
  /** Can take a model server ("Use with"): makes `<id>@<server>` entries; null otherwise. */
  readonly modelServer: { readonly label: string; readonly kinds: readonly ApiKind[] } | null;
  /** Has an official source of limit data (state/usage_limits.ts); other agents show no chip. */
  readonly limits: boolean;
}

const E: readonly string[] = [];
const SIMPLE_TEXT = 'servers and single tools';

export const AGENT_TABLE = {
  claude: {
    id: 'claude',
    kind: 'builtin',
    tier: 'full',
    helperLevels: [['plan'], ['default'], ['acceptEdits'], ['bypassPermissions']],
    parentLevels: [['plan'], ['default'], ['acceptEdits'], ['bypassPermissions']],
    workspaceModes: ['acceptEdits'], // claude-agent-acp
    subagents: 'hooks',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: true,
    settlesEndedSubagents: true,
    wslSubagents: true,
    mcpRoute: 'acp',
    requestShape: 'claude',
    shellCommand: 'shape',
    keeperGuard: true,
    testAuthRank: 0,
    signinProbe: 'builtin',
    wsl: { detect: true, picker: false, signinStatus: true },
    toolServers: { launch: true, discover: true, reach: { rank: 0, name: 'Claude Code', level: 'enforced', text: SIMPLE_TEXT } },
    connectHook: true,
    modelServer: { label: 'Claude Code', kinds: ['anthropic'] },
    limits: true,
  },
  codex: {
    id: 'codex',
    kind: 'builtin',
    tier: 'full',
    // codex-acp 2.6+: read-only / workspace-write / agent / agent-full-access; older: read-only / auto / full-access
    helperLevels: [['read-only'], E, ['workspace-write', 'auto'], ['agent-full-access', 'full-access']],
    parentLevels: [['read-only'], E, ['workspace-write', 'auto'], ['agent-full-access', 'full-access']],
    workspaceModes: ['workspace-write', 'auto'],
    subagents: 'hooks',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: true,
    settlesEndedSubagents: false,
    wslSubagents: true,
    mcpRoute: 'codex-config',
    requestShape: 'codex',
    shellCommand: 'shape',
    keeperGuard: true,
    testAuthRank: 1,
    signinProbe: 'builtin',
    wsl: { detect: true, picker: false, signinStatus: true },
    toolServers: { launch: true, discover: true, reach: { rank: 1, name: 'Codex', level: 'enforced', text: SIMPLE_TEXT } },
    connectHook: true,
    modelServer: { label: 'Codex', kinds: ['responses', 'chat'] },
    limits: true,
  },
  copilot: {
    id: 'copilot',
    kind: 'beta',
    tier: 'limited',
    helperLevels: null,
    // Copilot CLI 1.0.109 `--acp` (probed with a stub model, 2026-12-08): modes #agent (asks before shell, edits and paths outside the folder),
    // #plan, #autopilot (allow-all: "Autonomous mode that enables allow-all"). No mode edits without asking, so it has no helper mode.
    parentLevels: [
      ['https://agentclientprotocol.com/protocol/session-modes#plan'],
      ['https://agentclientprotocol.com/protocol/session-modes#agent'],
      E,
      ['https://agentclientprotocol.com/protocol/session-modes#autopilot'],
    ],
    workspaceModes: E,
    subagents: 'off-flag',
    nativeOff: 'copilot',
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: 'copilot',
    restoresHooks: true,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'copilot-file',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: false,
    testAuthRank: 5,
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: true, discover: true, reach: { rank: 4, name: 'GitHub Copilot CLI', level: 'enforced', text: SIMPLE_TEXT } },
    connectHook: true,
    modelServer: null,
    limits: false,
  },
  opencode: {
    id: 'opencode',
    kind: 'beta',
    tier: 'full',
    // opencode acp: build (the default agent: its tools run by the configured permissions, so it is the edit level) / plan (read-only)
    helperLevels: [['plan'], E, ['build'], E],
    // OpenCode build: AIB's config only adds deny rules and OpenCode's default permission is allow, so build runs bash without asking
    parentLevels: [['plan'], E, E, ['build']],
    workspaceModes: ['build'],
    subagents: 'deny',
    nativeOff: null,
    configEnv: ['OPENCODE_CONFIG_CONTENT'],
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: false,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'opencode-config',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: false,
    testAuthRank: 6,
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: false, discover: false, reach: null },
    connectHook: true,
    modelServer: null,
    limits: false,
  },
  gemini: {
    id: 'gemini',
    kind: 'beta',
    tier: 'full',
    helperLevels: [['plan'], ['default'], ['autoEdit'], ['yolo']],
    parentLevels: [['plan'], ['default'], ['autoEdit'], ['yolo']],
    workspaceModes: ['autoEdit'], // gemini --experimental-acp: default / autoEdit / yolo
    subagents: 'fence',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: false,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'acp',
    requestShape: 'gemini',
    shellCommand: 'shape',
    keeperGuard: true,
    testAuthRank: 2,
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: true, discover: true, reach: { rank: 2, name: 'Gemini CLI', level: 'enforced', text: SIMPLE_TEXT } },
    connectHook: true,
    modelServer: null,
    limits: false,
  },
  qwen: {
    id: 'qwen',
    kind: 'beta',
    tier: 'limited',
    helperLevels: [['plan'], ['default'], ['auto-edit'], ['yolo']],
    parentLevels: [['plan'], ['default'], ['auto-edit'], ['yolo']],
    workspaceModes: ['auto-edit'],
    subagents: 'hooks',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: true,
    settlesEndedSubagents: false,
    wslSubagents: true,
    mcpRoute: 'acp',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: true,
    testAuthRank: 3,
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: true, discover: true, reach: { rank: 3, name: 'Qwen Code', level: 'enforced', text: SIMPLE_TEXT } },
    connectHook: true,
    modelServer: { label: 'Qwen Code', kinds: ['chat'] },
    limits: true,
  },
  cursor: {
    id: 'cursor',
    kind: 'beta',
    tier: 'limited',
    helperLevels: null,
    // Cursor CLI 2026.12.04 `acp` (6910.index.js buildModesStateFromCliMode): modes agent / plan / ask. agent asks per command (approvalMode
    // "allowlist"); --yolo / --force are launch flags, not modes: no bypass mode id exists over ACP.
    parentLevels: [['plan', 'ask'], ['agent'], E, E],
    workspaceModes: E,
    subagents: 'none',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: false,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'acp',
    requestShape: 'generic',
    // its shell request has no rawInput: title is the command in backticks, kind 'execute' (6910.index.js formatOperation)
    shellCommand: 'title-backticks',
    keeperGuard: false,
    testAuthRank: 11, // real-CLI probes run under acp/test_auth_guard.ts
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: false, discover: false, reach: null },
    connectHook: false,
    modelServer: null,
    limits: false,
  },
  goose: {
    id: 'goose',
    kind: 'beta',
    tier: 'limited',
    helperLevels: null,
    // goose 1.62.0 `acp` (real session/new): modes auto (the DEFAULT: "Automatically approve tool calls"), approve, smart_approve. No
    // read-only mode, and no mode that edits without asking for shell: no helper mode.
    parentLevels: [E, ['approve', 'smart_approve'], E, ['auto']],
    workspaceModes: E,
    subagents: 'none',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: false,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'acp',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: false,
    testAuthRank: 8, // real-CLI probes run under acp/test_auth_guard.ts
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: false, discover: false, reach: null },
    connectHook: false,
    modelServer: null,
    limits: false,
  },
  vibe: {
    id: 'vibe',
    kind: 'beta',
    tier: 'limited',
    helperLevels: [['plan'], ['default'], ['accept-edits'], ['auto-approve']],
    parentLevels: [['plan'], ['default'], ['accept-edits'], ['auto-approve']],
    workspaceModes: ['accept-edits'],
    subagents: 'env-off',
    nativeOff: null,
    configEnv: E,
    // vibe 2.x config layer: VIBE_<FIELD> is parsed as JSON for a list; `disabled_tools` concatenates with the user's own (read from its source)
    toolsOffEnv: { env: 'VIBE_DISABLED_TOOLS', tools: ['task'] },
    denyEnv: 'VIBE_TOOLS',
    denyFlag: null,
    restoresHooks: false,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'acp',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: false,
    testAuthRank: null,
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: false, discover: false, reach: null },
    connectHook: true,
    modelServer: null,
    limits: true,
  },
  cline: {
    id: 'cline',
    kind: 'beta',
    tier: 'limited',
    helperLevels: null,
    // Cline 3.0.74 `--acp` (apps/cli/src/acp/acpAgent.ts): modes plan / act only; act asks for every tool unless the `auto_approve`
    // config option (a boolean, not a mode) is on: no bypass mode id exists over ACP, no edit-without-asking mode.
    parentLevels: [['plan'], ['act'], E, E],
    workspaceModes: E,
    subagents: 'none',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: false,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'acp',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: false,
    testAuthRank: 10, // real-CLI probes run under acp/test_auth_guard.ts
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: false, discover: false, reach: null },
    connectHook: false,
    modelServer: null,
    limits: false,
  },
  kimi: {
    id: 'kimi',
    kind: 'beta',
    tier: 'limited',
    helperLevels: null,
    // kimi 2.5.3 `acp` (modes read from dist/main.mjs ACP_MODES): default (manual approvals), plan, auto, yolo. Its own permission names are
    // manual / yolo "Ask When Needed" (routine commands run) / auto "Never Ask": both run shell commands without a request. No mode edits
    // without asking for shell: no helper mode.
    parentLevels: [['plan'], ['default'], E, ['auto', 'yolo']],
    workspaceModes: E,
    subagents: 'none',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: false,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'acp',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: false,
    testAuthRank: 9, // real-CLI probes run under acp/test_auth_guard.ts
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: false, discover: false, reach: null },
    connectHook: false,
    modelServer: null,
    limits: false,
  },
  kilo: {
    id: 'kilo',
    kind: 'beta',
    tier: 'limited',
    // Kilo 7.8.27 `acp`: no session modes, one `mode` config option: code / debug / plan / ask / orchestrator (read from its source,
    // packages/opencode/src/kilocode/agent/index.ts, and the real session/new reply). code and debug edit inside the folder without asking
    // (all tools allow; bash asks except a read-only allowlist; paths outside ask); plan, ask and orchestrator cannot edit or run shell.
    // The allow-everything (YOLO) toggle is a session permission rule, not a mode: no bypass mode id exists over ACP.
    helperLevels: [['plan', 'ask'], E, ['code'], E],
    parentLevels: [['plan', 'ask', 'orchestrator'], E, ['code', 'debug'], E],
    workspaceModes: ['code'],
    subagents: 'deny',
    nativeOff: null,
    // UNCONFIRMED against a real run (no install): Kilo (an OpenCode fork) reads KILO_CONFIG_CONTENT; OPENCODE_CONFIG_CONTENT is set too
    configEnv: ['KILO_CONFIG_CONTENT', 'OPENCODE_CONFIG_CONTENT'],
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: false,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'opencode-config',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: false,
    testAuthRank: 7, // real-CLI probes run under acp/test_auth_guard.ts
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: { launch: false, discover: false, reach: null },
    connectHook: true,
    modelServer: null,
    limits: false,
  },
  maki: {
    id: 'maki',
    kind: 'beta',
    tier: 'limited',
    // Maki 0.7.2 `acp`: modes build / plan only. build: file writes inside the folder run without a request, bash asks (real run with the
    // stub model, 2026-12-08; docs: Builtin Defaults). --yolo is a launch flag, not a mode: no bypass mode id exists over ACP.
    helperLevels: [['plan'], E, ['build'], E],
    parentLevels: [['plan'], E, ['build'], E],
    workspaceModes: ['build'],
    subagents: 'off-flag',
    nativeOff: 'maki',
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: true,
    settlesEndedSubagents: false,
    wslSubagents: false,
    mcpRoute: 'acp',
    requestShape: 'generic',
    shellCommand: 'rawInput.command',
    keeperGuard: false,
    testAuthRank: 4,
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: {
      launch: false,
      discover: false,
      reach: {
        rank: 6,
        name: 'Maki',
        level: 'none',
        text: "can't follow it: it starts every server in its own settings. AIB's tools are the only ones AIB controls",
      },
    },
    connectHook: true,
    modelServer: { label: 'Maki', kinds: ['anthropic'] },
    limits: false,
  },
  antigravity: {
    id: 'antigravity',
    kind: 'beta',
    tier: 'limited',
    // agy 1.5.17 `--mode`: accept-edits / auto / plan. `auto` is not in the ACP mode list; session/set_mode answers "Auto mode is not
    // available: it needs the OS terminal sandbox and may not be rolled out to you yet" (real run): the id is real, offered only where
    // rolled out, so a helper wanting it falls to accept-edits otherwise.
    helperLevels: [['plan'], ['default'], ['accept-edits'], ['auto']],
    parentLevels: [['plan'], ['default'], ['accept-edits'], ['auto']],
    workspaceModes: ['accept-edits'],
    subagents: 'hooks-key',
    nativeOff: null,
    configEnv: E,
    toolsOffEnv: null,
    denyEnv: null,
    denyFlag: null,
    restoresHooks: true,
    settlesEndedSubagents: false,
    wslSubagents: true,
    mcpRoute: 'acp',
    requestShape: 'antigravity',
    shellCommand: 'shape',
    keeperGuard: true,
    testAuthRank: -1, // matched by its own program-name test before the list
    signinProbe: 'beta',
    wsl: { detect: true, picker: true, signinStatus: true },
    toolServers: {
      launch: false,
      discover: true,
      reach: {
        rank: 5,
        name: 'Antigravity',
        level: 'partial',
        text:
          "with an API key AIB starts it in its own settings folder, so your servers are not loaded at all. Signed in with Google it uses your own settings and its servers still start: AIB can't change that",
      },
    },
    connectHook: true,
    modelServer: null,
    limits: false,
  },
} as const satisfies Record<AgentKey, AgentFacts>;

/** Every catalog agent, in the order New chat lists them (built-ins first, then the Beta agents). */
export const AGENT_KEYS: readonly AgentKey[] = Object.keys(AGENT_TABLE) as AgentKey[];
export const AGENT_LIST: readonly AgentFacts[] = AGENT_KEYS.map((k) => AGENT_TABLE[k]);

// ---- model-server entries (`claude@strata`): the agents that take one, and the id shape ------------------------------------------
export const MODEL_SERVER_AGENTS: readonly string[] = AGENT_LIST.filter((a) => a.modelServer).map((a) => a.id).sort(); // alphabetical: the order the lists always had
/** <agent>@<server id>; the server id is lower case letters, digits and single dashes (at most 30 characters). */
export const MODEL_SERVER_ID_RE = new RegExp(`^(${MODEL_SERVER_AGENTS.join('|')})@[a-z0-9]+(?:-[a-z0-9]+)*$`);

/** The agent an id acts like: `claude@strata` is `claude`; any other id is itself. */
export function baseOfId(value: string): string {
  return value.length <= 48 && MODEL_SERVER_ID_RE.test(value) ? value.slice(0, value.indexOf('@')) : value;
}

/** The table entry of an agent id or a model-server entry id (`qwen@strata` takes qwen's); null for custom-* and unknown ids. */
export function factsOf(provider: string): AgentFacts | null {
  const base = baseOfId(provider);
  return Object.hasOwn(AGENT_TABLE, base) ? AGENT_TABLE[base as AgentKey] : null;
}

/** What AIB's allow rules can read of this agent's permission requests ('generic' for custom-* and every agent with no recorded shape). */
export const requestShapeOf = (provider: string): RequestShape => factsOf(provider)?.requestShape ?? 'generic';

/** Where this agent's shell command is read for allow rules; custom-* and unknown ids use the ACP common shape (rawInput.command). */
export const shellCommandOf = (provider: string): ShellCommandSource => {
  const facts = factsOf(provider);
  return facts ? facts.shellCommand : 'rawInput.command';
};

/** The agent's chats run with subagent hooks (worktree rules + landing): Claude, Codex, Qwen, Antigravity (the last only with a key). */
export const hasSubagentHooks = (provider: string): boolean => {
  const control = factsOf(provider)?.subagents;
  return control === 'hooks' || control === 'hooks-key';
};

/** What AIB does about this agent's own subagents ('none' for custom-* and unknown ids). */
export const subagentControlOf = (provider: string): SubagentControl => factsOf(provider)?.subagents ?? 'none';

/** How AIB's own tool server reaches this agent ('acp' for custom-* and unknown ids: session/new mcpServers). */
export const mcpRouteOf = (provider: string): McpRoute => factsOf(provider)?.mcpRoute ?? 'acp';

/**
 * Agents on mcpRoute 'opencode-config' whose servers ALSO go in ACP session/new|load until a real run shows their inline config
 * starts them (OpenCode does not need it: confirmed 2026-12-07). Kilo: KILO_CONFIG_CONTENT is in Kilo's own config docs
 * (Kilo-Org/kilocode, kilo-config.md) but no real run has shown its `mcp` key starting AIB's tools; losing them costs the chat all of
 * AIB's tools, a duplicate (same name, first wins in the config) costs nothing. Remove the id once a run confirms.
 */
const MCP_ALSO_ACP: ReadonlySet<string> = new Set(['kilo']);
export const mcpAlsoAcp = (provider: string): boolean => MCP_ALSO_ACP.has(provider);
