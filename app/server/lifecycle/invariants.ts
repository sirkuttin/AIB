/**
 * The invariant checker of the agent work lifecycle (design 5, slice S0).
 *
 * `checkInvariants(stateDir, live)` reads today's records (swarm-helpers.json, subagent-worktrees.json) through the pure `stateOf`
 * adapter and reports every invariant that does not hold. It never writes. The scenario e2e tests call it at their end
 * (work/deno/_invariants.ts assertInvariants), and it is meant to sit behind a debug endpoint later.
 *
 * Each invariant has a LEDGER row: the slice that makes it true. A broken invariant of a slice that has not shipped is reported as
 * `pending` (it does not fail a test yet; `strict: true` or AIB_INVARIANTS_STRICT=1 makes it fail). When a slice ships, its rows'
 * `since` moves to that slice's name in ENFORCED_SLICES and the checker starts failing on it. Invariants with no check yet are
 * listed in LEDGER with `check: false`, so nothing is silently dropped.
 *
 * `checkSource(serverRoot)` holds the two grep invariants (I14, I15) that run on every slice.
 */
import { readSubagents } from '../subagents/service.ts';
import { readHelpers } from '../swarm/registry.ts';
import { LAND_DEADLINE_S, targetKey } from '../worktrees/landing_queue.ts';
import { factsOfHelper, factsOfSubagent, stateOf, STATES, type WorkState } from './state.ts';

export interface Violation {
  /** The invariant ('I13', 'STATE', ...). */
  id: string;
  /** The item (helper id or subagent record id), when one. */
  item?: string;
  message: string;
}

export interface LedgerRow {
  id: string;
  /** The slice after which the checker enforces it. */
  since: 'S0' | 'S1' | 'S2' | 'S3' | 'S4' | 'S5';
  /** Whether checkInvariants/checkSource has a check for it yet. */
  check: boolean;
  what: string;
}

/** The slices whose invariants fail a test today. S1 (lead chats take more jobs) is in flight: its rows are `pending` until it lands. */
export const ENFORCED_SLICES: ReadonlySet<string> = new Set(['S0', 'S2', 'S4']);

export const LEDGER: readonly LedgerRow[] = [
  { id: 'STATE', since: 'S0', check: true, what: 'every record maps to exactly one of the nine states' },
  { id: 'I13', since: 'S0', check: true, what: 'every item has a parent chain that ends at a root (no empty parent, no cycle)' },
  {
    id: 'I14',
    since: 'S0',
    check: true,
    what: "no `git worktree remove` in app/server/ outside the agents' deny lists (removeWorktreeSafe is the one removal)",
  },
  {
    id: 'I15',
    since: 'S0',
    check: true,
    what: 'every git spawn goes through gitCommand/wt.git (grep; two read-only exceptions are listed)',
  },
  {
    id: 'I3',
    since: 'S0',
    check: true,
    what: 'a landing entry belongs to an item that can land (never a discarded one) and names its job',
  },
  { id: 'I1', since: 'S1', check: false, what: 'an open chat never refuses a message for a lifecycle reason' },
  { id: 'I7', since: 'S1', check: true, what: 'a listed item is never closed by AIB (its chat is not ended)' },
  { id: 'I4b', since: 'S2', check: true, what: 'a job that did not end naturally never lands except through work_land or Land' },
  { id: 'I5', since: 'S2', check: true, what: 'one landing per target (the open-call rule is the gate: landing_gate_test, one_landing_path_e2e)' },
  { id: 'I5b', since: 'S2', check: false, what: 'no edit or shell call starts in a target while it lands (phone_approval_during_landing_e2e)' },
  {
    id: 'I6',
    since: 'S2',
    check: false,
    what: 'the gate is never held only by a running turn, queued messages, other subagents or a stale marker',
  },
  {
    id: 'I4',
    since: 'S2',
    check: true,
    what: 'a job that ended naturally with changes is landed, discarded or not-landed within 5 minutes (queued entries only)',
  },
  { id: 'I12', since: 'S2', check: false, what: 'a job already in the target by content becomes landed (by hand) within 2 minutes' },
  {
    id: 'I2',
    since: 'S4',
    check: true,
    what: 'nothing runs with its subagent control off, per control: hooks, fence, deny, off-flag, env-off (lifecycle/control.ts; none is waived)',
  },
  { id: 'I8', since: 'S4', check: true, what: 'no stale state: starting older than 120 s, a working chat whose session is gone' },
  {
    id: 'I10',
    since: 'S4',
    check: false,
    what: 'restart, update or take-over keeps stateOf for every item (lead_three_jobs_update_e2e compares every state before and after)',
  },
  { id: 'I9', since: 'S5', check: false, what: 'store bounds hold, no write is refused, work-items.json holds no archived item' },
  {
    id: 'I11',
    since: 'S5',
    check: false,
    what: 'a closed main or listed chat stays in the chat list until the user archives or deletes it',
  },
];

const START_TIMEOUT_S = 120;
const SESSION_CONFIRM_S = 60;

export interface Report {
  /** Broken invariants of an enforced slice: a test fails on these. */
  violations: Violation[];
  /** Broken invariants of a slice that has not shipped (see LEDGER): reported, not failing. */
  pending: Violation[];
  items: number;
  states: Record<WorkState, number>;
}

export interface LiveList {
  /** `control`: the chat's I2 proof (host/aib_views.ts liveListSync). */
  connections: { id?: unknown; closed?: unknown; provider?: unknown; control?: { kind?: unknown; ok?: unknown; why?: unknown } | null }[];
}

export interface CheckOptions {
  /** Seconds (default: now). */
  now?: number;
  /** Fail on `pending` too (the unit tests of the checker; AIB_INVARIANTS_STRICT=1). */
  strict?: boolean;
}

const sinceOf = (id: string) => LEDGER.find((row) => row.id === id)?.since ?? 'S0';

/** Check today's records in `stateDir` (read only). `live`: the host's liveList, when the test has one (adds the session checks). */
export function checkInvariants(stateDir: string, live: LiveList | null = null, options: CheckOptions = {}): Report {
  const now = options.now ?? Date.now() / 1000;
  const strict = options.strict ?? Deno.env.get('AIB_INVARIANTS_STRICT') === '1';
  const report: Report = {
    violations: [],
    pending: [],
    items: 0,
    states: Object.fromEntries(STATES.map((s) => [s, 0])) as Record<WorkState, number>,
  };
  const add = (v: Violation) => {
    (strict || ENFORCED_SLICES.has(sinceOf(v.id)) ? report.violations : report.pending).push(v);
  };
  const helpers = readHelpers(stateDir);
  const running = new Map<string, string>();
  const liveIds = new Set((live?.connections ?? []).filter((c) => !c.closed).map((c) => String(c.id)));

  // chat id (live or lasting) -> helper id, for the parent chains
  const byChat = new Map<string, string>();
  for (const [id, h] of Object.entries(helpers)) {
    for (const key of [h.chat?.live, h.chat?.lasting]) if (key) byChat.set(key, id);
  }

  // I2: every open session has its subagent control in force (hooks, fence, deny, off-flag, env-off; none is waived)
  for (const c of live?.connections ?? []) {
    if (c.closed || !c.control || c.control.ok !== false) continue;
    add({ id: 'I2', item: String(c.id), message: `${String(c.provider ?? 'agent')} runs with its subagent control (${String(c.control.kind)}) off: ${String(c.control.why)}` });
  }

  for (const [id, h] of Object.entries(helpers)) {
    report.items++;
    try {
      report.states[stateOf(factsOfHelper(h, liveIds.has(h.chat?.live ?? '')))]++;
    } catch (error) {
      add({ id: 'STATE', item: id, message: error instanceof Error ? error.message : String(error) });
    }
    // I13: a parent chain that ends at a root
    const parent = h.parent?.live || h.parent?.lasting;
    if (!parent) add({ id: 'I13', item: id, message: 'it has no parent chat' });
    else {
      const seen = new Set<string>([id]);
      let at = byChat.get(h.parent.live) ?? byChat.get(h.parent.lasting);
      while (at) {
        if (seen.has(at)) {
          add({ id: 'I13', item: id, message: `its parent chain loops through ${at}` });
          break;
        }
        seen.add(at);
        const up = helpers[at];
        at = up ? byChat.get(up.parent?.live ?? '') ?? byChat.get(up.parent?.lasting ?? '') : undefined;
      }
    }
    // I3: a landing entry on an item that cannot land
    if (h.landing && h.state === 'discarded') add({ id: 'I3', item: id, message: 'a discarded item still has a landing entry' });
    if (h.landing) {
      if (typeof h.landing.job !== 'number') add({ id: 'I3', item: id, message: 'its landing entry names no job' });
      // I4: queued past the deadline and nobody judged it
      if (h.landing.stage === 'queued' && !h.landing.notLandedAt && now - h.landing.queuedAt > LAND_DEADLINE_S + 90) {
        add({ id: 'I4', item: id, message: `its landing has been queued ${Math.round(now - h.landing.queuedAt)} s and is not marked not-landed` });
      }
      // I4b: a job that did not end naturally lands only when someone asked
      if ((h.state === 'stopped' || h.state === 'failed') && !h.landing.explicit) {
        add({ id: 'I4b', item: id, message: `a ${h.state} item has a landing entry nobody asked for` });
      }
      if (h.landing.stage !== 'queued') {
        const key = targetKey(h.sub?.folder || h.project);
        const other = running.get(key);
        if (other) add({ id: 'I5', item: id, message: `${other} and ${id} both land in ${key}` });
        else running.set(key, id);
      }
    }
    // I7: AIB ended a listed item's chat
    if (h.listed && h.ended) add({ id: 'I7', item: id, message: `AIB ended the chat of a listed item (${h.ended.why})` });
    // I8: stale state
    if (h.state === 'starting' && h.kind !== 'subagent' && now - h.createdAt > START_TIMEOUT_S) {
      add({ id: 'I8', item: id, message: `it has been starting for ${Math.round(now - h.createdAt)} s` });
    }
    if (live && h.kind !== 'subagent' && (h.state === 'working' || h.state === 'waiting') && h.chat?.live) {
      if (!liveIds.has(h.chat.live) && now - h.createdAt > SESSION_CONFIRM_S) {
        add({ id: 'I8', item: id, message: `it is ${h.state} but its session ${h.chat.live} is not live` });
      }
    }
  }

  for (const [id, record] of Object.entries(readSubagents(stateDir))) {
    if (helpers[id]) continue; // adopted: counted above
    const facts = factsOfSubagent(record);
    if (!facts) continue;
    report.items++;
    try {
      report.states[stateOf(facts)]++;
    } catch (error) {
      add({ id: 'STATE', item: id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return report;
}

/** The report as lines (for a failing test's message). */
export function describeReport(report: Report): string {
  const line = (v: Violation) => `${v.id}${v.item ? ` [${v.item}]` : ''}: ${v.message}`;
  return report.violations.map(line).join('\n');
}

// ---- the grep invariants (I14, I15) ----------------------------------------------------------------------------------------

/** I15 exceptions: read-only spawns that set their own environment. Listed here, not hidden (ledger). */
const GIT_SPAWN_EXCEPTIONS = ['worktrees/worktrees.ts', 'worktrees/changes.ts', 'worktrees/files.ts'];

function walk(dir: string, out: string[]): void {
  for (const entry of Deno.readDirSync(dir)) {
    const path = `${dir.replace(/[\\/]$/, '')}/${entry.name}`;
    if (entry.isDirectory) {
      if (entry.name !== 'vendor' && entry.name !== 'node_modules') walk(path, out);
    } else if (entry.name.endsWith('.ts') && !/_test\.ts$/.test(entry.name)) out.push(path);
  }
}

/**
 * I14: no `git worktree remove` call in app/server/ (a call is an argument list with 'worktree' then 'remove'; the agents' deny lists
 * are plain strings and do not match). I15: no git process is started except through worktrees.ts (gitCommand/wt.git) and the two
 * read-only exceptions. `serverRoot`: the app/server folder.
 */
export function checkSource(serverRoot: string): Violation[] {
  const out: Violation[] = [];
  const files: string[] = [];
  walk(serverRoot, files);
  const rel = (file: string) => file.slice(serverRoot.replace(/[\\/]$/, '').length + 1).replace(/\\/g, '/');
  for (const file of files) {
    const name = rel(file);
    const lines = Deno.readTextFileSync(file).split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      const at = `${name}:${i + 1}`;
      if (name !== 'worktrees/safe_remove.ts' && /['"`]worktree['"`]\s*,\s*['"`]remove['"`]/.test(line)) {
        out.push({ id: 'I14', message: `${at}: \`git worktree remove\` is called; use removeWorktreeSafe (worktrees/safe_remove.ts)` });
      }
      if (
        !GIT_SPAWN_EXCEPTIONS.includes(name) &&
        /(Deno\.Command|runProcess|spawn|execFile)\(\s*\[?\s*(['"`]git['"`]|git\b|gitPath\(\))/.test(line)
      ) {
        out.push({ id: 'I15', message: `${at}: a git process is started outside gitCommand/wt.git` });
      }
    });
  }
  return out;
}
