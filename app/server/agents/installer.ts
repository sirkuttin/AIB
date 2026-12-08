/**
 * AIB's own agent installs (agent_installer.py): one npm install per agent into <state_dir>/agents/<id>/<version>/
 * (adapters.ts finds the result).
 *
 * The job runs in the agent host process. Everything the page needs to survive a web-server restart is on disk, in the same files
 * and the same JSON in every version, so a host and a web server of different versions read each other's job:
 *
 *   <state_dir>/agents/<id>/install.json   the job's state {state, stage, percent, message, version, pid, updatedAt}; written atomically
 *   <state_dir>/agents/<id>/install.lock   exclusive lock file holding {pid, at} of the process that runs the job (one install per agent)
 *   <state_dir>/agents/<id>/install.log    npm's own output of the last run (kept for the failure line, never shown whole)
 *   <state_dir>/agents/<id>/<version>/     the install; `.complete` is written last, and only a folder that has it is ever used
 *
 * What may be installed is the allow-list agents/versions.json (package, exact reviewed version, lockfile). With a lockfile the job runs
 * `npm ci`, otherwise `npm install <package>@<exact>`; both with --ignore-scripts --omit=dev --no-audit --no-fund. npm is started as
 * `node <npm-cli.js>` (never through npm.cmd), so cancel can kill the whole process tree. Before anything is started the job is
 * refused, with one plain line, when it is bound to fail: Node missing or older than 22, too little disk space, or a path too long.
 *
 * A Beta agent with a GitHub `release` (beta_catalog.ts, Maki) uses the same job, lock and folders, but no npm: the archive for this
 * computer is downloaded from github.com, checked against the SHA-256 pinned in the catalog, and only its program is unpacked
 * (release_install.ts). Its pinned version and checksums live in the catalog, not in agents/versions.json.
 */
import * as adapters from './adapters.ts';
import { agentName } from './agent_registry.ts';
import { BETA_AGENTS, betaAgent } from './beta_catalog.ts';
import * as release from './release_install.ts';
import { APP_ROOT } from '../core/app.ts';
import { writeJsonAtomic } from '../core/fs.ts';
import { clip, isDict, pyJsonDumps, pyStr, ValueError } from '../core/py.ts';
import { pidAlive } from '../host/host_client.ts';
import { diskFree } from '../platform/disk.ts';
import { ProcessTree, treeSpawnOptions } from '../platform/process_tree.ts';
import { isFile, which } from '../platform/pypath.ts';
import { abspath, pathOf, realpath } from '../state/paths.ts';

export const MIN_NODE_MAJOR = 22; // the adapters' `engines` field
export const MAX_PATH_CHARS = 240; // Windows stops at 260; leave room for the files npm puts inside
export const ALLOW_LIST = pathOf(APP_ROOT, 'agents', 'versions.json');
export const STATE_NAME = 'install.json';
export const LOCK_NAME = 'install.lock';
export const LOG_NAME = 'install.log';
export const NPM_ARGS = ['--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'];
export const POLL_SECONDS = 0.4;
export const SIZE_EVERY_SECONDS = 1.5;
export const GIB = 1024 ** 3;
export const NODE_CACHE_SECONDS = 30;

const now = () => Date.now() / 1000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function exists(path: string): boolean {
  try {
    Deno.lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** int() of a stored number (the files are written by AIB itself). */
function toInt(value: unknown): number {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? n : 0;
}

// ---- small shared pieces (agent_signin uses them too) ----------------------------------------------------------------

/** A threading.Event: set once, waited on with a timeout. */
export class Flag {
  #set = false;
  #waiters: (() => void)[] = [];
  set(): void {
    this.#set = true;
    for (const wake of this.#waiters.splice(0)) wake();
  }
  isSet(): boolean {
    return this.#set;
  }
  /** True when set (now or within `ms`). Also returns early, with the flag's state, when `also` settles. Leaves no timer behind. */
  wait(ms: number, also?: Promise<unknown>): Promise<boolean> {
    if (this.#set) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.#waiters = this.#waiters.filter((w) => w !== finish);
        resolve(this.#set);
      };
      const timer = setTimeout(finish, ms);
      this.#waiters.push(finish);
      also?.then(finish, finish);
    });
  }
}

/** One caller at a time. */
export class Mutex {
  #tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.#tail.then(fn);
    this.#tail = next.catch(() => {});
    return next;
  }
}

export function agentDir(stateDir: string, agentId: string): string {
  return pathOf(adapters.agentsRoot(stateDir), agentId);
}

/** json.dumps(data) written atomically. */
export function writeJson(path: string, data: unknown): void {
  writeJsonAtomic(path, null, { text: pyJsonDumps(data), prefix: '.studio-agent-', suffix: '.tmp' });
}

/** The JSON object in a file, or null (missing, unreadable after a few tries, or not an object). */
export function readJson(path: string): Record<string, unknown> | null {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const data = JSON.parse(Deno.readTextFileSync(path));
      return isDict(data) ? data : null;
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return null;
      sleepSync(50 * (attempt + 1));
    }
  }
  return null;
}

// ---- Node.js check ---------------------------------------------------------------------------------------------------

const nodeCache = new Map<string, [number, string, boolean]>(); // node command -> (checked at, line, node found)

export function clearNodeCache(): void {
  nodeCache.clear();
}

/** Test seam: replaces nodeBlock when set. Never set in the app. */
export const installerHooks: { nodeBlock?: (nodeCommand: string, force: boolean) => [string, boolean] | Promise<[string, boolean]> } = {};

/**
 * [line, nodeFound]: why installs cannot run on this PC, as one plain grey line ('' when Node.js 22+ is there). Cached for 30 seconds;
 * force (the "Check again" link) asks again.
 */
export async function nodeBlock(
  nodeCommand = '',
  force = false,
  probe?: (node: string) => string | Promise<string>,
  clock?: () => number,
): Promise<[string, boolean]> {
  if (installerHooks.nodeBlock) return await installerHooks.nodeBlock(nodeCommand, force);
  const key = String(nodeCommand || '');
  const at = (clock ?? now)();
  const hit = nodeCache.get(key);
  if (hit && !force && at - hit[0] < NODE_CACHE_SECONDS) return [hit[1], hit[2]];
  const node = adapters.findNode(nodeCommand);
  let result: [string, boolean];
  if (!node) result = [`Node.js ${MIN_NODE_MAJOR} or newer is needed to install this agent.`, false];
  else {
    const version = await (probe ?? nodeVersion)(node);
    const match = /^(\d+)/.exec(version || '');
    if (!match) result = [`Node.js ${MIN_NODE_MAJOR} or newer is needed to install this agent, but Node.js did not start.`, true];
    else if (parseInt(match[1], 10) < MIN_NODE_MAJOR) {
      result = [`Node.js ${MIN_NODE_MAJOR} or newer is needed to install this agent; this PC has Node.js ${version}.`, true];
    } else result = ['', true];
  }
  nodeCache.set(key, [at, result[0], result[1]]);
  return result;
}

/** The install cannot work here (or the request is not allowed). The message is the one plain line the page shows. */
export class InstallRefused extends ValueError {
  override name = 'InstallRefused';
  readonly code = 'install_refused';
}

export interface AllowEntry {
  package: string;
  version: string;
  lockfile?: string;
  packageBytes?: number;
  minFreeBytes?: number;
  [key: string]: unknown;
}

/** {agent id: {package, version, lockfile?, packageBytes, minFreeBytes}} from agents/versions.json. Throws ValueError when unreadable. */
export function loadAllowList(path?: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(Deno.readTextFileSync(path || ALLOW_LIST));
  } catch (error) {
    throw new ValueError(`The list of installable agents could not be read: ${error instanceof Error ? error.message : error}`);
  }
  const agents = isDict(data) ? data.agents : null;
  if (!isDict(agents)) throw new ValueError('The list of installable agents is not valid.');
  return agents;
}

/**
 * The Beta agents' entries ({id: {package, version}}) from the `betaAgents` section of agents/versions.json, or {}. They are pinned to
 * the exact version the ACP registry lists but have NO lockfile (not reviewed, see beta_catalog.ts): npm checks the package's own
 * checksum, its dependencies resolve within their ranges. Only ids of the Beta catalog that ship on npm are kept.
 */
export function loadBetaAllowList(path?: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(Deno.readTextFileSync(path || ALLOW_LIST));
  } catch {
    return {};
  }
  const beta = isDict(data) && isDict(data.betaAgents) ? data.betaAgents : {};
  return Object.fromEntries(Object.entries(beta).filter(([id]) => Object.prototype.hasOwnProperty.call(adapters.BETA_PACKAGES, id)));
}

export const IDLE = { state: 'idle', stage: '', percent: 0, message: '' } as const;

export interface InstallView {
  agent: string;
  state: string;
  stage: string;
  percent: number;
  message: string;
  version?: string;
  interrupted?: boolean;
  attached?: boolean;
}

/**
 * The job's state as the page should see it, read from disk only (the web server calls this; nothing is changed).
 * A job whose process has died is reported as failed.
 */
export function readStatus(stateDir: string, agentId: string): InstallView {
  const saved = readJson(pathOf(agentDir(stateDir, agentId), STATE_NAME));
  if (!saved || !['running', 'failed', 'done'].includes(saved.state as string)) return { ...IDLE, agent: agentId };
  const out: InstallView = {
    agent: agentId,
    state: saved.state as string,
    stage: saved.stage ? pyStr(saved.stage) : '',
    percent: saved.percent ? toInt(saved.percent) : 0,
    message: saved.message ? pyStr(saved.message) : '',
    version: saved.version ? pyStr(saved.version) : '',
  };
  if (out.state === 'running' && !pidAlive(saved.pid)) {
    Object.assign(out, {
      state: 'failed',
      stage: '',
      message: 'The install was interrupted before it finished. Try again.',
      interrupted: true,
    });
  }
  return out;
}

/** npm-cli.js next to a node program (Windows layout, or the macOS / Linux prefix layout). '' when absent. */
export function findNpmCli(node: string): string {
  const real = realpath(node);
  const base = real.slice(0, Math.max(real.lastIndexOf('/'), real.lastIndexOf('\\'))) || real;
  const parent = base.slice(0, Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'))) || base;
  for (
    const candidate of [
      pathOf(base, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      pathOf(parent, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    ]
  ) {
    if (isFile(candidate)) return candidate;
  }
  // macOS / Linux packages that keep npm elsewhere (Debian's /usr/share/nodejs/npm): the `npm` on PATH, when it is npm-cli.js itself
  if (Deno.build.os !== 'windows') {
    const npm = which('npm');
    try {
      const target = npm ? realpath(npm) : '';
      if (target.endsWith('/npm-cli.js') && isFile(target)) return target;
    } catch { /* a broken link */ }
  }
  return '';
}

/**
 * The program a node command really runs (`process.execPath`), or ''. Version managers put a shim script on PATH (asdf, mise, volta),
 * so npm is not next to the `node` found there but next to the real one. macOS / Linux only: Windows never needs it.
 */
export function nodeExecPath(node: string): Promise<string> {
  return adapters.nodeExecPath(node);
}

/** findNpmCli, and on macOS / Linux, when `node` is a version manager's shim, npm next to the node it really runs. */
export async function findNpmCliFor(node: string): Promise<string> {
  const found = findNpmCli(node);
  if (found || Deno.build.os === 'windows') return found;
  const real = await nodeExecPath(node);
  return real && real !== node ? findNpmCli(real) : '';
}

/** '22.4.0' from `node --version`, or '' when it does not run. */
export async function nodeVersion(node: string, run?: adapters.RunFn): Promise<string> {
  let stdout = '';
  try {
    stdout = run
      ? (await run([node, '--version'], { timeout: 15, env: Deno.env.toObject(), stdin: 'null' })).stdout
      : (await adapters.runCapture([node, '--version'], { timeout: 15 })).stdout;
  } catch {
    return '';
  }
  const match = /v?(\d+\.\d+\.\d+\S*)/.exec(stdout || '');
  return match ? match[1] : '';
}

/** Rounding where halves go to the even neighbour. */
function pyRound(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

export function sizeText(num: number): string {
  if (num < GIB) return `${Math.max(1, pyRound(num / 1024 ** 2))} MB`;
  // f'{num / GIB:.1f}': num / GIB is exact (GIB is a power of two), and an exact half rounds to even
  const scaled = Math.trunc(num) * 10;
  let tenths = Math.floor(scaled / GIB);
  const twice = 2 * (scaled - tenths * GIB);
  if (twice > GIB || (twice === GIB && tenths % 2 === 1)) tenths += 1;
  return `${Math.floor(tenths / 10)}.${tenths % 10} GB`;
}

/** Bytes under a folder (best effort, never throws): the install's progress is measured from it. */
export async function folderBytes(path: string): Promise<number> {
  let total = 0;
  const stack = [path];
  while (stack.length) {
    const folder = stack.pop()!;
    try {
      for await (const entry of Deno.readDir(folder)) {
        const child = pathOf(folder, entry.name);
        try {
          if (entry.isDirectory) stack.push(child);
          else total += (await Deno.lstat(child)).size;
        } catch { /* gone meanwhile */ }
      }
    } catch { /* unreadable */ }
  }
  return total;
}

async function makeWritable(path: string): Promise<void> {
  try {
    await Deno.chmod(path, 0o700);
  } catch { /* not supported or gone */ }
  try {
    if ((await Deno.lstat(path)).isDirectory) {
      for await (const entry of Deno.readDir(path)) await makeWritable(pathOf(path, entry.name));
    }
  } catch { /* gone */ }
}

/** Delete a folder, retrying while Windows still holds files of a process that was just killed. True when it is gone. */
export async function removeTree(path: string): Promise<boolean> {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await Deno.remove(path, { recursive: true });
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return true;
      await makeWritable(path);
    }
    if (!exists(path)) return true;
    await sleep(250 * (attempt + 1));
  }
  return !exists(path);
}

const FAILURES: [RegExp, string][] = [
  [
    /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|network|EPROTO|ESOCKETTIMEDOUT/i,
    'Could not reach the npm registry. Check the internet connection and try again.',
  ],
  [/ENOSPC/i, 'The disk is full.'],
  [/EACCES|EPERM|EBUSY/i, 'AIB could not write to its install folder. Close programs that may be using it and try again.'],
  [/E404|E403/i, 'npm could not find that exact version of the adapter.'],
  [/EINTEGRITY/i, 'npm rejected the download because its checksum did not match.'],
  [/ENOENT.*package-lock|EUSAGE|lock file/i, 'npm did not accept the saved lockfile.'],
];
// deno-lint-ignore no-control-regex
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
const SKIP_PREFIXES = ['A complete log', 'code ', 'path ', 'errno ', 'syscall '];

/** npm's own error lines (prefix removed) of its output; the matching below looks at these, so a warning cannot decide the sentence. */
function npmErrorLines(text: string): string[] {
  return text.split(LINE_BREAK).filter((l) => /^\s*npm (?:error|ERR!)/.test(l)).map((l) => l.trim().replace(/^npm (?:error|ERR!)\s*/, ''))
    .filter((l) => l);
}

/** npm's first error as it printed it: "EUSAGE: <message>" (code and message), the message alone when there is no code line. '' when none. */
export function npmFirstError(logText: string): string {
  const lines = npmErrorLines(logText || '');
  const code = lines.find((l) => l.startsWith('code '))?.slice(5).trim() ?? '';
  const message = lines.find((l) => !SKIP_PREFIXES.some((p) => l.startsWith(p)) && !(code && l.startsWith(code))) ?? '';
  if (code && message) return `${code}: ${message}`;
  return code || message || lines.find((l) => !l.startsWith('A complete log')) || '';
}

/** What kind of failure a log shows: a FAILURES entry's index, -1 for none (npm said something this list does not know). */
function failureKind(logText: string): number {
  const text = logText || '';
  const errors = npmErrorLines(text).join('\n');
  return FAILURES.findIndex(([pattern]) => pattern.test(errors || text));
}

/**
 * True when `npm ci` failed because it did not accept the saved lockfile (EUSAGE, "lock file", a missing package-lock) or in a way
 * AIB has no sentence for (an old npm that cannot read the lockfile format): then one `npm install <package>@<exact version>` is
 * worth a try. Never for the network, the disk, permissions, a missing version or a checksum: those fail the same way again.
 */
export function lockfileRejected(logText: string): boolean {
  const kind = failureKind(logText);
  return kind === -1 || FAILURES[kind][1] === LOCKFILE_SENTENCE;
}
const LOCKFILE_SENTENCE = FAILURES[FAILURES.length - 1][1];

/** One plain line saying why npm failed, from the tail of its output: the sentence for the known kinds, then npm's own first error. */
export function failureLine(logText: string, code: number | string): string {
  const kind = failureKind(logText);
  const detail = npmFirstError(logText);
  if (kind >= 0) return clip(detail ? `${FAILURES[kind][1]} (npm: ${detail})` : FAILURES[kind][1], 260);
  if (detail) return clip('npm said: ' + detail, 160);
  return `npm stopped with exit code ${code}.`;
}

class Job {
  readonly cancelEvent = new Flag();
  tree: ProcessTree | null = null;
  alive = true;
  done: Promise<void> = Promise.resolve();
  percent = 0;
  cancelled = false;
  /** A release download in flight (cancel aborts it). */
  abort: AbortController | null = null;
  constructor(readonly agentId: string, readonly version: string, readonly folder: string) {}
}

export interface InstallerOptions {
  nodeCommand?: string;
  allowList?: Record<string, unknown> | null;
  nodeProbe?: (node: string) => string | Promise<string>;
  /** A fixed npm-cli.js (tests use a fake); unset means: look next to node. */
  npmCli?: string | null;
  diskFree?: (path: string) => number;
  /**
   * The lockfile text of an entry, instead of reading `entry.lockfile` under APP_ROOT (the WSL helper: AIB sends its reviewed lockfile
   * over the helper channel). null: no lockfile, so `npm install <package>@<exact>`.
   */
  readLock?: (entry: AllowEntry) => string | null;
  /** Extra environment for npm (the WSL helper: its cache inside ~/.aib-server, so nothing is written outside AIB's folder). */
  npmEnv?: Record<string, string>;
  /** Called with the job's state each time it is saved (the WSL helper sends it to AIB as a progress notification). */
  onSave?: (view: InstallView) => void;
  /** The fetch a release download uses (tests serve a fake archive). */
  fetch?: typeof fetch;
  /** The `<os>-<arch>` whose release archive is installed (default: this computer's). */
  platform?: string;
}

type Outcome = 'done' | 'cancelled' | 'failed';

/** One per process that runs installs (the agent host; the in-process AIB of tests and demos). */
export class Installer {
  readonly stateDir: string;
  readonly nodeCommand: string;
  readonly nodeProbe: (node: string) => string | Promise<string>;
  readonly npmCli: string | null;
  readonly diskFree: (path: string) => number;
  readonly jobs = new Map<string, Job>();
  readonly #allow: Record<string, unknown> | null;
  readonly #readLock: ((entry: AllowEntry) => string | null) | null;
  readonly #npmEnv: Record<string, string>;
  readonly #onSave: ((view: InstallView) => void) | null;
  readonly #fetch: typeof fetch | undefined;
  readonly #platform: string;
  readonly #guard = new Mutex();

  constructor(stateDir: string, options: InstallerOptions = {}) {
    this.stateDir = pathOf(stateDir);
    this.nodeCommand = options.nodeCommand || '';
    this.#allow = options.allowList ?? null;
    this.nodeProbe = options.nodeProbe ?? ((node) => nodeVersion(node));
    this.npmCli = options.npmCli ?? null;
    this.diskFree = options.diskFree ?? diskFree;
    this.#readLock = options.readLock ?? null;
    this.#npmEnv = options.npmEnv ?? {};
    this.#onSave = options.onSave ?? null;
    this.#fetch = options.fetch;
    this.#platform = options.platform ?? release.platformKey();
  }

  // ---- what can be installed --------------------------------------------------------------------------------------
  allowList(): Record<string, unknown> {
    return this.#allow !== null ? this.#allow : { ...loadBetaAllowList(), ...loadAllowList() };
  }

  /** The allow-list entry for an agent id. Only ids that are known agents are looked at, so an id never becomes part of a path. */
  entry(agentId: unknown, verb = ''): AllowEntry {
    const rel = release.releaseOf(agentId);
    if (rel) {
      // A release agent: pinned in the catalog. Uninstall works on any computer; start() checks there is an archive for this one.
      const asset = release.releaseAsset(betaAgent(agentId), this.#platform);
      const label = rel.repo ? `github:${rel.repo}` : `${(rel.host ?? 'release').toLowerCase()}:${rel.program}`;
      return { package: label, version: rel.version, packageBytes: asset ? asset.bytes * 4 : 0 };
    }
    const known = typeof agentId === 'string' && adapters.installPackages(agentId) !== null;
    const found = known ? this.allowList()[agentId as string] : null;
    if (!isDict(found) || !found.package || !found.version) {
      throw new InstallRefused(verb ? `AIB cannot ${verb} that agent.` : 'AIB cannot install that agent.');
    }
    return found as AllowEntry;
  }

  versionDir(agentId: string, version: string): string {
    return pathOf(agentDir(this.stateDir, agentId), version);
  }

  // ---- checks before anything starts (each refusal is one plain line) -----------------------------------------------
  /** [node, npmCli]. Throws InstallRefused. Nothing has been created or started yet. */
  async preflight(agentId: string, entry: AllowEntry): Promise<[string, string]> {
    const name = agentName(agentId);
    const shown = abspath(this.versionDir(agentId, String(entry.version)));
    const length = [...shown].length;
    if (length > MAX_PATH_CHARS) {
      throw new InstallRefused(
        `The install folder path is ${length} characters long, over the ${MAX_PATH_CHARS} Windows can handle. Start AIB with a shorter --state-dir.`,
      );
    }
    if (release.releaseOf(agentId)) {
      // A release agent needs no Node.js or npm: only an archive for this computer and the disk space.
      if (!release.releaseAsset(betaAgent(agentId), this.#platform)) {
        throw new InstallRefused(`${name} publishes no build for this computer (${this.#platform}).`);
      }
      this.#diskCheck(name, shown, entry);
      return ['', ''];
    }
    const node = adapters.findNode(this.nodeCommand);
    if (!node) {
      throw new InstallRefused(
        `Node.js ${MIN_NODE_MAJOR} or newer is needed to install ${name}, and Node.js was not found. Install it from nodejs.org and try again.`,
      );
    }
    const version = await this.nodeProbe(node);
    const match = /^(\d+)/.exec(version || '');
    if (!match) throw new InstallRefused(`Node.js ${MIN_NODE_MAJOR} or newer is needed to install ${name}, but Node.js did not start.`);
    if (parseInt(match[1], 10) < MIN_NODE_MAJOR) {
      throw new InstallRefused(
        `Node.js ${MIN_NODE_MAJOR} or newer is needed to install ${name}; this PC has Node.js ${version}. Update Node.js and try again.`,
      );
    }
    const npmCli = this.npmCli || await findNpmCliFor(node);
    if (!npmCli || !isFile(npmCli)) {
      throw new InstallRefused('npm was not found next to Node.js. Reinstall Node.js from nodejs.org and try again.');
    }
    this.#diskCheck(name, shown, entry);
    return [node, npmCli];
  }

  /** Throws InstallRefused when the drive of `shown` has less free space than the entry needs. */
  #diskCheck(name: string, shown: string, entry: AllowEntry): void {
    const need = Math.max(2 * toInt(entry.packageBytes || 0), toInt(entry.minFreeBytes || 0));
    let probe = shown;
    for (;;) {
      if (exists(probe)) break;
      const parent = pathOf(probe, '..');
      const up = abspath(parent);
      if (up === probe) break;
      probe = up;
    }
    let free: number | null;
    try {
      free = this.diskFree(probe);
    } catch {
      free = null;
    }
    if (free !== null && need && free < need) {
      throw new InstallRefused(
        `Not enough free disk space for ${name}: it needs about ${sizeText(need)} and this drive has ${sizeText(free)} free.`,
      );
    }
  }

  // ---- the three calls ----------------------------------------------------------------------------------------------
  /** The job's state. A job that died with its process (a host restart) is cleaned up and reported as failed. */
  status(agentId: unknown): Promise<InstallView> {
    try {
      this.entry(agentId);
    } catch (error) {
      return Promise.reject(error);
    }
    const id = agentId as string;
    return this.#guard.run(async () => {
      const view = readStatus(this.stateDir, id);
      const job = this.jobs.get(id);
      if (view.interrupted && !(job && job.alive)) await this.#finishDead(id, view);
      return view;
    });
  }

  async #finishDead(agentId: string, view: InstallView): Promise<void> {
    const saved = readJson(pathOf(agentDir(this.stateDir, agentId), STATE_NAME)) ?? {};
    if (saved.version) await removeTree(this.versionDir(agentId, pyStr(saved.version)));
    this.save(agentId, 'failed', '', 0, view.message, 'version' in saved ? saved.version : '', Deno.pid);
  }

  /**
   * Start the install, or attach to the one already running. Returns the status (with `attached` true when it was already running).
   * Throws InstallRefused with one plain line when it cannot work.
   */
  start(agentId: unknown): Promise<InstallView> {
    let entry: AllowEntry;
    try {
      entry = this.entry(agentId);
    } catch (error) {
      return Promise.reject(error);
    }
    const id = agentId as string;
    const version = String(entry.version);
    return this.#guard.run(async () => {
      const running = this.jobs.get(id);
      if (running && running.alive) return { ...readStatus(this.stateDir, id), attached: true };
      const folder = this.versionDir(id, version);
      if (isFile(pathOf(folder, adapters.COMPLETE_MARKER))) return this.save(id, 'done', 'done', 100, '', version, Deno.pid);
      const [node, npmCli] = await this.preflight(id, entry);
      if (!this.#takeLock(id)) return { ...readStatus(this.stateDir, id), attached: true }; // another process runs it: join that job
      let status: InstallView;
      try {
        if (exists(folder) && !(await removeTree(folder))) {
          throw new InstallRefused(
            'The folder of an earlier unfinished install could not be removed. Close programs that use it and try again.',
          );
        }
        const job = new Job(id, version, folder);
        this.jobs.set(id, job);
        status = this.save(id, 'running', 'preparing', 2, '', version, Deno.pid);
        job.done = this.#run(job, entry, node, npmCli);
      } catch (error) {
        this.#dropLock(id);
        throw error;
      }
      return { ...status, attached: false };
    });
  }

  /** Kill the install's whole process tree and delete its half-made folder. Returns the status (idle after a cancel). */
  async cancel(agentId: unknown): Promise<InstallView> {
    this.entry(agentId);
    const id = agentId as string;
    const job = this.jobs.get(id);
    if (!job || !job.alive) return await this.status(id);
    job.cancelled = true;
    job.cancelEvent.set();
    job.tree?.kill();
    job.abort?.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([job.done, new Promise<void>((resolve) => (timer = setTimeout(resolve, 60_000)))]);
    clearTimeout(timer);
    return readStatus(this.stateDir, id);
  }

  /**
   * Remove AIB's own install of an agent: every version folder under <state>/agents/<id>/ (its `.complete` marker first, so a
   * half-removed folder is never used), and the install job, log and sign-in cache that describe it. Nothing outside that folder is
   * touched: an entry that is a link, or that resolves outside it, is left alone, and an install AIB did not make (a global npm
   * package, a launcher in Settings) is never looked at. Refused, with one plain line, while chats with the agent are open
   * (`openChats`, counted by the caller), while its sign-in runs (`signinRunning`), or while an install of it runs.
   * `check`: run every refusal but remove nothing (the page asks first, so a refusal it can know shows before its confirm question).
   */
  uninstall(agentId: unknown, openChats = 0, signinRunning = false, check = false): Promise<InstallView & { removed: string[] }> {
    try {
      this.entry(agentId, 'uninstall');
    } catch (error) {
      return Promise.reject(error);
    }
    const id = agentId as string;
    const name = agentName(id);
    return this.#guard.run(async () => {
      const job = this.jobs.get(id);
      const holder = (readJson(this.#lockPath(id)) ?? {}).pid;
      if ((job && job.alive) || (holder !== Deno.pid && pidAlive(holder))) {
        throw new InstallRefused(`${name} is being installed right now. Wait for it to finish, or cancel it, then uninstall.`);
      }
      if (openChats > 0) {
        throw new InstallRefused(
          `${name} has ${openChats === 1 ? 'a chat' : `${openChats} chats`} open in AIB. End ${
            openChats === 1 ? "that chat's session" : 'their sessions'
          } first (in the chat list, the chat's menu: End this chat's session; wait for any work to finish), then uninstall.`,
        );
      }
      if (signinRunning) throw new InstallRefused(`A sign-in to ${name} is running. Finish or cancel it, then uninstall.`);
      const base = agentDir(this.stateDir, id);
      const folders: [string, string][] = [];
      try {
        for (const item of Deno.readDirSync(base)) {
          if (!item.isDirectory || item.isSymlink) continue; // a link (or junction) is never followed or removed
          const folder = pathOf(base, item.name);
          let info: Deno.FileInfo;
          try {
            info = Deno.lstatSync(folder);
          } catch {
            continue;
          }
          if (!info.isDirectory || info.isSymlink || !adapters.inside(folder, base)) continue;
          folders.push([item.name, folder]);
        }
      } catch { /* no folder: nothing installed */ }
      if (!folders.length) throw new InstallRefused(`AIB has not installed ${name} itself, so there is nothing to uninstall.`);
      if (check) return { ...IDLE, agent: id, removed: [] };
      const removed: string[] = [];
      for (const [version, folder] of folders) {
        try {
          Deno.removeSync(pathOf(folder, adapters.COMPLETE_MARKER)); // first: from now on this folder is never used
        } catch { /* not complete, or already gone */ }
        if (!(await removeTree(folder))) {
          throw new InstallRefused(
            `${name} ${version} could not be removed completely. Close programs that may be using it and try again.`,
          );
        }
        removed.push(version);
      }
      for (const file of [STATE_NAME, LOG_NAME, 'signin.json', 'signin-job.json']) {
        try {
          Deno.removeSync(pathOf(base, file));
        } catch { /* already gone */ }
      }
      this.#dropLock(id);
      return { ...IDLE, agent: id, removed };
    });
  }

  // ---- the lock file ------------------------------------------------------------------------------------------------
  #lockPath(agentId: string): string {
    return pathOf(agentDir(this.stateDir, agentId), LOCK_NAME);
  }

  /** Create install.lock exclusively with our pid. False when a live process holds it. A lock of a dead process is taken over. */
  #takeLock(agentId: string): boolean {
    const path = this.#lockPath(agentId);
    Deno.mkdirSync(agentDir(this.stateDir, agentId), { recursive: true });
    for (let i = 0; i < 3; i++) {
      let handle: Deno.FsFile;
      try {
        handle = Deno.openSync(path, { write: true, createNew: true });
      } catch (error) {
        if (!(error instanceof Deno.errors.AlreadyExists)) throw error;
        const holder = (readJson(path) ?? {}).pid;
        const job = this.jobs.get(agentId);
        const mineIdle = holder === Deno.pid && !(job && job.alive);
        if (pidAlive(holder) && !mineIdle) return false;
        try {
          Deno.removeSync(path);
        } catch {
          sleepSync(100);
        }
        continue;
      }
      try {
        handle.writeSync(new TextEncoder().encode(pyJsonDumps({ pid: Deno.pid, at: now() })));
      } finally {
        handle.close();
      }
      return true;
    }
    return false;
  }

  #dropLock(agentId: string): void {
    const path = this.#lockPath(agentId);
    if ((readJson(path) ?? {}).pid === Deno.pid) {
      try {
        Deno.removeSync(path);
      } catch { /* already gone */ }
    }
  }

  // ---- the job ------------------------------------------------------------------------------------------------------
  save(agentId: string, state: string, stage: string, percent: number, message: string, version: unknown, pid: number): InstallView {
    const data = { state, stage, percent: Math.trunc(percent), message, version, pid, updatedAt: now() };
    writeJson(pathOf(agentDir(this.stateDir, agentId), STATE_NAME), data);
    const view = { agent: agentId, state, stage, percent: Math.trunc(percent), message, version: version as string };
    try {
      this.#onSave?.({ ...view });
    } catch { /* a listener's problem never stops the job */ }
    return view;
  }

  #progress(job: Job, stage: string, percent: number): void {
    job.percent = Math.max(job.percent, Math.trunc(percent)); // never goes backwards
    this.save(job.agentId, 'running', stage, job.percent, '', job.version, Deno.pid);
  }

  async #run(job: Job, entry: AllowEntry, node: string, npmCli: string): Promise<void> {
    const { agentId, folder } = job;
    let outcome: Outcome = 'failed';
    let message = 'The install stopped unexpectedly.';
    try {
      [outcome, message] = await this.#install(job, entry, node, npmCli);
    } catch (error) { // a job never takes the host down
      console.error(`Installing ${agentId} failed`, error);
      outcome = 'failed';
      message = `The install stopped unexpectedly: ${error instanceof Error ? error.message : error}`;
    } finally {
      try {
        if (outcome === 'cancelled') {
          if (await removeTree(folder)) {
            try {
              Deno.removeSync(pathOf(agentDir(this.stateDir, agentId), STATE_NAME)); // nothing left: the row is back to Install
            } catch { /* already gone */ }
          } else {this.save(
              agentId,
              'failed',
              '',
              0,
              'The cancelled install left a folder that could not be removed.',
              job.version,
              Deno.pid,
            );}
        } else if (outcome === 'failed') {
          await removeTree(folder);
          this.save(agentId, 'failed', '', job.percent, message, job.version, Deno.pid);
        } else this.save(agentId, 'done', 'done', 100, '', job.version, Deno.pid);
      } finally {
        this.#dropLock(agentId);
        job.alive = false;
      }
    }
  }

  async #install(job: Job, entry: AllowEntry, node: string, npmCli: string): Promise<[Outcome, string]> {
    if (release.releaseOf(job.agentId)) return await this.#installRelease(job);
    const { agentId, folder, version } = job;
    const pkg = String(entry.package);
    const lockSource = !this.#readLock && entry.lockfile ? pathOf(APP_ROOT, String(entry.lockfile)) : null;
    const lockText = this.#readLock ? this.#readLock(entry) : null;
    const useLock = lockText !== null || (!!lockSource && isFile(lockSource));
    Deno.mkdirSync(folder, { recursive: true });
    const manifest = { name: `studio-agent-${agentId}`, version: '1.0.0', private: true, dependencies: { [pkg]: version } };
    Deno.writeTextFileSync(pathOf(folder, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    let args: string[];
    if (useLock) {
      if (lockText !== null) Deno.writeTextFileSync(pathOf(folder, 'package-lock.json'), lockText);
      else Deno.copyFileSync(lockSource!, pathOf(folder, 'package-lock.json'));
      args = [npmCli, 'ci', '--prefix', folder, ...NPM_ARGS];
    } else args = [npmCli, 'install', `${pkg}@${version}`, '--prefix', folder, ...NPM_ARGS];
    if (job.cancelEvent.isSet()) return ['cancelled', ''];
    this.#progress(job, 'downloading', 8);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(Deno.env.toObject())) {
      if (!['npm_config_prefix', 'npm_config_global', 'npm_config_location'].includes(k.toLowerCase())) env[k] = v;
    }
    Object.assign(env, {
      ...this.#npmEnv,
      npm_config_loglevel: 'error',
      npm_config_progress: 'false',
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    });
    const logFile = pathOf(agentDir(this.stateDir, agentId), LOG_NAME);
    /** One npm run into the install log (the log holds this run only, after a note line); its exit code, null when cancelled. */
    const runNpm = async (args: string[], note: string): Promise<number | null> => {
      const out = Deno.openSync(logFile, { write: true, create: true, truncate: true });
      if (note) out.writeSync(new TextEncoder().encode(note + '\n'));
      let code: number | null = null;
      try {
        const child = new Deno.Command(node, {
          args,
          cwd: folder,
          env,
          clearEnv: true,
          stdin: 'null',
          stdout: 'piped',
          stderr: 'piped',
          ...treeSpawnOptions(),
        }).spawn();
        const pump = async (stream: ReadableStream<Uint8Array>) => {
          try {
            for await (const chunk of stream) {
              let written = 0;
              while (written < chunk.length) written += out.writeSync(chunk.subarray(written));
            }
          } catch { /* the process was killed */ }
        };
        const pumps = Promise.all([pump(child.stdout), pump(child.stderr)]);
        const exited = child.status.then((s) => (code = s.code));
        job.tree = new ProcessTree(child);
        if (job.cancelEvent.isSet()) job.tree.kill();
        const expected = Math.max(1, toInt(entry.packageBytes || 0));
        let lastSize = 0;
        while (code === null) {
          await job.cancelEvent.wait(POLL_SECONDS * 1000, exited);
          if (job.cancelEvent.isSet()) break;
          if (code !== null) break;
          if (now() - lastSize >= SIZE_EVERY_SECONDS) {
            lastSize = now();
            this.#progress(job, 'downloading', 8 + 80 * Math.min(1.0, (await folderBytes(folder)) / expected));
          }
        }
        // a killed tree is gone quickly; Windows needs a moment before its files can be deleted
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finished = await Promise.race([
          exited.then(() => true),
          new Promise<boolean>((r) => (timer = setTimeout(() => r(false), 20_000))),
        ]);
        clearTimeout(timer);
        if (!finished) job.tree.kill();
        await exited;
        await pumps;
      } finally {
        out.close();
      }
      return code;
    };
    const logTail = (): string => {
      try {
        const chars = [...new TextDecoder().decode(Deno.readFileSync(logFile))];
        return chars.slice(Math.max(0, chars.length - 6000)).join('');
      } catch { /* unreadable */ }
      return '';
    };
    let code = await runNpm(args, '');
    if (job.cancelEvent.isSet()) return ['cancelled', ''];
    if (code !== 0 && useLock && lockfileRejected(logTail())) {
      // The reviewed lockfile was refused (an npm that cannot use it): the same exact version, installed without it. npm still checks
      // the integrity of every package it fetches, and verify() below accepts only the reviewed version.
      const first = npmFirstError(logTail()) || `exit code ${code}`;
      console.warn(`installer: npm ci refused the lockfile for ${agentId} (${first}); retrying with npm install ${pkg}@${version}`);
      for (const stale of ['package-lock.json', 'node_modules']) await removeTree(pathOf(folder, stale)); // npm install overwrites what is left
      Deno.writeTextFileSync(pathOf(folder, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
      if (job.cancelEvent.isSet()) return ['cancelled', ''];
      code = await runNpm(
        [npmCli, 'install', `${pkg}@${version}`, '--prefix', folder, ...NPM_ARGS],
        `AIB: npm ci refused the lockfile (${first}); retrying once with npm install ${pkg}@${version}`,
      );
      if (job.cancelEvent.isSet()) return ['cancelled', ''];
    }
    if (code !== 0) return ['failed', failureLine(logTail(), code ?? -1)];
    this.#progress(job, 'verifying', 92);
    const problem = Installer.verify(folder, pkg, version);
    if (problem) return ['failed', problem];
    if (job.cancelled) return ['cancelled', '']; // the marker is written last, and never after a cancel was accepted
    Deno.writeTextFileSync(pathOf(folder, adapters.COMPLETE_MARKER), pyJsonDumps({ package: pkg, version, finishedAt: now() }));
    return ['done', ''];
  }

  /** A release agent: download the archive for this computer, check its pinned checksum(s), unpack the program, then the marker. */
  async #installRelease(job: Job): Promise<[Outcome, string]> {
    const agent = betaAgent(job.agentId)!;
    const rel = agent.release!;
    const asset = release.releaseAsset(agent, this.#platform);
    if (!asset) return ['failed', `${agent.name} publishes no build for this computer (${this.#platform}).`];
    if (job.cancelEvent.isSet()) return ['cancelled', ''];
    this.#progress(job, 'downloading', 8);
    job.abort = new AbortController();
    let shown = 0;
    let archive: Uint8Array;
    try {
      archive = await release.downloadAsset(release.releaseUrl(rel, asset), asset, {
        fetch: this.#fetch,
        signal: job.abort.signal,
        onBytes: (received) => {
          if (now() - shown < 0.5) return;
          shown = now();
          this.#progress(job, 'downloading', 8 + 80 * Math.min(1, received / asset.bytes));
        },
      });
    } catch (error) {
      if (job.cancelEvent.isSet()) return ['cancelled', ''];
      if (error instanceof release.ReleaseError) return ['failed', error.message];
      throw error;
    } finally {
      job.abort = null;
    }
    if (job.cancelEvent.isSet()) return ['cancelled', ''];
    this.#progress(job, 'verifying', 90);
    if (!await release.checksumMatches(archive, asset)) {
      return ['failed', `The download of ${agent.name} did not match the checksum AIB expects, so it was not used. Try again later.`];
    }
    let program: Uint8Array;
    try {
      program = await release.extractProgram(archive, asset.file, release.innerFile(rel, this.#platform.split('-')[0]));
    } catch (error) {
      if (error instanceof release.ReleaseError) return ['failed', error.message];
      throw error;
    }
    if (job.cancelled) return ['cancelled', '']; // the marker is written last, and never after a cancel was accepted
    release.writeInstall(job.folder, rel, asset, program, now());
    return ['done', ''];
  }

  /** '' when the installed package is the pinned one and has a usable entry file inside the folder, else one plain line. */
  static verify(folder: string, pkg: string, version: string): string {
    const dir = pathOf(folder, 'node_modules', ...pkg.split('/'));
    const all = [
      ...(adapters.STUDIO_PACKAGES.codex ?? []),
      ...(adapters.STUDIO_PACKAGES.claude ?? []),
      ...Object.values(adapters.BETA_PACKAGES).flat(),
    ];
    const known: adapters.Package = all.find((p) => p[0] === pkg) ?? [pkg, ''];
    let installed: unknown;
    try {
      const data = JSON.parse(Deno.readTextFileSync(pathOf(dir, 'package.json')));
      if (!isDict(data)) throw new Error('not an object');
      installed = data.version ?? null;
    } catch {
      return 'The download finished, but the adapter was not in it.';
    }
    if (installed !== version) {
      return `npm installed version ${installed === null ? 'None' : pyStr(installed)}, not the reviewed version ${version}.`;
    }
    if (!adapters.packageEntry(folder, known)) return "The download finished, but the adapter's start file was not found.";
    // A package that runs its platform binary (BetaNpm.native, OpenCode): that binary must have come with it.
    const native = BETA_AGENTS.find((a) => a.npm?.package === pkg)?.npm?.native;
    if (native) {
      const parts = native[`${Deno.build.os}-${Deno.build.arch}`];
      if (!parts) return `This package has no program for this computer (${Deno.build.os}, ${Deno.build.arch}).`;
      if (!isFile(pathOf(folder, 'node_modules', ...parts))) {
        return "The download finished, but the program for this computer was not in it (npm skipped the agent's platform package).";
      }
    }
    return '';
  }
}
