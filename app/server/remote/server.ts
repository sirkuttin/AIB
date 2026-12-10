/**
 * RemoteServer: the phone port (review break 2). A separate loopback listener, bound only while Phone access is on, that Tailscale
 * Serve sends phone traffic to. It is NOT a second WebServer: it never sets ctx.port or ctx.gate, never falls back to
 * WebServer.handle, and answers only the routes in REMOTE_ROUTES, each calling ctx.host / the stores directly. Everything else is
 * 404, every WebSocket is refused, and nothing here ever returns the page token, the agent host or keeper tokens, or an artifact key.
 *
 * Credentials: the device token in the X-AIB-Device header on every API call (the phone keeps it in IndexedDB); an
 * __Host- HttpOnly Secure SameSite=Strict cookie only for GET images (an <img> cannot send a header). Never the reverse.
 *
 * Not running (owner decisions 3b, 4): home lists the chats that are not running; GET /api/remote/saved shows one read only; POST
 * /api/remote/continue starts it again with its saved settings (Send switch); POST /api/remote/read marks a chat read on the PC up
 * to what the phone showed (See chats), at most once per READ_GAP_MS per chat. Paired phones never expire (owner decision 2b).
 *
 * Phase D: GET /api/remote/artifact mints a short-lived signed link for one artifact and this phone, on the phone's artifact port
 * (remote/artifact_server.ts, https://<name>:8443); the page CSP lets the phone page frame that origin and load its images.
 *
 * Part 2 (phone UI v2, prototypes round 4): New chat (remote/newchat.ts; the Start new chats switch, a child of Send), the chat
 * card menu (rename into the PC's shared chat names, mark read / unread in the PC's read state, Mark handled, archive, delete and
 * this phone's Undo; every paired phone, except that ending a session needs Send), a chat's artifacts in phone shape and each
 * artifact's versions, and the PC's theme in bootstrap and home. One activity line per action, never message text or names.
 *
 * Attachments (owner: "allow sending attachments from the phone app"): prompt, steer, queue and New chat's first message carry
 * pictures and files as bytes (remote/actions.ts phoneAttachments: never a path, the PC composer's limits, what the agent takes).
 * Their bodies may be up to MAX_ATTACH_BODY, read only after the phone's key and its Send (or Start new chats) switch are checked.
 */
import { APP_VERSION, servedFile } from '../core/app.ts';
import { HostUnavailable } from '../host/host_client.ts';
import { serve, type Server as HttpServer } from '../platform/http_serve.ts';
import { agentTitle, type WebContext, withThemePref } from '../web/server.ts';
import { ACTION_OPS, attachedWords, checkAction, Refusal } from './actions.ts';
import { MAX_PROMPT_BODY_BYTES, MAX_TOTAL_ATTACHMENT_BYTES } from '../acp/attachments.ts';
import type { Audit } from './audit.ts';
import { cleanName, type Device, type DeviceStore, type PhoneScope } from './devices.ts';
import { LOGIN_HEADER, REMOTE_REASONS, RemoteGate } from './gate.ts';
import { type Pairing, PairingError } from './pairing.ts';
import { inboxAct } from '../attention/inbox_act.ts';
import { chatPayload, DEFAULT_TAIL, homePayload, imageOf, olderPage, plainTitle, revisionOf, type TitleCache, wholeEvent } from './payloads.ts';
import { projectsFor } from './projects.ts';
import { remoteInstall, remoteUpdate } from './update.ts';
import { CONTINUE_FIELDS, continueSaved, publicSaved, SAVED_TAIL, type SavedChats, savedHistory } from './saved.ts';
import { type ArtifactTickets, remoteArtifactOrigin } from './artifact_server.ts';
import type { Manifest } from '../artifacts/artifacts.ts';
import { bindWithRetry } from './port.ts';
import { agentsNow, folderOfProject, newChatOptions, NewChats, pickLists } from './newchat.ts';
import { reasonWords } from '../agents/eligibility.ts';
import { conversationAction, settingsView } from '../web/shared.ts';
import { aibOf, swarmOf } from '../web/aib_routes.ts';
import { bringBack, restoreFolders } from '../web/project_routes.ts';
import { isDeleted, isDocHistory } from '../artifacts/artifacts.ts';
import { SAVED_KEY } from './saved.ts';
import { cleanPushSub, SESSION_SECONDS, PUSH_HOSTS, PUSH_HOST_SUFFIXES, pushSubProblem, scopesForPhone } from './devices.ts';
import type { PushSender, VapidKeys } from './push.ts';
import type { ToastCodes } from '../desktop/toast.ts';
import { onceOptions } from '../desktop/toast.ts';
import { pushActs, rowSig, scopeOfAct } from './push_acts.ts';
import { getLogger } from '../core/log.ts';
import { BATCH_ROUTE, PC_OWN_ROUTES, PcBridge } from './pc_bridge.ts';
import { answeredElsewhere, answerOf, answersOf } from '../attention/answers.ts';
import type { DeviceSockets } from './pc_sockets.ts';
import { entryFor } from './pc_routes.ts';
import { TERMINAL_SOCKET } from '../web/terminal_routes.ts';
import { DOCS_SOCKET } from '../web/docs_routes.ts';
import { FILES_SOCKET } from '../web/live_files_routes.ts';
import {
  DeviceViewPrefs,
  LOADER,
  PC_DOC,
  PC_MANIFEST,
  PC_PAGE,
  PC_STATIC,
  pcBootstrap,
  pcManifestOf,
  pcShell,
  remoteArtifactLinks,
  remoteSettingsView,
  remoteWslStatus,
  securityHeadersPc,
} from './pc_page.ts';
import { wslStatus } from '../web/wsl_routes.ts';
import { ViewPrefsBusy } from '../state/view_prefs.ts';

/** Phone-side failures go to studio.log (console output only reaches stderr, which the desktop app does not keep). */
const plog = getLogger('phone_server');

const sep = Deno.build.os === 'windows' ? '\\' : '/';
export const DEVICE_HEADER = 'X-AIB-Device';
export const COOKIE_NAME = '__Host-aib-phone';
const COOKIE_MAX_AGE = 400 * 24 * 3600; // Chrome's cap; renewed whenever the phone page loads
/** The biggest body a phone sends: a message of MAX_TEXT (8000) characters of 4-byte emoji, JSON-escaped, and its fields. */
export const MAX_BODY = 48 * 1024;
/** A message with pictures and files (the PC composer's 20 MiB as base64, and the text): only on these routes, and only read once
 * the phone's key and its switch for the route are checked (a phone without Send never gets more than MAX_BODY read). */
export const MAX_ATTACH_BODY = MAX_PROMPT_BODY_BYTES;
export const ATTACH_ROUTES: ReadonlySet<string> = new Set([
  '/api/remote/prompt',
  '/api/remote/steer',
  '/api/remote/queue',
  '/api/remote/new',
  '/api/remote/new/first',
]);
const TOO_BIG = `Attachments can be at most ${MAX_TOTAL_ATTACHMENT_BYTES / 1048576} MiB in all.`;

/** The phone page's files (and only these) are served on the phone port. Never chat.html, '/', or the page bootstrap. The service
 * worker (pwa/sw.js, at the root so its scope is the whole phone origin) and the app icons are served here only: the page port
 * serves top-level page files only, never pwa/ or icons/. */
export const REMOTE_STATIC: Readonly<Record<string, string>> = {
  '/phone.html': 'phone.html',
  '/themes.js': 'themes.js',
  '/theme.css': 'theme.css',
  '/phone.css': 'phone.css',
  '/phone.js': 'phone.js',
  '/phone-words.js': 'phone-words.js',
  '/push-enable.js': 'push-enable.js',
  '/markdown.js': 'markdown.js',
  '/sw.js': `pwa${sep}sw.js`,
  '/icons/icon-128.png': `icons${sep}128x128.png`,
  '/icons/icon-256.png': `icons${sep}128x128@2x.png`,
  '/icons/icon-512.png': `icons${sep}icon.png`,
  // the install icons (tools/make_icons.ts PHONE): Android's 192 px, maskable 192 and 512 (the mark inside the safe zone on the
  // brand teal), the iPhone Home Screen icon (180 px, opaque) and the notification badge (white on see-through)
  '/icons/icon-192.png': `icons${sep}phone-192.png`,
  '/icons/maskable-192.png': `icons${sep}phone-maskable-192.png`,
  '/icons/maskable-512.png': `icons${sep}phone-maskable-512.png`,
  '/icons/apple-touch-180.png': `icons${sep}phone-apple-180.png`,
  '/icons/badge-96.png': `icons${sep}phone-badge-96.png`,
};
export const MANIFEST_PATH = '/manifest.webmanifest';

export type RemoteAuth =
  | 'static'
  | 'bootstrap'
  | 'pair'
  | 'device'
  | 'image'
  | 'action'
  | 'push'
  | 'continue'
  | 'read'
  | 'left'
  | 'phone'
  | 'pc'
  | 'update'
  | 'notify';
/** A whole non-negative number from the query (a seq), or null when it is missing or not one. */
function seqParam(url: URL, name: string): number | null {
  const v = url.searchParams.get(name);
  if (v === null || v.trim() === '' || !/^\d{1,15}$/.test(v.trim())) return null;
  return Number(v.trim());
}
/** A chat's read position is written at most this often for one phone (the phone sends it at most every 5 s anyway). */
export const READ_GAP_MS = 2000;
/** At most one "read" line per phone and chat in the activity log in this time. */
const READ_AUDIT_MS = 10 * 60 * 1000;

/** Every route the phone port answers (method, path, how it is authorised). Default deny: anything else is 404. */
export const REMOTE_ROUTES: readonly [string, string, RemoteAuth][] = [
  ...Object.keys(REMOTE_STATIC).map((p) => ['GET', p, 'static'] as [string, string, RemoteAuth]),
  ['GET', MANIFEST_PATH, 'static'],
  // Phase 1b (remote/pc_page.ts): the loader at /, the computer page, its doc page, its manifest and its explicit file list
  ['GET', LOADER, 'static'],
  ['GET', PC_PAGE, 'static'],
  ['GET', PC_DOC, 'static'],
  ['GET', PC_MANIFEST, 'static'],
  ...Object.keys(PC_STATIC).map((p) => ['GET', p, 'static'] as [string, string, RemoteAuth]),
  ['GET', '/api/remote/pc/bootstrap', 'pc'],
  ['GET', '/api/remote/pc/view-prefs', 'pc'],
  ['POST', '/api/remote/pc/view-prefs', 'pc'],
  ['GET', '/api/remote/pc/settings', 'pc'],
  ['GET', '/api/remote/pc/wsl-status', 'pc'],
  // Phase 2: where this computer's AIB tabs are (attention/presence.ts reportDevice: the server makes the slot ids)
  ['POST', '/api/remote/pc/presence', 'pc'],
  // A computer keeps no long-lived key in its browser profile: a short session token (page memory only) comes from the HttpOnly
  // pairing cookie (session), and a computer paired before that trades its stored key for the cookie once (adopt).
  ['POST', '/api/remote/pc/session', 'pc'],
  ['POST', '/api/remote/pc/adopt', 'pc'],
  ['GET', '/api/remote/bootstrap', 'bootstrap'],
  ['POST', '/api/remote/pair/claim', 'pair'],
  ['POST', '/api/remote/pair/status', 'pair'],
  ['GET', '/api/remote/home', 'device'],
  ['GET', '/api/remote/chat', 'device'],
  // Show output: one event of a live chat whole (a step's output the chat page clipped).
  ['GET', '/api/remote/event', 'device'],
  ['GET', '/api/remote/image', 'image'],
  // Phase D: a signed link to one artifact on the phone's artifact port.
  ['GET', '/api/remote/artifact', 'device'],
  // Owner decisions 3b and 4: a chat that is not running, read only; Continue this chat; reading marks it read on the PC.
  ['GET', '/api/remote/saved', 'device'],
  ['POST', '/api/remote/continue', 'continue'],
  ['POST', '/api/remote/read', 'read'],
  // The phone page was hidden: it no longer shows AIB (attention/presence.ts; its polls say what it shows while visible).
  ['POST', '/api/remote/left', 'left'],
  // Phase B: answer, approve once, send, stop, the chat's own queued messages (remote/actions.ts checks every body).
  ['POST', '/api/remote/elicitation', 'action'],
  ['POST', '/api/remote/permission', 'action'],
  ['POST', '/api/remote/prompt', 'action'],
  ['POST', '/api/remote/steer', 'action'],
  ['POST', '/api/remote/queue', 'action'],
  ['POST', '/api/remote/cancel', 'action'],
  ['POST', '/api/remote/queue-send-now', 'action'],
  ['POST', '/api/remote/queue-edit', 'action'],
  ['POST', '/api/remote/schedule-cancel', 'action'],
  ['POST', '/api/remote/queue-remove', 'action'],
  ['POST', '/api/remote/dismiss-unknown', 'action'],
  ['POST', '/api/remote/queue-resume', 'action'], // a queue that Stop paused goes on
  ['POST', '/api/remote/swarm-act', 'action'], // Undo / Merge again on a merge line
  ['POST', '/api/remote/work-act', 'action'], // Land / Diff / Discard on a not-landed or stopped subagent row
  ['POST', '/api/remote/authenticate', 'action'], // always refused: signing an agent in is PC only
  // Phase C: this phone's Web Push subscription (the Push switch on the PC decides whether anything is sent to it).
  ['POST', '/api/remote/push/subscribe', 'push'],
  ['POST', '/api/remote/push/unsubscribe', 'push'],
  // 0.13: a button on a phone notification (remote/push_acts.ts): a one-time code, then the same checks as the phone's own routes
  ['POST', '/api/remote/notify-act', 'notify'],
  // Phone UI v2 part 2 (remote/newchat.ts, phone_ops.ts): New chat (the Start new chats switch), the chat card menu (every paired
  // phone; ending a session needs Send), a chat's artifacts.
  ['GET', '/api/remote/new/options', 'device'],
  ['GET', '/api/remote/new', 'device'],
  ['POST', '/api/remote/new', 'phone'],
  ['POST', '/api/remote/new/first', 'phone'],
  ['POST', '/api/remote/chat-op', 'phone'],
  ['POST', '/api/remote/rename', 'phone'],
  ['POST', '/api/remote/mark', 'phone'],
  ['GET', '/api/remote/artifacts', 'device'],
  // Updates from remote devices (remote/update.ts): the PC's update status, check now, and the same install as the PC's click.
  ['GET', '/api/remote/update', 'update'],
  ['POST', '/api/remote/update/check', 'update'],
  ['POST', '/api/remote/update/install', 'update'],
];
/** The activity log word of each part-2 phone POST. */
const PHONE_AUDIT: Readonly<Record<string, string>> = {
  '/api/remote/new': 'new chat',
  '/api/remote/new/first': 'new chat: first message',
  '/api/remote/chat-op': 'chat menu',
  '/api/remote/rename': 'rename',
  '/api/remote/mark': 'mark',
};
/** How long a phone's Undo can bring back a chat it archived or deleted. */
const UNDO_MS = 10 * 60 * 1000;
/** What a phone archived or deleted lately: the op, when, and the chat's archivedAt|deletedAt right after it (its Undo needs both
 * unchanged: a chat the PC restored, archived or deleted since is the PC's). */
interface Undoable {
  op: 'archive' | 'delete';
  at: number;
  stamp: string;
}
const ROUTE_AUTH = new Map(REMOTE_ROUTES.map(([m, p, a]) => [`${m} ${p}`, a]));
/** The scope each device route needs (every REMOTE_ROUTES entry that is not a page file, the bootstrap or pairing has one:
 * remote_server_test sweeps them). */
export const ROUTE_SCOPE: Readonly<Record<string, PhoneScope>> = {
  'GET /api/remote/new/options': 'phone.start',
  'GET /api/remote/new': 'phone.start',
  'POST /api/remote/new': 'phone.start',
  'POST /api/remote/new/first': 'phone.start',
  'POST /api/remote/chat-op': 'phone.read',
  'POST /api/remote/rename': 'phone.read',
  'POST /api/remote/mark': 'phone.read',
  'GET /api/remote/artifacts': 'phone.read',
  'POST /api/remote/left': 'phone.read',
  'GET /api/remote/home': 'phone.read',
  'GET /api/remote/chat': 'phone.read',
  'GET /api/remote/event': 'phone.read',
  'GET /api/remote/image': 'phone.read',
  'GET /api/remote/artifact': 'phone.read',
  'GET /api/remote/saved': 'phone.read',
  'POST /api/remote/continue': 'phone.prompt',
  'POST /api/remote/read': 'phone.read',
  'POST /api/remote/elicitation': 'phone.answer',
  'POST /api/remote/permission': 'phone.approve',
  'POST /api/remote/prompt': 'phone.prompt',
  'POST /api/remote/steer': 'phone.prompt',
  'POST /api/remote/queue': 'phone.prompt',
  'POST /api/remote/cancel': 'phone.prompt',
  'POST /api/remote/queue-send-now': 'phone.prompt',
  'POST /api/remote/queue-edit': 'phone.prompt',
  'POST /api/remote/schedule-cancel': 'phone.prompt',
  'POST /api/remote/queue-remove': 'phone.prompt',
  'POST /api/remote/dismiss-unknown': 'phone.prompt',
  'POST /api/remote/queue-resume': 'phone.prompt',
  'POST /api/remote/swarm-act': 'phone.prompt',
  'POST /api/remote/work-act': 'phone.prompt',
  'POST /api/remote/authenticate': 'phone.read',
  'POST /api/remote/push/subscribe': 'phone.push',
  'POST /api/remote/push/unsubscribe': 'phone.read',
  'POST /api/remote/notify-act': 'phone.read', // and each button's own switch: Approve once (Allow, Deny), Send (Continue, Retry)
  // phase 1b: the computer page's own routes (a computer only: remote/pc_page.ts)
  'GET /api/remote/pc/bootstrap': 'phone.read',
  'GET /api/remote/pc/view-prefs': 'phone.read',
  'POST /api/remote/pc/view-prefs': 'phone.read',
  'GET /api/remote/pc/settings': 'phone.read',
  'GET /api/remote/pc/wsl-status': 'phone.read',
  'POST /api/remote/pc/presence': 'phone.read',
  'POST /api/remote/pc/session': 'phone.read',
  'POST /api/remote/pc/adopt': 'phone.read',
  // updates: anyone paired sees and checks; restarting AIB to install needs Send (full control of the chats)
  'GET /api/remote/update': 'phone.read',
  'POST /api/remote/update/check': 'phone.read',
  'POST /api/remote/update/install': 'phone.prompt',
};
/** The words a refused scope is reported with (what the phone shows; the switch is in Settings > Remote control on the PC). */
const SCOPE_WORDS: Record<string, string> = {
  'phone.answer': 'answer questions',
  'phone.approve': 'approve requests',
  'phone.read': 'see chats',
  'phone.prompt': 'send messages, stop turns or continue chats',
  'phone.start': 'start new chats',
  'phone.push': 'get notifications',
};

/** What the phone port needs from Phone access (remote/access.ts). */
export interface RemoteHost {
  ctx: WebContext;
  devices: DeviceStore;
  pairing: Pairing;
  audit: Audit;
  titles: TitleCache;
  /** The chats that are not running (remote/saved.ts). */
  saved: SavedChats;
  /** The VAPID keys a phone subscribes with (remote/push.ts). */
  vapid: VapidKeys;
  /** The one-time codes on phone notification buttons and the sender that tracks what each phone shows (remote/push_acts.ts). */
  pushCodes?: ToastCodes;
  push?: Pick<PushSender, 'forget'>;
  /** The tailnet name requests must be addressed to ('' = refuse everything). */
  name(): string;
  /** Phase D: https://<name>:8443 while the artifact port listens, else ''. */
  artifactOrigin(): string;
  /** Signs the artifact links the phone opens (checked by the artifact port). */
  tickets: ArtifactTickets;
  /** The open terminal and doc sockets of paired computers, by device (phase 1c; remote/pc_sockets.ts). */
  sockets: DeviceSockets;
  /** The Tailscale login of this PC: only phones signed in with it may pair. */
  ownerLogin(): string;
  pcName(): string;
}

/** How the phone shows an artifact kind: a sandboxed page, a picture, text in a sandboxed frame, or "Open on your PC" (a PDF:
 * phone browsers do not show one inside a page). */
export const PHONE_VIEW: Readonly<Record<string, 'page' | 'image' | 'text' | 'pc'>> = {
  html: 'page',
  svg: 'page',
  md: 'page',
  image: 'image',
  csv: 'page', // a table (the artifact origin draws it with ?view=1)
  json: 'text',
  text: 'text',
  pdf: 'pc',
};

/** What made an artifact version, in the phone's words (artifacts.ts Version.by). */
export const VERSION_BY: Readonly<Record<string, string>> = {
  tool: 'Made by the agent',
  publish: 'Made by the agent',
  watch: 'File changed',
  preview: 'Opened from Files',
  user: 'Edited by you',
  edit: 'Edited by you',
  restore: 'Restored',
};

/** The phone port's headers. `artifacts` (https://<name>:8443, or '') is the only other origin the page may frame or load
 * pictures from. */
export function securityHeadersRemote(artifacts = ''): Record<string, string> {
  const other = artifacts ? ' ' + artifacts : '';
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:" + other +
      "; connect-src 'self'; " +
      "font-src 'self'; frame-src " + (artifacts || "'none'") + "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; " +
      "object-src 'none'",
  };
}

function contentType(name: string): string {
  if (name.endsWith('.png')) return 'image/png';
  return (name.endsWith('.html') ? 'text/html' : name.endsWith('.js') ? 'text/javascript' : 'text/css') + '; charset=utf-8';
}

/** The web app manifest (Add to Home Screen, Android's install): the phone page, standalone, AIB's icons. */
export function manifestOf(pcName: string): Record<string, unknown> {
  return {
    id: '/phone.html',
    name: `AIB on ${pcName}`,
    short_name: 'AIB',
    description: 'Your AIB chats on your phone.',
    start_url: '/phone.html',
    scope: '/',
    display: 'standalone',
    background_color: '#16151b',
    theme_color: '#16151b',
    // Chrome installs a page with a 192 and a 512 icon; maskable ones fill Android's circle or squircle instead of sitting small
    // in a white one
    icons: [
      { src: '/icons/icon-128.png', sizes: '128x128', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-256.png', sizes: '256x256', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

function cookieOf(headers: Headers): string | null {
  for (const part of (headers.get('Cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === COOKIE_NAME) return part.slice(at + 1).trim();
  }
  return null;
}

function setCookie(value: string): string {
  return `${COOKIE_NAME}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE}`;
}

async function drain(request: Request): Promise<void> {
  try {
    await request.body?.cancel();
  } catch { /* nothing to read */ }
}

export class RemoteServer {
  readonly gate: RemoteGate;
  #server: HttpServer | null = null;
  /** Chats started from a phone (remote/newchat.ts). Kept in memory only: after AIB restarts the phone finds its first message in
   * the chat's own events by its clientMessageId, or puts it back in its box (phone.js checkNewJob). */
  newChats = new NewChats();
  /** device id -> chat key -> what this phone archived or deleted lately, when, and the mark it left (archivedAt / deletedAt):
   * its Undo is only the exact inverse, and only while that mark is still the one it left */
  #undoable = new Map<string, Map<string, Undoable>>();
  /** How long a delete of a running chat waits for its session to end on the agent host. */
  static END_WAIT_MS = 10_000;
  /** device id + chat key -> when its read position was last written / last logged */
  #readAt = new Map<string, number>();
  #readLogged = new Map<string, number>();
  port = 0;
  /** A paired computer's way into the normal routes (phase 1a; remote/pc_bridge.ts). */
  readonly bridge: PcBridge;
  /** Each computer's own layout (remote/pc_page.ts; phase 1b, MF4): never the PC's studio-view.json. */
  readonly pcPrefs: DeviceViewPrefs;

  constructor(readonly host: RemoteHost) {
    this.gate = new RemoteGate(() => host.name());
    this.bridge = new PcBridge({
      ctx: host.ctx,
      devices: host.devices,
      sockets: host.sockets,
      audit: host.audit,
      json: (s, b, e) => this.json(s, b, e),
      artifactLinks: (text, deviceId) =>
        remoteArtifactLinks(text, host.ctx.artifacts?.store.origin ?? '', host.artifactOrigin(), (id) => host.tickets.mint(deviceId, id)),
    });
    this.pcPrefs = new DeviceViewPrefs(host.ctx.stateDir || null, () => host.ctx.viewPrefs);
  }

  /** A request for the bridge: a page route (ROUTE_LIST) the phone API does not have, from a client naming a device. */
  #forBridge(method: string, path: string, headers: Headers): 'api' | 'socket' | null {
    const upgrade = headers.get('Upgrade') !== null || headers.has('Sec-WebSocket-Key');
    if (upgrade) return method === 'GET' && (path === TERMINAL_SOCKET || path === DOCS_SOCKET || path === FILES_SOCKET) ? 'socket' : null;
    if (!headers.has(DEVICE_HEADER) || !(entryFor(method, path) || PC_OWN_ROUTES.has(`${method} ${path}`))) return null;
    return path.startsWith('/api/') ? 'api' : null;
  }

  json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...securityHeadersRemote(this.host.artifactOrigin()), ...extra },
    });
  }

  /** Bind 127.0.0.1:port, retrying while it is busy (port.ts bindWithRetry); throws PortBusy instead of taking another port. */
  async listen(port: number, retryMs?: number): Promise<number> {
    this.#server = await bindWithRetry(port, (p) => serve({ hostname: '127.0.0.1', port: p }, (request) => this.handle(request)), retryMs);
    this.port = this.#server.addr.port;
    return this.port;
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    await server?.shutdown().catch(() => {});
  }

  get listening(): boolean {
    return this.#server !== null;
  }

  /** The device of an API request: its header token, the login it was paired with, and the scope this route needs. */
  #device(request: Request, scope: PhoneScope | null, viaCookie = false, computerCookie = false): Device | Response {
    const headers = request.headers;
    let device = viaCookie ? this.host.devices.byCookie(cookieOf(headers)) : this.host.devices.byToken(headers.get(DEVICE_HEADER));
    if (!device && computerCookie && !headers.has(DEVICE_HEADER)) {
      // a computer keeps no key a page or the service worker could read: the notification buttons go with its HttpOnly cookie
      const byCookie = this.host.devices.byCookie(cookieOf(headers));
      if (byCookie?.kind === 'computer') device = byCookie;
    }
    if (!device) {
      return this.json(401, { error: 'This phone is not paired with this PC.', code: 'not_paired' });
    }
    if (device.login !== (headers.get(LOGIN_HEADER) ?? '')) {
      this.host.audit.write({ device: device.id, name: device.name, action: 'request', result: 'refused: other Tailscale login' });
      return this.json(403, {
        error: 'This phone is signed in to Tailscale with another login than when it was paired.',
        code: 'wrong_login',
      });
    }
    if (scope && !device.scopes.includes(scope)) {
      const what = SCOPE_WORDS[scope];
      return this.json(403, {
        error: what
          ? `This phone may not ${what}. Turn it on for this phone in AIB on your PC: Settings → Remote control.`
          : 'This phone may not do that.',
        code: 'scope',
      }, { 'X-AIB-Refused': 'scope' });
    }
    this.host.devices.touch(device.id);
    return device;
  }

  async #body(request: Request, max = MAX_BODY): Promise<Record<string, unknown> | null> {
    return (await this.#bodyOf(request, max)).body;
  }

  /** The JSON object a phone sent, at most `max` bytes; `tooBig` when it sent more (nothing past `max` is kept). */
  async #bodyOf(request: Request, max: number): Promise<{ body: Record<string, unknown> | null; tooBig: boolean }> {
    const declared = Number(request.headers.get('Content-Length') ?? '0');
    if (declared > max) {
      await drain(request);
      return { body: null, tooBig: true };
    }
    // read at most `max` bytes, whatever Content-Length said (a chunked body has none)
    const reader = request.body?.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return { body: null, tooBig: true };
      }
      parts.push(value);
    }
    const raw = new Uint8Array(size);
    let at = 0;
    for (const part of parts) {
      raw.set(part, at);
      at += part.byteLength;
    }
    return { body: this.#parse(raw), tooBig: false };
  }

  #parse(raw: Uint8Array): Record<string, unknown> | null {
    if (!raw.byteLength) return null;
    try {
      const body = JSON.parse(new TextDecoder().decode(raw));
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch {
      return null;
    }
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase() === 'HEAD' ? 'GET' : request.method.toUpperCase();
    const auth = ROUTE_AUTH.get(`${method} ${path}`);
    if (method === 'POST' && path === BATCH_ROUTE && request.headers.has(DEVICE_HEADER)) return await this.#batch(request, url, method, path);
    const bridged = auth ? null : this.#forBridge(method, path, request.headers);
    if (bridged) return await this.#bridge(request, url, method, path, bridged);
    if (request.headers.get('Upgrade') !== null) {
      await drain(request);
      return this.json(403, { error: REMOTE_REASONS.websocket[1] });
    }
    if (!auth) {
      await drain(request);
      return this.json(404, { error: 'Not found' });
    }
    const refused = this.gate.check({ method, path, headers: request.headers }, auth === 'static' || auth === 'image' ? 'static' : 'api');
    if (refused) {
      await drain(request);
      const [status, message] = REMOTE_REASONS[refused];
      // What the phone sent, so a refusal can be diagnosed from the phone's screen (never a token, login or cookie value).
      const h = request.headers;
      const seen = (v: string | null) => (v === null ? '(none)' : v.slice(0, 40));
      const origin = h.get('Origin');
      const detail = `${method} ${path} · Host ${seen(h.get('Host'))} · Site ${seen(h.get('Sec-Fetch-Site'))} · Mode ${
        seen(h.get('Sec-Fetch-Mode'))
      } · Dest ${seen(h.get('Sec-Fetch-Dest'))} · Origin ${origin === null ? '(none)' : seen(origin)}`;
      plog.warning('%s', `phone request refused (${refused}): ${detail}`);
      return this.json(status, { error: `${message} (${detail})`, code: refused, detail });
    }
    try {
      switch (auth) {
        case 'static':
          return await this.#static(request, path);
        case 'bootstrap':
          return await this.#bootstrap(request);
        case 'pair':
          return await this.#pair(request, path);
        case 'device':
          return await this.#deviceRoute(request, url, path);
        case 'image':
          return await this.#image(request, url);
        case 'action':
          return await this.#action(request, path);
        case 'push':
          return await this.#push(request, path);
        case 'continue':
          return await this.#continue(request);
        case 'read':
          return await this.#read(request);
        case 'left':
          return await this.#left(request);
        case 'phone':
          return await this.#phone(request, path);
        case 'pc':
          return await this.#pcRoute(request, url, path);
        case 'update':
          return await this.#update(request, path);
        case 'notify':
          return await this.#notifyAct(request);
      }
    } catch (error) {
      if (error instanceof HostUnavailable) {
        return this.json(503, { error: 'AIB is starting its agents. Try again in a moment.', code: 'busy' });
      }
      plog.exception(error, 'Phone request failed: %s', path);
      return this.json(500, { error: 'Internal error' });
    }
    return this.json(404, { error: 'Not found' });
  }

  /** A computer's batch of page reads (remote/pc_bridge.ts batch): this port's gate, then each read as if it came alone. */
  async #batch(request: Request, url: URL, method: string, path: string): Promise<Response> {
    const refused = this.gate.check({ method, path, headers: request.headers }, 'api');
    if (refused) {
      await drain(request);
      const [status, message] = REMOTE_REASONS[refused];
      return this.json(status, { error: message, code: refused });
    }
    try {
      return await this.bridge.batch(request, url);
    } catch (error) {
      plog.exception(error, 'Computer batch failed');
      return this.json(500, { error: 'Internal error' });
    }
  }

  /** Phase 1a: a computer's page-route request or socket, after this port's gate (PcBridge does the rest). */
  async #bridge(request: Request, url: URL, method: string, path: string, kind: 'api' | 'socket'): Promise<Response> {
    const refused = this.gate.check({ method, path, headers: request.headers }, kind);
    if (refused) {
      await drain(request);
      const [status, message] = REMOTE_REASONS[refused];
      return this.json(status, { error: message, code: refused });
    }
    try {
      return kind === 'socket' ? await this.bridge.socket(request, url) : await this.bridge.handle(request, url);
    } catch (error) {
      if (error instanceof HostUnavailable) {
        return this.json(503, { error: 'AIB is starting its agents. Try again in a moment.', code: 'busy' });
      }
      plog.exception(error, 'Computer request failed: %s', path);
      return this.json(500, { error: 'Internal error' });
    }
  }

  async #static(request: Request, path: string): Promise<Response> {
    if (path === MANIFEST_PATH) {
      return new Response(JSON.stringify(manifestOf(this.host.pcName())), {
        status: 200,
        headers: { ...securityHeadersRemote(), 'Content-Type': 'application/manifest+json; charset=utf-8' },
      });
    }
    if (path === PC_MANIFEST) {
      return new Response(JSON.stringify(pcManifestOf(this.host.pcName())), {
        status: 200,
        headers: { ...securityHeadersRemote(), 'Content-Type': 'application/manifest+json; charset=utf-8' },
      });
    }
    if (path === PC_PAGE || path === PC_DOC) {
      // the computer page: chat.html (or doc.html) with no view preferences inside (remote/pc_page.ts pcShell); static files hold
      // no secrets, every API call still needs the device token
      const file = path === PC_PAGE ? 'chat.html' : 'doc.html';
      const page = pcShell(await Deno.readTextFile(servedFile(file)), path === PC_PAGE);
      return new Response(page, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...securityHeadersPc(this.host.artifactOrigin()) },
      });
    }
    if (path === LOADER || Object.hasOwn(PC_STATIC, path)) {
      const file = path === LOADER ? 'remote-loader.html' : PC_STATIC[path];
      const body = await Deno.readFile(servedFile(file));
      const headers = { 'Content-Type': contentType(file), ...securityHeadersPc(this.host.artifactOrigin()) };
      return new Response(body, { status: 200, headers });
    }
    const name = REMOTE_STATIC[path];
    let body: Uint8Array<ArrayBuffer> = await Deno.readFile(servedFile(name));
    const headers: Record<string, string> = { 'Content-Type': contentType(name), ...securityHeadersRemote(this.host.artifactOrigin()) };
    if (path === '/sw.js') {
      headers['Cache-Control'] = 'no-cache'; // the browser looks for a newer service worker on every page load
      headers['Service-Worker-Allowed'] = '/';
    }
    if (path === '/phone.html') {
      // The phone shows the PC's colour theme (only the theme id goes on <html>; no other view preference).
      const theme = this.host.ctx.viewPrefs.public().prefs['aib-theme'];
      body = new TextEncoder().encode(withThemePref(new TextDecoder().decode(body), theme));
      // A paired phone's cookie is renewed each time the page loads (rolling expiry; Chrome caps a cookie at 400 days).
      const cookie = cookieOf(request.headers);
      const device = this.host.devices.byCookie(cookie);
      if (device && cookie && device.login === request.headers.get(LOGIN_HEADER)) headers['Set-Cookie'] = setCookie(cookie);
    }
    return new Response(body, { status: 200, headers });
  }

  /** The PC's colour theme and status symbols switch (the phone follows them unless its own Theme pick says otherwise). */
  #pcTheme(): { pcTheme: string; pcSymbols: boolean } {
    const prefs = this.host.ctx.viewPrefs.public().prefs;
    const theme = prefs['aib-theme'];
    return {
      pcTheme: typeof theme === 'string' && /^[a-z0-9-]{1,40}$/.test(theme) ? theme : 'teal-dark',
      pcSymbols: prefs['aib-status-glyphs'] === 'on',
    };
  }

  async #bootstrap(request: Request): Promise<Response> {
    const base = { layout: 'phone', pcName: this.host.pcName(), version: APP_VERSION };
    if (!request.headers.has(DEVICE_HEADER)) return this.json(200, { ...base, paired: false });
    const device = this.#device(request, null);
    if (device instanceof Response) return device;
    // The public VAPID key the phone subscribes with, and whether this PC has its subscription (the phone resubscribes anyway).
    let pushKey = '';
    try {
      pushKey = await this.host.vapid.publicKey();
    } catch (error) {
      plog.exception(error, 'Phone push keys could not be read');
    }
    return this.json(200, {
      ...base,
      // a computer gets the computer page (the loader and phone.js go there: /pc.html); everything else here is the same
      layout: device.kind === 'computer' ? 'pc' : 'phone',
      paired: true,
      device: { id: device.id, name: device.name, kind: device.kind === 'computer' ? 'computer' : 'phone', scopes: scopesForPhone(device) },
      push: { key: pushKey, on: !!device.push },
      // where this PC's artifacts open on the phone ('' while the artifact port is not up: "Open on your PC")
      artifacts: this.host.artifactOrigin(),
      ...this.#pcTheme(),
    });
  }

  /**
   * A computer's page session (security review 2026-11-23): the long-lived device key never sits in the browser profile, where any
   * program on that computer could read it. The pairing's HttpOnly cookie (page scripts cannot read it) stays across browser
   * restarts; with it the page asks here for a short session token (12 h, memory only, ended by an AIB restart) and renews it.
   *   POST /api/remote/pc/session   the cookie (and the X-AIB-Session header, which a cross-site page cannot send) -> a new session token
   *   POST /api/remote/pc/adopt     a computer paired before this: its stored key, once -> the cookie and a session; the key stops working
   */
  async #pcSession(request: Request, path: string): Promise<Response> {
    if (request.method.toUpperCase() !== 'POST') return this.json(404, { error: 'Not found' });
    await drain(request);
    const adopt = path === '/api/remote/pc/adopt';
    const device = adopt ? this.#device(request, null) : this.#device(request, null, true);
    if (device instanceof Response) return device;
    if (!adopt && request.headers.get('X-AIB-Session') !== '1') return this.json(400, { error: 'Invalid request', code: 'invalid' });
    if (adopt && !this.host.devices.byPermanentToken(request.headers.get(DEVICE_HEADER))) {
      return this.json(401, { error: 'This computer is not paired with this PC.', code: 'not_paired' });
    }
    if (device.kind !== 'computer') {
      return this.json(403, { error: 'A phone uses the phone page. This needs a device paired as a computer.', code: 'not_computer' });
    }
    if (!this.bridge.limit.take(device.id)) {
      return this.json(429, { error: 'Too many requests from this computer. Try again in a moment.', code: 'rate_limited' }, { 'Retry-After': '1' });
    }
    let cookie = cookieOf(request.headers);
    if (adopt) {
      cookie = await this.host.devices.retireKey(device.id);
      this.host.audit.write({ device: device.id, name: device.name, action: 'session', result: 'stored key replaced by the pairing cookie' });
    }
    const token = this.host.devices.issueSession(device.id);
    if (!token || !cookie) return this.json(401, { error: 'This computer is not paired with this PC.', code: 'not_paired' });
    return this.json(200, { token, expiresIn: SESSION_SECONDS }, { 'Set-Cookie': setCookie(cookie) });
  }

  /**
   * Phase 1b: the computer page's own routes (remote/pc_page.ts): the allowlisted bootstrap, this device's layout, the Settings view
   * without commands, keys or paths, the WSL status without URLs. A computer only (a phone gets 403 not_computer).
   */
  async #pcRoute(request: Request, url: URL, path: string): Promise<Response> {
    const post = request.method.toUpperCase() === 'POST';
    if (path === '/api/remote/pc/session' || path === '/api/remote/pc/adopt') return await this.#pcSession(request, path);
    const body = post ? await this.#body(request, 1_000_000) : null;
    const device = this.#device(request, ROUTE_SCOPE[`${post ? 'POST' : 'GET'} ${path}`]);
    if (device instanceof Response) return device;
    if (device.kind !== 'computer') {
      return this.json(403, { error: 'A phone uses the phone page. This needs a device paired as a computer.', code: 'not_computer' });
    }
    // the computer's own routes share its bridge rate limit (security review SF9)
    if (!this.bridge.limit.take(device.id)) {
      return this.json(429, { error: 'Too many requests from this computer. Try again in a moment.', code: 'rate_limited' }, {
        'Retry-After': '1',
      });
    }
    const ctx = this.host.ctx;
    if (path === '/api/remote/pc/bootstrap') {
      let instanceId: unknown = '';
      try {
        instanceId = (await ctx.host.liveInfo()).instanceId;
      } catch { /* the agent host is starting: the page asks again */ }
      return this.json(200, pcBootstrap({ pcName: this.host.pcName(), device, instanceId, artifactOrigin: this.host.artifactOrigin() }));
    }
    if (path === '/api/remote/pc/view-prefs') {
      if (!post) return this.json(200, this.pcPrefs.view(device.id));
      if (!body) return this.json(400, { error: 'Invalid request' });
      try {
        const result = await this.pcPrefs.update(device.id, body);
        return this.json(200, { revision: this.pcPrefs.view(device.id).revision, refused: result.refused, ok: true });
      } catch (error) {
        if (error instanceof ViewPrefsBusy) return this.json(503, { error: error.message, code: 'busy' });
        if (error instanceof Error && error.name === 'ValueError') return this.json(400, { error: error.message });
        throw error;
      }
    }
    if (path === '/api/remote/pc/settings') {
      // never `recheck=1` from a computer: it re-detects the agents, which runs programs on the PC (security review SF9); the
      // computer's Settings shows Appearance and This computer only, the PC's own detection is enough
      return this.json(200, remoteSettingsView(await settingsView(aibOf(ctx), false, { offThread: true })));
    }
    if (path === '/api/remote/pc/wsl-status') return this.json(200, remoteWslStatus(await wslStatus(ctx)));
    if (path === '/api/remote/pc/presence') {
      // phase 2: the slot ids come from this device (never from the page); the answer names only this computer's own tabs
      if (!body) return this.json(400, { error: 'Invalid request' });
      try {
        return this.json(200, ctx.presence.reportDevice(device.id, body));
      } catch (error) {
        if (error instanceof Error && error.name === 'ValueError') return this.json(400, { error: error.message });
        throw error;
      }
    }
    return this.json(404, { error: 'Not found' });
  }

  /** This phone turns notifications on (its subscription) or off. */
  async #push(request: Request, path: string): Promise<Response> {
    const body = await this.#body(request);
    const device = this.#device(request, ROUTE_SCOPE[`POST ${path}`]);
    if (device instanceof Response) return device;
    if (path === '/api/remote/push/unsubscribe') {
      await this.host.devices.setPush(device.id, null);
      this.host.audit.write({ device: device.id, name: device.name, action: 'notifications', result: 'turned off on the phone' });
      return this.json(200, { ok: true, on: false });
    }
    const sub = cleanPushSub(body?.subscription, Date.now() / 1000);
    if (!sub) {
      const why = pushSubProblem(body?.subscription);
      if (why?.code === 'push_service') {
        const allowed = [...PUSH_HOSTS, ...PUSH_HOST_SUFFIXES.map((s) => '*' + s)].join(', ');
        return this.json(400, {
          error: `${why.host || 'This push service'} is not a push service AIB can send to (${why.reason}). Allowed: ${allowed}.`,
          code: 'push_service',
          host: why.host,
        });
      }
      return this.json(400, {
        error: why ? `This device sent no usable notification address: ${why.reason}. Try again.` : 'This device sent no usable notification address. Try again.',
        code: why?.code ?? 'invalid',
      });
    }
    const had = device.push?.endpoint === sub.endpoint;
    await this.host.devices.setPush(device.id, sub);
    if (!had) this.host.audit.write({ device: device.id, name: device.name, action: 'notifications', result: 'turned on on the phone' });
    return this.json(200, { ok: true, on: true });
  }

  async #pair(request: Request, path: string): Promise<Response> {
    const body = await this.#body(request);
    if (!body) return this.json(400, { error: 'Invalid request' });
    const login = request.headers.get(LOGIN_HEADER) ?? '';
    const owner = this.host.ownerLogin();
    if (!owner || login !== owner) {
      this.host.audit.write({ action: 'pair', result: 'refused: other Tailscale login' });
      return this.json(403, {
        error: 'Sign in to Tailscale on this phone with the same login you use on your PC, then try again.',
        code: 'other_login',
      });
    }
    const pairing = this.host.pairing;
    if (path === '/api/remote/pair/claim') {
      const name = cleanName(body.name);
      try {
        const { claim, claimSecret } = pairing.claim({ code: body.code, name, login, phoneNonce: body.nonce, hint: body.kind });
        this.host.audit.write({ name, action: 'pair', result: 'waiting for approval on the PC' });
        return this.json(200, {
          claim: claim.id,
          claimSecret,
          pcNonce: claim.pcNonce,
          checkWords: claim.checkWords,
          pcName: this.host.pcName(),
        });
      } catch (error) {
        if (!(error instanceof PairingError)) throw error;
        this.host.audit.write({ name, action: 'pair', result: `refused: ${error.code}` });
        return this.json(error.status, { error: error.message, code: error.code });
      }
    }
    const claim = pairing.status(body.claim, body.claimSecret);
    if (!claim || claim.login !== login) {
      return this.json(404, { error: 'This pairing is no longer open. Start again on your PC.', code: 'no_claim' });
    }
    if (claim.state === 'pending') return this.json(200, { state: 'pending' });
    if (claim.state === 'rejected') return this.json(200, { state: 'rejected' });
    const handover = claim.handover!;
    if (this.host.devices.byId(handover.device.id)?.kind === 'computer') {
      // a computer never gets a long-lived key to keep: its session comes from the cookie, which page scripts cannot read
      const cookie = await this.host.devices.retireKey(handover.device.id);
      const session = cookie ? this.host.devices.issueSession(handover.device.id) : null;
      if (cookie && session) {
        return this.json(200, { state: 'approved', token: session, session: true, device: handover.device }, {
          'Set-Cookie': setCookie(cookie),
        });
      }
    }
    return this.json(200, { state: 'approved', token: handover.token, device: handover.device }, {
      'Set-Cookie': setCookie(handover.cookie),
    });
  }

  async #deviceRoute(request: Request, url: URL, path: string): Promise<Response> {
    const device = this.#device(request, ROUTE_SCOPE[`GET ${path}`]);
    if (device instanceof Response) return device;
    if (path === '/api/remote/artifact') return this.#artifact(url, device);
    if (path === '/api/remote/artifacts') return await this.#artifacts(url, device);
    if (path === '/api/remote/new/options') return await this.#newOptions(url);
    if (path === '/api/remote/new') {
      const status = this.newChats.status(device.id, url.searchParams.get('id') ?? '');
      return status ? this.json(200, status) : this.json(404, { error: 'This new chat is not known here any more.', code: 'not_found' });
    }
    // The page polls only while it is visible: it shows this chat (or no live chat). News held back because this phone is in hand
    // goes with the answer (attention/presence.ts); the page shows it as a banner.
    const presence = this.host.ctx.presence;
    const seen = (chat: string | null) => {
      presence.seePhone(device.id, chat);
      return presence.takeNotices(device.id).map(({ chat, kind, title }) => ({ chat, kind, title }));
    };
    if (path === '/api/remote/home') {
      const notices = seen(null);
      const home = await homePayload(this.host.ctx, this.host.pcName(), this.host.titles);
      const savedList = await this.host.saved.list(this.host.ctx);
      const project = projectsFor(this.host.ctx, savedList.map((c) => c.cwd));
      const saved = savedList.map((c) => ({ ...publicSaved(c), project: project(c.cwd) }));
      // The phone's switches go with every answer (turned off on the PC: its buttons go away on the next poll).
      const scopes = scopesForPhone(device);
      const theme = this.#pcTheme();
      const update = remoteUpdate(this.host.ctx.updates); // "Update ready · <version>" on the phone's list (remote/update.ts)
      const revision = home.revision + '.' + revisionOf(saved).slice(0, 8) + '.' + scopes.map((x) => x.slice(6, 8)).join('') + '.' +
        revisionOf(theme).slice(0, 6) + '.' + revisionOf(update).slice(0, 6);
      const known = url.searchParams.get('rev') ?? request.headers.get('If-None-Match')?.replace(/"/g, '');
      if (known && known === revision && !notices.length) {
        return new Response(null, { status: 304, headers: { ...securityHeadersRemote(), ETag: `"${revision}"` } });
      }
      return this.json(200, { ...home, saved, revision, scopes, notices, ...theme, update }, { ETag: `"${revision}"` });
    }
    if (path === '/api/remote/saved') {
      const notices = seen(null);
      const key = url.searchParams.get('key') ?? '';
      const chat = await this.host.saved.find(this.host.ctx, key);
      if (!chat) {
        // running again (here or on the PC): the phone opens the live chat instead
        const live = await this.#liveByKey(key);
        if (live) return this.json(200, { key, live, scopes: scopesForPhone(device), notices });
        return this.json(404, { error: 'This chat is no longer in the list on your PC.', code: 'not_found' });
      }
      const tail = Number(url.searchParams.get('tail') ?? SAVED_TAIL);
      const before = seqParam(url, 'before');
      const history = await savedHistory(this.host.ctx, chat, tail, remoteArtifactOrigin(this.host.name()), before);
      return this.json(200, { ...history, live: null, scopes: scopesForPhone(device), notices });
    }
    const id = url.searchParams.get('id') ?? '';
    if (path === '/api/remote/event') {
      const seq = seqParam(url, 'seq');
      const event = id && seq !== null ? await wholeEvent(this.host.ctx, id, seq, remoteArtifactOrigin(this.host.name())) : null;
      if (!event) return this.json(404, { error: 'That step is no longer kept on your PC.', code: 'event_not_found' });
      return this.json(200, { id, event });
    }
    // Load earlier: the page before a seq (no chat state: the phone has it from its polls; no notices taken)
    const before = seqParam(url, 'before');
    if (before !== null) {
      const links = remoteArtifactOrigin(this.host.name());
      const older = id ? await olderPage(this.host.ctx, id, before, Number(url.searchParams.get('bytes') ?? 0), links) : null;
      if (!older) return this.json(404, { error: 'This chat is not running on the PC any more.', code: 'connection_not_found' });
      return this.json(200, older);
    }
    const tail = Number(url.searchParams.get('tail') ?? DEFAULT_TAIL);
    const after = Math.max(0, Math.trunc(Number(url.searchParams.get('after') ?? 0)) || 0);
    const links = remoteArtifactOrigin(this.host.name());
    const chat = id ? await chatPayload(this.host.ctx, id, tail, after, this.host.titles, links) : null;
    const notices = seen(chat ? id : null);
    if (!chat) {
      return this.json(404, { error: 'This chat is not running on the PC any more.', code: 'connection_not_found', notices });
    }
    return this.json(200, { ...chat, scopes: scopesForPhone(device), notices });
  }

  /**
   * One artifact for the phone's viewer: its title, kind and version, how the phone shows it, and a signed link on the artifact
   * port for this phone and this artifact (TICKET_SECONDS). `v` picks a version (the one a chat message named); else the latest.
   * Any artifact on this PC can be opened by id: a phone that may see chats already sees every chat these come from.
   */
  #artifact(url: URL, device: Device): Response {
    const id = url.searchParams.get('id') ?? '';
    if (!/^[0-9a-f]{16}$/.test(id)) return this.json(400, { error: 'Invalid request', code: 'invalid' });
    const store = this.host.ctx.artifacts?.store;
    let manifest: Manifest;
    try {
      if (!store) throw new Error('no store');
      manifest = store.get(id);
    } catch {
      return this.json(404, { error: 'This artifact is no longer on the PC.', code: 'not_found' });
    }
    if (isDeleted(manifest) || isDocHistory(manifest) || !manifest.versions?.length) {
      return this.json(404, { error: 'This artifact is no longer on the PC.', code: 'not_found' });
    }
    const asked = url.searchParams.get('v');
    const want = Math.trunc(Number(asked ?? 0));
    const latest = manifest.versions[manifest.versions.length - 1];
    const version = asked && want ? manifest.versions.find((v) => v.n === want) : latest;
    if (!version) return this.json(404, { error: 'That version of this artifact is no longer kept on the PC.', code: 'not_found' });
    const view = PHONE_VIEW[manifest.kind] ?? 'pc';
    const base = {
      id,
      title: manifest.title,
      kind: manifest.kind,
      version: version.n,
      latest: latest.n,
      // the viewer's version menu: newest first, each with its time, what made it and its note (no paths, no links)
      versions: [...manifest.versions].reverse().map((v) => ({
        n: v.n,
        at: Number(v.at) || 0,
        by: VERSION_BY[String(v.by)] ?? 'Saved',
        note: typeof v.note === 'string' && !/^rev \d+/.test(v.note) ? v.note.slice(0, 200) : '',
        latest: v.n === latest.n,
      })),
    };
    const origin = this.host.artifactOrigin();
    if (view === 'pc' || !origin) {
      return this.json(200, {
        ...base,
        view: 'pc',
        why: view === 'pc' ? 'PDFs open on your PC.' : 'Artifacts open on this phone once phone access on your PC is fully set up.',
      });
    }
    // the store's own link without its loopback origin: /a/<id>/v<n>/<entry>
    const own = store!.versionUrl(manifest, version);
    const path = own.slice(own.indexOf('/a/'));
    const ticket = this.host.tickets.mint(device.id, id);
    return this.json(200, {
      ...base,
      view,
      url: `${origin}/r/${ticket}${path}${manifest.kind === 'md' || manifest.kind === 'csv' ? '?view=1' : ''}`,
    });
  }

  /** A phone action (remote/actions.ts): device and switch, the body checked against the chat now, then the live op; one log line. */
  async #action(request: Request, path: string): Promise<Response> {
    const { op, audit } = ACTION_OPS[path];
    const chatOf = (value: unknown) => (typeof value === 'string' ? value.slice(0, 100) : '');
    // the phone's key and switch first: a message with attachments is only read for a phone that may send it
    const device = this.#device(request, ROUTE_SCOPE[`POST ${path}`]);
    const { body, tooBig } = await this.#bodyOf(
      request,
      device instanceof Response || !ATTACH_ROUTES.has(path) ? MAX_BODY : MAX_ATTACH_BODY,
    );
    if (device instanceof Response) {
      const known = device.status === 403 && this.host.devices.byToken(request.headers.get(DEVICE_HEADER));
      if (known && device.headers.get('X-AIB-Refused') === 'scope') {
        this.host.audit.write({
          device: known.id,
          name: known.name,
          action: audit,
          chat: chatOf(body?.id),
          result: 'refused: switched off',
        });
      }
      return device;
    }
    const log = (chat: unknown, result: string) =>
      this.host.audit.write({ device: device.id, name: device.name, action: audit, chat: chatOf(chat), result });
    if (tooBig && ATTACH_ROUTES.has(path)) {
      log('', 'refused: too_big');
      return this.json(413, { error: TOO_BIG, code: 'too_big' });
    }
    if (!body) {
      log('', 'refused: invalid request');
      return this.json(400, { error: 'Invalid request', code: 'invalid' });
    }
    if (op === 'swarm-act') {
      // Undo / Merge again on a merge line: the same calls as the PC page's buttons (helper ids are the PC's own, never a path)
      const helper = body.helper;
      if (typeof helper !== 'string' || !helper || helper.length > 40 || !['undo', 'merge-again'].includes(String(body.action))) {
        log(body.id, 'refused: invalid request');
        return this.json(400, { error: 'Invalid request', code: 'invalid' });
      }
      const swarm = swarmOf(this.host.ctx);
      const [code, reply] = body.action === 'undo' ? await swarm.undo(helper) : await swarm.mergeAgain(helper);
      log(body.id, code === 200 ? 'done' : `failed (${code})`);
      const answer = reply && typeof reply === 'object' ? reply as Record<string, unknown> : {};
      if (code !== 200) return this.json(code, { error: typeof answer.error === 'string' ? answer.error : 'That did not work.', code: 'failed' });
      return this.json(200, { ok: true, ...(typeof answer.state === 'string' ? { state: answer.state } : {}) });
    }
    if (op === 'work-act') {
      // Land / Diff / Discard on a not-landed or stopped subagent row: the same unlanded_work the main agent calls, asked as the open chat
      const { id, work, action } = body;
      if (typeof id !== 'string' || !id || typeof work !== 'string' || !work || work.length > 80 || !['land', 'diff', 'discard'].includes(String(action))) {
        log(body.id, 'refused: invalid request');
        return this.json(400, { error: 'Invalid request', code: 'invalid' });
      }
      const [code, reply] = await swarmOf(this.host.ctx).tool(id, 'unlanded_work', { work, action, reason: action === 'discard' ? 'discarded from the phone' : '' });
      log(id, code === 200 ? 'done' : `failed (${code})`);
      const answer = reply && typeof reply === 'object' ? reply as Record<string, unknown> : {};
      if (code !== 200) return this.json(code, { error: typeof answer.error === 'string' ? answer.error : 'That did not work.', code: 'failed' });
      return this.json(200, { ok: true, ...(typeof answer.state === 'string' ? { state: answer.state } : {}), ...(typeof answer.message === 'string' ? { message: answer.message.slice(0, 300) } : {}), ...(action === 'diff' ? { stat: typeof answer.stat === 'string' ? answer.stat.slice(0, 4000) : '', patch: typeof answer.patch === 'string' ? answer.patch.slice(0, 60000) : '' } : {}) });
    }
    let checked: Record<string, unknown>;
    try {
      checked = await checkAction(this.host.ctx, op, body);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      log(body.id, `refused: ${error.code}`);
      // phase 2: two devices on one card, the first answer wins; the second is told who was first
      const first = error.code === 'gone' ? answeredElsewhere(this.host.ctx, body.id, body.key) : null;
      return this.json(error.status, { error: first ?? error.message, code: error.code });
    }
    const [status, payload] = await this.host.ctx.host.liveCall(op, checked);
    if (status === 200) {
      // phase 2: a phone that acts is in hand and used now ("where you are"); who answered a card (attention/answers.ts)
      if (device.kind !== 'computer') this.host.ctx.presence.phoneInput(device.id);
      if (op === 'permission' || op === 'elicitation') {
        answersOf(this.host.ctx).note(checked.id, checked.key, { by: device.id, name: device.name, ...answerOf(op, checked) });
      }
    }
    const files = attachedWords(checked.attachments);
    log(checked.id, (status === 200 ? 'done' : `failed (${status})`) + (files ? ', ' + files : ''));
    const answer = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
    if (status !== 200) {
      return this.json(status, {
        error: typeof answer.error === 'string' ? answer.error : 'That did not work.',
        code: answer.code ?? 'failed',
      });
    }
    // Only what the phone needs back (never a full queue or state of another chat).
    const out: Record<string, unknown> = { ok: true };
    for (const k of ['accepted', 'duplicate', 'turnState', 'state', 'leaseId', 'text', 'queued', 'clientMessageId']) {
      if (k in answer) out[k] = answer[k];
    }
    return this.json(200, out);
  }

  /**
   * A button on a phone notification (pwa/sw.js; remote/push_acts.ts): {key, act, code}. The phone's key, then the button's own
   * switch (Approve once for Allow / Deny, Send for Continue / Retry), then the one-time code (this phone's, this chat's, this
   * request's, not used, not expired), then the row as it is now must still get that button (a risky command never gets Allow),
   * then the same path as the phone's own routes: checkAction + the live op for Allow / Deny, the inbox's Continue / Retry. One
   * activity line ("notification: allow") either way. A refusal answers {code}; the phone page then opens on the chat with a note.
   */
  async #notifyAct(request: Request): Promise<Response> {
    const body = await this.#body(request);
    const device = this.#device(request, ROUTE_SCOPE['POST /api/remote/notify-act'], false, true);
    if (device instanceof Response) return device;
    const key = typeof body?.key === 'string' ? body.key.slice(0, 600) : '';
    const act = typeof body?.act === 'string' ? body.act : '';
    const code = typeof body?.code === 'string' ? body.code.slice(0, 100) : '';
    const audit = (result: string, chat = key) =>
      this.host.audit.write({ device: device.id, name: device.name, action: `notification: ${act}`.slice(0, 40), chat, result });
    const refuse = (status: number, why: string, message: string) => {
      audit(`refused: ${why}`);
      return this.json(status, { error: message, code: why });
    };
    if (!SAVED_KEY.test(key) || !['allow', 'deny', 'continue', 'retry'].includes(act)) {
      return refuse(400, 'invalid', 'Invalid request');
    }
    if (!device.scopes.includes(scopeOfAct(act) as PhoneScope)) {
      return refuse(403, 'scope', `This phone may not ${SCOPE_WORDS[scopeOfAct(act)]}. Turn it on for this phone in AIB on your PC: Settings → Remote control.`);
    }
    const codes = this.host.pushCodes;
    if (!codes) return refuse(409, 'unknown', 'That notification is no longer valid.');
    const ctx = this.host.ctx;
    const row = (await ctx.inbox.look()).rows.find((r) => r.key === key) ?? null;
    const verdict = codes.check(code, key, act, row ? rowSig(row) : null, device.id);
    if (!verdict.ok) return refuse(409, verdict.reason, 'That notification is no longer valid.');
    if (!row || !pushActs(row, device.scopes).includes(act as 'allow')) return refuse(403, 'not_allowed', 'Check this one in the chat first.');
    this.host.push?.forget(device.id, key);
    if (device.kind !== 'computer') ctx.presence.phoneInput(device.id);
    if (act === 'allow' || act === 'deny') {
      const { allow, deny } = onceOptions(row);
      const option = act === 'allow' ? allow : deny;
      if (!option || row.request?.kind !== 'permission') return refuse(403, 'not_allowed', 'Check this one in the chat first.');
      let checked: Record<string, unknown>;
      try {
        checked = await checkAction(ctx, 'permission', { id: row.id, key: row.request.key, option: option.optionId });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        return refuse(error.status, error.code, error.message);
      }
      const [status] = await ctx.host.liveCall('permission', checked);
      if (status === 200) answersOf(ctx).note(checked.id, checked.key, { by: device.id, name: device.name, ...answerOf('permission', checked) });
      audit(status === 200 ? 'done' : `failed (${status})`, row.id);
      return status === 200 ? this.json(200, { ok: true }) : this.json(status, { error: 'That did not work.', code: 'failed' });
    }
    const [status, answer] = await inboxAct(ctx, { key, action: act });
    audit(status === 200 ? 'done' : `failed (${status})`, row.id);
    return status === 200
      ? this.json(200, { ok: true })
      : this.json(status, { error: String(answer.error ?? 'That did not work.'), code: String(answer.code ?? 'failed') });
  }

  /** A chat's artifacts for its Artifacts page (phone shape: no links, no paths). `key` provider:sessionId; `id` its live id (only
   * that: an artifact filed under another chat's live id is never listed here). */
  async #artifacts(url: URL, device: Device): Promise<Response> {
    const key = url.searchParams.get('key') ?? '';
    const id = url.searchParams.get('id') ?? '';
    if (!SAVED_KEY.test(key) || id.length > 100) return this.json(400, { error: 'Invalid request', code: 'invalid' });
    const found = await this.#listed(key);
    if (!found) return this.json(404, { error: 'This chat is no longer in the list on your PC.', code: 'not_found' });
    if (id && id !== String(found.live?.id ?? '')) {
      this.host.audit.write({ device: device.id, name: device.name, action: 'artifacts', chat: key, result: 'refused: not this chat' });
      return this.json(400, { error: 'Invalid request', code: 'invalid' });
    }
    const store = this.host.ctx.artifacts?.store;
    const items = store ? store.list(key, id ? [id] : []) : [];
    const artifacts = items.map((a) => ({
      id: String(a.id),
      title: String(a.title ?? ''),
      kind: String(a.kind ?? ''),
      version: Number(a.version) || 1,
      versions: Number(a.versions) || 1,
      updatedAt: Number(a.updatedAt) || 0,
      pinned: !!a.pinned,
      archived: typeof a.archivedAt === 'number',
    }));
    artifacts.sort((a, b) => b.updatedAt - a.updatedAt);
    return this.json(200, { key, artifacts });
  }

  /** New chat: the projects and agents (no `project`), or one agent's model and mode lists for one project. */
  async #newOptions(url: URL): Promise<Response> {
    const projectId = url.searchParams.get('project');
    if (projectId !== null) {
      const folder = folderOfProject(this.host.ctx, projectId);
      const agent = url.searchParams.get('agent') ?? '';
      if (!folder) return this.json(404, { error: 'This project is no longer in AIB on your PC.', code: 'not_found' });
      if (!/^[a-z0-9][a-z0-9@_-]{0,47}$/.test(agent)) return this.json(400, { error: 'Invalid request', code: 'invalid' });
      // only an agent that can start a chat now: asking a turned-off or missing agent for its lists could start it (a probe)
      const can = (await agentsNow(this.host.ctx, { stale: true })).find((a) => a.id === agent);
      if (!can) return this.json(400, { error: 'Invalid request', code: 'invalid' });
      if (!can.ok) {
        return this.json(403, {
          error: `${can.name} cannot start a chat now: ${reasonWords(can.reason) || can.reason}`,
          code: 'agent_unavailable',
        });
      }
      return this.json(200, { project: projectId, agent, ...(await pickLists(this.host.ctx, folder, agent)) });
    }
    const listing = await this.host.ctx.host.liveList() as Record<string, unknown>;
    const lists: { folder: string; at: number }[] = [];
    for (const raw of Array.isArray(listing?.connections) ? listing.connections : []) {
      const c = raw as Record<string, unknown>;
      if (!c || c.closed) continue;
      lists.push({ folder: String(c.projectRoot || c.cwd || ''), at: Date.now() });
    }
    for (const c of await this.host.saved.list(this.host.ctx)) lists.push({ folder: c.cwd, at: Date.parse(c.lastActive) || 0 });
    return this.json(200, await newChatOptions(this.host.ctx, lists));
  }

  /** Is this chat on a phone's lists (running and not archived or deleted, or listed as not running)? */
  async #listed(
    key: string,
  ): Promise<{ live: Record<string, unknown> | null; cwd: string; title: string; projectRoot: string } | null> {
    const ctx = this.host.ctx;
    const mark = (ctx.conversations.public().entries as unknown as Record<string, Record<string, unknown>>)[key] ?? {};
    const listing = await ctx.host.liveList() as Record<string, unknown>;
    for (const raw of Array.isArray(listing?.connections) ? listing.connections : []) {
      const c = raw as Record<string, unknown>;
      if (!c || c.closed || `${c.provider}:${c.sessionId}` !== key) continue;
      if (mark.archivedAt || mark.deletedAt) return null;
      const info = ((c.breadth as Record<string, unknown> | undefined)?.sessionInfo ?? {}) as Record<string, unknown>;
      const title = ctx.viewPrefs.chatNames()[key] || plainTitle(mark.title) || plainTitle(info.title);
      return { live: c, cwd: String(c.cwd || ''), title, projectRoot: String(c.projectRoot || '') };
    }
    const saved = await this.host.saved.find(ctx, key);
    return saved ? { live: null, cwd: saved.cwd, title: saved.title, projectRoot: '' } : null;
  }

  /** The phone's own POST routes of part 2: new chat, the card menu. One activity line each (never message text or names). */
  /**
   * Updates from a paired phone or computer (remote/update.ts): see the status and check now (See chats); install (Send), which
   * runs the PC's own install path and is answered before AIB quits. One activity line per check or install.
   */
  async #update(request: Request, path: string): Promise<Response> {
    const post = request.method.toUpperCase() === 'POST';
    const device = this.#device(request, ROUTE_SCOPE[`${post ? 'POST' : 'GET'} ${path}`]);
    const body = post ? await this.#body(request, 4096) : null;
    const action = path.endsWith('/install') ? 'update: install' : 'update: check';
    if (device instanceof Response) {
      const known = device.status === 403 && this.host.devices.byToken(request.headers.get(DEVICE_HEADER));
      if (known && post) this.host.audit.write({ device: known.id, name: known.name, action, result: 'refused: switched off' });
      return device;
    }
    const svc = this.host.ctx.updates;
    if (!post) return this.json(200, { update: remoteUpdate(svc, true), pcName: this.host.pcName() });
    if (!remoteUpdate(svc)) return this.json(409, { error: 'Updates are not available on this PC.', code: 'unconfigured' });
    if (path === '/api/remote/update/check') {
      if (!this.bridge.limit.take(device.id)) {
        return this.json(429, { error: 'Too many requests. Try again in a moment.', code: 'rate_limited' }, { 'Retry-After': '1' });
      }
      this.host.audit.write({ device: device.id, name: device.name, action, result: 'checking' });
      svc.check(true).catch(() => {});
      return this.json(200, { update: { ...remoteUpdate(svc), checking: true } });
    }
    const [status, reply] = await remoteInstall(svc, body);
    this.host.audit.write({
      device: device.id,
      name: device.name,
      action,
      result: status === 200 ? String(reply.state ?? 'ok') : `refused: ${String(reply.code ?? status)}`,
    });
    return this.json(status, reply);
  }

  async #phone(request: Request, path: string): Promise<Response> {
    const audit = PHONE_AUDIT[path];
    const chatOf = (v: unknown) => (typeof v === 'string' ? v.slice(0, 100) : '');
    const device = this.#device(request, ROUTE_SCOPE[`POST ${path}`]);
    const { body, tooBig } = await this.#bodyOf(
      request,
      device instanceof Response || !ATTACH_ROUTES.has(path) ? MAX_BODY : MAX_ATTACH_BODY,
    );
    if (device instanceof Response) {
      const known = device.status === 403 && this.host.devices.byToken(request.headers.get(DEVICE_HEADER));
      if (known && device.headers.get('X-AIB-Refused') === 'scope') {
        this.host.audit.write({
          device: known.id,
          name: known.name,
          action: audit,
          chat: chatOf(body?.key ?? body?.id),
          result: 'refused: switched off',
        });
      }
      return device;
    }
    const log = (chat: unknown, result: string) =>
      this.host.audit.write({ device: device.id, name: device.name, action: audit, chat: chatOf(chat), result });
    if (tooBig && ATTACH_ROUTES.has(path)) {
      log('', 'refused: too_big');
      return this.json(413, { error: TOO_BIG, code: 'too_big' });
    }
    if (!body) {
      log('', 'refused: invalid request');
      return this.json(400, { error: 'Invalid request', code: 'invalid' });
    }
    try {
      if (path === '/api/remote/new') {
        // the first message goes only while this phone still has Start new chats (and so Send) when the chat is ready
        const allowed = () => !!this.host.devices.byId(device.id)?.scopes.includes('phone.start');
        const started = await this.newChats.start(this.host.ctx, device.id, body, allowed);
        this.host.saved.invalidate();
        const files = started.existing ? '' : attachedWords(body.attachments);
        log(
          started.id,
          (started.existing ? 'sent again: the chat it already started' : `started on the PC with ${started.agent}`) +
            (files ? ', first message ' + files : ''),
        );
        return this.json(200, { ok: true, id: started.id, ...(started.existing ? { existing: true } : {}) });
      }
      if (path === '/api/remote/new/first') {
        const job = this.newChats.job(device.id, typeof body.id === 'string' ? body.id : '');
        if (!job) throw new Refusal(404, 'not_found', 'This new chat is not known here any more. Send your message in the chat.');
        const checked = await checkAction(this.host.ctx, 'prompt', {
          id: job.id,
          text: body.text,
          clientMessageId: body.clientMessageId,
          ...(body.attachments !== undefined ? { attachments: body.attachments } : {}),
        });
        const attachments = Array.isArray(checked.attachments) ? checked.attachments as Record<string, unknown>[] : [];
        const [status, answer] = await this.newChats.send(
          this.host.ctx,
          job,
          checked.text as string,
          checked.clientMessageId as string,
          attachments,
        );
        const files = attachedWords(attachments);
        log(job.id, (status === 200 ? 'first message sent' : `failed (${status})`) + (files ? ', ' + files : ''));
        if (status !== 200) return this.json(status, { error: job.error, code: answer.code ?? 'failed' });
        return this.json(200, { ok: true, state: job.state });
      }
      return await this.#chatOp(path, body, device, log);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      log(body.key ?? body.id, `refused: ${error.code}`);
      return this.json(error.status, { error: error.message, code: error.code });
    }
  }

  /** Rename, mark read / unread, archive, delete, their Undo, and Mark handled, from the card menu. */
  async #chatOp(
    path: string,
    body: Record<string, unknown>,
    device: Device,
    log: (chat: unknown, result: string) => void,
  ): Promise<Response> {
    const ctx = this.host.ctx;
    const key = typeof body.key === 'string' ? body.key : '';
    if (!SAVED_KEY.test(key)) throw new Refusal(400, 'invalid', 'Invalid request');
    const undo = this.#undoable.get(device.id) ?? new Map<string, Undoable>();
    const op = path === '/api/remote/chat-op' ? String(body.op ?? '') : path === '/api/remote/rename' ? 'rename' : 'mark';
    if (!['rename', 'mark', 'handled', 'archive', 'delete', 'unarchive', 'restore', 'continue', 'retry', 'snooze', 'wake'].includes(op)) {
      throw new Refusal(400, 'invalid', 'Invalid request');
    }
    // the inbox's own actions (Inbox v3.1, attention/inbox_act.ts): the same as the PC's inbox row
    if (op === 'continue' || op === 'retry' || op === 'snooze' || op === 'wake') {
      if ((op === 'continue' || op === 'retry') && !device.scopes.includes('phone.prompt')) {
        throw new Refusal(
          403,
          'scope',
          `${op === 'retry' ? 'Retry' : 'Continue'} needs "Send messages, stop turns and continue chats" on for this phone (Settings → Remote control on your PC).`,
        );
      }
      const [status, answer] = await inboxAct(ctx, { key, action: op, until: body.until });
      log(key, status === 200 ? `inbox ${op}` : `inbox ${op} failed (${status})`);
      return status === 200
        ? this.json(200, { ok: true })
        : this.json(status, { error: String((answer as Record<string, unknown>).error ?? 'That did not work.'), code: String((answer as Record<string, unknown>).code ?? 'failed') });
    }
    const isUndo = op === 'unarchive' || op === 'restore';
    const found = isUndo ? null : await this.#listed(key);
    const markOf = () => (ctx.conversations.public().entries as unknown as Record<string, Record<string, unknown>>)[key] ?? {};
    const stampOf = () => `${Number(markOf().archivedAt) || 0}|${Number(markOf().deletedAt) || 0}`;
    if (isUndo) {
      // only the exact inverse of what this phone did lately, and only while the chat is still as this phone left it (archived or
      // deleted then, by this phone): a chat the PC changed since (restored, archived or deleted again) is the PC's now
      const did = undo.get(key);
      if (!did || Date.now() - did.at > UNDO_MS) throw new Refusal(404, 'not_found', 'This can only be undone on your PC now.');
      if ((did.op === 'archive' ? 'unarchive' : 'restore') !== op) {
        throw new Refusal(
          409,
          'not_undo',
          `This phone ${did.op === 'archive' ? 'archived' : 'deleted'} that chat; Undo can only bring it back from that.`,
        );
      }
      if (stampOf() !== did.stamp) {
        undo.delete(key);
        throw new Refusal(409, 'changed', 'This chat was changed on your PC since. Undo it there if you still want to.');
      }
    } else if (!found) throw new Refusal(404, 'not_found', 'This chat is no longer in the list on your PC.');
    const sendOn = device.scopes.includes('phone.prompt');
    const [provider, ...rest] = key.split(':');
    const sessionId = rest.join(':');
    const mark = (action: string) =>
      conversationAction(aibOf(ctx), {
        action,
        provider,
        sessionId,
        title: found?.title ?? '',
        cwd: found?.cwd ?? '',
        projectRoot: found?.projectRoot ?? '',
      });
    const liveId = String(found?.live?.id ?? '');
    switch (op) {
      case 'rename': {
        const name = typeof body.name === 'string' ? body.name : '';
        if (name.length > 200) throw new Refusal(400, 'too_long', 'A chat name can be at most 200 characters.');
        await ctx.viewPrefs.setChatName(key, name);
        agentTitle(ctx.host, key, name, String(found?.cwd ?? '')); // the agent's own list too (host/agent_titles.ts)
        this.host.saved.invalidate();
        log(liveId || key, name.trim() ? 'renamed' : 'name cleared');
        return this.json(200, { ok: true });
      }
      case 'mark': {
        if (!found?.live) throw new Refusal(409, 'not_live', 'Only a running chat can be marked read or unread.');
        if (body.read !== true && body.read !== false) throw new Refusal(400, 'invalid', 'Invalid request');
        await ctx.readState.markUnread(key, !body.read);
        log(liveId, body.read ? 'marked read' : 'marked unread');
        return this.json(200, { ok: true });
      }
      case 'handled': {
        // a stalled chat whose agent died is a row without a running connection (its mark keeps it): it can be handled too
        const stalled = !!(ctx.inbox.latest()?.rows.some((r) => r.key === key && r.kind === 'stalled'));
        if (!found?.live && !stalled) throw new Refusal(409, 'not_live', 'Only a running chat can be marked handled.');
        const [status, answer] = await mark('handled');
        log(liveId, status === 200 ? 'marked handled' : `failed (${status})`);
        if (status !== 200) {
          plog.error(
            '%s',
            `Mark handled from a phone was refused (${status}): ${String((answer as Record<string, unknown>).error ?? '').slice(0, 400)}`,
          );
        }
        return status === 200
          ? this.json(200, { ok: true })
          : this.json(status, { error: 'It could not be marked handled. Try again, or do it on your PC.', code: 'failed' });
      }
      case 'archive':
      case 'delete': {
        const live = !!found?.live;
        const end = op === 'delete' ? live : body.end === true;
        if (live && end && !sendOn) {
          throw new Refusal(
            403,
            'scope',
            op === 'delete'
              ? 'This chat is running. Deleting it from this phone ends its session first, which needs "Send messages, stop turns and ' +
                'continue chats" on for this phone (Settings → Remote control on your PC). You can archive it and keep it running.'
              : 'Ending a chat\'s session from this phone needs "Send messages, stop turns and continue chats" on for this phone ' +
                '(Settings → Remote control on your PC). You can keep it running and archive it.',
          );
        }
        if (live && end) {
          const [status, answer] = await ctx.host.liveCall('disconnect', { id: liveId });
          if (status !== 200) {
            const a = answer && typeof answer === 'object' ? answer as Record<string, unknown> : {};
            plog.error('%s', `A phone could not end a chat's session (${status}): ${String(a.error ?? '').slice(0, 400)}`);
            log(liveId, `failed to end the session (${status})`);
            return this.json(status >= 400 && status < 600 ? status : 500, {
              error: 'The session could not be ended. Look at AIB on your PC.',
              code: 'failed',
            });
          }
          // wait until the agent host no longer has it (a delete of a chat that is still live is refused); a session slower to end
          // than that is said: it has ended or is ending, and Delete again goes through
          const until = Date.now() + RemoteServer.END_WAIT_MS;
          const stillLive = async () =>
            !!(await this.#liveByKey(key)) || (op === 'delete' && await ctx.host.aibOwns(provider, sessionId).catch(() => false));
          while ((await stillLive()) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
          if (op === 'delete' && (await stillLive())) {
            this.host.saved.invalidate();
            log(liveId, 'session ending, not deleted yet');
            return this.json(409, {
              error: 'Its session is ending on your PC. It was not deleted yet: delete it again in a moment.',
              code: 'ending',
            });
          }
        }
        const [status, answer] = await mark(op);
        if (status !== 200) {
          const a = answer as Record<string, unknown>;
          plog.error('%s', `A phone's ${op} was refused (${status}): ${String(a.error ?? '').slice(0, 400)}`);
          log(liveId || key, `refused: ${String(a.code ?? status)}`);
          return this.json(status, {
            error: live && end
              ? `Its session has ended, but the chat could not be ${
                op === 'delete' ? 'deleted' : 'archived'
              }. Try again, or do it on your PC.`
              : `The chat could not be ${op === 'delete' ? 'deleted' : 'archived'}. Try again, or do it on your PC.`,
            code: String(a.code ?? 'failed'),
          });
        }
        undo.set(key, { op: op as 'archive' | 'delete', at: Date.now(), stamp: stampOf() });
        this.#undoable.set(device.id, undo);
        this.host.saved.invalidate();
        const result = op === 'delete'
          ? (live ? 'session ended, deleted' : 'deleted')
          : !live
          ? 'archived'
          : end
          ? 'session ended, archived'
          : 'archived, kept running';
        log(liveId || key, result);
        return this.json(200, { ok: true });
      }
      default: {
        // unarchive / restore: the Undo of this phone's own archive or delete
        const folders = op === 'restore' ? restoreFolders(ctx.conversations, { action: 'restore', provider, sessionId }) : [];
        const [status, answer] = await conversationAction(aibOf(ctx), { action: op, provider, sessionId });
        if (status !== 200) {
          plog.error(
            '%s',
            `A phone's Undo was refused (${status}): ${String((answer as Record<string, unknown>).error ?? '').slice(0, 400)}`,
          );
          return this.json(status, { error: 'It could not be undone from here. Do it on your PC.', code: 'failed' });
        }
        if (folders.length) await bringBack(ctx.removedProjects, folders, ctx.addedProjects);
        undo.delete(key);
        this.host.saved.invalidate();
        log(key, op === 'restore' ? 'restored (undo)' : 'unarchived (undo)');
        return this.json(200, { ok: true });
      }
    }
  }

  /** The live connection id of a chat by its key (provider:sessionId), when it is running. */
  async #liveByKey(key: string): Promise<string | null> {
    if (!key) return null;
    const listing = await this.host.ctx.host.liveList() as Record<string, unknown>;
    for (const raw of Array.isArray(listing?.connections) ? listing.connections : []) {
      const c = raw as Record<string, unknown>;
      if (c && !c.closed && typeof c.id === 'string' && `${c.provider}:${c.sessionId}` === key) return c.id;
    }
    return null;
  }

  /** Continue this chat: a listed chat that is not running starts again on the PC with its saved agent and settings. */
  async #continue(request: Request): Promise<Response> {
    const body = await this.#body(request);
    const key = typeof body?.key === 'string' ? body.key.slice(0, 400) : '';
    const device = this.#device(request, 'phone.prompt');
    if (device instanceof Response) {
      const known = device.status === 403 && this.host.devices.byToken(request.headers.get(DEVICE_HEADER));
      if (known && device.headers.get('X-AIB-Refused') === 'scope') {
        this.host.audit.write({ device: known.id, name: known.name, action: 'continue', chat: key, result: 'refused: switched off' });
      }
      return device;
    }
    const log = (result: string, chat = key) =>
      this.host.audit.write({ device: device.id, name: device.name, action: 'continue', chat, result });
    if (!body || !key) {
      log('refused: invalid request');
      return this.json(400, { error: 'Invalid request', code: 'invalid' });
    }
    // Only the chat's key: the agent, model, mode, folder and settings are the chat's saved ones, never the phone's.
    if (Object.keys(body).some((k) => !CONTINUE_FIELDS.has(k))) {
      log('refused: settings');
      return this.json(403, {
        error: 'From a phone a chat continues with its saved agent and settings. To change them, continue it in AIB on your PC.',
        code: 'pc_only',
      });
    }
    const running = await this.#liveByKey(key);
    if (running) return this.json(200, { ok: true, id: running, already: true });
    const chat = await this.host.saved.find(this.host.ctx, key);
    if (!chat) {
      log('refused: not_found');
      return this.json(404, { error: 'This chat is no longer in the list on your PC.', code: 'not_found' });
    }
    const result = await continueSaved(this.host.ctx, chat);
    this.host.saved.invalidate();
    if (result.status !== 200) {
      log(`refused: ${result.code}`);
      return this.json(result.status, { error: result.error, code: result.code });
    }
    log('started on the PC', result.id);
    return this.json(200, { ok: true, id: result.id });
  }

  /**
   * The phone showed a live chat's newest events up to `seq`: mark it read on the PC (the same read-state store the PC page writes).
   * Up to the newest event: read now (as the PC does when you look at a chat); an older one: read up to that event's time. Positions
   * only move forward.
   */
  async #read(request: Request): Promise<Response> {
    const body = await this.#body(request);
    const device = this.#device(request, 'phone.read');
    if (device instanceof Response) return device;
    const id = body?.id;
    const seq = Math.trunc(Number(body?.seq));
    if (typeof id !== 'string' || !id || id.length > 100 || !(seq >= 0)) {
      return this.json(400, { error: 'Invalid request', code: 'invalid' });
    }
    const ctx = this.host.ctx;
    const listing = await ctx.host.liveList() as Record<string, unknown>;
    const entry = (Array.isArray(listing?.connections) ? listing.connections as Record<string, unknown>[] : [])
      .find((c) => c && c.id === id && !c.closed);
    if (!entry) return this.json(409, { error: 'This chat is not running on your PC.', code: 'not_live' });
    const provider = typeof entry.provider === 'string' ? entry.provider : '';
    const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId : '';
    if (!provider || !sessionId) return this.json(200, { ok: true, marked: false });
    const key = `${provider}:${sessionId}`;
    const slot = `${device.id} ${key}`;
    const now = Date.now();
    if (now - (this.#readAt.get(slot) ?? 0) < READ_GAP_MS) return this.json(200, { ok: true, marked: false, throttled: true });
    const cursor = Number(entry.cursor) || 0;
    let seenAt = 0;
    if (seq >= cursor) seenAt = now;
    else if (seq > 0) {
      const state = await ctx.host.liveState(id, seq - 1) as Record<string, unknown> | null;
      const event = (Array.isArray(state?.events) ? state!.events as Record<string, unknown>[] : []).find((e) => e && e.seq === seq);
      const time = Number(event?.time);
      if (time > 0) seenAt = Math.min(now, Math.round(time * 1000));
    }
    if (!seenAt) return this.json(200, { ok: true, marked: false });
    this.#readAt.set(slot, now);
    while (this.#readAt.size > 1000) this.#readAt.delete(this.#readAt.keys().next().value!);
    const before = ctx.readState.public().chats[key]?.seenAt ?? 0;
    await ctx.readState.update({ set: { [key]: { seenAt } } });
    const marked = seenAt > before;
    if (marked && now - (this.#readLogged.get(slot) ?? 0) >= READ_AUDIT_MS) {
      this.#readLogged.set(slot, now);
      while (this.#readLogged.size > 1000) this.#readLogged.delete(this.#readLogged.keys().next().value!);
      this.host.audit.write({ device: device.id, name: device.name, action: 'read', chat: id, result: 'marked read on the PC' });
    }
    return this.json(200, { ok: true, marked });
  }

  /** The phone page was hidden (best effort; a phone that stops polling counts as gone after PHONE_TTL_MS anyway). */
  async #left(request: Request): Promise<Response> {
    await drain(request);
    const device = this.#device(request, null);
    if (device instanceof Response) return device;
    this.host.ctx.presence.leavePhone(device.id);
    return this.json(200, { ok: true });
  }

  async #image(request: Request, url: URL): Promise<Response> {
    const device = this.#device(request, 'phone.read', true);
    if (device instanceof Response) return device;
    const id = url.searchParams.get('id') ?? '';
    const seq = Math.trunc(Number(url.searchParams.get('seq')));
    const n = Math.trunc(Number(url.searchParams.get('n') ?? 0));
    if (!id || !(seq > 0) || !(n >= 0)) return this.json(400, { error: 'Invalid request' });
    const state = await this.host.ctx.host.liveState(id, seq - 1) as Record<string, unknown> | null;
    const events = Array.isArray(state?.events) ? state!.events as Record<string, unknown>[] : [];
    const event = events.find((e) => e && e.seq === seq);
    const image = event ? imageOf(event, n) : null;
    if (!image) return this.json(404, { error: 'This picture is no longer kept on the PC.' });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0));
    } catch {
      return this.json(404, { error: 'This picture could not be read.' });
    }
    return new Response(bytes, {
      status: 200,
      headers: { ...securityHeadersRemote(), 'Content-Type': image.mime, 'Content-Security-Policy': "default-src 'none'; sandbox" },
    });
  }
}
