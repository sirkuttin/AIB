/**
 * WSL disk bound (backlog "AIB ISSUE (disk, 2026-11-30)", part B). One AIB folder in a distro (~/.aib-server) holds a `data-<12 hex>`
 * folder per Windows AIB data folder that ever ran here. A data folder that is no longer used (an old test build, a moved profile) kept
 * its local-only backup zips (4.9 GB once). The helper removes the BACKUPS of such a folder:
 *
 *   - never this helper's own data folder (`current`), and never one that anything ran in or changed in the last 7 days
 *     (newest change of the folder, its entries and its keeper/ entries), nor one a running program uses (the program list must be
 *     readable, else nothing is removed);
 *   - only a folder named data-<12 hex> directly in the root with at least one entry AIB creates (keeper, helper, worktrees, locks,
 *     local-only-backups, subagent-worktrees.json, desktop.lock, studio-worktrees.json, handoff): anything else in the root is not AIB's
 *     and is never touched; only its `local-only-backups` folder goes (its worktrees and keeper journals stay);
 *   - through removeInside (aib_remove.ts): one name at a time, never following a link, never leaving the root.
 * Old `<ver>` program folders are removed by helper_main.ts cleanOldVersions (at every helper start). Each removal is logged once, with its size.
 */
import {
  Budget,
  DATA_NAME,
  dataProblem,
  denoFs,
  isBelow,
  type ProcRow,
  plainAbs,
  type RemoveFs,
  removeInside,
  rootFsProblem,
  rootProblem,
  sizeOf,
  uses,
} from './aib_remove.ts';

export const IDLE_DAYS = 7;
export const BACKUPS = 'local-only-backups';
/** What AIB itself puts in a data folder: one of these makes a folder AIB's (the layout marker). */
const MARKERS = new Set([
  'keeper',
  'helper',
  'worktrees',
  'locks',
  BACKUPS,
  'subagent-worktrees.json',
  'subagent-slugs.json',
  'studio-worktrees.json',
  'desktop.lock',
  'handoff',
]);

export interface OldDataDeps {
  fs: RemoveFs;
  root: string;
  /** This helper's own data folder (<root>/data-<12 hex>). */
  current: string;
  home: string;
  test: boolean;
  now: () => number;
  procs(): Promise<ProcRow[] | null>;
  log(line: string): void;
  dryRun?: boolean;
}

export interface OldDataResult {
  removed: { path: string; bytes: number }[];
  kept: { path: string; why: string }[];
}

const mb = (b: number) => (b / 1048576).toFixed(1) + ' MB';

async function newestChange(fs: RemoveFs, dir: string, names: string[]): Promise<number> {
  let newest = (await fs.lstat(dir))?.mtimeMs ?? 0;
  for (const name of names) newest = Math.max(newest, (await fs.lstat(`${dir}/${name}`))?.mtimeMs ?? 0);
  try {
    for (const name of await fs.readDir(`${dir}/keeper`)) newest = Math.max(newest, (await fs.lstat(`${dir}/keeper/${name}`))?.mtimeMs ?? 0);
  } catch { /* no keeper folder */ }
  return newest;
}

export async function tidyOldData(d: OldDataDeps): Promise<OldDataResult> {
  const out: OldDataResult = { removed: [], kept: [] };
  if (rootProblem(d.root, d.home, d.test) || (await rootFsProblem(d.fs, d.root))) return out;
  if (await dataProblem(d.fs, d.root, d.current)) return out; // without its own data folder it cannot tell what is "not current"
  let names: string[];
  try {
    names = await d.fs.readDir(d.root);
  } catch {
    return out;
  }
  const rows = await d.procs();
  if (!rows) return out;
  for (const name of names.sort()) {
    const dir = `${d.root}/${name}`;
    if (!DATA_NAME.test(name) || dir === d.current) continue;
    const why = (reason: string) => out.kept.push({ path: dir, why: reason });
    if (!plainAbs(dir) || !isBelow(dir, d.root) || (await dataProblem(d.fs, d.root, dir))) {
      why('not a plain data folder');
      continue;
    }
    const inside = await d.fs.readDir(dir).catch(() => [] as string[]);
    if (!inside.some((n) => MARKERS.has(n))) {
      why('not laid out like an AIB data folder');
      continue;
    }
    if (rows.some((r) => uses(r, dir))) {
      why('a program uses it');
      continue;
    }
    const idle = d.now() - (await newestChange(d.fs, dir, inside));
    if (idle < IDLE_DAYS * 86_400_000) {
      why(`used in the last ${IDLE_DAYS} days`);
      continue;
    }
    const backups = `${dir}/${BACKUPS}`;
    const info = await d.fs.lstat(backups);
    if (!info) continue;
    if (info.isSymlink || !info.isDirectory) {
      why('its backups are not a plain folder');
      continue;
    }
    const bytes = await sizeOf(d.fs, backups, new Budget());
    if (d.dryRun) {
      out.removed.push({ path: backups, bytes });
      continue;
    }
    const left: string[] = [];
    if (await removeInside(d.fs, d.root, backups, left)) {
      out.removed.push({ path: backups, bytes });
      d.log(`disk sweep: removed the backups of unused data folder ${name} (${mb(bytes)}, idle ${Math.floor(idle / 86_400_000)} days)`);
    } else why(left[0] ?? 'could not remove');
  }
  return out;
}

export { denoFs };
