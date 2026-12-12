/**
 * The one gate of every landing (agent work lifecycle design 3.2, slice S2): a pure function from facts to '' (may land now) or the
 * reason it may not. Nothing here reads a file, a process or a clock; the callers (acp/conn_queue.ts for a chat, worktrees/
 * landing_queue.ts for the target and the item) gather the facts.
 *
 * Replaces Connection.landingIdleReason (for landings) and builderLandingReason, and the two background-shell limits
 * (BG_UNKNOWN_LANDING_S, BG_RUNNING_LANDING_S): a marker nothing can list never holds, a listed shell holds for BG_SHELL_MAX_S.
 */

/** A background shell the OS still lists holds a landing back this long after it started (design 3.2: 60 minutes). */
export const BG_SHELL_MAX_S = 3600;

/** What the gate needs to know about ONE open chat of the target (or the item's own chat). */
export interface ChatFacts {
  /** The chat is closed or not ready. */
  closed: boolean;
  /** A turn is running. */
  busy: boolean;
  /** One of its own edit or shell calls is open ('' when none). */
  openCall: '' | 'edit' | 'shell';
  /** Seconds since each background shell started whose processes the OS still lists (shells with no listed process are left out). */
  listedShellAges: number[];
  /** Its agent has subagents AIB can neither see nor isolate ('none' control: Cursor, Goose, Cline, Kimi). */
  subagentsNone: boolean;
  /** Its agent has a pre-tool hook AIB can wait in (Claude, Codex, Qwen, Antigravity). */
  holdPath: boolean;
  /** It runs at an approval level that starts edits and commands without asking. */
  autoApprove: boolean;
  /** The turn is stopped at an approval request nobody answered: it starts no call until AIB or the user answers (AIB holds that answer during a landing). */
  waitingApproval?: boolean;
}

export interface GateFacts {
  /** Every open chat whose working folder is the target (including the main chat and the item's own chat). */
  chats: ChatFacts[];
  /** The item's own processes still running (own_work.ts), '' when none. */
  ownWork?: string;
  /** Git is busy in the target (index.lock, a merge or rebase in progress), '' when not. */
  gitBusy?: string;
  /** Another landing holds this target. */
  otherLanding?: string;
  /** The WSL distro cannot be reached (only before the landing starts). */
  wslDown?: boolean;
}

/** The reason one chat holds a landing back, '' when it does not. `explicit`: a person or the main agent asked for this landing (it skips the background-shell hold). Never a reason: a turn that merely runs (with a hold path), queued messages. */
export function chatReason(c: ChatFacts, explicit = false): string {
  if (c.closed) return 'the chat is not open';
  if (c.busy) {
    if (c.openCall === 'edit') return 'the agent is editing a file';
    if (c.openCall === 'shell') return 'the agent is running a command';
    // R8: its own subagents edit with calls AIB cannot see, so the whole turn holds the gate
    if (c.subagentsNone) return 'its agent runs subagents AIB cannot see: waiting for its turn to end';
    // R9: edits start without a request AIB could hold, so the whole turn holds the gate
    if (!c.holdPath && c.autoApprove && !c.waitingApproval) return 'its agent edits without asking and AIB cannot hold its calls: waiting for its turn to end';
  }
  // an EXPLICIT land (the main agent's work_land / unlanded_work land, the user's Land button) passes this hold; the open call above still holds
  if (!explicit && c.listedShellAges.some((age) => age <= BG_SHELL_MAX_S)) return 'a background process is running';
  return '';
}

/** The gate. */
export function gate(facts: GateFacts, explicit = false): string {
  if (facts.otherLanding) return facts.otherLanding;
  if (facts.wslDown) return 'the WSL distro is not reachable';
  for (const chat of facts.chats) {
    // a closed chat is not in the target: only an open one can clash
    if (chat.closed) continue;
    const why = chatReason(chat, explicit);
    if (why) return why;
  }
  if (facts.ownWork) return facts.ownWork;
  if (facts.gitBusy) return facts.gitBusy;
  return '';
}

/** Modes that start edits and commands without a request. */
const AUTO_MODES = /^(bypasspermissions|bypass|yolo|auto|acceptedits|accept-edits|autoedit|auto-edit|full-auto|full-access|danger-full-access|dontask)$/i;
export const autoApproves = (modeId: unknown): boolean => typeof modeId === 'string' && AUTO_MODES.test(modeId);
