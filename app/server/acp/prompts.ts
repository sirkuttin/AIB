/**
 * The fixed prompt texts AIB gives agents (artifact, WSL artifact, worktree, shared folder, local-only files).
 * Moved out of connection.ts (no change).
 */
import { DOCS_RULE } from '../docs/tool_defs.ts';
import { subagentControlOf } from '../agents/agent_table.ts';

/**
 * An agent connects to MCP servers in the background: a first prompt sent as the chat opens can find no studio_artifact tools yet.
 * Codex lists them directly (acp/codex_mcp.ts: omit_tools_from), so it needs no recipe to find them.
 */
export const TOOLS_LOADING = 'The studio_artifact tools can take a few seconds to appear at the start of a chat: if you do not see them yet, ' +
  'wait a few seconds and look again (more than once) before telling the user they are missing.';

/**
 * How the agent writes a command for the user to run. AIB puts a "Run in terminal" button on a fenced shell block in a reply
 * (run-terminal-ui.js: the language tag decides) that pastes the command into the chat's terminal and never presses Enter.
 */
export const COMMANDS_RULE =
  'When you give the user a shell command to run, put it in its own fenced code block tagged bash (powershell on Windows), ' +
  'one command per block, with no explanation or comments inside the block; AIB then shows a Run in terminal button that ' +
  "pastes it into the chat's terminal without running it. Write the explanation outside the block. You cannot type a password, so " +
  'never run a command that needs sudo yourself: give it to the user in such a block, and carry on once they say it is done.';

/**
 * Which kind of helper to start (owner 2026-11-28): a main agent used its own built-in subagents for "design lead, tech lead" and
 * the user never saw them. In the prompt of every chat with AIB's tools and in the `helper` tool's description.
 */
export const HELPER_RULE = 'If you have the `helper` tool and the user asks for helpers, leads, team members or agents they can see or talk to, ' +
  'start them with `helper` (action start) and `chat: true`. ' +
  'A helper that reported or landed stays open: give it each next job with `message`, never a new helper for that role. ' +
  'Use your own built-in subagents only for internal side jobs the user did not ask to see. ' +
  'Unlanded subagent or helper work is yours to handle, not the user\'s (`helper` work_list, work_land, work_diff, work_discard).';

/** Parallel work goes to AIB helpers, not a provider's own subagents (no worktree, not in Activity, never landed). In the chat prompts only: the helper tool's description is at its word budget. */
export const PARALLEL_RULE = 'For parallel work, or work that edits files, use `helper` (each gets its own worktree and shows in Activity), not built-in subagents.';

/**
 * The first line of a chat's instructions in the fallback path (Connection.artifactPrompt, an agent with no ACP system prompt): a
 * second opening (resume, take-over) replaces an unsent copy instead of stacking it. The block travels in a <studio-context> block,
 * which the chat view never shows as the user's words (transcripts/normalize.ts).
 */
export const INSTRUCTIONS_MARK = 'AIB instructions for this chat (written by AIB, not by the user):';

/** An OpenCode chat whose native `task` tool AIB denied: the built-in subagent tool is gone and what replaces it (its subagent line of the instructions). */
export const OPENCODE_SUBAGENTS_OFF_NOTE = 'Built-in subagents (the `task` / subagent tool) are off in AIB; use the `helper` tool (one of the studio_artifact tools in AIB, ' +
  'listed as studio_artifact_helper in some clients) for parallel work. ' + PARALLEL_RULE;

/**
 * Agents whose native subagents AIB cannot isolate or turn off (no flag, config or hook known), and the config-off agents (OpenCode,
 * Kilo, Vibe) in a chat with no helper tool: the subagents stay, so the agent is asked, in the chat's instructions, not to let them edit files.
 * A request, not a guarantee (the parity ledger lists it).
 */
export const NATIVE_ASKED_NOTE = "Do not start built-in subagents that edit files: AIB can't give them their own worktree or show them in Activity in this chat, " +
  'so they would change this folder unseen. Do that work yourself, in this chat.';

/** The chat line said once in a new chat of such an agent. */
export const NATIVE_ASKED_CHAT_NOTE = "This agent's own subagents are not isolated and not turned off in this chat: AIB can't give them their own worktree or show them in Activity. " +
  'AIB asks the agent not to start subagents that edit files and to do that work itself; that is a request, not a guarantee. Check what a subagent changed in Changes.';

/** The chat line of a chat whose native subagents AIB turned off through the agent's own config. */
export const NATIVE_CONFIG_OFF_CHAT_NOTE = "This agent's own subagents are off in this chat: AIB turned its task tool off, and the agent starts AIB helpers (own worktree, shown in Activity) for parallel work.";

/** The subagent line of the chat instructions of an agent controlled by config or only asked: `denied` = its tool is off in this chat. */
export function nativeSubagentLine(provider: string, denied: boolean): string {
  const control = subagentControlOf(provider);
  if (control === 'deny' || control === 'env-off') return denied ? OPENCODE_SUBAGENTS_OFF_NOTE : NATIVE_ASKED_NOTE;
  return control === 'none' ? NATIVE_ASKED_NOTE : '';
}

export const ARTIFACT_PROMPT =
  'You are running inside AIB, which shows artifacts beside the chat; when the user says "artifact" they ' +
  'mean this viewer and its studio_artifact tool (the doc tool is mcp__studio_artifact__doc where MCP tool names are prefixed). ' + DOCS_RULE + ' ' + HELPER_RULE + ' ' + PARALLEL_RULE + ' When you make something else the user ' +
  'should look at rather than source code (an HTML page, one-off report, chart, diagram, SVG or image), ' +
  "save its file under the project's outputs/ folder (for example outputs/report.html), never in the project root " +
  'or among source files, then publish it with the `publish` tool (pass a file path or the content) and mention it in your reply ' +
  'as the Markdown link the tool returns. When you change it, call `publish` again with its `id` so it gets a new ' +
  'version, and do not tell the user to open the file by hand. Only publish to claude.ai (or any other web ' +
  'artifact or sharing service) when the user explicitly asks for a claude.ai page or a shareable link. ' + TOOLS_LOADING + ' ' + COMMANDS_RULE;

/**
 * The same for a chat in a WSL project (design section 11). publish takes the content or a Linux `path` inside the project (AIB
 * reads the file through the distro's helper, as a snapshot: wsl/artifact_read.ts). A chat in its own copy also
 * gets the merge tools (WORKTREE_PROMPT says so; the merge runs in the distro).
 */
export const WSL_ARTIFACT_PROMPT =
  'You are running inside AIB, which shows artifacts beside the chat; when the user says "artifact" they ' +
  'mean this viewer and its studio_artifact tool. ' + DOCS_RULE + ' ' + HELPER_RULE + ' ' + PARALLEL_RULE + ' This project is in WSL. When you make something the user should look at rather ' +
  'than source code (an HTML page, one-off report, chart, diagram, SVG, image or PDF), publish it with the `publish` ' +
  'tool, by its content or by its Linux `path` (relative to the chat folder, or absolute inside the chat or project folder; any ' +
  'kind up to 25 MB, PNG and other images included), and mention it in your reply as the Markdown link the tool returns. AIB copies ' +
  'a file when you publish it: after changing the file, call `publish` with its `id` and the same path (or the new content) to publish the new ' +
  'version. ' + TOOLS_LOADING + ' ' + COMMANDS_RULE.replace(' (powershell on Windows)', '');

/** How long codex-acp waits for AIB's tool server before the first turn (architect review S5: 10 s, the forwarder retries 15 s itself). */
export const CODEX_MCP_STARTUP_WAIT_MS = 10_000;

export const WORKTREE_PROMPT =
  'In this chat you work in your own copy of the project, on the git branch {branch} (it started from {base}). ' +
  "Helpers you start work in their own copies: when one finishes, AIB lands its work in the project's main branch by itself (bring it into your copy with the merge_into_project tool). " +
  "When your work is done and tested (for example before a release), merge it into the project's main branch yourself with the " +
  "merge_into_project tool (action merge); you don't need to ask first. If main has moved, the tool brings main into your copy: resolve any " +
  'conflicts there, commit, and call it again.';

/**
 * A helper chat's own-copy text (a helper is started by another chat and works like a main chat, except it cannot start helpers and
 * its work is landed by the chat that started it). Replaces WORKTREE_PROMPT for it, so it names only tools it has.
 */
export const HELPER_WORKTREE_PROMPT =
  'In this chat you work in your own copy of the project, on the branch {branch} (it started from {base}). ' +
  'You are a helper started by another chat: commit your work on your branch and report; the chat that started you lands it, so you have no ' +
  'merge_into_project tool. You cannot start helpers: ignore the lines above about starting helpers with `helper`. Do parallel work with your ' +
  "own built-in subagents (their work lands on your branch; AIB tells you when one did not land: retry with `helper` action merge and the " +
  'subagent id, or handle it with work_list, work_land, work_diff, work_discard), or do it yourself in this chat.';

/** The own-copy text a chat of this swarm role is given: a helper has its own (it names only tools it has). */
export const worktreePromptFor = (role: string | undefined): string => role === 'helper' ? HELPER_WORKTREE_PROMPT : WORKTREE_PROMPT;

/**
 * Local-only files (AIB's block of .git/info/exclude; host/aib.ts fills Connection.localOnly). Every chat whose project keeps
 * aib-shared/ local only is told SHARED_FOLDER_PROMPT (owner 2026-11-17); a chat in its own copy reaches the main folder's
 * aib-shared/ through the copy's `aib-shared` link (worktrees/shared_link.ts). A chat in its own copy is also told where the main
 * folder's other local-only paths are ({paths}).
 */
export const SHARED_FOLDER_PROMPT = 'aib-shared/ in the project folder is shared by every agent and chat, never committed. ' +
  "Never make links to aib-shared yourself and never run `git worktree remove`: use AIB's helper and subagent tools.";
export const LOCAL_ONLY_WORKTREE_PROMPT = 'Local-only files (git never commits them) are kept in the main project folder, not in this ' +
  'copy: {paths}. Read and write them there by their full path. Never create those paths in this copy: ' +
  'files there are not shared with other chats.';
/**
 * A WSL chat in its own copy (wsl/local_only.ts): the main folder's other git-ignored folders and files, granted like the local-only
 * folders. Windows chats never get it (Connection.localOnly.ignored is only set for WSL chats).
 */
export const IGNORED_SHARED_WORKTREE = 'These folders and files git ignores are in the main project folder too, not in this copy: ' +
  '{paths}. Read and edit them there by their full path: they are shared with the main folder, so an edit there is live at once ' +
  "and is not part of this copy or its branch.";

/**
 * Build plan 1.1 (4): two chats work in the same project folder. The agents get this line once, on their next prompt (the new chat's
 * first, the working chat's next); the person sees sharedFolderNote in the new chat.
 */
export const SHARED_FOLDER_CONTEXT = 'Another agent works in this folder at the same time. Do not run git stash, git reset --hard, ' +
  'git checkout -- / git switch, git clean or git rebase here. Commit only files you changed yourself (git add <paths>, never git add -A).';
/** The grey line in a new folder chat that starts while another folder chat (titled `title`) is working there. */
export function sharedFolderNote(title: string): string {
  return `Another chat (“${title}”) is working in this same folder. Its edits show up here as it makes them.`;
}
