/**
 * The test root: the one folder outside the user's home folder (and outside the OS temp folder) where tests, fakes and probes put
 * what must live there (real-CLI project folders: Claude Code walks the parent folders for CLAUDE.md, so they cannot sit under the
 * home folder). <winBase()>\<run-id>\ on Windows (D:\aib-test when a D: drive exists), /tmp/aib-test-<run-id>/ elsewhere. The runner (tools/test.ts) creates it, hands
 * it to every test process in AIB_TEST_AGENT_TMP (work/deno/_agent_tmp.ts reads it), and removes it when the run ends. A run first
 * sweeps roots of earlier runs that are older than STALE_HOURS. Only folders that hold our marker file are ever touched.
 */
const WIN = Deno.build.os === 'windows';
const SEP = WIN ? '\\' : '/';
export const MARKER = '.aib-test-root';
export const STALE_HOURS = 4;
/**
 * Windows: the one folder that is ours, kept off the system drive when there is another (the owner's C: was 96% full, 2026-11-28):
 * AIB_TEST_BASE if set, else D:\aib-test when a D: drive exists, else C:\aib-test-tmp. Elsewhere roots are /tmp/aib-test-<run-id>.
 */
export function winBase(): string {
  const given = Deno.env.get('AIB_TEST_BASE');
  if (given) return given;
  try {
    if (Deno.statSync('D:\\').isDirectory) return 'D:\\aib-test';
  } catch { /* no D: drive */ }
  return 'C:\\aib-test-tmp';
}
export const WIN_BASE = Deno.build.os === 'windows' ? winBase() : '';
export const POSIX_PREFIX = 'aib-test-';
/** Names at the drive root that are never ours to report. */
const NOT_OURS = new Set(['$recycle.bin', 'system volume information', '.claude', '.trash-1000', 'aib-test-tmp', 'aib-test']);

/** The temp subfolder of a test root. */
export function tmpOf(root: string): string {
  return root + SEP + 'tmp';
}

/** TEMP, TMP and TMPDIR pointing at the temp subfolder of `root` (all three on every OS: harmless where unused). */
export function tempEnvFor(root: string): Record<string, string> {
  const t = tmpOf(root);
  try {
    Deno.mkdirSync(t, { recursive: true });
  } catch { /* the process will fail loudly if it needs it */ }
  return { TEMP: t, TMP: t, TMPDIR: t, AIB_TEST_OS_TEMP: osTemp() };
}

/**
 * The real OS temp folder, for what must outlive a run (the shared build cache, work/deno/_build_cache.ts). Inside a test process
 * started by the runner TEMP points into the test root, so the runner passes the real one on in AIB_TEST_OS_TEMP.
 */
export function osTemp(): string {
  return Deno.env.get('AIB_TEST_OS_TEMP') ?? Deno.env.get('TEMP') ?? Deno.env.get('TMPDIR') ?? '/tmp';
}

function base(): string {
  return WIN ? WIN_BASE : '/tmp';
}

function isRoot(path: string): boolean {
  try {
    return Deno.statSync(path + SEP + MARKER).isFile;
  } catch {
    return false;
  }
}

/** The root folders of earlier runs (marker present) older than `hours`, removed. Returns their names. */
export function sweepStaleRoots(hours = STALE_HOURS, now = Date.now(), dir = base()): string[] {
  const swept: string[] = [];
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(dir)];
  } catch {
    return swept;
  }
  for (const e of entries) {
    if (!e.isDirectory || (!WIN && dir === "/tmp" && !e.name.startsWith(POSIX_PREFIX))) continue;
    const path = dir + SEP + e.name;
    if (!isRoot(path)) continue;
    let age: number;
    try {
      age = now - Deno.statSync(path + SEP + MARKER).mtime!.getTime();
    } catch {
      continue;
    }
    if (age < hours * 3600_000) continue;
    try {
      Deno.removeSync(path, { recursive: true });
      swept.push(e.name);
    } catch { /* in use: the next run tries again */ }
  }
  return swept;
}

/** Names at the drive root (C:\ on Windows); empty elsewhere. */
export function driveRootNames(): Set<string> {
  const names = new Set<string>();
  if (!WIN) return names;
  try {
    for (const e of Deno.readDirSync('C:\\')) names.add(e.name);
  } catch { /* unreadable */ }
  return names;
}

export class TestRoot {
  readonly path: string;
  readonly swept: string[];
  readonly #before = driveRootNames();
  readonly #warned = new Set<string>();

  constructor(runId = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${crypto.randomUUID().slice(0, 6)}`) {
    this.swept = sweepStaleRoots();
    this.path = base() + SEP + (WIN ? runId : POSIX_PREFIX + runId);
    Deno.mkdirSync(this.path, { recursive: true });
    Deno.writeTextFileSync(this.path + SEP + MARKER, `${Date.now()}\n`);
    Deno.mkdirSync(tmpOf(this.path), { recursive: true });
    Deno.env.set('AIB_TEST_AGENT_TMP', this.path);
  }

  /** The run's temp folder (<root>/tmp): every test process gets it as its OS temp folder. */
  get tmp(): string {
    return tmpOf(this.path);
  }

  /** TEMP, TMP and TMPDIR for a test process: Deno.makeTempDir, Chrome and everything else land in the root and die with it. */
  tempEnv(): Record<string, string> {
    return tempEnvFor(this.path);
  }

  /** Names that appeared at the drive root since the run started (other than the test base folder) and were not reported before. */
  newAtDriveRoot(): string[] {
    const fresh: string[] = [];
    for (const name of driveRootNames()) {
      if (this.#before.has(name) || this.#warned.has(name) || NOT_OURS.has(name.toLowerCase())) continue;
      this.#warned.add(name);
      fresh.push(name);
    }
    return fresh;
  }

  /** Every name reported so far. */
  get leaked(): string[] {
    return [...this.#warned];
  }

  /** Removes the run's root (only while it still holds our marker), and the base folder when it is then empty. */
  remove(): boolean {
    if (!isRoot(this.path)) return false;
    let ok = true;
    try {
      Deno.removeSync(this.path, { recursive: true });
    } catch {
      ok = false;
    }
    if (WIN) {
      try {
        Deno.removeSync(base()); // fails unless empty
      } catch { /* not empty: other runs or old leftovers */ }
    }
    return ok;
  }
}
