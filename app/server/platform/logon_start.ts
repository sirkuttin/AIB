/**
 * "Start AIB when I sign in to Windows" (Settings > Server, on by default): one HKCU Run value, `AIB`, that starts the
 * app in the tray (--start-in-tray: no window over the person's work, only the tray icon). Nothing else is touched; turning the setting
 * off deletes the value. Only the built desktop app on Windows writes it (a source run would register the deno program). The registry
 * is reached through a writer the caller gives, so tests record instead of touching the real HKCU.
 */

import { isCompiled } from '../core/app.ts';
import { isDict } from '../core/py.ts';
import { readJsonFile, saveJson } from '../state/json.ts';
import { pathOf } from '../state/paths.ts';
import { hkcuDeleteValue, hkcuSetText, hkcuValue } from './registry.ts';

/** The switch lives in <state>/logon-start.json, apart from Settings (state/settings.ts keeps its exact shape), like swarm-settings.json. */
export const FILE = 'logon-start.json';
/** On by default (owner decision 2026-12-12); a saved enabled:false wins. */
export const LOGON_START_DEFAULT = true;

export function logonStartEnabled(stateDir: string | null): boolean {
  if (!stateDir) return LOGON_START_DEFAULT;
  try {
    const [status, raw] = readJsonFile(pathOf(stateDir, FILE));
    if (status === 'ok' && isDict(raw) && typeof raw.enabled === 'boolean') return raw.enabled;
  } catch { /* unreadable: the default */ }
  return LOGON_START_DEFAULT;
}

export function setLogonStartEnabled(stateDir: string, on: boolean): void {
  saveJson(pathOf(stateDir, FILE), { enabled: on }, '.logon-start-');
}

export const RUN_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const RUN_VALUE = 'AIB';

/** The few registry calls the Run entry needs. */
export interface RunWriter {
  name: string;
  /** The current value, undefined when there is none. */
  read(): string | undefined;
  set(command: string): void;
  remove(): void;
}

/** The command the Run value holds: the app, started in the tray. */
export function logonCommand(exe: string): string {
  return `"${exe}" --start-in-tray`;
}

export interface LogonStartStatus {
  /** The setting as last applied. */
  on: boolean;
  /** The Run value is there and starts this app. */
  registered: boolean;
  /** Why the registry refused; '' when fine. */
  error: string;
  /** 'windows-run-key', or 'none' when this run does not take part (not the built Windows app, or a test). */
  backend: string;
}

export class LogonStart {
  #on = false;
  #error = '';
  #registered = false;

  constructor(readonly writer: RunWriter | null, readonly exe: string) {}

  /** Writes or removes the Run value so it matches `on`; never throws (a refusal is in status().error). */
  apply(on: boolean): LogonStartStatus {
    this.#on = on;
    this.#error = '';
    const writer = this.writer;
    if (!writer) return this.status();
    try {
      const want = logonCommand(this.exe);
      if (on) {
        if (writer.read() !== want) writer.set(want);
      } else if (writer.read() !== undefined) writer.remove();
      this.#registered = writer.read() === want;
    } catch (error) {
      this.#error = error instanceof Error ? error.message : String(error);
    }
    return this.status();
  }

  status(): LogonStartStatus {
    return { on: this.#on, registered: this.#registered, error: this.#error, backend: this.writer?.name ?? 'none' };
  }
}

/** The real Run key through advapi32. Windows only. */
export function realRunWriter(): RunWriter {
  return {
    name: 'windows-run-key',
    read: () => {
      const value = hkcuValue(RUN_KEY, RUN_VALUE);
      return typeof value === 'string' ? value : undefined;
    },
    set: (command) => hkcuSetText(RUN_KEY, RUN_VALUE, command),
    remove: () => hkcuDeleteValue(RUN_KEY, RUN_VALUE),
  };
}

/** The writer this run uses: the real Run key in the built Windows app only; none on other systems, in a source run and in a test run. */
export function realLogonWriter(
  env: (k: string) => string | undefined = (k) => Deno.env.get(k),
  os: string = Deno.build.os,
  exe: string = Deno.execPath(),
): RunWriter | null {
  if (os !== 'windows' || env('AGENT_STUDIO_TEST') === '1' || !isCompiled(exe)) return null;
  return realRunWriter();
}
