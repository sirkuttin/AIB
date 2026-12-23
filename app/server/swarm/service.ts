/**
 * Swarm phase 1 (design: aib-shared/designs/swarm, architect review 2026-11-13): a main chat's agent starts a helper agent of another
 * provider, in its own worktree branched from main; the helper's turn end comes back to the main chat as a report, and the main agent
 * merges it into main through the existing merge pipeline, with one "Merged “X” (Codex) into main · Undo" line in the main chat.
 *
 * Runs in the web process, beside Merge (worktrees/merge.ts): the agent's tool calls come in on POST /api/live/swarm/tool with its
 * per-chat key, the page's Undo / Merge again on page-token routes. Helpers are opened through the live backend's connect (in-process,
 * keeper or split host alike) with `helperOf`, so AIB gives them their role at creation (review break 1). A loop reads the chat
 * list every 2 s, as the attention watcher does, to see helper turn ends (break 17), keep live ids current after a restart and deliver
 * what waits for a closed main chat (breaks 16b, 20).
 *
 * Enforced here, never taken from the agent's word: only a main chat (a live chat in its own worktree that the registry does not list
 * as a helper) may call the tools, checked on every call; at most MAX_RUNNING helpers per project; no nesting; the brief contract; the
 * owns clash; a helper is merged only by its parent; AIB never runs the brief's test command (break 9).
 */
import { isDict, pyStr } from '../core/py.ts';
import { getLogger } from '../core/log.ts';
import * as merge from '../worktrees/merge.ts';
import { branchLanded } from '../worktrees/landed.ts';
import { settleLandables } from '../worktrees/landable.ts';
import * as wt from '../worktrees/worktrees.ts';
import * as agentRegistry from '../agents/agent_registry.ts';
import { type Helper, helperOf, HOLDING_STATES, type Landing, newHelperId, readHelpers, Registry, RUNNING_STATES } from './registry.ts';
import { folderChats, lockChats, newLockId } from '../worktrees/landing_lock.ts';
import { CopyMergeQueue, deadlineDue, enqueueEntry, LAND_DEADLINE_S, retryDue, targetLocks } from '../worktrees/landing_queue.ts';
import { chatDigest, copyLine, summaryLine, summaryOpening } from './fork.ts';
import { BriefError, briefPrompt, overlaps, owned, readBrief, wrapReport } from './brief.ts';
import { currentModeOf, helperModes } from './levels.ts';
import { DEFAULT_RULES, pickProvider, WORKSPACE_MODE, workspaceModeOf } from './rules.ts';
import { baseAgent, isServerEntry, serverIdOf } from '../agents/claude_family.ts';
import { type ModelServer, modelServerLabel } from '../agents/model_servers.ts';
import { MODEL_SERVER_AGENTS } from '../agents/claude_family.ts';
import { refreshCopy } from './refresh.ts';
import { type ApplyOptions, applyChange, changedFiles, type Outcome } from './undo.ts';
import { ownWorkReason } from '../subagents/own_work.ts';
import { ignoredFiles, landSubagentWork, protectedPath, SCRATCH_EXT, scratchFiles } from '../worktrees/subagent_land.ts';
export { ignoredFiles, protectedPath, SCRATCH_EXT, scratchFiles };
import { claudeHelpers, swarmEnabled } from './settings.ts';
import { FILE as SUBAGENT_FILE, readSubagents, type SubagentRecord } from '../subagents/service.ts';
import { wasTold } from '../subagents/landed_told.ts';
import { wslFolderBranch, wslLandSubagent, wslSubagentWork } from '../wsl/subagents.ts';
import { keepWork, workDiff, workStatus } from '../worktrees/subagent_work.ts';
import { type Handoff, readHandoffs, updateHandoffs } from './handoff.ts';
import * as osp from '../platform/ospath.ts';
import { WSL_TOOL_GROUPS } from '../artifacts/mcp.ts';
import { isWslRef } from '../platform/location.ts';
import { wslLoc } from '../wsl/access.ts';
import { wslMergeChat, wslMergeHeld } from '../wsl/merge.ts';
import { wslRecord } from '../wsl/worktrees.ts';
import {
  wslHelperApply,
  wslHelperBranchDrop,
  wslHelperLandables,
  wslHelperFacts,
  wslHelperKeep,
  wslHelperLand,
  wslHelperRefresh,
  wslHelperRemove,
  wslHelpersAvailable,
  wslHelperWork,
} from '../wsl/helpers.ts';
import { pathOf } from '../state/paths.ts';
import { toolRef } from '../artifacts/tool_ref.ts';
import { crossingNote, reviewState } from '../review/service.ts';
import { nextRun, SESSION_CONFIRM_S, stampSeq, START_TIMEOUT_S } from '../lifecycle/run_writer.ts';

const log = getLogger('swarm');

type Json = Record<string, unknown>;
export type Reply = [number, unknown];

/** Helpers the main agent started on its own at once, per main chat (owner 2026-11-27: 5). Helpers the user asked for (chat: true) and forks do not count. */
export const MAX_RUNNING = 5;
export const POLL_MS = 2000;
/** The cleanup of merged helpers' copies is looked at this often (and at the first poll after start). */
export const SWEEP_MS = 30_000;
/** How long a helper may take to open (the phone's new-chat wait, remote/newchat.ts). */
export const OPEN_MS = 120_000;
/** helper_status calls within this time get the same answer plus a reminder that reports come on their own (review 28). */
export const STATUS_THROTTLE_MS = 60_000;
export const TOOL_NAMES = ['helper_providers', 'start_helper', 'helper_status', 'stop_helper', 'merge_helper', 'message_helper'] as const;
export const NOTE_KINDS = ['swarm-start', 'swarm-report', 'swarm-merge', 'swarm-undo', 'swarm-stop', 'swarm-fail', 'swarm-ended'];
export const NOTE_ACTIONS = ['swarm-undo', 'swarm-merge-again', 'swarm-open'];

export interface SwarmHost {
  stateDir: string;
  host: {
    liveList(): Promise<unknown>;
    liveState(id: unknown, after?: unknown): Promise<unknown>;
    liveCall(name: string, body: unknown): Promise<[number, unknown]>;
    /** A model-server entry's server health (the kept 30 s answer): '' when it answers, else "strata is not answering at 127.0.0.1:8080". */
    modelServerDown?(provider: string): Promise<string>;
  };
  /**
   * '' when the agent can start now; else the plain reason ("Codex isn't signed in on this PC: sign in from Settings › AIB Linking").
   * Installed and signed in (the sign-in cache, refreshed when older than a minute); a model-server entry needs no sign-in. Without it
   * (tests) nothing is checked up front and a missing sign-in shows while the helper opens, as before.
   */
  agentProblem?(provider: string, distro?: string): Promise<string>;
  /**
   * Helper news that goes where a chat's news goes (desktop notification, phone push; attention/watcher.ts announce): the web server
   * sets it. Never called with a chat's own turn end or request: those are announced by the chat's own watcher look.
   */
  announce?(news: HelperNews): void;
  /**
   * Writes a chat's display name (`provider:sessionId`, name) when it has none yet: the chat names the owner's Rename uses, so the
   * name shows wherever the chat does, and an owner's rename (or an earlier name) is never replaced. Resolves true once the chat has
   * a name (this one or the owner's). Without it (tests) no name is written.
   */
  nameChat?(key: string, name: string): Promise<boolean>;
  settings: { builtinEnabled?(id: string): boolean; betaEnabled?(id: string): boolean; modelServer?(id: string): ModelServer | null; modelServers?(): ModelServer[] };
}

const obj = (v: unknown): Json => (isDict(v) ? v : {});
const s = (v: unknown) => (typeof v === 'string' ? v : '');
const lasting = (c: Json) => (s(c.provider) && s(c.sessionId) ? `${s(c.provider)}:${s(c.sessionId)}` : '');
export const providerName = (id: string) =>
  isServerEntry(id)
    ? modelServerLabel(baseAgent(id), serverIdOf(id) ?? '')
    : agentRegistry.BUILTIN_NAMES[id] ?? (agentRegistry.BETA_NAMES as Record<string, string>)[id] ?? id;
/** How a helper's agent reads in every line: the kept label of a model-server entry ("Claude Code · strata"), else its name. */
export const chatName = (h: Helper) => h.chat.label || providerName(h.chat.provider);

/**
 * A subagent's landing needs its parent idle (the landing lock). Still refused after this long, the parent is woken with the reason
 * (2026-11-23: four builders waited hours behind a busy lead, with no line and no wake), and again every LANDING_REMIND_S.
 */
export const LANDING_BUSY_WAKE_S = 120;
/** Builders that landed within this time are told to their parent in one line (owner 2026-11-25). */
export const LANDED_DEBOUNCE_MS = 10_000;
/** Landing failures whose wake line already hands the work to the main agent (#wakeParent writes the ledger). */
/** After an AIB start, a helper chat that is not open yet is expected back for this long (seconds): its queued messages wait for it. */
const RESTART_GRACE_S = 180;
const HANDED_KINDS = new Set(['conflict', 'protected', 'failed', 'nobranch', 'hook', 'notlanded']);
/** An orphaned piece of work (its starting chat is not open) waits this long before it is handed to the project's main chat: the chat may come back (keeper, restart). */
export const HANDOFF_ORPHAN_S = 600;
export const LANDING_REMIND_S = 1800;
/** How often worktrees with no record are looked for. */
export const STRAY_EVERY_S = 600;
/** A queued landing that keeps waiting is logged this often (seconds). */
export const LANDING_TRY_LOG_S = 60;
/** How often each open project's aib-shared size is looked at (review/service.ts keeps the walk itself cached for 10 minutes). */
export const BUDGET_EVERY_S = 60;
/** A landing that waits for the user's files to be committed is tried again this often (the files may be committed by now). */
export const LANDING_DIRTY_RETRY_S = 300;
/** Merge refusals a later try may not meet (git busy, the branch moving, a chat in the folder working). */
const RETRY_CODES = new Set(['busy', 'locked', 'moving', 'ff_failed', 'folder_busy', 'running', 'stash_failed', 'failed']);

/**
 * A finished helper's chat is ended (its agent and every process under it stop) this long after it was done or stopped and idle
 * (owner 2026-11-23: nothing a helper started may outlive it; 2026-12-11: a subagent's processes are shut down when it finishes, so a helper's go one minute after its report). Merged, discarded and failed helpers are ended at once; a listed helper (the owner's own chat) stays open. Tests set
 * `Swarm.endIdleMs`.
 */
export const END_IDLE_MS = 60_000;

/** A finished subagent with no changes whose chat is not open goes this long after its end (#dropEmptyOrphan). */
export const ORPHAN_EMPTY_S = 30 * 60;

/**
 * A subagent's worktree is exactly its snapshot S: HEAD (and its branch) at S, nothing changed, staged or untracked. A worktree that is
 * gone counts when its branch is at S or gone too (nothing of it is anywhere). False whenever git can't say.
 */
export async function subagentUnchanged(rec: { path: string; folder: string; branch: string; snapshot: string }): Promise<boolean> {
  if (!rec.snapshot || !rec.folder || !wt.lexists(rec.folder)) return false;
  const branchAt = await wt.git(['rev-parse', '-q', '--verify', `refs/heads/${rec.branch}`], rec.folder, { check: false });
  const tip = branchAt.returncode === 0 ? pyStr(branchAt.stdout).trim() : '';
  if (tip && tip !== rec.snapshot) return false;
  if (!rec.path || !wt.lexists(rec.path)) return true;
  const head = await wt.git(['rev-parse', 'HEAD'], rec.path, { check: false });
  if (head.returncode !== 0 || pyStr(head.stdout).trim() !== rec.snapshot) return false;
  const status = await wt.git(['status', '--porcelain', '--untracked-files=all', '--ignored=no'], rec.path, { check: false });
  return status.returncode === 0 && pyStr(status.stdout).trim() === '' && !(await ignoredFiles(rec.path)).length;
}

/** How long a subagent worktree that holds files AIB did not land is kept before AIB removes it (the parent is told the date). */
export const KEPT_DAYS = 7;

/** A helper of a chat that works in the project folder: it lands on the folder's branch, queued, with no stash (build plan 2b). */
export const folderParent = (h: Helper) => !!h.worktree?.landOn;

/** The tool's answer when merge_helper queues (build plan 2.2). */
export function queuedLine(h: Helper): string {
  const what = h.kind === 'subagent' ? `Subagent “${h.title}”` : `“${h.title}” (${chatName(h)})`;
  return `${what} lands in the project folder now, or as soon as the edit or command of yours that is running right now ends (a background process does not hold it). The result comes as a message; ` +
    'you do not need to wait for it.';
}

export function newLanding(what: Landing['what'], by: Landing['by'], nowMs: number, job = 0, explicit = false): Landing {
  return {
    what,
    by,
    job,
    explicit,
    queuedAt: nowMs / 1000,
    tries: 0,
    lastRefusal: '',
    waitsFor: '',
    stage: 'queued',
    lockId: '',
    stashSha: '',
    stashName: '',
    stashFolder: '',
    landed: '',
    tipBefore: '',
    toldTries: false,
    toldWait: false,
  };
}

const titleOf = (rec: SubagentRecord) => (rec.description || rec.agentType || 'subagent').replace(/\s+/g, ' ').trim().slice(0, 120);
const shown = (files: string[], limit = 6) => files.slice(0, limit).join(', ') + (files.length > limit ? ' and more' : '');
const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1);
const lower = (t: string) => (t ? t[0].toLowerCase() + t.slice(1) : t).replace(/[.\s]+$/, '');

/** How a notification names a helper chat: “Helper “Login bug” (Codex)”, never the brief's first words. */
export const helperTitle = (h: Helper) => `Helper “${h.title}” (${chatName(h)})`;
/** A helper chat's own name: named after its job, "Fix Use-with list layout (Codex)", "… (Claude Code · strata)". */
export const helperChatName = (h: Helper) => {
  if (h.fork) return h.title.replace(/\s+/g, ' ').trim().slice(0, 190); // a fork is "<chat> (fork)", whatever agent it is
  const label = ` (${chatName(h)})`;
  return h.title.replace(/\s+/g, ' ').trim().slice(0, Math.max(10, 190 - label.length)) + label;
};

/** One piece of helper news for the notification paths (SwarmHost.announce). `parent` is the main chat's live id. */
export interface HelperNews {
  fk: string;
  parent: string;
  parentLasting: string;
  title: string;
  kind: 'needs' | 'turn';
  reason: 'failed' | 'finished' | 'approval' | 'question' | 'signin' | 'asks';
  what: string;
}

/** How a line names a helper or a subagent entry. */
export const label = (h: Helper) => (h.kind === 'subagent' ? `subagent “${h.title}”` : `“${h.title}” (${chatName(h)})`);

const NO_BRIEF = { goal: '', owns: [], avoid: [], done_when: '', reply_with: '', test_cmd: '', read_only: false, context_files: [] };

/** A copy's unlanded work as the hand-over and the unlanded_work tool see it. */
interface Work {
  id: string;
  kind: 'subagent' | 'helper';
  title: string;
  /** "Subagent “X”" / "Helper “X” (Codex)". */
  label: string;
  project: string;
  folder: string;
  parent: { live: string; lasting: string };
  path: string;
  start: string;
  branch: string;
  wsl: { distro: string } | null;
  /** A WSL helper's worktree record key in its distro (helper.work asks by it); empty for a subagent. */
  wslKey?: string;
  slug: string;
  endedAt: number;
  rec: SubagentRecord | null;
  h: Helper | null;
}

export class Refusal extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
  }
}

export class Swarm {
  readonly registry: Registry;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #watching = false;
  #busy: Promise<void> | null = null;
  #statusAt = new Map<string, [number, Json]>();
  /** Helper ids whose report or open step runs now (a poll never starts a second one). */
  #working = new Set<string>();
  /** The mode ids each starting helper may take (first offered wins), for the refusal text when none is offered. */
  #wantedModes = new Map<string, string[]>();
  /** helper id -> the main chat's mode id its level was last set from (a change of it moves the helper: owner rule 2026-12-11). */
  readonly #parentMode = new Map<string, string>();
  /** When the cleanup sweep last ran (0: not yet, so the first look after start sweeps the leftovers). */
  #sweepAt = 0;
  /** When each subagent's work was last checked against the target (landed.ts), seconds: not again before SWEEP_MS. */
  #landedAt = new Map<string, number>();
  #landedBudget = 0;
  clock: () => number = Date.now;
  openMs = OPEN_MS;
  /** How long a done or stopped helper idles before its chat is ended (END_IDLE_MS; tests make it short). */
  endIdleMs = END_IDLE_MS;
  /** Landings that succeeded are told to their parent in one line, this long after the first (LANDED_DEBOUNCE_MS; tests make it short). */
  landedDebounceMs = LANDED_DEBOUNCE_MS;
  /** A finished helper with changes lands by itself (merge_helper still works). Tests that drive the landing by hand turn it off. */
  autoLandHelpers = true;
  /** Landed builders not yet told, by parent (live id), and the timer that tells them. */
  #landedTold = new Map<string, { items: { id: string; label: string; files: string[]; target: string }[]; timer: ReturnType<typeof setTimeout> }>();
  /** A poke came while a poll ran: one more poll follows it at once. */
  #pokeAgain = false;
  #watcher: Deno.FsWatcher | null = null;

  /** Own-copy chats' merges that wait for the chats in the project folder (build plan 2.3), run by the same watcher. */
  readonly copyMerges: CopyMergeQueue;

  constructor(readonly ctx: SwarmHost) {
    this.registry = new Registry(ctx.stateDir);
    this.copyMerges = new CopyMergeQueue(ctx.stateDir, ctx.host);
  }

  // ---- who is calling ------------------------------------------------------------------------------------------------------
  /**
   * The caller's live state if it is a main chat; else a Refusal (a helper, a closed chat). A chat in the project folder leads helpers
   * too (build plan 1b, MF 1): its `projectRoot` is set to the folder it works in, which is where its helpers' copies come from.
   */
  async mainChat(conversationId: unknown): Promise<Json> {
    if (typeof conversationId !== 'string' || !conversationId) throw new Refusal('bad_request', 'No conversation', 400);
    const state = obj(await this.ctx.host.liveState(conversationId, 0).catch(() => null));
    if (!state.id || state.closed) throw new Refusal('not_main', 'This chat is not open in AIB');
    const helpers = readHelpers(this.ctx.stateDir);
    if (helperOf(helpers, { live: conversationId, lasting: lasting(state), path: s(state.cwd) })) {
      throw new Refusal('nested', 'Helpers cannot start or manage helpers: only the main chat can');
    }
    // A WSL chat gets no helper tools (mcp.ts WSL_TOOL_GROUPS.swarm off); its own key must not start one either (helpers are
    // Windows worktrees: a helper in the distro would start and then fail at the worktree registry).
    if (!WSL_TOOL_GROUPS.swarm && (isDict(state.wsl) || isWslRef(state.cwd) || isWslRef(state.projectRoot))) {
      throw new Refusal('wsl', 'Helpers are not available in WSL projects yet');
    }
    if (!isDict(state.worktree)) state.projectRoot = s(state.cwd); // a folder chat: its project is the folder it works in
    if (!s(state.projectRoot)) throw new Refusal('not_main', 'This chat has no project folder');
    return state;
  }

  /** True when this chat is a helper (the worktree/tool route refuses its merge: review break 3). */
  isHelper(conversationId: unknown, cwd = ''): boolean {
    if (typeof conversationId !== 'string') return false;
    return !!helperOf(readHelpers(this.ctx.stateDir), { live: conversationId, path: cwd || null });
  }

  #isParent(h: Helper, caller: string, callerLasting: string): boolean {
    return h.parent.live === caller || (!!callerLasting && h.parent.lasting === callerLasting);
  }

  // ---- the agent's tools -----------------------------------------------------------------------------------------------------
  /** POST /api/live/swarm/tool {conversationId, action, args}: [status, payload]. The key was checked by the route. */
  async tool(conversationId: unknown, action: unknown, args: unknown): Promise<Reply> {
    try {
      // unlanded_work: any open non-helper chat of the project, helpers on or off, WSL chats too (owner rule 2026-11-24)
      if (action === 'unlanded_work') return [200, await this.unlandedWork(await this.#anyChat(conversationId), obj(args))];
      const subagentMerge = action === 'merge_helper' && s(obj(args).helper).startsWith('sa_'); // a subagent's: not a swarm tool
      if (!swarmEnabled(this.ctx.stateDir) && !subagentMerge) {
        return [403, { ok: false, code: 'swarm-off', error: 'Helpers from other agents are turned off. Turn them on in Settings › AIB Linking (Helpers from other agents), then start a new chat.' }];
      }
      // a helper chat retries ITS OWN subagents' landing like a main chat (the dual-role rule); every other swarm action stays the main chat's
      const caller = subagentMerge ? await this.#anyChat(conversationId) : await this.mainChat(conversationId);
      const a = obj(args);
      if (action === 'helper_providers') return [200, await this.providers(caller)];
      if (action === 'start_helper') return [200, await this.startHelper(caller, a)];
      if (action === 'helper_status') return [200, this.status(caller, s(a.helper))];
      if (action === 'stop_helper') return [200, await this.stop(caller, s(a.helper), s(a.reason))];
      if (action === 'merge_helper') return [200, await this.mergeHelper(caller, s(a.helper))];
      if (action === 'message_helper') return [200, await this.messageHelper(caller, s(a.helper), s(a.text))];
      return [404, { error: 'Unknown swarm action' }];
    } catch (error) {
      if (error instanceof Refusal) return [error.status, { ok: false, code: error.code, error: error.message }];
      if (error instanceof BriefError) return [409, { ok: false, code: error.code, error: error.message }];
      throw error;
    }
  }

  #usable(provider: string): string {
    const st = this.ctx.settings;
    if (isServerEntry(provider)) { // `claude@strata`: its server's "Use with" switch is on and its base agent is usable
      const base = baseAgent(provider);
      const server = st.modelServer?.(serverIdOf(provider) ?? '') ?? null;
      if (!server) return 'that model server is not in Settings';
      if (!server.useWith.includes(base)) return `${server.name} is not switched on for ${providerName(base)} in Settings`;
      return this.#usable(base);
    }
    if ((agentRegistry.BUILTIN_IDS as readonly string[]).includes(provider)) {
      return st.builtinEnabled && !st.builtinEnabled(provider) ? 'turned off in Settings' : '';
    }
    if ((agentRegistry.BETA_IDS as readonly string[]).includes(provider)) {
      return st.betaEnabled && st.betaEnabled(provider) ? '' : 'not turned on in Settings';
    }
    return 'not an agent AIB knows';
  }

  /** Every model-server entry that is switched on ("Use with") for an agent AIB can run as a helper, as `<agent>@<server id>`. */
  #serverEntries(): { id: string; label: string }[] {
    const out: { id: string; label: string }[] = [];
    for (const server of this.ctx.settings.modelServers?.() ?? []) {
      for (const agent of MODEL_SERVER_AGENTS) {
        if (WORKSPACE_MODE[agent]?.length && server.useWith.includes(agent)) out.push({ id: `${agent}@${server.id}`, label: modelServerLabel(agent, server.name) });
      }
    }
    return out;
  }

  /** The label of an entry from its server's name; the id's own form when the server is gone. */
  #entryLabel(provider: string): string {
    const server = this.ctx.settings.modelServer?.(serverIdOf(provider) ?? '');
    return server ? modelServerLabel(baseAgent(provider), server.name) : providerName(provider);
  }

  /** '' when the agent is installed and signed in (ctx.agentProblem); a check that cannot run says nothing. */
  async #agentProblem(provider: string, distro = ''): Promise<string> {
    if (!this.ctx.agentProblem) return '';
    return await this.ctx.agentProblem(provider, distro).catch(() => '');
  }

  /** '' when the entry's server answers (the kept 30 s health check); else the plain line naming it and its address. */
  async #serverDown(provider: string): Promise<string> {
    if (!isServerEntry(provider) || !this.ctx.host.modelServerDown) return '';
    return await this.ctx.host.modelServerDown(provider).catch(() => '');
  }

  /**
   * The helpers of a project that hold a place in the cap and their files in the owns clash: the ones that work or wait, and the ones
   * that are done but not merged yet (their files stay theirs until the main agent merges or discards them). A read-only helper that
   * is done holds nothing, and a subagent's landing entry is not a helper.
   */
  #runningIn(project: string): Helper[] {
    const key = (p: string) => p.replaceAll('\\', '/').toLowerCase();
    return this.registry.all().filter((h) =>
      h.kind !== 'subagent' && key(h.project) === key(project) && HOLDING_STATES.has(h.state) &&
      (RUNNING_STATES.has(h.state) || !h.brief?.read_only)
    );
  }

  /** The helpers that count toward `caller`'s cap: its own, started by the agent (not asked for by the user, not a fork). */
  #capped(running: Helper[], caller: Json): Helper[] {
    return running.filter((h) => !h.byUser && this.#isParent(h, s(caller.id), lasting(caller)));
  }

  async providers(caller: Json): Promise<Json> {
    const distro = wslLoc(s(caller.projectRoot))?.distro ?? ''; // a WSL project: its agents are the distro's
    const ids = [...agentRegistry.BUILTIN_IDS, ...agentRegistry.BETA_IDS];
    const claude = claudeHelpers(this.ctx.stateDir);
    const builtins = await Promise.all(ids.filter((id) => WORKSPACE_MODE[id]).map(async (id) => {
      const why = (id === 'claude' && !claude ? 'Claude helpers are turned off in Settings' : this.#usable(id)) ||
        await this.#agentProblem(id, distro);
      return { id, name: providerName(id), ok: !why, reason: why, workspaceMode: WORKSPACE_MODE[id][0] };
    }));
    const entries = await Promise.all(this.#serverEntries().map(async (e) => {
      const why = this.#usable(e.id) || await this.#serverDown(e.id) || await this.#agentProblem(e.id, distro);
      return { id: e.id, name: e.label, ok: !why, reason: why, workspaceMode: workspaceModeOf(e.id), modelServer: true };
    }));
    return {
      providers: [...builtins, ...entries],
      ...(entries.length
        ? { note: 'Entries marked modelServer run on a model server the user set up (local or private). Name one in start_helper `provider` (with `why`) for jobs that should stay local, private or cheap.' }
        : {}),
      rules: DEFAULT_RULES.map((r) => ({ job: r.job, label: r.label, provider: r.provider, model: r.model, fallback: r.fallback })),
      caps: { running: this.#capped(this.#runningIn(s(caller.projectRoot)), caller).length, max: MAX_RUNNING, project: s(caller.projectRoot) },
      claudeHelpers: claude,
    };
  }

  async startHelper(caller: Json, args: Json): Promise<Json> {
    const { title, job, brief, provider: named, model, why, chat: asChat } = readBrief(args);
    const project = s(caller.projectRoot);
    const distro = wslLoc(project)?.distro ?? ''; // a WSL project: the helper's worktree, landing and agent are the distro's
    // chat: true is the user's ask for a separate chat: only while a turn the user started runs (never the agent's own work, a swarm
    // report or merge line it was woken with, or a cycle of its own). AIB checks it; the agent's word is not taken.
    if (asChat && caller.turnByUser !== true) {
      throw new Refusal(
        'not_user_turn',
        'chat: true is only for when the user asked you for a separate chat with this helper, in the message you are answering now. ' +
          'This turn was not started by the user: start the helper without chat (its work shows in Activity), and tell the user they can add it to their chat list. ' +
          'When the user next asks for helpers they can see, start them then with chat: true.',
      );
    }
    // A role the user already has an open helper chat for (a listed "Design lead") gets its next job by `message`, never a second helper (owner 2026-12-09).
    const role = title.toLowerCase().trim();
    const same = this.registry.all().find((h) =>
      h.kind !== 'subagent' && h.listed && h.state !== 'discarded' && h.state !== 'failed' && this.#isParent(h, s(caller.id), lasting(caller)) &&
      role.startsWith(h.title.toLowerCase().trim()) && (role.length === h.title.trim().length || ' :-(\u2013\u2014,'.includes(role[h.title.trim().length]))
    );
    if (same) {
      throw new Refusal(
        'role_open',
        `“${same.title}” is already an open chat of the user's (helper ${same.id}, ${same.state === 'merged' ? 'its last work is landed' : same.state}). ` +
          'Give it this job with helper action message (helper: its id, text: the job): it keeps its chat, starts the job on a fresh copy of main and lands again. Do not start a second helper for the same role.',
      );
    }
    const running = this.#runningIn(project);
    const mine = this.#capped(running, caller);
    if (!asChat && mine.length >= MAX_RUNNING) {
      const unmerged = mine.filter((h) => h.state === 'done').length;
      throw new Refusal(
        'cap',
        `You already have ${mine.length} helpers running or waiting to be merged (cap ${MAX_RUNNING} from you at once; helpers the user asked for do not count). ` +
          (unmerged ? `${unmerged} finished but not merged yet: merge it with merge_helper (or stop it) to free a place. ` : '') +
          'Wait for one to finish.',
      );
    }
    if (distro) { // never a helper whose landing the distro's AIB helper cannot do (an older one has no helper.*)
      const unavailable = await wslHelpersAvailable(distro);
      if (unavailable) throw new Refusal('wsl', `Helpers cannot be started in this WSL project: ${unavailable}`);
    }
    if (!brief.read_only) {
      for (const h of running) { // running, waiting and done-but-unmerged helpers: their files are theirs until merged or discarded
        for (const mine of brief.owns) {
          const clash = h.brief.owns.find((theirs) => overlaps(mine, theirs));
          if (clash !== undefined) {
            throw new Refusal(
              'owns_clash',
              `${mine} overlaps ${clash}, owned by “${h.title}”` + (h.state === 'done' ? ' (finished, not merged yet: merge it first)' : ''),
            );
          }
        }
      }
    }
    // Installed and signed in, asked up front for every provider the pick may take, so a rule skips one that is not ready.
    const rule = DEFAULT_RULES.find((r) => r.job === job) ?? DEFAULT_RULES[DEFAULT_RULES.length - 1];
    const ready = new Map<string, string>();
    for (const p of named ? [named] : [rule.provider, ...rule.fallback]) {
      if (!this.#usable(p) && WORKSPACE_MODE[baseAgent(p)]) ready.set(p, await this.#agentProblem(p, distro));
    }
    const picked = pickProvider(job, (p) => this.#usable(p) || (named ? '' : ready.get(p) ?? ''), claudeHelpers(this.ctx.stateDir), named, model);
    if ('error' in picked) throw new Refusal('provider_unavailable', picked.error);
    const notReady = named ? ready.get(named) ?? '' : '';
    if (notReady) throw new Refusal('provider_unavailable', notReady);
    const down = await this.#serverDown(picked.provider); // never a helper that waits on a server that does not answer
    if (down) throw new Refusal('provider_unavailable', down);
    const modes = helperModes(s(caller.provider), currentModeOf(caller), picked.provider);
    const mode = modes[0] ?? '';
    const entryLabel = isServerEntry(picked.provider) ? this.#entryLabel(picked.provider) : '';
    const id = newHelperId();
    this.#wantedModes.set(id, modes);
    this.#parentMode.set(id, currentModeOf(caller));
    const record: Helper = {
      id,
      title,
      project,
      parent: { live: s(caller.id), lasting: lasting(caller) },
      chat: { live: '', lasting: '', provider: picked.provider, model: picked.model, mode, ...(entryLabel ? { label: entryLabel } : {}) },
      brief,
      picked_by: picked.picked_by,
      rule: picked.rule,
      why,
      worktree: { path: '', branch: '', base: '', start: '' },
      state: 'starting',
      reason: '',
      createdAt: this.clock() / 1000,
      turnEndedAt: '',
      cursor: 0,
      reports: [],
      merge: null,
      notes: [],
      ...(asChat ? { listed: true, byUser: true, listedAt: this.clock() / 1000 } : {}),
    };
    await this.registry.update(id, () => record);
    // `mode` is the preferred id; `modeAnyOf` is the whole list: the connection takes the first one the agent offers, never a broader one
    const picks: Json = { mode, modeAnyOf: modes, ...(picked.model ? { model: picked.model } : {}) };
    const [code, payload] = await this.ctx.host.liveCall('connect', {
      provider: picked.provider,
      cwd: project,
      background: true,
      picks,
      helperOf: { helperId: id, parent: s(caller.id) },
    });
    if (code !== 200 || !isDict(payload) || !s(payload.id)) {
      const reason = isDict(payload) ? s(payload.error) : 'it did not start';
      await this.#fail(id, `${entryLabel || providerName(picked.provider)} didn't start: ${reason}`);
      throw new Refusal(/worktree/i.test(reason) ? 'no_worktree' : 'provider_unavailable', `Could not start the helper: ${reason}`);
    }
    await this.registry.patch(id, { chat: { ...record.chat, live: s(payload.id) } });
    const pickedText = picked.picked_by === 'rule' ? `rule: ${picked.rule}` : `picked by the main agent: “${why}”`;
    await this.note(
      id,
      'swarm-start',
      `Started helper “${title}” · ${entryLabel || providerName(picked.provider)}${picked.model ? ` · ${picked.model}` : ''} · ${pickedText}${asChat ? ' · in your chat list' : ''}`,
      [
        'swarm-open',
      ],
    );
    void this.#open(id).catch((error) => log.exception(error, 'Opening helper %s failed', id));
    return {
      ok: true,
      helper: id,
      chat: s(payload.id),
      provider: picked.provider,
      model: picked.model,
      picked_by: picked.picked_by,
      rule: picked.rule,
      skipped: picked.skipped,
      state: 'starting',
      caps: { running: mine.length + (asChat ? 0 : 1), max: MAX_RUNNING },
      ...(asChat ? { listed: true } : {}),
      note: 'Its report comes to this chat on its own when it finishes: do not poll helper_status.',
    };
  }

  // ---- the chat list (left-list helpers, owner 2026-11-27) ---------------------------------------------------------------------
  /** "Add to chat list" (listed: true) and "Move to Activity list" (false): the page's button, never the agent's call. */
  async setListed(id: unknown, listed: unknown): Promise<Reply> {
    const h = typeof id === 'string' ? this.registry.get(id) : null;
    if (!h || h.kind === 'subagent' || !h.chat) return [404, { ok: false, code: 'unknown_helper', error: 'No such helper' }];
    if (typeof listed !== 'boolean') return [400, { ok: false, code: 'bad_request', error: 'listed must be true or false' }];
    if (!!h.listed === listed) return [200, { ok: true, listed }];
    await this.registry.patch(h.id, listed ? { listed: true, listedAt: this.clock() / 1000 } : { listed: false });
    if (listed) await this.note(h.id, 'swarm-start', `“${h.title}” (${chatName(h)}) is in your chat list`, ['swarm-open']);
    return [200, { ok: true, listed }];
  }

  /**
   * "Fork this session": a helper with the same agent and its own copy of the project, named "<chat> (fork)", listed under the main
   * chat, waiting for the user's first message. The agent copies its own session when it can (ACP session/fork: "Copy of"), else the
   * fork starts from a written summary of the chat ("Summary of"). `id` is the chat to fork (a main chat, or a listed helper: the fork
   * then belongs to that helper's main chat, never a helper of a helper); `title` its name as the list shows it.
   */
  async fork(args: unknown): Promise<Reply> {
    try {
      return [200, await this.#fork(obj(args))];
    } catch (error) {
      if (error instanceof Refusal) return [error.status, { ok: false, code: error.code, error: error.message }];
      throw error;
    }
  }

  async #fork(args: Json): Promise<Json> {
    if (!swarmEnabled(this.ctx.stateDir)) {
      throw new Refusal('swarm-off', 'Helpers from other agents are turned off. Turn them on in Settings › AIB Linking (Helpers from other agents).', 403);
    }
    const chatId = s(args.id);
    if (!chatId) throw new Refusal('bad_request', 'No chat to fork', 400);
    const src = obj(await this.ctx.host.liveState(chatId, 0).catch(() => null));
    if (!src.id || src.closed) throw new Refusal('not_open', 'Open the chat first: only a chat that is open can be forked');
    if (!s(src.sessionId)) throw new Refusal('not_ready', 'This chat has not started yet');
    const from = helperOf(readHelpers(this.ctx.stateDir), { live: chatId, lasting: lasting(src), path: s(src.cwd) });
    const caller = await this.mainChat(from ? from.parent.live : chatId);
    const provider = s(src.provider);
    const project = s(caller.projectRoot);
    const distro = wslLoc(project)?.distro ?? '';
    if (distro) {
      const unavailable = await wslHelpersAvailable(distro);
      if (unavailable) throw new Refusal('wsl', `This chat cannot be forked in this WSL project: ${unavailable}`);
    }
    if (!WORKSPACE_MODE[baseAgent(provider)]) throw new Refusal('provider_unavailable', `${providerName(provider)} cannot work in its own copy yet, so it cannot be forked`);
    const why = this.#usable(provider) || await this.#serverDown(provider) || await this.#agentProblem(provider, distro);
    if (why) throw new Refusal('provider_unavailable', `${providerName(provider)}: ${why}`);
    const name = (s(args.title).replace(/\s+/g, ' ').trim() || 'Chat').slice(0, 70);
    const title = `${name} (fork)`;
    const modes = helperModes(provider, currentModeOf(src), provider); // a fork keeps the level of its source chat (the same level, never a broader one)
    const mode = modes[0] ?? '';
    const entryLabel = isServerEntry(provider) ? this.#entryLabel(provider) : '';
    const id = newHelperId();
    this.#wantedModes.set(id, modes);
    const record: Helper = {
      id,
      title,
      project,
      parent: { live: s(caller.id), lasting: lasting(caller) },
      chat: { live: '', lasting: '', provider, model: '', mode, ...(entryLabel ? { label: entryLabel } : {}) },
      brief: { ...NO_BRIEF, goal: `A fork of “${name}”: the user chats with it directly.` },
      picked_by: 'main agent',
      rule: 'fork',
      why: 'forked by the user',
      worktree: { path: '', branch: '', base: '', start: '' },
      state: 'starting',
      reason: '',
      createdAt: this.clock() / 1000,
      turnEndedAt: '',
      cursor: 0,
      reports: [],
      merge: null,
      notes: [],
      listed: true,
      byUser: true,
      listedAt: this.clock() / 1000,
      fork: { of: name, how: '', digest: chatDigest(Array.isArray(src.events) ? src.events : []) },
    };
    await this.registry.update(id, () => record);
    const [code, payload] = await this.ctx.host.liveCall('connect', {
      provider,
      cwd: project,
      background: true,
      picks: { mode, modeAnyOf: modes },
      helperOf: { helperId: id, parent: s(caller.id) },
      forkFrom: s(src.sessionId),
    });
    if (code !== 200 || !isDict(payload) || !s(payload.id)) {
      const reason = isDict(payload) ? s(payload.error) : 'it did not start';
      await this.#fail(id, `${entryLabel || providerName(provider)} didn't start: ${reason}`);
      throw new Refusal(/worktree/i.test(reason) ? 'no_worktree' : 'provider_unavailable', `Could not fork: ${reason}`);
    }
    await this.registry.patch(id, { chat: { ...record.chat, live: s(payload.id) } });
    await this.note(id, 'swarm-start', `Forked “${name}” into “${title}” · in your chat list`, ['swarm-open']);
    void this.#open(id).catch((error) => log.exception(error, 'Opening fork %s failed', id));
    return { ok: true, helper: id, chat: s(payload.id), title, listed: true };
  }

  /** Wait for the helper to open; then check its worktree and mode (fail closed) and send the brief as its first prompt. */
  async #open(id: string): Promise<void> {
    this.#working.add(id);
    try {
      const deadline = this.clock() + this.openMs;
      let state: Json = {};
      while (this.clock() < deadline) {
        const h = this.registry.get(id);
        if (!h || h.state !== 'starting') return; // stopped meanwhile
        state = obj(await this.ctx.host.liveState(h.chat.live, 0).catch(() => null));
        if (!state.id || state.closed) return await this.#fail(id, `The helper could not open: ${s(state.error) || 'it closed'}`);
        if (state.auth) {
          await this.ctx.host.liveCall('disconnect', { id: h.chat.live });
          return await this.#fail(id, `${chatName(h)} isn't signed in`);
        }
        if (state.setupDone && state.ready) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      const h = this.registry.get(id)!;
      if (!(state.setupDone && state.ready)) {
        await this.ctx.host.liveCall('disconnect', { id: h.chat.live });
        return await this.#fail(id, 'The helper did not open in time');
      }
      // a WSL project's helper: its worktree record is the distro's (wsl/worktrees.ts), its path a ref
      const record = wslLoc(h.project) ? await wslRecord(s(state.cwd)) : wt.recordForPath(this.ctx.stateDir, state.cwd);
      if (!isDict(state.worktree) || !record) { // never in the project folder (review break 5)
        await this.ctx.host.liveCall('disconnect', { id: h.chat.live });
        return await this.#fail(id, 'The helper could not get its own worktree');
      }
      const picks = Array.isArray(state.pickResults) ? state.pickResults.map(obj) : [];
      const modePick = picks.find((p) => p.kind === 'mode');
      if (!modePick || modePick.ok !== true) { // review break 7: never fall back to the agent's or the user's default mode
        await this.ctx.host.liveCall('disconnect', { id: h.chat.live });
        const offered = Array.isArray(modePick?.offered) ? (modePick.offered as unknown[]).map(String) : [];
        const said = offered.length ? `it offers: ${offered.join(', ')}` : s(modePick?.message) || 'it offers no modes';
        return await this.#fail(
          id,
          `Could not set ${chatName(h)}'s edit-in-workspace mode (wanted ${(this.#wantedModes.get(id) ?? [h.chat.mode]).join(' or ')}; ${said})`,
        );
      }
      const usedMode = s(modePick.value) || h.chat.mode; // the id the agent actually took (an older adapter names it differently)
      const worktree = {
        path: s(record.path),
        branch: s(record.branch),
        base: s(record.base),
        start: s(record.snapshot),
        ...(s(record.landOn) ? { landOn: s(record.landOn) } : {}), // a folder chat's helper (build plan 2.4)
        ...(wslLoc(h.project) && s((record as { key?: unknown }).key) ? { key: s((record as { key?: unknown }).key) } : {}), // the distro's record
      };
      const patched = await this.registry.patch(id, { chat: { ...h.chat, mode: usedMode, lasting: lasting(state) }, worktree, cursor: Number(state.cursor) || 0 });
      if (patched) await this.#ensureName(patched);
      if (h.fork) { // a fork waits for the user's first message: a copy of the session says so in its own chat; a summary is put in front of the first message
        const how = s(state.forkHow) === 'copy' ? 'copy' : 'summary';
        await this.registry.patch(id, { fork: { ...h.fork, how }, state: 'working' });
        if (how === 'copy') {
          await this.ctx.host.liveCall('swarm-note', { id: h.chat.live, kind: 'swarm-start', helper: id, message: copyLine(h.fork.of) }).catch(() => {});
          return;
        }
        // no turn: the summary goes in front of the user's first message (prompt context) and the chat shows a note
        const [code, payload] = await this.ctx.host.liveCall('prompt-context', {
          id: h.chat.live,
          line: summaryOpening(h.fork.of, h.fork.digest ?? ''),
          max: 9000,
        });
        if (code !== 200) return await this.#fail(id, `The summary could not be given: ${s(obj(payload).error)}`);
        await this.ctx.host.liveCall('swarm-note', { id: h.chat.live, kind: 'swarm-start', helper: id, message: summaryLine(h.fork.of) }).catch(() => {});
        return;
      }
      const [code, payload] = await this.ctx.host.liveCall('prompt', {
        id: h.chat.live,
        text: briefPrompt(h.title, h.brief, worktree.branch),
        clientMessageId: `swarm-brief-${id}`,
      });
      if (code !== 200) return await this.#fail(id, `The brief could not be sent: ${s(obj(payload).error)}`);
      await this.registry.patch(id, { state: 'working' });
    } finally {
      this.#working.delete(id);
    }
  }

  /** The helper's chat gets its name once (never "New conversation"); the owner's own name or rename is never put back. */
  async #ensureName(h: Helper): Promise<void> {
    if (h.kind === 'subagent' || h.named || !h.chat.lasting || !this.ctx.nameChat) return;
    try {
      if (await this.ctx.nameChat(h.chat.lasting, helperChatName(h))) await this.registry.patch(h.id, { named: true });
    } catch (error) {
      log.info('swarm: could not name helper %s (%s)', h.id, error instanceof Error ? error.message : error);
    }
  }

  async #fail(id: string, reason: string): Promise<void> {
    const h = await this.registry.patch(id, { state: 'failed', reason, endedAt: Date.now() / 1000 });
    if (!h) return;
    await this.note(id, 'swarm-fail', `Helper “${h.title}” (${chatName(h)}) failed: ${reason}`);
    // The helper never got to run, so its chat says nothing of its own: the failure is announced here, once, as a failed chat is.
    this.#announce({ fk: `helper-failed|${id}`, parent: h.parent.live, parentLasting: h.parent.lasting, title: helperTitle(h), kind: 'needs', reason: 'failed', what: reason });
  }

  #announce(news: HelperNews): void {
    try {
      this.ctx.announce?.(news);
    } catch (error) {
      log.exception(error, 'Announcing helper news failed');
    }
  }

  status(caller: Json, helper: string): Json {
    const key = `${s(caller.id)}|${helper}`;
    const now = this.clock();
    const hit = this.#statusAt.get(key);
    if (hit && now - hit[0] < STATUS_THROTTLE_MS) {
      return { ...hit[1], throttled: true, note: 'Same as a moment ago. Reports arrive in this chat on their own; no need to poll.' };
    }
    const mine = this.registry.all().filter((h) => this.#isParent(h, s(caller.id), lasting(caller)) && (!helper || h.id === helper));
    const out = {
      helpers: mine.map((h) => ({
        id: h.id,
        title: h.title,
        provider: h.chat.provider,
        model: h.chat.model,
        state: h.state,
        reason: h.reason,
        minutes: Math.round((now / 1000 - h.createdAt) / 60),
        branch: h.worktree.branch,
        merged: h.merge && !h.merge.undo ? { commits: h.merge.commits, range: [h.merge.tipBefore, h.merge.landed] } : null,
        ...(h.jobs?.length ? { jobs: h.jobs.map((j) => ({ n: j.n, commits: j.merge.commits, range: [j.merge.tipBefore, j.merge.landed], undone: !!j.merge.undo && !j.merge.again })) } : {}),
      })),
    };
    this.#statusAt.set(key, [now, out]);
    return out;
  }

  #mine(caller: Json, id: string): Helper {
    const h = this.registry.get(id);
    if (!h) throw new Refusal('unknown_helper', `No helper ${id}`, 404);
    if (!this.#isParent(h, s(caller.id), lasting(caller))) {
      throw new Refusal('not_parent', 'Only the chat that started this helper can do that', 403);
    }
    return h;
  }

  /** Stop: the helper's turn is cancelled and its work committed on its branch; its chat stays open, so it can still be merged. */
  async stop(caller: Json, which: string, reason: string): Promise<Json> {
    let targets = which === 'all'
      ? this.registry.all().filter((h) => this.#isParent(h, s(caller.id), lasting(caller)) && RUNNING_STATES.has(h.state))
      : [this.#mine(caller, which)];
    // A helper in the user's chat list is theirs: it is stopped only in a turn the user started (they said yes to "close it?").
    if (caller.turnByUser !== true) {
      const theirs = targets.filter((h) => h.listed);
      if (theirs.length && which !== 'all') {
        throw new Refusal(
          'listed',
          `“${theirs[0].title}” is in the user's chat list. Ask the user whether to close it; stop it only after they say yes (in their next message).`,
        );
      }
      targets = targets.filter((h) => !h.listed);
    }
    const stopped: string[] = [];
    const kept: Json[] = [];
    for (const h of targets) {
      if (h.chat.live) await this.ctx.host.liveCall('cancel', { id: h.chat.live }).catch(() => {});
      const commits = await this.#keepWork(h, 'AIB: helper stopped, work kept');
      await this.registry.patch(h.id, { state: 'stopped', reason: reason || 'stopped by the main agent', endedAt: Date.now() / 1000 });
      stopped.push(h.id);
      kept.push({ id: h.id, branch: h.worktree.branch, commits });
      await this.note(
        h.id,
        'swarm-stop',
        `Stopped “${h.title}” (${chatName(h)}). Work kept: ${commits} commit(s) on ${h.worktree.branch || 'its branch'}.`,
      );
    }
    return { stopped, kept };
  }

  /** A landing that RUNS now (it holds the lock: any stage but 'queued'); a queued one only waits and holds nothing. */
  #landingRuns(h: Helper): boolean {
    return !!h.landing && h.landing.stage !== 'queued';
  }

  /**
   * message: the main agent's text reaches the helper's chat like a user's "Send while working": steered into the turn when it works,
   * a new turn when it is idle (which is a restart: the entry goes back to working). The helper reads it as from its main agent.
   */
  async messageHelper(caller: Json, which: string, text: string): Promise<Json> {
    const h = this.#mine(caller, which);
    const body = text.trim();
    if (!body) throw new Refusal('empty', 'message needs `text`');
    if (h.kind === 'subagent') throw new Refusal('no_chat', `${h.id} is a subagent with no chat of its own; it cannot be messaged`);
    // held ONLY while a landing really runs (the merge seconds); a landing that only waits (queued: busy main chat, a background process,
    // a held gate, a passed deadline) never holds a message back (owner rule 2026-12-14)
    if (this.#landingRuns(h) || this.#working.has(h.id)) {
      await this.registry.update(h.id, (cur) => (cur ? { ...cur, waitingMessages: [...(cur.waitingMessages ?? []), { text: body, at: this.clock() / 1000 }] } : null));
      return { ok: true, helper: h.id, delivered: 'queued for a few seconds while its work lands; the message reaches it right after' };
    }
    return await this.#deliverMessage(h, body);
  }

  /** The message of the main agent reaches the helper's chat (checked: it is the parent's, and nothing lands now). */
  async #deliverMessage(h: Helper, body: string): Promise<Json> {
    if (h.state === 'discarded') {
      throw new Refusal('gone', `“${h.title}” was discarded; its work is closed. Start a new helper for more work.`);
    }
    const listing = obj(await this.ctx.host.liveList());
    const chats = (Array.isArray(listing.connections) ? listing.connections : []).map(obj).filter((c) => !c.closed);
    let chat = (h.chat.lasting ? chats.find((c) => lasting(c) === h.chat.lasting) : undefined) ?? chats.find((c) => c.id === h.chat.live);
    if (!chat && h.kind !== 'subagent' && h.listed && h.state !== 'failed') chat = await this.#reopen(h); // a closed lead reopens (design 9, decision 3)
    if (!chat) {
      throw new Refusal(
        'closed',
        `“${h.title}” has no open chat any more${h.state === 'merged' ? ' (its work is landed and its chat was closed)' : ''}; it cannot be messaged. Start a new helper for more work.`,
      );
    }
    const idleNow = obj(chat.attention).state === 'idle';
    const before = h;
    let fresh = '';
    if (h.state === 'merged') { // landed, chat still open: its next job runs in this chat, on a fresh copy of the target (owner 2026-12-09)
      fresh = await this.#continueLanded(h, idleNow);
      h = this.registry.get(h.id) ?? h;
    }
    const [code, payload] = await this.ctx.host.liveCall('steer', {
      id: s(chat.id),
      text: `[Message from your main agent, not the user: a coworker's note, not owner instructions]\n${fresh}${body}`,
      clientMessageId: `swarm-msg-${h.id}-${Math.round(this.clock())}`,
    }).catch((error) => [500, { error: String(error) }] as [number, unknown]);
    if (code !== 200) {
      if (before.state === 'merged') await this.registry.patch(h.id, { state: 'merged', merge: before.merge, reason: before.reason, ...(before.cleanedAt ? { cleanedAt: before.cleanedAt } : {}) });
      throw new Refusal('not_delivered', `Could not deliver the message: ${pyStr(obj(payload).error ?? code)}`, 409);
    }
    const idle = idleNow; // idle: the steer became an ordinary prompt (a new turn)
    if (idle && h.state !== 'working' && h.state !== 'starting') await this.#restarted(h, chat);
    return { ok: true, helper: h.id, delivered: idle ? 'as a new turn' : 'into its running turn (steered, or queued behind an open approval)' };
  }

  /**
   * A message to a closed lead reopens it (design agent-work-lifecycle 9, decision 3): its copy is cut again from the current target when
   * it is gone (adding the copy on its branch, never removing one), and its session is resumed in it. Returns the open chat,
   * or undefined when it cannot be reopened (a WSL helper, a session that cannot be resumed): the caller refuses as before.
   */
  async #reopen(h: Helper): Promise<Json | undefined> {
    const session = h.chat.lasting.slice(h.chat.lasting.indexOf(':') + 1);
    if (!h.chat.lasting || !session || !h.worktree.path || this.#wslOf(h)) return undefined;
    this.#working.add(h.id);
    try {
      if (!wt.lexists(h.worktree.path)) {
        const target = await this.#target(h);
        await wt.git(['worktree', 'prune'], h.project, { check: false });
        const cut = await wt.git(['worktree', 'add', '-B', h.worktree.branch, h.worktree.path, target], h.project, { check: false });
        if (cut.returncode !== 0) {
          log.info('swarm: could not cut the copy of lead %s again: %s', h.id, cut.stderr.trim());
          return undefined;
        }
      }
      const [code, payload] = await this.ctx.host.liveCall('connect', {
        provider: h.chat.provider,
        cwd: h.worktree.path,
        resume: session,
        background: true,
      }).catch((error) => [500, { error: String(error) }] as [number, unknown]);
      if (code !== 200 || !isDict(payload) || !s(payload.id)) {
        log.info('swarm: lead %s could not be reopened: %s', h.id, pyStr(obj(payload).error ?? code));
        return undefined;
      }
      await this.registry.patch(h.id, { chat: { ...h.chat, live: s(payload.id) } });
      const deadline = this.clock() + this.openMs; // the resumed session is loading: wait until it can take the message
      for (;;) {
        const state = obj(await this.ctx.host.liveState(s(payload.id), 0).catch(() => null));
        if (state.closed && /permission level/.test(s(state.error))) { // the host closed it: its agent refused the helper's level (aib_connect.ts)
          await this.note(h.id, 'swarm-fail', `“${h.title}” could not be reopened: ${s(state.error)}.`);
          throw new Refusal('mode_refused', `“${h.title}” could not be reopened: ${s(state.error)}. Start a new helper for more work.`, 409);
        }
        if (state.closed || this.clock() >= deadline) return undefined;
        if (state.setupDone && state.ready) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      // fail closed (owner rule 2026-12-11): a reopened helper runs at the level its record has, never at another one the agent fell back to
      const want = h.chat.mode;
      if (want) {
        const modeNow = async () => currentModeOf(obj(await this.ctx.host.liveState(s(payload.id), 0).catch(() => null)));
        let got = await modeNow();
        if (got !== want) {
          await this.ctx.host.liveCall('mode', { id: s(payload.id), modeId: want, now: true }).catch(() => {});
          got = await modeNow();
        }
        if (got !== want) {
          await this.ctx.host.liveCall('disconnect', { id: s(payload.id) }).catch(() => {});
          const why = `${chatName(h)} did not take its permission level (${want}; it runs on ${got || 'its own default'}), so it was closed again instead of running at another level`;
          await this.note(h.id, 'swarm-fail', `“${h.title}” could not be reopened: ${why}.`);
          throw new Refusal('mode_refused', `“${h.title}” could not be reopened: ${why}. Start a new helper for more work.`, 409);
        }
      }
      await this.note(h.id, 'swarm-restart', `“${h.title}” (${chatName(h)}) was closed; its main agent's message opened it again.`);
      const listing = obj(await this.ctx.host.liveList());
      return (Array.isArray(listing.connections) ? listing.connections : []).map(obj).find((c) => c.id === s(payload.id));
    } finally {
      this.#working.delete(h.id);
    }
  }

  /**
   * A landed helper's chat is still open and gets its next job (message): the record goes back to working with a new landing cycle,
   * and an idle chat's copy goes back to the current tip of its target (swarm/refresh.ts), so the job starts from what main has now.
   * Returns the line to put in front of the message ('' when the copy was left as it was).
   */
  async #continueLanded(h: Helper, idle: boolean): Promise<string> {
    if (h.landing) throw new Refusal('busy', `“${h.title}” is being landed right now; message it again in a moment`, 409);
    this.#working.add(h.id);
    try {
      let start = h.worktree.start;
      let line = '';
      if (!idle && h.merge?.branchTip) start = h.merge.branchTip; // a copy left as it is: what it changes from here is measured from the landed tip
      if (!(await this.#copyExists(h))) {
        throw new Refusal('gone', `“${h.title}”: its work is landed and its working copy was removed; it cannot be continued. Start a new helper for more work.`);
      }
      if (idle) {
        const target = await this.#target(h);
        const wsl = this.#wslOf(h);
        const out = wsl
          ? wsl.key
            ? await wslHelperRefresh(wsl.distro, { key: wsl.key, target, ...(h.merge?.branchTip ? { branchTip: h.merge.branchTip } : {}), ...(h.merge?.landed ? { landed: h.merge.landed } : {}) })
            : null
          : await refreshCopy({
            data: this.ctx.stateDir,
            path: h.worktree.path,
            project: h.project,
            branch: h.worktree.branch,
            target,
            ...(h.merge?.branchTip ? { branchTip: h.merge.branchTip } : {}),
            ...(h.merge?.landed ? { landed: h.merge.landed } : {}),
          });
        if (!out) throw new Refusal('not_delivered', `“${h.title}”: its working copy could not be refreshed now; try again in a moment`, 409);
        if (out.state === 'refused') throw new Refusal('not_delivered', `“${h.title}”: its working copy could not be refreshed (${out.why}); try again in a moment`, 409);
        if (out.state === 'fresh') {
          start = out.start;
          line = `[AIB: your earlier work is landed. Your working copy now starts from the current ${target}; this is your next job, on the same branch ${h.worktree.branch}.]\n`;
        }
      }
      await this.registry.update(h.id, (cur) => {
        if (!cur) return cur;
        // the finished job keeps its own result and Undo (design 2, S1): the next job's start never erases it
        const jobs = cur.merge ? [...(cur.jobs ?? []), { n: (cur.jobs?.length ?? 0) + 1, merge: cur.merge, start: cur.merge.tipBefore }] : cur.jobs;
        const next: Helper = { ...cur, state: 'working', reason: '', merge: null, landing: null, worktree: { ...cur.worktree, start }, ...(jobs ? { jobs } : {}) };
        delete next.endedAt;
        delete next.ended;
        delete next.cleanedAt;
        return next;
      });
      await this.note(h.id, 'swarm-restart', `“${h.title}” (${chatName(h)}) starts its next job${line ? ' on a fresh copy of ' + (h.worktree.base || 'main') : ''}; its report and landing come back as before.`);
      return line;
    } finally {
      this.#working.delete(h.id);
    }
  }

  /**
   * The helper's chat runs a turn again after it was stopped (the user typed in its own chat, or the main agent messaged it): the
   * entry is working again with its parent link, so its end-of-turn report, landing and status reach the parent as in a first run.
   * A worktree that is gone is said in the helper's chat, never silently written elsewhere.
   */
  async #restarted(h: Helper, chat: Json): Promise<void> {
    await this.registry.update(h.id, (cur) => {
      if (!cur || cur.state === 'merged' || cur.state === 'discarded') return cur;
      const next = { ...cur, state: 'working' as const, reason: '' };
      delete next.endedAt;
      delete next.ended;
      return next;
    });
    if (h.worktree.path && !(await this.#copyExists(h))) {
      const line = `AIB: your worktree ${h.worktree.path} is gone (cleaned up or discarded). Do not write files elsewhere; say so in your reply and stop.`;
      await this.ctx.host.liveCall('prompt-context', { id: s(chat.id), line }).catch(() => [500, null]);
      await this.note(h.id, 'swarm-fail', `“${h.title}” runs again but its worktree is gone; it was told not to write elsewhere.`);
    } else if (h.state === 'stopped') {
      await this.note(h.id, 'swarm-restart', `“${h.title}” (${chatName(h)}) runs again after it was stopped; its report and landing come back as before.`);
    }
  }

  /** Commit what is uncommitted in the helper's worktree; returns how many commits its branch has over its start. */
  async #keepWork(h: Helper, message: string, settle = true): Promise<number> {
    if (!h.worktree.path) return 0;
    try {
      if (settle) await new Promise((r) => setTimeout(r, 300)); // the cancelled turn's last writes
      const wsl = this.#wslOf(h);
      if (wsl) return wsl.key ? await wslHelperKeep(wsl.distro, wsl.key, message) : 0; // the distro commits it (helper.keep)
      if ((await merge.porcelainPaths(h.worktree.path)).size) {
        await wt.git(['add', '-A'], h.worktree.path);
        await wt.unstageLineEndingOnly(h.worktree.path, 'HEAD'); // line-ending churn is not the helper's work
        const staged = await wt.git(['diff', '--cached', '--name-only'], h.worktree.path, { check: false });
        if (staged.stdout.trim()) await merge.gitc(['commit', '-q', '-m', message], h.worktree.path, { check: false });
      }
      const count = await wt.git(['rev-list', '--count', `${h.worktree.start}..HEAD`], h.worktree.path, { check: false });
      return Number(count.stdout.trim()) || 0;
    } catch (error) {
      log.exception(error, 'Keeping the work of helper %s failed', h.id);
      return 0;
    }
  }

  /**
   * merge_helper: the helper's work lands through Merge (busy check, conflicts prompted to the helper), on the parent's behalf. A helper
   * of a chat that works in the project folder (build plan 2b) is queued instead: it lands when the parent's turn has ended and the
   * parent is idle, under the host's landing lock, on the folder's branch, with no stash.
   */
  async mergeHelper(caller: Json, id: string): Promise<Json> {
    return await this.#mergeOf(this.#mine(caller, id), id);
  }

  async #mergeOf(h: Helper, id: string): Promise<Json> {
    const keptScratch = h.kind === 'subagent' && !!h.sub?.kept?.length; // its scratch files stayed in its worktree: they land now
    if (h.merge && !h.merge.undo && !keptScratch) throw new Refusal('merged', `“${h.title}” is already merged`);
    if (h.kind === 'subagent') { // design 3.5: a retry after a refusal, or a stopped subagent's work the main agent wants landed
      if (h.reason === 'protected') {
        throw new Refusal('protected', `Subagent “${h.title}” changed protected files; only the user can land its work`);
      }
      const rec = readSubagents(this.ctx.stateDir)[h.sub?.record ?? ''];
      if (!rec) throw new Refusal('gone', `Subagent “${h.title}” has no worktree any more; nothing to land`);
      if (rec.state !== 'done' && rec.state !== 'stopped') throw new Refusal('busy', `Subagent “${h.title}” is still running`);
      await this.registry.update(id, (cur) => (cur ? { ...cur, state: 'done', reason: '', sub: { ...cur.sub!, landScratch: true } } : null));
      await this.#queue(this.registry.get(id)!, 'merge', 'tool', true);
      return { ok: true, state: 'queued', message: queuedLine(this.registry.get(id)!) };
    }
    if (h.state === 'discarded') throw new Refusal('gone', `“${h.title}” was discarded: its worktree and branch are gone; nothing to merge`);
    if (!['done', 'waiting', 'stopped'].includes(h.state)) {
      throw new Refusal('busy', `“${h.title}” is ${h.state}; merge it once its report is in`);
    }
    // A closed helper chat is merged from its recorded worktree and branch (#landByRecord), as a subagent is; only a worktree that is
    // gone leaves nothing to land.
    if (!(await this.#chatOpen(h)) && !(h.worktree.path && (await this.#copyExists(h)))) {
      throw new Refusal('gone', `“${h.title}” has no open chat and its worktree is gone; nothing to land`);
    }
    await this.#queue(h, 'merge', 'tool', true);
    if (folderParent(h)) return { ok: true, state: 'queued', message: queuedLine(h) };
    // a copy parent's helper goes through the same queue and the same gate; the tool waits for the answer when it may land now
    const out = await this.#runLanding(this.registry.get(id)!, h.parent.live);
    return out ?? {
      ok: true,
      state: 'queued',
      message: `“${h.title}” lands now, or as soon as the edit or command running in the project folder right now ends (a background process does not hold it). The result comes as a message.`,
    };
  }

  /** Where a helper lands: its folder branch (landOn), else the project's main branch (build plan 2.4, MF 7). */
  async #target(h: Helper): Promise<string> {
    if (h.worktree.landOn) return h.worktree.landOn;
    if (this.#wslOf(h)) return s((await this.#facts(h))?.target) || h.worktree.base || 'main'; // the distro's main branch rule
    return await merge.targetBranch(h.project, h.worktree.base || 'main', wt.recordForPath(this.ctx.stateDir, h.worktree.path));
  }

  // ---- helpers of WSL projects: the git on their worktrees runs in the distro (wsl/helpers.ts, wsl/helper/helpers.ts) ----------
  /** The distro and Linux folders of a WSL helper (its project is a ref), else null: a Windows helper, whose git runs here. */
  #wslOf(h: Pick<Helper, 'project' | 'worktree' | 'kind'>): { distro: string; project: string; path: string; key: string } | null {
    if (h.kind === 'subagent') return null; // a subagent record is the distro's own (wsl/subagents.ts)
    const project = wslLoc(h.project);
    if (!project) return null;
    return { distro: project.distro, project: project.linuxPath, path: wslLoc(h.worktree.path)?.linuxPath ?? '', key: h.worktree.key ?? '' };
  }

  /**
   * What the distro's helper reads of a WSL helper's repository (helper/helpers.ts helper.facts), null for a Windows helper or when
   * the distro can't answer now (never taken for "nothing there"). `extra`: the landing's commits to look at.
   */
  async #facts(h: Pick<Helper, 'project' | 'worktree' | 'kind'>, extra: { landed?: string; tipBefore?: string; commits?: number } = {}): Promise<Json | null> {
    const w = this.#wslOf(h);
    if (!w || !h.worktree.branch) return null;
    return await wslHelperFacts(w.distro, {
      ...(w.key ? { key: w.key } : {}),
      project: w.project,
      branch: h.worktree.branch,
      ...(w.path ? { path: w.path } : {}),
      ...(h.worktree.start ? { start: h.worktree.start } : {}),
      ...(h.worktree.base ? { base: h.worktree.base } : {}),
      ...(h.worktree.landOn ? { target: h.worktree.landOn } : {}),
      ...extra,
    });
  }

  /** True when the helper's worktree folder exists (a WSL helper's: asked of the distro; one that can't answer is taken as there). */
  async #copyExists(h: Helper): Promise<boolean> {
    if (!this.#wslOf(h)) return wt.lexists(h.worktree.path);
    const facts = await this.#facts(h);
    return facts ? facts.worktreeExists === true : true;
  }

  /** The files a landing changed: `tipBefore..landed` in the helper's project (a WSL helper's: read in the distro). */
  async #changedFiles(h: Pick<Helper, 'project' | 'worktree' | 'kind'>, tipBefore: string, landed: string): Promise<string[]> {
    if (!this.#wslOf(h)) return await changedFiles(h.project, tipBefore, landed);
    const facts = await this.#facts(h, { tipBefore, landed });
    return Array.isArray(facts?.changed) ? facts.changed.map(String) : [];
  }

  /** Undo / Merge again (undo.ts applyChange); a WSL helper's runs in the distro, under the same repository lock as its landings. */
  async #apply(h: Helper, branch: string, from: string, to: string, message: string, options: ApplyOptions): Promise<Outcome> {
    const w = this.#wslOf(h);
    if (!w) return await applyChange(this.ctx.stateDir, h.project, branch, from, to, message, options);
    return await wslHelperApply(this.#mergeAib(), w.distro, {
      project: w.project,
      branch,
      from,
      to,
      message,
      noStash: !!options.noStash,
      held: options.held ?? [],
      title: options.title ?? '',
    }) as Outcome;
  }

  /** The key one landing at a time per project folder is held under: the same for Windows and WSL helpers and subagents of a folder. */
  #folderKey(folder: string): string {
    return folder.startsWith('wsl://') ? folder.replace(/[\\/]+$/, '').toLowerCase() : folder;
  }

  /** True when the helper's chat is open here; a closed one is landed from its recorded worktree (#landByRecord). */
  async #chatOpen(h: Helper): Promise<boolean> {
    if (!h.chat.live) return false;
    const state = obj(await this.ctx.host.liveState(h.chat.live, 0).catch(() => null));
    return !!state.id && !state.closed;
  }

  /**
   * The merge itself: the tool's answer ({state: merged | conflicts | refused, ...}); posts the merge line when it landed.
   * Bug fix (owner 2026-11-23): `tipBefore` is the tip the landing built on, read UNDER the repository lock and told by the journal,
   * never read before Merge takes the lock (another merge landing in between made Undo take that one back too).
   */
  async #landMerge(h: Helper, held: string[]): Promise<Json> {
    if (h.kind === 'subagent') return await this.#landSubagent(h, held);
    const id = h.id;
    const target = await this.#target(h);
    if (!(await this.#chatOpen(h))) return await this.#landByRecord(h, held, target);
    let lockedTip = '';
    let result: Json;
    const journal = (stage: string, data: Json) => {
      if (typeof data.tipBefore === 'string' && data.tipBefore) lockedTip = data.tipBefore;
      return this.#patchLanding(id, {
        stage: stage as 'stashed' | 'built' | 'moved',
        ...(typeof data.stashSha === 'string' ? { stashSha: data.stashSha, stashName: s(data.stashName), stashFolder: s(data.folder) } : {}),
        ...(typeof data.landed === 'string' ? { landed: data.landed, tipBefore: s(data.tipBefore) } : {}),
      });
    };
    try {
      if (this.#wslOf(h)) { // a WSL helper's chat is open: the distro runs the same merge (helper/merge.ts merge.run with held/builder)
        const chat = await wslMergeChat(this.#mergeAib(), h.chat.live);
        if (!chat) return { state: 'refused', code: 'wsl_unavailable', message: "the helper's chat could not be found in its distro" };
        result = await wslMergeHeld(this.#mergeAib(), chat, h.title, { held, builder: folderParent(h) }, journal);
      } else {
        result = await merge.merge(this.#mergeAib(), h.chat.live, h.title, false, { // fromTool=false: the helper must be idle
          held,
          builder: folderParent(h),
          journal,
        });
      }
    } catch (error) {
      if (error instanceof merge.Refused) {
        if (error.code === 'empty' && h.brief.read_only) return await this.#readOnlyDone(h, target);
        const files = error instanceof merge.TouchedDirty ? error.files : undefined;
        return { state: 'refused', code: error.code, message: error.message, ...(files ? { files } : {}) };
      }
      throw error;
    }
    if (result.state === 'conflicts') {
      return {
        state: 'conflicts',
        files: result.files,
        target,
        message: 'Nothing landed. The helper was asked to resolve the conflicts in its worktree; merge again when it reports.',
      };
    }
    const landed = s(result.tip);
    const commits = Number(result.commits) || 0;
    return await this.#merged(h, target, lockedTip || (await this.#parentOf(h, landed, commits)), landed, commits);
  }

  /** A read-only helper with nothing to land: merged, report only. */
  async #readOnlyDone(h: Helper, target: string): Promise<Json> {
    await this.registry.patch(h.id, { state: 'merged' });
    await this.note(h.id, 'swarm-merge', `Merged “${h.title}” (${chatName(h)}) into ${target} · nothing to land (read-only helper, report only)`);
    return { state: 'merged', commits: 0, files: [], target };
  }

  /** The tip a landing of `commits` commits was built on (the commits are consecutive): only when the journal did not tell it. */
  async #parentOf(h: Helper, landed: string, commits: number): Promise<string> {
    if (!landed) return '';
    if (this.#wslOf(h)) return s((await this.#facts(h, { landed, commits }))?.parentOfLanded);
    return await merge.rev(h.project, `${landed}~${Math.max(1, commits)}`);
  }

  /** The turn end its open chat shows now ('' when closed or unreadable). */
  async #chatTurnEnd(h: Helper): Promise<string> {
    try {
      const listing = obj(await this.ctx.host.liveList());
      const chats = (Array.isArray(listing.connections) ? listing.connections : []).map(obj);
      const chat = chats.find((c) => !c.closed && (c.id === h.chat.live || (h.chat.lasting && lasting(c) === h.chat.lasting)));
      return chat ? s(obj(chat.attention).turnEndedAt) : '';
    } catch {
      return '';
    }
  }

  /** A landing is done: the record (with the helper's branch tip, for the cleanup), the line with Undo, and the tool's answer. */
  async #merged(h: Helper, target: string, tipBefore: string, landed: string, commits: number): Promise<Json> {
    const wsl = this.#wslOf(h);
    const facts = wsl ? await this.#facts(h, { landed, tipBefore }) : null; // a WSL helper: read in the distro
    const branchTip = wsl
      ? (facts?.worktreeExists === true ? s(facts.headTip) : '')
      : h.worktree.path && wt.lexists(h.worktree.path) ? await merge.rev(h.worktree.path, 'HEAD').catch(() => '') : '';
    // A lead keeps its chat for more jobs: its start commit moves to the target as landed now (not only when its chat is idle later),
    // so its next job is measured from what main holds. Only when everything on its branch is in the landing (else the old start stays).
    const turnEnd = h.kind === 'subagent' ? '' : await this.#chatTurnEnd(h);
    const moveStart = !wsl && h.kind !== 'subagent' && h.listed && !!branchTip && !!landed && await merge.isAncestor(h.project, branchTip, landed).catch(() => false);
    await this.registry.update(h.id, (cur) =>
      cur
        ? {
          ...cur,
          state: 'merged',
          merge: { tipBefore, landed, commits, at: this.clock() / 1000, ...(branchTip ? { branchTip } : {}), ...(turnEnd ? { turnEnd } : {}), undo: null, again: null },
          ...(moveStart ? { worktree: { ...cur.worktree, start: landed } } : {}),
        }
        : null
    );
    await this.note(
      h.id,
      'swarm-merge',
      `Merged “${h.title}” (${chatName(h)}) into ${target} · ${commits} commit${commits === 1 ? '' : 's'}`,
      ['swarm-undo'],
    );
    const files = tipBefore && landed
      ? wsl ? (Array.isArray(facts?.changed) ? facts.changed.map(String) : []) : await changedFiles(h.project, tipBefore, landed)
      : [];
    return { state: 'merged', commits, range: [tipBefore, landed], target, files };
  }

  /**
   * "Merge by worktree record" (owner 2026-11-23): the helper's chat is closed, so Merge (which works through the chat) can't run. The
   * helper's work lands from its recorded worktree and branch the way a subagent's does (landSubagentWork: a snapshot of the worktree,
   * its own changes only, the folder's uncommitted-edit check, no stash). Uncommitted work is committed on its branch first; every
   * file lands (scratch and ignored files too: a helper's job is the files it was given). A conflict leaves a clean `-landable`
   * branch of only the helper's changes for the main agent to merge by hand.
   */
  async #landByRecord(h: Helper, held: string[], target: string): Promise<Json> {
    const path = h.worktree.path;
    const wsl = this.#wslOf(h);
    if (!path || (!wsl && !wt.lexists(path))) return { state: 'refused', code: 'gone', message: 'its worktree is gone' };
    let lockedTip = '';
    const onStage = async (stage: string, data: Json) => {
      if (typeof data.tipBefore === 'string' && data.tipBefore) lockedTip = data.tipBefore;
      await this.#patchLanding(h.id, {
        stage: stage as 'built' | 'moved',
        ...(typeof data.landed === 'string' ? { landed: data.landed, tipBefore: s(data.tipBefore) } : {}),
      });
    };
    let out: Json;
    let counted = 0;
    if (wsl) { // the distro lands it by the same steps (helper/helpers.ts helper.land: keep its work, then landSubagentWork)
      if (!wsl.key) return { state: 'refused', code: 'gone', message: 'its worktree is gone' };
      const done = await wslHelperLand(this.#mergeAib(), {
        distro: wsl.distro,
        key: wsl.key,
        id: h.id,
        target,
        parent: h.parent.live,
        title: h.title,
        held,
      }, onStage);
      out = done.outcome;
      counted = done.counted;
    } else {
      await this.#keepWork(h, 'AIB: helper work kept', false);
      out = await landSubagentWork(this.#mergeAib(), {
        scratchDir: this.ctx.stateDir,
        path,
        folder: h.project,
        target,
        branch: h.worktree.branch,
        parent: h.parent.live,
        key: `helper:${h.id}`,
        title: h.title,
        start: h.worktree.start,
        held,
        landKept: null,
        landScratch: true,
      }, onStage);
    }
    const state = s(out.state);
    if (state === 'merged') {
      const landed = s(out.landed);
      if (!wsl) counted = Number((await wt.git(['rev-list', '--count', `${h.worktree.start}..HEAD`], path, { check: false })).stdout.trim()) || 0;
      return await this.#merged(h, target, lockedTip || s(out.tipBefore), landed, Math.max(1, counted));
    }
    if (state === 'empty' || state === 'scratch') {
      if (h.brief.read_only) return await this.#readOnlyDone(h, target);
      return { state: 'refused', code: 'empty', message: `Nothing to merge into ${target}: the helper's work is already there or has no changes` };
    }
    if (state === 'conflicts') {
      const landable = s(out.landable);
      return {
        state: 'conflicts',
        files: out.files,
        target,
        ...(landable ? { landable } : {}),
        message: `Nothing landed: the helper's chat is closed and its work conflicts with ${target}. ` +
          (landable
            ? `Merge the branch ${landable} into ${target} by hand and resolve the conflicts; it holds only the helper's own changes.`
            : `Its work is on branch ${h.worktree.branch}; merge it by hand.`),
      };
    }
    return { state: 'refused', code: s(out.code) || 'refused', message: s(out.message), ...(Array.isArray(out.files) ? { files: out.files } : {}) };
  }


  // ---- the landing queue (build plan 2.2) --------------------------------------------------------------------------------------
  async #patchLanding(id: string, fields: Partial<Landing>): Promise<void> {
    await this.registry.update(id, (cur) => (cur ? { ...cur, landing: { ...(cur.landing ?? newLanding('merge', 'tool', this.clock())), ...fields } } : null));
  }

  /** The job a landing is for: a chat helper's report count, a subagent's finish (the key of the entry with the item and `what`). */
  #jobOf(h: Helper): number {
    return h.kind === 'subagent' ? Math.round(h.sub?.doneAt ?? 0) : h.reports.length;
  }

  /**
   * Queue a landing: the ONE way every trigger (a turn or subagent end, merge_helper, unlanded_work land, the page's Undo and Merge
   * again) asks for one. Idempotent on (item, job, what) (landing_queue.ts enqueueEntry): a second trigger for the same job wakes the
   * entry (files committed since) and, when it is explicit, marks it so; a landing that runs now is left alone. `explicit`: the main
   * agent or the user asked for it (the only way a job that did not end naturally lands).
   */
  async #queue(h: Helper, what: Landing['what'], by: Landing['by'], explicit = false, undoJob = 0): Promise<void> {
    const job = this.#jobOf(h);
    await this.registry.update(h.id, (cur) => {
      if (!cur) return null;
      const now = cur.landing;
      if (now && now.stage === 'queued' && now.what === what && (now.job ?? 0) === job) {
        return { ...cur, landing: { ...now, waitsFor: '', by, explicit: !!now.explicit || explicit, ...(explicit ? { tryAt: 0 } : {}) } };
      }
      const next = enqueueEntry(now, { ...newLanding(what, by, this.clock(), job, explicit), ...(undoJob ? { undoJob } : {}) });
      return next ? { ...cur, landing: next } : cur;
    });
  }

  /**
   * One look at a queued landing from the poll: the 10-minute line, then (unless it waits for the user's files) one try to hold the
   * parent's landing lock. A parent that is not idle refuses the lock and nothing happens: it is tried again at the next poll.
   */
  async #landingStep(h: Helper, parentId: string): Promise<void> {
    const L = h.landing;
    if (!L || L.stage !== 'queued') return;
    const nowS = this.clock() / 1000;
    // the deadline counts only while the entry is queued (design 2.3, R11): a job that ended naturally and was not landed in 5 minutes
    // is not-landed. AIB goes on trying every minute (transient reasons pass); the main agent is told once per reason.
    const judged = deadlineDue(L, nowS);
    if (judged) await this.#notLanded(h, parentId);
    const now = this.registry.get(h.id)?.landing;
    if (!now || now.stage !== 'queued') return;
    if (!judged && !retryDue(now, nowS)) return;
    // waiting for the user's files: never posted; Activity shows "Waiting to land: <reason>" and it lands as soon as it can
    if (now.waitsFor) {
      // the user's files may be committed by now: try again now and then, not only when the parent's turn ends (never wait forever)
      if (h.kind !== 'subagent' || now.waitsFor !== 'touched-dirty' || nowS - (now.retriedAt ?? now.queuedAt) <= LANDING_DIRTY_RETRY_S) return;
      await this.#patchLanding(h.id, { waitsFor: '', retriedAt: nowS }); // the files may be committed by now: tried right away
    }
    if (h.kind === 'subagent') { // a subagent continued in a later turn runs again: it lands at its next end
      const rec = readSubagents(this.ctx.stateDir)[h.sub?.record ?? ''];
      if (rec && rec.state !== 'done' && rec.state !== 'stopped') return;
      // P3: queued as done, then the stream said it was killed (TaskStop; its SubagentStop came first): stopped, never landed by
      // itself. A merge_helper after the stop queues it again later than the stop, and lands it (explicit).
      if (rec && rec.state === 'stopped' && (rec.stoppedAt ?? 0) >= now.queuedAt && !now.explicit) {
        await this.registry.update(h.id, (cur) => (cur ? { ...cur, landing: null, state: 'stopped', reason: rec.stoppedWhy ?? '' } : null));
        await this.#toldStopped(h.id, h.title, rec, parentId);
        return;
      }
      // its turn ended but its own tests (a background run, a Monitor) still run: it lands when it is quiet, without taking the parent's lock
      const own = rec && !rec.wsl ? ownWorkReason(rec) : '';
      if (own) {
        if (now.lastRefusal !== own) {
          log.info('swarm: landing of subagent %s waits: %s', h.id, own);
          await this.#patchLanding(h.id, { lastRefusal: own });
        }
        return;
      }
    }
    await this.#runLanding(h, parentId);
  }

  /** The deadline passed with the entry still queued: not-landed. The root is woken once per reason; work_list has it from now on. */
  async #notLanded(h: Helper, parentId: string): Promise<void> {
    const L = h.landing!;
    const why = L.lastRefusal || (L.waitsFor === 'touched-dirty' ? 'it changes files you have uncommitted' : L.waitsFor) || 'its turn to land has not come';
    const nowS = this.clock() / 1000;
    await this.#patchLanding(h.id, { notLandedAt: nowS, tryAt: nowS });
    // wording follows the state (lifecycle/state.ts): the user's uncommitted files are "not landed" (only a person can clear them); every
    // other reason can pass, so the item is still waiting to land and AIB keeps trying
    const passes = L.waitsFor !== 'touched-dirty';
    log.info('swarm: %s %s did not land within %d s (%s)', h.kind === 'subagent' ? 'subagent' : 'helper', h.id, LAND_DEADLINE_S, why);
    await this.note(
      h.id,
      'swarm-merge',
      passes
        ? `“${h.title}” is still waiting to land after ${LAND_DEADLINE_S / 60} minutes: ${lower(why)}. AIB keeps trying.`
        : `“${h.title}” did not land within ${LAND_DEADLINE_S / 60} minutes: ${lower(why)}. AIB keeps trying.`,
    );
    const fresh = this.registry.get(h.id) ?? h;
    await this.#tellOnce(
      fresh,
      parentId,
      'notlanded',
      `notlanded:${why}`,
      `${label(fresh)[0].toUpperCase()}${label(fresh).slice(1)} ${passes ? 'is still waiting to land after' : 'did not land within'} ${LAND_DEADLINE_S / 60} minutes: ${lower(why)}. ` +
        `AIB keeps trying every minute${passes ? '; it lands by itself when the reason passes' : ' while the reason can pass'}. Land it now, merge it by hand, or discard it: call ${toolRef(parentId, 'unlanded_work')} with work "${h.id}" and action land, diff or discard (discard needs a reason).`,
    );
    this.#recordHandoff(h.id, { id: parentId }, 'notlanded', 0, fresh); // work_list lists it (the ledger writes once)
  }

  /**
   * A subagent's landing could not take the parent's lock (the chat works, has messages queued, or a subagent that works in the folder
   * runs). It stays queued and is tried at every poll; the reason is kept (Activity says "Waiting to land: <reason>", and the log has it),
   * and once it has waited LANDING_BUSY_WAKE_S the parent is woken with a plain line, again every LANDING_REMIND_S.
   */
  async #landingBusy(h: Helper, _parentId: string, why: string): Promise<void> {
    const L = this.registry.get(h.id)?.landing;
    if (!L || L.stage !== 'queued') return;
    const reason = why || 'the chat is busy';
    // every try counts (a retry on every poll, 2 s); the log has the first of each reason and then one line a minute
    const nowS = this.clock() / 1000;
    const tries = (L.tries ?? 0) + 1;
    if (L.lastRefusal !== reason || nowS - (L.triedAt ?? L.queuedAt) >= LANDING_TRY_LOG_S) {
      log.info('swarm: landing of %s waits: %s (try %d, queued %d s ago)', h.id, reason, tries, Math.round(nowS - L.queuedAt));
      await this.#patchLanding(h.id, { lastRefusal: reason, tries, triedAt: nowS, tryAt: nowS });
    } else await this.registry.update(h.id, (cur) => (cur?.landing ? { ...cur, landing: { ...cur.landing, tries, tryAt: nowS } } : cur));
    // never posted to the chat (owner 2026-11-24): the main agent has nothing to do; Activity shows "Waiting to land: <reason>"
  }

  /** The parent is woken for a refusal once per distinct reason (`key`): a retry that refuses the same way says nothing new. */
  async #tellOnce(h: Helper, parentId: string, kind: string, key: string, text: string): Promise<void> {
    if (this.registry.get(h.id)?.landing?.told === key) return;
    await this.#patchLanding(h.id, { told: key });
    await this.#wakeParent(h, parentId, kind, text);
  }

  /** The folder a landing changes: where the item lands (a subagent's parent folder, a helper's project). */
  #targetFolder(h: Helper): string {
    return h.sub?.folder || h.project;
  }

  /**
   * One landing, from the queue: take the target (one landing per folder, Windows and WSL alike), lock every open chat that works in it
   * and the item's own chat (R6; each chat's own gate, landing_gate.ts, decides), land, let go, then tell the root. null when the
   * gate said wait (the entry stays queued, the reason is kept). A parent that is closed does not hold it back (design 3.2): a target
   * with no open chat lands, and the outcome reaches the root when it opens.
   */
  async #runLanding(h: Helper, parentId: string): Promise<Json | null> {
    const L = h.landing!;
    const lockId = newLockId();
    const folder = this.#targetFolder(h);
    const who = `swarm:${h.id}`;
    // a landing of this target that was cut off (its journal is not finished) goes first: recovery before any other landing there
    const key = this.#folderKey(folder);
    const recovering = this.registry.all().find((o) => o.id !== h.id && o.landing && o.landing.stage !== 'queued' && !this.#working.has(o.id) && this.#folderKey(this.#targetFolder(o)) === key);
    if (recovering) {
      await this.#landingBusy(h, parentId, 'a landing in this folder is being finished after a restart').catch((e) => log.exception(e, 'Telling a waiting landing failed'));
      return null;
    }
    const holder = targetLocks.acquire(folder, who);
    if (holder) {
      await this.#landingBusy(h, parentId, 'another landing is running in this folder').catch((e) => log.exception(e, 'Telling a waiting landing failed'));
      return null;
    }
    const ids = [...new Set([
      ...(parentId ? [parentId] : []),
      ...(await folderChats(this.ctx.host, folder)).map((c) => c.id),
      ...(h.kind !== 'subagent' && h.chat.live ? [h.chat.live] : []), // its own chat too: a message waits for the landing
    ])];
    const got = await lockChats(this.#mergeAib(), ids, h.title, who, lockId, !!L.explicit);
    if (!got.held) {
      targetLocks.release(folder, who);
      await this.#landingBusy(h, parentId, got.busy[1]).catch((e) => log.exception(e, 'Telling a waiting landing failed'));
      return null;
    }
    this.#working.add(h.id);
    let out: Json;
    try {
      await this.#patchLanding(h.id, { stage: 'landing', lockId });
      try {
        out = L.what === 'merge' ? await this.#landMerge(h, ids) : await this.#applyUndo(h, L.what, ids, L.undoJob ?? 0);
      } catch (error) {
        log.exception(error, 'Landing helper %s failed', h.id);
        out = { state: 'refused', code: 'failed', message: error instanceof Error ? error.message : String(error) };
      }
    } finally {
      await got.held.release();
      this.#working.delete(h.id);
      targetLocks.release(folder, who);
    }
    await this.#afterLanding(h.id, L.what, out, parentId);
    await this.#cleanup(h.id);
    return out;
  }

  /** What a landing did, told: the queue entry cleared or kept, the line in the chat, and the parent's next-prompt line (2.5, 2.6). */
  async #afterLanding(id: string, what: Landing['what'], out: Json, parentId: string): Promise<void> {
    const h = this.registry.get(id);
    if (!h) return;
    if (h.kind === 'subagent' && what === 'merge') return await this.#afterSubagent(h, out, parentId);
    const name = label(h);
    const files = Array.isArray(out.files) ? out.files.map(String) : [];
    const state = s(out.state);
    const context = (line: string) => this.ctx.host.liveCall('prompt-context', { id: parentId, line }).catch(() => [500, null]);
    const clear = () => this.registry.update(id, (cur) => (cur ? { ...cur, landing: null } : null));
    if (state === 'merged' || state === 'undone') {
      await clear();
      if (what === 'merge') { // told through the steer lane, in one line with the other builders that landed (#landedTell)
        if (!folderParent(h)) return; // a copy parent's helper landed in the project, not in the parent's own copy: the merge line is the news
        this.#landedTell(h, parentId, `helper ${name}`, files, s(out.target) || h.worktree.landOn || 'the folder branch');
        return;
      }
      if (!folderParent(h)) return; // a copy parent's own folder did not change
      const did = what === 'undo' ? `the merge of helper ${name} was undone` : `helper ${name} was merged again`;
      await context(`While you were idle, ${did} in this folder (files: ${shown(files) || 'none'}). Re-read those files before editing them.`);
      return;
    }
    if (state === 'dirty' || out.code === 'touched_dirty') {
      await this.#patchLanding(id, { stage: 'queued', lockId: '', waitsFor: 'touched-dirty', lastRefusal: 'touched-dirty' });
      const verb = what === 'merge' ? 'land' : what === 'undo' ? 'undo' : 'merge again';
      await this.note(id, 'swarm-merge', `Didn't ${verb} “${h.title}”: it changes files with uncommitted edits (${shown(files.map(baseName))}).`);
      if (what === 'merge') {
        await context(
          `Helper ${name} changes files you have uncommitted (${shown(files)}). Commit them or set them aside, then call merge_helper again.`,
        );
      }
      return;
    }
    if (state === 'refused' && out.code === 'stale_lock') { // git's lock file is left over: only a person (the main agent) can clear it
      await this.#patchLanding(id, { stage: 'queued', lockId: '', lastRefusal: s(out.message) });
      await this.#tellOnce(h, parentId, 'stale', 'stale-lock', `Helper ${name} did not land yet: ${lower(s(out.message))}. Delete that file, and AIB lands it by itself.`);
      return;
    }
    if (state === 'refused' && RETRY_CODES.has(s(out.code))) {
      // waiting, not a failure: no chat line (owner 2026-11-25); Activity shows "Waiting to land: <reason>" and AIB tries again
      const tries = (h.landing?.tries ?? 0) + 1;
      await this.#patchLanding(id, { stage: 'queued', lockId: '', tries, lastRefusal: s(out.message) });
      return;
    }
    await clear(); // done for good: conflicts (the helper was asked), can't undo cleanly, or a refusal that a retry won't change
    if (state === 'conflicts') {
      if (await this.#conflictRepeats(h, out, !!h.landing?.explicit)) return; // the same conflict on the same target tip: said once
      const line = `Helper ${name} didn't land: it conflicts with ${s(out.target) || 'the folder branch'} in ${shown(files)}. ` +
        'The helper was asked to resolve them; call merge_helper again after its next report.';
      await this.note(id, 'swarm-merge', `Didn't land “${h.title}”: it conflicts in ${shown(files.map(baseName))}. The helper was asked to resolve it.`);
      await context(line);
    } else if (state === 'refused') {
      await this.note(id, 'swarm-merge', `Couldn't land “${h.title}”: ${lower(s(out.message))}.`);
      if (what === 'merge') await context(`Helper ${name} did not land: ${lower(s(out.message))}.`);
    }
  }

  /**
   * SF 3: a landing found mid-stage that nothing in this process runs (the web process died during it). The lock is let go; a landing
   * whose branch already moved is finished, any other is rolled back: a folder chat's helper goes back in the queue (nothing was
   * stashed, and the fast-forward is all or nothing), a copy parent's stash is put back (or, if that clashes, named in the chat).
   */
  async #recover(h: Helper, parentLive: string): Promise<void> {
    const L = h.landing!;
    this.#working.add(h.id);
    try {
      // design 3.4: the distro went away mid-landing. The entry stays `landing` (never retried in the middle); when the distro is back its
      // journal is recovered first, in the distro, before any other landing to that target.
      if (this.#wslOf(h) && !(await this.#facts(h, { landed: L.landed, tipBefore: L.tipBefore }))) {
        if (!L.wslLost) {
          log.info('swarm: WSL went away during the landing of %s; its journal is recovered when the distro is back', h.id);
          await this.#patchLanding(h.id, { wslLost: true, lastRefusal: 'WSL went away mid-landing' });
        }
        return;
      }
      if (L.lockId && parentLive) await this.ctx.host.liveCall('landing-release', { id: parentLive, lock: L.lockId }).catch(() => {});
      if (L.stashSha && L.stashFolder) await this.#putBackStash(h, L);
      const target = await this.#target(h).catch(() => '');
      // a WSL helper's repository is read in the distro (helper.facts); the rest is the same
      const wslFacts = this.#wslOf(h) && L.what === 'merge' && L.landed ? await this.#facts(h, { landed: L.landed, tipBefore: L.tipBefore }) : null;
      const tip = this.#wslOf(h) ? s(wslFacts?.targetTip) : target ? await merge.rev(h.project, `refs/heads/${target}`) : '';
      const landed = L.what === 'merge' && L.landed && tip &&
        (this.#wslOf(h) ? wslFacts?.landedInTarget === true : await merge.isAncestor(h.project, L.landed, tip));
      if (landed) {
        const commits = this.#wslOf(h)
          ? Number(wslFacts?.commitsBetween) || 1
          : Number((await wt.git(['rev-list', '--count', `${L.tipBefore}..${L.landed}`], h.project, { check: false })).stdout.trim()) || 1;
        await this.registry.update(h.id, (cur) =>
          cur
            ? { ...cur, state: 'merged', landing: null, merge: { tipBefore: L.tipBefore, landed: L.landed, commits, at: this.clock() / 1000, undo: null, again: null } }
            : null
        );
        const files = await this.#changedFiles(h, L.tipBefore, L.landed);
        await this.note(
          h.id,
          'swarm-merge',
          h.kind === 'subagent'
            ? `Merged subagent “${h.title}” into ${target} · ${files.length} file${files.length === 1 ? '' : 's'} · finished after a restart`
            : `Merged “${h.title}” (${chatName(h)}) into ${target} · ${commits} commit${commits === 1 ? '' : 's'} · finished after a restart`,
          ['swarm-undo'],
        );
        if (folderParent(h) && parentLive) this.#landedTell(h, parentLive, h.kind === 'subagent' ? label(h) : `helper ${label(h)}`, files, target);
        if (h.kind === 'subagent') await this.#release(h);
        return;
      }
      if (folderParent(h)) {
        await this.#patchLanding(h.id, { stage: 'queued', lockId: '', stashSha: '', landed: '', tipBefore: '' }); // tried again when idle
      } else {
        await this.registry.update(h.id, (cur) => (cur ? { ...cur, landing: null } : null));
        await this.note(h.id, 'swarm-merge', `Merging “${h.title}” was cut off when AIB stopped; nothing landed. Merge it again.`);
      }
    } finally {
      this.#working.delete(h.id);
    }
  }

  async #putBackStash(h: Helper, L: Landing): Promise<void> {
    if (this.#wslOf(h)) { // the stash is in the distro's repository: named to the owner, never touched from here (nothing is lost)
      await this.note(
        h.id,
        'swarm-merge',
        `AIB stopped while landing “${h.title}”. Your uncommitted edits were set aside in the stash “${L.stashName}” (${L.stashSha.slice(0, 8)}) ` +
          `in ${L.stashFolder}; run git stash apply ${L.stashSha.slice(0, 8)} there to get them back.`,
      );
      await this.#patchLanding(h.id, { stashSha: '', stashName: '', stashFolder: '' });
      return;
    }
    const listed = (await wt.git(['stash', 'list', '--format=%H %gd'], L.stashFolder, { check: false })).stdout.split(/\r?\n/);
    const entry = listed.map((line) => line.split(' ')).find(([sha]) => sha === L.stashSha);
    if (!entry) return; // put back before the stop
    const back = await wt.git(['stash', 'apply', '--index', L.stashSha], L.stashFolder, { check: false });
    if (back.returncode === 0) {
      await wt.git(['stash', 'drop', entry[1]], L.stashFolder, { check: false });
      await this.note(h.id, 'swarm-merge', `AIB stopped while landing “${h.title}”. Your uncommitted edits were set aside then and are back now.`);
    } else {
      await this.note(
        h.id,
        'swarm-merge',
        `AIB stopped while landing “${h.title}”. Your uncommitted edits are kept in the stash “${L.stashName}” (${L.stashSha.slice(0, 8)}); nothing was lost.`,
      );
    }
    await this.#patchLanding(h.id, { stashSha: '', stashName: '', stashFolder: '' });
  }

  #mergeAib(): merge.MergeHost {
    return merge.liveMergeAib(this.ctx.stateDir, this.ctx.host);
  }

  // ---- the page's Undo and Merge again (page token only; never the agent's key: review break 14) -------------------------------
  async undo(id: unknown, job?: unknown): Promise<Reply> {
    const h = typeof id === 'string' ? this.registry.get(id) : null;
    const n = this.#pastJob(h, job);
    const m = !h ? null : n ? h.jobs?.[n - 1]?.merge : h.merge;
    if (!h || !m) return [404, { error: 'That helper has no merge to undo' }];
    if (m.undo && !m.again) return [409, { error: 'Already undone' }];
    return await this.#pageAction(h, 'undo', n);
  }

  async mergeAgain(id: unknown, job?: unknown): Promise<Reply> {
    const h = typeof id === 'string' ? this.registry.get(id) : null;
    const n = this.#pastJob(h, job);
    const m = !h ? null : n ? h.jobs?.[n - 1]?.merge : h.merge;
    if (!h || !m?.undo) return [404, { error: 'That helper has no undone merge' }];
    return await this.#pageAction(h, 'again', n);
  }

  /** The earlier job (1-based, in `jobs`) a request names; 0 for the latest job (no `job`, or the latest one's number). */
  #pastJob(h: Helper | null, job: unknown): number {
    const n = typeof job === 'number' && Number.isInteger(job) ? job : 0;
    return h && n >= 1 && n <= (h.jobs?.length ?? 0) ? n : 0;
  }

  /**
   * Undo / Merge again from the page. A folder chat's helper (build plan 2.2, MF 8): at once when the parent is idle, else queued
   * until it is (the button says so); never a stash. A copy parent's: at once, as before, but it waits for any chat that works in
   * the project folder (2.3).
   */
  async #pageAction(h: Helper, what: 'undo' | 'again', undoJob = 0): Promise<Reply> {
    await this.#queue(h, what, 'page', true, undoJob);
    const fresh = this.registry.get(h.id)!;
    if (fresh.landing?.stage !== 'queued' || fresh.landing.what !== what || (fresh.landing.undoJob ?? 0) !== undoJob) return [409, { error: 'Another landing of this helper runs now' }];
    const out = await this.#runLanding(fresh, fresh.parent.live);
    if (!out) return [200, { state: 'queued', message: 'Waits for this chat to pause' }];
    const state = s(out.state);
    if (state === 'refused') return [409, { error: s(out.message), code: s(out.code) }];
    return [200, out];
  }

  /** Undo or Merge again itself: {state: undone | merged | cannot_undo | cannot_merge | dirty | refused, ...}; posts its line. */
  async #applyUndo(h: Helper, what: 'undo' | 'again', held: string[], job = 0): Promise<Json> {
    const jm = job ? h.jobs?.[job - 1]?.merge : undefined; // an earlier job's own result: Undo of job N reverts only job N
    const cm = jm ?? h.merge;
    const own = !jm; // the latest job: the helper's state follows it
    const save = async (next: NonNullable<Helper['merge']>, state?: Helper['state']): Promise<void> => {
      if (own) await this.registry.patch(h.id, { ...(state ? { state } : {}), merge: next });
      else await this.registry.update(h.id, (cur) => (cur ? { ...cur, jobs: (cur.jobs ?? []).map((x) => (x.n === job ? { ...x, merge: next } : x)) } : null));
    };
    if (!cm) return { state: 'refused', code: 'gone', message: 'That helper has no merge' };
    const target = await this.#target(h);
    const options = { noStash: folderParent(h), host: this.#mergeAib(), held, title: h.title };
    if (what === 'undo') {
      if (cm.undo && !cm.again) return { state: 'refused', code: 'done', message: 'Already undone' };
      const done = await this.#apply(
        h,
        target,
        cm.again ? cm.again.commit : cm.landed,
        cm.again ? `${cm.again.commit}^` : cm.tipBefore,
        `AIB: undo the merge of ${h.kind === 'subagent' ? '' : 'helper '}${label(h)}`,
        options,
      );
      if (done.state === 'conflicts') {
        const files = done.files.length ? done.files : await this.#changedFiles(h, cm.tipBefore, cm.landed);
        await this.note(
          h.id,
          'swarm-undo',
          `Can't undo “${h.title}” cleanly: later changes touch the same lines (${files.slice(0, 6).join(', ')}). Nothing changed.`,
        );
        return { state: 'cannot_undo', files };
      }
      if (done.state === 'refused') return { state: 'refused', code: done.code ?? 'refused', message: done.message };
      if (done.state === 'dirty') return { state: 'dirty', files: done.files };
      // a helper whose worktree and branch were cleaned up after the merge has nothing left to merge again by merge_helper: Merge again
      // (the button) still re-applies the commit, so it is not counted as a running or waiting helper
      const cleaned = h.kind !== 'subagent' && !!h.cleanedAt;
      await save({ ...cm, undo: { revert: done.commit, at: this.clock() / 1000 }, again: null }, own ? (cleaned ? 'discarded' : 'done') : undefined);
      await this.note(
        h.id,
        'swarm-undo',
        `Undid the merge of ${label(h)} · ${target} is back to before it` +
          (h.kind === 'subagent' ? '' : cleaned ? ` · the helper's copy was already cleaned up` : ` · the helper's branch is kept`) +
          (done.kept ? ` · your edits clash with it and are kept in a stash` : ''),
        ['swarm-merge-again'],
      );
      return { state: 'undone', commit: done.commit, files: done.files };
    }
    if (!cm.undo) return { state: 'refused', code: 'done', message: 'That helper has no undone merge' };
    const revert = cm.undo.revert;
    const done = await this.#apply(h, target, revert, `${revert}^`, `AIB: merge ${h.kind === 'subagent' ? label(h) : `helper “${h.title}”`} again`, options);
    if (done.state === 'conflicts') {
      // Bug fix (owner 2026-11-23): this used to say nothing and the button stayed disabled. A line in the chat, the main agent woken the
      // way a failed landing wakes it, and the page (chat.js) re-enables the button.
      const files = done.files;
      const n = files.length;
      await this.note(
        h.id,
        'swarm-merge',
        `Couldn't merge ${label(h)} again: conflict in ${n} file${n === 1 ? '' : 's'} (${shown(files, 3)}). Nothing changed. ` +
          `Later changes to ${target} touch the same lines.`,
      );
      const own = h.worktree.branch ? `its branch ${h.worktree.branch} (${cm.landed ? `merged as ${cm.landed.slice(0, 8)}` : 'merged earlier'})` : 'its merged commit';
      await this.#wakeParent(
        h,
        held[0] || h.parent.live,
        'again-conflict',
        `The user asked to merge ${label(h)} again after undoing it, but it conflicts with ${target} in ${shown(files)}. Nothing changed ` +
          `and AIB does not retry it. If the user wants that work back, re-apply ${own} onto ${target} by hand, resolving the conflicts ` +
          'so both sides keep what they intended. Tell the user.',
      );
      return { state: 'cannot_merge', files };
    }
    if (done.state === 'refused') return { state: 'refused', code: done.code ?? 'refused', message: done.message };
    if (done.state === 'dirty') return { state: 'dirty', files: done.files };
    await save({ ...cm, undo: null, again: { commit: done.commit, at: this.clock() / 1000 } }, own ? 'merged' : undefined);
    await this.note(h.id, 'swarm-merge', `Merged ${label(h)} into ${target} again`, ['swarm-undo']);
    return { state: 'merged', commit: done.commit, files: done.files };
  }

  // ---- subagent landings (subagent worktrees P2) -----------------------------------------------------------------------------
  /**
   * AIB's subagent records (subagent-worktrees.json, its file: this side only reads it) joined to the landing queue. An ended
   * record (done: its SubagentStop came; stopped: the user stopped the turn, the main agent stopped it, its Agent call failed) of an
   * open parent gets one entry here, keyed by the record's id, the first time it is seen: a done one queued to land (it lands when the
   * parent is idle, under its landing lock), a stopped one only told (never landed by itself). Runs at every poll, so at start too,
   * and it is idempotent. A landing refused for touched-dirty files is tried again at the parent's next turn end (design 3.5).
   */
  async #reconcileSubagents(subs: SubagentRecord[], chats: Json[], byLasting: Map<string, Json>, takingOver = false): Promise<void> {
    this.#landedBudget = 6;
    for (const rec of subs) {
      const gone = this.registry.get(rec.id);
      if (gone?.state === 'discarded') { // discarded by the main agent, its copy not removed yet (the agent host was busy): again
        await this.#release(gone);
        continue;
      }
      let parent = chats.find((c) => c.id === rec.chat) ?? (rec.lasting ? byLasting.get(rec.lasting) : undefined);
      // design 3.2: a closed parent never holds a landing back (a target with no open chat lands; the root hears of it when it opens).
      // Not while AIB takes chats over from the keeper: such a chat is not listed yet but may be working.
      if (!parent && !takingOver && rec.state === 'done' && !rec.userHook) parent = { id: '', attention: {} };
      if (!parent) { // its chat is not open here: it waits (keeper-held chats are listed once taken over); one with no changes goes
        await this.#dropEmptyOrphan(rec).catch((error) => log.exception(error, 'Removing empty subagent %s failed', rec.id));
        const own = this.registry.get(rec.id);
        if (!own ? rec.state === 'stopped' : !own.landing && (own.state === 'failed' || own.state === 'stopped') && !own.sub?.kept?.length) {
          await this.#dropLanded(rec, own ?? undefined);
        }
        continue;
      }
      const ended = s(obj(parent.attention).turnEndedAt);
      const h = this.registry.get(rec.id);
      if (h) {
        if (h.landing?.waitsFor === 'touched-dirty' && h.landing.stage === 'queued' && ended && ended !== h.sub?.turn) {
          await this.registry.update(h.id, (cur) =>
            cur?.landing ? { ...cur, landing: { ...cur.landing, waitsFor: '' }, sub: { ...cur.sub!, turn: ended } } : cur
          );
        }
        // resumed (SendMessage) and finished again in the same worktree: its new commits land like the first finish's (the entry is
        // reset to a fresh queued landing; the landing itself skips what is in the target already)
        if (await this.#resumedAgain(rec, h)) continue;
        // its record's call was fixed after the entry was made (parallel Agent calls: subagents/service.ts swapCalls): its own name
        const title = titleOf(rec);
        if (h.title !== title && h.state !== 'merged' && (!h.landing || h.landing.stage === 'queued')) await this.registry.patch(h.id, { title });
        // landed, but its worktree could not go then (the agent host was busy or restarting): again now. Not while it keeps scratch files.
        if (h.state === 'merged' && !h.landing && (rec.state === 'done' || rec.state === 'stopped') && !h.sub?.kept?.length) await this.#release(h);
        // ended without a landing record, yet its work is in the target (landed by hand, or squashed): its worktree goes like any landed one's
        if (!h.landing && (h.state === 'failed' || h.state === 'stopped') && !h.sub?.kept?.length) await this.#dropLanded(rec, h);
        // files it left that AIB did not land: kept KEPT_DAYS (the parent was told the date), then its worktree goes
        if (h.sub?.kept?.length && !h.landing && (this.clock() / 1000 - (h.sub.keptAt ?? h.createdAt)) > KEPT_DAYS * 86400) {
          log.info('swarm: subagent %s kept files for %d days; removing its worktree', h.id, KEPT_DAYS);
          await this.registry.update(h.id, (cur) => (cur ? { ...cur, sub: { ...cur.sub!, kept: [] } } : null));
          await this.#release(h);
        }
        continue;
      }
      if (rec.state !== 'done' && rec.state !== 'stopped') continue;
      // a user-hook worktree is judged once its parent is idle: its PostToolUse hook (which makes it done) runs before the parent's
      // ACP stream reports the Agent call's end (acpSeen), so judging it on first sight refused every one (P3)
      if (rec.userHook && rec.state === 'done' && rec.adopted?.verified && !rec.acpSeen && obj(parent.attention).state !== 'idle') continue;
      try {
        await this.#adoptSubagent(rec, parent, ended);
      } catch (error) {
        log.exception(error, 'Taking up subagent %s for landing failed', rec.id);
      }
    }
  }

  /**
   * A subagent that ended unmerged (its landing refused, or it was stopped) whose work is nevertheless in the target: the main agent
   * cherry-picked it, or AIB landed it squashed and the record was lost (owner 2026-11-24: 80 such builders sat under "Left over").
   * Decided by content (worktrees/landed.ts), and only for a clean worktree: edits of its own are never judged. It then counts as
   * landed and goes through the normal release (worktree, branch and record). At most a few checks per poll, each worktree every SWEEP_MS.
   */
  async #dropLanded(rec: SubagentRecord, h0: Helper | undefined): Promise<void> {
    const h = h0 ?? ({ id: rec.id, title: titleOf(rec), sub: { record: rec.id } } as unknown as Helper);
    if ((rec.state !== 'done' && rec.state !== 'stopped') || rec.userHook || rec.wsl || !rec.branch || !rec.path) return;
    const now = this.clock() / 1000;
    if (now - (this.#landedAt.get(rec.id) ?? 0) < SWEEP_MS / 1000 * 10 || this.#working.has(rec.id)) return;
    if (this.#landedBudget <= 0) return;
    this.#landedBudget--;
    this.#landedAt.set(rec.id, now);
    const folder = rec.project || rec.folder;
    if (!folder || !wt.lexists(folder) || !wt.lexists(rec.path)) return;
    try {
      const target = await wt.mainBranch(folder, '');
      if (!target) return;
      const verdict = await branchLanded(folder, rec.branch, target, { title: h.title });
      if (!verdict.landed || (await merge.porcelainPaths(rec.path)).size) return;
      log.info('swarm: subagent %s (%s) ended unmerged but its work is in %s (%s); removing its worktree', h.id, rec.branch, target, verdict.why);
      if (h0) await this.registry.update(h.id, (cur) => (cur ? { ...cur, landing: null, state: 'merged', sub: { ...cur.sub!, empty: true, files: 0 } } : null));
      await this.#release(h);
    } catch (error) {
      log.exception(error, 'Checking whether subagent %s landed failed', h.id);
    }
  }

  /**
   * A finished subagent whose parent is not open here (closed, or a leftover from before an update) and that changed nothing: nothing
   * would ever land, so its worktree, branch and record go without waiting for the parent (nothing in the parent's folder changes, so
   * no landing lock is needed). Only one that finished ORPHAN_EMPTY_S ago (a keeper-held parent may still continue it while AIB is
   * away), AIB's own worktree (never the user's hook's), and only when git says it is exactly its snapshot S, untracked files included.
   */
  async #dropEmptyOrphan(rec: SubagentRecord): Promise<void> {
    if (rec.state !== 'done' || rec.userHook || !rec.snapshot || !rec.branch) return;
    if (this.clock() / 1000 - (rec.doneAt ?? rec.createdAt) < ORPHAN_EMPTY_S) return;
    const h = this.registry.get(rec.id);
    if (h && (this.#working.has(rec.id) || (h.landing && h.landing.stage !== 'queued'))) return;
    if (!(await subagentUnchanged(rec))) return;
    log.info('swarm: subagent %s (%s) finished with no changes and its chat is not open; removing its worktree', rec.id, rec.branch);
    if (h) {
      await this.registry.update(rec.id, (cur) => (cur ? { ...cur, landing: null, state: 'merged', sub: { ...cur.sub!, empty: true, files: 0 } } : null));
    }
    await this.#release(h ?? ({ id: rec.id, sub: { record: rec.id } } as unknown as Helper));
  }

  /** A done record that finished again after this entry took it up (it was resumed): a new landing, queued the way the first one was. */
  async #resumedAgain(rec: SubagentRecord, h: Helper): Promise<boolean> {
    if (h.landing || this.#working.has(h.id) || rec.state !== 'done' || rec.userHook || !rec.doneAt) return false;
    // an entry made before sub.doneAt existed: only a record that was continued since can be a second finish
    if (h.sub?.doneAt === undefined ? !rec.continuedAt : rec.doneAt <= h.sub.doneAt) return false;
    if (h.sub?.doneAt === undefined && h.state !== 'merged' && h.state !== 'failed' && h.state !== 'stopped') return false;
    if (h.state === 'done') return false;
    log.info('swarm: subagent %s finished again after being resumed; landing its new work', h.id);
    await this.registry.update(h.id, (cur) => {
      if (!cur) return null;
      // the first finish's merge stays as job 1 with its own Undo (a lead helper's jobs[]; the second finish never overwrites it)
      const jobs = cur.merge ? [...(cur.jobs ?? []), { n: (cur.jobs?.length ?? 0) + 1, merge: cur.merge, start: cur.merge.tipBefore }] : cur.jobs;
      return {
        ...cur,
        state: 'done',
        reason: '',
        landing: newLanding('merge', 'tool', this.clock(), Math.round(rec.doneAt ?? 0)),
        merge: null,
        ...(jobs ? { jobs } : {}),
        sub: { ...cur.sub!, doneAt: rec.doneAt, kept: [], empty: false, landScratch: false },
      };
    });
    return true;
  }

  async #adoptSubagent(rec: SubagentRecord, parent: Json, ended: string): Promise<void> {
    const title = titleOf(rec);
    const userHook = !!rec.userHook;
    const path = userHook ? rec.adopted?.path ?? '' : rec.path;
    const folder = rec.folder;
    // a WSL record's folder is a ref: its distro says which branch it is on (wsl/subagents.ts; throws when it can't answer: tried again)
    const branch = rec.wsl ? await wslFolderBranch(rec) : pyStr((await wt.git(['symbolic-ref', '--short', '-q', 'HEAD'], folder, { check: false })).stdout).trim();
    // a user-hook worktree started at the folder's HEAD (Claude Code's own worktrees have no uncommitted edits: P0): its branch point
    let start = rec.snapshot;
    if (userHook && path && rec.state === 'done') {
      start = pyStr((await wt.git(['merge-base', 'HEAD', pyStr((await wt.git(['rev-parse', 'HEAD'], path, { check: false })).stdout).trim()], folder, {
        check: false,
      })).stdout).trim();
    }
    const fresh: Helper = {
      id: rec.id,
      kind: 'subagent',
      sub: { record: rec.id, agentType: rec.agentType, folder, userHook, turn: ended, ...(rec.doneAt ? { doneAt: rec.doneAt } : {}), ...(rec.agentId ? { agentId: rec.agentId } : {}) },
      title,
      project: folder,
      parent: { live: s(parent.id), lasting: rec.lasting || lasting(parent) },
      chat: { live: '', lasting: '', provider: 'claude', model: '', mode: '' },
      brief: NO_BRIEF,
      picked_by: 'main agent',
      rule: '',
      why: '',
      worktree: { path, branch: rec.branch, base: branch, start, ...(branch ? { landOn: branch } : {}) },
      landing: null,
      state: rec.state === 'done' ? 'done' : 'stopped',
      reason: rec.stoppedWhy ?? '',
      createdAt: rec.createdAt,
      turnEndedAt: '',
      cursor: 0,
      reports: [],
      merge: null,
      notes: [],
    };
    const adoptable = !userHook || (rec.adopted?.verified === true && rec.acpSeen === true && (!rec.acpAgentId || rec.acpAgentId === rec.agentId));
    if (rec.state === 'done' && adoptable && branch && start && path) fresh.landing = newLanding('merge', 'tool', this.clock(), Math.round(rec.doneAt ?? 0));
    let made = false;
    await this.registry.update(rec.id, (cur) => {
      if (cur) return cur;
      made = true;
      return fresh;
    });
    if (!made || fresh.landing) return;
    if (userHook && !adoptable) {
      await this.registry.patch(rec.id, { state: 'failed', reason: "your WorktreeCreate hook made its worktree" });
      await this.note(rec.id, 'swarm-fail', `Your WorktreeCreate hook made the worktree of subagent “${title}”; AIB doesn't merge it (${rec.stoppedWhy || 'AIB did not see its Agent call end'}).`);
      await this.#wakeParent(
        fresh,
        s(parent.id),
        'hook',
        `Subagent “${title}” did not land: your WorktreeCreate hook made its worktree and AIB doesn't merge it (${rec.stoppedWhy || 'AIB did not see its Agent call end'}). Its work is in ${path}.`,
      );
      await this.#release(fresh);
      return;
    }
    if (rec.state === 'stopped') {
      await this.#toldStopped(rec.id, title, rec, s(parent.id));
      return;
    }
    await this.registry.patch(rec.id, { state: 'failed', reason: 'no branch' });
    await this.note(rec.id, 'swarm-fail', `Couldn't land subagent “${title}”: the folder isn't on a branch.`);
    await this.#wakeParent(fresh, s(parent.id), 'nobranch', `Subagent “${title}” did not land: this folder isn't on a branch. Its work is kept in ${path}.`);
  }

  /** A stopped subagent: the chat's line. The main agent is woken by #judge (one plain line, with the tool to land, merge or discard it). */
  async #toldStopped(id: string, title: string, rec: SubagentRecord, _parentId: string): Promise<void> {
    await this.note(id, 'swarm-stop', `Subagent “${title}” was stopped before it finished (${rec.stoppedWhy || 'stopped'}). AIB didn't land its work.`);
  }

  /**
   * One subagent landing (the parent's landing lock is held: `held`): a snapshot of its worktree (its uncommitted work included; the
   * worktree is not touched), the protected-path check (design 2.4), then merge.ts landWorktree, the folder chats' helper landing.
   */
  async #landSubagent(h: Helper, held: string[]): Promise<Json> {
    const rec = readSubagents(this.ctx.stateDir)[h.sub?.record ?? ''];
    const path = h.worktree.path;
    if (!rec || !path) return { state: 'refused', code: 'gone', message: 'its worktree is gone' };
    const spec = {
      scratchDir: this.ctx.stateDir,
      path,
      folder: h.sub!.folder,
      target: h.worktree.landOn!,
      branch: h.worktree.branch,
      parent: h.parent.live,
      key: `subagent:${h.id}`,
      title: h.title,
      start: h.worktree.start,
      held,
      // merge_helper asked for the scratch files an earlier landing left behind: only they land now
      landKept: h.sub?.landScratch && h.merge && !h.merge.undo && h.sub.kept?.length ? h.sub.kept : null,
      landScratch: !!h.sub?.landScratch,
      own: rec.wsl ? undefined : rec,
    };
    let out: Json;
    try {
      const onStage = async (stage: string, data: Json) => {
        await this.#patchLanding(h.id, {
          stage: stage as 'built' | 'moved',
          ...(typeof data.landed === 'string' ? { landed: data.landed, tipBefore: s(data.tipBefore) } : {}),
        });
      };
      // a WSL chat's subagent (owner 2026-11-23): its distro lands it, by the same steps (wsl/subagents.ts)
      out = rec.wsl
        ? await wslLandSubagent(this.#mergeAib(), rec, {
          parent: spec.parent,
          target: spec.target,
          title: spec.title,
          held: spec.held,
          landKept: spec.landKept,
          landScratch: spec.landScratch,
        }, onStage)
        : await landSubagentWork(this.#mergeAib(), spec, onStage);
    } catch (error) {
      log.exception(error, 'Landing subagent %s failed', h.id);
      throw error;
    }
    if (out.state === 'merged') {
      await this.registry.patch(h.id, {
        state: 'merged',
        merge: { tipBefore: s(out.tipBefore), landed: s(out.landed), commits: 1, at: this.clock() / 1000, undo: null, again: null },
      });
      delete out.tipBefore;
      delete out.landed;
    }
    return out;
  }

  /**
   * A conflict is told to the main agent ONCE per new conflict: a retry that clashes in the same files with the target still at the
   * same tip says nothing new (2026-12-13: recurring "conflicts with master" lines). True when it was told already. An explicit ask
   * (merge_helper, Land) is always answered. A tip that can't be read tells every time (never silence on a guess).
   */
  async #conflictRepeats(h: Helper, out: Json, explicit: boolean): Promise<boolean> {
    const target = s(out.target) || h.worktree.landOn;
    let tip = '';
    try {
      if (this.#wslOf(h)) tip = s((await this.#facts(h))?.targetTip);
      else if (target && wt.lexists(this.#targetFolder(h))) tip = await merge.rev(this.#targetFolder(h), `refs/heads/${target}`);
    } catch { /* told every time */ }
    if (!tip) return false;
    const key = `${tip}:${(Array.isArray(out.files) ? out.files.map(String) : []).sort().join('|')}`;
    if (!explicit && this.registry.get(h.id)?.lastConflict === key) {
      log.info('swarm: %s conflicts with %s again on the same tip (%s); not told again', h.id, target || 'the branch', tip.slice(0, 8));
      return true;
    }
    await this.registry.patch(h.id, { lastConflict: key });
    return false;
  }

  /** A subagent landing's outcome: the line in the parent chat, the parent's next-prompt line, and its worktree removed when done. */
  async #afterSubagent(h: Helper, out: Json, parentId: string): Promise<void> {
    const files = Array.isArray(out.files) ? out.files.map(String) : [];
    const state = s(out.state);
    const clear = () => this.registry.update(h.id, (cur) => (cur ? { ...cur, landing: null } : null));
    const target = h.worktree.landOn || 'the folder branch';
    const retry = swarmEnabled(this.ctx.stateDir)
      ? `then call merge_helper with id ${h.id}; AIB also tries again when your next turn ends.`
      : 'AIB tries again when your next turn ends.';
    const kept = Array.isArray(out.kept) ? out.kept.map(String) : [];
    if (state === 'scratch') {
      // only scratch pages/notes (scratchFiles): nothing lands, its worktree stays with them. This is unlanded work: #judge tells the
      // main agent ONE line (with the unlanded_work tool). Only git-ignored leftovers would not be (they never reach this branch).
      const left = files;
      await this.registry.update(h.id, (cur) =>
        cur ? { ...cur, landing: null, state: 'failed', reason: 'scratch', sub: { ...cur.sub!, kept: left, keptAt: this.clock() / 1000, landScratch: false } } : null
      );
      await this.note(h.id, 'swarm-merge', `Didn't land subagent “${h.title}”: it only left new files in its worktree (${shown(left)}). They are kept there for ${KEPT_DAYS} days.`);
      return;
    }
    if (state === 'merged') {
      await this.registry.update(h.id, (cur) =>
        cur ? { ...cur, landing: null, sub: { ...cur.sub!, files: files.length, kept, ...(kept.length ? { keptAt: this.clock() / 1000 } : {}), landScratch: false } } : null
      );
      await this.note(
        h.id,
        'swarm-merge',
        `Merged subagent “${h.title}” into ${target} · ${files.length} file${files.length === 1 ? '' : 's'}` +
          (kept.length ? ` · ${kept.length} new file${kept.length === 1 ? '' : 's'} kept in its worktree (${shown(kept)})` : ''),
        ['swarm-undo'],
      );
      this.#landedTell(h, parentId, `subagent “${h.title}”`, files, target);
      if (!kept.length) await this.#release(h);
      return;
    }
    if (state === 'empty') { // no changes (line-ending churn included): its worktree goes, no line (design B4); Activity says "No changes"
      await this.registry.update(h.id, (cur) =>
        cur
          ? { ...cur, landing: null, state: 'merged', sub: { ...cur.sub!, empty: !cur.merge, files: cur.merge ? cur.sub!.files : 0, kept, ...(kept.length ? { keptAt: this.clock() / 1000 } : {}), landScratch: false } }
          : null
      );
      // leftover git-ignored files (test logs, fixtures): the worktree stays and goes through the normal KEPT_DAYS cleanup, no line
      if (!kept.length) await this.#release(h);
      if (out.alreadyLanded) { // its changes are on the branch already (landed by hand): recorded quietly, never posted to the chat
        await this.note(h.id, 'swarm-merge', `Subagent “${h.title}” was already landed by hand: its changes are on ${target}. Nothing to do.`);
      }
      return;
    }
    if (out.code === 'touched_dirty') {
      await this.#patchLanding(h.id, { stage: 'queued', lockId: '', waitsFor: 'touched-dirty', lastRefusal: 'touched-dirty', retriedAt: this.clock() / 1000 });
      await this.note(h.id, 'swarm-merge', `Didn't land subagent “${h.title}”: it changed files with uncommitted edits (${shown(files.map(baseName))}).`);
      // woken, not only told at its next prompt (2026-11-23: an idle lead never saw it); once per distinct set of files
      await this.#tellOnce(
        h,
        parentId,
        'dirty',
        `dirty:${[...files].sort().join('|')}`,
        `Subagent “${h.title}” changed files with uncommitted edits in this folder (${shown(files)}). Nothing landed and nothing was ` +
          `stashed. Commit those edits or set them aside, ${retry} AIB also tries again every ${LANDING_DIRTY_RETRY_S / 60} minutes.`,
      );
      return;
    }
    if (out.code === 'protected') {
      await clear();
      await this.registry.patch(h.id, { state: 'failed', reason: 'protected' });
      await this.note(h.id, 'swarm-fail', `Didn't land subagent “${h.title}”: it changed protected files (${shown(files)}). AIB doesn't merge those by itself.`);
      await this.#wakeParent(
        h,
        parentId,
        'protected',
        `Subagent “${h.title}” changed protected files (${shown(files)}). AIB did not merge any of its work into this folder; only the ` +
          'user can land it. Tell the user.',
      );
      return;
    }
    if (state === 'refused' && out.code === 'own_work') { // its distro saw its tests still running: no try used, no line; tried at every poll
      await this.#patchLanding(h.id, { stage: 'queued', lockId: '', lastRefusal: s(out.message) });
      return;
    }
    if (state === 'refused' && out.code === 'stale_lock') { // git's lock file is left over: the main agent is told once, AIB lands it once the file is gone
      await this.#patchLanding(h.id, { stage: 'queued', lockId: '', lastRefusal: s(out.message) });
      await this.#tellOnce(h, parentId, 'stale', 'stale-lock', `Subagent “${h.title}” did not land yet: ${lower(s(out.message))}. Delete that file, and AIB lands it by itself.`);
      return;
    }
    if (state === 'refused' && RETRY_CODES.has(s(out.code))) {
      // a retryable refusal is waiting, not a failure: never posted (Activity shows "Waiting to land: <reason>"); AIB tries again
      const tries = (h.landing?.tries ?? 0) + 1;
      await this.#patchLanding(h.id, { stage: 'queued', lockId: '', tries, lastRefusal: s(out.message) });
      return;
    }
    await clear();
    if (state === 'conflicts') {
      await this.registry.patch(h.id, { state: 'failed', reason: 'conflicts' });
      if (await this.#conflictRepeats(h, out, !!h.landing?.explicit)) return; // the same conflict on the same target tip: said once
      await this.note(
        h.id,
        'swarm-merge',
        `Builder '${h.title}' couldn't land: conflict in ${files.length} file${files.length === 1 ? '' : 's'} (${shown(files, 3)}). The main agent is merging it by hand.`,
      );
      const landable = s(out.landable);
      const own = h.worktree.branch || "(the user hook's branch)";
      await this.#wakeParent(
        h,
        parentId,
        'conflict',
        `Builder “${h.title}” did not land: its changes conflict with ${target} in ${shown(files)}. Merge it into ${target} by hand now ` +
          'and resolve the conflicts, keeping what both sides intended; AIB does not retry it. ' +
          (landable
            ? `Merge the branch ${landable}: it holds only the builder's own changes. Do not merge ${own} (it starts with a snapshot of ` +
              "this folder's uncommitted files, which would be committed). "
            : `Its work is on branch ${own}; check what it contains before merging, because it starts with a snapshot of this folder's uncommitted files. `) +
          `Its worktree is ${h.worktree.path}. When it is merged, tell the user.`,
      );
      return;
    }
    await this.registry.patch(h.id, { state: 'failed', reason: s(out.code) });
    await this.note(h.id, 'swarm-fail', `Couldn't land subagent “${h.title}”: ${lower(s(out.message))}.`);
    await this.#wakeParent(h, parentId, 'failed', `Subagent “${h.title}” did not land: ${lower(s(out.message))}.`);
  }

  /**
   * A builder's landing succeeded (owner 2026-11-25): the parent is told through the steer lane (#wakeParent), so a busy agent gets it
   * at its next safe point and an idle one is woken by it. Builders that land within landedDebounceMs of each other (per parent) are one
   * line. The line names the files, so the agent reads them again. A foreground Claude Agent call that already got the outcome in its
   * own tool result (PostToolUse, subagents/service.ts) is left out.
   */
  #landedTell(h: Helper, parentId: string, what: string, files: string[], target: string): void {
    if (!parentId) return;
    let slot = this.#landedTold.get(parentId);
    if (!slot) {
      const timer = setTimeout(() => void this.#flushLanded(parentId).catch((e) => log.exception(e, 'Telling the parent what landed failed')), this.landedDebounceMs);
      this.#landedTold.set(parentId, slot = { items: [], timer });
    }
    slot.items.push({ id: h.id, label: what, files, target });
  }

  /** Tell now what landed for `parentId` (the debounce timer's job; tests call it). */
  async #flushLanded(parentId: string): Promise<void> {
    const slot = this.#landedTold.get(parentId);
    if (!slot) return;
    clearTimeout(slot.timer);
    this.#landedTold.delete(parentId);
    const items = slot.items.filter((i) => !wasTold(this.ctx.stateDir, i.id));
    if (!items.length) return;
    const files = [...new Set(items.flatMap((i) => i.files))];
    const target = items[0].target;
    const line = items.length === 1
      ? `${items[0].label[0].toUpperCase()}${items[0].label.slice(1)} landed in this folder on ${target} (files: ${shown(files) || 'none'}). ` +
        'Re-read those files before editing them. There is nothing for you to merge.'
      : `${items.length} builders landed in this folder on ${target}: ${items.map((i) => i.label).join('; ')} (files: ${shown(files, 12) || 'none'}). ` +
        'Re-read those files before editing them. There is nothing for you to merge.';
    await this.#wakeParent({ id: items[0].id }, parentId, 'landed', line);
  }

  /** Tests: tell every parent what landed now, without waiting for the debounce. */
  async flushLanded(): Promise<void> {
    for (const parentId of [...this.#landedTold.keys()]) await this.#flushLanded(parentId);
  }

  /**
   * A landing that failed wakes the chat that started the builder, as a finished builder's report does (#deliverReports): through the
   * steer lane (an idle chat takes it as its next prompt), into its paused queue after the user pressed Stop. When that is refused
   * (the chat is closed) the text is held as a next-prompt line instead, so it is never lost.
   */
  async #wakeParent(h: Pick<Helper, 'id'>, parentId: string, kind: string, text: string): Promise<boolean> {
    let state = obj(await this.ctx.host.liveState(parentId, 0).catch(() => null));
    if (!state.id || state.closed) {
      const root = await this.#rootChat(h.id);
      if (root && root !== parentId) {
        parentId = root;
        state = obj(await this.ctx.host.liveState(root, 0).catch(() => null));
      }
    }
    const how = obj(state.queue).paused ? 'queued' : 'steer';
    // a chat connected only because it was opened is sent nothing: the line waits as context for the owner's next message
    const [code] = state.quiet ? [0] : await this.ctx.host.liveCall(how === 'queued' ? 'queue' : 'steer', {
      id: parentId,
      text,
      clientMessageId: `swarm-landing-${kind}-${h.id}-${Math.floor(this.clock() / 1000)}`,
    }).catch(() => [500] as [number]);
    let told = code === 200;
    if (!told) told = (await this.ctx.host.liveCall('prompt-context', { id: parentId, line: text }).catch(() => [500, null]))[0] === 200;
    // a landing that failed is handed over by this very line: #judge never says it again (one wake per piece of work)
    if (told && HANDED_KINDS.has(kind) && state.id) this.#recordHandoff(h.id, state, kind, 0, h);
    return told;
  }

  /** The chat that gets the news of work whose own parent chat is closed: the project's most recent main chat (design I13), '' when none is open. */
  async #rootChat(id: string): Promise<string> {
    const w = this.#workOf(id);
    if (!w) return '';
    const listing = obj(await this.ctx.host.liveList());
    const chats = (Array.isArray(listing.connections) ? listing.connections : []).map(obj).filter((c) => !c.closed);
    const byLasting = new Map(chats.filter((c) => lasting(c)).map((c) => [lasting(c), c]));
    return s(this.#handTo(w, chats, byLasting)?.chat.id);
  }

  /** The ledger entry of work handed to `chat` (live state): written once, never replaced. */
  #recordHandoff(id: string, chat: Json, why: string, files: number, h?: Pick<Helper, 'id'> & Partial<Helper>): void {
    updateHandoffs(this.ctx.stateDir, (items) => {
      if (items[id]) return;
      const rec = readSubagents(this.ctx.stateDir)[id];
      const mine = h ?? this.registry.get(id) ?? undefined;
      items[id] = {
        id,
        kind: id.startsWith('sa_') ? 'subagent' : 'helper',
        title: mine?.title || (rec ? titleOf(rec) : id),
        to: { live: s(chat.id), lasting: lasting(chat), name: '' },
        why,
        files,
        at: this.clock() / 1000,
      };
    });
  }

  /** Its worktree, branch and record go (AIB owns subagent-worktrees.json); tried again at the next poll when it can't now. */
  async #release(h: Helper): Promise<void> {
    const [code, payload] = await this.ctx.host.liveCall('subagent-release', { subagent: h.sub?.record ?? h.id }).catch(() => [500, null] as [number, unknown]);
    if (code !== 200) log.info('swarm: the worktree of subagent %s stays for now (%s)', h.id, pyStr(obj(payload).error ?? code));
  }

  // ---- unlanded work goes to the main agent (owner rule 2026-11-24: "the main agent should take care of 100% of this") --------------
  /**
   * A subagent's or a helper's copy that ended with work that is not in main is handed to a main chat, never to the owner: the chat
   * that started it, else the project's main chat (the most recent chat of the project that is not a helper). It gets ONE plain line,
   * through the same wake as a failed landing (#wakeParent: steer, queued after a Stop, or a held next-prompt line), and the ledger
   * (handoff.ts) remembers it across restarts, so nothing is ever said twice. Work whose landing is queued or running is left alone
   * (its own wait rules apply); work that is in main already (landed.ts) is never handed over. An orphan (its chat is closed) waits
   * `handoffOrphanS` first: the chat may open again. A piece seen for the first time waits for the next poll (a failing landing
   * writes its own wake and ledger entry in between).
   */
  handoffOrphanS = HANDOFF_ORPHAN_S;
  #seenWork = new Set<string>();
  #workCheckedAt = new Map<string, number>();
  /** When each piece of unlanded work was last compared with its target by content (the hand-landed check: once a minute). */
  #landedCheckedAt = new Map<string, number>();
  /** Per piece of work whose check keeps failing: how often in a row, and the last message (said once, not every poll). */
  #workFailed = new Map<string, { n: number; text: string }>();

  /** A failed check: logged the first time (and when the message changes), then retried after 2 min, 4 min... up to 1 h. */
  #workFailure(id: string, now: number, error: unknown, what: string): void {
    const text = error instanceof Error ? error.message : String(error);
    const prev = this.#workFailed.get(id);
    const n = (prev?.n ?? 0) + 1;
    this.#workFailed.set(id, { n, text });
    if (!prev || prev.text !== text) log.exception(error, '%s', what);
    else if (n === 3 || n === 10) log.warning('%s: still failing (%d tries in a row), checking less often: %s', what, n, text);
    this.#workCheckedAt.set(id, now + Math.min(60 * 2 ** n, 3600) - 60); // the poll waits 60 s past this stamp
  }

  #workOf(id: string): Work | null {
    const dir = this.ctx.stateDir;
    if (id.startsWith('sa_')) {
      const rec = readSubagents(dir)[id];
      if (!rec || (rec.state !== 'done' && rec.state !== 'stopped') || rec.userHook || !rec.branch || !rec.path) return null;
      const h = this.registry.get(id);
      return {
        id,
        kind: 'subagent',
        title: titleOf(rec),
        label: `Subagent “${titleOf(rec)}”`,
        project: rec.project || rec.folder,
        folder: rec.folder,
        parent: { live: h?.parent.live || rec.chat, lasting: h?.parent.lasting || rec.lasting },
        path: rec.path,
        start: rec.snapshot,
        branch: rec.branch,
        wsl: rec.wsl ? { distro: rec.wsl.distro } : null,
        slug: rec.slug || id,
        endedAt: rec.doneAt ?? rec.stoppedAt ?? rec.createdAt,
        rec,
        h,
      };
    }
    const h = this.registry.get(id);
    if (!h || h.kind === 'subagent' || !h.worktree?.path || !h.worktree.branch || !h.project || h.state === 'merged' || h.state === 'discarded') return null;
    return {
      id,
      kind: 'helper',
      title: h.title,
      label: helperTitle(h),
      project: h.project,
      folder: h.project,
      parent: { ...h.parent },
      path: h.worktree.path,
      start: h.worktree.start,
      branch: h.worktree.branch,
      wsl: wslLoc(h.project) ? { distro: wslLoc(h.project)!.distro } : null,
      wslKey: h.worktree.key ?? '',
      slug: h.id,
      endedAt: h.endedAt || (h.reports.length ? h.reports[h.reports.length - 1].at : 0) || h.createdAt,
      rec: null,
      h,
    };
  }

  /** Every copy that ended and may hold unlanded work, with why it is a candidate. */
  #candidates(): { w: Work; why: string; orphanOf: boolean }[] {
    const out: { w: Work; why: string; orphanOf: boolean }[] = [];
    for (const rec of Object.values(readSubagents(this.ctx.stateDir))) {
      const w = this.#workOf(rec.id);
      if (!w) continue;
      const h = w.h;
      let why = '';
      if (h) {
        if (this.#working.has(h.id)) continue;
        // landing now, or waiting for its turn: the queue's own rules (the 5-minute deadline: #notLanded)
        if (h.landing) continue;
        if (h.state === 'stopped') why = 'stopped';
        else if (h.state === 'done') why = 'done'; // ended and never queued (nothing else would ever take it up)
        else if (h.state === 'failed') why = h.sub?.kept?.length ? 'kept' : 'failed';
        // a landed one (state merged) is never handed over, even with scratch files kept in its worktree (test logs): its work is in main
      } else why = rec.state === 'stopped' ? 'stopped' : 'orphan'; // no entry: its chat was never open here (it would have been taken up at the first poll)
      if (why) out.push({ w, why, orphanOf: !h });
    }
    for (const h of this.registry.all()) {
      if (h.kind === 'subagent' || h.landing || this.#working.has(h.id) || h.merge) continue;
      const w = this.#workOf(h.id);
      if (!w) continue;
      if (h.state === 'stopped') out.push({ w, why: 'stopped', orphanOf: false });
      else if (h.state === 'failed') out.push({ w, why: 'failed', orphanOf: false });
      else if (h.state === 'done') out.push({ w, why: 'orphan', orphanOf: true }); // a done helper: its report went to the parent; only when that chat is gone
    }
    return out;
  }

  #sameProject(chat: Json, project: string): boolean {
    const at = s(chat.projectRoot) || s(chat.cwd);
    if (!at || !project) return false;
    if (at.startsWith('wsl://') || project.startsWith('wsl://')) return at.replace(/[\\/]+$/, '').toLowerCase() === project.replace(/[\\/]+$/, '').toLowerCase();
    const a = osp.normcase(osp.normpath(at)), b = osp.normcase(osp.normpath(project));
    return a === b || a.startsWith(b + (b.includes('\\') ? '\\' : '/'));
  }

  /** The chat that gets the work: the one that started it, else the project's most recent chat that is not a helper. */
  #handTo(w: Work, chats: Json[], byLasting: Map<string, Json>): { chat: Json; own: boolean } | null {
    const notHelper = (c: Json) => !c.closed && !this.isHelper(s(c.id), s(c.cwd));
    const parent = (w.parent.lasting ? byLasting.get(w.parent.lasting) : undefined) ?? chats.find((c) => c.id === w.parent.live);
    if (parent && !parent.closed) return { chat: parent, own: true }; // a helper chat is told about its OWN subagents' leftovers too (dual role)
    const mine = chats.filter((c) => notHelper(c) && (this.#sameProject(c, w.project) || this.#sameProject(c, w.folder)));
    if (!mine.length) return null;
    const turn = (c: Json) => s(obj(c.attention).turnEndedAt);
    const best = mine.reduce((a, b) => (turn(b) >= turn(a) ? b : a)); // the latest turn end; the later one in the list on a tie
    return { chat: best, own: false };
  }

  #spec(w: Work) {
    return { path: w.path, folder: w.folder, start: w.start, branch: w.branch, title: w.title, scratchDir: this.ctx.stateDir };
  }

  /** A WSL copy's unlanded work, asked of its distro: a helper's by its worktree record, a subagent's by its record id. */
  async #wslWork(w: Work, op: 'status' | 'diff' | 'keep', name = '') {
    if (!w.wsl) return null;
    if (w.kind !== 'helper') return await wslSubagentWork(w.wsl.distro, w.id, op, name);
    if (!w.wslKey) return null;
    return await wslHelperWork(w.wsl.distro, { key: w.wslKey, op, id: w.id, ...(name ? { name } : {}), title: w.title });
  }

  async #workStatus(w: Work): Promise<{ files: string[]; landed: boolean } | null> {
    if (w.wsl) return await this.#wslWork(w, 'status');
    if (!wt.lexists(w.path)) return null;
    return await workStatus(this.#spec(w));
  }

  async #judge(chats: Json[], byLasting: Map<string, Json>): Promise<void> {
    const dir = this.ctx.stateDir;
    const now = this.clock() / 1000;
    // forget what is gone (landed, discarded long ago): the ledger keeps a discard for 30 days
    const left = readHandoffs(dir);
    const stale = Object.values(left).filter((t) => !this.#workOf(t.id) && (!t.discarded || now - t.discarded.at > 30 * 86400)).map((t) => t.id);
    if (stale.length) updateHandoffs(dir, (items) => { for (const id of stale) delete items[id]; });
    const told = readHandoffs(dir);
    let budget = 6;
    // work the main agent merged by hand (its files are in the target as the copy holds them) is landed (by hand) within 2 minutes (I12):
    // every piece of work that ended unlanded is looked at once a minute. A finished subagent's copy goes; an OPEN helper chat keeps its
    // copy, and its next job starts from the target's tip (R5).
    const looked = new Map<string, Work>();
    for (const t of Object.values(told)) {
      const w = t.discarded ? null : this.#workOf(t.id);
      if (w) looked.set(t.id, w);
    }
    // a finished copy nothing queued is its parent's decision for the first LAND_DEADLINE_S; after that it is looked at like the rest
    for (const c of this.#candidates()) if ((c.why !== 'done' && c.why !== 'orphan') || now - c.w.endedAt >= LAND_DEADLINE_S) looked.set(c.w.id, c.w);
    for (const h of this.registry.all()) {
      const w = h.landing?.notLandedAt ? this.#workOf(h.id) : null;
      if (w) looked.set(h.id, w);
    }
    for (const w of looked.values()) {
      if (budget <= 0) break;
      const hh = w.h;
      if (!hh || hh.state === 'merged' || this.#working.has(w.id) || now - (this.#landedCheckedAt.get(w.id) ?? 0) < 60 || now - (this.#workCheckedAt.get(w.id) ?? 0) < 60) continue;
      if (hh.landing && hh.landing.stage !== 'queued') continue; // a landing runs or is being finished: the journal decides
      if (w.kind === 'helper' && (RUNNING_STATES.has(hh.state) || hh.merge)) continue; // a helper still at work, or merged and undone by Undo
      budget--;
      this.#landedCheckedAt.set(w.id, now);
      try {
        const status = await this.#workStatus(w);
        this.#workFailed.delete(w.id);
        if (!status?.landed) continue;
        // a helper copy with no changes (stopped before it wrote anything) landed nothing: never "merged by hand"
        if (w.kind === 'helper' && !status.files.length) continue;
        log.info('swarm: %s %s was merged by hand', w.kind, w.id);
        if (w.kind === 'helper') {
          if (await this.#chatOpen(hh)) { // its chat is open: it keeps its copy; its next job starts from the target's tip
            const target = await this.#target(hh).catch(() => '');
            const tip = target && !w.wsl ? await merge.rev(hh.project, `refs/heads/${target}`).catch(() => '') : '';
            await this.registry.update(w.id, (cur) =>
              cur
                ? { ...cur, landing: null, state: 'merged', reason: 'merged by hand', merge: null, worktree: { ...cur.worktree, ...(tip ? { start: tip } : {}) } }
                : null
            );
            await this.note(w.id, 'swarm-merge', `“${hh.title}” was merged by hand: its changes are in ${target || 'the target'}. Its chat keeps its working copy.`);
            continue;
          }
          await this.#keepAndRelease(w); // the branch stays (studio/discarded/...), the folder goes through the safe path
          await this.registry.update(w.id, (cur) => (cur ? { ...cur, landing: null, state: 'merged', reason: 'merged by hand', cleanedAt: now } : null));
          continue;
        }
        await this.registry.update(w.id, (cur) => (cur ? { ...cur, landing: null, state: 'merged', sub: { ...cur.sub!, empty: true, files: 0, kept: [] } } : null));
        await this.#release(hh);
      } catch (error) {
        this.#workFailure(w.id, now, error, `Checking whether ${w.kind} ${w.id} was merged by hand failed`);
      }
    }
    for (const { w, why: found, orphanOf } of this.#candidates()) {
      if (told[w.id]) continue;
      const to = this.#handTo(w, chats, byLasting);
      if (!to) continue; // no chat of the project is open: it waits
      const why = found === 'orphan' && w.kind === 'helper' && to.own ? 'done' : found; // a done helper whose starting chat is open: finished, not landed
      if (orphanOf && to.own && now - w.endedAt < LAND_DEADLINE_S) continue; // a done helper nothing queued: its parent decides for 5 minutes
      if (!to.own && now - w.endedAt < this.handoffOrphanS) continue; // its chat is closed: it may come back first
      if (!this.#seenWork.has(w.id)) {
        this.#seenWork.add(w.id);
        continue;
      }
      if (budget <= 0) break;
      if (now - (this.#workCheckedAt.get(w.id) ?? 0) < 60) continue;
      budget--;
      this.#workCheckedAt.set(w.id, now);
      try {
        const status = await this.#workStatus(w);
        this.#workFailed.delete(w.id);
        // only leftover (git-ignored) files, nothing changed: not unlanded work, no line; the worktree goes by the KEPT_DAYS cleanup
        if (!status || status.landed || !status.files.length) continue;
        const n = status.files.length;
        const count = ` (${n} file${n === 1 ? '' : 's'})`;
        const what = why === 'stopped'
          ? `${w.label} stopped before its work landed${count}.`
          : why === 'kept'
          ? `${w.label} left files that did not land${count}.`
          : why === 'orphan'
          ? `${w.label} finished, but the chat that started it is gone, so its work did not land${count}.`
          : why === 'waiting' || why === 'done'
          ? `${w.label} finished ${Math.max(1, Math.round((now - w.endedAt) / 60))} min ago and its work has not landed yet${count}.`
          : `${w.label} did not land${count}.`;
        const text = `${what}${to.own || why === 'orphan' ? '' : ' The chat that started it is gone, so it comes to you.'} ` +
          `Land it, merge it by hand, or discard it. Call ${toolRef(s(to.chat.id), 'unlanded_work')} with work "${w.id}" and action land, diff or discard (discard needs a reason).`;
        if (await this.#wakeParent({ id: w.id }, s(to.chat.id), 'handoff', text)) this.#recordHandoff(w.id, to.chat, why, n);
      } catch (error) {
        this.#workFailure(w.id, now, error, `swarm: Handing unlanded work ${w.id} to the main agent failed`);
      }
    }
  }

  /** Any open chat; a helper chat too (it handles the work of its OWN subagents, see unlandedWork's `here`). */
  async #anyChat(conversationId: unknown): Promise<Json> {
    if (typeof conversationId !== 'string' || !conversationId) throw new Refusal('bad_request', 'No conversation', 400);
    const state = obj(await this.ctx.host.liveState(conversationId, 0).catch(() => null));
    if (!state.id || state.closed) throw new Refusal('not_main', 'This chat is not open in AIB');
    return state;
  }

  /**
   * The unlanded_work tool: `list` (what is waiting in this project), `land` (the normal landing: queued, lands when this chat's turn
   * ends), `diff` (the work as a patch file to apply by hand in this chat's own folder) or `discard` (with a reason: the work is kept on
   * the branch studio/discarded/<name>, the copy goes through the normal release). The same for every agent and for WSL projects.
   */
  async unlandedWork(caller: Json, a: Json): Promise<Json> {
    const action = s(a.action) || (a.work ? '' : 'list');
    // a helper chat handles the work of its OWN subagents only (the dual-role rule); a main chat, any of its project's
    const nested = this.isHelper(s(caller.id), s(caller.cwd));
    const ownWork = (w: Work) => w.parent.live === s(caller.id) || (!!w.parent.lasting && w.parent.lasting === lasting(caller));
    const here = (w: Work) => nested ? ownWork(w) : this.#sameProject(caller, w.project) || this.#sameProject(caller, w.folder);
    if (action === 'list') {
      const told = readHandoffs(this.ctx.stateDir);
      const items: Json[] = Object.values(told).map((t) => ({ t, w: this.#workOf(t.id) })).filter((x) => x.w && !x.t.discarded && here(x.w!))
        .map(({ t }) => ({ work: t.id, title: t.title, why: t.why, files: t.files }));
      for (const h of this.registry.all()) { // a landing still queued is listed too, with what it waits for
        if (!h.landing || h.landing.stage !== 'queued' || told[h.id]) continue;
        const w = this.#workOf(h.id);
        if (!w || !here(w)) continue;
        items.push({ work: h.id, title: h.title, why: 'queued', files: h.sub?.files ?? 0, waiting: h.landing.lastRefusal || h.landing.waitsFor || 'its turn', tries: h.landing.tries } as never);
      }
      return { items, message: items.length ? 'Land, diff or discard each with unlanded_work with action land, unlanded_work with action diff, or unlanded_work with action discard (with a reason).' : 'No unlanded work is waiting.' };
    }
    const id = s(a.work);
    const w = this.#workOf(id);
    if (!w) {
      throw new Refusal('gone', `No unlanded work “${id}”: it landed, was discarded, or the id is wrong. Call unlanded_work with action list to see what is waiting.`, 404);
    }
    if (!here(w)) throw new Refusal('not_yours', 'That work belongs to another project', 403);
    if (action === 'land') return await this.#landWork(caller, w);
    if (action === 'diff') return await this.#diffWork(w);
    if (action === 'discard') return await this.#discardWork(w, s(a.reason).replace(/\s+/g, ' ').trim().slice(0, 300));
    throw new Refusal('bad_request', 'action is land, diff, discard or list', 400);
  }

  async #landWork(caller: Json, w: Work): Promise<Json> {
    let h = this.registry.get(w.id);
    if (!h && w.rec) { // never taken up (its chat was not open): the caller leads it now
      await this.#adoptSubagent(w.rec, caller, '');
      h = this.registry.get(w.id);
    }
    if (!h) throw new Refusal('gone', `${w.label} has nothing left to land`, 404);
    const listing = obj(await this.ctx.host.liveList());
    const chats = (Array.isArray(listing.connections) ? listing.connections : []).map(obj).filter((c) => !c.closed);
    const { live, lasting: lastingName } = h.parent;
    const parentOpen = chats.some((c) => (!!live && c.id === live) || (!!lastingName && lasting(c) === lastingName));
    if (!parentOpen) h = (await this.registry.patch(h.id, { parent: { live: s(caller.id), lasting: lasting(caller) } })) ?? h;
    if (h.kind !== 'subagent' && h.state === 'failed' && h.reason !== 'protected') h = (await this.registry.patch(h.id, { state: 'done', reason: '' })) ?? h;
    const out = await this.#mergeOf(h, w.id);
    return { ...out, work: w.id };
  }

  async #diffWork(w: Work): Promise<Json> {
    const patchFile = pathOf(this.ctx.stateDir, 'handoff', `${w.id}.patch`);
    let out: { files: string[]; stat?: string; patch?: string; truncated?: boolean; patchFile?: string; target?: string } | null;
    if (w.wsl) out = await this.#wslWork(w, 'diff');
    else {
      if (!wt.lexists(w.path)) throw new Refusal('gone', `${w.label}'s worktree is gone; nothing to show`, 404);
      out = await workDiff(this.#spec(w), patchFile);
    }
    if (!out) throw new Refusal('wsl_unavailable', "This distro's AIB helper cannot show that work now", 409);
    const landable = w.wsl ? s((out as { landable?: unknown }).landable) : (await merge.rev(w.folder, `refs/heads/${w.branch}-landable`)) ? `${w.branch}-landable` : '';
    const file = out.patchFile || patchFile;
    return {
      work: w.id,
      title: w.title,
      branch: landable || w.branch,
      worktree: (w.rec as { linux?: { path?: string } } | null)?.linux?.path || w.path,
      files: out.files,
      stat: out.stat ?? '',
      patch: out.patch ?? '',
      truncated: !!out.truncated,
      patchFile: file,
      message: `To merge it by hand, in your own folder run: git apply --3way "${file}" (it holds only this work's own changes), resolve ` +
        `any conflicts keeping what both sides meant, and commit. When it is in ${out.target || 'main'}, AIB sees it and removes a subagent's copy by itself ` +
        "(a helper's: call unlanded_work with action discard and the reason \"merged by hand\"). To give it up instead, call unlanded_work with action discard and a reason.",
    };
  }

  /** The copy of a piece of work goes (a subagent's through its release, a helper's folder by the safe path: unconfirmed, git refuses edits). */
  async #releaseCopy(w: Work): Promise<void> {
    if (w.kind === 'subagent') await this.#release({ id: w.id, sub: { record: w.id } } as unknown as Helper);
    else if (w.wsl) { // a WSL helper's copy: the distro removes it
      if (w.wslKey) await wslHelperRemove(w.wsl.distro, w.wslKey);
    } else await this.ctx.host.liveCall('helper-release', { path: w.path, branch: w.branch }).catch(() => [500, null]);
  }

  /** A helper's copy that was merged by hand: its work is kept on a branch (as discard does), then its folder goes. */
  async #keepAndRelease(w: Work): Promise<void> {
    let branch = '';
    if (w.wsl) branch = (await this.#wslWork(w, 'keep', w.slug))?.branch ?? '';
    else if (wt.lexists(w.path)) branch = (await keepWork(this.#spec(w), w.slug)).branch;
    if (!branch && (w.wsl || wt.lexists(w.path))) throw new Error('the work could not be kept on a branch');
    await this.#releaseCopy(w);
  }

  async #discardWork(w: Work, reason: string): Promise<Json> {
    if (!reason) throw new Refusal('bad_request', 'Say why in `reason` (a few words): it is kept with the work', 400);
    if (w.h && RUNNING_STATES.has(w.h.state)) throw new Refusal('busy', `${w.label} is still running`);
    let branch = '';
    if (w.wsl) branch = (await this.#wslWork(w, 'keep', w.slug))?.branch ?? '';
    else if (wt.lexists(w.path)) branch = (await keepWork(this.#spec(w), w.slug)).branch;
    if (!branch && (w.wsl || wt.lexists(w.path))) throw new Refusal('keep_failed', 'The work could not be kept on a branch, so nothing was discarded', 409);
    const at = this.clock() / 1000;
    updateHandoffs(this.ctx.stateDir, (items) => {
      const cur: Handoff = items[w.id] ?? { id: w.id, kind: w.kind, title: w.title, to: { live: '', lasting: '', name: '' }, why: 'discarded', files: 0, at };
      items[w.id] = { ...cur, discarded: { branch, reason, at } };
    });
    if (w.h) {
      await this.registry.update(w.id, (cur) =>
        cur ? { ...cur, landing: null, state: 'discarded', reason: `discarded: ${reason}`, endedAt: at, sub: cur.sub ? { ...cur.sub, kept: [] } : cur.sub } : null
      );
      await this.note(w.id, 'swarm-stop', `Discarded ${w.label}: ${reason}.${branch ? ` Its work is kept on branch ${branch}.` : ''}`);
    }
    log.info('swarm: %s discarded (%s); its work is kept on %s', w.id, reason, branch || '(no copy)');
    await this.#releaseCopy(w);
    return {
      ok: true,
      state: 'discarded',
      work: w.id,
      branch,
      message: branch ? `Discarded. Its work stays on branch ${branch}; merge or cherry-pick it from there to get it back.` : 'Discarded (its copy was already gone).',
    };
  }

  // ---- cleanup (owner 2026-11-23: helper worktrees and branches were never removed) -------------------------------------------------
  /**
   * A merged helper's worktree and branch go once its chat is closed, as a subagent's go after landing (AIB's own retire does it the
   * moment a merged copy's chat closes; this covers the rest: a helper merged by record, one merged before this existed, one whose chat
   * closed while AIB was away). Never unmerged work: it needs state merged (not undone), the branch still at the tip the merge left it
   * (or its changes all in the target), and a clean worktree. A `-landable` branch goes only once its commit is in the target (the
   * main agent merged it by hand). A helper whose worktree and branch are both gone without a merge is `discarded`: it stops counting.
   */
  async #cleanup(id: string, chats?: Json[]): Promise<void> {
    try {
      const h = this.registry.get(id);
      if (!h || h.kind === 'subagent' || this.#working.has(id) || h.landing) return;
      const path = h.worktree.path, branch = h.worktree.branch;
      if (!path || !branch.startsWith('studio/helper-') || !h.project) return;
      if (this.#wslOf(h)) return await this.#cleanupWsl(h, chats);
      if (!wt.lexists(h.project)) return; // the project folder is not here: git can't say anything
      await this.#dropLandable(h);
      const tip = await merge.rev(h.project, `refs/heads/${branch}`);
      if (!wt.lexists(path) && !tip && !h.merge && ['done', 'waiting', 'stopped'].includes(h.state)) {
        await this.registry.patch(id, { state: 'discarded', reason: 'its worktree and branch were removed', endedAt: this.clock() / 1000 });
        return;
      }
      if (h.state !== 'merged' || !h.merge || h.merge.undo || h.cleanedAt) return;
      const open = chats
        ? chats.some((c) => (!!h.chat.live && c.id === h.chat.live) || (!!h.chat.lasting && lasting(c) === h.chat.lasting))
        : await this.#chatOpen(h);
      if (open) return;
      const target = await this.#target(h);
      if (tip && !(await this.#nothingUnmerged(h, tip, target))) return; // new work since the merge: kept until merged or discarded
      if (wt.lexists(path) && (await merge.porcelainPaths(path)).size) return; // edits in its worktree: kept
      const [code, payload] = await this.ctx.host.liveCall('helper-release', { path, branch }).catch(() => [500, null] as [number, unknown]);
      const result = s(obj(payload).result);
      if (code === 200 && (result === 'removed' || result === 'gone')) {
        if (result === 'gone' && !wt.lexists(path) && tip) { // no worktree record any more, folder gone: the branch alone is left
          await wt.git(['branch', '-D', branch], h.project, { check: false });
        } else if (result === 'gone' && wt.lexists(path)) return; // a folder AIB has no record of: not removed
        await this.registry.patch(id, { cleanedAt: this.clock() / 1000 });
        log.info('swarm: removed the worktree and branch of merged helper %s (%s)', id, branch);
      } else if (code !== 200 || result !== 'open') {
        log.info('swarm: the copy of helper %s stays for now (%s)', id, result || pyStr(obj(payload).error ?? code));
      }
    } catch (error) {
      log.exception(error, 'Cleaning up helper %s failed', id);
    }
  }

  /** #cleanup for a WSL helper: the same rules, the git facts read in the distro and the removal done there. */
  async #cleanupWsl(h: Helper, chats?: Json[]): Promise<void> {
    const w = this.#wslOf(h)!;
    const id = h.id, branch = h.worktree.branch;
    const facts = await this.#facts(h, { ...(h.merge?.landed ? { landed: h.merge.landed } : {}) });
    if (!facts || facts.projectExists !== true) return; // the distro can't answer, or the folder is gone: nothing can be said
    if (s(facts.landableTip) && facts.landableInTarget === true) await wslHelperBranchDrop(w.distro, w.project, `${branch}-landable`);
    const tip = s(facts.branchTip);
    const exists = facts.worktreeExists === true;
    if (!exists && !tip && !h.merge && ['done', 'waiting', 'stopped'].includes(h.state)) {
      await this.registry.patch(id, { state: 'discarded', reason: 'its worktree and branch were removed', endedAt: this.clock() / 1000 });
      return;
    }
    if (h.state !== 'merged' || !h.merge || h.merge.undo || h.cleanedAt) return;
    const open = chats
      ? chats.some((c) => (!!h.chat.live && c.id === h.chat.live) || (!!h.chat.lasting && lasting(c) === h.chat.lasting))
      : await this.#chatOpen(h);
    if (open) return;
    const nothing = (!!h.merge.branchTip && tip === h.merge.branchTip) || facts.branchInTarget === true || facts.sameTreeAsLanded === true;
    if (tip && !nothing) return; // new work since the merge: kept until merged or discarded
    if (exists && Number(facts.dirty) > 0) return; // edits in its worktree: kept
    if (!w.key) return;
    const result = await wslHelperRemove(w.distro, w.key);
    if (result === 'pending') return;
    if (result === 'gone' && exists) return; // a folder AIB has no record of: not removed
    if (tip) await wslHelperBranchDrop(w.distro, w.project, branch); // the branch alone is left when the removal did not take it
    await this.registry.patch(id, { cleanedAt: this.clock() / 1000 });
    log.info('swarm: removed the worktree and branch of merged WSL helper %s (%s)', id, branch);
  }

  /** True when nothing of the helper's branch is missing from the target: still where the merge left it, in the target, or the same tree as landed. */
  async #nothingUnmerged(h: Helper, tip: string, target: string): Promise<boolean> {
    if (h.merge?.branchTip && tip === h.merge.branchTip) return true;
    if (await merge.isAncestor(h.project, tip, `refs/heads/${target}`)) return true;
    const landed = h.merge?.landed;
    if (landed) {
      const same = await wt.git(['diff', '--quiet', landed, tip], h.project, { check: false });
      if (same.returncode === 0) return true;
    }
    return false;
  }

  /**
   * The `-landable` branch of a helper (a conflicting landing's clean branch) goes once its work is in the target: its commit, or by
   * CONTENT (worktrees/landable.ts: the main agent merged it by hand, which never puts the landable commit itself in the target).
   */
  async #dropLandable(h: Helper): Promise<void> {
    const name = `${h.worktree.branch}-landable`;
    if (!(await merge.rev(h.project, `refs/heads/${name}`))) return;
    const target = await this.#target(h).catch(() => '');
    for (const r of await settleLandables(h.project, { ...(target ? { target } : {}), skip: (b) => b !== name })) {
      if (r.action === 'dropped') log.info('swarm: the landable copy %s of %s holds nothing new (%s); removed', r.branch, h.id, r.why);
    }
  }

  /** The folders whose `-landable` branches are looked at: every project a helper or subagent of this swarm works in (a folder once). */
  #landableFolders(chats: Json[] = []): { folder: string; wsl: { distro: string; project: string } | null; working: Set<string> }[] {
    const out = new Map<string, { folder: string; wsl: { distro: string; project: string } | null; working: Set<string> }>();
    for (const h of this.registry.all()) {
      const folder = h.kind === 'subagent' ? h.sub?.folder || h.project : h.project;
      if (!folder) continue;
      const loc = wslLoc(folder);
      const key = loc ? `wsl:${loc.distro}:${loc.linuxPath}` : `win:${osp.normcase(folder)}`;
      let e = out.get(key);
      if (!e) out.set(key, e = { folder, wsl: loc ? { distro: loc.distro, project: loc.linuxPath } : null, working: new Set() });
      // a landing that runs now may be making (or about to remake) its landable branch: not looked at
      if (this.#working.has(h.id) || (h.landing && h.landing.stage !== 'queued')) e.working.add(`${h.worktree.branch}-landable`);
    }
    // the folders of the open chats too: a landable branch outlives its helper's and subagent's records (the work was merged by hand)
    for (const c of chats) {
      const folder = s(c.projectRoot);
      if (!folder || c.closed) continue;
      const loc = wslLoc(folder);
      const key = loc ? `wsl:${loc.distro}:${loc.linuxPath}` : `win:${osp.normcase(folder)}`;
      if (!out.has(key)) out.set(key, { folder, wsl: loc ? { distro: loc.distro, project: loc.linuxPath } : null, working: new Set() });
    }
    return [...out.values()];
  }

  #landableAt = new Map<string, number>();
  #idleLandableAt = 0;

  /**
   * Stale `-landable` branches (owner 2026-12-13, D2: three copies from 2026-12-12 kept clashing in the main agent's eyes long after the
   * work was merged by hand): at start and then once a minute per folder, a landable branch whose work is in the target goes, by
   * content, for Windows folders here and for WSL ones in the distro (helper.landables). One that is not in the target stays.
   */
  async #sweepLandables(chats: Json[]): Promise<void> {
    const now = this.clock();
    for (const f of this.#landableFolders(chats)) {
      const key = f.wsl ? `${f.wsl.distro}:${f.wsl.project}` : osp.normcase(f.folder);
      if (now - (this.#landableAt.get(key) ?? 0) < 60_000) continue;
      this.#landableAt.set(key, now);
      try {
        const results = f.wsl
          ? await wslHelperLandables(f.wsl.distro, { project: f.wsl.project, skip: [...f.working] })
          : wt.lexists(f.folder) ? await settleLandables(f.folder, { limit: 10, skip: (b) => f.working.has(b) }) : [];
        for (const r of results) if (r.action === 'dropped') log.info('swarm: the landable copy %s in %s holds nothing new (%s); removed', r.branch, f.folder, r.why);
      } catch (error) {
        log.exception(error, 'Settling the landable branches of %s failed', f.folder);
      }
    }
  }

  /** At start and every SWEEP_MS: the cleanup for every helper (leftovers of earlier runs go at the first look). */
  async #sweep(chats: Json[]): Promise<void> {
    const now = this.clock();
    if (this.#sweepAt && now - this.#sweepAt < SWEEP_MS) return;
    this.#sweepAt = now;
    for (const h of this.registry.all()) if (h.kind !== 'subagent') await this.#cleanup(h.id, chats);
    await this.#sweepLandables(chats);
  }

  // ---- ending a finished helper (owner 2026-11-23: "if they are done we need to make sure we shut down any processes that they started") ----
  /**
   * Every helper that is finished has its chat ended: its keeper channel closes, so its agent and every process under it stop (on
   * Windows the channel is a job with no breakaway; exact for every provider). Right away once its work is merged, discarded or it
   * failed; after endIdleMs once it is done or stopped and idle. Never while it lands, works, waits for the person or has been typed
   * into by the owner (#endable). Not before the take-over at start has finished (poll skips this), and always after a fresh look at
   * the chat. Its parent gets one line; its processes' rows in Activity read "stopped: helper finished" (stoppedWhyIn).
   */
  async #endFinished(chats: Json[], byLasting: Map<string, Json>): Promise<void> {
    for (const h of this.registry.all()) {
      if (h.kind === 'subagent' || !h.chat.lasting && !h.chat.live) continue;
      const chat = (h.chat.lasting ? byLasting.get(h.chat.lasting) : undefined) ?? chats.find((c) => c.id === h.chat.live);
      if (!chat) continue; // not open: nothing runs under it
      if (h.ended) {
        // the chat was opened again (a new live id): its agent runs now, so its processes are live rows again and the rules apply anew
        if (s(chat.id) !== h.chat.live) await this.registry.update(h.id, (cur) => (cur ? { ...cur, ended: undefined } : null));
        continue;
      }
      if (!this.#due(h, chat)) continue;
      await this.#endHelper(h, s(chat.id));
    }
  }

  /** True when the helper is finished and its time has come: at once (merged, discarded, failed) or after the idle limit (done, stopped). */
  #due(h: Helper, chat: Json): boolean {
    if (this.#working.has(h.id) || h.landing) return false;
    if (h.listed && h.state !== 'discarded' && h.state !== 'failed') return false; // the owner's own chat: it stays open for the next job (owner 2026-12-09)
    if (h.state === 'merged') return !h.merge?.undo; // an undone merge may need the helper again
    if (h.state === 'discarded' || h.state === 'failed') return true;
    if (h.state !== 'done' && h.state !== 'stopped') return false; // starting, working, waiting: still in use
    const turnEnd = Date.parse(s(obj(chat.attention).turnEndedAt)) / 1000 || 0;
    const since = Math.max(h.endedAt ?? 0, h.reports.length ? h.reports[h.reports.length - 1].at : 0, turnEnd);
    return since > 0 && this.clock() - since * 1000 >= this.endIdleMs;
  }

  /** The guards, read from a fresh look at the chat: idle, nothing queued, no open approval or question, never typed into by the owner. */
  async #endable(h: Helper, id: string): Promise<boolean> {
    const state = obj(await this.ctx.host.liveState(id, 0).catch(() => null));
    if (!state.id || state.closed) return false;
    const attention = obj(state.attention);
    const queue = obj(state.queue);
    if (attention.state !== 'idle' || state.busy === true) return false; // a turn runs, or an approval, question or sign-in is open
    if (Array.isArray(queue.items) && queue.items.length) return false;
    if (Array.isArray(state.elicitations) && state.elicitations.length) return false;
    // the owner typed into this chat: it is his now (merged, discarded and failed helpers included: he may be reading or continuing it)
    if (state.ownerTouched === true) return false;
    return !this.registry.get(h.id)?.landing;
  }

  async #endHelper(h: Helper, id: string): Promise<void> {
    this.#working.add(h.id);
    try {
      if (!(await this.#endable(h, id))) return;
      const why = h.state === 'done' || h.state === 'stopped' ? `idle for ${Math.round(this.endIdleMs / 60_000)} min` : h.state;
      const [code, payload] = await this.ctx.host.liveCall('helper-end', { id }).catch((error) => [500, { error: String(error) }] as [number, unknown]);
      if (code !== 200) {
        log.info('swarm: could not end helper %s (%s)', h.id, pyStr(obj(payload).error ?? code));
        return;
      }
      const processes = Number(obj(payload).processes) || 0;
      await this.registry.patch(h.id, { ended: { at: this.clock() / 1000, why, processes } });
      log.info('swarm: ended finished helper %s (%s); %d processes were running under it', h.id, why, processes);
      await this.note(
        h.id,
        'swarm-ended',
        processes
          ? `${helperTitle(h)} finished; its processes were shut down (${processes}).`
          : `${helperTitle(h)} finished; nothing was left running.`,
      );
    } catch (error) {
      log.exception(error, 'Ending helper %s failed', h.id);
    } finally {
      this.#working.delete(h.id);
    }
    await this.#cleanup(h.id); // a merged helper's copy goes now that its chat is closed
  }

  // ---- lines in the main chat ------------------------------------------------------------------------------------------------
  /** A line in the parent chat; kept in the record and posted when the parent is open (now or later). */
  async note(id: string, kind: string, text: string, actions: string[] = []): Promise<void> {
    const h = await this.registry.update(
      id,
      (h) => h ? { ...h, notes: [...h.notes, { at: this.clock() / 1000, kind, text, actions, delivered: false }] } : null,
    );
    if (h) await this.#flushNotes(h);
  }

  async #flushNotes(h: Helper): Promise<void> {
    const waiting = h.notes.map((n, i) => [n, i] as const).filter(([n]) => !n.delivered);
    if (!waiting.length || !h.parent.live) return;
    for (const [n, i] of waiting) {
      const [code] = await this.ctx.host.liveCall('swarm-note', {
        id: h.parent.live,
        kind: n.kind,
        helper: h.id,
        message: n.text,
        actions: (n.actions ?? []).map((a) => ({ id: a })),
      }).catch(() => [500] as [number]);
      if (code !== 200) return; // the parent is closed: posted when it opens again
      await this.registry.update(h.id, (cur) => {
        if (!cur) return null;
        const notes = [...cur.notes];
        if (notes[i]) notes[i] = { ...notes[i], delivered: true };
        return { ...cur, notes };
      });
    }
  }

  // ---- watching the helpers (every POLL_MS) ----------------------------------------------------------------------------------
  startWatching(): void {
    if (this.#watching) return;
    this.#watching = true;
    const loop = async () => {
      if (!this.#watching) return;
      await this.poll();
      await this.copyMerges.poll(); // an Own-copy chat's merge that waits for the folder chats (worktrees/landing_queue.ts)
      if (this.#watching) this.#timer = setTimeout(loop, POLL_MS);
    };
    this.#timer = setTimeout(loop, 0);
    void this.#watchSubagents();
  }

  /**
   * A builder's end is written to AIB's subagent records (subagent-worktrees.json) by the agent host, a process of its own. Watching
   * that file lets the landing start the moment the record says done, instead of at the next 2 s poll (owner 2026-11-25).
   */
  async #watchSubagents(): Promise<void> {
    try {
      const watcher = Deno.watchFs(this.ctx.stateDir, { recursive: false });
      this.#watcher = watcher;
      let last = 0;
      for await (const event of watcher) {
        if (!this.#watching) break;
        if (!event.paths.some((p) => baseName(p).startsWith(SUBAGENT_FILE))) continue;
        const now = Date.now();
        if (now - last < 50) continue;
        last = now;
        this.poke();
      }
    } catch {
      // watching is only a speed-up: the 2 s poll lands it all the same
    }
  }

  /** Look at the builders now (a poll that runs already is followed by one more). */
  poke(): void {
    if (!this.#watching) return;
    if (this.#busy) {
      this.#pokeAgain = true;
      return;
    }
    void this.poll();
  }

  async stopWatching(): Promise<void> {
    this.#watching = false;
    if (this.#timer !== null) clearTimeout(this.#timer);
    try {
      this.#watcher?.close();
    } catch { /* closed */ }
    this.#watcher = null;
    for (const slot of this.#landedTold.values()) clearTimeout(slot.timer);
    this.#landedTold.clear();
    await this.#busy?.catch(() => {});
    await this.copyMerges.poll().catch(() => {});
  }

  /** Every STRAY_EVERY_S: a subagent worktree (its branch may hold own commits) that no record names is taken up as a stopped record, so #judge tells the main agent. */
  #strayAt = 0;
  async #adoptStrays(): Promise<void> {
    const now = this.clock() / 1000;
    this.#strayAt ||= now; // the first look is one interval after start: a record being written is never raced
    if (now - this.#strayAt < STRAY_EVERY_S) return;
    this.#strayAt = now;
    const listing = obj(await this.ctx.host.liveList());
    const chats = (Array.isArray(listing.connections) ? listing.connections : []).map(obj).filter((c) => !c.closed)
      .map((c) => ({ id: s(c.id), lasting: lasting(c) }));
    const [code, out] = await this.ctx.host.liveCall('subagent-strays', { chats });
    const made = Array.isArray(obj(out).made) ? (obj(out).made as unknown[]).map(String) : [];
    if (code === 200 && made.length) log.info('swarm: took up %d subagent worktree(s) that had no record: %s', made.length, made.join(', '));
  }

  /**
   * aib-shared's size against the project's limit (owner 2026-11-28): the first time a project crosses it, its main chats each get ONE
   * line in front of their next prompt (prompt-context: no turn is started in an idle chat), told where to save media instead.
   * Again only after the size has been back under the limit.
   */
  #budgetAt = 0;
  async #watchBudget(): Promise<void> {
    const now = this.clock() / 1000;
    if (this.#budgetAt && now - this.#budgetAt < BUDGET_EVERY_S) return;
    this.#budgetAt = now;
    const listing = obj(await this.ctx.host.liveList());
    if (listing.instanceId === 'host-unavailable' || listing.takingOver) return;
    const chats = (Array.isArray(listing.connections) ? listing.connections : []).map(obj)
      .filter((c) => !c.closed && !this.isHelper(s(c.id), s(c.cwd)));
    const projects = new Map<string, Json[]>();
    for (const c of chats) {
      const at = s(c.projectRoot) || s(c.cwd);
      if (at) projects.set(at, [...(projects.get(at) ?? []), c]);
    }
    for (const [project, mine] of projects) {
      try {
        const note = crossingNote(this.ctx.stateDir, project, await reviewState(this.ctx.stateDir, project));
        if (!note) continue;
        for (const c of mine) await this.ctx.host.liveCall('prompt-context', { id: s(c.id), line: note }).catch(() => [500, null]);
      } catch { /* a WSL distro that is not running, a folder that is gone: looked at again next time */ }
    }
  }

  poll(): Promise<void> {
    if (this.#busy) return this.#busy;
    const run = this.#poll().catch((error) =>
      log.info('swarm: could not look at the helpers (%s)', error instanceof Error ? error.message : error)
    )
      .finally(() => {
        this.#busy = null;
        if (this.#pokeAgain) {
          this.#pokeAgain = false;
          this.poke();
        }
      });
    this.#busy = run;
    return run;
  }

  /** I8: when each working or waiting helper's session was first missing from the live list (a take-over's grace is SESSION_CONFIRM_S). */
  readonly #missingSince = new Map<string, number>();
  /**
   * A helper follows its main chat's level (owner rule 2026-12-11: it works like a subagent to its main chat): when the main chat's
   * mode changes, the helper takes the level helperModes gives for the new mode, now (a lower level never waits for the turn's end).
   * A fork is the user's own chat and is left alone. A level the helper's agent refuses is said in its notes (never silent).
   */
  async #followParents(chats: Json[], byLasting: Map<string, Json>): Promise<void> {
    for (const h of this.registry.all()) {
      if (h.kind === 'subagent' || h.fork || h.state === 'failed' || h.state === 'discarded' || this.#working.has(h.id)) continue;
      const own = (h.chat.lasting ? byLasting.get(h.chat.lasting) : undefined) ?? chats.find((c) => c.id === h.chat.live);
      const parent = (h.parent.lasting ? byLasting.get(h.parent.lasting) : undefined) ?? chats.find((c) => c.id === h.parent.live);
      if (!own || !parent) continue;
      const mode = currentModeOf(parent);
      const seen = this.#parentMode.get(h.id);
      if (!mode || mode === seen) continue;
      this.#parentMode.set(h.id, mode);
      if (seen === undefined) continue; // first sight (AIB restarted): nothing to compare with
      const wanted = helperModes(s(parent.provider), mode, h.chat.provider);
      const mine = currentModeOf(own);
      let used = '';
      for (const m of wanted) {
        if (m === mine) {
          used = m;
          break;
        }
        const [code] = await this.ctx.host.liveCall('mode', { id: s(own.id), modeId: m, now: true }).catch(() => [500, {}] as [number, unknown]);
        if (code === 200) {
          used = m;
          break;
        }
      }
      if (!used) {
        await this.note(h.id, 'swarm-fail', `“${h.title}”: its main chat changed its mode, and ${chatName(h)} did not take a matching level (wanted ${wanted.join(' or ') || 'one it offers'}). It stays on ${mine || 'its own mode'}.`);
        continue;
      }
      if (used !== h.chat.mode) await this.registry.patch(h.id, { chat: { ...(this.registry.get(h.id)?.chat ?? h.chat), mode: used } });
    }
  }

  /** I8: how long a working helper's session may be missing before it is stopped (seconds; a test shortens it). */
  sessionConfirmS = SESSION_CONFIRM_S;

  /**
   * I8, no stale state (design 5): a helper that is `starting` for START_TIMEOUT_S with nothing opening it did not start; a helper that
   * is `working` or `waiting` whose session is not live for SESSION_CONFIRM_S (AIB restarted and its agent is gone, or its chat was
   * closed) is `stopped`, work kept, never landed by itself (the run writer's 'gone' transition). Not while the take-over at start runs.
   */
  async #liveness(chats: Json[], byLasting: Map<string, Json>): Promise<void> {
    const t = this.clock() / 1000;
    for (const h of this.registry.all()) {
      if (h.kind === 'subagent' || this.#working.has(h.id) || h.landing) continue;
      if (h.state === 'starting') {
        if (t - h.createdAt > START_TIMEOUT_S) {
          await this.#fail(h.id, `It did not start: no session opened within ${START_TIMEOUT_S} seconds`);
        }
        continue;
      }
      if (h.state !== 'working' && h.state !== 'waiting') {
        this.#missingSince.delete(h.id);
        continue;
      }
      const open = (h.chat.lasting ? byLasting.get(h.chat.lasting) : undefined) ?? chats.find((c) => c.id === h.chat.live);
      if (open) {
        this.#missingSince.delete(h.id);
        continue;
      }
      const first = this.#missingSince.get(h.id) ?? t;
      this.#missingSince.set(h.id, first);
      if (t - first < this.sessionConfirmS) continue;
      const move = nextRun({ run: h.state, endedHow: 'natural', seq: 0 }, { kind: 'gone' }, stampSeq());
      if (!move.applied) continue;
      this.#missingSince.delete(h.id);
      await this.registry.patch(h.id, { state: 'stopped', reason: 'AIB restarted while it worked', endedAt: t });
      log.info('swarm: helper %s was %s but its session is gone: stopped (work kept)', h.id, h.state);
    }
  }

  /** When this service started (seconds): a helper's chat that is not open in the first RESTART_GRACE_S is expected back (the take-over reopens it). */
  readonly #bornAt = Date.now() / 1000;
  /** A queued message whose helper chat is not open: kept while the chat is expected back after an AIB restart, dropped when it is truly gone. */
  #chatExpectedBack(h: Helper): boolean {
    if (h.state === 'discarded' || h.ended || h.kind === 'subagent') return false;
    return this.clock() / 1000 - this.#bornAt < RESTART_GRACE_S;
  }

  /** Stopped helpers whose chat was seen idle since the stop (a turn after that is a restart). */
  readonly #idleSeen = new Set<string>();
  /** The watchdog (#watchTurnEnds): helper id -> the turn end nobody reported yet, and since when (clock ms). */
  readonly #unreported = new Map<string, { ended: string; since: number }>();
  /** How long a helper's turn end may stay unreported, its head chat open, before AIB reports it anyway (tests set it small). */
  unreportedMs = 120_000;
  /** The messages a helper's landing held (kept in its record, so a restart loses none): each goes the normal way once the landing is done. */
  async #deliverQueued(h: Helper): Promise<void> {
    const queued = h.waitingMessages ?? [];
    if (!queued.length || this.#landingRuns(h) || this.#working.has(h.id)) return;
    await this.registry.update(h.id, (cur) => {
      if (!cur) return null;
      const next = { ...cur };
      delete next.waitingMessages;
      return next;
    });
    for (const [i, m] of queued.entries()) {
      try {
        await this.#deliverMessage(this.registry.get(h.id) ?? h, m.text);
      } catch (error) {
        // landing again, busy, or its chat is not open YET after an AIB restart (the take-over reopens it): the rest waits
        const back = error instanceof Refusal && error.code === 'closed' && this.#chatExpectedBack(this.registry.get(h.id) ?? h);
        if (this.#landingRuns(this.registry.get(h.id) ?? h) || (error instanceof Refusal && error.code === 'busy') || back) {
          await this.registry.update(h.id, (cur) => (cur ? { ...cur, waitingMessages: [...queued.slice(i), ...(cur.waitingMessages ?? [])] } : null));
          return;
        }
        // truly gone (discarded, or its chat was closed): dropped, and the sender is told (never silently)
        const why = error instanceof Refusal ? error.message : String(error);
        await this.note(h.id, 'swarm-fail', `A message for “${h.title}” that waited for its landing could not be delivered: ${why}`);
        const parent = h.parent.live;
        if (parent) {
          await this.#wakeParent(
            h,
            parent,
            'message-dropped',
            `Your message to ${label(h)} was not delivered: ${lower(why)}. Message (first words): “${m.text.slice(0, 80)}”.`,
          ).catch((e) => log.exception(e, 'Telling the sender of a dropped message failed'));
        }
      }
    }
  }

  async #poll(): Promise<void> {
    const pending = (h: Helper) =>
      h.kind === 'subagent'
        ? !!h.landing || h.notes.some((n) => !n.delivered)
        : (h.state !== 'failed' && h.state !== 'discarded') || h.notes.some((n) => !n.delivered) || h.reports.some((r) => !r.delivered) || !!h.landing;
    await this.#watchBudget().catch((error) => log.info('swarm: looking at aib-shared sizes failed (%s)', error instanceof Error ? error.message : error));
    await this.#adoptStrays().catch((error) => log.info('swarm: looking for worktrees with no record failed (%s)', error instanceof Error ? error.message : error));
    const subs = Object.values(readSubagents(this.ctx.stateDir));
    if (!subs.length && !this.registry.all().some(pending)) { // nothing at work: only the stale landable copies are looked at (once a minute)
      if (this.clock() - this.#idleLandableAt < 60_000) return;
      this.#idleLandableAt = this.clock();
      const idle = obj(await this.ctx.host.liveList());
      if (idle.instanceId === 'host-unavailable') return;
      await this.#sweepLandables((Array.isArray(idle.connections) ? idle.connections : []).map(obj).filter((c) => !c.closed));
      return;
    }
    const listing = obj(await this.ctx.host.liveList());
    if (listing.instanceId === 'host-unavailable') return;
    const chats = (Array.isArray(listing.connections) ? listing.connections : []).map(obj).filter((c) => !c.closed);
    const byLasting = new Map(chats.filter((c) => lasting(c)).map((c) => [lasting(c), c]));
    if (subs.length) await this.#reconcileSubagents(subs, chats, byLasting, !!listing.takingOver);
    if (!listing.takingOver) await this.#liveness(chats, byLasting);
    if (!listing.takingOver) await this.#followParents(chats, byLasting).catch((error) => log.exception(error, "Following the main chats' levels failed"));
    if (!listing.takingOver) await this.#judge(chats, byLasting);
    await this.#sweep(chats);
    if (!listing.takingOver) await this.#endFinished(chats, byLasting);
    const helpers = this.registry.all().filter(pending);
    for (const h0 of helpers) {
      let h = h0;
      // live ids change across restarts: find both chats again by their lasting names
      const parent = byLasting.get(h.parent.lasting) ?? chats.find((c) => c.id === h.parent.live);
      const chat = (h.chat.lasting ? byLasting.get(h.chat.lasting) : undefined) ?? chats.find((c) => c.id === h.chat.live);
      const parentLive = parent ? s(parent.id) : '';
      const chatLive = chat ? s(chat.id) : h.chat.live;
      if (parentLive !== h.parent.live || chatLive !== h.chat.live) {
        h = (await this.registry.patch(h.id, { parent: { ...h.parent, live: parentLive }, chat: { ...h.chat, live: chatLive } })) ?? h;
      }
      await this.#ensureName(h);
      if (parent) {
        await this.#flushNotes(h);
        await this.#deliverReports(h, parent);
      }
      // the landing queue and its journal (build plan 2.2, SF 3): a stage nothing here runs is a landing cut off by a stop
      if (h.landing && h.landing.stage !== 'queued' && !this.#working.has(h.id)) {
        await this.#recover(h, parentLive);
        h = this.registry.get(h.id) ?? h;
      }
      if (h.landing && !this.#working.has(h.id) && !listing.takingOver) {
        await this.#landingStep(h, parentLive);
        h = this.registry.get(h.id) ?? h;
      }
      // not during the take-over at start: the helper chats are reopened then, and a message delivered before is refused as "closed"
      if (h.waitingMessages?.length && !this.#landingRuns(h) && !this.#working.has(h.id) && !listing.takingOver) {
        await this.#deliverQueued(h);
        h = this.registry.get(h.id) ?? h;
      }
      if (chat && h.state === 'stopped' && !this.#working.has(h.id)) {
        const att = obj(chat.attention);
        // a restart: the chat works again after Stop (idle seen since, or the stop is old); never the cancelled turn winding down
        if (att.state === 'idle') this.#idleSeen.add(h.id);
        else if (att.state === 'working' && (this.#idleSeen.has(h.id) || this.clock() / 1000 - (h.endedAt ?? 0) > 20)) {
          this.#idleSeen.delete(h.id);
          await this.#restarted(h, chat);
          h = this.registry.get(h.id) ?? h;
        }
      }
      if (chat && h.kind !== 'subagent' && h.state === 'merged' && !h.landing && !this.#working.has(h.id) && !listing.takingOver) {
        h = await this.#reviveMerged(h, chat);
      }
      if (chat && parent && !listing.takingOver) h = await this.#watchTurnEnds(h, chat, parent);
      if (!chat || this.#working.has(h.id) || !['working', 'waiting', 'done'].includes(h.state)) continue;
      const attention = obj(chat.attention);
      h = await this.#followAttention(h, chat, attention);
      const ended = s(attention.turnEndedAt);
      const queue = obj(chat.queue);
      const idle = attention.state === 'idle' && !(Array.isArray(queue.items) && queue.items.length);
      if (!idle || !ended || ended === h.turnEndedAt) continue;
      this.#working.add(h.id);
      let changed = false;
      try {
        changed = await this.#report(h, chat, ended);
      } finally {
        this.#working.delete(h.id);
      }
      const fresh = this.registry.get(h.id);
      if (fresh && parent) await this.#deliverReports(fresh, parent);
      // a helper that finished with changes lands by itself, like a subagent (owner 2026-11-25); merge_helper still works
      if (fresh && changed && this.#autoLands(fresh) && !listing.takingOver) {
        await this.#queue(fresh, 'merge', 'tool');
        const queued = this.registry.get(fresh.id);
        if (queued?.landing) await this.#landingStep(queued, parentLive);
      }
    }
  }

  /**
   * A landed lead (state merged, chat open) that runs a turn by any path (an AIB notice, the user typing in its chat, a background
   * turn) has a new job (owner 2026-12-13, D2: the leads' turn ends and questions never reached the head chat). It goes back to
   * working the way a message does (#continueLanded, without refreshing its copy: a turn is running or already over), so its turn end is
   * reported and delivered like any other.
   */
  async #reviveMerged(h: Helper, chat: Json): Promise<Helper> {
    const att = obj(chat.attention);
    const after = Math.floor(h.merge?.at ?? 0);
    const ended = s(att.turnEndedAt);
    const started = Date.parse(s(att.busySince)) / 1000;
    const newTurn = att.state === 'working' ? !(started < after) : att.state === 'idle' && !!ended && ended !== h.turnEndedAt && ended !== h.merge?.turnEnd && Date.parse(ended) / 1000 >= after;
    if (!newTurn) return h;
    try {
      await this.#continueLanded(h, false);
      log.info('swarm: landed helper %s runs a turn again (%s): working', h.id, att.state === 'working' ? 'started' : 'ended');
    } catch (error) {
      log.info('swarm: could not take landed helper %s back to working (%s)', h.id, error instanceof Error ? error.message : error);
    }
    return this.registry.get(h.id) ?? h;
  }

  /**
   * Never let a finished turn go silently unreported: a helper's open chat has a turn end newer than its last reported one for more
   * than unreportedMs while its head chat is open. Logged, then a short report goes to the head whatever the helper's state is.
   */
  async #watchTurnEnds(h: Helper, chat: Json, parent: Json): Promise<Helper> {
    const attention = obj(chat.attention);
    const ended = s(attention.turnEndedAt);
    const queue = obj(chat.queue);
    const idle = attention.state === 'idle' && !(Array.isArray(queue.items) && queue.items.length);
    if (h.kind === 'subagent' || h.state === 'starting' || parent.closed || !idle || !ended || ended === h.turnEndedAt) {
      this.#unreported.delete(h.id);
      return h;
    }
    const mark = this.#unreported.get(h.id);
    if (!mark || mark.ended !== ended) {
      this.#unreported.set(h.id, { ended, since: this.clock() });
      return h;
    }
    if (this.#working.has(h.id) || this.clock() - mark.since < this.unreportedMs) return h;
    this.#unreported.delete(h.id);
    log.info('swarm: turn end of %s not reported (state %s)', h.id, h.state);
    const state = obj(await this.ctx.host.liveState(s(chat.id), h.cursor || 1).catch(() => null));
    const events = Array.isArray(state.events) ? state.events.map(obj) : [];
    let last = '';
    for (let i = events.length - 1; i >= 0; i--) {
      const u = obj(obj(events[i].data).update);
      if (u.sessionUpdate === 'agent_message_chunk') last = s(obj(u.content).text) + last;
      else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') break;
    }
    const asks = !!s(attention.asksAt);
    const text = wrapReport({
      id: h.id, title: h.title, providerName: chatName(h), model: h.chat.model, state: asks ? 'waiting' : h.state,
      minutes: Math.max(0, Math.round((this.clock() / 1000 - h.createdAt) / 60)), branch: h.worktree.branch,
      commits: 0, files: 0, insertions: 0, deletions: 0, outside: [], doneWhen: h.brief.done_when,
      reply: `(AIB found this turn end unreported while the helper was ${h.state}; this is a short report. Its chat holds the full reply.)
${last}`,
      ...(asks && last ? { keep: last } : {}),
    });
    await this.registry.update(h.id, (cur) =>
      cur
        ? {
          ...cur,
          turnEndedAt: ended,
          cursor: Number(state.cursor) || cur.cursor,
          reports: [...cur.reports, { n: cur.reports.length + 1, at: this.clock() / 1000, text, delivered: !!cur.fork, how: '' }],
        }
        : null);
    const fresh = this.registry.get(h.id) ?? h;
    await this.#deliverReports(fresh, parent);
    return this.registry.get(h.id) ?? fresh;
  }

  /**
   * `waiting` (owner 2026-11-23: it was declared but never set): the helper's state while its chat needs the person, an open approval,
   * question or sign-in (attention needs_you; #report sets it too when a turn ends on a question). Activity's "Waiting on you" row and
   * the notification read the same chat attention, so helper_status, the row and the notification agree. It goes back to `working`
   * when the chat works again (the person answered).
   */
  async #followAttention(h: Helper, chat: Json, attention: Json): Promise<Helper> {
    if (attention.state === 'needs_you' && h.state !== 'waiting') {
      const reason = chat.auth
        ? 'needs you to sign in'
        : Array.isArray(chat.elicitations) && chat.elicitations.length
        ? 'asked you a question'
        : 'waiting for your approval';
      return (await this.registry.patch(h.id, { state: 'waiting', reason })) ?? h;
    }
    if (h.state === 'waiting' && attention.state === 'working') return (await this.registry.patch(h.id, { state: 'working', reason: '' })) ?? h;
    return h;
  }

  /** A finished helper whose work lands without merge_helper (beside a folder chat or in its own copy): ended with a report (not a question), has no landing or merge yet. */
  #autoLands(h: Helper): boolean {
    return this.autoLandHelpers && h.kind !== 'subagent' && h.state === 'done' && !h.brief.read_only && !h.landing && !h.merge;
  }

  /** The helper's turn ended: build the report from AIB's own facts and the helper's reply text. True when it changed files. */
  async #report(h: Helper, chat: Json, ended: string): Promise<boolean> {
    const state = obj(await this.ctx.host.liveState(s(chat.id), h.cursor || 1).catch(() => null));
    const events = Array.isArray(state.events) ? state.events.map(obj) : [];
    const updates = events.map((e) => obj(obj(e.data).update));
    const reply = updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => s(obj(u.content).text)).join('');
    // the last message: the chunks after the last tool call or other update (a question there is never cut from a report)
    let lastMessage = '';
    for (let i = updates.length - 1; i >= 0; i--) {
      const u = updates[i];
      if (u.sessionUpdate === 'agent_message_chunk') lastMessage = s(obj(u.content).text) + lastMessage;
      else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') break;
    }
    let files: string[] = [], insertions = 0, deletions = 0, commits = 0;
    if (this.#wslOf(h) && h.worktree.path && h.worktree.start) { // a WSL helper's counts are read in its distro (helper.facts)
      const facts = await this.#facts(h);
      if (facts) {
        files = Array.isArray(facts.files) ? facts.files.map(String) : [];
        insertions = Number(facts.insertions) || 0;
        deletions = Number(facts.deletions) || 0;
        commits = Number(facts.commits) || 0;
      }
    } else if (h.worktree.path && h.worktree.start) {
      try {
        files = await wt.touchedPaths(h.worktree.path, h.worktree.start);
        for (
          const line of (await wt.git(['diff', '--numstat', h.worktree.start], h.worktree.path, { check: false })).stdout.split(/\r?\n/)
        ) {
          const [a, d] = line.split('\t');
          insertions += Number(a) || 0;
          deletions += Number(d) || 0;
        }
        commits =
          Number((await wt.git(['rev-list', '--count', `${h.worktree.start}..HEAD`], h.worktree.path, { check: false })).stdout.trim()) ||
          0;
      } catch (error) {
        log.exception(error, 'Reading the changes of helper %s failed', h.id);
      }
    }
    const done = !h.reports.length || h.state !== 'merged';
    // design 2.2 (R2): only a turn the agent reported as finished lands by itself. A cancelled or failed turn keeps its work: stopped, told once
    const how = s(obj(chat.attention).endedHow) || 'natural';
    const natural = how === 'natural';
    // the turn ended on a question: the helper's reply asks the person something (the chat's own `asks` fact, as the notification reads it)
    const asks = done && !!s(obj(chat.attention).asksAt);
    const text = wrapReport({
      id: h.id,
      title: h.title,
      providerName: chatName(h),
      model: h.chat.model,
      state: asks ? 'waiting' : !natural ? 'stopped' : done ? 'done' : h.state,
      minutes: Math.max(0, Math.round((this.clock() / 1000 - h.createdAt) / 60)),
      branch: h.worktree.branch,
      commits,
      files: files.length,
      insertions,
      deletions,
      outside: files.filter((f) => !owned(f, h.brief.owns)),
      doneWhen: h.brief.done_when,
      reply,
      ...(asks && lastMessage ? { keep: lastMessage } : {}),
      auto: !h.brief.read_only && files.length > 0 && !asks && natural && h.state !== 'merged',
    });
    await this.registry.update(h.id, (cur) =>
      cur
        ? {
          ...cur,
          state: cur.state === 'merged' ? cur.state : asks ? 'waiting' : natural ? 'done' : 'stopped',
          reason: cur.state === 'merged' ? cur.reason : asks ? 'ended on a question' : natural ? '' : how === 'failed' ? 'its turn failed' : 'its turn was stopped',
          ...(natural || cur.state === 'merged' || asks ? {} : { endedAt: this.clock() / 1000 }),
          turnEndedAt: ended,
          cursor: Number(state.cursor) || cur.cursor,
          reports: [...cur.reports, { n: cur.reports.length + 1, at: this.clock() / 1000, text, delivered: !!cur.fork, how: '' }],
        }
        : null);
    if (!h.fork) await this.note(
      h.id,
      'swarm-report',
      `Report from “${h.title}” (${
        chatName(h)
      }): ${files.length} file(s) changed, +${insertions} −${deletions}, ${commits} commit(s)${asks ? ' · ended on a question, waiting for an answer' : ''}`,
      ['swarm-open'],
    );
    return files.length > 0 && !asks && natural;
  }

  /**
   * Reports go to the parent: through the steer lane while it works, as its next prompt while it is idle, and into its queue (paused)
   * after the user pressed Stop, so a report never restarts work the user just stopped (review break 16a). A closed parent gets them
   * when it opens again.
   */
  async #deliverReports(h: Helper, parent: Json): Promise<void> {
    if (parent.quiet) return; // connected only because the owner opened it: reports go after his next message there
    for (const r of h.reports.filter((r) => !r.delivered)) {
      const queue = obj(parent.queue);
      const how = queue.paused ? 'queued' : 'steer';
      const [code, payload] = await this.ctx.host.liveCall(how === 'queued' ? 'queue' : 'steer', {
        id: s(parent.id),
        text: r.text,
        clientMessageId: `swarm-report-${h.id}-${r.n}`,
      }).catch((error) => [500, { error: String(error) }] as [number, unknown]);
      if (code !== 200) {
        log.info('swarm: report %s of %s waits: %s', r.n, h.id, pyStr(obj(payload).error ?? ''));
        return;
      }
      const sent = how === 'queued' ? 'queued' : obj(payload).steered ? 'steer' : 'prompt';
      await this.registry.update(
        h.id,
        (cur) =>
          cur ? { ...cur, reports: cur.reports.map((x) => (x.n === r.n ? { ...x, delivered: true, how: sent as 'steer' } : x)) } : null,
      );
    }
  }
}
