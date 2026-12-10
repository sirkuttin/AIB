/**
 * One place that keeps git run by tests and tools away from the real repo. Inside a worktree git exports GIT_DIR, GIT_INDEX_FILE and
 * friends to hooks and `!` aliases; a child git that inherits them ignores its cwd and works on the repo they name (2026-12-07 incident:
 * a test's `git init` and `git config user.name t` hit the real AIB repo). Every test/tool git spawn goes through gitCommand().
 */

/**
 * True for every variable git reads to pick or alter a repo (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_COMMON_DIR, GIT_CONFIG*, ...).
 * Only the commit author/committer name, email and date are kept: tests set them for byte-identical commits and they never aim git at
 * another repo.
 */
export const isGitEnvVar = (name: string): boolean => {
  const n = name.toUpperCase();
  return n.startsWith('GIT_') && !/^GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)$/.test(n);
};

/** The parent's environment without any GIT_* variable. */
export function cleanGitEnv(base: Record<string, string> = Deno.env.toObject()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (!isGitEnvVar(k)) out[k] = v;
  }
  return out;
}

/** new Deno.Command('git', ...) with inherited GIT_* removed. A GIT_* the caller passes in `env` is kept (it is deliberate). */
export function gitCommand(options: Deno.CommandOptions = {}): Deno.Command {
  return new Deno.Command('git', { ...options, clearEnv: true, env: { ...cleanGitEnv(), ...(options.env ?? {}) } });
}
