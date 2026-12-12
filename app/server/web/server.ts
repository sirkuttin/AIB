/**
 * The Deno web server (studio.py's web side, web_handler.py's dispatch). One gate for every request (security.ts), then the route:
 * the live routes answered by the agent host (live_routes.ts), AIB routes (studio_routes.ts), the transcript viewer
 * (transcripts/monitor.ts), the page files and bootstrap below. Every route is served here.
 * work/deno/contract_*_test.ts check the HTTP API over HTTP.
 */
import { type Backend, KeepAwake, realBackend } from '../platform/keep_awake.ts';
import { LogonStart, realLogonWriter, type RunWriter } from '../platform/logon_start.ts';
import { ABOUT_LINE, APP_ROOT, APP_VERSION, servedFile, VERSION_LABEL } from '../core/app.ts';
import type { LiveBackend } from '../host/backend.ts';
import { HostUnavailable } from '../host/host_client.ts';
import { keeperProblem } from '../keeper/link.ts';
import { ConversationState, ProjectPrefs, ReadState, SettingsStore } from '../state/store.ts';
import { ViewPrefs, ViewPrefsBusy } from '../state/view_prefs.ts';
import { authorize, drawingHeaders, Gate, newToken, Principal, Refusal, REMOTE_PC, securityHeaders, TOKEN_HEADER } from './security.ts';
import { KEY_FIELD, listedForComputer, PcTranscripts } from '../remote/pc_transcripts.ts';
import { routeKind, ROUTES } from './routes.ts';
import { handleGet as monitorGet, type Source } from '../transcripts/monitor.ts';
import { keptLinesIn } from '../history/lines.ts';
import { stoppedWhyIn } from '../swarm/registry.ts';
import { reapedWhyIn } from '../subagents/reap.ts';
import { makeAliveCheck, makeGoneCheck } from '../transcripts/gone.ts';
import { liveRoutes } from './live_routes.ts';
import { chatAibOf, makeLauncher, ownGatePost, savedFolders, type AibHandler, aibOf, aibRoutes } from './aib_routes.ts';
import { type AgentOptions, notices } from './shared.ts';
import { check as checkArtifactKey } from '../artifacts/keys.ts';
import { Artifacts } from './artifact_wiring.ts';
import type { Launcher } from '../desktop/editors.ts';
import { FolderMemory } from '../desktop/folders.ts';
import { Refused } from '../worktrees/merge.ts';
import { readMoved } from '../state/moved_chats.ts';
import { EditorError } from '../desktop/editors.ts';
import type { UpdateService } from '../desktop/updater.ts';
import { cleanNotifyRequest, type DesktopNotifications } from '../desktop/notify.ts';
import { MAX_PROMPT_BODY_BYTES } from '../acp/attachments.ts';
import { pathStr } from '../platform/pypath.ts';
import { storedSessions } from '../history/stored_chats.ts';
import { serve, type Server as HttpServer } from '../platform/http_serve.ts';
import { TerminalSessions } from '../terminal/sessions.ts';
import type { KeeperLink } from '../keeper/link.ts';
import { TERMINAL_SOCKET, terminalRoutes, terminalSocket } from './terminal_routes.ts';
import { RemovedProjects } from '../desktop/project_delete.ts';
import { allRoute } from './cleanup_routes.ts';
import { filterSessions, folderOfSession, projectAdd, projectRemove } from './project_routes.ts';
import { FolderPresence, presence } from '../desktop/folder_presence.ts';
import { AddedProjects } from '../desktop/added_projects.ts';
import { moveDesktopPort } from '../desktop/window.ts';
import { portFree } from '../remote/port.ts';
import { filesRoutes } from './files_routes.ts';
import { reviewRoutes } from './review_routes.ts';
import { DOCS_SOCKET, docsRoutes, docsSocket } from './docs_routes.ts';
import { FILES_SOCKET, filesSocket, liveFilesRoutes } from './live_files_routes.ts';
import { LiveFiles } from '../files/live_files.ts';
import { DocStore } from '../docs/store.ts';
import { ArtifactHistory } from '../docs/history.ts';
import { installWslDocFs } from '../wsl/docs.ts';
import { type AccessOptions, PhoneAccess } from '../remote/access.ts';
import { Presence } from '../attention/presence.ts';
import { InboxService } from '../attention/inbox.ts';
import { inboxAct } from '../attention/inbox_act.ts';
import type { DeviceStore } from '../remote/devices.ts';
import { devicesRoutes } from './devices_routes.ts';
import { pcsyncRoutes } from './pcsync_routes.ts';
import { PcSync, type PcSyncOptions } from '../pcsync/service.ts';
import { sourceProjects } from '../pcsync/projects.ts';
import { PageAccess } from './page_access.ts';
import { clearMemos } from '../core/memo.ts';
import { type DesktopWindows, MAX_WINDOWS_BODY, WINDOW_ID } from '../desktop/windows_contract.ts';
import { WindowsRoute } from './windows_route.ts';

/** web_handler.WEB_STARTED: when this web server started (seconds since the epoch). */
/** The page's conditional polls (the page's CONDITIONAL list in chat.js): their JSON answers carry an ETag. */
const ETAG_PATHS = /^\/api\/(sessions|commands|agents|live\/(docs\/list|files\/list|wsl\/status|project\/changes|list|swarm|ownership))$/;
async function etagOf(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes as Uint8Array<ArrayBuffer>));
  return `"${[...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')}"`;
}
/** If-None-Match holds this tag (a list of tags, or *; a weak prefix is ignored). */
function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag || t.trim() === '*');
}
/** POSTs that change nothing a listing shows (heartbeats, read marks, window lists, logs): they keep the poll answers. */
const QUIET_POSTS = /^\/api\/live\/(presence|read-state|desktop\/windows|log|heartbeat|attention|view-prefs|projects\/prefs|settings\/|notify)/;
const WEB_STARTED = Date.now() / 1000;
const sep = Deno.build.os === 'windows' ? '\\' : '/';
const ASSET_NAME = /^\/([a-z0-9][a-z0-9-]*\.(?:js|css))$/;
const MAX_BODY = 1_000_000;
const PROMPT_ROUTES = new Set(['/api/live/prompt', '/api/live/steer', '/api/live/queue']);
/** Routes with a smaller body limit than MAX_BODY (bytes; counted as read, not only as declared). */
const SMALL_BODY = new Map([['/api/live/desktop/windows', MAX_WINDOWS_BODY]]);

/** Vendored libraries: vendor/xterm|docs|code/<name>.js|css (code: the file
 * editor's CodeMirror bundle, tools/code-vendor/build.mjs). */
const VENDOR_ASSET = /^\/vendor\/(xterm|docs|code)\/([a-z0-9][a-z0-9-]*\.(?:js|css))$/;
/** The drawing page's Excalidraw bundle (tools/drawing/build.mjs): its code-split chunks, its CSS and its fonts. The server-only
 * Mermaid converter is not served. */
const EXCALIDRAW_ASSET = /^\/vendor\/excalidraw\/((?:chunks\/|assets\/|fonts\/[A-Za-z]+\/)?[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:js|css|woff2))$/;

/** The drawing editor page and its boot script: served with their own CSP (security.ts drawingHeaders). */
const DRAWING_PAGE: Record<string, string> = { '/doc-drawing.html': 'drawing.html', '/doc-drawing-boot.js': 'drawing-boot.js' };

/** Map a request path to a served file name (a page file of app/page/ at the top level, or vendor/...), or null when AIB does not serve it. Read it with servedFile(). */
export function pageAsset(path: string): string | null {
  if (path === '/' || path === '/chat.html') return 'chat.html';
  if (path === '/doc.html') return 'doc.html'; // the local docs' editor page (a test page until the UI lands)
  const excalidraw = path.match(EXCALIDRAW_ASSET);
  if (excalidraw && !excalidraw[1].includes('..') && excalidraw[1] !== 'mermaid_headless.js') {
    try {
      return Deno.statSync(`${APP_ROOT}${sep}vendor${sep}excalidraw${sep}${excalidraw[1].replace(/\//g, sep)}`).isFile
        ? `vendor/excalidraw/${excalidraw[1]}`
        : null;
    } catch {
      return null;
    }
  }
  const vendored = path.match(VENDOR_ASSET);
  if (vendored) {
    try {
      return Deno.statSync(`${APP_ROOT}${sep}vendor${sep}${vendored[1]}${sep}${vendored[2]}`).isFile
        ? `vendor/${vendored[1]}/${vendored[2]}`
        : null;
    } catch {
      return null;
    }
  }
  const match = path.match(ASSET_NAME);
  if (!match) return null;
  try {
    return Deno.statSync(servedFile(match[1])).isFile ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * chat.html with the saved view preferences in a JSON data block (`<script type="application/json" id="aibViewPrefs">`) before
 * </head>, for view-prefs.js to put into localStorage before any other page script reads it. A data block is not run, so the
 * page's CSP (script-src 'self') is unchanged; '<' is escaped so no value can close the block. seed 'missing-only' (N1: another
 * AIB window is open) tells view-prefs.js to fill in only the keys localStorage does not have.
 */
export function withViewPrefs(html: string, prefs: Record<string, string>, seed?: 'missing-only'): string {
  const at = html.indexOf('</head>');
  if (at < 0) return html;
  const data = JSON.stringify(seed ? { prefs, seed } : { prefs }).replace(/</g, '\\u003c');
  return withThemePref(
    html.slice(0, at) + '<script type="application/json" id="aibViewPrefs">' + data + '</script>' + html.slice(at),
    prefs['aib-theme'],
    prefs['aib-status-glyphs'],
  );
}

/**
 * The saved colour theme on <html data-theme-pref="..."> (and the status-symbols switch on data-status-glyphs-pref), so themes.js (the first, blocking script) paints it before anything
 * shows. Only a plain theme id is written; anything else leaves the page as it is (themes.js then uses its default).
 */
export function withThemePref(html: string, pref: string | undefined, symbols?: string): string {
  let attrs = '';
  if (typeof pref === 'string' && /^[a-z0-9-]{1,40}$/.test(pref)) attrs += ` data-theme-pref="${pref}"`;
  if (symbols === 'on' || symbols === 'off') attrs += ` data-status-glyphs-pref="${symbols}"`;
  if (!attrs) return html;
  return html.replace(/^(<!doctype html>)?<html\b/i, (m) => m + attrs);
}

/**
 * The presence answer with each pop-out's `from` (the window it was moved out of, from the desktop app's list, kept across a
 * restart): that window takes the tab back when the pop-out closes, also after a restart (workspace-ui.js checkPops).
 */
export function withPopFrom<T extends { windows?: unknown }>(answer: T, dw: DesktopWindows | null): T {
  const views = (answer as { windows?: unknown }).windows;
  if (!dw || !Array.isArray(views)) return { ...answer };
  let list: ReturnType<DesktopWindows['list']> = [];
  try {
    list = dw.list();
  } catch {
    return { ...answer };
  }
  const fromOf = new Map(list.filter((i) => i.from).map((i) => [i.w, i.from as string]));
  if (!fromOf.size) return { ...answer };
  return {
    ...answer,
    windows: views.map((v) => {
      const w = v && typeof v === 'object' ? (v as { w?: unknown; kind?: unknown }) : null;
      const from = w && typeof w.w === 'string' && (w.kind === 'chat' || w.kind === 'doc') ? fromOf.get(w.w) : undefined;
      return from ? { ...(v as Record<string, unknown>), from } : v;
    }),
  };
}

/** Added projects whose folder is gone from the disk (folder_presence.ts, cached): the page leaves them out until it is back. */
function goneAdded(c: WebContext): string[] {
  const out: string[] = [];
  for (const [key, item] of Object.entries(c.addedProjects.public().added)) if (c.folderPresence.isGone(item.path)) out.push(key);
  return out.sort();
}
/** A short stable signature of a list of keys (FNV-1a), so the revision changes when an added folder goes or comes back. */
function signatureOf(keys: string[]): string {
  let h = 2166136261;
  for (const ch of keys.join(String.fromCharCode(10))) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${keys.length}.${h.toString(36)}`;
}

/** The project preferences plus the removed and the added projects, under one revision (the list route reports the same one). */
function projectsRevision(c: WebContext): string {
  const parts = [c.projectPrefs.revision(), c.removedProjects.revision(), c.addedProjects.revision(), signatureOf(goneAdded(c))];
  return parts.join('+');
}
function projectsView(c: WebContext): Record<string, unknown> {
  const gone = new Set(goneAdded(c));
  const added: Record<string, { path: string; at: number; gone?: true }> = {};
  for (const [key, item] of Object.entries(c.addedProjects.public().added)) added[key] = gone.has(key) ? { ...item, gone: true } : item;
  return { ...c.projectPrefs.public(), removed: c.removedProjects.public().removed, added, revision: projectsRevision(c) };
}

function contentType(name: string): string {
  if (name.endsWith('.woff2')) return 'font/woff2';
  return (name.endsWith('.html') ? 'text/html' : name.endsWith('.js') ? 'text/javascript' : 'text/css') + '; charset=utf-8';
}

export interface WebContext {
  token: string;
  /** Who may be given the token: a page session made with a one-time launch key, or a launcher's fixed key (page_access.ts). */
  pageAccess: PageAccess;
  webInstanceId: string;
  port: number;
  /** The --port flag as given (bootstrap reports it as webPort: 0 when any free port was asked for). */
  cliPort: number;
  host: LiveBackend;
  /** The update checker and installer (updater.ts), started by main.ts. */
  updates: UpdateService;
  conversations: ConversationState;
  projectPrefs: ProjectPrefs;
  /** Projects removed from AIB ("Delete project…"): served with the project preferences. */
  removedProjects: RemovedProjects;
  /** The projects the user added (desktop/added_projects.ts): served with the project preferences; saved chats of other folders
   * are not listed. */
  addedProjects: AddedProjects;
  /** Which folders are gone from the disk (cached); added projects whose folder is gone are left out of the page's list. */
  folderPresence: FolderPresence;
  readState: ReadState;
  settings: SettingsStore;
  /** The transcript viewer's data (monitor.py): OMP sessions and Claude Code projects. */
  transcripts: Source;
  /** The transcript folders (for the model-in-use lookup of /api/live/state). */
  options: { claudeProjects: string; ompSessions: string };
  /** Called after POST /api/live/shutdown has been answered: the normal close path (the agent host keeps running). */
  shutdown: () => void;
  /** The state folder (worktree registry, clash and sync files, folder memory, artifacts). */
  stateDir: string;
  /** The agent options the Settings agent list reads (launchers, node, state folder). */
  agentOptions: AgentOptions;
  launcher: Launcher;
  folderMemory: FolderMemory;
  /** The page's view and appearance preferences (state/view_prefs.ts): served inside chat.html, saved by POST /api/live/view-prefs. */
  viewPrefs: ViewPrefs;
  artifacts: Artifacts;
  /** This server's gate (set once it listens): the own-gate routes call it after reading the body. */
  gate: Gate | null;
  /** The live list the editor roots read (refreshed before each editor request). */
  editorList: Record<string, unknown>;
  /** The open local docs (docs/store.ts). */
  docs: DocStore;
  /** The file editor's open files (files/live_files.ts): their live text, the disk poll, the store. */
  liveFiles?: LiveFiles | null;
  /** The chats' terminal shells (terminal/sessions.ts); ended when this server closes. */
  terminals: TerminalSessions;
  /** The desktop app's own notifications (desktop/notify.ts), set by main.ts in the app; null in a server run (a browser uses the
   * web Notification API instead). */
  desktopNotify: DesktopNotifications | null;
  /** Phone access (remote/access.ts): the switch, Tailscale checks, the phone port, pairing. Settings > Remote control. */
  phone: PhoneAccess;
  /** Sync between your PCs, pairing (pcsync/service.ts). Settings > Sync. Its peers are their own file, never devices.json. */
  pcsync: PcSync;
  /** The paired phones (<state>/devices.json; remote/devices.ts), the same store phone.devices holds. */
  devices: DeviceStore;
  /** K4: the desktop app's windows (desktop/windows_contract.ts), set by main.ts in the app; null in serve mode (and until Phase
   * 2A wires the real one). POST /api/live/desktop/windows answers 501 without it. */
  desktopWindows: DesktopWindows | null;
  /** Whether the owner is at the PC (the page reports it: POST /api/live/presence): no desktop notification while an AIB window
   * has focus, no phone push while the owner is working in it (attention/presence.ts). */
  presence: Presence;
  /** The server-built inbox (attention/inbox.ts): rows, count and phases for the page, the phone, notifications and trays. */
  inbox: InboxService;
  /** "Keep this PC awake while AIB runs" (platform/keep_awake.ts): applied from Settings and at start, released on close. */
  keepAwake: KeepAwake;
  /** "Start AIB when I sign in" (platform/logon_start.ts): applied from Settings and at start (the built Windows app only). */
  logonStart: LogonStart;
  /** The remote computer bridge's entry into the API handlers (WebServer.dispatchAs; remote/pc_bridge.ts): set once a WebServer is
   * made for this context. Only the bridge calls it, with a REMOTE_PC principal it made itself. */
  dispatchAs?: WebServer['dispatchAs'];
}

type Handler = (
  ctx: WebContext,
  url: URL,
  body: Record<string, unknown> | null,
  request: Request,
  principal: Principal,
) => Promise<Response> | Response;

/**
 * A chat renamed in AIB ({provider}:{sessionId}): its agent's own session gets the same name (host/agent_titles.ts), in the background.
 * A cleared name changes nothing there. Never throws.
 */
export function agentTitle(host: Pick<LiveBackend, 'liveCall'>, key: string, name: string, cwd = ''): void {
  const at = key.indexOf(':');
  const title = name.trim();
  if (at <= 0 || !title) return;
  const provider = key.slice(0, at);
  const sessionId = key.slice(at + 1);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(sessionId)) return; // a draft's key, not a session id
  Promise.resolve()
    .then(() => host.liveCall('agent-title', { provider, sessionId, title, cwd: cwd.slice(0, 1024) }))
    .catch(() => {/* the agent host is away: AIB's own name is saved */});
}

export class WebServer {
  gate!: Gate;
  #server: HttpServer | null = null;
  readonly native = new Map<string, Handler>();
  /** K3's rate limit and open queue (one per server). */
  readonly windows = new WindowsRoute();

  constructor(readonly ctx: WebContext) {
    ctx.dispatchAs = (principal, method, url, request, body) => this.dispatchAs(principal, method, url, request, body);
    this.native.set('GET /api/live/list', async (c, url) => {
      const listing = await c.host.liveList();
      // Recovered chats (open before a restart) of folders that are not added projects are not listed either.
      const recovered = Array.isArray(listing.recovered)
        ? (listing.recovered as unknown[]).filter((r) => !r || typeof r !== 'object' || c.addedProjects.shows(folderOfSession(r)))
        : listing.recovered;
      const names = c.viewPrefs.chatNamesRevision();
      const knownNames = url.searchParams.get('names');
      return this.json(200, {
        ...listing,
        ...(recovered === undefined ? {} : { recovered }),
        conversationRevision: c.conversations.revision(),
        projectsRevision: projectsRevision(c),
        readStateRevision: c.readState.revision(),
        settingsRevision: c.settings.revision(),
        // chat names (Rename) can change from a phone: the page sends the revision it has (?names=) and gets the names when it differs
        chatNamesRevision: names,
        ...(knownNames && knownNames !== names ? { chatNames: c.viewPrefs.chatNames() } : {}),
        webInstanceId: c.webInstanceId,
      });
    });
    // The server-built inbox (attention/inbox.ts): ?since=<version> answers 204 when nothing changed.
    this.native.set('GET /api/live/inbox', async (c, url) => {
      // ?fresh=1: built now (the page just acted on a row: Mark handled, a reply, an answer)
      const inbox = url.searchParams.get('fresh') ? await c.inbox.look() : await c.inbox.current(500);
      if (url.searchParams.get('since') === inbox.version) return new Response(null, { status: 204 });
      return this.json(200, inbox);
    });
    this.native.set('POST /api/live/inbox/act', async (c, _url, body) => {
      const [status, answer] = await inboxAct(c, body);
      return this.json(status, answer);
    });
    this.native.set('GET /api/live/conversation-state', (c) => this.json(200, c.conversations.public()));
    this.native.set('GET /api/live/read-state', (c) => this.json(200, c.readState.public()));
    this.native.set('POST /api/live/read-state', async (c, _url, body) => {
      await c.readState.update(body);
      return this.json(200, { ...c.readState.public(), ok: true });
    });
    this.native.set('POST /api/live/view-prefs', async (c, _url, body) => {
      let result;
      c.viewPrefs.begin(); // quitting waits for it (main.ts close, ViewPrefs.settle)
      try {
        const slow = Number(Deno.env.get('AIB_TEST_SLOW_VIEW_PREFS_MS') ?? 0); // tests: a save that takes long (a busy machine)
        if (slow > 0) await new Promise((r) => setTimeout(r, Math.min(slow, 5000)));
        result = await c.viewPrefs.update(body);
      } catch (error) {
        if (error instanceof ViewPrefsBusy) return this.json(503, { error: error.message, code: 'busy' });
        throw error;
      } finally {
        c.viewPrefs.end();
      }
      const view = c.viewPrefs.public();
      return this.json(200, { revision: view.revision, warning: view.warning, refused: result.refused, ok: true });
    });
    // Rename on the PC: one chat's name, under the view preferences' lock (ViewPrefs.setChatName), never the whole names value,
    // so a rename on a phone the page has not read yet is kept. {key, name} -> {ok, chatNamesRevision, chatNames}.
    this.native.set('POST /api/live/chat-name', async (c, _url, body) => {
      const key = body && typeof body.key === 'string' ? body.key : '';
      const name = body && typeof body.name === 'string' ? body.name : null;
      if (!/^[a-z0-9][a-z0-9_-]*:.{1,500}$/.test(key) || name === null || name.length > 200) {
        return this.json(400, { error: 'Invalid request' });
      }
      try {
        await c.viewPrefs.setChatName(key, name);
      } catch (error) {
        if (error instanceof ViewPrefsBusy) return this.json(503, { error: error.message, code: 'busy' });
        throw error;
      }
      // the agent's own list gets the same name (host/agent_titles.ts; Claude Code and Codex, when the chat is idle): not waited for
      agentTitle(c.host, key, name, body && typeof body.cwd === 'string' ? body.cwd : '');
      return this.json(200, { ok: true, chatNamesRevision: c.viewPrefs.chatNamesRevision(), chatNames: c.viewPrefs.chatNames() });
    });
    // The desktop app shows a notification itself: the Settings test (the AttentionWatcher shows the others from the server, never
    // the page). {title, body, target?, test?} -> {ok, shown, reason?, mechanism}.
    this.native.set('POST /api/live/desktop/notify', async (c, _url, body) => {
      const n = c.desktopNotify;
      if (!n) return this.json(409, { error: 'Only the AIB desktop app shows notifications itself' });
      const result = await n.show(cleanNotifyRequest(body));
      return this.json(200, { ok: true, shown: result.shown, reason: result.reason ?? '', mechanism: n.mechanism });
    });
    // The page: its window has focus or not, how long since the last input in it, the chats it shows (attention/presence.ts).
    // K2: one slot per window id (w; none: slot "_"), and the answer names the sound owner, the chats open in any window and the
    // windows (multi-window design section 4).
    this.native.set('POST /api/live/presence', (c, _url, body) => this.json(200, withPopFrom(c.presence.reportWindow(body), c.desktopWindows)));
    // K3: open, pop out, route to, focus or close an AIB window (windows_route.ts); 501 without the desktop app (serve).
    this.native.set('POST /api/live/desktop/windows', async (c, _url, body) => {
      const [status, payload] = await this.windows.call(c, body);
      return this.json(status, payload);
    });
    this.native.set('GET /api/live/project-prefs', (c) => this.json(200, projectsView(c)));
    this.native.set('POST /api/live/project-prefs', async (c, _url, body) => {
      await c.projectPrefs.update(body);
      return this.json(200, { ...projectsView(c), ok: true });
    });
    this.native.set('POST /api/live/project-add', async (c, _url, body) => {
      await projectAdd(c.addedProjects, body, c.removedProjects, pathStr(c.stateDir));
      return this.json(200, { ...projectsView(c), ok: true });
    });
    this.native.set('POST /api/live/project-remove', async (c, _url, body) => {
      const [status, payload] = await projectRemove(c, body);
      return this.json(status, payload);
    });
    this.native.set('POST /api/live/cleanup/all', async (c, _url, body) => {
      const [status, payload] = await allRoute(c, body);
      return this.json(status, payload);
    });
    for (const [key, handler] of liveRoutes()) {
      this.native.set(key, async (c, url, body) => {
        const [status, payload] = await handler(c, url, body);
        return this.json(status, payload);
      });
    }
    for (const [key, handler] of aibRoutes()) {
      this.native.set(key, async (c, url, body, request, principal) => {
        const [status, payload] = await (handler as AibHandler)(c, url, body, request, principal);
        return this.json(status, payload);
      });
    }
    for (const [key, handler] of filesRoutes()) {
      this.native.set(key, async (c, url, body, request, principal) => {
        const [status, payload] = await handler(c, url, body, request, principal);
        return this.json(status, payload);
      });
    }
    for (const [key, handler] of reviewRoutes()) {
      this.native.set(key, async (c, url, body, request, principal) => {
        const [status, payload] = await handler(c, url, body, request, principal);
        return this.json(status, payload);
      });
    }
    for (const [key, handler] of liveFilesRoutes()) {
      this.native.set(key, async (c, url, body, request, principal) => {
        const [status, payload] = await handler(c, url, body, request, principal);
        return this.json(status, payload);
      });
    }
    for (const [key, handler] of docsRoutes()) {
      this.native.set(key, async (c, url, body) => {
        const [status, payload] = await handler(c, url, body);
        return this.json(status, payload);
      });
    }
    for (const [key, handler] of pcsyncRoutes()) {
      this.native.set(key, async (c, url, body, request) => {
        const [status, payload] = await handler(c, url, body, request);
        return this.json(status, payload);
      });
    }
    for (const [key, handler] of devicesRoutes()) {
      this.native.set(key, async (c, url, body, request) => {
        const [status, payload] = await handler(c, url, body, request);
        return this.json(status, payload);
      });
    }
    for (const [key, handler] of terminalRoutes()) {
      this.native.set(key, async (c, url, body) => {
        const [status, payload] = await handler(c, url, body);
        return this.json(status, payload);
      });
    }
    this.native.set('GET /api/live/bootstrap', async (c, _url, _body, request) => {
      const boot = await this.bootstrap(c);
      // The token only for the page: a page session (or a launcher's fixed key) (page_access.ts). Anyone else (a program on this PC,
      // an agent's shell command) gets every other field and an empty token, so the keys stay the same.
      if (!c.pageAccess.allows(request.headers)) boot.token = '';
      return this.json(200, boot);
    });
    this.native.set('POST /api/live/page-session', (c, _url, body) => {
      const session = c.pageAccess.pair(body?.key, body?.session);
      return session ? this.json(200, { session }) : this.json(403, { error: 'This link is not for this AIB', code: 'bad_page_key' });
    });
    // `aib deploy` waits for idle without the token: per chat only its agent, folder and state (no names, no messages), and after a
    // restart the chats to reconnect (agent and folder).
    this.native.set('GET /api/live/idle', async (c) => {
      const listing = await c.host.liveList() as Record<string, unknown>;
      const rows = (name: string) =>
        (Array.isArray(listing[name]) ? listing[name] as unknown[] : []).filter((x): x is Record<string, unknown> =>
          !!x && typeof x === 'object'
        );
      const connections = rows('connections').map((x) => ({
        provider: x.provider ?? null,
        cwd: x.cwd ?? null,
        closed: !!x.closed,
        busy: !!x.busy,
        ready: x.ready ?? true,
        attention: {
          state: (x.attention && typeof x.attention === 'object' ? (x.attention as Record<string, unknown>).state : null) ?? null,
        },
      }));
      // what deploy reports after a restart: the chats it will reconnect (agent and folder only), and whether it does so by itself
      const recovered = rows('recovered').map((x) => ({ provider: x.provider ?? null, cwd: x.cwd ?? null }));
      return this.json(200, { connections, recovered, autoReconnect: !!listing.autoReconnect });
    });
  }

  /**
   * The bootstrap answer, key for key. server.python is kept as '' so the keys match older pages; this server runs no Python.
   */
  async bootstrap(c: WebContext): Promise<Record<string, unknown>> {
    const info = await c.host.liveInfo();
    const startedWith = (info.startedWith && typeof info.startedWith === 'object' ? info.startedWith : {}) as Record<string, unknown>;
    if (!('connections' in info)) throw Object.assign(new Error("'connections'"), { name: 'KeyError' });
    return {
      token: c.token,
      instanceId: info.instanceId,
      webInstanceId: c.webInstanceId,
      pid: Deno.pid,
      launchNonce: Deno.env.get('AGENT_STUDIO_LAUNCH_NONCE') ?? '',
      hostMode: c.host.hostMode,
      hostPid: info.pid ?? null,
      stateDir: pathStr(c.stateDir),
      artifactOrigin: this.artifactOrigin,
      server: {
        version: APP_VERSION,
        versionLabel: VERSION_LABEL,
        aboutLine: ABOUT_LINE,
        protocol: info.protocol ?? null,
        hostFormat: info.format ?? null,
        hostStartedAt: info.startedAt ?? null,
        webStartedAt: WEB_STARTED,
        hostAutoReconnect: startedWith.autoReconnect ?? null,
        // Settings > About: why the keeper is not used although it should be (it could not run; AIB fell back). Only present then.
        ...(keeperProblem() ? { keeperProblem: keeperProblem() } : {}),
        python: '',
        webPort: c.cliPort,
      },
      features: {
        promptReceipts: true,
        sessionLeases: true,
        formElicitation: true,
        asyncConnect: true,
        imageAttachments: true,
        fileAttachments: true,
        urlElicitation: true,
        authentication: true,
        setupRequests: true,
        requestWithdrawal: true,
        acpBreadth: true,
        durableRecovery: info.durableRecovery ?? false,
        sessionDiscovery: true,
        subagentCancel: 'when_advertised',
        externalOwnership: 'best_effort',
        ownershipEvidence: true,
        ownerAnnouncements: info.ownerAnnouncements ?? false,
        conversationOrganize: true,
      },
      connections: info.connections,
      ...(await notices(aibOf(c))),
      ...(info.unavailable ? { hostProblem: info.unavailable } : {}),
    };
  }

  get artifactOrigin(): string {
    return this.ctx.artifacts?.store.origin ?? '';
  }

  json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...securityHeaders(this.artifactOrigin) },
    });
  }

  bytes(status: number, body: Uint8Array<ArrayBuffer>, type: string): Response {
    return new Response(body, { status, headers: { 'Content-Type': type, ...securityHeaders(this.artifactOrigin) } });
  }

  /** Listen on 127.0.0.1:port (0 = any free port). Resolves with the port. */
  listen(port: number): Promise<number> {
    return new Promise((resolve) => {
      this.#server = serve({
        hostname: '127.0.0.1',
        port,
        onListen: ({ port }) => {
          this.ctx.port = port;
          this.gate = new Gate(port, () => this.ctx.token);
          this.ctx.gate = this.gate;
          this.ctx.docs.start();
          this.ctx.liveFiles?.start();
          globalThis.addEventListener('unload', this.#onUnload);
          resolve(port);
        },
      }, (request) => this.handle(request));
    });
  }

  /**
   * Every request. A GET poll the page asks conditionally (ETAG_PATHS) is answered with an ETag of its body, and with 304 and no body
   * when the page already holds exactly that (If-None-Match): a poll that finds nothing new costs a header, not the list again.
   */
  async handle(request: Request): Promise<Response> {
    const response = await this.#handle(request);
    if (request.method !== 'GET' || response.status !== 200 || !response.body) return response;
    const path = new URL(request.url).pathname;
    if (!ETAG_PATHS.test(path) || !(response.headers.get('Content-Type') ?? '').startsWith('application/json')) return response;
    const bytes = new Uint8Array(await response.arrayBuffer());
    // the answers of the transcript viewer end with the server's clock ("now"); the page never reads it, and it must not make every answer new
    const text = new TextDecoder().decode(bytes);
    const steady = /,"now":[0-9.eE+-]+\}$/.test(text) ? new TextEncoder().encode(text.replace(/,"now":[0-9.eE+-]+\}$/, '}')) : bytes;
    const etag = await etagOf(steady);
    const headers = new Headers(response.headers);
    headers.set('ETag', etag);
    if (matchesEtag(request.headers.get('If-None-Match'), etag)) {
      headers.delete('Content-Type');
      return new Response(null, { status: 304, headers });
    }
    return new Response(bytes, { status: 200, headers });
  }

  async #handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase() === 'HEAD' ? 'GET' : request.method.toUpperCase();
    try {
      if (method === 'GET' && path === DOCS_SOCKET) {
        const answer = docsSocket(this.ctx, request, url);
        return 'response' in answer ? answer.response : this.json(answer.refused[0], answer.refused[1]);
      }
      if (method === 'GET' && path === FILES_SOCKET) {
        const answer = filesSocket(this.ctx, request, url);
        return 'response' in answer ? answer.response : this.json(answer.refused[0], answer.refused[1]);
      }
      if (method === 'GET' && path === TERMINAL_SOCKET) {
        const answer = terminalSocket(this.ctx, request, url);
        return 'response' in answer ? answer.response : this.json(answer.refused[0], answer.refused[1]);
      }
      if (method === 'POST' && (routeKind('POST', path) === 'own-gate' || path.startsWith('/api/live/artifacts/'))) {
        // These check the agent tool key after reading the body (web_handler.post_artifacts / post_worktree_tool).
        const [status, payload] = await ownGatePost(this.ctx, request, url);
        return this.json(status, payload);
      }
      const scope = ROUTES.scopeFor(method, path);
      const conversationId = url.searchParams.get('conversationId');
      const allowed = authorize({ method, path, headers: request.headers }, this.gate, scope, conversationId, checkArtifactKey);
      if (allowed instanceof Refusal) {
        await drain(request);
        return this.json(allowed.status, { error: allowed.message(path) });
      }
      const principal = allowed as Principal;
      if (method === 'GET') {
        const handler = this.native.get(`GET ${path}`);
        if (handler) return await handler(this.ctx, url, null, request, principal);
        const drawing = DRAWING_PAGE[path];
        if (drawing) {
          const body = await Deno.readFile(`${APP_ROOT}${sep}server${sep}docs${sep}drawing${sep}page${sep}${drawing}`);
          return new Response(body, {
            status: 200,
            headers: { 'Content-Type': contentType(drawing), ...drawingHeaders(this.artifactOrigin) },
          });
        }
        const asset = pageAsset(path);
        if (asset === 'chat.html') {
          // N1: with another app window open, the page seeds only the keys its (shared) localStorage lacks: the other window's
          // newer value may still be on its way to the server. ?w= missing or bad counts as the main window (K0, S6).
          // Without the desktop app's window list (a page server with app windows' ids, as the multi-window tests run it), the
          // windows that report presence say it: another app window id (m, w2-w8) seen lately is alive. A plain browser tab reports
          // a tab id (t-...), never counted here, so a browser is unchanged.
          const w = url.searchParams.get('w') ?? '';
          const self = WINDOW_ID.test(w) ? w : 'm';
          const others = this.ctx.desktopWindows
            ? this.ctx.desktopWindows.othersAlive(self)
            : this.ctx.presence.windows().some((v) => WINDOW_ID.test(v.w) && v.w !== self);
          const page = withViewPrefs(
            await Deno.readTextFile(servedFile(asset)),
            this.ctx.viewPrefs.public().prefs,
            others ? 'missing-only' : undefined,
          );
          return this.bytes(200, new TextEncoder().encode(page), contentType(asset));
        }
        if (asset) return this.bytes(200, await Deno.readFile(servedFile(asset)), contentType(asset));
        if (routeKind('GET', path) === 'monitor') return await this.#monitor(path, url);
        return this.json(404, { error: 'Not found' });
      }
      if (method === 'POST' && path === '/api/live/shutdown') {
        await drain(request);
        setTimeout(() => this.ctx.shutdown(), 50); // answer first; serve() then runs the normal close path
        return this.json(200, { ok: true });
      }
      if (method === 'POST') {
        const handler = this.native.get(`POST ${path}`);
        // a message with attachments goes by prompt, steer (while the agent works) or queue (after the turn): the same 30 MB each
        const small = SMALL_BODY.get(path);
        const raw = await readBody(request, PROMPT_ROUTES.has(path) ? MAX_PROMPT_BODY_BYTES : small ?? MAX_BODY);
        if (raw === null || raw.byteLength === 0 || (small !== undefined && raw.byteLength > small)) {
          return this.json(400, { error: 'Invalid request size' });
        }
        let body: unknown;
        try {
          body = JSON.parse(new TextDecoder().decode(raw));
        } catch (error) {
          return this.json(400, { error: pythonJsonError(error) });
        }
        if (typeof body !== 'object' || body === null || Array.isArray(body)) return this.json(400, { error: 'Invalid request' });
        if (!handler) return this.json(404, { error: 'Not found' });
        // a write (a doc made, a file saved or excluded, a worktree merged...) makes the kept poll answers stale (core/memo.ts);
        // the page's own heartbeats are no writes
        if (!QUIET_POSTS.test(path)) clearMemos();
        try {
          return await handler(this.ctx, url, body as Record<string, unknown>, request, principal);
        } finally {
          if (!QUIET_POSTS.test(path)) clearMemos();
        }
      }
      await drain(request); // the gate refuses every other method (no route has one)
      return this.json(404, { error: 'Not found' });
    } catch (error) {
      return this.failed(path, error);
    }
  }

  /** How a handler's error is answered (shared by handle and dispatchAs). */
  failed(path: string, error: unknown): Response {
    if (error instanceof HostUnavailable) return this.json(503, { error: error.message, code: error.code });
    if (error instanceof Refused || error instanceof EditorError) {
      return this.json(error.status, { error: error.message, code: error.code });
    }
    if (error instanceof Error && ['FolderError', 'EditorError', 'RuntimeError', 'TimeoutError'].includes(error.name)) {
      return this.json(400, { error: error.message });
    }
    if (error instanceof Error && ['ValueError', 'TypeError', 'KeyError', 'OSError', 'RangeError'].includes(error.name)) {
      return this.json(400, { error: error.message });
    }
    if (error instanceof Error && error.constructor.name.endsWith('ValueError')) return this.json(400, { error: error.message });
    console.error('Request failed', path, error);
    return this.json(500, { error: 'Internal error' });
  }

  readonly #pcTranscripts = new PcTranscripts();

  /** Activity's Processes: running rows whose process is gone read ended (transcripts/gone.ts; the host answers from what it knows of the pids). */
  readonly #gone = makeGoneCheck(async (sessionId, calls) => {
    const [status, body] = await this.ctx.host.liveCall('bg-gone', { sessionId, calls });
    const gone = status === 200 && body && typeof body === 'object' ? (body as { gone?: unknown }).gone : [];
    return Array.isArray(gone) ? gone.filter((c): c is string => typeof c === 'string') : [];
  });

  /** The same call, for the rows that read ended with their subagent: the ones still having a process run again (waiting on them). */
  readonly #alive = makeAliveCheck(async (sessionId, calls) => {
    const [status, body] = await this.ctx.host.liveCall('bg-gone', { sessionId, calls });
    const alive = status === 200 && body && typeof body === 'object' ? (body as { alive?: unknown }).alive : [];
    return Array.isArray(alive) ? alive.filter((c): c is string => typeof c === 'string') : [];
  });

  /**
   * Chats ended in AIB whose agent keeps no transcript AIB reads (OpenCode, Codex, Gemini, ...): listed from AIB's own history
   * stores (history/stored_chats.ts), never twice with a transcript's card, never a deleted one.
   */
  #closedFromStores(listed: Record<string, unknown>[]): Record<string, unknown>[] {
    try {
      const marks = this.ctx.conversations.public().entries;
      const known = new Set(listed.map((s) => `${s.provider}:${s.id ?? s.sessionId}`));
      return storedSessions(`${pathStr(this.ctx.stateDir)}/history`, {
        roots: Object.values(this.ctx.addedProjects.public().added).map((a) => a.path),
        deleted: (provider, session) => !!marks[`${provider}:${session}`]?.deletedAt,
        known,
      });
    } catch (error) {
      console.error('Listing chats from AIB history failed', error);
      return [];
    }
  }

  /** A transcript viewer route (monitor.py): /api/sessions, /api/transcript, /api/transcript/image, /api/agents, /api/command(s). */
  async #monitor(path: string, url: URL, principal: Principal | null = null): Promise<Response> {
    const computer = principal?.kind === REMOTE_PC;
    // a paired computer reads only the transcripts of chats AIB lists (remote/pc_transcripts.ts; security review SF1)
    if (computer && Object.hasOwn(KEY_FIELD, path) && !(await this.#pcTranscripts.allowed(this.ctx, url.searchParams.get(KEY_FIELD[path])))) {
      return this.json(403, { error: 'This chat is not in a project added to AIB.', code: 'not_listed' });
    }
    // a saved chat's pages carry AIB's own lines of it (turn ends, AIB notes: history/lines.ts)
    const reply = await monitorGet(this.ctx.transcripts, path, url.search.slice(1), {
      keptLines: keptLinesIn(pathStr(this.ctx.stateDir)),
      stoppedWhy: stoppedWhyIn(pathStr(this.ctx.stateDir)),
      stoppedCall: reapedWhyIn(pathStr(this.ctx.stateDir)),
      gone: this.#gone,
      alive: this.#alive,
    });
    // Saved chats of folders that are not added projects are not shown anywhere in AIB (nothing on disk changes).
    if (path === '/api/sessions' && reply.status === 200 && reply.body && typeof reply.body === 'object') {
      const listed = reply.body as { sessions?: unknown };
      if (Array.isArray(listed.sessions)) {
        if (!computer) listed.sessions.push(...this.#closedFromStores(listed.sessions as Record<string, unknown>[]));
        listed.sessions = computer
          ? listedForComputer(this.ctx, listed.sessions)
          : filterSessions(this.ctx.addedProjects, listed.sessions, this.ctx.conversations);
        // build plan 4.4: an old copy chat the migration script moved carries on in the project folder (the server's truth,
        // for every window; state/moved_chats.ts)
        const moved = readMoved(pathStr(this.ctx.stateDir));
        for (const item of listed.sessions as Record<string, unknown>[]) {
          const id = item && typeof item === 'object' ? String(item.sessionId ?? item.id ?? '') : '';
          const hit = id ? moved[`${item.provider}:${id}`] : undefined;
          if (hit) item.movedToFolder = hit.project;
        }
      }
    }
    if (reply.body instanceof Uint8Array) return this.bytes(reply.status, reply.body as Uint8Array<ArrayBuffer>, reply.contentType);
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'Content-Type': reply.contentType, ...securityHeaders(this.artifactOrigin) },
    });
  }

  /**
   * The remote computer bridge's way in (remote/pc_bridge.ts; design v2 section 11, a deliberate and stated reversal of the phone
   * server's "never falls back to WebServer.handle"). The bridge has already checked the device, classified the action
   * (remote/pc_routes.ts) and read and checked the body; `principal` is its REMOTE_PC principal, passed in, never derived from a
   * header. Only the API handlers in `native` and the transcript viewer's API routes are reachable: never a page file, chat.html,
   * the drawing page, the sockets, the own-gate POSTs or shutdown.
   */
  async dispatchAs(
    principal: Principal,
    method: 'GET' | 'POST',
    url: URL,
    request: Request,
    body: Record<string, unknown> | null,
  ): Promise<Response> {
    const path = url.pathname;
    try {
      if (method === 'GET') {
        const handler = this.native.get(`GET ${path}`);
        if (handler) return await handler(this.ctx, url, null, request, principal);
        if (routeKind('GET', path) === 'monitor' && path.startsWith('/api/')) return await this.#monitor(path, url, principal);
        return this.json(404, { error: 'Not found' });
      }
      const handler = this.native.get(`POST ${path}`);
      if (!handler || path === '/api/live/shutdown') return this.json(404, { error: 'Not found' });
      if (!body) return this.json(400, { error: 'Invalid request' });
      return await handler(this.ctx, url, body, request, principal);
    } catch (error) {
      return this.failed(path, error);
    }
  }

  /** Stop serving. Terminal shells end, except with `release` (an update): shells in the keeper keep running for the next AIB. */
  async close(release = false): Promise<void> {
    globalThis.removeEventListener('unload', this.#onUnload);
    if (release) await this.ctx.terminals.releaseAll();
    else await this.ctx.terminals.endAll();
    await this.ctx.pcsync.close().catch(() => {});
    await this.ctx.docs.close();
    this.ctx.liveFiles?.close(); // unsaved text is kept in the store (hot exit); quitting never asks
    await this.#server?.shutdown();
  }

  /** The process is exiting without close() (Deno.exit): stop every terminal shell now, so none is left behind. */
  readonly #onUnload = () => this.ctx.terminals.terminateAllNow();
}

/** The body up to `limit` bytes, or null when it is larger (the connection is then answered without reading the rest). */
async function readBody(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (declared > limit) return null;
  return new Uint8Array(await request.arrayBuffer());
}

async function drain(request: Request): Promise<void> {
  try {
    await request.body?.cancel();
  } catch { /* nothing to read */ }
}

/** The JSON parse error text is shown for a broken body; close enough for a person, and only `error` is a contract. */
function pythonJsonError(error: unknown): string {
  return `Expecting value: ${error instanceof Error ? error.message : String(error)}`;
}

export function makeContext(
  options: {
    stateDir: string;
    host: LiveBackend;
    updates: UpdateService;
    webInstanceId: string;
    cliPort: number;
    transcripts: Source;
    claudeProjects: string;
    ompSessions: string;
    shutdown: () => void;
    agentOptions?: AgentOptions;
    /** Run the chats' terminal shells in the keeper (null or absent: as children of this process). */
    terminalKeeper?: KeeperLink | null;
    /** Stores to share (an --in-process AIB passes its own, so one instance of each file is read and written). */
    stores?: { conversations?: ConversationState; projectPrefs?: ProjectPrefs; readState?: ReadState; settings?: SettingsStore };
    /** Phone access options (tests: a fake Tailscale CLI, a short bind retry). */
    phone?: AccessOptions;
    /** Sync between PCs options (tests: a fake Tailscale CLI, the listener port, where a peer is dialed). */
    pcsync?: PcSyncOptions;
    /** The OS backend for keep-awake (tests: a recording one, or null); default: the real one for this OS (none in a test run). */
    keepAwakeBackend?: Backend | null;
    /** The HKCU Run writer for start-at-login (tests: a recording one, or null); default: the real one in the built Windows app only. */
    logonStartWriter?: RunWriter | null;
    /** The launch key (page_access.ts): a launcher's fixed key (AIB_PAGE_KEY, tests); default: none, every key one-time. */
    pageKey?: string | null;
  },
): WebContext {
  installWslDocFs(); // the docs of WSL projects: their files through the distro's helper (wsl/docs.ts)
  const ctx: WebContext = {
    token: newToken(),
    pageAccess: new PageAccess(options.stateDir, options.pageKey ?? null),
    webInstanceId: options.webInstanceId,
    port: 0,
    cliPort: options.cliPort,
    host: options.host,
    updates: options.updates,
    conversations: options.stores?.conversations ?? new ConversationState(options.stateDir),
    projectPrefs: options.stores?.projectPrefs ?? new ProjectPrefs(options.stateDir),
    removedProjects: new RemovedProjects(options.stateDir),
    addedProjects: new AddedProjects(options.stateDir),
    folderPresence: presence,
    readState: options.stores?.readState ?? new ReadState(options.stateDir),
    settings: options.stores?.settings ?? new SettingsStore(options.stateDir),
    transcripts: options.transcripts,
    options: { claudeProjects: options.claudeProjects, ompSessions: options.ompSessions },
    shutdown: options.shutdown,
    stateDir: options.stateDir,
    agentOptions: options.agentOptions ?? { stateDir: options.stateDir },
    launcher: null as unknown as Launcher,
    folderMemory: new FolderMemory(options.stateDir),
    viewPrefs: new ViewPrefs(options.stateDir),
    artifacts: null as unknown as Artifacts,
    gate: null,
    editorList: {},
    terminals: new TerminalSessions({ keeper: options.terminalKeeper ?? null }),
    docs: new DocStore(options.stateDir, { history: new ArtifactHistory(() => ctx.artifacts?.store ?? null) }),
    desktopNotify: null,
    phone: null as unknown as PhoneAccess,
    devices: null as unknown as DeviceStore,
    pcsync: new PcSync(options.stateDir, {
      projects: () => sourceProjects(ctx.addedProjects.public().added, (path) => ctx.folderPresence.isGone(path)),
      docs: { // the aib-docs sync lets the docs store write and merge what arrives
        land: (folder, name, text, from) => ctx.docs.landSynced(folder, name, text, from),
        settle: (folder, name) => ctx.docs.settleSynced(folder, name),
        drop: (folder, name) => ctx.docs.dropSynced(folder, name),
      },
      // Device activity: one line per received batch, "ubuntu-pc synced 3 files to shop" (no per-file lines)
      applied: (peer, link, area, count) =>
        ctx.phone?.audit.write({
          name: peer.name,
          action: 'sync',
          result: `${count} ${count === 1 ? 'file' : 'files'} to ${link.name}${area === 'docs' ? ' (docs)' : ''}`,
        }),
      ...options.pcsync,
    }),
    presence: new Presence(),
    inbox: null as unknown as InboxService,
    desktopWindows: null,
    keepAwake: new KeepAwake(options.keepAwakeBackend === undefined ? realBackend() : options.keepAwakeBackend),
    logonStart: new LogonStart(options.logonStartWriter === undefined ? realLogonWriter() : options.logonStartWriter, Deno.execPath()),
  };
  ctx.phone = new PhoneAccess(ctx, options.stateDir, {
    avoid: () => (ctx.port ? [ctx.port, ctx.port + 1] : []),
    moveOwn: () => {
      if (ctx.port) moveDesktopPort(options.stateDir, portFree, ctx.port);
    },
    ...options.phone,
  });
  ctx.devices = ctx.phone.devices;
  ctx.inbox = new InboxService({
    host: ctx.host,
    conversations: ctx.conversations,
    projectPrefs: ctx.projectPrefs,
    viewPrefs: ctx.viewPrefs,
    firstPrompt: (id) => ctx.phone.titles.titles.get(id) ?? '',
    openOnPc: () => ctx.presence.openOnPc(),
  });
  ctx.phone.watchInbox(ctx.inbox); // phone notifications answered anywhere are taken off the phone (remote/push.ts seeInbox)
  ctx.launcher = makeLauncher(() => ctx, () => ctx.editorList);
  ctx.artifacts = new Artifacts(
    options.stateDir,
    options.host,
    () => ctx.token,
    async (chat) => chatAibOf(ctx, await savedFolders(ctx, chat)),
  );
  ctx.liveFiles = new LiveFiles({
    stateDir: options.stateDir,
    liveCall: (name, body) => ctx.host.liveCall(name, body),
    conversations: () => ctx.artifacts?.conversations() ?? [],
    connectionOf: (id) => ctx.artifacts?.connectionOf(id) ?? null,
  });
  // a chat's turn ended (its turnEndedAt moved, or its connection went): the docs drop its presence and claims, show its refused notes
  ctx.artifacts.onTurnEnd = (chat) => ctx.docs.turnEnded(chat);
  return ctx;
}

export { TOKEN_HEADER };
