/**
 * Two shell commands an agent never runs itself (2026-12-02: an agent linked its own test worktree to aib-shared with `mklink /J` and
 * ran `git worktree remove --force` on it; git followed the junction and emptied the real aib-shared, the notes of every agent):
 *   (a) creating a link to an aib-shared folder: `mklink /J|/D ... aib-shared`, `New-Item -ItemType Junction|SymbolicLink ... aib-shared`,
 *       `ln -s ... aib-shared`;
 *   (b) `git worktree remove` of any path.
 * AIB makes agents' worktrees and links, and removes them (it unlinks first); an agent that needs a copy of the project uses AIB's
 * helper and subagent tools.
 *
 * One rule, the same text in two places (the same split as kill_by_name.ts):
 *   - the keeper forwarder's hooks (keeper/hookkill.go: Claude pre-shell, Codex codex-pre-tool, Gemini and Qwen BeforeTool): a deny
 *     before the command runs, also in bypass mode; keeper/hookkill.go carries the same patterns;
 *   - the allow layer (acp/conn_io.ts, via this file): a permission request for such a command gets "reject" instead of a card (an
 *     agent without hooks, or with hooks off, as long as it asks; an agent in bypass mode never asks).
 * Text inside quotes or a heredoc is data (a commit message that mentions mklink): stripped before the verbs are looked for. The word
 * `aib-shared` is looked for in the raw command (it is usually inside quotes there). A shell wrapper's own script is read first.
 */
import { permissionCommands, stripped, WRAPPED } from './kill_by_name.ts';

export const SHARED_GUARD_REASON =
  "agents never link to aib-shared or run `git worktree remove` (git follows the link and empties the real aib-shared). AIB makes and removes worktrees: use AIB's helper and subagent tools.";

const MKLINK = /\bmklink(\.exe)?\b/i;
const NEW_ITEM = /(^|[\s;&|(])(new-item|ni)\b/i;
const ITEM_LINK = /-(itemtype|type)\s+['"]?(junction|symboliclink|hardlink)\b/i;
const LN_SYMBOLIC = /(^|[\s;&|(])ln\s+(-\S*s\S*|--symbolic)(\s|$)/i;
const SHARED = /aib-shared/i;
const WORKTREE_REMOVE = /\bgit\b[^|;&\n]*\bworktree\s+remove\b/i;

/** The refusal text when the command links to aib-shared or removes a git worktree, else ''. Never throws. */
export function sharedGuard(command: string, depth = 0): string {
  if (typeof command !== 'string' || !command || command.length > 20000) return '';
  const code = stripped(command);
  const links = MKLINK.test(code) || (NEW_ITEM.test(code) && ITEM_LINK.test(command)) || LN_SYMBOLIC.test(code);
  if ((links && SHARED.test(command)) || WORKTREE_REMOVE.test(code)) return SHARED_GUARD_REASON;
  if (depth < 2) {
    for (const m of command.matchAll(WRAPPED)) {
      const inner = m[1] !== undefined ? m[1].replaceAll("''", "'") : (m[2] ?? '').replace(/\\(.)/g, '$1');
      const why = sharedGuard(inner, depth + 1);
      if (why) return why;
    }
  }
  return '';
}

/**
 * The same rule as glob patterns, for an agent that has its own deny list and no hook (OpenCode: `permissions` rules, `*` = any text).
 * Built from the same verbs and the same word as the regexes above, in both orders; a glob cannot strip quoted text, so it also
 * catches the words inside a quoted message (the agent rewords). Each glob is given as written, lower-case and upper-case, because
 * a glob match may be case-sensitive.
 */
export function sharedGuardGlobs(): string[] {
  const out: string[] = ['git*worktree remove*'];
  const orders = (parts: string[]): string[][] =>
    parts.length < 2 ? [parts] : parts.flatMap((p, i) => orders([...parts.slice(0, i), ...parts.slice(i + 1)]).map((rest) => [p, ...rest]));
  const groups = [['mklink'], ['ln *-s'], ['ln *--symbolic']];
  for (const verb of ['New-Item', 'ni ']) for (const type of ['Junction', 'SymbolicLink', 'HardLink']) groups.push([verb, type]);
  for (const group of groups) for (const order of orders([...group, 'aib-shared'])) out.push(`*${order.join('*')}*`);
  const all: string[] = [];
  for (const g of out) for (const v of [g, g.toLowerCase(), g.toUpperCase()]) if (!all.includes(v)) all.push(v);
  return all.map((g) => (g.startsWith('*') ? g : `*${g}`));
}

/** The refusal text when a permission request asks to run such a command, else ''. */
export function permissionSharedGuard(params: unknown): string {
  try {
    for (const c of permissionCommands(params)) {
      const why = sharedGuard(c);
      if (why) return why;
    }
  } catch { /* not a shell request */ }
  return '';
}
