/**
 * Imported by every Deno test file (through _assert.ts, _e2e.ts and _steer_lab.ts): when the process ends, the shared repo this checkout
 * belongs to must look as it did when the process started. A test that ran git against the real repo (2026-12-07 and 2026-12-12: core.bare
 * flipped to true) now fails the run, whichever file a builder ran, not only the full suite (tools/test.ts). No subprocess: it reads the
 * shared config and the worktree folders directly. AIB_REPO_GUARD=0 switches it off.
 */
import { repoChanges, restoreHelp, type RepoSnapshot, snapshotRepoFast } from '../../tools/repo_guard.ts';

// AIB_REPO_GUARD_ROOT: the guard's own test points it at a throwaway repo
const ROOT = Deno.realPathSync(Deno.env.get('AIB_REPO_GUARD_ROOT') ?? decodeURIComponent(new URL('../../', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'));

/** The failure text for a changed repo, or '' when it is as it was. Exported for the guard test. */
export function repoGuardReport(root: string, before: RepoSnapshot | null, file: string): string {
  const after = snapshotRepoFast(root);
  if (!before || !after) return '';
  const problems = repoChanges(before, after);
  return problems.length ? `REPO GUARD: ${file}\n${restoreHelp(problems, before)}` : '';
}

const g = globalThis as unknown as { __aibRepoGuard?: boolean };
if (Deno.env.get('AIB_REPO_GUARD') !== '0' && !g.__aibRepoGuard) {
  g.__aibRepoGuard = true;
  const before = snapshotRepoFast(ROOT);
  globalThis.addEventListener('unload', () => {
    const text = repoGuardReport(ROOT, before, Deno.mainModule);
    if (text) {
      console.error('\n' + text + '\n');
      Deno.exit(1);
    }
  });
}
