/**
 * Where a Deno test puts the project folders of a REAL agent, and anything else that must live outside the home folder (and outside the OS
 * temp folder, which sits inside it on Windows): the Python helper this replaced was agent_mkdtemp, now retired. Claude Code walks the parent
 * folders of its working folder for CLAUDE.md, so a project under the user's temp folder would load the owner's ~/.claude/CLAUDE.md.
 *
 * The one test root: tools/test.ts creates <winBase()>\<run-id>\ (Windows; D:\aib-test when a D: drive exists) or /tmp/aib-test-<run-id>/ (elsewhere), passes it in
 * AIB_TEST_AGENT_TMP and removes it when the run ends (tools/test_root.ts). A test started by hand (no runner) makes its own such root,
 * with the marker file, and removes it when the process ends; a crash leaves it for the next runner's stale sweep (older than 4 hours).
 * Tests and probes never create folders anywhere else outside the OS temp folder, and clean their own folders in finally blocks.
 */
import { winBase } from '../../tools/test_root.ts';

const MARKER = '.aib-test-root';
let own: string | null = null;

export function agentTempRoot(): string {
  const given = Deno.env.get('AIB_TEST_AGENT_TMP');
  if (given) {
    Deno.mkdirSync(given, { recursive: true });
    return given;
  }
  if (!own) {
    const win = Deno.build.os === 'windows';
    const stamp = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${crypto.randomUUID().slice(0, 6)}`;
    const base = win ? winBase() : '/tmp';
    const root = win ? `${base}\\adhoc-${stamp}` : `${base}/aib-test-adhoc-${stamp}`;
    Deno.mkdirSync(root, { recursive: true });
    Deno.writeTextFileSync(root + (win ? '\\' : '/') + MARKER, `${Date.now()}\n`);
    own = root;
    globalThis.addEventListener('unload', () => {
      try {
        Deno.removeSync(root, { recursive: true });
      } catch { /* the runner's stale sweep gets it */ }
      if (win) {
        try {
          Deno.removeSync(base); // only when empty
        } catch { /* other roots live there */ }
      }
    });
  }
  return own;
}

/** A new folder under agentTempRoot(); the caller removes it (the runner removes the whole root at the end of the run anyway). */
export function agentTempDirSync(prefix = 'aib-'): string {
  return Deno.makeTempDirSync({ dir: agentTempRoot(), prefix });
}

/** A real path of a new folder outside the home folder (agentTempDirSync). */
export function outsideHome(prefix: string): string {
  return Deno.realPathSync(agentTempDirSync(prefix));
}

/** True when `path` is the user's home folder or inside it (HOME / USERPROFILE, resolved). */
export function insideHome(path: string): boolean {
  const win = Deno.build.os === 'windows';
  const sep = win ? '\\' : '/';
  const real = (p: string) => {
    try {
      return Deno.realPathSync(p);
    } catch {
      return p;
    }
  };
  const norm = (p: string) => (win ? real(p).replaceAll('/', '\\').toLowerCase() : real(p));
  const homes = new Set<string>();
  for (const name of ['USERPROFILE', 'HOME']) if (Deno.env.get(name)) homes.add(norm(Deno.env.get(name)!));
  const target = norm(path);
  for (const home of homes) {
    let trimmed = home;
    while (trimmed.length > 1 && (trimmed.endsWith('/') || trimmed.endsWith('\\'))) trimmed = trimmed.slice(0, -1);
    if (target === home || target.startsWith(trimmed + sep)) return true;
  }
  return false;
}
