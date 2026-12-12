/**
 * The project right panel's Changes tab (design project-right-panel, slice S2): ONE read for the whole project.
 *
 *   main      the project folder: its uncommitted changes (what the old per-chat tab showed for a folder chat).
 *   sections  one per worktree in use by an ACTIVE subagent or helper of the project (a running one, or one that finished and waits to
 *             land). The diff base is the worktree's own snapshot S (HEAD plus main's uncommitted edits at the moment it was made), so
 *             main's edits are not repeated in every section. Sources: <state>/subagent-worktrees.json (AIB's records) and the
 *             swarm registry (swarm-helpers.json: helpers and the landing state of subagents). Spare, preparing and prepared worktrees
 *             hold no work and are never listed; a landed one is gone.
 *   left      worktrees whose work never landed (stopped, refused landing, files kept), only with changes in them. The OWNER does
 *             nothing with them (owner rule 2026-11-24): the swarm hands each to a main agent (swarm/handoff.ts), and each entry
 *             says who has it (`handler`) so the page can show one quiet line "Being handled by <chat>". No buttons.
 *
 * A folded section only reads its numbers (changes.ts getCounts); its file list comes when it is unfolded. The runs of git go one after
 * another, never in parallel. A section is named to the page by its record id, never by a path; the page asks a worktree's diff by
 * (section id, repository path) and the path of the worktree comes from the record. A WSL project has no subagent worktrees today: only
 * main, read with ONE helper call (`changes.many`).
 */
import { isDict } from '../core/py.ts';
import * as osp from '../platform/ospath.ts';
import { docRows } from '../docs/rows.ts';
import type { Helper } from '../swarm/registry.ts';
import type { Handoff } from '../swarm/handoff.ts';
import type { SubagentRecord } from '../subagents/service.ts';
import { notReady, wslHost, wslLoc } from '../wsl/access.ts';
import { WslHelperError } from '../wsl/contract.ts';
import { branchOf, repoBranch } from './chat_folders.ts';
import * as changes from './changes.ts';
import { branchLanded } from './landed.ts';
import * as wt from './worktrees.ts';
import { porcelainPaths } from './merge.ts';

type Json = Record<string, unknown>;

export interface Target {
  /** The record id (the subagent record's id, which is also its swarm entry's id; a helper's swarm id). Never a path. */
  id: string;
  kind: 'subagent' | 'helper';
  name: string;
  parent: { live: string; lasting: string };
  provider: string;
  branch: string;
  path: string;
  /** The diff base: the worktree's snapshot S ('' for an old record: then the worktree's own HEAD). */
  base: string;
  /** 'active': at work, or finished and waiting to land. 'left': its work never landed. */
  state: 'active' | 'left';
  /** Why it is left over: stopped / refused (a landing that did not go through) / kept (files AIB did not land). */
  why: '' | 'stopped' | 'refused' | 'kept';
  /** Still being worked on (not only waiting to land): it is listed even with no changes yet. */
  working: boolean;
}

const same = (a: string, b: string) => !!a && !!b && osp.normcase(osp.normpath(a)) === osp.normcase(osp.normpath(b));
const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);

/**
 * The worktrees of this project, in a stable order (oldest first). `folders`: the project folder and its repository root.
 * Spares and not-yet-bound worktrees are left out; so are landed ones and empty orphans.
 */
export function worktreeTargets(
  folders: string[],
  subs: Record<string, SubagentRecord>,
  helpers: Helper[],
  exists: (path: string) => boolean = (p) => osp.isdir(p),
): Target[] {
  const mine = (project: unknown) => folders.some((f) => same(String(project ?? ''), f));
  const out: (Target & { at: number })[] = [];
  const byId = new Map(helpers.map((h) => [h.id, h]));
  for (const rec of Object.values(subs)) {
    if (!isDict(rec) || rec.kind !== 'subagent' || !rec.path || !mine(rec.project || rec.folder)) continue;
    if (rec.state === 'spare' || rec.state === 'preparing' || rec.state === 'prepared') continue; // no work yet
    const h = byId.get(rec.id);
    const verdict = classify(rec.state, h);
    if (!verdict || !exists(rec.path)) continue;
    out.push({
      id: rec.id,
      kind: 'subagent',
      name: clean(rec.description || rec.agentType || 'subagent'),
      parent: { live: rec.chat || '', lasting: rec.lasting || '' },
      provider: '',
      branch: rec.branch || '',
      path: rec.path,
      base: rec.snapshot || '',
      ...verdict,
      at: rec.createdAt || 0,
    });
    byId.delete(rec.id);
  }
  for (const h of helpers) {
    if (h.kind === 'subagent' || !h.worktree?.path || !mine(h.project || h.worktree.landOn)) continue;
    const verdict = classify(h.state === 'starting' || h.state === 'working' || h.state === 'waiting' ? 'running' : 'done', h);
    if (!verdict || !exists(h.worktree.path)) continue;
    out.push({
      id: h.id,
      kind: 'helper',
      name: clean(h.title || 'helper'),
      parent: { live: h.parent?.live || '', lasting: h.parent?.lasting || '' },
      provider: h.chat?.provider || '',
      branch: h.worktree.branch || '',
      path: h.worktree.path,
      base: h.worktree.start || '',
      ...verdict,
      at: h.createdAt || 0,
    });
  }
  out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  return out.map(({ at: _at, ...t }) => t);
}

/** Active, left over, or neither (landed / nothing there). `recState`: AIB record's state; h: the swarm entry. */
function classify(recState: string, h: Helper | undefined): Pick<Target, 'state' | 'why' | 'working'> | null {
  const kept = !!h?.sub?.kept?.length;
  // AIB's own landing record is authoritative: landed work is gone, even when scratch files (test logs) stayed in its worktree
  if (h?.state === 'merged') return null;
  if (recState === 'running' || recState === 'user-hook') return { state: 'active', why: '', working: true };
  if (h?.state === 'failed') return { state: 'left', why: 'refused', working: false };
  if (h?.state === 'stopped' || recState === 'stopped') return { state: 'left', why: 'stopped', working: false };
  if (kept) return { state: 'left', why: 'kept', working: false };
  return { state: 'active', why: '', working: false }; // finished, waits to land
}

export interface Args {
  /** The chat the page names (any chat of the project): the project folder comes from it, never from a path. */
  folder: string;
  stateDir: string | null;
  subs: Record<string, SubagentRecord>;
  helpers: Helper[];
  /** Sections the user folded (default open), and left-over ones the user unfolded (default folded). Main is always read in full. */
  fold: Set<string>;
  unfold: Set<string>;
  /** Main only ("Show the next 300" asks for main's next page: no worktree is read). */
  onlyMain?: boolean;
  /** The hand-over ledger (swarm/handoff.ts): which chat has each left-over piece of work. */
  handoffs?: Record<string, Handoff>;
}

interface Counts {
  files: number;
  added: number;
  removed: number;
  partial?: boolean;
}

function countsOf(r: Json | null | undefined): Counts {
  const t = isDict(r) && isDict(r.totals) ? r.totals : isDict(r) ? r : {};
  const n = (v: unknown) => Math.max(0, Number(v) || 0);
  const out: Counts = { files: n(t.files), added: n(t.added), removed: n(t.removed) };
  if (t.partial) out.partial = true;
  return out;
}

/** One section of the answer: its head facts, its numbers, and (unfolded) its files. */
function section(t: Omit<Partial<Target>, 'kind'> & { id: string; kind: string; name: string }, expanded: boolean, result: Json | null): Json {
  const out: Json = {
    id: t.id,
    kind: t.kind,
    name: t.name,
    parent: t.parent ?? null,
    provider: t.provider ?? '',
    branch: t.branch ?? '',
    state: t.state ?? 'active',
    why: t.why ?? '',
    working: !!t.working,
    expanded,
    git: !!(result && result.git),
    counts: countsOf(result),
  };
  if (expanded && result) out.changes = result;
  return out;
}

/** Left-over worktrees' counts, by worktree path: valid while the signature (its HEAD, its index time, its folder time) stays. */
const LEFT = new Map<string, { sig: string; base: string; result: Awaited<ReturnType<typeof changes.getCounts>> | null }>();
/** Git runs made for left-over worktrees (a test reads it: an unchanged one is not counted again). */
export const leftCounted = { n: 0 };

/** What changes when a worktree's work does: where HEAD points, the index's mtime, the folder's mtime. '' when it cannot be read. */
export function leftSignature(path: string): string {
  const primed = PRIMED.get(path);
  if (primed !== undefined) {
    PRIMED.delete(path);
    return primed;
  }
  try {
    const dotgit = osp.join(path, '.git');
    let gitdir = dotgit;
    if (Deno.statSync(dotgit).isFile) {
      const m = /^gitdir:\s*(.+)$/m.exec(Deno.readTextFileSync(dotgit));
      if (!m) return '';
      gitdir = osp.isabs(m[1].trim()) ? m[1].trim() : osp.join(path, m[1].trim());
    }
    const time = (p: string) => {
      try {
        return String(Deno.statSync(p).mtime?.getTime() ?? 0);
      } catch {
        return '0';
      }
    };
    let head = '';
    try {
      head = Deno.readTextFileSync(osp.join(gitdir, 'HEAD')).trim();
      const ref = /^ref:\s*(.+)$/.exec(head);
      if (ref) head += '=' + Deno.readTextFileSync(osp.join(gitdir, ref[1].trim())).trim();
    } catch { /* a ref in packed-refs: the HEAD text alone then */ }
    return [head, time(osp.join(gitdir, 'index')), time(path)].join('|');
  } catch {
    return '';
  }
}

/** Same as leftSignature, read with async calls (they overlap on the OS's own threads: 90 cold worktree folders cost ~15 ms each one by one). */
async function leftSignatureAsync(path: string): Promise<string> {
  try {
    const dotgit = osp.join(path, '.git');
    let gitdir = dotgit;
    if ((await Deno.stat(dotgit)).isFile) {
      const m = /^gitdir:\s*(.+)$/m.exec(await Deno.readTextFile(dotgit));
      if (!m) return '';
      gitdir = osp.isabs(m[1].trim()) ? m[1].trim() : osp.join(path, m[1].trim());
    }
    const time = async (p: string) => {
      try {
        return String((await Deno.stat(p)).mtime?.getTime() ?? 0);
      } catch {
        return '0';
      }
    };
    let head = '';
    try {
      head = (await Deno.readTextFile(osp.join(gitdir, 'HEAD'))).trim();
      const ref = /^ref:\s*(.+)$/.exec(head);
      if (ref) head += '=' + (await Deno.readTextFile(osp.join(gitdir, ref[1].trim()))).trim();
    } catch { /* a ref in packed-refs: the HEAD text alone then */ }
    return [head, await time(osp.join(gitdir, 'index')), await time(path)].join('|');
  } catch {
    return '';
  }
}

/** Signatures read ahead of one listing, all at once; the listing's first leftSignature of each path takes its value. */
const PRIMED = new Map<string, string>();

async function primeSignatures(paths: string[]): Promise<void> {
  PRIMED.clear();
  const sigs = await Promise.all(paths.map(leftSignatureAsync));
  paths.forEach((p, i) => PRIMED.set(p, sigs[i]));
}

/** Definite verdicts of left-over worktrees, by worktree path: valid while its signature and main's tip stay. */
const LANDED = new Map<string, { sig: string; tip: string; verdict: LeftVerdict }>();
/** Landed checks made for left-over worktrees (a test reads it: an unchanged one is not checked again). */
export const landedChecked = { n: 0 };
/** One check may take this long; a slower one is unknown (and so not listed) until a later poll. */
export const LANDED_CHECK_MS = 20_000;
/**
 * One listing waits this long for NEW checks (a request never waits for git: the checks go on in the background, a few at a time, and
 * are kept, on disk too, so the next poll has them); cached verdicts cost nothing.
 */
export const LISTING_BUDGET_MS = 700;
/** Checks that run at once (each one is a handful of git processes). */
const CHECKS_AT_ONCE = 2;
const FLIGHT = new Map<string, Promise<LeftVerdict>>();
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(run: () => Promise<T>): Promise<T> {
  if (running >= CHECKS_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await run();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Every local branch's commit id, by ONE git call (a listing of 90 builders asked 3 calls each). */
export async function headTips(top: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const done = await wt.git(['for-each-ref', '--format=%(refname:short)%09%(objectname)', 'refs/heads'], top, { check: false });
  if (done.returncode !== 0) return out;
  for (const line of done.stdout.split('\n')) {
    const tab = line.lastIndexOf('\t');
    if (tab > 0) out.set(line.slice(0, tab), line.slice(tab + 1).trim());
  }
  return out;
}

// ---- the left-over cache on disk: a restart does not decide 90 builders again --------------------------------------------
let leftFile: string | null = null;
let leftTimer: ReturnType<typeof setTimeout> | null = null;

/** Keep the left-over verdicts and counts in `file` (loaded now); null: memory only. */
export function useLeftCache(file: string | null): void {
  leftFile = file;
  LANDED.clear();
  LEFT.clear();
  if (!file) return;
  try {
    const raw = JSON.parse(Deno.readTextFileSync(file));
    if (raw?.v !== 1) return;
    for (const [k, v] of Object.entries(raw.verdicts ?? {}) as [string, { sig: string; tip: string; verdict: LeftVerdict }][]) {
      if (v && typeof v.sig === 'string' && typeof v.tip === 'string' && (v.verdict === 'landed' || v.verdict === 'unlanded')) LANDED.set(k, v);
    }
    for (const [k, v] of Object.entries(raw.counts ?? {}) as [string, { sig: string; base: string; result: never }][]) {
      if (v && typeof v.sig === 'string' && typeof v.base === 'string') LEFT.set(k, v);
    }
  } catch { /* none yet, or unreadable: start empty */ }
}

function saveLeft(): void {
  if (!leftFile || leftTimer) return;
  leftTimer = setTimeout(() => {
    leftTimer = null;
    try {
      const file = leftFile;
      if (!file) return;
      const tmp = `${file}.${Deno.pid}.tmp`;
      Deno.writeTextFileSync(tmp, JSON.stringify({ v: 1, verdicts: Object.fromEntries(LANDED), counts: Object.fromEntries(LEFT) }));
      Deno.renameSync(tmp, file);
    } catch { /* a hint */ }
  }, 1500);
  Deno.unrefTimer(leftTimer as unknown as number);
}

/**
 * landed    its work is in main (a "AIB: subagent <title>" commit, or landed.ts says so): never listed.
 * unlanded  a positive finding that work is NOT in main: listed.
 * unknown   not checked yet, errored, timed out, or the branch is gone: NOT listed (owner 2026-11-24: ~50 landed builders were listed).
 */
export type LeftVerdict = 'landed' | 'unlanded' | 'unknown';

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** True when main holds AIB's own squashed landing "AIB: subagent <title>", whatever paths it touched. */
async function squashedInMain(top: string, target: string, title: string): Promise<boolean> {
  const want = 'aib: subagent ' + squash(title);
  if (want.length <= 'aib: subagent '.length) return false;
  const grep = '--grep=AIB: subagent ' + title.replace(/\s+/g, ' ').trim().slice(0, 100);
  const text = (await wt.git(['log', '--format=%s', '-i', '--fixed-strings', grep, `refs/heads/${target}`], top, { check: false })).stdout;
  return text.split('\n').map(squash).some((s) => s === want || s.startsWith(want));
}

/**
 * Is a left-over worktree's work in the project's main branch? (landed.ts: by content, never by ancestry.) Only a positive "not in
 * main" is 'unlanded'; whatever could not be decided is 'unknown'. A folder with edits of its own (uncommitted or untracked) is
 * 'unlanded' even when its commits landed, except a 'kept' one, whose untracked scratch files are what AIB kept. `top`: the
 * repository's top folder. `deadline`: no new check starts after this time (unknown).
 */
export async function leftVerdict(
  t: Target,
  top: string,
  deadline = Infinity,
  heads?: Map<string, string>,
  waitMs = LANDED_CHECK_MS,
): Promise<LeftVerdict> {
  try {
    if (!top || !t.branch) return 'unknown';
    const refs = heads ?? await headTips(top);
    const target = refs.has('main') ? 'main' : refs.has('master') ? 'master' : '';
    if (!target) return 'unknown';
    const tip = refs.get(target)!;
    if (!refs.get(t.branch)) return 'unknown'; // the branch is gone: nothing to show
    const sig = leftSignature(t.path);
    const hit = LANDED.get(t.path);
    if (sig && hit && hit.sig === sig && hit.tip === tip) return hit.verdict;
    // landed work stays landed while main grows; an unlanded verdict of an older main is only shown while the new one is being decided
    if (sig && hit && hit.sig === sig && hit.verdict === 'landed') return 'landed';
    const stale: LeftVerdict = sig && hit && hit.sig === sig ? hit.verdict : 'unknown';
    const key = `${t.path}\0${sig}\0${tip}`;
    let run = FLIGHT.get(key);
    if (!run && Date.now() > deadline) return stale; // no new check starts after the deadline
    if (!run) {
      landedChecked.n++;
      run = slot(async () => {
        const squashed = await squashedInMain(top, target, t.name);
        if (squashed) return 'landed' as LeftVerdict;
        const verdict = await branchLanded(top, t.branch, target, { title: t.name });
        if (verdict.why === 'unknown') return 'unknown' as LeftVerdict;
        if (!verdict.landed) return 'unlanded' as LeftVerdict;
        if (t.why === 'kept') return 'landed' as LeftVerdict;
        return (await porcelainPaths(t.path)).size === 0 ? 'landed' as LeftVerdict : 'unlanded' as LeftVerdict;
      }).catch((): LeftVerdict => 'unknown').then((verdict) => {
        // the answer is kept even when the request that asked has given up: the next poll finds it
        if (verdict === 'unlanded') void leftCounts(t, 0); // its numbers are what the listing shows next: counted in the background too
        if (verdict !== 'unknown' && sig) {
          LANDED.set(t.path, { sig, tip, verdict });
          while (LANDED.size > 400) LANDED.delete(LANDED.keys().next().value as string);
          saveLeft();
        }
        return verdict;
      }).finally(() => FLIGHT.delete(key));
      FLIGHT.set(key, run);
    }
    const wait = Date.now() > deadline ? 0 : Math.min(waitMs, deadline - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const verdict = await Promise.race([
      run,
      new Promise<LeftVerdict>((resolve) => {
        timer = setTimeout(() => resolve(stale), wait);
      }),
    ]).finally(() => clearTimeout(timer));
    return verdict;
  } catch {
    return 'unknown'; // cannot tell: not listed
  }
}

const COUNTING = new Map<string, Promise<unknown>>();

/** A left-over worktree's numbers: kept by its signature; a new count runs in the background (a few at a time) and is waited for until `deadline`. */
async function leftCounts(t: Target, deadline = Infinity) {
  const sig = leftSignature(t.path);
  const hit = LEFT.get(t.path);
  if (sig && hit && hit.sig === sig && hit.base === t.base) return hit.result;
  const key = `${t.path}|${sig}|${t.base}`;
  let run = COUNTING.get(key) as Promise<Awaited<ReturnType<typeof changes.getCounts>> | null> | undefined;
  if (!run) {
    leftCounted.n++;
    run = slot(() => changes.getCounts(t.path, t.base || null)).catch(() => null).then((result) => {
      if (sig && result) { // a failed count is asked again, never kept
        LEFT.set(t.path, { sig, base: t.base, result });
        while (LEFT.size > 400) LEFT.delete(LEFT.keys().next().value as string);
        saveLeft();
      }
      return result;
    }).finally(() => COUNTING.delete(key));
    COUNTING.set(key, run);
  }
  const wait = Math.max(0, Math.min(LANDED_CHECK_MS, deadline - Date.now()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  return await Promise.race([run, new Promise<null>((resolve) => timer = setTimeout(() => resolve(null), wait))]).finally(() => clearTimeout(timer));
}

/** The answer of GET /api/live/project/changes. `offset`: the first file of main's page (the page's "Show the next 300"). */
export async function projectChanges(args: Args, offset = 0): Promise<Json> {
  const wsl = wslLoc(args.folder);
  if (wsl) return await wslProject(args, wsl, offset);
  // main is always read in full: the Files view's change marks come from it. Folding it is the page's own (nothing is fetched less).
  const main = await changes.getChanges(args.folder, null, offset);
  if (main.git && Array.isArray(main.files)) {
    const docs = docRows(String(main.root), main.files.map((f) => f.path));
    if (docs.length) (main as unknown as Json).docs = docs;
  }
  const top = main.git ? String(main.root || '') : '';
  const mainSection = section(
    { id: 'main', kind: 'main', name: 'Project folder', branch: repoBranch(args.folder) },
    true,
    main as unknown as Json,
  );
  if (args.onlyMain) return { git: !!main.git, main: mainSection, sections: [], left: [] };
  const sections: Json[] = [], left: Json[] = [];
  const deadline = Date.now() + LISTING_BUDGET_MS;
  let headsOf: Promise<Map<string, string>> | null = null;
  const heads = () => (headsOf ??= headTips(top));
  const targets = worktreeTargets([args.folder, top], args.subs, args.helpers);
  await primeSignatures(targets.filter((t) => t.state === 'left').map((t) => t.path));
  for (const t of targets) {
    // only a positive "this work is not in main" is listed: landed, unknown, errored or timed out are not
    if (t.state === 'left' && (await leftVerdict(t, top, Infinity, await heads(), Math.max(0, deadline - Date.now()))) !== 'unlanded') continue;
    const open = t.state === 'active' ? !args.fold.has(t.id) : args.unfold.has(t.id);
    // one at a time: the git runs of a project never overlap
    const result = open
      ? await changes.getChanges(t.path, t.base || null, 0).catch(() => null)
      : t.state === 'left'
      ? await leftCounts(t, deadline) // a left-over worktree rarely changes: counted again only when its HEAD or files' times move
      : await changes.getCounts(t.path, t.base || null).catch(() => null);
    const sec = section(t, open, result as unknown as Json | null);
    if (t.state === 'left') {
      const to = args.handoffs?.[t.id]?.to;
      sec.handler = to ? { live: to.live, lasting: to.lasting, name: to.name } : null; // null: no main chat has it yet
    }
    const c = sec.counts as Counts;
    if (!c.files && !t.working) continue; // nothing in it: finished and nothing to land, or nothing to lose
    (t.state === 'active' ? sections : left).push(sec);
  }
  PRIMED.clear();
  left.reverse(); // newest first (worktreeTargets lists the oldest first)
  return { git: !!main.git, main: mainSection, sections, left };
}

/** A WSL project: main only, through ONE batched helper call (`changes.many`; no worktrees of subagents exist there today). */
async function wslProject(args: Args, wsl: { distro: string; linuxPath: string }, offset: number): Promise<Json> {
  const host = wslHost(wsl.distro);
  const why = notReady(host, wsl.distro);
  if (why) throw new WslHelperError(why, 'wsl_unavailable');
  const folders = [{ folder: wsl.linuxPath, offset }];
  const reply = await host!.call('changes.many', { folders });
  const first = (reply.results?.[0] ?? { git: false }) as Json;
  if (typeof first.error === 'string') throw new WslHelperError(first.error, String(first.code ?? 'failed'));
  const branch = await branchOf(args.folder);
  return {
    git: !!first.git,
    main: section({ id: 'main', kind: 'main', name: 'Project folder', branch }, true, first),
    sections: [],
    left: wslLeft(args),
  };
}

/**
 * A WSL project's left-over work: its worktrees live in the distro, so the Windows git reads above cannot see them. The hand-over
 * ledger lists exactly the pieces the swarm found unlanded (it asks the distro); each is shown with the chat that has it, as on
 * Windows. A piece that has since landed or been discarded has no swarm entry or record any more and is not listed.
 */
function wslLeft(args: Args): Json[] {
  const ref = (p: string) => p.replace(/[\/]+$/, '').toLowerCase();
  const mine = (p: unknown) => ref(String(p ?? '')) === ref(args.folder);
  const out: { sec: Json; at: number }[] = [];
  for (const [id, t] of Object.entries(args.handoffs ?? {})) {
    if (t.discarded) continue;
    const rec = args.subs[id];
    const h = args.helpers.find((x) => x.id === id);
    let t0: Pick<Target, 'name' | 'parent' | 'provider' | 'branch'> | null = null;
    if (rec && rec.kind === 'subagent' && mine(rec.project || rec.folder) && (rec.state === 'done' || rec.state === 'stopped')) {
      t0 = { name: clean(rec.description || rec.agentType || 'subagent'), parent: { live: rec.chat || '', lasting: rec.lasting || '' }, provider: '', branch: rec.branch || '' };
    } else if (h && h.kind !== 'subagent' && mine(h.project) && h.state !== 'merged' && h.state !== 'discarded') {
      t0 = { name: clean(h.title || 'helper'), parent: { live: h.parent?.live || '', lasting: h.parent?.lasting || '' }, provider: h.chat?.provider || '', branch: h.worktree?.branch || '' };
    }
    if (!t0) continue;
    const sec = section({ id, kind: t.kind, ...t0, state: 'left', why: t.why === 'stopped' ? 'stopped' : t.why === 'kept' ? 'kept' : 'refused' }, false, { git: true, files: t.files });
    sec.handler = { live: t.to.live, lasting: t.to.lasting, name: t.to.name };
    out.push({ sec, at: t.at });
  }
  return out.sort((a, b) => b.at - a.at).map((x) => x.sec); // newest first
}

/** The diff of one file of a worktree section: by record id; null when no worktree of this project has that id. */
export async function sectionDiff(args: Args, id: string, path: string): Promise<Json | null> {
  // main: the project folder's own uncommitted file (never the open chat's worktree: the folder is the project's)
  if (id === 'main') {
    const wsl = wslLoc(args.folder);
    if (!wsl) return await changes.getFileDiff(args.folder, path, null) as unknown as Json;
    const host = wslHost(wsl.distro);
    const why = notReady(host, wsl.distro);
    if (why) throw new WslHelperError(why, 'wsl_unavailable');
    return await host!.call('changes.diff', { folder: wsl.linuxPath, path }) as Json;
  }
  const top = wslLoc(args.folder) ? '' : ((await changes.locate(args.folder)) ?? [''])[0];
  const t = worktreeTargets([args.folder, top], args.subs, args.helpers).find((x) => x.id === id);
  if (!t) return null;
  return await changes.getFileDiff(t.path, path, t.base || null) as unknown as Json;
}


/** Resolves when the checks running in the background now are done (tests, shutdown). */
export async function settleChecks(): Promise<void> {
  while (FLIGHT.size || COUNTING.size) await Promise.allSettled([...FLIGHT.values(), ...COUNTING.values()]);
}

/** Write the left-over cache to its file now (tests; a restart reads it). */
export function flushLeftCache(): void {
  if (leftTimer) {
    clearTimeout(leftTimer);
    leftTimer = null;
  }
  const file = leftFile;
  if (!file) return;
  try {
    const tmp = `${file}.${Deno.pid}.tmp`;
    Deno.writeTextFileSync(tmp, JSON.stringify({ v: 1, verdicts: Object.fromEntries(LANDED), counts: Object.fromEntries(LEFT) }));
    Deno.renameSync(tmp, file);
  } catch { /* a hint */ }
}
