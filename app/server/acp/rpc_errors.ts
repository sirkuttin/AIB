/** Errors and sign-in descriptions from the agent's JSON-RPC replies (rpc_errors.py). */
import { clip, dictOr, isDict, isStr, listOr, pyJsonDumps, pyLen } from '../core/py.ts';
import { isClaudeFamily } from '../agents/claude_family.ts';

/** A JSON-RPC error response from the agent, keeping its code and data. */
export class RpcError extends Error {
  readonly code: unknown;
  readonly data: unknown;
  constructor(error: unknown) {
    const err = isDict(error) ? error : { message: String(error) };
    super(String(err.message || (isDict(error) ? pyDictRepr(err) : err.message)));
    this.code = err.code ?? null;
    this.data = err.data ?? null;
  }
}

/** str(dict) is only used when an error has no message; good enough to be readable (the exact text is not part of any contract). */
function pyDictRepr(value: Record<string, unknown>): string {
  return '{' + Object.entries(value).map(([k, v]) => `'${k}': ${typeof v === 'string' ? `'${v}'` : JSON.stringify(v)}`).join(', ') + '}';
}

/**
 * An agent's bare "Internal error" (JSON-RPC -32603) keeps its reason in `data` (codex-acp: a string, or {details|message|error|reason}).
 * The error with that reason on the message ("Internal error: <reason>"), so a failed opening says why; any other error unchanged.
 */
export function withDetail(error: unknown): unknown {
  if (!isDict(error) || !isStr(error.message) || !/^internal error\.?$/i.test(error.message.trim())) return error;
  const data = error.data;
  let reason = '';
  if (isStr(data)) reason = data;
  else if (isDict(data)) {
    for (const key of ['details', 'message', 'error', 'reason']) {
      if (isStr(data[key]) && data[key].trim()) {
        reason = data[key];
        break;
      }
    }
  }
  reason = reason.replace(/\s+/g, ' ').trim();
  return reason ? { ...error, message: `${error.message.trim().replace(/\.$/, '')}: ${clip(reason, 400)}` } : error;
}

export class PromptStateUnknown extends Error {}

const AUTH_WORDS = /auth|log.?in|sign.?in|credential/i;

/** ACP reports missing authentication as code -32000 (auth_required). */
export function isAuthRequired(error: unknown): boolean {
  if (!(error instanceof RpcError)) return false;
  const text = `${error.message} ${error.data !== null && error.data !== undefined ? pyJsonDumps(error.data) : ''}`;
  return (error.code === -32000 && AUTH_WORDS.test(text)) || text.includes('auth_required');
}

export interface AuthMethod {
  id: string;
  name: string;
  description: string;
  kind: 'agent' | 'terminal' | 'env_var' | 'other';
  instructions: string;
  /**
   * A terminal method of ACP type "terminal" (clientCapabilities.auth.terminal): the args AIB appends to the agent's own launcher and
   * runs in an AIB terminal when the person clicks Sign in. Only when the agent advertised plain words (Deno only).
   */
  args?: string[];
}

/** 1 to 12 plain words with no character a shell would read (beta_signin cleanTerminalArgs), else null. */
function runnableArgs(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 12) return null;
  const ok = value.every((a) => isStr(a) && a.length > 0 && a.length <= 200 && !/[&|<>^%!"`$;\r\n\0]/.test(a));
  return ok ? [...value as string[]] : null;
}

const text = (value: unknown, limit = 500) => (isStr(value) ? clip(value, limit) : '');

/**
 * Normalize initialize.authMethods. kind 'agent' = the client can call authenticate;
 * anything else is shown as instructions and never executed by AIB.
 */
export function describeAuthMethods(methods: unknown, provider = ''): AuthMethod[] {
  const out: AuthMethod[] = [];
  for (const item of Array.isArray(methods) ? methods.slice(0, 20) : []) {
    if (!isDict(item) || !isStr(item.id) || !item.id || pyLen(item.id) > 256) continue;
    const meta = dictOr(item._meta);
    const term = isDict(meta['terminal-auth']) ? meta['terminal-auth'] : null;
    let kind: AuthMethod['kind'] = 'agent';
    let instructions = '';
    const mtype = item.type;
    if (term !== null || mtype === 'terminal') {
      kind = 'terminal';
      const src = term ?? item;
      const args = listOr(src.args);
      const parts = [...(isStr(src.command) ? [src.command] : []), ...args.filter(isStr)];
      const command = text(parts.slice(0, 20).join(' '), 300);
      if (command) instructions = `Run \`${command}\` in a terminal, complete the sign-in, then choose Retry.`;
      else if (isClaudeFamily(provider)) instructions = 'Run `claude /login` in a terminal, complete the sign-in, then choose Retry.';
      else instructions = "Complete this sign-in in the agent's own command-line tool, then choose Retry.";
    } else if (mtype === 'env_var') {
      kind = 'env_var';
      const names = listOr(item.vars).filter(isDict).map((v) => v.name).filter(isStr);
      instructions = names.length
        ? 'Set ' + names.slice(0, 10).map((n) => `\`${text(n, 80)}\``).join(', ') +
          ' in the environment that starts the agent, restart AIB, then retry. AIB never asks for secrets.'
        : 'Configure the credentials this agent documents, restart AIB, then retry.';
    } else if (isStr(mtype) && mtype !== 'agent') {
      kind = 'other';
      instructions = "This sign-in type is not supported inside AIB. Complete it with the agent's own tools, then choose Retry.";
    }
    const method: AuthMethod = { id: item.id, name: text(item.name) || item.id, description: text(item.description, 1000), kind, instructions };
    if (kind === 'terminal' && mtype === 'terminal') {
      const args = runnableArgs(item.args);
      if (args) method.args = args;
    }
    out.push(method);
  }
  return out;
}
