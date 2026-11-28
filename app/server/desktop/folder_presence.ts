/**
 * Which project folders are gone from the disk. A project whose folder no longer exists (a temp folder a test run made and deleted,
 * an unplugged drive) is left out of the project list; it is not removed or hidden anywhere, so it comes back by itself once the
 * folder exists again. Read-only: this only stats folders, and never writes or deletes anything.
 *
 * Cached: an answer lives for TTL_MS, so the page polling every few seconds costs no stat in between, however many windows ask.
 * Network paths (UNC, mapped shares) are not stat-ed (a dead share can hang for a minute) and count as present. So do WSL projects
 * (any other foreign path): Windows never looks into a distro. A `wsl://` project is gone only when its distro is running and itself
 * says the folder is missing (wslStat, asked in the background, cached like the rest); a stopped distro never hides its projects.
 */
import { isNetworkPath } from '../web/security.ts';
import { isForeignPath, isWslRef, wslLocOf } from '../platform/location.ts';
import { wslHostsInUse } from '../wsl/hosts.ts';

export const TTL_MS = 30_000;
export const MAX_PATHS = 200;
const MAX_ENTRIES = 5000;

export interface PresenceHooks {
  /** true when the folder is there, false when it is gone, true for any error that is not "not found" (stay visible when unsure). */
  stat: (path: string) => boolean;
  now: () => number;
  /**
   * Ask a RUNNING distro whether a Linux folder is there: true / false, or null when it cannot say (distro off or not ready, no
   * answer in time). Not given: WSL projects always count as present.
   */
  wslStat?: (distro: string, linuxPath: string) => Promise<boolean | null>;
}

const WSL_ASK_MS = 5000;
/** The real ask: only a host that is already ready (never starts a distro, never installs), one fs.stat with a short timeout. */
export function runningDistroStat(distro: string, linuxPath: string): Promise<boolean | null> {
  const host = wslHostsInUse()?.peek(distro);
  if (!host || host.state !== 'ready') return Promise.resolve(null);
  return host.call('fs.stat', { path: linuxPath }, { timeoutMs: WSL_ASK_MS }).then((st) => st.exists && st.isDir, () => null);
}

export const defaultHooks: PresenceHooks = {
  wslStat: runningDistroStat,
  stat(path) {
    try {
      return Deno.statSync(path).isDirectory;
    } catch (error) {
      return !(error instanceof Deno.errors.NotFound || error instanceof Deno.errors.NotADirectory);
    }
  },
  now: () => Date.now(),
};

/** At most this many WSL folders are asked about at once (each is one small call into a distro that is already running). */
const MAX_WSL_INFLIGHT = 4;

export class FolderPresence {
  #seen = new Map<string, { gone: boolean; at: number }>();
  #wsl = new Map<string, { gone: boolean; at: number }>();
  #asking = new Set<string>();
  /** How many stats were made (tests check the cache with it). */
  stats = 0;
  /** How many asks went to a distro (tests check the cache with it). */
  wslAsks = 0;

  constructor(readonly hooks: PresenceHooks = defaultHooks, readonly ttl = TTL_MS) {}

  /**
   * A WSL project: present until a RUNNING distro itself says the folder is missing. Never waits: the answer is the cached one
   * (present when nothing is known), and a stale or unknown one is asked for in the background (the next poll sees it). A distro
   * that is off, starting or fails to answer is "unknown", which counts as present; a distro is never started for this.
   */
  #wslGone(path: string): boolean {
    const probe = this.hooks.wslStat;
    const loc = probe ? wslLocOf(path) : null;
    if (!probe || !loc) return false;
    const at = this.hooks.now();
    const hit = this.#wsl.get(path);
    if (hit && at - hit.at < this.ttl && at >= hit.at) return hit.gone;
    if (this.#asking.has(path) || this.#asking.size >= MAX_WSL_INFLIGHT) return hit?.gone ?? false;
    this.#asking.add(path);
    this.wslAsks++;
    probe(loc.distro, loc.linuxPath).then((present) => present === null ? false : !present, () => false).then((gone) => {
      if (this.#wsl.size >= MAX_ENTRIES) this.#wsl.clear();
      this.#wsl.set(path, { gone, at: this.hooks.now() });
    }).finally(() => this.#asking.delete(path));
    return hit?.gone ?? false;
  }

  isGone(path: string): boolean {
    if (path && path.length <= 1024 && !isNetworkPath(path) && isWslRef(path)) return this.#wslGone(path);
    if (!path || path.length > 1024 || isNetworkPath(path) || isForeignPath(path)) return false;
    const at = this.hooks.now();
    const hit = this.#seen.get(path);
    if (hit && at - hit.at < this.ttl && at >= hit.at) return hit.gone;
    this.stats++;
    const gone = !this.hooks.stat(path);
    if (this.#seen.size >= MAX_ENTRIES) this.#seen.clear();
    this.#seen.set(path, { gone, at });
    return gone;
  }

  /** The folders among `paths` that are gone. */
  gone(paths: unknown): string[] {
    const out: string[] = [];
    for (const p of (Array.isArray(paths) ? paths : []).slice(0, MAX_PATHS)) {
      if (typeof p === 'string' && this.isGone(p)) out.push(p);
    }
    return out;
  }
}

/** The one cache of the running server. */
export const presence = new FolderPresence();
