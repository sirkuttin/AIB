/**
 * Vibe (Mistral) runs shell commands without asking in its auto-approve mode and has no hook AIB can use, so AIB gives it its own deny
 * list, the same idea as OpenCode (acp/opencode_config.ts). The catch: Vibe reads its tool settings from the `tools` table of its
 * config.toml, and the environment override `VIBE_TOOLS` (a JSON object) REPLACES that whole table. AIB therefore never sets it blind:
 * it reads the user's own `tools` table (config.toml in VIBE_HOME, else ~/.vibe; read only, never written), takes an earlier
 * VIBE_TOOLS over it, and writes the merged object back, with AIB's prefixes appended to `bash.denylist` (the user's own denylist
 * when there is one, else Vibe's default list). Everything else in `tools` is carried over untouched.
 * When the config cannot be read with certainty (TOML this small reader does not know, VIBE_TOOLS not an object) nothing is set and the
 * permission-request fallback stays the only guard (honest gap, never a replaced list).
 * Vibe's denylist matches the START of a command, so this is weaker than OpenCode's globs: `git -C x worktree remove` and a link made
 * by `ln -s` or `New-Item` are not covered. UNCONFIRMED against a real run (no install): the key names `tools.bash.denylist` and the
 * default list are from Vibe's source as remembered.
 */
import { factsOf } from '../agents/agent_table.ts';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** Command starts Vibe's denylist gets (shell_guard.ts and kill_by_name.ts rules, as far as a command-start match can say them). */
export const VIBE_DENY_PREFIXES: readonly string[] = [
  'git worktree remove',
  'mklink',
  'pkill',
  'killall',
  'taskkill /IM',
  'taskkill /im',
  'taskkill.exe /IM',
  'taskkill.exe /im',
  'Stop-Process -Name',
  'Stop-Process -ProcessName',
];

/** Vibe's own default bash denylist, used when the user's config has none (it is replaced by ours, so it has to be carried over). */
export const VIBE_DEFAULT_DENYLIST: readonly string[] = [
  'gdb', 'pdb', 'passwd', 'nano', 'vim', 'vi', 'emacs', 'bash -i', 'sh -i', 'zsh -i', 'fish -i', 'dash -i', 'screen', 'tmux',
];

// ---- a small TOML reader: only what is needed to carry the `tools` table over -----------------------------------------------------
class Cursor {
  i = 0;
  constructor(readonly s: string) {}
  peek = () => this.s[this.i] ?? '';
  eof = () => this.i >= this.s.length;
  blanks(newlines: boolean): void {
    for (;;) {
      const c = this.peek();
      if (c === ' ' || c === '\t' || c === '\r' || (newlines && c === '\n')) this.i++;
      else if (c === '#') while (!this.eof() && this.peek() !== '\n') this.i++;
      else return;
    }
  }
  expect(c: string): void {
    if (this.peek() !== c) throw new Error(`expected ${c}`);
    this.i++;
  }
}

function readString(c: Cursor): string {
  const q = c.peek();
  if (c.s.startsWith(q.repeat(3), c.i)) throw new Error('multi-line strings are not read');
  c.i++;
  let out = '';
  for (;;) {
    if (c.eof() || c.peek() === '\n') throw new Error('unterminated string');
    const ch = c.peek();
    c.i++;
    if (ch === q) return out;
    if (q === '"' && ch === '\\') {
      const e = c.peek();
      c.i++;
      const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' };
      if (e in simple) out += simple[e];
      else if (e === 'u' || e === 'U') {
        const n = e === 'u' ? 4 : 8;
        const hex = c.s.slice(c.i, c.i + n);
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== n) throw new Error('bad escape');
        out += String.fromCodePoint(parseInt(hex, 16));
        c.i += n;
      } else throw new Error('bad escape');
    } else out += ch;
  }
}

function readKey(c: Cursor): string[] {
  const parts: string[] = [];
  for (;;) {
    c.blanks(false);
    const ch = c.peek();
    if (ch === '"' || ch === "'") parts.push(readString(c));
    else {
      const m = /^[A-Za-z0-9_-]+/.exec(c.s.slice(c.i));
      if (!m) throw new Error('bad key');
      parts.push(m[0]);
      c.i += m[0].length;
    }
    c.blanks(false);
    if (c.peek() === '.') c.i++;
    else return parts;
  }
}

function readValue(c: Cursor): unknown {
  c.blanks(false);
  const ch = c.peek();
  if (ch === '"' || ch === "'") return readString(c);
  if (ch === '[') {
    c.i++;
    const list: unknown[] = [];
    for (;;) {
      c.blanks(true);
      if (c.peek() === ']') {
        c.i++;
        return list;
      }
      list.push(readValue(c));
      c.blanks(true);
      if (c.peek() === ',') c.i++;
      else if (c.peek() !== ']') throw new Error('bad array');
    }
  }
  if (ch === '{') {
    c.i++;
    const table: Json = {};
    for (;;) {
      c.blanks(false);
      if (c.peek() === '}') {
        c.i++;
        return table;
      }
      const key = readKey(c);
      c.blanks(false);
      c.expect('=');
      assign(table, key, readValue(c));
      c.blanks(false);
      if (c.peek() === ',') c.i++;
      else if (c.peek() !== '}') throw new Error('bad inline table');
    }
  }
  const m = /^[^\s,\]}#]+/.exec(c.s.slice(c.i));
  if (!m) throw new Error('no value');
  c.i += m[0].length;
  const t = m[0];
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^[+-]?\d[\d_]*$/.test(t)) return parseInt(t.replaceAll('_', ''), 10);
  if (/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(t)) return parseFloat(t.replaceAll('_', ''));
  throw new Error('value not read: ' + t);
}

function assign(root: Json, path: string[], value: unknown): void {
  let at = root;
  for (const p of path.slice(0, -1)) {
    const next = at[p];
    if (next === undefined) at[p] = {};
    else if (!isObject(next)) throw new Error('key clash');
    at = at[p] as Json;
  }
  at[path[path.length - 1]] = value;
}

/** The `tools` table of a Vibe config.toml as an object ({} when it has none); null when the text uses TOML this reader does not know. */
export function parseToolsToml(text: string): Json | null {
  try {
    const c = new Cursor(text.replace(/^﻿/, ''));
    const root: Json = {};
    let table: string[] = [];
    for (;;) {
      c.blanks(true);
      if (c.eof()) break;
      if (c.peek() === '[') {
        if (c.s.startsWith('[[', c.i)) {
          c.i += 2;
          const key = readKey(c);
          if (key[0] === 'tools') return null; // arrays of tables under tools: not read
          c.blanks(false);
          c.expect(']');
          c.expect(']');
          table = key;
        } else {
          c.i++;
          table = readKey(c);
          c.blanks(false);
          c.expect(']');
        }
        continue;
      }
      const key = readKey(c);
      c.blanks(false);
      c.expect('=');
      const value = readValue(c);
      c.blanks(false);
      if (c.peek() !== '\n' && !c.eof()) throw new Error('trailing text');
      const full = [...table, ...key];
      if (full[0] === 'tools') assign(root, full, value);
    }
    const tools = root.tools;
    return isObject(tools) ? tools : {};
  } catch {
    return null;
  }
}

/** The user's config.toml text of Vibe (VIBE_HOME, else ~/.vibe), read only; '' when there is none; null when it cannot be read. */
export function readVibeConfigText(): string | null {
  const home = Deno.env.get('VIBE_HOME') || (Deno.env.get('HOME') || Deno.env.get('USERPROFILE') || '') + '/.vibe';
  try {
    return Deno.readTextFileSync(home + '/config.toml');
  } catch (e) {
    return e instanceof Deno.errors.NotFound ? '' : null;
  }
}

/** The merged `tools` object for VIBE_TOOLS (see the file comment); null when it cannot be built with certainty. */
export function vibeToolsWithDeny(configText: string | null, inheritedEnv: string | undefined): Json | null {
  if (configText === null) return null;
  const fromFile = parseToolsToml(configText);
  if (fromFile === null) return null;
  let tools: Json = fromFile;
  if (inheritedEnv && inheritedEnv.trim()) {
    try {
      const parsed = JSON.parse(inheritedEnv);
      if (!isObject(parsed)) return null;
      tools = { ...tools, ...parsed }; // an earlier VIBE_TOOLS replaces the file's `tools` per tool, as Vibe's layers do
    } catch {
      return null;
    }
  }
  const bash = isObject(tools.bash) ? { ...tools.bash } : {};
  const existing = Array.isArray(bash.denylist) ? bash.denylist.filter((v): v is string => typeof v === 'string') : [...VIBE_DEFAULT_DENYLIST];
  const list = [...existing];
  for (const p of VIBE_DENY_PREFIXES) if (!list.includes(p)) list.push(p);
  return { ...tools, bash: { ...bash, denylist: list } };
}

/** `env` with the agent's deny variable (table denyEnv: Vibe's VIBE_TOOLS) merged; `env` itself for any other agent or when unsure. */
export function withVibeDeny(
  provider: string,
  env: Record<string, string>,
  inheritedEnv: string | undefined = undefined,
  configText: string | null = readVibeConfigText(),
): Record<string, string> {
  const name = factsOf(provider)?.denyEnv;
  if (!name) return env;
  const merged = vibeToolsWithDeny(configText, env[name] ?? inheritedEnv ?? Deno.env.get(name));
  return merged === null ? env : { ...env, [name]: JSON.stringify(merged) };
}
