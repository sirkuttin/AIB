/**
 * OpenCode's child sessions as AIB's own subagent rows (the Activity pane, its strip, the phone and a chat's "N subagents").
 *
 * `opencode acp` sends a child session's updates on the prompt's session, tagged `_meta["opencode/child-session"]` (id, parentID,
 * depth, title), and prefixes its tool call ids with `<childSessionId>:` and its tool titles with the child's title
 * (opencode.ai/docs/acp, "Child sessions", read 2026-12-02). OpenCode has no hook or plugin AIB could lean on for this: the stream
 * is the word, and the agent cannot forge it any more than Claude Code's child session ids.
 *
 * For each child this module gives AIB what the page already shows for a Claude or Gemini subagent:
 *   - the params re-tagged with the child's own session id, so its updates are the child's stream (what it is doing, its tokens,
 *     its model) and never the main chat's own tool calls;
 *   - one `subagent_update` when the child is first seen (its row's name, "working"), and one per open child when the turn ends:
 *     OpenCode sends no end of its own.
 * A child's tool titles lose the child's name in front ("Explore the codebase: src/app.ts" reads "src/app.ts").
 *
 * No worktree: OpenCode has no way to give a child its own folder (a plugin can rewrite a tool's input, not a child's cwd), so its
 * rows read as in the chat's folder, like Gemini's read-only ones. Nothing here lands a child's changes.
 */
import { isDict } from '../core/py.ts';

export const CHILD_META = 'opencode/child-session';
/** At most this many children of one chat are followed (a runaway agent cannot grow the map without end). */
export const MAX_CHILDREN = 200;
const MAX_ID = 200;
const MAX_TITLE = 200;

/** A child session an update says it is from. */
export interface ChildSession {
  id: string;
  /** Its own parent session (the chat's, or another child for a nested one). */
  parentId: string;
  /** 1 for a child of the prompt's session, 2 for a child of that child. */
  depth: number;
  /** The child's own title (OpenCode omits it when the child has none). */
  title: string;
}

const str = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');

/** The child session an update is from (`_meta["opencode/child-session"]`), or null for the chat's own updates. */
export function childSession(update: unknown): ChildSession | null {
  const u = isDict(update) ? update : null;
  const meta = u && isDict(u._meta) ? u._meta : null;
  const raw = meta && isDict(meta[CHILD_META]) ? meta[CHILD_META] : null;
  const id = raw && isDict(raw) ? str(raw.id) : '';
  if (!id || id.length > MAX_ID) return null;
  const depth = isDict(raw) && typeof raw.depth === 'number' && Number.isFinite(raw.depth) ? Math.max(1, Math.floor(raw.depth)) : 1;
  return { id, parentId: isDict(raw) ? str(raw.parentID) : '', depth, title: isDict(raw) ? str(raw.title).slice(0, MAX_TITLE) : '' };
}

const SES_ID = /\bses_[A-Za-z0-9]{8,120}/;

/**
 * A background child (defence in depth: AIB denies OpenCode's `task` tool, but a child may still start): its `task` tool call or
 * result is on the chat's own stream and carries the child's `ses_` id, with no tag. Null for any other update.
 */
export function backgroundTaskChild(update: unknown, ownSession: unknown): ChildSession | null {
  const u = isDict(update) ? update : null;
  if (!u || (u.sessionUpdate !== 'tool_call' && u.sessionUpdate !== 'tool_call_update')) return null;
  const input = isDict(u.rawInput) ? u.rawInput : null;
  const isTask = /^task\b/i.test(str(u.title)) || (input !== null && typeof input.subagent_type === 'string');
  if (!isTask) return null;
  const found = SES_ID.exec(JSON.stringify([u.rawOutput ?? null, u.content ?? null]));
  if (!found || found[0] === ownSession) return null;
  const title = input ? str(input.description) || str(input.subagent_type) : '';
  return { id: found[0], parentId: typeof ownSession === 'string' ? ownSession : '', depth: 1, title: title.slice(0, MAX_TITLE) };
}

/** The params as the child's own: its session id, and its tool titles without the child's name in front. */
export function asChildUpdate(params: Record<string, unknown>, child: ChildSession): Record<string, unknown> {
  const raw = params.update;
  const update = isDict(raw) ? { ...raw } : null;
  if (update && child.title) {
    const kind = update.sessionUpdate;
    const title = str(update.title);
    const prefix = child.title + ': ';
    if ((kind === 'tool_call' || kind === 'tool_call_update') && title.startsWith(prefix)) update.title = title.slice(prefix.length);
  }
  return { ...params, ...(update ? { update } : {}), sessionId: child.id };
}

/** The `subagent_update` that gives the child its row: a name and its state (OpenCode has no other word for either). */
export function childRow(child: ChildSession, state: string): Record<string, unknown> {
  return {
    sessionUpdate: 'subagent_update',
    sessionId: child.id,
    ...(child.title ? { title: child.title } : {}),
    ...(child.depth > 1 ? { depth: child.depth } : {}),
    state,
  };
}

/**
 * The children one chat has shown, in the order they were first seen. `note` re-tags an update and says whether its child's row must
 * be announced first; `turnOver` ends every child still open (OpenCode tells no end: the turn's is the only one AIB sees).
 */
export class OpenCodeChildren {
  readonly #open = new Map<string, ChildSession>();

  /**
   * The params to use for this update: the child's own when it is one, else unchanged. `start` is the row to announce before it the
   * first time a child is seen, else null. A chat's own updates (no tag) never touch the map.
   */
  note(params: Record<string, unknown>): { params: Record<string, unknown>; start: Record<string, unknown> | null } {
    const child = childSession(params.update);
    if (!child) {
      const bg = backgroundTaskChild(params.update, params.sessionId);
      if (!bg || this.#open.has(bg.id)) return { params, start: null };
      this.#open.set(bg.id, bg);
      return { params, start: childRow(bg, 'running') }; // the task call itself stays the chat's own tool call
    }
    const known = this.#open.has(child.id);
    if (!known) {
      this.#open.set(child.id, child);
      while (this.#open.size > MAX_CHILDREN) this.#open.delete(this.#open.keys().next().value!);
    } else if (child.title) {
      const had = this.#open.get(child.id)!;
      if (!had.title) this.#open.set(child.id, { ...had, title: child.title }); // a title that came with a later update
    }
    return { params: asChildUpdate(params, child), start: known ? null : childRow(child, 'running') };
  }

  /** Every child still open ends with this state ('completed', 'cancelled'), each with its row; the map is empty afterwards. */
  turnOver(state: string): Record<string, unknown>[] {
    const out = [...this.#open.values()].map((child) => childRow(child, state));
    this.#open.clear();
    return out;
  }

  /** The children open now (tests and the log). */
  open(): ChildSession[] {
    return [...this.#open.values()];
  }
}
