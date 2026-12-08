/**
 * Test auth guard (incident 2026-11-25): under test (AGENT_STUDIO_TEST=1) AIB refuses to start a real agent unless its auth is
 * an explicit test setup: a loopback model endpoint (the test's stub) and an API key, never sign-in mode. A temp HOME or config
 * folder does not cover credentials the agent finds elsewhere: the Windows credential store (OS keyring), `gh` auth, Google
 * application-default credentials. Antigravity (agy) did exactly that: its dummy key was ignored, it fell back to the person's own
 * Google sign-in, and a prompt reached Google. So the check is on the launch itself, before the process exists.
 *
 * Fails closed: a provider with no rule here is refused, and so is one whose rule is not met. Pure (env and command in, reason out)
 * so tests can simulate "dummy key ignored -> sign-in mode" for each provider without starting anything.
 */

import { AGENT_LIST } from '../agents/agent_table.ts';

/** The provider of a launch: the chat's provider id, else a guess from the program name. */
function providerOf(provider: string, command: string[]): string {
  const known = AGENT_LIST.filter((a) => a.testAuthRank !== null).map((a) => a.id as string); // agents/agent_table.ts testAuthRank
  const p = provider.toLowerCase();
  if (known.includes(p)) return p;
  const text = command.map((c) => String(c).toLowerCase().replace(/\\/g, '/')).join(' ');
  if (/(^|[ /])agy(\.exe)?( |$)/.test(text) || text.includes('antigravity')) return 'antigravity';
  const guess = AGENT_LIST.filter((a) => a.testAuthRank !== null && a.testAuthRank >= 0).sort((a, b) => a.testAuthRank! - b.testAuthRank!);
  for (const { id } of guess) if (text.includes(id)) return id;
  return p || 'unknown';
}

export function isLoopbackUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

const set = (env: Record<string, string>, name: string) => (env[name] ?? '').trim() !== '';
const loopback = (env: Record<string, string>, ...names: string[]) => names.some((n) => isLoopbackUrl(env[n]));
const anyKey = (env: Record<string, string>, ...names: string[]) => names.some((n) => set(env, n));

function readText(path: string): string {
  try {
    return Deno.readTextFileSync(path);
  } catch {
    return '';
  }
}

/** Why this real-agent launch is not safe under test, or null when its auth is an explicit test setup (stub endpoint + key). */
export function testAuthProblem(provider: string, command: string[], env: Record<string, string>): string | null {
  const id = providerOf(provider, command);
  const need = (why: string) => `${id}: ${why}`;
  switch (id) {
    case 'claude':
      if (!loopback(env, 'ANTHROPIC_BASE_URL')) return need('ANTHROPIC_BASE_URL is not a loopback address (the test stub)');
      if (!set(env, 'ANTHROPIC_API_KEY')) return need('no ANTHROPIC_API_KEY: it would sign in with the account of whoever runs the test');
      if (set(env, 'CLAUDE_CODE_OAUTH_TOKEN') || set(env, 'ANTHROPIC_AUTH_TOKEN')) return need('an OAuth/auth token is set');
      return null;
    case 'codex': {
      let config = env.CODEX_CONFIG ?? '';
      const home = env.CODEX_HOME;
      if (home) config += '\n' + readText(`${home.replace(/[\\/]+$/, '')}/config.toml`);
      const urls = [...config.matchAll(/base_url["']?\s*[:=]\s*["']([^"']+)["']/g)].map((m) => m[1]);
      if (!urls.length || !urls.every(isLoopbackUrl)) return need('no model provider with a loopback base_url in CODEX_CONFIG or CODEX_HOME/config.toml (the stub)');
      if (/requires_openai_auth["']?\s*[:=]\s*true/.test(config)) return need('the model provider requires the account sign-in');
      return null;
    }
    case 'gemini':
      if (!loopback(env, 'GOOGLE_GEMINI_BASE_URL')) return need('GOOGLE_GEMINI_BASE_URL is not a loopback address (the test stub)');
      if (!set(env, 'GEMINI_API_KEY')) return need('no GEMINI_API_KEY: it would use the Google sign-in');
      if (env.GOOGLE_GENAI_USE_VERTEXAI === 'true' || env.GOOGLE_GENAI_USE_GCA === 'true') return need('Vertex / Code Assist mode is on');
      return null;
    case 'antigravity': {
      // AIB runs agy with --gemini-dir <its own folder> only when an API key is saved; without it agy signs in (OS keyring)
      const at = command.lastIndexOf('--gemini-dir');
      if (at < 0 || !String(command[at + 1] ?? '').trim()) return need('no --gemini-dir (no API key saved): agy would use the Google sign-in in the OS keyring');
      if (!loopback(env, 'GOOGLE_GEMINI_BASE_URL')) return need('GOOGLE_GEMINI_BASE_URL is not a loopback address (the test stub)');
      return null;
    }
    case 'qwen': {
      if (!loopback(env, 'OPENAI_BASE_URL', 'ANTHROPIC_BASE_URL', 'GOOGLE_GEMINI_BASE_URL')) return need('no loopback model endpoint (the test stub)');
      if (!anyKey(env, 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY')) return need('no API key: it would use the Qwen OAuth sign-in');
      const settings = readText(`${(env.QWEN_HOME ?? '').replace(/[\\/]+$/, '')}/settings.json`);
      if (env.QWEN_HOME && /qwen-oauth/.test(settings)) return need('QWEN_HOME/settings.json selects the qwen-oauth sign-in');
      return null;
    }
    case 'maki':
      if (!loopback(env, 'ANTHROPIC_BASE_URL')) return need('ANTHROPIC_BASE_URL is not a loopback address (the test stub)');
      if (!set(env, 'ANTHROPIC_API_KEY')) return need('no ANTHROPIC_API_KEY');
      return null;
    case 'copilot':
      // Copilot signs in with the GitHub account (keyring / gh); only its bring-your-own-model mode on a stub is a test setup
      if (!loopback(env, 'COPILOT_PROVIDER_BASE_URL')) return need('COPILOT_PROVIDER_BASE_URL is not a loopback address: Copilot would use the GitHub sign-in');
      if (!anyKey(env, 'COPILOT_PROVIDER_API_KEY', 'COPILOT_PROVIDER_BEARER_TOKEN')) return need('no COPILOT_PROVIDER_API_KEY');
      return null;
    case 'opencode': {
      // OpenCode: the model provider is in its inline config; its own config and data folders must be the test's (XDG_*), never ~/.config/opencode
      const config = env.OPENCODE_CONFIG_CONTENT ?? '';
      const urls = [...config.matchAll(/"baseURL"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
      if (!urls.length || !urls.every(isLoopbackUrl)) return need('no provider baseURL on a loopback address in OPENCODE_CONFIG_CONTENT (the test stub)');
      if (!set(env, 'XDG_CONFIG_HOME') || !set(env, 'XDG_DATA_HOME')) return need("XDG_CONFIG_HOME / XDG_DATA_HOME are not set: it would read the owner's ~/.config/opencode and ~/.local/share/opencode");
      return null;
    }
    case 'kilo': {
      // Kilo (an OpenCode fork): the model provider is in its inline config (AIB sets KILO_CONFIG_CONTENT and OPENCODE_CONFIG_CONTENT); its folders must be the test's
      const config = `${env.KILO_CONFIG_CONTENT ?? ''}\n${env.OPENCODE_CONFIG_CONTENT ?? ''}`;
      const urls = [...config.matchAll(/"baseURL"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
      if (!urls.length || !urls.every(isLoopbackUrl)) return need('no provider baseURL on a loopback address in KILO_CONFIG_CONTENT (the test stub)');
      if (!set(env, 'XDG_CONFIG_HOME') || !set(env, 'XDG_DATA_HOME')) return need("XDG_CONFIG_HOME / XDG_DATA_HOME are not set: it would read the owner's ~/.config/kilo and ~/.local/share/kilo");
      return null;
    }
    case 'goose':
      // goose: its OpenAI provider on a loopback host and a key, the keyring off, its config folder (APPDATA / GOOSE_PATH_ROOT) the test's
      if (!loopback(env, 'OPENAI_HOST')) return need('OPENAI_HOST is not a loopback address (the test stub)');
      if (!set(env, 'OPENAI_API_KEY') || env.GOOSE_PROVIDER !== 'openai') return need('no GOOSE_PROVIDER=openai with an OPENAI_API_KEY: it would use the provider saved in its own config');
      if (env.GOOSE_DISABLE_KEYRING !== '1') return need('GOOSE_DISABLE_KEYRING is not 1: it would read the OS keyring');
      if (!set(env, 'GOOSE_PATH_ROOT') && !set(env, 'APPDATA') && !set(env, 'XDG_CONFIG_HOME')) return need("no GOOSE_PATH_ROOT / APPDATA / XDG_CONFIG_HOME: it would read the owner's goose folder");
      return null;
    case 'kimi':
      // Kimi: its model fully by environment (loopback base url + key), its home folder (config.toml, sign-in) the test's
      if (!loopback(env, 'KIMI_MODEL_BASE_URL')) return need('KIMI_MODEL_BASE_URL is not a loopback address (the test stub)');
      if (!set(env, 'KIMI_MODEL_API_KEY')) return need('no KIMI_MODEL_API_KEY: it would use the Kimi sign-in');
      if (!set(env, 'KIMI_CODE_HOME')) return need("KIMI_CODE_HOME is not set: it would read the owner's ~/.kimi-code");
      return null;
    case 'cline': {
      // Cline: its own data and config folders (--data-dir, --config) holding a provider whose baseUrl is the test's loopback stub
      const value = (flag: string) => {
        const at = command.lastIndexOf(flag);
        return at < 0 ? '' : String(command[at + 1] ?? '').trim();
      };
      const dir = value('--data-dir');
      if (!dir || !value('--config')) return need("no --data-dir and --config: it would read the owner's ~/.cline");
      const urls = [...readText(`${dir.replace(/[\\/]+$/, '')}/settings/providers.json`).matchAll(/"baseUrl"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
      if (!urls.length || !urls.every(isLoopbackUrl)) return need('the data folder has no provider with a loopback baseUrl (the test stub)');
      return null;
    }
    case 'cursor':
      // Cursor: its endpoint on loopback (never api2.cursor.sh), an API key, its config folder the test's
      if (!loopback(env, 'CURSOR_API_ENDPOINT')) return need('CURSOR_API_ENDPOINT is not a loopback address: Cursor would reach its cloud');
      if (!set(env, 'CURSOR_API_KEY')) return need('no CURSOR_API_KEY: it would use the Cursor sign-in');
      if (!set(env, 'CURSOR_CONFIG_DIR')) return need("CURSOR_CONFIG_DIR is not set: it would read the owner's ~/.cursor");
      return null;
    default:
      return need('no test auth rule for this agent: refusing to start it');
  }
}

/** Env that closes the credential fallbacks an env var can close: gh, gcloud / Google application-default, and tokens. */
export function testCredentialEnv(home: string): Record<string, string> {
  const sep = home.includes('\\') ? '\\' : '/';
  return {
    GH_CONFIG_DIR: `${home}${sep}gh`,
    CLOUDSDK_CONFIG: `${home}${sep}gcloud`,
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    GOOGLE_APPLICATION_CREDENTIALS: '',
  };
}

/** Throws (before the process exists) when a real agent would start under test without an explicit test auth setup. */
export function assertTestAuth(provider: string, command: string[], env: Record<string, string>): void {
  const problem = testAuthProblem(provider, command, env);
  if (problem) {
    throw new Error(
      `Test auth guard: refusing to start a real agent under test (${problem}). A real agent in a test must run on a dummy key and the test's stub ` +
        'endpoint, never on a sign-in: the OS keyring, gh and Google credentials are not covered by a temp HOME.',
    );
  }
}

/**
 * Sign-in status probes that only read credential files (the WSL helper's signinStatus): under test the folder they read must be a
 * temp folder, never the owner's real home. Returns the refusal reason, or null when allowed (not under test, or a temp home).
 */
export function signinReadProblem(home: string, testing: boolean = Deno.env.get('AGENT_STUDIO_TEST') === '1'): string | null {
  if (!testing) return null;
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const h = norm(home);
  const temps = ['TMPDIR', 'TEMP', 'TMP'].map((n) => Deno.env.get(n) ?? '').filter(Boolean).map(norm).concat(['/tmp']);
  if (h && temps.some((t) => t && (h === t || h.startsWith(t + '/')))) return null;
  return 'Test auth guard: refusing to read agent sign-in files outside a temp folder under test (they are the account of whoever runs the test).';
}
