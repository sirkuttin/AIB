/**
 * The web server's full route table: every (method, path, scope) the web server answers, and its kind
 * ('get', 'body', 'bare', 'own-gate'; 'monitor' for the transcript viewer's routes). work/deno/web_server_test.ts
 * checks this list equals the frozen list, so a route cannot be added or dropped unnoticed.
 */
import { RouteTable } from './security.ts';

export type RouteKind = 'get' | 'body' | 'bare' | 'own-gate' | 'monitor';

/**
 * Routes added after the frozen route list was recorded: the ONLY allowed difference from it. The test
 * (web_server_test.ts) compares ROUTE_LIST minus these with the frozen list, and checks this list stays exactly this.
 *   POST /api/live/agents/install/uninstall   remove AIB's own install of an agent (installer.ts Installer.uninstall)
 *   GET  /api/live/terminal                   the chat terminal's WebSocket (terminal_routes.ts)
 *   GET  /api/live/terminal/list              running chat terminals
 *   POST /api/live/terminal/end               end a chat's terminal
 *   POST /api/live/view-prefs                 save the page's view and appearance preferences (state/view_prefs.ts)
 *   POST /api/live/agent-options              the model / mode / effort lists a new chat can offer (state/agent_options.ts)
 *   POST /api/live/tool-servers               Settings > Tool servers: a project's servers and tools {op: view|set, path, ...} (toolservers/*)
 *   POST /api/live/model-servers/check        ask a model server (saved id, or typed url) for its models: reachable, models, error
 *   GET  /api/live/model-servers              the Model servers list with each one's health: reachable, models, API kinds, down
 *   POST /api/live/desktop/notify             the desktop app shows a notification natively (desktop/notify.ts)
 *   GET  /api/live/update/notes               the release notes to show once after an update ("What's new in AIB <version>")
 *   POST /api/live/update/notes               the page showed them: not offered again
 *   POST /api/live/project-remove             "Delete project…": remove a project from AIB, optionally its folder (project_routes.ts)
 *   POST /api/live/project-add                add projects to AIB (the New project dialog; project_routes.ts)
 *   GET  /api/live/files/list                 the Files view: one folder of a chat's folder (files_routes.ts)
 *   GET  /api/live/files/search               the Files view: file names matching a filter
 *   GET  /api/live/files/read                 the Files view: one file, read only
 *   GET  /api/live/files/outside              the Files view: one file outside the chat's folder that the chat named
 *   POST /api/live/files/exclude              the Files view: "Git exclude" on a row (a local-only path) and its Undo
 *   GET  /api/live/review                     aib-shared's size against its budget, the Move to Review preview (plan=1) and its moves (review_routes.ts)
 *   POST /api/live/review                     Move to Review, Undo, the budget {op: move|undo|budget}

 *   GET  /api/live/wsl/status                 WSL projects: the distros, their state lines, the URLs waiting to be opened (wsl_routes.ts)
 *   GET  /api/live/wsl/dirs                   WSL projects: the folder browser of New / Add project
 *   GET  /api/live/wsl/agents                 WSL projects: which agents a distro has (the agent picker)
 *   GET  /api/live/wsl/agents/install         WSL projects: AIB's own install of an agent in a distro (the job's state)
 *   POST /api/live/wsl/agents/install         WSL projects: "Install in Ubuntu" / "Update in Ubuntu"
 *   POST /api/live/wsl/agents/install/cancel  WSL projects: Cancel that install
 *   POST /api/live/wsl/agents/enabled         AIB Linking (WSL): a distro's own On/Off switch of an agent
 *   POST /api/live/wsl/agents/uninstall       AIB Linking (WSL): remove AIB's own install of an agent in a distro
 *   GET  /api/live/wsl/prereqs                AIB Linking (WSL): what a distro has for AIB's agents (Node.js, npm, git, curl)
 *   POST /api/live/wsl/reconnect              WSL projects: Reconnect on a stopped distro
 *   POST /api/live/wsl/open-url               WSL projects: the answer to "<distro> wants to open <url>"
 *   POST /api/live/docs/open                  local docs: the page opens a doc (docs_routes.ts)
 *   GET  /api/live/docs/list                  local docs: the docs of a chat's project folder (Files, Ctrl+K, chips, picker)
 *   GET  /api/live/docs/info                  local docs: rev, skipped file edits, history of an open doc
 *   GET  /api/live/docs/socket                local docs: the editor's WebSocket
 *   POST /api/live/docs/tool                  local docs: an agent's doc_* tool (agent key)
 *   POST /api/live/docs/comment/send          local docs: "Send to agent" queues a comment thread to the doc's chat
 *   GET  /api/live/docs/built                 local docs: "Built from <doc › page>": has the page changed since?
 *   GET  /api/live/docs/shown                 local docs: the artifacts built from a doc (its "Shown in N artifacts" chip)
 *   GET  /api/live/docs/became                local docs: an artifact that became a doc (Edit): the doc's text now, Undo or not
 *   POST /api/live/docs/from-artifact         local docs: Edit on a Markdown artifact makes it a doc
 *   POST /api/live/docs/from-artifact/undo    local docs: Undo of Edit while nobody changed the doc
 *   POST /api/live/docs/link                  local docs: link a doc to the chat the user picked
 *   POST /api/live/docs/page                  local docs: the user's page operations (add, rename, move, duplicate, delete)
 *   POST /api/live/docs/page/request          local docs: the user answers an agent's page delete request (delete / keep)
 *   POST /api/live/docs/claim/release         local docs: "Stop and keep the text" on blocks an agent is rewriting
 *   POST /api/live/docs/notes/dismiss         local docs: dismiss a refused-edit note
 *   POST /api/live/docs/edit                  local docs: the user's block operations through the server (chart from a table...)
 *   POST /api/live/docs/comment               local docs: the user's comments (add, reply, resolve, reopen)
 *   GET  /api/live/docs/history               local docs: the versions with authors and the pages each changed
 *   GET  /api/live/docs/history/version       local docs: one version's pages, to show and compare
 *   POST /api/live/docs/history/restore       local docs: restore the whole doc or one page
 *   POST /api/live/docs/export                local docs: Markdown to the Downloads folder
 *   POST /api/live/docs/duplicate             local docs: "Duplicate doc" (every page, a new doc in the same project)
 *   POST /api/live/docs/trash                 local docs: "Move doc to trash" (history kept)
 *   POST /api/live/docs/reveal                local docs: "Show in folder" for a Markdown export in Downloads
 *   GET  /api/live/devices                    Settings > Remote control: phone access, Tailscale checks, paired phones, pairing (devices_routes.ts)
 *   POST /api/live/devices/access             Settings > Remote control: the Phone access switch
 *   POST /api/live/devices/check              Settings > Remote control: Check again (reads Tailscale once more)
 *   POST /api/live/devices/pair               Settings > Remote control: Add a phone (a one-time code, QR and six words)
 *   POST /api/live/devices/pair/cancel        Settings > Remote control: Cancel on the pairing code
 *   POST /api/live/devices/approve            Settings > Remote control: Approve a phone that claimed the code
 *   POST /api/live/devices/reject             Settings > Remote control: Reject it
 *   POST /api/live/devices/remove             Settings > Remote control: Remove one phone
 *   POST /api/live/devices/remove-all         Settings > Remote control: Remove all phones
 *   POST /api/live/devices/scopes             Settings > Remote control: a paired phone's switches (Answer, Send, Approve once, Push)
 *   POST /api/live/devices/kind               Settings > Devices: a paired device's Phone / Computer {id, kind}
 *   GET  /api/live/devices/activity           Settings > Remote control: Phone activity
 *   POST /api/live/devices/prefs              Settings > Remote control: a phone's Silent reminders {id, remind} or {id, offlineCache}
 *   POST /api/live/devices/tailscale/refresh  Settings > Remote control: re-read Tailscale (3 s while a step waits, 30 s otherwise)
 *   POST /api/live/devices/tailscale/run      Settings > Remote control: a setup button {action, replace?, confirm?} (202 + job)
 *   GET  /api/live/devices/tailscale/job      Settings > Remote control: the running or last setup job
 *   POST /api/live/devices/tailscale/cancel   Settings > Remote control: Cancel on a setup job
 *   GET  /api/live/pcsync                     Settings > Sync: this PC's sync state, the pairing, the paired PCs (pcsync_routes.ts)
 *   GET  /api/live/pcsync/marks               the sidebar sync marks: the paired PCs' project file states, no Tailscale read
 *   GET  /api/live/pcsync/devices             Settings > Sync: your other Tailscale devices to join from
 *   POST /api/live/pcsync/on                  Settings > Sync: turn sync on or off on this PC {on}
 *   POST /api/live/pcsync/start               Settings > Sync: Start a sync chain (six words)
 *   POST /api/live/pcsync/cancel              Settings > Sync: Cancel the open code or a join
 *   POST /api/live/pcsync/approve             Settings > Sync: Approve the PC that claimed the code {claim}
 *   POST /api/live/pcsync/reject              Settings > Sync: Reject it {claim}
 *   POST /api/live/pcsync/join                Settings > Sync: Join a sync chain {host, code}
 *   POST /api/live/pcsync/share               Settings > Sync: Share sync on Tailscale (https 8444)
 *   POST /api/live/pcsync/remove              Settings > Sync: Remove a paired PC {id}
 *   POST /api/live/pcsync/projects/link       Settings > Sync: Link to… by hand {peer, mine, theirs} (offer ids)
 *   POST /api/live/pcsync/projects/confirm    Settings > Sync: say yes to a link the other PC proposed {sync}
 *   POST /api/live/pcsync/projects/unlink     Settings > Sync: Unlink a project on both PCs {sync}
 *   POST /api/live/pcsync/projects/switch     Settings > Sync: a project's Docs or aib-shared switch {sync, which, on}
 *   POST /api/live/pcsync/projects/files      Settings > Sync: a paused batch of deletes: Allow or Keep files {sync, action}
 *   POST /api/live/pcsync/projects/conflict   Files: a sync conflict copy: Keep this or Keep other {sync, path, action: this|other}
 *   POST /api/live/pcsync/projects/bin        Settings > Sync: the recent entries of a project's sync bin {sync}
 *   POST /api/live/pcsync/projects/restore    Settings > Sync: put a bin entry back {sync, entry, which?}
 *   POST /api/live/presence                   the page: window focus, time since the last input, open chats, per window (attention/presence.ts K2)
 *   POST /api/live/desktop/windows            open / pop out / route to / focus / close an AIB window (windows_route.ts K3; page only)
 *   POST /api/live/artifacts/archive          archive / unarchive artifacts (the page, or an agent for its own chat's: agent key)
 *   POST /api/live/artifacts/delete           Delete: to Recently deleted, the source file into the artifact's bin (page only)
 *   POST /api/live/artifacts/undelete         Restore from Recently deleted, the file back where it was (page only)
 *   POST /api/live/artifacts/purge            "Delete now": remove a deleted artifact for good (page only)
 *   GET  /api/live/artifacts/states           live / archived / deleted / gone per id (link labels in chat messages)
 *   GET  /api/live/project/artifacts          the project's artifacts: every chat's, newest first, each tagged with its chat (right panel)
 *   GET  /api/live/artifacts/by-source        the artifact published from a file (a path link in a reply opens it), any chat's
 *   POST /api/live/steer                      send now while the agent works (steer-on-send; Connection.steer)
 *   POST /api/live/tool-stop                  Stop on a "Still running in the background" row (Connection.stopBackgroundTool)
 *   POST /api/live/chat-name                  rename one chat (or clear its name): per key, so a phone's rename of another chat stays
 *   POST /api/live/page-session               the page trades a one-time launch key for a page session (kept in its memory)
 *                                             (page_access.ts); bootstrap gives the token only to the key or a session
 *   GET  /api/live/idle                       which chats are working, without the token (`aib deploy` waits for idle with it)
 *   GET  /api/live/inbox                      the server-built inbox: rows, count, phases (attention/inbox.ts; Inbox v3.1)
 *   POST /api/live/inbox/act                  an inbox row's action that only the server can do: continue, snooze, wake
 * The phone port's own routes (remote/server.ts REMOTE_ROUTES) are not in this table: the page port never answers them.
 */
export const DENO_ONLY: readonly [string, string, string, RouteKind][] = [
  ['GET', '/api/live/stored', 'read', 'get'], // a chat ended in AIB: its history from AIB's own store (history/stored_chats.ts)
  ['GET', '/api/live/project/changes', 'read', 'get'], // the project right panel's Changes: main plus the active worktrees, one read
  ['GET', '/api/live/project/changes/file', 'read', 'get'], // one file's diff of main or of a worktree section (by record id)
  ['GET', '/api/live/project/artifacts', 'artifacts.read', 'get'], // the project right panel's Artifacts: every chat's, tagged
  ['GET', '/api/live/events', 'read', 'get'], // history loading: one page of a chat's events (event_pages.ts)
  ['GET', '/api/live/event', 'read', 'get'], // one event whole (a clipped tool output's full text)
  ['POST', '/api/live/allow/answer', 'write', 'body'], // allow rules: page session only (server/allow; no MCP tool, no phone route)
  ['POST', '/api/live/allow/rules', 'write', 'body'],
  ['POST', '/api/live/allow/remove', 'write', 'body'],
  ['POST', '/api/live/allow/restore', 'write', 'body'],
  ['POST', '/api/live/allow/review', 'write', 'body'],
  ['POST', '/api/live/allow/enable', 'write', 'body'],
  ['POST', '/api/live/allow/builtin', 'write', 'body'],
  ['POST', '/api/live/swarm/tool', 'worktree.tool', 'own-gate'], // swarm phase 1: a main chat's helper tools (its key)
  ['POST', '/api/live/swarm/undo', 'write', 'body'], // the merge line's Undo (page only)
  ['POST', '/api/live/swarm/merge-again', 'write', 'body'],
  ['POST', '/api/live/swarm/work', 'write', 'body'], // the Land / Diff / Discard icons of a not-landed or stopped Activity row (page only)
  ['POST', '/api/live/swarm/list', 'write', 'body'], // Add to chat list / Move to Activity list (page only)
  ['POST', '/api/live/swarm/fork', 'write', 'body'], // Fork this session (page only)
  ['GET', '/api/live/swarm', 'read', 'get'],
  ['POST', '/api/live/agents/install/uninstall', 'write', 'body'],
  ['GET', '/api/live/terminal', 'write', 'get'],
  ['GET', '/api/live/terminal/list', 'read', 'get'],
  ['POST', '/api/live/terminal/end', 'write', 'body'],
  ['POST', '/api/live/view-prefs', 'write', 'body'],
  ['POST', '/api/live/agent-options', 'write', 'body'],
  ['POST', '/api/live/tool-servers', 'write', 'body'],
  ['POST', '/api/live/model-servers/check', 'write', 'body'], // asks a model server for its models (GET <address>/v1/models)
  ['GET', '/api/live/model-servers', 'read', 'get'], // the Model servers list with each server's health (cached 30 s)
  ['POST', '/api/live/desktop/notify', 'write', 'body'],
  ['GET', '/api/live/update/notes', 'read', 'get'],
  ['POST', '/api/live/update/notes', 'write', 'body'],
  ['POST', '/api/live/project-remove', 'write', 'body'],
  ['POST', '/api/live/project-add', 'write', 'body'],
  ['POST', '/api/live/cleanup/all', 'write', 'body'], // "Remove AIB's data from my repos" (Settings; an uninstaller's call)
  ['GET', '/api/live/folders/gone', 'read', 'get'], // folders that no longer exist (folder_presence.ts)
  ['GET', '/api/live/files/list', 'read', 'get'],
  ['GET', '/api/live/files/search', 'read', 'get'],
  ['GET', '/api/live/files/read', 'read', 'get'],
  ['GET', '/api/live/files/outside', 'read', 'get'],
  ['POST', '/api/live/files/exclude', 'write', 'body'],
  ['GET', '/api/live/review', 'read', 'get'], // the Review store and the aib-shared budget (review_routes.ts)
  ['POST', '/api/live/review', 'write', 'body'],

  ['POST', '/api/live/files/open', 'write', 'body'], // the file editor (live_files_routes.ts): page session only
  ['POST', '/api/live/files/save', 'write', 'body'],
  ['POST', '/api/live/files/close', 'write', 'body'],
  ['GET', '/api/live/files/compare', 'read', 'get'],
  ['GET', '/api/live/files/socket', 'write', 'get'],
  ['GET', '/api/live/wsl/status', 'read', 'get'], // WSL projects (wsl_routes.ts)
  ['GET', '/api/live/wsl/dirs', 'read', 'get'],
  ['GET', '/api/live/wsl/agents', 'read', 'get'],
  ['GET', '/api/live/wsl/agents/install', 'read', 'get'],
  ['POST', '/api/live/wsl/agents/install', 'write', 'body'],
  ['POST', '/api/live/wsl/agents/install/cancel', 'write', 'body'],
  ['POST', '/api/live/wsl/agents/enabled', 'write', 'body'],
  ['POST', '/api/live/wsl/agents/uninstall', 'write', 'body'],
  ['GET', '/api/live/wsl/prereqs', 'read', 'get'],
  ['POST', '/api/live/wsl/reconnect', 'write', 'body'],
  ['POST', '/api/live/wsl/open-url', 'write', 'body'],
  ['POST', '/api/live/docs/open', 'write', 'body'],
  ['GET', '/api/live/docs/list', 'read', 'get'],
  ['GET', '/api/live/docs/info', 'read', 'get'],
  ['GET', '/api/live/docs/built', 'read', 'get'],
  ['GET', '/api/live/docs/became', 'read', 'get'],
  ['POST', '/api/live/docs/from-artifact', 'write', 'body'],
  ['POST', '/api/live/docs/from-artifact/undo', 'write', 'body'],
  ['GET', '/api/live/docs/shown', 'read', 'get'],
  ['GET', '/api/live/docs/socket', 'write', 'get'],
  ['POST', '/api/live/docs/tool', 'artifacts.tool', 'own-gate'],
  ['POST', '/api/live/docs/comment/send', 'write', 'body'],
  ['POST', '/api/live/docs/link', 'write', 'body'],
  ['POST', '/api/live/docs/page', 'write', 'body'],
  ['POST', '/api/live/docs/page/request', 'write', 'body'],
  ['POST', '/api/live/docs/claim/release', 'write', 'body'],
  ['POST', '/api/live/docs/notes/dismiss', 'write', 'body'],
  ['POST', '/api/live/docs/edit', 'write', 'body'],
  ['POST', '/api/live/docs/comment', 'write', 'body'],
  ['GET', '/api/live/docs/history', 'read', 'get'],
  ['GET', '/api/live/docs/history/version', 'read', 'get'],
  ['POST', '/api/live/docs/history/restore', 'write', 'body'],
  ['POST', '/api/live/docs/export', 'write', 'body'],
  ['POST', '/api/live/docs/duplicate', 'write', 'body'],
  ['POST', '/api/live/docs/trash', 'write', 'body'],
  ['POST', '/api/live/docs/reveal', 'write', 'body'],
  ['GET', '/api/live/devices', 'read', 'get'],
  ['POST', '/api/live/devices/access', 'write', 'body'],
  ['POST', '/api/live/devices/check', 'write', 'body'],
  ['POST', '/api/live/devices/pair', 'write', 'body'],
  ['POST', '/api/live/devices/pair/cancel', 'write', 'body'],
  ['POST', '/api/live/devices/approve', 'write', 'body'],
  ['POST', '/api/live/devices/reject', 'write', 'body'],
  ['POST', '/api/live/devices/remove', 'write', 'body'],
  ['POST', '/api/live/devices/remove-all', 'write', 'body'],
  ['POST', '/api/live/devices/scopes', 'write', 'body'],
  ['POST', '/api/live/devices/kind', 'write', 'body'],
  ['GET', '/api/live/devices/activity', 'read', 'get'],
  ['POST', '/api/live/devices/prefs', 'write', 'body'],
  ['POST', '/api/live/devices/tailscale/refresh', 'write', 'body'],
  ['POST', '/api/live/devices/tailscale/run', 'write', 'body'],
  ['GET', '/api/live/devices/tailscale/job', 'write', 'get'],
  ['POST', '/api/live/devices/tailscale/cancel', 'write', 'body'],
  ['GET', '/api/live/pcsync', 'read', 'get'],
  ['GET', '/api/live/pcsync/marks', 'read', 'get'],
  ['GET', '/api/live/pcsync/devices', 'read', 'get'],
  ['POST', '/api/live/pcsync/on', 'write', 'body'],
  ['POST', '/api/live/pcsync/start', 'write', 'body'],
  ['POST', '/api/live/pcsync/cancel', 'write', 'body'],
  ['POST', '/api/live/pcsync/approve', 'write', 'body'],
  ['POST', '/api/live/pcsync/reject', 'write', 'body'],
  ['POST', '/api/live/pcsync/join', 'write', 'body'],
  ['POST', '/api/live/pcsync/share', 'write', 'body'],
  ['POST', '/api/live/pcsync/remove', 'write', 'body'],
  ['POST', '/api/live/pcsync/projects/link', 'write', 'body'],
  ['POST', '/api/live/pcsync/projects/confirm', 'write', 'body'],
  ['POST', '/api/live/pcsync/projects/unlink', 'write', 'body'],
  ['POST', '/api/live/pcsync/projects/switch', 'write', 'body'],
  ['POST', '/api/live/pcsync/projects/files', 'write', 'body'],
  ['POST', '/api/live/pcsync/projects/conflict', 'write', 'body'],
  ['POST', '/api/live/pcsync/projects/bin', 'write', 'body'],
  ['POST', '/api/live/pcsync/projects/restore', 'write', 'body'],
  ['POST', '/api/live/presence', 'write', 'body'],
  ['POST', '/api/live/desktop/windows', 'write', 'body'], // multi-window K3: page token only, 2 KB, 10 per 10 s
  ['POST', '/api/live/artifacts/archive', 'artifacts.tool', 'own-gate'],
  ['POST', '/api/live/artifacts/delete', 'artifacts.write', 'own-gate'],
  ['POST', '/api/live/artifacts/undelete', 'artifacts.write', 'own-gate'],
  ['POST', '/api/live/artifacts/purge', 'artifacts.write', 'own-gate'],
  ['GET', '/api/live/artifacts/states', 'artifacts.read', 'get'],
  ['GET', '/api/live/artifacts/by-source', 'artifacts.read', 'get'],
  ['POST', '/api/live/steer', 'write', 'body'],
  ['POST', '/api/live/tool-stop', 'write', 'body'],
  ['POST', '/api/live/schedule', 'write', 'body'], // Send later: the message waits for a time, then joins the queue (Connection.scheduleAdd)
  ['POST', '/api/live/schedule-edit', 'write', 'body'],
  ['POST', '/api/live/schedule-cancel', 'write', 'body'],
  ['POST', '/api/live/schedule-send-now', 'write', 'body'],
  ['POST', '/api/live/chat-name', 'write', 'body'],
  ['POST', '/api/live/page-session', 'pair', 'body'], // the launch key for a page session (page_access.ts)
  ['GET', '/api/live/idle', 'bootstrap', 'get'], // working / waiting chats for `aib deploy`, no token
  ['GET', '/api/live/inbox', 'read', 'get'], // the server-built inbox (Inbox v3.1)
  ['POST', '/api/live/inbox/act', 'write', 'body'], // continue / snooze / wake an inbox row
];

export const ROUTE_LIST: readonly [string, string, string, RouteKind][] = [
  ['GET', '/', 'static', 'monitor'],
  ['GET', '/api/agents', 'read', 'monitor'],
  ['GET', '/api/command', 'read', 'monitor'],
  ['GET', '/api/commands', 'read', 'monitor'],
  ['GET', '/api/live/agents/install', 'write', 'get'],
  ['GET', '/api/live/agents/signin', 'write', 'get'],
  ['GET', '/api/live/artifacts', 'artifacts.tool', 'get'],
  ['GET', '/api/live/artifacts/diff', 'artifacts.read', 'get'],
  ['GET', '/api/live/artifacts/item', 'artifacts.read', 'get'],
  ['GET', '/api/live/artifacts/source', 'artifacts.read', 'get'],
  ['GET', '/api/live/bootstrap', 'bootstrap', 'get'],
  ['GET', '/api/live/branch', 'read', 'get'],
  ['GET', '/api/live/changes', 'read', 'get'],
  ['GET', '/api/live/changes/file', 'read', 'get'],
  ['GET', '/api/live/project/artifacts', 'artifacts.read', 'get'], // the project's artifacts: every chat's, tagged with its chat (right panel)
  ['GET', '/api/live/project/changes', 'read', 'get'], // the project's Changes: main plus its active worktrees (right panel)
  ['GET', '/api/live/project/changes/file', 'read', 'get'], // one file of a worktree section, by record id
  ['GET', '/api/live/conversation-state', 'read', 'get'],
  ['GET', '/api/live/editors', 'read', 'get'],
  ['GET', '/api/live/folders/check', 'read', 'get'],
  ['GET', '/api/live/folders/kinds', 'read', 'get'],
  ['GET', '/api/live/folders/start', 'read', 'get'],
  ['GET', '/api/live/list', 'read', 'get'],
  ['GET', '/api/live/ownership', 'read', 'get'],
  ['GET', '/api/live/project-prefs', 'read', 'get'],
  ['GET', '/api/live/prompts', 'read', 'get'],
  ['GET', '/api/live/read-state', 'read', 'get'],
  ['GET', '/api/live/settings', 'read', 'get'],
  ['GET', '/api/live/state', 'read', 'get'],
  ['GET', '/api/live/update', 'read', 'get'],
  ['GET', '/api/live/worktree', 'read', 'get'],
  ['GET', '/api/live/worktree/clash', 'read', 'get'],
  ['GET', '/api/sessions', 'read', 'monitor'],
  ['GET', '/api/transcript', 'read', 'monitor'],
  ['GET', '/api/transcript/image', 'image', 'monitor'],
  ['POST', '/api/live/agents/install', 'write', 'body'],
  ['POST', '/api/live/agents/install/cancel', 'write', 'body'],
  ['POST', '/api/live/agents/signin', 'write', 'body'],
  ['POST', '/api/live/agents/signin/cancel', 'write', 'body'],
  ['POST', '/api/live/agents/signin/check', 'write', 'body'],
  ['POST', '/api/live/artifacts/pin', 'artifacts.write', 'own-gate'],
  ['POST', '/api/live/artifacts/preview', 'artifacts.write', 'own-gate'],
  ['POST', '/api/live/artifacts/publish', 'artifacts.tool', 'own-gate'],
  ['POST', '/api/live/artifacts/restore', 'artifacts.write', 'own-gate'],
  ['POST', '/api/live/authenticate', 'write', 'body'],
  ['POST', '/api/live/cancel', 'write', 'body'],
  ['POST', '/api/live/cancel-pending', 'write', 'body'],
  ['POST', '/api/live/config', 'write', 'body'],
  ['POST', '/api/live/connect', 'write', 'body'],
  ['POST', '/api/live/conversation-state', 'write', 'body'],
  ['POST', '/api/live/disconnect', 'write', 'body'],
  ['POST', '/api/live/discover', 'write', 'body'],
  ['POST', '/api/live/dismiss-unknown', 'write', 'body'],
  ['POST', '/api/live/elicitation', 'write', 'body'],
  ['POST', '/api/live/folders/create', 'write', 'body'],
  ['POST', '/api/live/folders/pick', 'write', 'body'],
  ['POST', '/api/live/folders/remember', 'write', 'body'],
  ['POST', '/api/live/forget', 'write', 'body'],
  ['POST', '/api/live/mode', 'write', 'body'],
  ['POST', '/api/live/open', 'write', 'body'],
  ['POST', '/api/live/permission', 'write', 'body'],
  ['POST', '/api/live/project-prefs', 'write', 'body'],
  ['POST', '/api/live/prompt', 'write', 'body'],
  ['POST', '/api/live/queue', 'write', 'body'],
  ['POST', '/api/live/queue-edit', 'write', 'body'],
  ['POST', '/api/live/queue-move', 'write', 'body'],
  ['POST', '/api/live/queue-remove', 'write', 'body'],
  ['POST', '/api/live/queue-resume', 'write', 'body'],
  ['POST', '/api/live/queue-send-now', 'write', 'body'],
  ['POST', '/api/live/read-state', 'write', 'body'],
  ['POST', '/api/live/session-op', 'write', 'body'],
  ['POST', '/api/live/settings', 'write', 'body'],
  ['POST', '/api/live/shutdown', 'shutdown', 'bare'],
  ['POST', '/api/live/update/check', 'write', 'body'],
  ['POST', '/api/live/update/install', 'write', 'body'],
  ['POST', '/api/live/worktree-archive', 'write', 'body'],
  ['POST', '/api/live/worktree/clash', 'write', 'body'],
  ['POST', '/api/live/worktree/merge', 'write', 'body'],
  ['POST', '/api/live/worktree/tool', 'worktree.tool', 'own-gate'],
  ...DENO_ONLY,
];

export const ROUTES = new RouteTable();
for (const [method, path, scope] of ROUTE_LIST) ROUTES.add(method, path, scope);

const KINDS = new Map(ROUTE_LIST.map(([method, path, , kind]) => [`${method} ${path}`, kind]));

export function routeKind(method: string, path: string): RouteKind | null {
  return KINDS.get(`${method === 'HEAD' ? 'GET' : method} ${path}`) ?? null;
}
