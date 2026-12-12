/**
 * Does a finished subagent still have processes of its own running? (2026-11-24: two builders were landed, and their worktrees removed,
 * under the background test runs they had started: 67 false failures.) A subagent whose TURN ended is not necessarily quiet: Claude Code
 * lets it end with a background Bash command or a Monitor still running. While any of these runs, AIB neither lands it nor removes its
 * worktree nor shuts its processes down:
 *   - a process that carries the subagent's shell cookie (AIB_PROC <chat>.<agent>.<call>: background shells and monitors),
 *   - any other process that started after the subagent did and whose current folder is inside its worktree.
 * The wait ends when it is quiet, or at a hard ceiling after it finished (OWN_WORK.ceilingS): then it is treated as stuck, its
 * processes are shut down (reap.ts) and it lands as it always did. The same code runs in the distro's helper over /proc.
 */
import { COOKIE_SHAPE } from '../allow/aib_prefix.ts';
import { type ProcSource, realProcesses } from '../platform/proc_env.ts';
import { START_SLACK } from '../platform/kill_verified.ts';
import { getLogger } from '../core/log.ts';
import { parseCookie } from './shell_tag.ts';

const log = getLogger('own-work');

/** Settings (tests replace them). */
export const OWN_WORK = {
  /** Two hours after it finished, a subagent that still has processes is stuck. */
  ceilingS: 7200,
  /** Seconds between two looks. */
  recheckS: 30,
  source: realProcesses as ProcSource,
  now: () => Date.now() / 1000,
  /**
   * Who stops what a FINISHED subagent left running (2026-12-11: a builder ended with `tail -f` on its own log, and its landing waited for the
   * lead to kill it by pid). The gate asks them when it finds processes of a done subagent; subagents/service.ts answers with reap.ts.
   */
  stoppers: new Set<(rec: OwnWorkRecord) => void>(),
};

/** What the words "Waiting to land: <reason>" say. */
export const OWN_WORK_REASON = 'its tests are still running';

export interface OwnWorkRecord {
  id?: string;
  state?: string;
  chat: string;
  agentId: string;
  path: string;
  createdAt: number;
  boundAt?: number;
  doneAt?: number;
  stoppedAt?: number;
  continuedAt?: number;
  wsl?: unknown;
}

const norm = (p: string) => {
  const slash = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return Deno.build.os === 'windows' ? slash.toLowerCase() : slash;
};

export interface OwnProcess {
  pid: number;
  parentPid: number;
  started: number;
  how: string;
}

/** The root as it can appear in a command line: native, forward slashes, and Git Bash's /c/... form on Windows. */
function rootForms(root: string): string[] {
  const forms = [root];
  const drive = /^([a-z]):\//i.exec(root);
  if (drive) forms.push(`/${drive[1].toLowerCase()}/${root.slice(3)}`, `/mnt/${drive[1].toLowerCase()}/${root.slice(3)}`);
  return forms;
}

/** Whether a command line names a path inside `root` (whole path segments: never a sibling folder that starts with the same letters). */
function cmdlineInside(cmdline: string, forms: string[]): boolean {
  const text = norm(cmdline);
  for (const form of forms) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(form, from);
      if (at < 0) break;
      const next = text.charAt(at + form.length);
      const before = text.charAt(at - 1);
      if ((next === '' || next === '/' || /["'\s]/.test(next)) && (before === '' || /["'\s=:(]/.test(before))) return true;
      from = at + 1;
    }
  }
  return false;
}

/** The subagent's own processes that still run: its shell cookie, or a folder (current folder or command line) inside its worktree. */
export function ownProcessList(rec: OwnWorkRecord, source: ProcSource = OWN_WORK.source): OwnProcess[] {
  if (!rec.agentId || !rec.path) return [];
  const since = (rec.boundAt ?? rec.createdAt) - START_SLACK;
  const all = source.list(Math.max(0, since));
  if (!all) return [];
  const cookies = source.cookies(all.map((p) => p.pid));
  const hits = new Map<number, string>();
  const by = new Map(all.map((p) => [p.pid, p]));
  const rest: number[] = [];
  for (const p of all) {
    const cookie = cookies.get(p.pid);
    const c = cookie && COOKIE_SHAPE.test(cookie) ? parseCookie(cookie) : null;
    if (c && c.chat === rec.chat && c.owner === rec.agentId) hits.set(p.pid, 'shell cookie');
    else if (p.parentPid !== Deno.pid) rest.push(p.pid);
  }
  const root = norm(rec.path);
  if (source.cwds && rest.length) {
    for (const [pid, cwd] of source.cwds(rest)) {
      const at = norm(cwd);
      if (at === root || at.startsWith(root + '/')) hits.set(pid, `folder ${cwd}`);
    }
  }
  if (source.cmdlines && rest.length) {
    const forms = rootForms(root);
    for (const [pid, line] of source.cmdlines(rest.filter((pid) => !hits.has(pid)))) {
      if (cmdlineInside(line, forms)) hits.set(pid, 'command line in its folder');
    }
  }
  // a listed process is not a running one: a marker whose process is gone (a stopped shell, an exited process a handle still holds) never holds
  const live: OwnProcess[] = [];
  for (const [pid, how] of hits) {
    const p = by.get(pid)!;
    if (source.alive?.(pid, p.started) === false) continue;
    live.push({ pid, parentPid: p.parentPid, started: p.started, how });
  }
  return live;
}

/** The pids of the processes that are the subagent's own and still run (empty: quiet). */
export function ownProcesses(rec: OwnWorkRecord, source: ProcSource = OWN_WORK.source): number[] {
  const live = ownProcessList(rec, source);
  if (live.length) log.info('own work: %s %s held by %s', rec.chat, rec.agentId, live.map((p) => `${p.pid} (${p.how})`).join(', '));
  return live.map((p) => p.pid);
}

/**
 * '' when the subagent is quiet or has waited past the ceiling (or is a WSL mirror: its distro looks), else the reason. `since` is when it
 * finished (default: its record's).
 */
export function ownWorkReason(rec: OwnWorkRecord, source: ProcSource = OWN_WORK.source): string {
  if (rec.wsl) return '';
  const ended = Math.max(rec.doneAt ?? 0, rec.stoppedAt ?? 0, rec.continuedAt ?? 0) || rec.createdAt;
  if (OWN_WORK.now() - ended >= OWN_WORK.ceilingS) return '';
  // a busy answer is kept for recheckS: the poll asks every few seconds, a process scan is not free (Windows reads each one's memory)
  const key = `${rec.chat}\0${rec.agentId}\0${rec.path}`;
  const hit = BUSY.get(key);
  if (hit && OWN_WORK.now() - hit < OWN_WORK.recheckS) return OWN_WORK_REASON;
  if (ownProcesses(rec, source).length) {
    BUSY.set(key, OWN_WORK.now());
    // a FINISHED subagent's processes are not waited for: they are stopped (reap.ts), and the next look finds it quiet
    if (rec.state === 'done') for (const stop of OWN_WORK.stoppers) stop(rec);
    return OWN_WORK_REASON;
  }
  BUSY.delete(key);
  return '';
}

const BUSY = new Map<string, number>();

/** Forget the "busy" answer of this subagent (its processes were just stopped: the next look must be a real one). */
export function forgetOwnBusy(rec: OwnWorkRecord): void {
  BUSY.delete(`${rec.chat}\0${rec.agentId}\0${rec.path}`);
}

/** Whether the ceiling has passed with processes still there (the caller says so, visibly, and goes on). */
export function ownWorkStuck(rec: OwnWorkRecord, source: ProcSource = OWN_WORK.source): boolean {
  if (rec.wsl) return false;
  const ended = Math.max(rec.doneAt ?? 0, rec.stoppedAt ?? 0, rec.continuedAt ?? 0) || rec.createdAt;
  return OWN_WORK.now() - ended >= OWN_WORK.ceilingS && ownProcesses(rec, source).length > 0;
}
