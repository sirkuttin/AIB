/**
 * Windows shutdown, sign-out and update restarts (2026-12-12: Windows Update rebooted the PC at 03:29 and AIB did nothing about it).
 *   - The tray's hidden window (tray_win_worker.ts) answers WM_QUERYENDSESSION / WM_ENDSESSION. sessionEndMessage() says what to do
 *     with each; the first one that means "the session is ending" fires the handlers set with onSessionEnd().
 *   - main.ts sets one handler: quit the way "Quit AIB" does with work running (the keeper keeps the chats and holds them), so a
 *     session end never kills a working chat and never leaves AIB half closed.
 *   - registerRestart() asks Windows to start AIB again after an update restart (RegisterApplicationRestart), in the tray.
 */

export const WM_QUERYENDSESSION = 0x11;
export const WM_ENDSESSION = 0x16;

export interface SessionEndStep {
  /** The window procedure's answer: 1 to QUERYENDSESSION (AIB never blocks a shutdown), 0 to ENDSESSION. */
  reply: bigint;
  /** The session is ending: start the quit now. */
  quit: boolean;
  /** The process is about to be ended by Windows: hold the window thread a moment so the quit can run. */
  wait: boolean;
}

/** What the tray window does with a message; null for any other message. WM_ENDSESSION with wParam 0 means the shutdown was cancelled. */
export function sessionEndMessage(msg: number, wParam: bigint): SessionEndStep | null {
  if (msg === WM_QUERYENDSESSION) return { reply: 1n, quit: true, wait: false };
  if (msg === WM_ENDSESSION) {
    const ending = BigInt.asUintN(32, wParam) !== 0n;
    return { reply: 0n, quit: ending, wait: ending };
  }
  return null;
}

const handlers = new Set<() => void>();

/** Runs `handler` when Windows says the session is ending. Returns a function that removes it. */
export function onSessionEnd(handler: () => void): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

/** The tray worker's message arrived: run the handlers (each at most once per call, a throw never stops the others). */
export function fireSessionEnd(): void {
  for (const handler of [...handlers]) {
    try {
      handler();
    } catch { /* quitting anyway */ }
  }
}

/** RESTART_NO_CRASH | RESTART_NO_HANG: Windows restarts AIB after an update or restart only (a crash is the keeper's job, rule V1). */
export const RESTART_AFTER_UPDATE_ONLY = 3;

export type RestartCall = (commandLine: string, flags: number) => number;

const realRestartCall: RestartCall = (commandLine, flags) => {
  const kernel = Deno.dlopen('kernel32.dll', { RegisterApplicationRestart: { parameters: ['buffer', 'u32'], result: 'i32' } });
  try {
    const text = new Uint16Array(commandLine.length + 1);
    for (let i = 0; i < commandLine.length; i++) text[i] = commandLine.charCodeAt(i);
    return kernel.symbols.RegisterApplicationRestart(text, flags);
  } finally {
    kernel.close();
  }
};

/**
 * Asks Windows to start this app again, in the tray, after an update restart. The command line is what follows the program name.
 * Windows only, the built app only (the caller checks). Never throws; true when Windows accepted it (S_OK).
 */
export function registerRestart(call: RestartCall = realRestartCall, commandLine = '--start-in-tray'): boolean {
  try {
    return call(commandLine, RESTART_AFTER_UPDATE_ONLY) === 0;
  } catch {
    return false;
  }
}
