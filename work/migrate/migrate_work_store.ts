/**
 * One-time script (design agent-work-lifecycle S5, owner rule: migrations are scripts he runs, never app code): moves AIB's records of
 * agent work into the one record store, `work-items.json` (+ `work-history.jsonl`), in the state folder.
 *
 *   swarm-helpers.json   helpers, leads (listed chats), forks and subagent entries with their jobs[], Undo facts, landing journal,
 *                        held messages              -> items (finished subagent entries whose copy is gone -> work-history.jsonl)
 *   swarm-handoffs.json  the hand-off ledger          -> handoffs
 *   chat-picks.json      each chat's model/mode/effort -> picks
 *   landed-memo.json     landed-by-content verdicts   -> memo (a cache)
 * Not touched, by design: subagent-worktrees.json (the agent host's subagent pool; every subagent entry's `sub.record` is checked
 * against it and reported), studio-recovery-host.json (session facts; every helper chat is checked against it and reported),
 * studio-conversations.json (user marks).
 *
 * Until this script has run, AIB keeps reading and writing the four old files as it always did (an update that arrives first never
 * starts with an empty registry). The app switches to the new store when it finds work-items.json. The old files are left in place,
 * frozen, so an older AIB still reads them after a rollback; the new app ignores them.
 *
 * HOW TO RUN IT (from the repo folder, C:\Users\sirku\Documents\Codex\AIB; the same on Windows, macOS, Linux):
 *   1. Quit AIB (window and tray icon) and wait a few seconds. The script refuses while AIB, its keeper or the WSL helper run
 *      (it names the process and never kills anything).
 *   2. Look first (writes nothing, not even the backup):
 *        deno run -A work/migrate/migrate_work_store.ts --dry-run
 *   3. Do it:
 *        deno run -A work/migrate/migrate_work_store.ts
 *      It copies the old files to <state>/backups/work-store-<time>/ first, writes the store, reads it back through the app's own
 *      reader and compares every record with the old file; if anything differs it removes the new file again (the old files stay in
 *      use) and says what. A second run says "already migrated" and changes nothing.
 *   Rollback: delete work-items.json (and work-history.jsonl); the old files are as they were at the migration.
 *
 * Options: --dry-run, --state <folder> (default: this PC's AIB data folder), --json (the report as JSON), --keep-going (skip the
 * running-process check; tests). Exit code 0 = done / plan printed / already migrated, 1 = refused or failed (nothing changed).
 */
import { writeJsonAtomic } from '../../app/server/core/fs.ts';
import {
  compactDoc,
  historyGet,
  HISTORY_FILE,
  LEGACY,
  MAX_BYTES,
  MAX_ITEMS,
  readSection,
  SECTIONS,
  type Section,
  WORK_FILE,
  type WorkDoc,
  writeHistory,
} from '../../app/server/lifecycle/store.ts';
import { dumpJson, readJsonFile } from '../../app/server/state/json.ts';
import { pathOf, userStateDir } from '../../app/server/state/paths.ts';
import { findHolders, type ProcInfo, realLister } from './rename_data_folder.ts';

type Dict = Record<string, any>;
const isDict = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v);

export interface Report {
  state: string;
  alreadyMigrated: boolean;
  files: { name: string; present: boolean; bytes: number; status: string }[];
  items: {
    total: number;
    helpers: number;
    leads: number;
    forks: number;
    subagents: number;
    byState: Record<string, number>;
    withJobs: number;
    jobsInList: number;
    withUndo: number;
    landings: number;
    heldMessages: number;
    withNotes: number;
  };
  handoffs: number;
  picks: number;
  memo: { kept: number; dropped: number };
  /** After the bounds are applied: how many entries stay in work-items.json and how many go to work-history.jsonl. */
  live: number;
  history: number;
  liveBytes: number;
  /** Cross-checks (information, nothing is changed because of them). */
  checks: { subagentsWithoutPoolRecord: number; helperChatsNotInRecoveryFile: number; recoveryConversations: number; orphanHandoffs: number };
  /** Records that could not be mapped one to one: kept verbatim in work-items.json under `unmapped`, never dropped. */
  unmapped: { section: string; id: string; why: string }[];
  problems: string[];
}

export interface Plan {
  doc: WorkDoc;
  moved: Dict[];
  report: Report;
  /** sha-256 over the old files (what migratedFrom says). */
  from: string;
  sources: Record<Section, Dict>;
}

const ENC = new TextEncoder();

async function sha256(bytes: Uint8Array[]): Promise<string> {
  const all = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of bytes) {
    all.set(b, at);
    at += b.length;
  }
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function readOld(state: string, section: Section): { status: string; bytes: number; records: Dict; raw: Uint8Array | null } {
  const legacy = LEGACY[section];
  const file = pathOf(state, legacy.file);
  let raw: Uint8Array;
  try {
    raw = Deno.readFileSync(file);
  } catch {
    return { status: 'missing', bytes: 0, records: {}, raw: null };
  }
  const [status, doc] = readJsonFile(file);
  if (status !== 'ok') return { status, bytes: raw.length, records: {}, raw };
  if (!isDict(doc) || !isDict(doc[legacy.key])) return { status: 'unexpected shape', bytes: raw.length, records: {}, raw };
  return { status: 'ok', bytes: raw.length, records: doc[legacy.key], raw };
}

/** Which of an item's facts a migration must keep exactly (everything but the text that the bounds may shorten). */
const FACTS = [
  'id', 'kind', 'title', 'project', 'parent', 'chat', 'picked_by', 'rule', 'why', 'worktree', 'landing', 'state', 'reason', 'createdAt',
  'turnEndedAt', 'cursor', 'merge', 'jobs', 'endedAt', 'cleanedAt', 'named', 'ended', 'listed', 'byUser', 'listedAt', 'archivedWithMain',
  'fork', 'waitingMessages',
];

function factsOf(h: Dict): string {
  const out: Dict = {};
  for (const k of FACTS) if (h[k] !== undefined) out[k] = h[k];
  if (isDict(h.sub)) out.sub = { ...h.sub, kept: undefined, keptCount: undefined, keptLen: Array.isArray(h.sub.kept) ? Math.min(h.sub.kept.length, 50) : undefined };
  out.reports = Array.isArray(h.reports) ? h.reports.map((r: Dict) => [r?.n, r?.at, r?.delivered, r?.how]) : undefined;
  out.notes = undefined; // delivered notes may be dropped by the bounds; undelivered ones are checked below
  out.undelivered = Array.isArray(h.notes) ? h.notes.filter((n: Dict) => !n?.delivered).length : 0;
  // a walk through jobs / merge for the facts only: a list of files is capped (count + first 50)
  return dumpJson(out).replaceAll(/"filesCount":\d+,?/g, '');
}

/** Read the old files and make the store document, the history lines and the report. Reads only. */
export async function plan(state: string): Promise<Plan> {
  const report: Report = {
    state,
    alreadyMigrated: false,
    files: [],
    items: {
      total: 0, helpers: 0, leads: 0, forks: 0, subagents: 0, byState: {}, withJobs: 0, jobsInList: 0, withUndo: 0, landings: 0,
      heldMessages: 0, withNotes: 0,
    },
    handoffs: 0,
    picks: 0,
    memo: { kept: 0, dropped: 0 },
    live: 0,
    history: 0,
    liveBytes: 0,
    checks: { subagentsWithoutPoolRecord: 0, helperChatsNotInRecoveryFile: 0, recoveryConversations: 0, orphanHandoffs: 0 },
    unmapped: [],
    problems: [],
  };
  const sources = {} as Record<Section, Dict>;
  const raws: Uint8Array[] = [];
  for (const s of SECTIONS) {
    const r = readOld(state, s);
    report.files.push({ name: LEGACY[s].file, present: r.status !== 'missing', bytes: r.bytes, status: r.status });
    if (r.status !== 'ok' && r.status !== 'missing') report.problems.push(`${LEGACY[s].file}: ${r.status}`);
    sources[s] = r.records;
    raws.push(ENC.encode(LEGACY[s].file + ':'), r.raw ?? new Uint8Array());
  }
  const from = await sha256(raws);
  const doc: WorkDoc = { version: 1, migratedFrom: from, migratedAt: Date.now() / 1000, items: {}, handoffs: {}, picks: {}, memo: {} };
  const unmapped: Dict[] = [];
  const note = (section: string, id: string, why: string, value: unknown) => {
    report.unmapped.push({ section, id, why });
    unmapped.push({ section, id, why, value });
  };

  // items
  const it = report.items;
  const ids = new Set<string>();
  for (const [key, h] of Object.entries(sources.items)) {
    if (!isDict(h)) { note('items', key, 'not an object', h); continue; }
    if (typeof h.id !== 'string' || !h.id) { note('items', key, 'no id', h); continue; }
    if (h.id !== key) { note('items', key, `key differs from its id ${h.id}`, h); continue; }
    if (ids.has(h.id)) { note('items', key, 'duplicate id', h); continue; }
    ids.add(h.id);
    doc.items[key] = structuredClone(h);
    it.total++;
    if (h.kind === 'subagent') it.subagents++;
    else {
      it.helpers++;
      if (h.listed) it.leads++;
      if (h.fork) it.forks++;
    }
    it.byState[String(h.state)] = (it.byState[String(h.state)] ?? 0) + 1;
    if (Array.isArray(h.jobs) && h.jobs.length) { it.withJobs++; it.jobsInList += h.jobs.length; }
    if (h.merge?.undo || (Array.isArray(h.jobs) && h.jobs.some((j: Dict) => j?.merge?.undo))) it.withUndo++;
    if (h.landing) it.landings++;
    if (Array.isArray(h.waitingMessages)) it.heldMessages += h.waitingMessages.length;
    if (Array.isArray(h.notes) && h.notes.some((n: Dict) => !n?.delivered)) it.withNotes++;
    if (typeof h.state !== 'string') report.problems.push(`item ${h.id} has no state`);
  }

  // handoffs
  for (const [id, v] of Object.entries(sources.handoffs)) {
    if (!isDict(v) || !isDict(v.to)) { note('handoffs', id, 'no "to" (the old reader skips it too)', v); continue; }
    doc.handoffs[id] = v;
    report.handoffs++;
    if (!ids.has(id)) report.checks.orphanHandoffs++;
  }
  // picks
  for (const [k, v] of Object.entries(sources.picks)) {
    if (!isDict(v) || !(v.model || v.mode || v.effort)) { note('picks', k, 'no model, mode or effort', v); continue; }
    doc.picks[k] = v;
    report.picks++;
  }
  // memo (a cache: an entry the app would not load is dropped, not "unmapped")
  for (const [k, m] of Object.entries(sources.memo)) {
    if (isDict(m) && typeof m.tip === 'string' && typeof m.main === 'string' && isDict(m.verdict) && typeof m.verdict.landed === 'boolean') {
      doc.memo[k] = m;
      report.memo.kept++;
    } else report.memo.dropped++;
  }
  if (unmapped.length) (doc as unknown as Dict).unmapped = unmapped;

  // cross-checks against the files that are not moved
  try {
    const pool = readJsonFile(pathOf(state, 'subagent-worktrees.json'));
    const records = pool[0] === 'ok' && isDict(pool[1]) && isDict((pool[1] as Dict).subagents) ? (pool[1] as Dict).subagents : null;
    if (records) {
      for (const h of Object.values(doc.items)) {
        // a finished entry's pool record is removed when it lands: only a live one (not merged/discarded) must still have it
        if (h.kind === 'subagent' && h.state !== 'merged' && h.state !== 'discarded' && !records[String(h.sub?.record ?? h.id)]) {
          report.checks.subagentsWithoutPoolRecord++;
        }
      }
    }
    const rec = readJsonFile(pathOf(state, 'studio-recovery-host.json'));
    if (rec[0] === 'ok' && isDict(rec[1]) && Array.isArray((rec[1] as Dict).conversations)) {
      const known = new Set((rec[1] as Dict).conversations.map((c: Dict) => `${c.provider}:${c.sessionId}`));
      report.checks.recoveryConversations = known.size;
      for (const h of Object.values(doc.items)) {
        if (h.kind !== 'subagent' && h.chat?.lasting && !known.has(h.chat.lasting) && (h.listed || !['merged', 'discarded'].includes(h.state))) {
          report.checks.helperChatsNotInRecoveryFile++;
        }
      }
    }
  } catch { /* checks are information only */ }

  // the bounds, the same rule the app applies on every write
  const moved = compactDoc(doc);
  report.history = moved.length;
  report.live = Object.keys(doc.items).length;
  report.liveBytes = dumpJson(doc).length;
  return { doc, moved, report, from, sources };
}

/** Compare the new store with the old records: every valid old record is there with its facts. Returns what differs. */
export function compare(sources: Record<Section, Dict>, items: Dict, history: (id: string) => Dict | null, doc: Dict): string[] {
  const bad: string[] = [];
  const sameId = new Set<string>();
  for (const [id, old] of Object.entries(sources.items)) {
    if (!isDict(old) || old.id !== id) continue;
    const now = items[id] ?? history(id);
    if (!now) { bad.push(`item ${id} is in neither work-items.json nor work-history.jsonl`); continue; }
    sameId.add(id);
    if (factsOf(old) !== factsOf(now)) bad.push(`item ${id} differs from the old record`);
    if (items[id] && history(id) && !isDict(history(id))) bad.push(`item ${id}: bad history line`);
  }
  for (const [id, v] of Object.entries(sources.handoffs)) {
    if (!isDict(v) || !isDict(v.to)) continue;
    if (dumpJson(doc.handoffs?.[id]) !== dumpJson(v)) bad.push(`handoff ${id} differs`);
  }
  for (const [k, v] of Object.entries(sources.picks)) {
    if (!isDict(v) || !(v.model || v.mode || v.effort)) continue;
    if (dumpJson(doc.picks?.[k]) !== dumpJson(v)) bad.push(`picks of ${k} differ`);
  }
  return bad;
}

export interface Deps {
  lister: () => Promise<ProcInfo[]>;
  now: () => Date;
  say: (line: string) => void;
}

const stamp = (d: Date) => d.toISOString().replaceAll(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');

/** Print the report in words. */
export function describe(r: Report): string[] {
  const out: string[] = [];
  out.push(`State folder: ${r.state}`);
  for (const f of r.files) out.push(`  ${f.name.padEnd(22)} ${f.present ? `${(f.bytes / 1024).toFixed(1)} KB` : 'not there'}${f.status === 'ok' || f.status === 'missing' ? '' : ' (' + f.status + ')'}`);
  const i = r.items;
  out.push(`Entries: ${i.total} (${i.helpers} helpers incl. ${i.leads} listed leads and ${i.forks} forks, ${i.subagents} subagents)`);
  out.push(`  by state: ${Object.entries(i.byState).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  out.push(`  with jobs[]: ${i.withJobs} (${i.jobsInList} earlier jobs), with Undo facts: ${i.withUndo}, landings queued or journaled: ${i.landings}, held messages: ${i.heldMessages}, with undelivered notes: ${i.withNotes}`);
  out.push(`Hand-offs: ${r.handoffs}, chat picks: ${r.picks}, landed verdicts: ${r.memo.kept} (${r.memo.dropped} not loadable, dropped)`);
  out.push(`After the bounds (${MAX_ITEMS} entries, ${MAX_BYTES / 1024} KB): ${r.live} entries stay in work-items.json (${(r.liveBytes / 1024).toFixed(1)} KB), ${r.history} go to work-history.jsonl`);
  out.push(`Checks: ${r.checks.subagentsWithoutPoolRecord} unfinished subagent entries have no record in subagent-worktrees.json; ${r.checks.helperChatsNotInRecoveryFile} open helper chats are not in studio-recovery-host.json (${r.checks.recoveryConversations} conversations there); ${r.checks.orphanHandoffs} hand-offs name an entry that is gone (kept)`);
  if (r.unmapped.length) {
    out.push(`CANNOT MAP ${r.unmapped.length} record(s) (kept as they are under "unmapped" in work-items.json):`);
    for (const u of r.unmapped.slice(0, 50)) out.push(`  ${u.section} ${u.id}: ${u.why}`);
  } else out.push('Every record maps.');
  for (const p of r.problems) out.push(`PROBLEM: ${p}`);
  return out;
}

async function main(): Promise<number> {
  return await go(Deno.args, { lister: realLister, now: () => new Date(), say: (l) => console.log(l) });
}

export async function go(argv: string[], deps: Deps): Promise<number> {
  let dryRun = false, json = false, keepGoing = false, state = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') dryRun = true;
    else if (a === '--json') json = true;
    else if (a === '--keep-going') keepGoing = true;
    else if (a === '--state') state = argv[++i] ?? '';
    else {
      deps.say(`Unknown option: ${a}\nusage: deno run -A work/migrate/migrate_work_store.ts [--dry-run] [--state <folder>] [--json]`);
      return 1;
    }
  }
  const r = await migrate({ state: state || userStateDir(), dryRun, keepGoing, json }, deps);
  return r.code;
}

const exists = (p: string) => {
  try {
    Deno.statSync(p);
    return true;
  } catch {
    return false;
  }
};

export async function migrate(opts: { state: string; dryRun: boolean; keepGoing?: boolean; json?: boolean }, deps: Deps): Promise<{ code: number; report?: Report }> {
  const { state, dryRun } = opts;
  const say = deps.say;
  if (!exists(state)) { say(`REFUSED: ${state} does not exist.`); return { code: 1 }; }
  if (exists(pathOf(state, WORK_FILE))) {
    say(`Already migrated: ${pathOf(state, WORK_FILE)} exists. Nothing to do.`);
    return { code: 0 };
  }
  if (!opts.keepGoing) {
    const holders = findHolders(await deps.lister(), state, true, [Deno.pid]);
    if (holders.length) {
      say('REFUSED: AIB (or its keeper or WSL helper) is running. Quit it, wait a few seconds, then run this again. Not touched:');
      for (const h of holders) say(`  pid ${h.p.pid} ${h.p.name}: ${h.why}`);
      return { code: 1 };
    }
  }
  const p = await plan(state);
  const lines = describe(p.report);
  if (opts.json) say(JSON.stringify(p.report, null, 2));
  else for (const l of lines) say(l);
  if (p.report.problems.length) {
    say('REFUSED: an old file cannot be read; nothing was changed (AIB keeps using the old files as they are).');
    return { code: 1, report: p.report };
  }
  if (dryRun) {
    say('Dry run: nothing was written.');
    return { code: 0, report: p.report };
  }
  // 1. backup
  const backup = pathOf(state, 'backups', `work-store-${stamp(deps.now())}`);
  Deno.mkdirSync(backup, { recursive: true });
  for (const s of SECTIONS) {
    const src = pathOf(state, LEGACY[s].file);
    if (!exists(src)) continue;
    Deno.copyFileSync(src, pathOf(backup, LEGACY[s].file));
    if (Deno.statSync(pathOf(backup, LEGACY[s].file)).size !== Deno.statSync(src).size) {
      say(`REFUSED: the backup copy of ${LEGACY[s].file} is not the same size. Nothing was changed.`);
      return { code: 1, report: p.report };
    }
  }
  say(`Backup: ${backup}`);
  // 2. history first (an interrupted run leaves history lines that nothing uses; the next run writes them again, the newest line wins)
  const history = pathOf(state, HISTORY_FILE);
  if (exists(history)) Deno.renameSync(history, pathOf(backup, HISTORY_FILE + '.before'));
  writeHistory(state, p.moved);
  // 3. the store (atomic: the app switches to it when the file is there)
  writeJsonAtomic(pathOf(state, WORK_FILE), null, { prefix: '.work-items-', suffix: '.tmp', text: dumpJson(p.doc) });
  // 4. read it back the way the app does and compare with the old files
  const back = readSection(state, 'items');
  const bad = compare(p.sources, back, (id) => historyGet(state, id), {
    handoffs: readSection(state, 'handoffs'),
    picks: readSection(state, 'picks'),
  });
  if (Object.keys(back).length !== p.report.live) bad.push(`work-items.json holds ${Object.keys(back).length} entries, expected ${p.report.live}`);
  if (bad.length) {
    Deno.removeSync(pathOf(state, WORK_FILE));
    say(`FAILED: the new store did not match the old files, so it was removed again (AIB keeps using the old files). ${bad.length} difference(s):`);
    for (const b of bad.slice(0, 30)) say('  ' + b);
    return { code: 1, report: p.report };
  }
  say(`Done: ${p.report.live} entries in ${WORK_FILE}, ${p.report.history} in ${HISTORY_FILE}; every record read back and compared.`);
  say('The old files stay where they are (frozen; the new AIB ignores them). Start AIB.');
  return { code: 0, report: p.report };
}

if (import.meta.main) Deno.exit(await main());
