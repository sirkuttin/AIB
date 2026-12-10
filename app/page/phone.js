'use strict';
/* The phone page (phone.html), served only on the phone port (server/remote/server.ts) through Tailscale Serve.
   Owner-approved layout (phone prototypes round 3, aib-phone-prototypes.html):
   Home: ONE plain list of chat cards, newest change of state first (starts working, asks, finishes, you send; cards do not move for
   every step). No sections, no main chat. A card: title, unread dot, time, the project (its colour mark from the PC), agent, state
   in the PC's words (Working, Needs you, Your turn, Ready), and the last line. Chats that are not running are in the
   same list by time, drawn lighter. "All projects ▾" filters by project (no grouping), remembered on this phone.
   Inbox (inbox prototype v3): an envelope at the top right of home, next to the project picker, with the count of chats that need
   you in every project (needs-you colour), or a teal dot when only "To review" chats wait. A tap switches between the chat list and
   the inbox: the server-built rows (home.inbox, Inbox v3.1: the same rows as the PC's inbox), "Needs you" then "To review", with
   no grouping by project. The PC's card: line 1 the request, line 2 chat · project, the
   wait time, ONE action row (Allow once / Deny / Reply; a risky command Review first; To review Reply / ×). Once-only options only.
   A chat: one agent. Its subagents are a "Subagents · N" card in the stream (title and state only) with a shortcut under the
   title. Approvals and questions are cards IN the stream ("Needs you · approval / question"), never a sheet over the chat: a card
   is open when it is the newest thing in the chat, closed (tap to open) once newer activity follows it, and open when a
   notification brought you to it. After you act, the card is a one-line record ("You allowed once from this phone: …"). While a
   waiting card is scrolled out of view, a "Needs you · Show ↑" bar sits above the message box. The bottom: what waits to be sent
   (Edit, Remove, Send now; Resume after Stop), the message box with Send, and Stop (■) while the agent works.
   History: a chat opens with its newest page by size (never starting inside a reply); "Load earlier messages" at the top (and
   scrolling near the top) puts the page before it in front, keeping your place; polls drop only older whole turns. A finished step
   in an open fold has Show output (its output whole, from the PC).
   Each control shows only when this phone's switch for it is on (Settings → Remote control on the PC); the server checks the same
   switches. While the PC can't be reached, nothing can be sent or answered. The layout is chosen by the server (remote bootstrap
   says layout 'phone'), never by the window width.
   The device token lives in IndexedDB on this origin and goes in the X-AIB-Device header; images load by the HttpOnly cookie.
   Polls every 4 s (home) or 3 s (a chat) while the page is visible, and stops while it is hidden. A poll's draw changes only what
   changed on screen (patch, keyed rows): it never resets the scroll position, a selection, an open fold, the focus or a draft.
   Phase C: a service worker (/sw.js, pwa/sw.js) keeps the page's own files, so the page still opens when AIB is closed; it then
   says "Reconnecting…" for about 20 s (the keeper starts a crashed AIB again in 5 s), then that AIB is closed on the PC (Tailscale
   Serve answers 502) or that the PC can't be reached (no answer at all), with Try again. It never claims the chats still run.
   Notifications: the Finish setup screen (after pairing, and from home) turns them on with a tap (a phone only asks from a tap);
   on an iPhone it first says to add the page to the Home Screen (iPhone sends pushes only to Home Screen apps). The page subscribes
   again each time it opens. A tap on a push opens the chat at its waiting card, open (#chat=<id>&sheet=1, or a message from the
   worker).
   Phase D: artifacts. A chat's artifacts (the artifact events, finished studio_artifact calls, studio-artifact:// links and links
   to the artifact origin in replies) show as cards; a tap asks the PC for a short-lived link on the phone's artifact origin
   (https://<name>:8443) and shows it full screen with Close: pages, SVG, Markdown and CSV tables in a sandboxed frame (never
   same-origin), pictures as pictures, text in a sandboxed frame. A PDF, or any artifact while that origin is not set up, says
   "Open on your PC".
   Ready = not running (owner decisions 3b, 4): such a chat opens read only with its saved messages and Continue this chat (only when this
   phone may send), which starts it again on the PC with its saved agent and settings; a chat another app has open is refused with
   the reason. A chat whose newest messages are on screen (page visible, scrolled to the end) is marked read on the PC, at most
   every READ_MS.
   Presence (server/attention/presence.ts): the polls tell the PC this phone is in hand and which chat it shows; when the page is
   hidden it says so (POST /api/remote/left). While it is in hand the PC sends no push: news about the chat on screen just shows
   there, and news about another chat comes with the next poll's answer (`notices`). Inside a chat it shows as a banner under the
   header ("A chat needs you" / "Chat finished"; tap: open that chat; × closes it; "Chat finished" goes by itself after
   BANNER_TURN_MS). Never on the chat list: each card's state already says it (owner, prototypes round 2).
   Part 2 (prototypes round 4): "+ New chat" (Start new chats switch, a child of Send): project -> agent (one that cannot start is
   greyed with its reason) -> model -> mode (every mode, no warning) -> first message; the picks are for that chat only; the first
   message goes once the chat is ready, and is held (text kept in the box, error shown) when the mode could not be set. A card menu
   (⋯ or a long press / right-click): View artifacts, Mark as read / unread (running chats), Mark handled (your turn), Rename,
   Archive (Keep running / End its session: ending needs Send), Delete (confirmation; a running chat needs Send), Undo on the toast.
   A chat's Artifacts page (▤ in the header with a count, read when the chat opens; never on home polls) and a version menu in the
   viewer (v3 ▾, "vN is available · Switch"). Theme: the PC's theme in this phone's light or dark (themes.js phoneTheme), or this
   phone's own pick (⋯ at the top of the list → Theme, localStorage). Install AIB: our button from beforeinstallprompt (Finish
   setup and the ⋯ menu; never a banner), the Share steps on an iPhone, Firefox's menu steps, hidden once installed.
   Attachments: 📎 left of the message box (a chat and New chat) opens Take photo / Choose photos / Choose files; the picks show as
   chips (a thumbnail for pictures, ×), and go with the message by the same routes (prompt, steer, queue, New chat's first
   message). The PC composer's limits; a photo over 2000 px on its long edge is scaled and sent as JPEG; the chat says what its
   agent takes (no pictures without image input, text files only without embedded context), and the server checks it all again.
   Saved copies (owner decision Q6, 2026-11-16; cacheMerge): the phone keeps copies of up to 5 chats it opened (the most recently
   active; about 2 MB each, older whole turns go first) in IndexedDB, not encrypted (like the device token), while the PC's "Keep
   saved copies" switch for this phone is on (phone.cache in its scopes; on by default). A chat that opens shows its copy at once,
   then the PC's answer patches in (joining the copy where they meet); Load earlier takes the copy's older pages first, then the
   PC's. While the PC can't be reached a copy still opens (from the chat list, or from the list under "Can't reach <PC>" when the
   page opened offline), read only, with "Showing saved copy from <time>". The copies go on Forget cached chats (⋯ → Saved
   copies), when the PC removes this phone (401) and when the PC turns the switch off.
   Pure helpers (rowsFrom, stateWords, orderHome, reqOpen, elapsed, checkWords' input, offlineView, setupSteps, artifactFrom,
   artifactRef...) are exported for node tests. */
(function (root) {
  const HOME_MS = 4000;
  const CHAT_MS = 3000;
  const PAIR_POLL_MS = 2000;
  const TIMEOUT_MS = 10000;
  const OPTIONS_MS = 30000; // New chat's projects and agents: the PC looks for every agent's program first (seconds when busy)
  const UPLOAD_MS = 180000; // a message with attachments: up to 20 MB on mobile data
  const TAIL = 300; // a delta (and a saved chat's page) asks for at most this many events
  const KEEP = 2000; // events a live chat keeps while new ones come in (older whole turns go; Load earlier brings them back)
  const OLDER_BYTES = 256 * 1024; // one Load earlier page
  const DB = 'aib-phone';
  const READ_MS = 5000; // a chat's read position goes to the PC at most this often
  const COPY_MS = 5000; // a chat's saved copy is written at most this often while it changes
  const RECONNECT_MS = 20000; // "Reconnecting…" this long before saying AIB is closed (the keeper restarts a crashed AIB in 5 s)
  const BANNER_TURN_MS = 10000; // a "Chat finished" banner goes by itself after this; a "Needs you" one stays until tapped or closed

  // ---- pure helpers ---------------------------------------------------------------------------------------------------------
  const str = (v) => (typeof v === 'string' ? v : '');
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

  /* "4 min", "2 h", "3 d" since an ISO time (or ''), for the status words. */
  function elapsed(iso, now) {
    const t = Date.parse(iso || '');
    if (!t) return '';
    const s = Math.max(0, Math.floor(((now || Date.now()) - t) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min';
    if (s < 86400) return Math.floor(s / 3600) + ' h';
    return Math.floor(s / 86400) + ' d';
  }

  /* The status words for a chat card: {text, tone} (tone: need | work | turn | idle | nr). Same words as the PC: Needs you,
     Working, Your turn, Ready (connected or not running). */
  function stateWords(c, now) {
    if (c && c.notRunning) return { text: 'Ready', tone: 'nr' };
    if (c.needs > 0 || c.state === 'needs_you') return { text: 'Needs you', tone: 'need' };
    // the inbox's phase (inbox-rules.js, from the server): a failed turn and a question in the reply need you too; helpers or a
    // background shell still running keep the chat working
    if (c.phase === 'failed') return { text: 'Failed', tone: 'need' };
    if (c.phase === 'asks') return { text: 'Needs you', tone: 'need' };
    // the reply ended but its subagents still run: the PC header's words ("Working · 2 subagents"), never Ready (a chat's answer
    // carries helpersRunning and its subagents; a home card has only the phase)
    const subs =
      Math.max(Number(c.helpersRunning) || 0, Array.isArray(c.helpers) && c.helpers.length ? subsModel(c.helpers).working : 0);
    if (subs) {
      const t = 'Working · ' + subs + (subs === 1 ? ' subagent' : ' subagents');
      return { text: t, tone: 'work', chip: t };
    }
    if (c.state !== 'working' && c.background) return { text: 'Working', tone: 'work' };
    if (c.state === 'working' || c.phase === 'working') {
      const e = c.state === 'working' ? ago(c.busySince, now) : '';
      return { text: 'Working' + (e && e !== 'now' ? ' · ' + e : ''), tone: 'work' };
    }
    if (c.state === 'opening') return { text: 'Starting…', tone: 'idle' };
    if (c.phase ? c.phase === 'your_turn' : c.yourTurn) return { text: 'Your turn', tone: 'turn' };
    return { text: 'Ready', tone: 'idle' };
  }

  /* The short time on a card: "now", "4m", "2h", "3d" since an ISO time, or ''. */
  function ago(iso, now) {
    const t = Date.parse(iso || '');
    if (!t) return '';
    const m = Math.max(0, Math.floor(((now || Date.now()) - t) / 60000));
    if (m < 1) return 'now';
    if (m < 60) return m + 'm';
    if (m < 1440) return Math.floor(m / 60) + 'h';
    return Math.floor(m / 1440) + 'd';
  }

  const HELPER_WORDS = {
    running: 'working',
    in_progress: 'working',
    working: 'working',
    pending: 'waiting',
    needs_you: 'needs you',
    needs_input: 'needs you',
    needs: 'needs you',
    completed: 'done',
    done: 'done',
    finished: 'done',
    failed: 'failed',
    error: 'failed',
    cancelled: 'stopped',
    canceled: 'stopped',
    stopped: 'stopped',
  };
  const helperWord = (state) => HELPER_WORDS[str(state).toLowerCase()] || str(state) || 'unknown';
  /* The colour of a helper's state dot: needs you = need (warning), working = work (accent), done = turn (good), else idle (muted). */
  const helperTone = (state) => {
    const w = helperWord(state);
    return w === 'needs you' ? 'need' : w === 'working' ? 'work' : w === 'done' ? 'turn' : 'idle';
  };

  /* ---- artifacts ---- */
  const ARTIFACT_ID = /^[0-9a-f]{16}$/;
  const ARTIFACT_KINDS = {
    html: 'HTML page',
    svg: 'SVG image',
    md: 'Markdown',
    image: 'Image',
    pdf: 'PDF',
    csv: 'CSV table',
    json: 'JSON',
    text: 'Text',
  };
  const artifactKind = (k) => ARTIFACT_KINDS[k] || 'File';
  /* An artifact summary ({id, title, kind, version}) from an object that names one, or null. */
  function artifactOf(o) {
    o = obj(o);
    const id = str(o.id).toLowerCase();
    if (!ARTIFACT_ID.test(id)) return null;
    return {
      id,
      title: str(o.title).slice(0, 200) || 'Artifact',
      kind: str(o.kind),
      version: Math.max(0, Number(o.version) || 0),
    };
  }
  /* Every piece of text a finished tool call carries its answer in (rawOutput, content, MCP content blocks). */
  function textsOf(v, out, depth) {
    out = out || [];
    if (depth > 6 || v == null) return out;
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => textsOf(x, out, (depth || 0) + 1));
    else if (typeof v === 'object') {
      if (artifactOf(v)) out.push(JSON.stringify(v));
      if (typeof v.text === 'string') out.push(v.text);
      if (v.content !== undefined) textsOf(v.content, out, (depth || 0) + 1);
      if (v.structuredContent !== undefined) out.push(JSON.stringify(v.structuredContent));
    }
    return out;
  }
  /* The artifact a studio_artifact result text names (plain JSON, or JSON after a sentence), or null. */
  function artifactInText(text) {
    const t = String(text || '');
    const a = t.indexOf('{'),
      b = t.lastIndexOf('}');
    for (const part of a >= 0 && b > a ? [t, t.slice(a, b + 1)] : [t]) {
      try {
        const found = artifactOf(JSON.parse(part));
        if (found) return found;
      } catch {
        /* not JSON */
      }
    }
    return null;
  }
  const isArtifactTool = (u) => {
    try {
      return /studio_artifact/i.test(JSON.stringify([u.title, u.toolName, u._meta]).slice(0, 3000));
    } catch {
      return false;
    }
  };
  /* The artifact an event shows: an artifact event (made or new version), or a finished studio_artifact call's answer. `tool`:
     this call was named as a studio_artifact call earlier (updates often carry no title). */
  function artifactFrom(e, tool) {
    e = obj(e);
    const data = obj(e.data);
    if (e.kind === 'artifact') return artifactOf(data.artifact);
    const u = obj(data.update);
    if (u.sessionUpdate !== 'tool_call' && u.sessionUpdate !== 'tool_call_update') return null;
    if (u.status !== 'completed' || !(tool || isArtifactTool(u))) return null;
    for (const t of textsOf([u.rawOutput, u.content])) {
      const found = artifactInText(t);
      if (found) return found;
    }
    return null;
  }
  /* {id, version} of a link to an artifact: studio-artifact://<id>, or a link to /a/<id>/v<n>/ on the phone's artifact origin
     (`origin`), else null. */
  function artifactRef(href, origin) {
    const h = String(href || '');
    let m = /^studio-artifact:\/\/([0-9a-f]{16})\/?$/i.exec(h);
    if (m) return { id: m[1].toLowerCase(), version: 0 };
    if (!origin || h.slice(0, origin.length + 1) !== origin + '/') return null;
    m = /^\/(?:r\/[^/]+\/)?a\/([0-9a-f]{16})\/v([0-9]{1,6})\//.exec(h.slice(origin.length));
    return m ? { id: m[1], version: Number(m[2]) } : null;
  }

  /* Events (the phone payload) -> condensed rows, the "Chat" view: your prompts, the agent's messages, a fold for each run of
     steps between them, notices, artifact cards (one per artifact version), and each waiting approval or question where it was
     asked (opts.waiting: the chat's waiting list; one that has no event in these rows, or a sign-in, comes last). A request you
     answered from this phone (opts.acted: key -> what you did) is a one-line record there.
     {kind:'you'|'agent'|'steps'|'notice'|'artifact'|'req'|'record', key, text?, images?, steps?, artifact?} */
  const NOTE_WARN = /^(Didn.t|Couldn.t|Can.t|Failed|Helper .* failed|Merging .* was cut off|AIB stopped|Your WorktreeCreate)/i;
  /* "Merged subagent “X” into main · 2 files" reads "Merged “X” · 2 files" */
  const noteWords = (t) =>
    String(t || '').replace(/\s+/g, ' ').trim().replace(/^(Merged|Didn.t land|Couldn.t land) subagent /i, '$1 ').replace(/ into main(?= ·|$)/, '');
  /* A turn end's words, as the PC's divider says them (stream-ui.js turnEndText). */
  function turnWords(reason) {
    const r = str(reason);
    return !r || r === 'end_turn' || r === 'Complete' ? 'turn finished' : r === 'cancelled' ? 'cancelled' : 'stopped: ' + r;
  }

  function rowsFrom(events, opts) {
    const o = obj(opts);
    const acted = obj(o.acted);
    const waiting = (Array.isArray(o.waiting) ? o.waiting : []).map((w) => str(obj(w).key) || 'sign-in');
    const placed = new Set();
    const has = (k) => Object.prototype.hasOwnProperty.call(acted, k);
    const rows = [];
    const steps = new Map(); // toolCallId -> step
    const shown = new Set(); // artifact id + version with a card already
    const card = (art, key) => {
      if (!art) return;
      const at = art.id + ':' + art.version;
      if (shown.has(at) || (art.version === 0 && [...shown].some((x) => x.startsWith(art.id + ':')))) return;
      shown.add(at);
      rows.push({ kind: 'artifact', key: key + 'a', artifact: art });
    };
    const imagesOf = (list) => (Array.isArray(list) ? list : []).filter((a) => a && a.url).map((a) => a.url);
    for (const e of Array.isArray(events) ? events : []) {
      const data = obj(e.data);
      const key = 'e' + (e.seq || rows.length);
      const last = rows[rows.length - 1];
      if (e.kind === 'user') {
        rows.push({
          kind: 'you',
          key,
          text: str(data.text),
          images: imagesOf(data.attachments),
          files: (Array.isArray(data.files) ? data.files : []).map((f) => str(obj(f).name)).filter(Boolean),
          steered: data.steered === true,
          clipped: e.clipped === true,
        });
      } else if (e.kind === 'update') {
        const u = obj(data.update);
        const kind = u.sessionUpdate;
        if (kind === 'agent_message_chunk') {
          const c = obj(u.content);
          const image = c.url ? [c.url] : [];
          if (last && last.kind === 'agent' && !image.length && !last.images.length) {
            last.text += str(c.text);
            if (e.clipped) last.clipped = true;
          } else rows.push({ kind: 'agent', key, text: str(c.text), images: image, clipped: e.clipped === true });
        } else if (kind === 'user_message_chunk') {
          const c = obj(u.content);
          if (last && last.kind === 'you') last.text += str(c.text);
          else rows.push({ kind: 'you', key, text: str(c.text), images: c.url ? [c.url] : [] });
        } else if (kind === 'tool_call' || kind === 'tool_call_update') {
          const id = str(u.toolCallId) || key;
          let step = steps.get(id);
          if (!step || (kind === 'tool_call' && step.done)) {
            step = { id, title: str(u.title) || 'Step', status: str(u.status) || 'pending', done: false };
            steps.set(id, step);
            if (last && last.kind === 'steps') last.steps.push(step);
            else rows.push({ kind: 'steps', key, steps: [step] });
          } else {
            if (u.title) step.title = str(u.title);
            if (u.status) step.status = str(u.status);
          }
          step.done = step.status === 'completed' || step.status === 'failed';
          if (u.rawOutput !== undefined || (Array.isArray(u.content) && u.content.length)) step.outSeq = Number(e.seq) || 0; // Show output
          if (kind === 'tool_call' || isArtifactTool(u)) step.artifactTool = step.artifactTool || isArtifactTool(u);
          card(artifactFrom(e, step.artifactTool), key);
        }
      } else if (e.kind === 'turn_end' && o.turnEnds) {
        // a saved chat: AIB's "turn finished · time" line after each turn (kept by AIB, not in the agent's transcript)
        rows.push({ kind: 'turn', key, text: turnWords(data.stopReason), time: e.time || 0 });
      } else if (e.kind === 'artifact') {
        card(artifactFrom(e), key);
      } else if (e.kind === 'permission' || e.kind === 'elicitation') {
        const k = str(data.key);
        if (k && has(k) && !placed.has(k)) {
          placed.add(k);
          rows.push({ kind: 'record', key: k, text: recordText(acted[k]) });
          continue;
        }
        if (k && waiting.includes(k) && !placed.has(k)) {
          placed.add(k);
          rows.push({ kind: 'req', key: k });
          continue;
        }
        const params = obj(data.params);
        const title = str(obj(params.toolCall).title) || str(params.message);
        if (title) rows.push({ kind: 'notice', key, text: (e.kind === 'permission' ? 'Asked to: ' : 'Asked: ') + title });
      } else if (e.kind === 'error' || e.kind === 'disconnected' || e.kind === 'studio_note') {
        const text = str(data.message);
        if (text && e.kind === 'studio_note') {
          // AIB's own note: one quiet line (mark, text cut with "…", the Undo / Merge again word, time)
          const acts = (Array.isArray(data.actions) ? data.actions : [])
            .map(obj)
            .filter((a) => (a.id === 'swarm-undo' || a.id === 'swarm-merge-again') && str(a.helper))
            .map((a) => ({ id: str(a.id), label: str(a.label) || (a.id === 'swarm-undo' ? 'Undo' : 'Merge again'), helper: str(a.helper) }));
          const kind = str(data.kind);
          const warn = kind === 'swarm-fail' || NOTE_WARN.test(text) || (Array.isArray(data.actions) && data.actions.some((a) => obj(a).id === 'keep-mine' || obj(a).id === 'leave'));
          rows.push({ kind: 'notice', key, note: true, noteKind: kind, warn, actions: acts, time: e.time || 0, text: e.clipped ? text + ' …' : text });
        } else if (text) rows.push({ kind: 'notice', key, text: e.clipped ? text + ' …' : text });
      }
    }
    const out = rows.filter((r) => r.kind !== 'agent' || r.text.trim() || r.images.length);
    for (const k of waiting) {
      if (placed.has(k)) continue;
      placed.add(k);
      out.push(has(k) ? { kind: 'record', key: k, text: recordText(acted[k]) } : { kind: 'req', key: k });
    }
    return out;
  }

  /* History (Load earlier, polls). A chat's events as the phone keeps them: {seq, kind, time?, data, clipped?, bytes?}, oldest first,
     one per seq. A later offline cache keeps these same objects (an IndexedDB store keyed by chat and seq). */

  /* Two lists of events -> one, by seq (oldest first); a seq in both keeps the newer list's copy. */
  function mergeEvents(older, newer) {
    const by = new Map();
    for (const e of Array.isArray(older) ? older : []) if (e && Number(e.seq) > 0) by.set(Number(e.seq), e);
    for (const e of Array.isArray(newer) ? newer : []) if (e && Number(e.seq) > 0) by.set(Number(e.seq), e);
    return [...by.keys()].sort((a, b) => a - b).map((k) => by.get(k));
  }

  /* At most about `max` events: older ones go, but only whole turns (the cut is at one of your messages), so a reply or a run of
     steps is never cut in two; one turn longer than `max` stays whole. {events, cut: whether any went}. */
  function trimEvents(events, max) {
    const list = Array.isArray(events) ? events : [];
    if (list.length <= max) return { events: list, cut: false };
    let i = list.length - max;
    while (i > 0 && obj(list[i]).kind !== 'user') i--;
    return i > 0 ? { events: list.slice(i), cut: true } : { events: list, cut: false };
  }

  /* ---- saved copies: chats this phone opened, kept for reading while the PC can't be reached (owner decision Q6, 2026-11-16) ----
     One record per chat key (provider:sessionId) in the IndexedDB store `chats` of `aib-phone`:
     {key, v, device, src, title, agent, project, events, firstSeq, truncated, cursor, lastActive, savedAt, size}. `src` says where
     the seqs come from ('live:<connection id>' or 'saved', a transcript): a copy only joins a page of the same src, and only where
     they meet (no hole between them); otherwise the newer page replaces it. At most CACHE_CHATS records stay (the most recently
     active: lastActive is the chat's newest event or when this phone opened it, whichever is later), each about CACHE_BYTES at most
     (the oldest whole turns go first; the newest turn stays whole). Not encrypted: the device token sits in the same database. */
  const CACHE_V = 1;
  const CACHE_CHATS = 5;
  const CACHE_BYTES = 2 * 1024 * 1024;
  const CACHE_FLAG = 'phone.cache'; // in this phone's scopes while the PC lets it keep copies (off: the phone wipes them)

  /* About how many bytes an event takes in the copy (its JSON's length). */
  function eventSize(e) {
    try {
      return JSON.stringify(e).length;
    } catch {
      return 0;
    }
  }
  const sizeOfEvents = (list) => (Array.isArray(list) ? list : []).reduce((n, e) => n + eventSize(e), 0);

  /* The newest events of `events` (oldest first) that fit in `bytes`, cut only at one of your messages (a whole turn), so a reply or
     a run of steps is never cut in two; the newest turn stays whole even when it alone is larger. {events, cut: whether any went} */
  function newestTurns(events, bytes) {
    const list = Array.isArray(events) ? events : [];
    let total = 0;
    let cut = list.length;
    for (let i = list.length - 1; i >= 0; i--) {
      total += eventSize(list[i]);
      if (i > 0 && obj(list[i]).kind !== 'user') continue;
      if (total > bytes && cut < list.length) break;
      cut = i;
      if (total > bytes) break;
    }
    return cut > 0 ? { events: list.slice(cut), cut: true } : { events: list, cut: false };
  }

  /* The copy after the screen showed `view` ({key, src, device, title, agent, project, events, firstSeq, truncated, cursor,
     lastActive}): the screen's events, joined to the older events of `rec` (the copy so far) when both come from the same src and
     meet, then cut to CACHE_BYTES by whole turns. */
  function cacheMerge(rec, view, now, maxBytes) {
    const v = obj(view);
    const mine = Array.isArray(v.events) ? v.events : [];
    let events = mine;
    let firstSeq = mine.length ? Number(mine[0].seq) || 0 : Number(v.firstSeq) || 0;
    let truncated = !!v.truncated;
    const r = rec && rec.v === CACHE_V && rec.src === v.src && rec.device === v.device && Array.isArray(rec.events) ? rec : null;
    if (r && r.events.length && mine.length) {
      const rFirst = Number(r.events[0].seq);
      const rLast = Number(r.events[r.events.length - 1].seq);
      const vFirst = Number(mine[0].seq);
      if (rFirst < vFirst && vFirst <= rLast + 1) {
        events = mergeEvents(r.events.filter((e) => Number(e.seq) < vFirst), mine);
        firstSeq = rFirst;
        truncated = !!r.truncated;
      }
    }
    const kept = newestTurns(events, maxBytes || CACHE_BYTES);
    if (kept.cut) {
      events = kept.events;
      firstSeq = Number(events[0].seq) || firstSeq;
      truncated = true;
    }
    return {
      key: str(v.key),
      v: CACHE_V,
      device: str(v.device),
      src: str(v.src),
      title: str(v.title),
      agent: str(v.agent),
      project: v.project && typeof v.project === 'object' ? { id: str(v.project.id), name: str(v.project.name), color: str(v.project.color) } : null,
      events,
      firstSeq,
      truncated,
      cursor: Number(v.cursor) || 0,
      lastActive: Math.max(Number(r && r.lastActive) || 0, Number(v.lastActive) || 0),
      savedAt: now,
      size: sizeOfEvents(events),
    };
  }

  /* What the list of copies keeps in memory of a record (no events): {key, src, title, agent, project, firstSeq, lastSeq, truncated,
     lastActive, savedAt, size, device, v}. */
  function cacheMeta(rec) {
    const r = obj(rec);
    const ev = Array.isArray(r.events) ? r.events : [];
    return {
      key: str(r.key),
      v: r.v,
      device: str(r.device),
      src: str(r.src),
      title: str(r.title),
      agent: str(r.agent),
      project: r.project || null,
      firstSeq: ev.length ? Number(ev[0].seq) || 0 : 0,
      lastSeq: ev.length ? Number(ev[ev.length - 1].seq) || 0 : 0,
      truncated: !!r.truncated,
      lastActive: Number(r.lastActive) || 0,
      savedAt: Number(r.savedAt) || 0,
      size: Number(r.size) || 0,
    };
  }

  /* The keys of the copies that go: another phone's (or pairing's), an old format, and past the `max` most recently active. */
  function cacheDrop(records, device, max) {
    const list = Array.isArray(records) ? records : [];
    const mine = list.filter((r) => r && r.device === device && device && r.v === CACHE_V);
    mine.sort((a, b) => (Number(b.lastActive) || 0) - (Number(a.lastActive) || 0));
    const keep = new Set(mine.slice(0, max).map((r) => r.key));
    return list.filter((r) => r && !keep.has(r.key)).map((r) => r.key);
  }

  /* A chat opened from its copy: the newest page of it (by bytes, whole turns). {events, firstSeq, truncated} */
  function cacheOpen(rec, bytes) {
    const ev = Array.isArray(obj(rec).events) ? rec.events : [];
    const page = newestTurns(ev, bytes);
    return { events: page.events, firstSeq: page.events.length ? Number(page.events[0].seq) || 0 : 0, truncated: page.cut || !!rec.truncated };
  }

  /* Load earlier from the copy: the page of it just before seq `first` (by bytes, whole turns), when the copy reaches `first` (so
     nothing is missing between them), else null. {events, firstSeq, truncated} */
  function cacheEarlier(rec, first, bytes) {
    const ev = Array.isArray(obj(rec).events) ? rec.events : [];
    const at = ev.findIndex((e) => Number(e.seq) >= first);
    if (at <= 0) return null;
    const page = newestTurns(ev.slice(0, at), bytes);
    return { events: page.events, firstSeq: Number(page.events[0].seq) || 0, truncated: page.cut || !!rec.truncated };
  }

  /* When a copy was saved, in plain words: "14:05" today, else "14 Nov, 14:05". */
  function copyTime(ms, now) {
    const t = new Date(Number(ms) || 0);
    const n = new Date(now || Date.now());
    const hhmm = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
    if (t.toDateString() === n.toDateString()) return hhmm;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return t.getDate() + ' ' + months[t.getMonth()] + ', ' + hhmm;
  }

  /* A step's output as text, from its event (Show output): the content's text, else its raw output. */
  function outputText(event) {
    const u = obj(obj(obj(event).data).update);
    let texts = textsOf(u.content).filter((t) => t.trim());
    if (!texts.length && typeof u.rawOutput === 'string') texts = [u.rawOutput];
    if (!texts.length && u.rawOutput !== undefined && u.rawOutput !== null) {
      texts = textsOf(u.rawOutput).filter((t) => t.trim());
      if (!texts.length) {
        try {
          texts = [JSON.stringify(u.rawOutput, null, 2)];
        } catch {
          texts = [];
        }
      }
    }
    return texts.join('\n');
  }

  /* The live line of a working chat: the step running now, or "Working". */
  function liveLine(chat, rows, now) {
    if (!chat || !chat.busy) return '';
    let n = 0;
    let running = null;
    for (const r of rows) {
      if (r.kind !== 'steps') continue;
      for (const s of r.steps) {
        n++;
        if (!s.done) running = { n, title: s.title };
      }
    }
    const e = elapsed(chat.busySince, now);
    const time = e && e !== 'just now' ? ' · ' + e : '';
    return running ? 'Step ' + running.n + ' · ' + running.title + time : 'Working' + time;
  }

  /* The fields of a form question (the agent's requestedSchema), in order, as the question card draws them:
     {key, title, description, required, type: 'choice' | 'multi' | 'bool' | 'number' | 'text', choices?: [{value, label}]} */
  function fieldsOf(schema) {
    const props = obj(obj(schema).properties);
    const required = Array.isArray(obj(schema).required) ? obj(schema).required : [];
    const out = [];
    for (const key of Object.keys(props)) {
      const s = obj(props[key]);
      const f = { key, title: str(s.title) || key, description: str(s.description), required: required.includes(key), type: 'text' };
      const one = Array.isArray(s.oneOf) ? s.oneOf : Array.isArray(s.anyOf) ? s.anyOf : null;
      const items = obj(s.items);
      if (s.type === 'boolean') {
        f.type = 'bool';
        f.choices = [{ value: true, label: 'Yes' }, { value: false, label: 'No' }];
      } else if (one || Array.isArray(s.enum)) {
        f.type = 'choice';
        f.choices = one ? one.map((x) => ({ value: obj(x).const, label: str(obj(x).title) || String(obj(x).const) })) : s.enum.map((x) => ({ value: x, label: String(x) }));
      } else if (s.type === 'array' && (Array.isArray(items.enum) || Array.isArray(items.anyOf))) {
        f.type = 'multi';
        f.choices = Array.isArray(items.anyOf)
          ? items.anyOf.map((x) => ({ value: obj(x).const, label: str(obj(x).title) || String(obj(x).const) }))
          : items.enum.map((x) => ({ value: x, label: String(x) }));
      } else if (s.type === 'number' || s.type === 'integer') {
        f.type = 'number';
        f.integer = s.type === 'integer';
      }
      out.push(f);
    }
    return out;
  }

  /* The answer to send from what was picked and typed: {content, missing: [field titles]}. Empty optional fields are left out. */
  function contentFrom(fields, values) {
    const content = {};
    const missing = [];
    for (const f of fields) {
      let v = obj(values)[f.key];
      if (f.type === 'number' && typeof v === 'string') v = v.trim() === '' ? undefined : Number(v);
      if (f.type === 'text' && typeof v === 'string' && !v.trim()) v = undefined;
      if (f.type === 'multi' && Array.isArray(v) && !v.length && !f.required) v = undefined;
      if (v === undefined || (typeof v === 'number' && Number.isNaN(v))) {
        if (f.required) missing.push(f.title);
        continue;
      }
      content[f.key] = v;
    }
    return { content, missing };
  }

  /* The approval card's buttons for a request: Deny then Allow once, each only when the PC lets a phone pick it. */
  function approvalButtons(wait) {
    const options = Array.isArray(obj(wait).options) ? wait.options : [];
    const out = [];
    const deny = options.find((o) => o.kind === 'reject_once');
    const allow = options.find((o) => o.kind === 'allow_once');
    if (deny) out.push({ label: 'Deny', optionId: deny.optionId, tone: 'deny' });
    if (allow) out.push({ label: 'Allow once', optionId: allow.optionId, tone: 'allow' });
    return out;
  }

  /* What this phone may do, from its switches: {answer, approve, send, start}. */
  function abilities(scopes) {
    const list = Array.isArray(scopes) ? scopes : [];
    return {
      answer: list.includes('phone.answer'),
      approve: list.includes('phone.approve'),
      send: list.includes('phone.prompt'),
      start: list.includes('phone.start') && list.includes('phone.prompt'), // Start new chats: a child of Send
    };
  }

  /* Can this waiting item be handled on this phone now? */
  function actionable(wait, can) {
    if (!wait || !wait.key || wait.pcOnly) return false;
    if (wait.kind === 'permission') return can.approve && approvalButtons(wait).length > 0;
    if (wait.kind === 'question') return can.answer;
    return false;
  }

  /* The words under a chat that is not running: "Ready · Claude Code · last active 3 h ago". */
  function savedWords(c, now) {
    const e = elapsed(obj(c).lastActive, now);
    const when = e ? 'last active ' + (e === 'just now' ? e : e + ' ago') : '';
    return ['Ready', str(obj(c).agent), when].filter(Boolean).join(' · ');
  }

  /* The event a live chat may be marked read up to on the PC, or 0: the page is visible, the chat's end is on screen, it runs, and
     there is something newer than what was last sent (`sent`: {seq, at}) and READ_MS has passed since then. */
  function readTarget(chat, view, sent, now) {
    const c = obj(chat);
    const v = obj(view);
    const last = obj(sent);
    if (!v.visible || !v.atEnd || c.gone || c.closed || !c.id) return 0;
    const seq = Number(c.cursor) || 0;
    if (seq <= (Number(last.seq) || 0)) return 0;
    if ((now || Date.now()) - (Number(last.at) || 0) < READ_MS) return 0;
    return seq;
  }

  /* The text both sides hash for the two check words (server/remote/words.ts checkWords). */
  const checkInput = (secretHex, phoneNonce, pcNonce) => 'aib-pair-check|' + secretHex + '|' + phoneNonce + '|' + pcNonce;

  /* What the page says while AIB does not answer. why: 'down' (Tailscale Serve answered 502/503/504: nothing listens behind it, so
     AIB is closed or phone access is off) or 'unreachable' (no answer: Tailscale off on the phone, the PC asleep or offline).
     {kind: 'reconnecting' | 'closed' | 'unreachable', title, lines: [text], checks: [text], retry: bool}. Never says the chats run. */
  function offlineView(since, now, why, pcName, waitMs) {
    const pc = pcName || 'your PC';
    if (now - since < (waitMs || RECONNECT_MS))
      return { kind: 'reconnecting', title: 'Reconnecting…', lines: ['AIB on ' + pc + ' is not answering. Trying again.'], checks: [], retry: false };
    if (why === 'down')
      return {
        kind: 'closed',
        title: 'AIB is closed on ' + pc,
        lines: ['Open AIB on your PC, then tap Try again.', 'If AIB is open, check that phone access is on in Settings → Remote control.'],
        checks: [],
        retry: true,
      };
    return {
      kind: 'unreachable',
      title: "Can't reach " + pc,
      lines: [],
      checks: ['Tailscale is on, on this phone.', 'The PC is awake and AIB is running.'],
      retry: true,
    };
  }

  /* An iPhone or iPad (iPadOS says "Macintosh" but has a touch screen): pushes need the page on the Home Screen there. */
  function isIPhone(ua, touchPoints) {
    const s = String(ua || '');
    return /iPhone|iPod|iPad/.test(s) || (/Macintosh/.test(s) && Number(touchPoints) > 1);
  }

  /* Firefox on Android (no install prompt event: it has its own menu item). */
  function isFirefoxAndroid(ua) {
    const s = String(ua || '');
    return /Android/.test(s) && /Firefox\//.test(s);
  }
  /* How this phone installs the page as an app (owner: an Install AIB button where the browser offers it):
     'installed' (running installed, or just installed), 'iphone' (Share → Add to Home Screen, any iPhone browser), 'prompt' (the
     browser offered beforeinstallprompt: our own button), 'firefox' (its menu), 'other' (the browser menu, neutral words). */
  function installKind(o) {
    const x = obj(o);
    if (x.standalone || x.installed) return 'installed';
    if (x.iphone) return 'iphone';
    if (x.prompt) return 'prompt';
    if (x.firefox) return 'firefox';
    return 'other';
  }
  /* The words of each way (menu labels: Firefox for Android 138+ "Add app to Home screen", older "Add to Home screen", per
     support.mozilla.org "Use Web Apps with Firefox for Android"; iOS 26 Safari: Share → Add to Home Screen → Open as Web App → Add). */
  const INSTALL_WORDS = {
    installed: 'AIB is installed on this phone. Open it from its icon.',
    iphone:
      'Tap the Share button (in Safari it can be under ⋯ next to the address), then Add to Home Screen. Leave Open as Web App on and tap Add. ' +
      'Open AIB from the Home Screen: iPhone sends notifications only to apps on the Home Screen.',
    prompt: 'Put AIB on this phone as an app: it opens from its own icon, full screen, without the browser bar. Tap Install AIB, then Install.',
    firefox: 'In Firefox, tap the menu ⋮, then Add app to Home screen (older versions: Add to Home screen), then Add. Open AIB from that icon.',
    other: 'Open the browser menu and choose Install app or Add to Home screen. Then open AIB from that icon.',
  };
  function installText(kind) {
    return INSTALL_WORDS[kind] || INSTALL_WORDS.other;
  }

  /* The Finish setup steps. o: {iphone, standalone, supported, permission ('default'|'granted'|'denied'), on (subscribed here),
     allowed (this phone's Push switch on the PC), installed, prompt, firefox}.
     [{id: 'home' | 'install' | 'notify', state: 'todo' | 'done' | 'blocked' | 'off', text, kind?}] */
  function setupSteps(o) {
    const steps = [];
    if (o.iphone)
      steps.push({
        id: 'home',
        state: o.standalone ? 'done' : 'todo',
        text: o.standalone ? 'AIB is on your Home Screen.' : installText('iphone'),
      });
    else {
      const kind = installKind(o);
      steps.push({ id: 'install', kind, state: kind === 'installed' ? 'done' : 'todo', text: installText(kind) });
    }
    let notify;
    if (!o.allowed) notify = { state: 'off', text: 'Notifications are off for this phone. Turn on Push for it in AIB on your PC: Settings → Remote control.' };
    else if (o.iphone && !o.standalone) notify = { state: 'todo', text: 'After step 1, open AIB from the Home Screen and turn notifications on there.' };
    else if (!o.supported) notify = { state: 'off', text: 'This browser cannot show notifications from AIB.' };
    else if (o.permission === 'denied') notify = { state: 'blocked', text: 'Notifications are blocked for this page. Allow them in the browser’s site settings.' };
    else if (o.permission === 'granted' && o.on) notify = { state: 'done', text: 'Notifications are on. You get one when a chat needs you or finishes.' };
    else notify = { state: 'todo', text: 'Get a notification when a chat needs you or finishes. It says only that, and the chat’s name.' };
    steps.push({ id: 'notify', ...notify });
    return steps;
  }

  /* What a push or a link asks to open: '#chat=<id>&sheet=1' -> {chat, sheet}, or null. A notification's buttons (pwa/sw.js) add
     '&reply=1' (Reply: the composer, keyboard up) or '&note=<code>' (a button that did not work: NOTIFY_NOTES says why). */
  function openTarget(hash) {
    const m = /^#chat=([^&]{1,100})(&sheet=1)?(&reply=1)?(?:&note=([a-z_]{1,20}))?$/.exec(String(hash || ''));
    if (!m) return null;
    try {
      const out = { chat: decodeURIComponent(m[1]), sheet: !!m[2] };
      if (m[3]) out.reply = true;
      if (m[4]) out.note = m[4];
      return out;
    } catch {
      return null;
    }
  }

  /* Why a notification's button did not work (server/remote/push_acts.ts NOTIFY_NOTES has the same words). */
  const NOTIFY_NOTES = {
    expired: 'That notification is too old. Answer it here.',
    used: 'That button was already used.',
    answered: 'This was already answered.',
    gone: 'This was already answered.',
    unknown: 'That notification is no longer valid. Answer it here.',
    wrong_device: 'That notification was for another device.',
    wrong_chat: 'That notification is no longer valid. Answer it here.',
    not_allowed: 'Check this one here first.',
    scope: 'This phone may not do that. Turn it on in AIB on your PC: Settings → Remote control.',
    offline: 'AIB could not be reached. Try again here.',
  };
  const notifyNote = (code) => NOTIFY_NOTES[code] || 'That did not work. Try again here.';

  /* The notifications still shown whose chat is no longer in the inbox (answered on the PC or another device): their keys. */
  function staleNotifications(shown, rows) {
    const keys = new Set((Array.isArray(rows) ? rows : []).map((r) => str(obj(r).key)));
    return (Array.isArray(shown) ? shown : []).filter((n) => n && n.data && n.data.key && !keys.has(n.data.key));
  }

  /* Back steps (Android's back gesture, the browser's Back): every screen and sheet is one history entry, each entry carrying the
     whole chain from the chat list to it ([{k: 'root'}, {k: 'chat:c1', …}, {k: 'viewer', …}]). From the chain the history has
     (`have`) to the chain on screen (`want`): how many entries to go back (to their common start) and which to add after.
     Nothing to do: {back: 0, push: []}. The chat list is always the first entry, so Back there leaves the page as usual. */
  function navPlan(have, want) {
    const h = Array.isArray(have) && have.length ? have : [{ k: 'root' }];
    const w = Array.isArray(want) && want.length ? want : [{ k: 'root' }];
    let p = 0;
    while (p < h.length && p < w.length && h[p].k === w[p].k) p++;
    p = Math.max(1, p); // the first entry is the page's own: never left by going back, only kept
    return { back: h.length - p, push: w.slice(p) };
  }

  /* The banner after a poll's `notices` (news held back because this phone is in hand): the newest one about another chat than the
     one on screen (`current`); a "Needs you" banner is not replaced by another chat's "finished". old: the banner up now, or null.
     Returns {chat, kind: 'needs' | 'turn', title, text} or null. */
  function bannerFrom(notices, current, old) {
    let best = old && old.chat !== current ? old : null;
    for (const n of Array.isArray(notices) ? notices : []) {
      const x = obj(n);
      const chat = str(x.chat).slice(0, 100);
      if (!chat || chat === current) continue;
      const kind = x.kind === 'needs' ? 'needs' : 'turn';
      if (best && best.kind === 'needs' && kind === 'turn' && best.chat !== chat) continue;
      best = { chat, kind, title: str(x.title).slice(0, 120) || 'A chat', text: kind === 'needs' ? 'A chat needs you' : 'Chat finished' };
    }
    return best;
  }

  /* base64url -> bytes (the application server key a phone subscribes with). */
  function keyBytes(b64url) {
    const b64 = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* The PC's project colours (workspace-state.js PALETTE): a palette id -> a CSS colour; '' or unknown -> the muted text colour. */
  const PALETTE = {
    blue: [215, 55, 62],
    sky: [195, 55, 60],
    teal: [172, 40, 56],
    indigo: [240, 50, 68],
    violet: [268, 50, 68],
    orchid: [295, 42, 64],
    pink: [328, 52, 66],
    slate: [220, 14, 60],
  };
  function projectColor(id) {
    const c = Object.prototype.hasOwnProperty.call(PALETTE, id) ? PALETTE[id] : null;
    return c ? 'hsl(' + c[0] + ' ' + c[1] + '% ' + c[2] + '%)' : 'var(--muted)';
  }

  /* Home's one list: the live chats and the ones that are not running, newest change of state first (a chat that is not running by
     when it was last active), only the picked project's when `filter` (a project id) is set. Each item:
     {kind: 'live' | 'saved', id, key, title, agent, project: {id, name, color}, at (ms), chat}. */
  function orderHome(home, filter) {
    const h = obj(home);
    const items = [];
    for (const c of Array.isArray(h.chats) ? h.chats : []) {
      items.push({ kind: 'live', id: c.id, title: c.title, agent: c.agent, project: obj(c.project), at: Date.parse(c.changedAt || '') || 0, chat: c });
    }
    for (const c of Array.isArray(h.saved) ? h.saved : []) {
      items.push({ kind: 'saved', key: c.key, title: c.title, agent: c.agent, project: obj(c.project), at: Date.parse(c.lastActive || '') || 0, chat: c });
    }
    items.sort((a, b) => b.at - a.at || (a.kind === b.kind ? 0 : a.kind === 'live' ? -1 : 1));
    // The PC's manual order (drag to reorder in the left list): once any chat was placed by hand the list follows it, and a chat
    // never placed (a new one) stays first. Nothing re-sorts by activity then.
    const rankOf = (i) => Number(obj(i.chat).rank) || 0;
    if (items.some((i) => rankOf(i))) items.sort((a, b) => (rankOf(a) && rankOf(b) ? rankOf(a) - rankOf(b) : rankOf(a) ? 1 : rankOf(b) ? -1 : 0));
    const shown = filter ? items.filter((i) => i.project.id === filter) : items;
    // listed helpers: right under their main chat, in the order they were listed (a card whose main chat is not shown stays on its own)
    const keys = new Set(shown.filter((i) => i.kind === 'live' && !i.chat.under).map((i) => str(i.chat.key)));
    const subs = shown.filter((i) => i.kind === 'live' && i.chat.under && keys.has(str(i.chat.under)));
    if (!subs.length) return shown;
    subs.sort((a, b) =>
      rankOf(a) && rankOf(b) ? rankOf(a) - rankOf(b) : rankOf(a) ? -1 : rankOf(b) ? 1 : (Number(a.chat.listedAt) || 0) - (Number(b.chat.listedAt) || 0),
    );
    const out = [];
    for (const i of shown) {
      if (subs.includes(i)) continue;
      out.push(i);
      for (const s of subs) if (str(s.chat.under) === str(i.chat.key)) out.push({ ...s, sub: true });
    }
    return out;
  }

  /* The projects the filter lists (from the cards, in the order they first appear in the list): [{id, name, color, count}]. */
  function homeProjects(items) {
    const out = new Map();
    for (const i of items) {
      const p = i.project;
      if (!p || !p.id) continue;
      if (!out.has(p.id)) out.set(p.id, { id: p.id, name: str(p.name) || 'No folder', color: str(p.color), count: 0 });
      out.get(p.id).count++;
    }
    return [...out.values()];
  }

  /* ---- the inbox (inbox prototype v3, phone): the envelope at the top right of home, next to the project picker ---- */
  const INBOX_LONG_MS = 15 * 60000; // the wait time turns orange after this (as on the PC)
  /* A command a phone never allows with one tap: push, force, hard reset, recursive delete, dropping data. "Review first" opens the
     chat at its waiting card instead. */
  const RISKY = /\bgit\s+(push|reset\s+--hard|clean\b|branch\s+-D|rebase)\b|--force\b|\bpush\s+-f\b|\brm\s+-[a-z]*[rf]|\bRemove-Item\b[^|]*-Recurse|\b(rmdir|rd|del)\s+\/s\b|\bdrop\s+(table|database|schema)\b|\btruncate\s+table\b|\bmkfs\b|\bformat\s+[a-z]:/i;
  const isRisky = (ask) => obj(ask).kind === 'permission' && RISKY.test(str(obj(ask).detail) + ' ' + str(obj(ask).title));

  /* The server-built inbox (home.inbox: attention/inbox.ts, Inbox v3.1): the same rows, count and order the PC's inbox draws. The
     phone only draws them: no project grouping, no reading of its own. An older PC without it: nothing but the count. */
  function inboxOf(home) {
    const h = obj(home);
    const ib = obj(h.inbox);
    return {
      rows: Array.isArray(ib.rows) ? ib.rows.filter((r) => r && str(r.key)) : [],
      count: Number.isFinite(Number(ib.count)) && h.inbox ? Number(ib.count) : Number(h.waiting) || 0,
      snoozed: Array.isArray(ib.snoozed) ? ib.snoozed : [],
      working: obj(ib.working),
    };
  }
  /* Is this inbox row in Needs you? */
  function inboxNeeds(r) {
    return obj(r).section === 'needs';
  }
  /* Is it waiting for you to read it ("To review": finished, not handled yet)? */
  function inboxReview(r) {
    return obj(r).section === 'review';
  }

  /* The envelope's mark: {count: the server's one number, dot: only "To review" rows wait}. */
  function inboxBadge(home) {
    const ib = inboxOf(home);
    return { count: ib.count, dot: ib.count === 0 && ib.rows.some(inboxReview) };
  }

  /* The inbox's sections, in the server's order: "Needs you" (always, may be empty), then "To review" (when any). The PC's two
     sections, nothing per project (owner: "no project filters"). Each: {id, title, chats (rows)}. */
  function inboxGroups(home) {
    const rows = inboxOf(home).rows;
    const out = [{ id: 'needs', title: 'Needs you', chats: rows.filter(inboxNeeds) }];
    const review = rows.filter(inboxReview);
    if (review.length) out.push({ id: 'review', title: 'To review', chats: review });
    return out;
  }

  /* Line 1 of an inbox card: the server wrote it (the request, the error, the stall, the agent's words). No reason label. */
  function inboxWhat(r) {
    return str(obj(r).what) || (inboxReview(r) ? 'Finished' : 'Needs you');
  }

  /* The wait time on an inbox card: {text: "4m", long: waited 15 minutes or more} (never "waited"); To review: how long ago. */
  function inboxWait(r, now) {
    const x = obj(r);
    const t = (Number(inboxNeeds(x) ? x.since : x.at) || 0) * 1000;
    const n = now || Date.now();
    return { text: t ? ago(new Date(t).toISOString(), n) : '', long: inboxNeeds(x) && !!t && n - t >= INBOX_LONG_MS };
  }

  /* An approval row's request as the phone's waiting item ({kind, key, title, detail, options, pcOnly}). */
  function rowAsk(r) {
    const req = obj(obj(r).request);
    const p = obj(req.params);
    if (req.kind === 'question') return { kind: 'question', key: str(req.key), title: str(p.message) || 'An agent has a question', detail: '', options: [], pcOnly: p.mode !== 'form' };
    if (req.kind !== 'permission') return null;
    const tc = obj(p.toolCall);
    const input = obj(tc.rawInput);
    const cmd = typeof input.command === 'string' ? input.command : '';
    const detail = cmd || str(input.file_path) || str(input.path) || str(input.url);
    const options = (Array.isArray(p.options) ? p.options : []).map(obj).filter((o) => str(o.optionId));
    return { kind: 'permission', key: str(req.key), title: str(tc.title) || 'An agent asks to run something', detail, options, pcOnly: !!req.pcOnly };
  }

  /* The card's ONE action row. Approval (phone may allow): Allow once / Deny / Reply; risky: Review first / Deny. Stalled:
     Continue / Reply / ×. Failed: Retry (with the Send switch) / Reply. To review: Reply / ×. Anything else: Reply. Only once-only options ever (allow_once / reject_once,
     approvalButtons): nothing "always". Each: {act: 'allow' | 'deny' | 'review' | 'reply' | 'continue' | 'retry' | 'handled', label,
     optionId?}. */
  function inboxActions(r, can) {
    const x = obj(r);
    if (inboxReview(x)) return [{ act: 'reply', label: 'Reply' }, { act: 'handled', label: '×' }];
    if (!inboxNeeds(x)) return [];
    if (x.kind === 'stalled') {
      const out = [];
      if (obj(can).send) out.push({ act: 'continue', label: 'Continue' });
      if (x.id) out.push({ act: 'reply', label: 'Reply' });
      out.push({ act: 'handled', label: '×' });
      return out;
    }
    if (x.kind === 'failed') {
      // Retry: your last message again (the server's inbox action, as the PC inbox's Retry and a Windows notification's)
      return obj(can).send ? [{ act: 'retry', label: 'Retry' }, { act: 'reply', label: 'Reply' }] : [{ act: 'reply', label: 'Reply' }];
    }
    const a = rowAsk(x);
    if (a && a.kind === 'permission' && a.key && !a.pcOnly && obj(can).approve) {
      const b = approvalButtons(a);
      const allow = b.find((y) => y.tone === 'allow');
      const deny = b.find((y) => y.tone === 'deny');
      const out = [];
      if (isRisky(a)) out.push({ act: 'review', label: 'Review first' });
      else if (allow) out.push({ act: 'allow', label: 'Allow once', optionId: allow.optionId });
      if (deny) out.push({ act: 'deny', label: 'Deny', optionId: deny.optionId });
      if (!isRisky(a)) out.push({ act: 'reply', label: 'Reply' });
      return out;
    }
    return [{ act: 'reply', label: 'Reply' }];
  }

  /* Is a waiting card open? Your tap wins (`opened`: key -> true/false); else it is open when it is the newest thing in the chat
     (the last row) or a notification brought you to it (`land`). */
  function reqOpen(rows, key, opened, land) {
    const o = obj(opened);
    if (Object.prototype.hasOwnProperty.call(o, key)) return !!o[key];
    if (land && land === key) return true;
    const list = Array.isArray(rows) ? rows : [];
    const last = list[list.length - 1];
    return !!last && last.kind === 'req' && last.key === key;
  }

  /* The one-line record after you acted on a waiting card from this phone. what: {kind: 'allow' | 'deny' | 'answer' | 'decline',
     detail?, answer?} */
  function recordText(what) {
    const w = obj(what);
    if (w.kind === 'allow') return 'You allowed once from this phone: ' + str(w.detail);
    if (w.kind === 'deny') return 'You denied from this phone: ' + str(w.detail);
    if (w.kind === 'answer') return 'You answered from this phone' + (str(w.answer) ? ': ' + str(w.answer) : '.');
    return 'You declined to answer from this phone.';
  }

  /* An answer's words for its record: the picked and typed values, in order. */
  function answerWords(fields, content) {
    const parts = [];
    for (const f of Array.isArray(fields) ? fields : []) {
      const v = obj(content)[f.key];
      if (v === undefined) continue;
      const label = (x) => {
        const ch = (f.choices || []).find((c) => c.value === x);
        return ch ? ch.label : String(x);
      };
      parts.push(Array.isArray(v) ? v.map(label).join(', ') : f.type === 'bool' ? f.title + ': ' + label(v) : label(v));
    }
    const s = parts.join(', ');
    return s.length > 160 ? s.slice(0, 159) + '…' : s;
  }

  /* A chat's subagents by the PC's Activity rules (subagents-ui.js: classify sorts working from finished, names puts the task's
     description first with the type as the second label, then the first prompt, then the id; worktreeWords is the worktree line).
     The phone's words: Working, Needs you, Done, Failed, Stopped (never the agent's "idle"). top = working then failed (always
     shown), done = the other finished ones (folded into "N finished"), each newest first. */
  const SA = () =>
    root.SubagentsUI || (typeof module === 'object' && typeof require === 'function' ? require('./subagents-ui.js') : null);
  const NEEDS = /^(needs[_ ]?you|needs[_ ]?input|needs)$/i;
  const nowSecs = () => Date.now() / 1000;
  /* A model id as a short name: "claude-opus-4-5-20251101" / "opus" / "Sonnet 5.5" -> "Opus 4.5" / "Opus" / "Sonnet 5.5";
     "gpt-5" -> "GPT-5". '' = unknown (inherit / default mean the chat's own model, which the row does not know). */
  function modelWords(raw) {
    const m = str(raw);
    if (!m || /^(inherit|default)\b/i.test(m)) return '';
    const c = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:[-\s](\d{1,2})(?!\d)(?:[-.](\d{1,2})(?!\d))?)?/i.exec(m);
    if (c) return c[1].charAt(0).toUpperCase() + c[1].slice(1).toLowerCase() + (c[2] ? ' ' + c[2] + (c[3] ? '.' + c[3] : '') : '');
    if (/^gpt/i.test(m)) return 'GPT' + m.slice(3).replace(/^[-_ ]?/, '-');
    if (/^[a-z][a-z0-9.-]*$/.test(m)) return m.charAt(0).toUpperCase() + m.slice(1);
    return m.slice(0, 40);
  }
  function subsModel(helpers, iso) {
    const U = SA();
    if (!U) return { top: [], done: [], working: 0, failed: 0, total: 0 }; // subagents-ui.js did not load: no card rather than a crash
    const items = (Array.isArray(helpers) ? helpers : []).map((h, i) => {
      const raw = str(h.state);
      const a = {
        key: str(h.id),
        agentId: str(h.id),
        live: true,
        title: str(h.title),
        description: str(h.description),
        firstPrompt: str(h.firstPrompt),
        state: h.stopReason ? { state: raw, stopReason: str(h.stopReason) } : raw,
      };
      /* the server's lifecycle state (lifecycle/state.ts): the row is labelled from it, as on the PC */
      if (h.lifecycle)
        a.worktree = { where: str(h.where), landing: str(h.landing), state: str(h.lifecycle), reason: str(h.reason), files: Number(h.files) || 0, queued: Number(h.queued) || 0, work: str(h.work) };
      const c = U.classify(a),
        n = U.names(a);
      let group = c.group,
        word = 'Done',
        tone = 'turn';
      if (NEEDS.test(raw)) {
        group = 'working';
        word = 'Needs you';
        tone = 'need';
      } else if (group === 'working') {
        word = 'Working';
        tone = 'work';
      } else if (c.kind === 'failed') {
        word = 'Failed';
        tone = 'bad';
      } else if (c.kind === 'stopped') {
        word = 'Stopped';
        tone = 'idle';
      }
      if (c.kind === 'landing') {
        word = c.short;
        tone = 'work';
      } else if (c.kind === 'unlanded') {
        word = c.short;
        tone = 'need';
      }
      let wt = '',
        exc = '';
      const info = str(h.where) ? { where: str(h.where), landing: str(h.landing) } : null;
      if (iso && U.worktreeWords) {
        const w = U.worktreeWords(Object.assign({}, a, { agentType: n.type }), iso, info, 0);
        if (w) {
          wt = [w.where, w.landing].filter(Boolean).join(' · ');
          exc = U.rowExceptions(w).join(' · ');
        }
      }
      // line 2: type (not the default) · model · how long it has run or ran (seconds, the PC's clock)
      const t0 = Number(h.startedAt) || 0,
        t1 = Number(h.endedAt) || 0;
      const secs = t0 ? (group === 'working' || !t1 ? Math.max(0, nowSecs() - t0) : Math.max(0, t1 - t0)) : -1;
      const meta = U.rowMeta({ type: n.type, model: modelWords(h.model), time: secs >= 0 ? U.minutes(secs) : '' });
      if (c.detail != null && (c.kind === 'unlanded' || c.kind === 'landing')) exc = c.detail;
      return { id: a.key, at: i, title: n.title, type: n.type, word, tone, group, failed: word === 'Failed', unl: c.kind === 'unlanded', acts: c.acts || '', label: c.label, wt, exc, meta };
    });
    const newest = (x, y) => y.at - x.at;
    const working = items.filter((i) => i.group === 'working').sort(newest);
    const unl = items.filter((i) => i.unl && i.group !== 'working').sort(newest); // not landed, waiting to land, stopped with changes: above the fold
    const failed = items.filter((i) => i.failed).sort(newest);
    const done = items.filter((i) => i.group !== 'working' && !i.failed && !i.unl).sort(newest);
    return { top: working.concat(unl, failed), done, working: working.length, failed: failed.length, total: items.length };
  }

  /* "Subagents · 2 working · 1 failed" (or "Subagents · 30 finished") and the shortcut under the title ("2 subagents working",
     "30 subagents, done"). `more`: ended subagents the PC did not send (they count as finished). */
  function subsWords(helpers, more) {
    const m = subsModel(helpers);
    const extra = Number(more) || 0;
    const fin = m.done.length + extra;
    const parts = [];
    if (m.working) parts.push(m.working + ' working');
    if (m.failed) parts.push(m.failed + ' failed');
    if (!parts.length) parts.push(fin + ' finished');
    const all = m.total + extra;
    return {
      card: 'Subagents · ' + parts.join(' · '),
      short: m.working
        ? m.working + (m.working === 1 ? ' subagent' : ' subagents') + ' working'
        : m.failed
          ? m.failed + (m.failed === 1 ? ' subagent' : ' subagents') + ' failed'
          : all + (all === 1 ? ' subagent, done' : ' subagents, done'),
    };
  }

  // ---- part 2: new chat, the card menu, themes, a chat's artifacts (owner, phone prototypes round 4) ----
  /* The card menu's items for one home card ({kind, chat}), in order: View artifacts; Mark as read / Mark as unread (running chats
     only, swapping with the chat's state); Mark handled (only on your turn); Rename, Archive, Delete (every paired phone). Nothing
     else (owner round 4 decision 2). */
  function menuItems(item) {
    const it = obj(item);
    const c = obj(it.chat);
    const live = it.kind === 'live';
    const out = ['arts'];
    if (live) out.push(c.unread ? 'read' : 'unread');
    if (live && c.yourTurn && !(c.needs > 0) && c.state !== 'working') out.push('handled');
    out.push('rename', 'archive', 'delete');
    return out;
  }
  /* Archive of a running chat: the PC's two choices; ending its session needs Send (owner decision B). [] = archive at once. */
  function archiveChoices(running, can) {
    if (!running) return [];
    return obj(can).send ? ['keep', 'end'] : ['keep'];
  }
  /* The Delete confirmation (what leaves, where to restore it, what is not touched, and for a running chat what ending it does). */
  function deleteText(title, running, pcName, can) {
    const pc = pcName || 'your PC';
    let t =
      'Delete “' + title + '”? It leaves AIB’s chat lists on ' + pc + ' and goes to Recently deleted there, where you can restore it. ' +
      'The agent’s own saved transcript is not touched.';
    if (running && obj(can).send)
      t +=
        ' It is running: AIB ends its session first, which drops its queued messages and stops its subagents and terminals. ' +
        'If it has its own copy of the project with no changes, that copy is removed.';
    return t;
  }
  /* A running chat this phone may not end (Send off): Delete waits until it stops. */
  function deleteBlocked(running, can) {
    return !!running && !obj(can).send;
  }
  /* One line of the viewer's version menu: "5m ago · Made by the agent · latest". */
  function versionMeta(v, now) {
    const x = obj(v);
    const at = Number(x.at) || 0;
    const when = at ? ago(new Date(at > 1e12 ? at : at * 1000).toISOString(), now) : '';
    const parts = [];
    if (when) parts.push(when === 'now' ? 'now' : when + ' ago');
    if (str(x.by)) parts.push(str(x.by));
    if (x.latest) parts.push('latest');
    return parts.join(' · ');
  }
  /* The agents New chat offers for a picked project: a WSL project brings its own list (its distro's On/Off switches, never the
     Windows ones: GET /api/remote/new/options projects[].agents); any other project, or none picked, the PC's list (`all`). */
  function projectAgents(project, all) {
    const p = obj(project);
    return Array.isArray(p.agents) ? p.agents : Array.isArray(all) ? all : [];
  }
  /* New chat can start: a project and an agent that can start a chat are picked, and the message is typed (or something is
     attached: `attached`, how many). */
  function newChatReady(nc, text, attached) {
    const n = obj(nc);
    const a = (Array.isArray(n.agents) ? n.agents : []).find((x) => x && x.id === n.agent);
    return !!(n.project && a && a.ok && (String(text || '').trim() || attached > 0));
  }
  /* The first message's own checks before anything starts (the server checks the same). '' = fine. */
  function firstMessageProblem(text, attached) {
    const t = String(text || '');
    if (!t.trim() && !(attached > 0)) return 'Type your first message.';
    if (t.trimStart().startsWith('/')) return 'Messages that start with / are commands. Type them in AIB on your PC.';
    if (t.length > 8000) return 'A message from a phone can be at most 8000 characters.';
    return '';
  }
  /* The first message of a chat this phone started, when AIB on the PC no longer knows that start (it restarted, or forgot it):
     'sent' when the chat's own events have a message with its clientMessageId; else 'restore' (it goes back in the box). */
  function firstMessageFate(job, events) {
    const cmid = str(obj(job).cmid);
    const list = Array.isArray(events) ? events : [];
    return cmid && list.some((e) => obj(e).kind === 'user' && obj(obj(e).data).clientMessageId === cmid) ? 'sent' : 'restore';
  }
  /* How the composer's Send goes in a chat this phone just started. Its first message held by the PC (held, failed, needs the PC):
     POST new/first. AIB forgot the start ('gone'): a normal message with the same clientMessageId (the agent host drops it if it
     did arrive). Else a normal message with a new id. -> {first, cmid} (cmid '' = a new one). */
  function firstSend(job, chatId) {
    const j = obj(job);
    if (!j.id || j.id !== chatId) return { first: false, cmid: '' };
    if (j.state === 'held' || j.state === 'failed' || j.state === 'pc') return { first: true, cmid: str(j.cmid) };
    if (j.state === 'gone') return { first: false, cmid: str(j.cmid) };
    return { first: false, cmid: '' };
  }
  /* The model or mode New chat sends: one on the list that you picked, or your saved default; never the agent's own current
     setting shown as "default" when nothing is saved (the chat starts with it anyway). '' = no pick. */
  function pickToSend(list, picked) {
    const l = obj(list);
    const v = str(picked);
    if (!v || !(Array.isArray(l.choices) ? l.choices : []).some((c) => c && c.value === v)) return '';
    if (!str(l.default) && v === str(l.current)) return '';
    return v;
  }

  // ---- attachments: the PC composer's types and limits (attachments-ui.js; the server checks the same, acp/attachments.ts) ----
  const MiB = 1048576;
  const Fit = root.ImageFit || (typeof module === 'object' && typeof require === 'function' ? require('./image-fit.js') : null);
  const ATTACH = {
    images: 4,
    files: 8,
    imageBytes: 5 * MiB,
    imageTotal: 15 * MiB,
    textBytes: 2 * MiB,
    binaryBytes: 10 * MiB,
    total: 20 * MiB,
    nameChars: 200,
    longEdge: 2576, // a picture bigger than this is shrunk before it is attached (image-fit.js, the PC composer's rule)
  };
  const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  const TEXT_TYPES = new Set([
    'application/json', 'application/xml', 'application/javascript', 'application/x-javascript', 'application/typescript',
    'application/yaml', 'application/x-yaml', 'application/toml', 'application/sql', 'application/x-sh', 'application/x-ndjson',
    'application/csv', 'application/xhtml+xml', 'image/svg+xml',
  ]);
  const TEXT_EXTS = new Set(('txt text log md markdown json jsonl ndjson csv tsv py js mjs cjs ts tsx jsx yaml yml toml xml html htm css ' +
    'sql sh ini cfg conf env rs go java c h cpp hpp cs rb php swift kt ps1 bat svg diff patch tex rst').split(' '));
  /* A file name the PC accepts as a label (no path signs, control or invisible characters, at most 200 characters). Phones name
     files themselves ("IMG_2041.jpg", "1000012345.jpg", or a document's title): odd signs become "_", never a refusal. */
  function cleanFileName(name) {
    let n = String(name || '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
      .replace(/[\/\\:<>"|?*]/g, '_')
      .trim()
      .replace(/^\.+/, '')
      .replace(/\.+$/, '');
    if (n.length > ATTACH.nameChars) {
      const dot = n.lastIndexOf('.');
      const ext = dot > 0 && n.length - dot <= 10 ? n.slice(dot) : '';
      n = n.slice(0, ATTACH.nameChars - ext.length).trim() + ext;
    }
    return n || 'file';
  }
  const extOf = (name) => {
    const i = String(name).lastIndexOf('.');
    return i > 0 ? String(name).slice(i + 1).toLowerCase() : '';
  };
  /* Could be a text file by its type or name (the bytes decide: valid UTF-8 without NUL). */
  function looksText(name, mime) {
    const m = String(mime || '').toLowerCase();
    return m.startsWith('text/') || TEXT_TYPES.has(m) || m.endsWith('+json') || m.endsWith('+xml') || TEXT_EXTS.has(extOf(name));
  }
  /* The size of a picture that fits inside `max` on its long edge (never larger than it is). */
  const fitInside = Fit.fitInside;
  function sizeWords(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < MiB) return Math.round(v / 1024) + ' KB';
    return (v / MiB).toFixed(1).replace(/\.0$/, '') + ' MB';
  }
  /* Why `item` ({kind: 'image' | 'file', name, size, text}) can't join `items` (the chips already there), or ''. `takes`: what the
     chat's agent can take ({pictures, binary}; null while unknown, in New chat: the PC says once the chat opens). */
  function attachProblem(items, item, takes, agent) {
    const list = Array.isArray(items) ? items : [];
    const it = obj(item);
    const who = str(agent) || 'This agent';
    const name = str(it.name) || 'This file';
    if (!(Number(it.size) > 0)) return name + ': the file is empty.';
    if (it.kind === 'image') {
      if (takes && !takes.pictures) return who + ' can’t take pictures.';
      if (list.filter((x) => x.kind === 'image').length >= ATTACH.images) return 'Up to ' + ATTACH.images + ' pictures per message.';
      if (it.size > ATTACH.imageBytes) return name + ': pictures can be at most 5 MB.';
      const pics = list.filter((x) => x.kind === 'image').reduce((n, x) => n + x.size, 0);
      if (pics + it.size > ATTACH.imageTotal) return 'Pictures can be at most 15 MB in all.';
    } else {
      if (takes && !takes.binary && !it.text) return who + ' can take text files only, not ' + name + '.';
      if (list.filter((x) => x.kind !== 'image').length >= ATTACH.files) return 'Up to ' + ATTACH.files + ' files per message.';
      if (it.text && it.size > ATTACH.textBytes) return name + ': text files can be at most 2 MB.';
      if (it.size > ATTACH.binaryBytes) return name + ': files can be at most 10 MB.';
    }
    if (list.reduce((n, x) => n + x.size, 0) + it.size > ATTACH.total) return 'Attachments can be at most 20 MB in all.';
    return '';
  }
  /* What goes to the PC: bytes only (base64), a picture's type, a file's name and type; never a path. */
  function attachBody(items) {
    return (Array.isArray(items) ? items : []).map((x) =>
      x.kind === 'image'
        ? { type: 'image', mimeType: x.mime, data: x.data }
        : { type: 'file', name: x.name, mimeType: x.mime || '', data: x.data },
    );
  }

  /* The update line under the home header (remote/update.ts): what it says and which buttons it has. upd: this phone's own
     progress {phase: '' | 'confirm' | 'updating' | 'done' | 'failed', from, to, at, sawDown, msg}; update: the PC's status from
     home; can: abilities(scopes). null: nothing to show. Kinds: ready, confirm, updating, late, done, failed. */
  const UPDATE_LATE_MS = 120000;
  function updateView(upd, update, pcName, can, now) {
    const u = upd || {};
    const pc = pcName || 'your PC';
    if (u.phase === 'updating') {
      if (now - (u.at || now) >= UPDATE_LATE_MS)
        return {
          kind: 'late',
          text: 'AIB hasn’t come back yet on ' + pc + '.',
          note: 'This phone keeps trying. If it stays like this, open AIB on the PC.',
        };
      return { kind: 'updating', text: 'Updating AIB on ' + pc + '…', note: 'Chats keep running. This comes back by itself.' };
    }
    if (u.phase === 'done') return { kind: 'done', text: 'Updated to ' + u.to, note: '' };
    if (u.phase === 'failed')
      return { kind: 'failed', text: 'AIB on ' + pc + ' is back, still on ' + u.to + '.', note: 'The update did not install. Try again, or update on the PC.' };
    const up = update && typeof update === 'object' ? update : null;
    if (!up || up.state !== 'ready' || !up.version) return null;
    if (u.phase === 'confirm') return { kind: 'confirm', text: 'Restart AIB on ' + pc + ' to update? Chats keep running.', note: u.msg || '', version: up.version };
    const note = u.msg
      ? u.msg
      : up.installWhenIdle
        ? 'It installs when the chats finish.'
        : !up.canInstall
          ? 'Install it on ' + pc + '.'
          : !can.send
            ? 'Updating from here needs the Send switch (AIB on ' + pc + ' → Settings → Remote control).'
            : up.password
              ? 'Installing asks for the system password on ' + pc + ', so it finishes there with Install now.'
              : '';
    return { kind: 'ready', text: 'Update ready · ' + up.version, note, version: up.version, button: !!(up.canInstall && can.send && !up.installWhenIdle) };
  }

  const api = {
    updateView,
    UPDATE_LATE_MS,
    inboxNeeds,
    inboxReview,
    inboxBadge,
    inboxGroups,
    inboxWhat,
    inboxWait,
    inboxActions,
    isRisky,
    ATTACH,
    cleanFileName,
    looksText,
    fitInside,
    sizeWords,
    attachProblem,
    attachBody,
    firstMessageFate,
    firstSend,
    pickToSend,
    isFirefoxAndroid,
    installKind,
    installText,
    menuItems,
    archiveChoices,
    deleteText,
    deleteBlocked,
    versionMeta,
    newChatReady,
    firstMessageProblem,
    rowsFrom,
    mergeEvents,
    trimEvents,
    eventSize,
    sizeOfEvents,
    newestTurns,
    cacheMerge,
    cacheMeta,
    cacheDrop,
    cacheOpen,
    cacheEarlier,
    copyTime,
    CACHE_V,
    CACHE_CHATS,
    CACHE_BYTES,
    CACHE_FLAG,
    outputText,
    KEEP,
    stateWords,
    ago,
    projectColor,
    orderHome,
    homeProjects,
    reqOpen,
    projectAgents,
    recordText,
    answerWords,
    subsWords,
    subsModel,
    elapsed,
    liveLine,
    helperWord,
    helperTone,
    checkInput,
    fieldsOf,
    contentFrom,
    approvalButtons,
    abilities,
    actionable,
    savedWords,
    readTarget,
    READ_MS,
    offlineView,
    isIPhone,
    setupSteps,
    openTarget,
    notifyNote,
    staleNotifications,
    navPlan,
    keyBytes,
    guessKind,
    bannerFrom,
    BANNER_TURN_MS,
    artifactFrom,
    artifactRef,
    artifactKind,
    RECONNECT_MS,
  };
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
    return;
  }
  root.AIBPhone = api;

  // ---- the page -------------------------------------------------------------------------------------------------------------
  const doc = root.document;
  const app = doc.getElementById('app');
  const S = {
    token: '',
    pcName: 'your PC',
    device: null,
    screen: 'loading',
    home: null,
    homeRev: '',
    chatId: '',
    chatTitle: '',
    chatMeta: null, // {project, agent} from the card that opened the chat (its header before the chat loads; a saved chat's always)
    chat: null,
    chatEvents: [],
    keepMin: 0, // events Load earlier brought in: polls keep at least this many (what you scrolled back to stays)
    older: { busy: false, error: false }, // Load earlier (a live chat or a saved one): a page is on its way / the last one failed
    outputs: {}, // Show output: event seq -> {state: 'loading' | 'open' | 'error', text}
    open: new Set(), // folds the reader opened
    lastOk: 0,
    offline: false,
    offlineSince: 0, // when AIB stopped answering
    offlineWhy: '', // 'down' (Serve: nothing listens, AIB closed) or 'unreachable' (no answer)
    reconnectMs: RECONNECT_MS, // tests shorten it
    timer: 0,
    push: { key: '', on: false, permission: '', busy: false, error: '' }, // this phone's notifications
    openOnStart: null, // {chat, sheet}: a push or link asked to open this chat
    pairSecret: '', // hex, from the QR's '#p='
    pairing: null,
    scopes: [], // this phone's switches (bootstrap, then every home / chat answer)
    upd: { phase: '', from: '', to: '', at: 0, sawDown: false, msg: '', notesOpen: false, notes: null, whenIdle: false }, // the update line
    filter: '', // the project id home shows ('' = All projects), remembered on this phone
    filterOpen: false,
    focusPrompt: false, // Reply on an inbox card: focus the chat's message box once it loads
    snoozeFor: '', // the inbox card (key) showing its two snooze times (Inbox v3.1)
    showSnoozed: false, // the inbox shows its Snoozed section (the foot's "N snoozed")
    inbox: false, // home shows the inbox (the envelope is pressed) instead of the chat list
    reqOpened: {}, // waiting card key -> open (true) / closed (false), as you tapped it
    land: '', // a notification (or a banner) brought you to this chat: its first waiting card opens and comes into view
    landKey: '', // that card, once the chat loaded
    scrollTo: '', // 'end' | 'req:<key>' | 'subs': where the next draw puts the chat
    acted: {}, // waiting card key -> {kind, detail?, answer?}: what you did from this phone (its one-line record)
    subsOpen: false, // the Subagents card is open
    subOpen: new Set(), // subagents whose line is open
    workAsk: '', // the work whose Discard was asked once (its row asks "Discard this work?")
    workDiff: null, // {work, stat, patch}: the Diff of a not-landed row, shown under it
    qopen: false, // the waiting-to-send list is open
    answers: {}, // question key -> {field: value}
    draft: '', // the composer's text
    attach: { chat: [], new: [] }, // the chosen pictures and files of the chat's box and New chat's: {id, kind, name, mime, size, data, thumb}
    attachNote: { chat: '', new: '' }, // why a picked file was not added
    attachBusy: { chat: 0, new: 0 }, // picks still being read (and scaled)
    sending: false,
    actError: '', // the last refused or failed action, shown on the card it came from or above the composer
    actKey: '', // the waiting card the error belongs to ('' = the composer)
    editing: null, // {messageId, leaseId, text, renewed}
    artifacts: '', // the phone's artifact origin (https://<name>:8443), '' while it is not set up: artifacts open on the PC
    viewer: null, // {id, version, title, kind, state: 'loading' | 'open' | 'pc' | 'error', view?, url?, why?} while one is open
    savedKey: '', // the chat that is not running shown now (provider:sessionId)
    saved: null, // its saved messages (GET /api/remote/saved), or {gone: true}
    continuing: false, // Continue this chat was tapped and the PC has not answered yet
    readSent: { id: '', seq: 0, at: 0 }, // the read position last sent to the PC
    copies: new Map(), // saved copies on this phone: chat key -> cacheMeta (no events); read at start, kept up to date by every write
    copyGen: 0, // a wipe makes it new: a write that started before it is dropped
    copyQ: Promise.resolve(), // the copy store's work, one step after another (tests wait on it)
    copySig: '', // what the last write of the chat on screen saved
    copyWait: null, // {view, timer}: the newest view waiting to be written (at most one write every COPY_MS)
    copyAt: 0, // when the last write started
    copyLast: '', // the chat it was for
    copyBytes: CACHE_BYTES, // the most one chat's copy keeps (tests shorten it)
    fromCopy: 0, // the chat on screen shows its saved copy (its savedAt) until the PC answers
    openedAt: 0, // when this phone opened the chat on screen (a copy's lastActive is at least this)
    banner: null, // {chat, kind, title, text, at}: news about another chat while this phone is in hand (bannerFrom)
    toast: '', // a short confirmation ("Allowed once"), for TOAST_MS
    menu: null, // the sheet open over the page: {kind: 'card', item, step, name, error} or {kind: 'phone', step}
    nc: null, // New chat: {project, agent, model, mode, projects, agents, lists, error, starting}
    ncText: '', // New chat's first message
    newJob: null, // the chat this phone just started: {id, text, cmid, state, error, note}
    arts: null, // a chat's Artifacts page: {key, id, title, agent, from, list, error}
    artsBack: null, // where its Back goes (a chat), or null (home)
    artCount: {}, // chat key -> how many artifacts (read when a chat opens or its page loads; never on home polls)
    pcTheme: '', // the PC's theme (bootstrap, home): the phone follows it unless it picked its own
    pcSymbols: false,
    install: { event: null, installed: false, used: false }, // beforeinstallprompt kept for our Install AIB button; appinstalled
    homeY: 0, // where the chat list was scrolled to (Back from a chat comes back there)
  };
  const TOAST_MS = 2200;
  const FILTER_KEY = 'aib-phone-filter';
  try {
    S.filter = String(root.localStorage.getItem(FILTER_KEY) || '').slice(0, 40);
  } catch {
    /* storage blocked: All projects */
  }

  function el(tag, cls, text) {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null && text !== '') n.textContent = String(text);
    return n;
  }
  function button(cls, text, onClick) {
    const b = el('button', cls, text);
    b.type = 'button';
    on(b, 'click', onClick);
    return b;
  }
  /* A handler on a node in #app. The page patches what is on screen from a fresh drawing (patch below), so a node on screen can
     stay while its fresh twin goes: the handler is kept on the node (__on) and patch hands the fresh one over. A handler reads its
     own node as e.currentTarget, never as a variable of the drawing (that would be the fresh twin, off screen). */
  function onEvent(e) {
    const f = this.__on && this.__on[e.type];
    if (f) return f.call(this, e);
  }
  function on(n, type, fn) {
    if (!n.__on) n.__on = {};
    if (!n.__on[type]) n.addEventListener(type, onEvent);
    n.__on[type] = fn;
  }

  /* Incremental drawing. draw() describes the whole screen as fresh, detached nodes; patch() then changes only what differs on the
     page: a node that matches its fresh twin stays (its attributes and text are brought in line, its handlers handed over), so a
     poll that changed nothing touches nothing, a new event adds its row, the reply streaming in grows in place, and what the reader
     holds (the scroll position, a text selection, an open fold or Show output box, the focus and caret, an IME composition) is
     never taken away. Prior art: morphdom / idiomorph (patch a live tree from a new one, keyed by id). Matching: a node with a key
     (data-rk: a chat row, a card; or an id) meets the old node with that key wherever it is; others meet the next old node of the
     same tag. A row that did not change is not drawn again at all: its drawing is a stub (keep()) that stands for the node on screen
     (rows remember what they were drawn from in __sig; rowCache finds them by data-rk). */
  const rowCache = new Map(); // data-rk -> the node on screen (refilled after each draw)
  function keep(node) {
    const stub = doc.createComment('');
    stub.__keep = node;
    return stub;
  }
  function keyOf(n) {
    if (n.__keep) return keyOf(n.__keep);
    if (n.nodeType !== 1) return '';
    const k = n.getAttribute('data-rk');
    return k ? 'k' + k : n.id ? '#' + n.id : '';
  }
  /* A fresh node about to go on the page: its stubs become the nodes they stand for. */
  function live(n) {
    if (n.__keep) return n.__keep;
    if (n.nodeType === 1 && n.firstChild) {
      const walk = doc.createTreeWalker(n, 128); // NodeFilter.SHOW_COMMENT
      const stubs = [];
      for (let c = walk.nextNode(); c; c = walk.nextNode()) if (c.__keep) stubs.push(c);
      for (const s of stubs) s.replaceWith(s.__keep);
    }
    return n;
  }
  function patchChildren(parent, next) {
    const keyed = new Map();
    const loose = [];
    for (let c = parent.firstChild; c; c = c.nextSibling) {
      const k = keyOf(c);
      if (k && !keyed.has(k)) keyed.set(k, c);
      else if (!k) loose.push(c);
    }
    let li = 0;
    const used = new Set();
    const pairs = next.map((n) => {
      if (n.parentNode === parent) return n; // a node that is on the page as it is (the composer)
      if (n.__keep) return n.__keep;
      const k = keyOf(n);
      let old = null;
      if (k) {
        old = keyed.get(k) || null;
        if (old && (old.nodeName !== n.nodeName || used.has(old))) old = null;
      } else {
        for (let i = li; i < loose.length; i++) {
          if (loose[i].nodeName === n.nodeName) {
            old = loose[i];
            li = i + 1;
            break;
          }
        }
      }
      if (old) used.add(old);
      return old;
    });
    const stay = new Set(pairs.filter(Boolean));
    // what is not wanted goes first, so a node that stays is never moved for it (moving a node drops its focus and selection)
    for (let c = parent.firstChild; c; ) {
      const n = c.nextSibling;
      if (!stay.has(c)) c.remove();
      c = n;
    }
    let at = parent.firstChild;
    next.forEach((n, i) => {
      const old = pairs[i];
      if (old && old !== n && !n.__keep) patchNode(old, n);
      const node = old || live(n);
      if (node === at) at = at.nextSibling;
      else parent.insertBefore(node, at);
    });
  }
  function patchNode(old, n) {
    if (old.nodeType !== 1) {
      if (old.nodeValue !== n.nodeValue) old.nodeValue = n.nodeValue;
      return;
    }
    const oa = old.attributes;
    for (let i = oa.length - 1; i >= 0; i--) if (!n.hasAttribute(oa[i].name)) old.removeAttribute(oa[i].name);
    for (const a of n.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
    if (n.__on) for (const t of Object.keys(n.__on)) on(old, t, n.__on[t]);
    if (old.__on) for (const t of Object.keys(old.__on)) if (!n.__on || !n.__on[t]) old.__on[t] = null;
    old.__sig = n.__sig;
    if ((old.nodeName === 'TEXTAREA' || old.nodeName === 'INPUT') && old.type !== 'file' && old.value !== n.value && old !== doc.activeElement)
      old.value = n.value;
    patchChildren(old, [...n.childNodes]);
  }

  // ---- storage (IndexedDB `aib-phone`: `kv` holds the device token, `chats` the saved copies of chats) ----
  let dbOpen = null;
  function db() {
    if (dbOpen) return dbOpen;
    dbOpen = new Promise((resolve, reject) => {
      const req = root.indexedDB.open(DB, 2);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('chats')) d.createObjectStore('chats', { keyPath: 'key' });
      };
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => {
          d.close();
          dbOpen = null;
        };
        resolve(d);
      };
      req.onerror = () => reject(req.error);
    });
    dbOpen.catch(() => (dbOpen = null));
    return dbOpen;
  }
  /* One transaction on `store`: fn(objectStore) may return a request, whose result this resolves to once the transaction is done
     (undefined when storage fails: no copy is then the same as no saved copy). */
  async function idb(store, mode, fn) {
    try {
      const d = await db();
      return await new Promise((resolve, reject) => {
        const tx = d.transaction(store, mode);
        let out;
        const req = fn(tx.objectStore(store));
        if (req) req.onsuccess = () => (out = req.result);
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch {
      return undefined;
    }
  }
  async function stored(key, value) {
    try {
      const d = await db();
      return await new Promise((resolve, reject) => {
        const tx = d.transaction('kv', value === undefined ? 'readonly' : 'readwrite');
        const store = tx.objectStore('kv');
        const req = value === undefined ? store.get(key) : value === null ? store.delete(key) : store.put(value, key);
        req.onsuccess = () => resolve(value === undefined ? req.result : true);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return undefined;
    }
  }

  // ---- saved copies of chats (cacheMerge above): written while a chat is on screen, read when one opens and while offline ----
  const deviceId = () => str(obj(S.device).id);
  const copyAllowed = () => !!deviceId() && S.scopes.includes(CACHE_FLAG);
  function copyRun(fn) {
    S.copyQ = S.copyQ.then(fn).catch(() => {});
    return S.copyQ;
  }

  /* At start: the list of copies; another phone's (an earlier pairing's) and any past CACHE_CHATS go. */
  function loadCopies() {
    return copyRun(async () => {
      const all = await idb('chats', 'readonly', (s) => s.getAll());
      const list = Array.isArray(all) ? all : [];
      const drop = cacheDrop(list, deviceId(), CACHE_CHATS);
      if (drop.length) await idb('chats', 'readwrite', (s) => drop.forEach((k) => s.delete(k)));
      S.copies = new Map(list.filter((r) => r && !drop.includes(r.key)).map((r) => [r.key, cacheMeta(r)]));
    });
  }

  /* Every copy goes: Forget cached chats, this phone removed on the PC (401), or the PC turned its switch off. */
  function wipeCopies() {
    S.copyGen++;
    if (S.copyWait) clearTimeout(S.copyWait.timer);
    S.copyWait = null;
    S.copySig = '';
    S.copies = new Map();
    return copyRun(() => idb('chats', 'readwrite', (s) => s.clear()));
  }

  /* This phone's switches from a PC answer. Without CACHE_FLAG the PC turned saved copies off for this phone: they go. */
  function takeScopes(list) {
    if (!Array.isArray(list)) return;
    S.scopes = list;
    if (list.includes(CACHE_FLAG)) S.copyWiped = false;
    else if (S.copies.size || !S.copyWiped) {
      S.copyWiped = true;
      wipeCopies();
    }
  }

  /* What the chat on screen would save now (cacheMerge's view), or null: nothing to save (a copy on screen, a chat with no key). */
  function copyView() {
    const meta = S.chatMeta || {};
    let v = null;
    if (S.screen === 'chat') {
      const c = S.chat;
      if (!c || c.cached || c.gone || !c.savedKey || !S.chatEvents.length) return null;
      const last = S.chatEvents[S.chatEvents.length - 1];
      v = { key: c.savedKey, src: 'live:' + S.chatId, title: c.title || S.chatTitle, agent: c.agent || meta.agent, project: c.project || meta.project };
      Object.assign(v, { events: S.chatEvents, firstSeq: c.firstSeq, truncated: c.truncated, cursor: c.cursor });
      v.lastActive = Math.max(S.openedAt, (Number(last.time) || 0) * 1000);
    } else if (S.screen === 'saved') {
      const c = S.saved;
      if (!c || c.cached || c.gone || !S.savedKey || !Array.isArray(c.events) || !c.events.length) return null;
      v = { key: S.savedKey, src: 'saved', title: c.title || S.chatTitle, agent: c.agent || meta.agent, project: meta.project };
      Object.assign(v, { events: c.events, firstSeq: c.firstSeq, truncated: c.truncated, cursor: 0 });
      v.lastActive = Math.max(S.openedAt, Date.parse(c.lastActive || '') || 0);
    }
    if (v) v.device = deviceId();
    return v;
  }

  /* The chat on screen changed: save its copy (at once, or within COPY_MS while it keeps changing). */
  function saveCopy() {
    if (!copyAllowed()) return;
    const view = copyView();
    if (!view) return;
    const sig = [view.src, view.firstSeq, view.events.length, view.events[view.events.length - 1].seq, view.title, view.truncated].join('|');
    if (sig === S.copySig) return;
    S.copySig = sig;
    if (S.copyWait) {
      S.copyWait.view = view;
      return;
    }
    const wait = view.key === S.copyLast ? S.copyAt + COPY_MS - Date.now() : 0; // another chat's first write: at once
    if (wait <= 0) {
      writeCopy(view);
      return;
    }
    S.copyWait = { view, timer: setTimeout(flushCopy, wait) };
  }
  /* A held-back write goes now (leaving the chat, the page hidden, its time came). */
  function flushCopy() {
    const w = S.copyWait;
    if (!w) return;
    clearTimeout(w.timer);
    S.copyWait = null;
    writeCopy(w.view);
  }
  function writeCopy(view) {
    S.copyAt = Date.now();
    S.copyLast = view.key;
    const gen = S.copyGen;
    return copyRun(async () => {
      if (gen !== S.copyGen || !copyAllowed() || view.device !== deviceId()) return;
      const rec = await idb('chats', 'readonly', (s) => s.get(view.key));
      if (gen !== S.copyGen) return;
      const next = cacheMerge(rec, view, Date.now(), S.copyBytes);
      await idb('chats', 'readwrite', (s) => s.put(next));
      if (gen !== S.copyGen) return;
      S.copies.set(next.key, cacheMeta(next));
      const drop = cacheDrop([...S.copies.values()], deviceId(), CACHE_CHATS);
      if (drop.length) {
        await idb('chats', 'readwrite', (s) => drop.forEach((k) => s.delete(k)));
        for (const k of drop) S.copies.delete(k);
      }
      if (S.menu && S.menu.kind === 'phone' && S.menu.step === 'copies') drawMenu(); // its size
    });
  }

  /* The copy a screen can use: a live chat's (same connection) or a saved chat's (same transcript), else null. */
  function copyFor(screen, id) {
    if (screen === 'chat') return [...S.copies.values()].find((m) => m.src === 'live:' + id) || null;
    const m = S.copies.get(id);
    return m && m.src === 'saved' ? m : null;
  }

  /* A chat just opened: its copy shows at once (read only) while the PC is asked; the PC's answer replaces it or joins it. */
  /* A copy's lastActive becomes at least `at` (this phone opened its chat), in the list now and in the store in turn. Without it, a
     chat opened from its copy and left before the PC answered kept its old place and could be the one that goes. */
  function touchCopy(key, at) {
    const m = S.copies.get(key);
    if (!m || !(at > m.lastActive)) return;
    m.lastActive = at;
    const gen = S.copyGen;
    copyRun(async () => {
      if (gen !== S.copyGen) return;
      const rec = await idb('chats', 'readonly', (s) => s.get(key));
      if (!rec || gen !== S.copyGen || !(at > (Number(rec.lastActive) || 0))) return;
      rec.lastActive = at;
      await idb('chats', 'readwrite', (s) => s.put(rec));
    });
  }

  async function showCopy(screen, id) {
    const meta = copyFor(screen, id);
    if (!meta) return;
    touchCopy(meta.key, S.openedAt); // opened again: it counts as fresh even if you leave before the PC answers
    const rec = await idb('chats', 'readonly', (s) => s.get(meta.key));
    if (!rec || rec.src !== meta.src || rec.device !== deviceId() || !Array.isArray(rec.events)) return;
    if (S.screen !== screen || (screen === 'chat' ? S.chatId !== id || S.chat : S.savedKey !== id || S.saved)) return;
    const page = cacheOpen(rec, OLDER_BYTES);
    S.fromCopy = Number(rec.savedAt) || 0;
    if (screen === 'chat') {
      S.chat = {
        cached: true,
        copyKey: rec.key,
        id,
        title: rec.title,
        agent: rec.agent,
        project: rec.project,
        savedKey: '',
        cursor: rec.cursor,
        firstSeq: page.firstSeq,
        truncated: page.truncated,
        waiting: [],
        helpers: [],
        queue: { items: [] },
        unknown: [],
        busy: false,
        ready: false,
      };
      S.chatEvents = page.events;
      S.keepMin = page.events.length;
    } else {
      S.saved = { cached: true, key: rec.key, title: rec.title, agent: rec.agent, readOnly: rec.agent === 'OMP', history: true, events: page.events, firstSeq: page.firstSeq, truncated: page.truncated };
    }
    if (!S.chatMeta && rec.project) S.chatMeta = { project: rec.project, agent: rec.agent };
    S.scrollTo = 'end';
    draw();
  }

  /* A copy opened from the list (the PC can't be reached): its live chat, or its saved one, as it was saved. */
  function openCopy(meta) {
    const item = { project: meta.project, agent: meta.agent };
    if (meta.src.startsWith('live:')) openChat(meta.src.slice(5), meta.title, false, item);
    else openSaved(meta.key, meta.title, item);
  }

  /* Load earlier on screen can come from the copy (it reaches the first event shown, and has older ones). */
  function copyServes() {
    const live = S.screen === 'chat';
    const c = live ? S.chat : S.saved;
    if (!c || c.gone || !c.truncated) return false;
    const meta = copyFor(S.screen, live ? S.chatId : S.savedKey);
    const first = Number(c.firstSeq) || 0;
    return !!meta && meta.firstSeq > 0 && meta.firstSeq < first && meta.lastSeq >= first;
  }

  // ---- network ----
  class Offline extends Error {}
  async function call(method, path, body, timeoutMs) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs || TIMEOUT_MS);
    const headers = {};
    if (S.token) headers['X-AIB-Device'] = S.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetch(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
        cache: 'no-store',
        credentials: 'same-origin',
      });
    } catch {
      throw new Offline('unreachable');
    } finally {
      clearTimeout(timer);
    }
    // Tailscale Serve answers 502 when nothing listens behind it (AIB closed, the PC asleep, phone access off).
    if (response.status === 502 || response.status === 503 || response.status === 504) throw new Offline('down');
    let data = {};
    if (response.status !== 304) {
      try {
        data = await response.json();
      } catch {
        data = {};
      }
    }
    return { status: response.status, data };
  }

  function schedule(ms) {
    clearTimeout(S.timer);
    if (doc.visibilityState === 'hidden') return;
    S.timer = setTimeout(tick, ms);
  }

  async function tick() {
    if (doc.visibilityState === 'hidden') return;
    if (S.banner && S.banner.kind === 'turn' && Date.now() - S.banner.at >= BANNER_TURN_MS) {
      S.banner = null;
      draw();
    }
    try {
      if (!S.booted && S.device && inChat() && !(await bootQuiet())) return;
      if (S.screen === 'chat') await loadChat(false);
      else if (S.screen === 'saved') await loadSaved();
      else if (S.screen === 'home' || (S.offline && S.device)) await loadHome();
      else return;
      if (S.offline) {
        S.offline = false;
        draw();
        toast('Back online');
      }
      S.lastOk = Date.now();
    } catch (error) {
      if (!(error instanceof Offline)) throw error;
      goneOffline(error.message);
    }
    schedule(S.screen === 'chat' ? CHAT_MS : HOME_MS);
    markRead();
  }

  /* The chat on screen is read up to its newest event: tell the PC (its unread dot clears). Needs See chats. */
  function markRead() {
    if (S.screen !== 'chat' || !S.chat || S.chat.cached || S.offline || !S.scopes.includes('phone.read')) return;
    const d = doc.documentElement;
    const view = {
      visible: doc.visibilityState !== 'hidden',
      atEnd: root.innerHeight + root.scrollY >= Math.max(d.scrollHeight, doc.body ? doc.body.scrollHeight : 0) - 120,
    };
    const sent = S.readSent.id === S.chatId ? S.readSent : { id: S.chatId, seq: 0, at: 0 };
    const seq = readTarget(S.chat, view, sent, Date.now());
    if (!seq) return;
    S.readSent = { id: S.chatId, seq, at: Date.now() };
    call('POST', '/api/remote/read', { id: S.chatId, seq }).catch(() => {});
  }

  /* A chat that is not running: its saved messages (read only). It was started again (here or on the PC): open the live chat. */
  async function loadSaved() {
    const key = S.savedKey;
    const r = await call('GET', '/api/remote/saved?key=' + encodeURIComponent(key) + '&tail=' + TAIL);
    if (r.status === 401) return removed();
    if (takeNotices(r.data)) draw();
    if (key !== S.savedKey || S.screen !== 'saved') return;
    if (r.status === 404) {
      S.saved = { gone: true, title: S.saved ? S.saved.title : '' };
      draw();
      return;
    }
    if (r.status !== 200) throw new Offline('refused');
    const sig = (x, scopes) => JSON.stringify([x && x.events && x.events.length, x && x.lastActive, x && x.title, x && x.cached, scopes]);
    const before = sig(S.saved, S.scopes);
    takeScopes(r.data.scopes);
    if (r.data.live) return openChat(r.data.live, (S.saved && S.saved.title) || S.chatTitle);
    const next = r.data;
    const had = S.saved && !S.saved.gone && Array.isArray(S.saved.events) && S.saved.events.length ? S.saved : null;
    const hadLast = had ? Number(had.events[had.events.length - 1].seq) || 0 : 0;
    // what Load earlier (or the saved copy) brought in stays when it meets the new page (a saved chat only grows at its end)
    if (had && had.firstSeq && next.firstSeq && had.firstSeq < next.firstSeq && hadLast + 1 >= next.firstSeq) {
      next.events = mergeEvents(had.events.filter((e) => e.seq < next.firstSeq), next.events);
      next.firstSeq = had.firstSeq;
      next.truncated = had.truncated;
    }
    const changed = before !== sig(next, S.scopes);
    if (!S.saved || S.saved.gone) S.scrollTo = 'end';
    S.saved = next;
    S.fromCopy = 0;
    if (changed) draw();
    saveCopy();
  }

  /* Load earlier: the page before the first event shown (a live chat: by bytes from the PC's events; a saved chat: from its saved
     transcript), put in front by seq. The screen stays on what you were reading (the next draw keeps the distance to the end). */
  async function loadEarlier() {
    const live = S.screen === 'chat';
    const c = live ? S.chat : S.saved;
    if (S.older.busy || !c || c.gone || !c.truncated || !(Number(c.firstSeq) > 0)) return;
    const fromCopy = copyServes();
    if (S.offline && !fromCopy) return;
    const id = live ? S.chatId : S.savedKey;
    const first = Number(c.firstSeq);
    S.older = { busy: true, error: false };
    draw();
    // the saved copy first (it reaches the first event shown, so nothing is missing between them), then the PC
    const meta = fromCopy ? copyFor(S.screen, id) : null;
    const rec = meta ? await idb('chats', 'readonly', (s) => s.get(meta.key)) : null;
    const page = rec && rec.src === meta.src && rec.device === deviceId() ? cacheEarlier(rec, first, OLDER_BYTES) : null;
    let r = null;
    if (page) r = { status: 200, copy: true, data: { events: page.events, firstSeq: page.firstSeq, more: page.truncated, truncated: page.truncated } };
    else if (!S.offline) {
      try {
        r = live
          ? await call('GET', '/api/remote/chat?id=' + encodeURIComponent(id) + '&before=' + first + '&bytes=' + OLDER_BYTES)
          : await call('GET', '/api/remote/saved?key=' + encodeURIComponent(id) + '&tail=' + TAIL + '&before=' + first);
      } catch {
        r = null;
      }
    }
    const now = live ? S.chat : S.saved;
    if (S.screen !== (live ? 'chat' : 'saved') || (live ? S.chatId : S.savedKey) !== id || !now || now.gone || Number(now.firstSeq) !== first) {
      S.older = { busy: false, error: false }; // another chat, or it started again meanwhile: this page is not wanted
      return;
    }
    if (r && r.status === 401) return removed();
    if (!r || r.status !== 200 || !Array.isArray(r.data.events)) {
      S.older = { busy: false, error: true };
      draw();
      return;
    }
    const events = r.data.events.filter((e) => Number(e.seq) < first);
    const more = live ? !!r.data.more : !!r.data.truncated;
    if (!events.length && more) {
      S.older = { busy: false, error: true }; // the PC is still opening this chat: try again shortly
      draw();
      return;
    }
    const d = doc.documentElement;
    S.scrollTo = 'keep:' + Math.max(0, d.scrollHeight - root.scrollY);
    if (live) {
      S.chatEvents = mergeEvents(events, S.chatEvents);
      S.keepMin = S.chatEvents.length;
    } else S.saved.events = mergeEvents(events, S.saved.events);
    now.firstSeq = Number(r.data.firstSeq) || (events.length ? Number(events[0].seq) : first);
    now.truncated = more && now.firstSeq < first;
    S.older = { busy: false, error: false };
    draw();
    if (!r.copy) saveCopy();
  }

  /* Load earlier, in the chat above the first message: a button, "Loading…" while a page comes, or why it did not. */
  function earlierEl() {
    const p = el('p', 'ph-earlier');
    p.id = 'phEarlier';
    // one line whatever its state (the button stays, disabled while a page comes): the rows below never move
    if (S.older.error) p.append(el('span', '', "Couldn't load earlier messages. "));
    const words = S.older.busy ? 'Loading earlier messages…' : S.older.error ? 'Try again' : 'Load earlier messages';
    const b = button('ph-btn sm quiet', words, () => loadEarlier());
    b.id = 'phEarlierGo';
    b.disabled = S.older.busy || (S.offline && !copyServes());
    if (S.offline && !b.disabled) p.classList.add('ph-copy-ok'); // the saved copy has them: it works while the PC can't be reached
    p.append(b);
    return p;
  }

  /* Scrolled near the top of a chat with earlier messages: the next page comes by itself. */
  function nearTop() {
    if (S.screen !== 'chat' && S.screen !== 'saved') return;
    const c = S.screen === 'chat' ? S.chat : S.saved;
    if (!c || !c.truncated || S.older.busy || S.older.error || (S.offline && !copyServes())) return;
    if (root.scrollY > 300) return;
    const d = doc.documentElement;
    if (d.scrollHeight <= root.innerHeight) return; // nothing to scroll: the button is right there
    loadEarlier();
  }

  /* Show output: a step's output whole, from the PC (one event; a big one was clipped in the chat's events). */
  async function showOutput(seq) {
    const now = S.outputs[seq];
    if (now && now.state === 'open') {
      delete S.outputs[seq];
      draw();
      return;
    }
    if (now && now.state === 'loading') return;
    const id = S.chatId;
    S.outputs[seq] = { state: 'loading', text: '' };
    draw();
    let r = null;
    try {
      r = await call('GET', '/api/remote/event?id=' + encodeURIComponent(id) + '&seq=' + seq, undefined, UPLOAD_MS);
    } catch {
      r = null;
    }
    if (S.chatId !== id) return;
    if (r && r.status === 401) return removed();
    const text = r && r.status === 200 ? outputText(r.data.event) : null;
    S.outputs[seq] = text === null ? { state: 'error', text: '' } : { state: 'open', text: text || '(No output.)' };
    draw();
  }

  /* AIB stopped answering (or still does not): "Reconnecting…" first, then closed / can't reach (offlineView). */
  function goneOffline(why) {
    if (!S.offline) {
      S.offline = true;
      S.offlineSince = Date.now();
    }
    if (S.upd.phase === 'updating') S.upd.sawDown = true; // AIB went away for the update
    S.offlineWhy = why === 'down' ? 'down' : why === 'unreachable' ? 'unreachable' : S.offlineWhy || 'down';
    if (offlineView(S.offlineSince, Date.now(), S.offlineWhy, S.pcName, S.reconnectMs).kind !== S.offlineShown) draw();
  }

  /* News the PC held back because this phone is in hand (attention/presence.ts): inside a chat, a banner for another chat. On the
     chat list nothing (each card's state already says it). */
  const inChat = () => S.screen === 'chat' || S.screen === 'saved';
  function takeNotices(data) {
    if (!inChat()) {
      if (!S.banner) return false;
      S.banner = null;
      return true;
    }
    const next = bannerFrom(data && data.notices, S.screen === 'chat' ? S.chatId : '', S.banner);
    if (next === S.banner) return false;
    S.banner = next ? { ...next, at: Date.now() } : null;
    if (S.banner && S.banner.kind === 'turn') {
      const b = S.banner;
      setTimeout(() => {
        if (S.banner === b) {
          S.banner = null;
          draw();
        }
      }, BANNER_TURN_MS);
    }
    return true;
  }

  /* The banner tapped: that chat opens (at its waiting card, open, for Needs you). */
  function openBanner() {
    const b = S.banner;
    if (!b) return;
    S.banner = null;
    openChat(b.chat, b.title, b.kind === 'needs');
  }

  /* The banner's second line: the other chat's title, and for "needs you" what it asks (the home card's line), after it. */
  function bannerLine(b) {
    let ask = '';
    if (b.kind === 'needs') {
      const chats = S.home && Array.isArray(S.home.chats) ? S.home.chats : [];
      const c = chats.find((x) => x && x.id === b.chat);
      ask = c ? str(c.line) : '';
    }
    return ask ? b.title + ' · ' + ask : b.title;
  }

  function bannerEl() {
    const b = S.banner;
    const box = el('div', 'ph-banner ' + (b.kind === 'needs' ? 'need' : 'turn'));
    box.setAttribute('role', 'status');
    box.append(el('span', 'ph-dot ' + (b.kind === 'needs' ? 'need' : 'turn')));
    const open = button('ph-banner-open', '', openBanner);
    open.append(el('strong', '', b.text), el('span', '', bannerLine(b)));
    const close = button('ph-banner-close', '×', () => {
      S.banner = null;
      draw();
    });
    close.setAttribute('aria-label', 'Close');
    box.append(open, close);
    return box;
  }

  /* A short confirmation at the bottom of the screen ("Allowed once", "Back online"). Outside #app: a poll's draw never takes it. */
  let toastEl = null;
  let toastTimer = 0;
  function toast(text, undo) {
    S.toast = text;
    if (!toastEl) {
      toastEl = el('div', 'ph-toast');
      toastEl.id = 'phToast';
      toastEl.setAttribute('role', 'status');
      doc.body.append(toastEl);
    }
    toastEl.replaceChildren(el('span', '', text));
    if (undo) {
      // Archive and Delete: Undo brings the chat back (unarchive / restore), for a little longer than a plain toast
      const b = button('ph-toast-undo', 'Undo', () => {
        toastEl.hidden = true;
        undoOp(undo);
      });
      b.id = 'phUndo';
      toastEl.append(b);
    }
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      S.toast = '';
      toastEl.hidden = true;
    }, undo ? TOAST_MS * 3 : TOAST_MS);
  }

  /* The page is hidden (another app, the screen off): tell the PC this phone is no longer in hand (best effort). */
  function left() {
    if (!S.token || !S.device) return;
    try {
      root
        .fetch('/api/remote/left', {
          method: 'POST',
          keepalive: true,
          headers: { 'X-AIB-Device': S.token },
          credentials: 'same-origin',
          cache: 'no-store',
        })
        .catch(() => {});
    } catch {
      /* the PC finds out when the polls stop */
    }
  }

  async function loadHome() {
    const r = await call('GET', '/api/remote/home' + (S.homeRev ? '?rev=' + encodeURIComponent(S.homeRev) : ''));
    if (r.status === 401) return removed();
    if (r.status === 304) return;
    if (takeNotices(r.data) && S.screen !== 'home') draw();
    if (r.status !== 200) throw new Offline('refused');
    S.home = r.data;
    S.homeRev = r.data.revision || '';
    tidyNotifications(r.data);
    takeTheme(r.data);
    takeScopes(r.data.scopes);
    takeUpdate(r.data.update);
    if (r.data.pcName) S.pcName = r.data.pcName;
    if (S.screen === 'home') draw();
  }

  async function loadChat(fresh) {
    const after = !fresh && S.chat && !S.chat.cached ? S.chat.cursor : 0;
    const r = await call('GET', '/api/remote/chat?id=' + encodeURIComponent(S.chatId) + '&tail=' + TAIL + (after ? '&after=' + after : ''));
    if (r.status === 401) return removed();
    const noticed = takeNotices(r.data);
    if (r.status === 404) {
      // the saved copy of a connection that ended: the chat as saved on the PC (Continue this chat is there)
      if (S.chat && S.chat.cached && S.chat.copyKey) return openSaved(S.chat.copyKey, S.chat.title, S.chatMeta);
      S.chat = { gone: true, title: S.chat ? S.chat.title : '' };
      S.chatEvents = [];
      draw();
      return;
    }
    if (r.status !== 200) throw new Offline('refused');
    const c = r.data;
    let truncated = after ? S.chat.truncated : c.truncated;
    let firstSeq = after ? S.chat.firstSeq : c.firstSeq;
    const copy = S.chat && S.chat.cached && !c.reset ? S.chatEvents : null; // the saved copy on screen
    if (!after || c.reset || c.gap) {
      // opened, renumbered, or more new events than a delta carries (gap): start again from these
      S.chatEvents = c.events;
      truncated = c.truncated;
      firstSeq = c.firstSeq;
      S.keepMin = 0;
      const vFirst = c.events.length ? Number(c.events[0].seq) : 0;
      const cLast = copy && copy.length ? Number(copy[copy.length - 1].seq) : 0;
      if (vFirst && cLast && Number(copy[0].seq) < vFirst && vFirst <= cLast + 1) {
        // the saved copy's older events meet this page: they stay in front (what you were reading does not go)
        S.chatEvents = mergeEvents(copy.filter((e) => Number(e.seq) < vFirst), c.events);
        truncated = S.chat.truncated;
        firstSeq = S.chat.firstSeq;
        S.keepMin = S.chatEvents.length;
      }
    } else if (c.events.length) {
      // new events join by seq; older whole turns go past KEEP (never a reply or a run of steps cut in two)
      const kept = trimEvents(mergeEvents(S.chatEvents, c.events), Math.max(KEEP, S.keepMin));
      S.chatEvents = kept.events;
      if (kept.cut) {
        truncated = true;
        firstSeq = Number(kept.events[0].seq) || firstSeq;
      }
    }
    const sig = (x) =>
      JSON.stringify([x.state, x.needs, x.busy, x.steerable, x.ready, x.waiting, x.queue, x.unknown, x.scopes, x.helpers, x.project]);
    const first = !S.chat || !after;
    const changed = first || c.events.length || sig(c) !== sig(S.chat);
    const wasCopy = !!(S.chat && S.chat.cached);
    S.chat = { ...c, truncated, firstSeq };
    S.fromCopy = 0;
    takeScopes(c.scopes);
    const keys = new Set((c.waiting || []).map((w) => w.key || 'sign-in'));
    // A record of what you did stays once the request is gone; a card you opened or closed that is gone is forgotten.
    for (const k of Object.keys(S.reqOpened)) if (!keys.has(k)) delete S.reqOpened[k];
    if (S.actKey && !keys.has(S.actKey)) S.actKey = '';
    if (S.land) {
      // a notification (or the banner) brought you here: its first waiting card opens and comes into view
      S.land = '';
      const can = abilities(S.scopes);
      const w = (c.waiting || []).find((x) => actionable(x, can)) || (c.waiting || [])[0];
      if (w) {
        S.landKey = w.key || 'sign-in';
        S.scrollTo = 'req:' + S.landKey;
      }
    }
    if (first && !S.scrollTo && !wasCopy) S.scrollTo = 'end'; // a copy on screen: the reader's place stays
    if (S.editing && !((c.queue && c.queue.items) || []).some((i) => i.id === S.editing.messageId)) S.editing = null;
    if (S.editing && Date.now() - S.editing.renewed > 60000) renewEdit();
    if (first && c.savedKey) countArts(c.savedKey, c.id);
    if (S.newJob && S.newJob.id === S.chatId && S.newJob.state === 'opening') checkNewJob();
    if (S.screen === 'chat' && (changed || noticed)) draw();
    saveCopy();
  }

  /* What this device is, from the browser's own facts, never the window's width (a narrow app window on a desktop is still a
     computer): a mobile user agent (Android, iPhone, iPad, Mobile) is a phone; a fine pointer is a computer; a device with only a
     coarse pointer is a phone; otherwise a desktop user agent decides. */
  function guessKind(facts) {
    const ua = String((facts && facts.ua) || '');
    const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (facts && facts.iPadOS === true);
    if (mobile) return 'phone';
    if (facts && facts.fine) return 'computer';
    if (facts && facts.coarse) return 'phone';
    return 'computer';
  }
  function deviceFacts() {
    const mq = (q) => !!(root.matchMedia && root.matchMedia(q).matches);
    const nav = root.navigator || {};
    return {
      ua: nav.userAgent,
      fine: mq('(any-pointer: fine)') || mq('(pointer: fine)'),
      coarse: mq('(pointer: coarse)'),
      iPadOS: /Macintosh/.test(nav.userAgent || '') && (nav.maxTouchPoints || 0) > 1, // iPad asking for the desktop site
    };
  }
  /* Only pre-sets the Phone / Computer control on the PC's approve box: the approver decides (MF13). */
  function kindHint() {
    try {
      return guessKind(deviceFacts());
    } catch {
      return 'phone';
    }
  }

  /* Removed on the PC (401 not_paired): this origin keeps nothing (design v2 section 6, phase 1c): the device key, the page's own
     storage (drafts, picks) and the service worker's cached shell all go. The removed screen is drawn from memory. */
  async function removed() {
    S.token = '';
    S.device = null;
    wipeCopies(); // removed on the PC: its saved copies of chats go too
    await stored('device', null);
    await wipeOrigin();
    S.screen = 'removed';
    draw();
  }
  async function wipeOrigin() {
    try {
      root.localStorage.clear();
    } catch { /* not available */ }
    try {
      root.sessionStorage.clear();
    } catch { /* not available */ }
    try {
      if (root.caches) for (const name of await root.caches.keys()) await root.caches.delete(name);
    } catch { /* not available */ }
  }


  // ---- part 2 screens: the card menu, the phone's own menu (Theme), New chat, a chat's Artifacts page ----
  const THEME = root.AibThemes || null;
  /* The phone's theme now: the PC's (S.pcTheme) in the phone's light or dark, unless this phone picked one (localStorage). */
  function paintTheme() {
    const html = doc.documentElement;
    if (S.pcTheme) html.setAttribute('data-theme-pref', S.pcTheme);
    html.setAttribute('data-status-glyphs', S.pcSymbols ? 'on' : 'off');
    if (THEME && THEME.paintPhone) THEME.paintPhone(S.pcTheme || html.getAttribute('data-theme-pref') || 'teal-dark');
  }
  function takeTheme(data) {
    const d = obj(data);
    if (typeof d.pcTheme !== 'string') return;
    const symbols = d.pcSymbols === true;
    if (d.pcTheme === S.pcTheme && symbols === S.pcSymbols) return;
    S.pcTheme = d.pcTheme;
    S.pcSymbols = symbols;
    paintTheme();
  }
  function themePick() {
    return THEME && THEME.phonePick ? THEME.phonePick() : 'follow';
  }
  function setThemePick(v) {
    try {
      if (v === 'follow') root.localStorage.removeItem('aib-phone-theme');
      else root.localStorage.setItem('aib-phone-theme', v);
    } catch {
      /* storage blocked: for this visit only */
    }
    paintTheme();
    S.menu = null;
    drawMenu();
    toast('Theme saved on this phone');
  }
  const themeName = (id) => {
    if (id === 'system') return 'Match system';
    if (id === 'follow') return 'Follow PC';
    const t = THEME && THEME.THEMES.find((x) => x.id === id);
    return t ? t.label : id;
  };

  /* A sheet over the page (outside #app, so polls never redraw it away). */
  let menuEl = null;
  let menuFocus = null;
  function drawMenu() {
    const m = S.menu;
    if (!m) {
      if (menuEl) menuEl.remove();
      menuEl = null;
      if (menuFocus && menuFocus.isConnected) menuFocus.focus({ preventScroll: true });
      menuFocus = null;
      navSync();
      return;
    }
    if (!menuEl) menuFocus = doc.activeElement;
    const layer = el('div', 'ph-layer');
    layer.id = 'phMenu';
    const shade = button('ph-shade', '', closeMenu);
    shade.setAttribute('aria-label', 'Close menu');
    const sheet = el('div', 'ph-menu');
    sheet.setAttribute('role', 'menu');
    sheet.append(el('div', 'ph-grab'));
    if (m.kind === 'phone') phoneMenu(sheet, m);
    else if (m.kind === 'attach') attachMenu(sheet, m);
    else cardMenu(sheet, m);
    layer.append(shade, sheet);
    if (menuEl) menuEl.replaceWith(layer);
    else doc.body.append(layer);
    menuEl = layer;
    const first = sheet.querySelector('input, .ph-mi, .ph-btn');
    if (first && !sheet.contains(doc.activeElement)) first.focus({ preventScroll: true });
    navSync();
  }
  function closeMenu() {
    S.menu = null;
    drawMenu();
  }
  function menuItem(id, icon, label, onClick, extra) {
    const b = button('ph-mi' + (id === 'delete' ? ' danger' : ''), '', onClick);
    b.setAttribute('role', 'menuitem');
    b.dataset.mi = id;
    b.append(el('span', 'ph-mic', icon), el('span', 'ph-mlabel', label));
    if (extra) b.append(el('small', '', extra));
    return b;
  }
  function phoneMenu(sheet, m) {
    sheet.setAttribute('aria-label', 'This phone');
    const pick = themePick();
    if (m.step === 'install') {
      const kind = installKind(installFacts());
      const head = el('div', 'ph-mh');
      head.append(el('b', '', 'Install AIB'), el('span', '', 'On this phone'));
      const p = el('p', 'ph-mtext', installText(kind));
      p.id = 'phInstallText';
      sheet.append(head, p, menuItem('cancel', '', 'Close', closeMenu));
      return;
    }
    if (m.step === 'copies') {
      copiesMenu(sheet);
      return;
    }
    if (m.step !== 'theme') {
      const head = el('div', 'ph-mh');
      head.append(el('b', '', 'This phone'), el('span', '', 'Saved on this phone only'));
      sheet.append(head);
      sheet.append(
        menuItem('theme', '◐', 'Theme', () => {
          S.menu = { kind: 'phone', step: 'theme' };
          drawMenu();
        }, themeName(pick) + ' ›'),
      );
      sheet.append(
        menuItem('copies', '▤', 'Saved copies', () => {
          S.menu = { kind: 'phone', step: 'copies' };
          drawMenu();
        }, copiesWords() + ' ›'),
      );
      // Install AIB: hidden once it runs installed (or was just installed)
      if (installKind(installFacts()) !== 'installed') sheet.append(menuItem('install', '⤓', 'Install AIB', () => installNow()));
      sheet.append(menuItem('updates', '↻', 'Check for updates', () => void checkUpdates(), 'AIB on ' + S.pcName));
      sheet.append(menuItem('cancel', '', 'Cancel', closeMenu));
      return;
    }
    const now = THEME ? THEME.phoneTheme(S.pcTheme, pick, matchLight()) : '';
    const head = el('div', 'ph-mh');
    head.append(el('b', '', 'Theme on this phone'), el('span', '', 'Now showing: ' + themeName(now)));
    sheet.append(head);
    const row = (v, label, sub) => {
      const b = button('ph-mi', '', () => setThemePick(v));
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', pick === v ? 'true' : 'false');
      b.dataset.pick = v; // not data-theme: that attribute would paint the row in that theme's colours
      const text = el('span', 'ph-mlabel', label);
      if (sub) text.append(el('span', 'ph-msub', sub));
      b.append(el('span', 'ph-mic', pick === v ? '✓' : ''), text);
      return b;
    };
    sheet.append(
      row('follow', 'Follow PC', 'The PC’s theme (' + themeName(S.pcTheme || 'teal-dark') + '), in this phone’s light or dark setting.'),
      row('system', 'Match system', 'AIB teal, light or dark like this phone.'),
    );
    let group = '';
    for (const t of THEME ? THEME.THEMES : []) {
      if (t.group !== group) {
        group = t.group;
        sheet.append(el('p', 'ph-mgroup', group));
      }
      sheet.append(row(t.id, t.label));
    }
  }
  /* "2 chats · 340 KB", or "None": the saved copies on this phone. */
  function copiesWords() {
    const n = S.copies.size;
    if (!n) return 'None';
    const bytes = [...S.copies.values()].reduce((t, m) => t + m.size, 0);
    return n + (n === 1 ? ' chat' : ' chats') + ' · ' + sizeWords(bytes);
  }
  /* This phone's menu → Saved copies: what is kept, where, how it goes; Forget cached chats. */
  function copiesMenu(sheet) {
    const head = el('div', 'ph-mh');
    head.append(el('b', '', 'Saved copies'), el('span', '', 'Now: ' + copiesWords()));
    sheet.append(head);
    const p = el('p', 'ph-mtext');
    p.id = 'phCopiesText';
    p.textContent =
      'This phone keeps copies of up to ' + CACHE_CHATS + ' chats you opened recently (about 2 MB each), so you can read them when ' +
      S.pcName + " can't be reached. They are stored in this browser's storage for the AIB page, not encrypted (the key that pairs " +
      'this phone is stored the same way). They are deleted when you tap Forget cached chats, when this phone is removed on ' + S.pcName +
      ', or when Keep saved copies is turned off for this phone there (once the phone reaches it again).';
    sheet.append(p);
    if (S.booted && !S.scopes.includes(CACHE_FLAG)) {
      const off = el('p', 'ph-mtext', 'Off for this phone. To turn it on: AIB on ' + S.pcName + ' → Settings → Remote control → this phone → Keep saved copies of recent chats.');
      off.id = 'phCopiesOff';
      sheet.append(off);
    }
    const forget = menuItem('forget', '×', 'Forget cached chats', () => {
      wipeCopies();
      S.menu = null;
      drawMenu();
      if (S.screen === 'offline') draw(); // its list of copies goes
      toast('Saved copies deleted');
    });
    forget.classList.add('danger');
    forget.disabled = !S.copies.size;
    sheet.append(forget, menuItem('cancel', '', 'Close', closeMenu));
  }
  const matchLight = () => {
    try {
      return !!(root.matchMedia && root.matchMedia('(prefers-color-scheme: light)').matches);
    } catch {
      return false;
    }
  };

  /* The card menu of one chat (⋯ or a long press on its card). */
  function openCardMenu(item) {
    if (S.menu || !item) return;
    S.menu = { kind: 'card', item, step: 'list', name: item.title, error: '' };
    drawMenu();
  }
  function cardMenu(sheet, m) {
    const item = m.item;
    const c = obj(item.chat);
    const live = item.kind === 'live';
    const can = abilities(S.scopes);
    sheet.setAttribute('aria-label', item.title);
    const head = el('div', 'ph-mh');
    const w = live ? stateWords(c) : stateWords({ notRunning: true });
    const sub = el('span', '');
    sub.append(projectLine(item.project, [str(item.agent), w.text]));
    head.append(el('b', '', item.title), sub);
    sheet.append(head);
    if (m.error) {
      const err = el('p', 'ph-error', m.error);
      err.setAttribute('role', 'alert');
      sheet.append(err);
    }
    const key = live ? c.key : c.key;
    if (m.step === 'rename') {
      const label = el('label', 'ph-mtext', 'New name');
      label.htmlFor = 'phRename';
      const input = el('input', 'ph-tin');
      input.id = 'phRename';
      input.type = 'text';
      input.maxLength = 200;
      input.value = m.name;
      input.addEventListener('input', () => (m.name = input.value));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          chatOp('rename', item, { name: m.name });
        }
      });
      const row = el('div', 'ph-mbtns two');
      row.append(
        button('ph-btn quiet', 'Cancel', () => {
          m.step = 'list';
          drawMenu();
        }),
        button('ph-btn', 'Save', () => chatOp('rename', item, { name: m.name })),
      );
      sheet.append(label, input, row);
      return;
    }
    if (m.step === 'archive') {
      sheet.append(
        el(
          'p',
          'ph-mtext',
          '“' + item.title + '” is running on ' + S.pcName + '. Archiving moves it out of your lists; it never stops the chat on its own. ' +
            'Find it again under Archived on your PC.',
        ),
      );
      const row = el('div', 'ph-mbtns');
      const keep = button('ph-btn', 'Keep running and archive', () => chatOp('archive', item, { end: false }));
      keep.dataset.how = 'keep';
      row.append(keep);
      if (archiveChoices(true, can).includes('end')) {
        const end = button('ph-btn quiet', 'End its session and archive', () => chatOp('archive', item, { end: true }));
        end.dataset.how = 'end';
        row.append(end);
      } else
        row.append(
          el('p', 'ph-note', 'Ending its session from this phone needs “Send messages, stop turns and continue chats” (Settings → Remote control on your PC).'),
        );
      row.append(
        button('ph-btn quiet', 'Cancel', () => {
          m.step = 'list';
          drawMenu();
        }),
      );
      sheet.append(row);
      return;
    }
    if (m.step === 'delete') {
      const blocked = deleteBlocked(live, can);
      const p = el('p', 'ph-mtext');
      p.id = 'phDeleteText';
      p.textContent = blocked
        ? '“' + item.title + '” is running. Deleting it from this phone ends its session first, which needs “Send messages, stop turns ' +
          'and continue chats” on for this phone (Settings → Remote control on your PC). You can delete it here once it has stopped, or archive it and keep it running.'
        : deleteText(item.title, live, S.pcName, can);
      sheet.append(p);
      const row = el('div', 'ph-mbtns');
      if (!blocked) {
        const del = button('ph-btn danger', 'Delete', () => chatOp('delete', item, {}));
        del.id = 'phDeleteGo';
        row.append(del);
      }
      row.append(
        button('ph-btn quiet', blocked ? 'Back' : 'Cancel', () => {
          m.step = 'list';
          drawMenu();
        }),
      );
      sheet.append(row);
      return;
    }
    for (const id of menuItems(item)) {
      if (id === 'arts') {
        const n = S.artCount[key];
        sheet.append(menuItem('arts', '▤', 'View artifacts', () => openArts(item, 'home'), n == null ? '' : String(n)));
      } else if (id === 'read') sheet.append(menuItem('read', '○', 'Mark as read', () => chatOp('mark', item, { read: true })));
      else if (id === 'unread') sheet.append(menuItem('unread', '●', 'Mark as unread', () => chatOp('mark', item, { read: false })));
      else if (id === 'handled') sheet.append(menuItem('handled', '✓', 'Mark handled', () => chatOp('handled', item, {})));
      else if (id === 'rename')
        sheet.append(
          menuItem('rename', '✎', 'Rename', () => {
            m.step = 'rename';
            m.name = item.title;
            drawMenu();
          }),
        );
      else if (id === 'archive')
        sheet.append(
          menuItem('archive', '⇩', 'Archive', () => {
            if (live) {
              m.step = 'archive';
              drawMenu();
            } else chatOp('archive', item, { end: false });
          }),
        );
      else if (id === 'delete')
        sheet.append(
          menuItem('delete', '🗑', 'Delete…', () => {
            m.step = 'delete';
            drawMenu();
          }),
        );
    }
    sheet.append(menuItem('cancel', '', 'Cancel', closeMenu));
  }

  /* One card menu action on the PC. op: rename | mark | handled | archive | delete. */
  async function chatOp(op, item, extra) {
    const m = S.menu;
    if (!m || m.busy) return;
    const key = item.chat.key;
    const path = op === 'rename' ? 'rename' : op === 'mark' ? 'mark' : 'chat-op';
    const body = op === 'rename' || op === 'mark' ? { key, ...extra } : { key, op, ...extra };
    m.busy = true;
    m.error = '';
    let r = null;
    try {
      r = await call('POST', '/api/remote/' + path, body);
    } catch {
      r = null;
    }
    m.busy = false;
    if (r && r.status === 401) {
      closeMenu();
      return removed();
    }
    if (!r || r.status !== 200) {
      m.error = r ? r.data.error || 'That did not work. Try again.' : "Can't reach " + S.pcName + '. Nothing was changed.';
      if (S.menu === m) drawMenu();
      return;
    }
    closeMenu();
    S.homeRev = '';
    if (op === 'rename') toast('Renamed');
    else if (op === 'mark') toast(extra.read ? 'Marked as read' : 'Marked as unread');
    else if (op === 'handled') toast('Marked handled');
    else if (op === 'archive') toast('Archived “' + item.title + '”', { key, op: 'unarchive' });
    else if (op === 'delete') toast('Deleted “' + item.title + '”', { key, op: 'restore' });
    if ((op === 'archive' || op === 'delete') && S.screen !== 'home') goHome();
    else {
      clearTimeout(S.timer);
      tick();
    }
  }
  /* Undo on the toast after Archive or Delete: unarchive / restore (no restart). */
  async function undoOp(u) {
    let r = null;
    try {
      r = await call('POST', '/api/remote/chat-op', { key: u.key, op: u.op });
    } catch {
      r = null;
    }
    if (!r || r.status !== 200) toast(r ? r.data.error || 'That did not work.' : "Can't reach " + S.pcName + '.');
    else toast(u.op === 'restore' ? 'Restored' : 'Back in your chats');
    S.homeRev = '';
    clearTimeout(S.timer);
    tick();
  }

  /* Long press (and right-click on a PC browser) on a card opens its menu; the press does not also open the chat. */
  let pressTimer = 0;
  let pressed = false;
  app.addEventListener('pointerdown', (e) => {
    pressed = false;
    const ic = e.target && e.target.closest ? e.target.closest('.ph-icard[data-snooze]') : null;
    if (ic && !(e.target.closest && e.target.closest('button'))) {
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        pressed = true;
        S.snoozeFor = ic.dataset.key;
        draw();
      }, 550);
      return;
    }
    const card = e.target && e.target.closest ? e.target.closest('[data-menu-key]') : null;
    if (!card) return;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      pressed = true;
      openCardMenu(cardItems.get(card.dataset.menuKey));
    }, 550);
  });
  for (const n of ['pointerup', 'pointercancel', 'pointerleave', 'pointermove'])
    app.addEventListener(n, (e) => {
      if (n === 'pointermove' && Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0) < 6) return;
      clearTimeout(pressTimer);
    });
  app.addEventListener(
    'click',
    (e) => {
      if (!pressed) return;
      pressed = false;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  app.addEventListener('contextmenu', (e) => {
    const ic = e.target && e.target.closest ? e.target.closest('.ph-icard[data-snooze]') : null;
    if (ic) {
      e.preventDefault();
      clearTimeout(pressTimer);
      S.snoozeFor = ic.dataset.key;
      draw();
      return;
    }
    const card = e.target && e.target.closest ? e.target.closest('[data-menu-key]') : null;
    if (!card) return;
    e.preventDefault();
    clearTimeout(pressTimer);
    openCardMenu(cardItems.get(card.dataset.menuKey));
  });
  /* menu key -> the home item it belongs to (filled as home draws its cards). */
  const cardItems = new Map();

  // ---- New chat ----
  function openNew() {
    if (!abilities(S.scopes).start) return;
    S.screen = 'new';
    S.nc = { project: '', agent: '', model: '', mode: '', projects: null, agents: [], lists: null, error: '', starting: false, loadError: '' };
    S.ncText = S.ncText || '';
    draw();
    root.scrollTo(0, 0);
    clearTimeout(S.timer);
    loadNewOptions();
  }
  async function loadNewOptions() {
    const asked = S.nc;
    let r = null;
    let why = '';
    const started = Date.now();
    try {
      r = await call('GET', '/api/remote/new/options', undefined, OPTIONS_MS);
    } catch (error) {
      why = error instanceof Offline ? error.message : 'unreachable';
    }
    const nc = S.nc;
    if (!nc || nc !== asked || S.screen !== 'new') return;
    if (r && r.status === 401) return removed();
    if (!r || r.status !== 200) {
      nc.loadError = r
        ? r.data.error || 'The projects could not be read.'
        : why === 'down'
        ? 'AIB on ' + S.pcName + ' is not answering right now.'
        : Date.now() - started >= OPTIONS_MS - 500
        ? S.pcName + ' took too long to answer.'
        : "Can't reach " + S.pcName + '.';
      draw();
      return;
    }
    nc.projects = Array.isArray(r.data.projects) ? r.data.projects : [];
    nc.allAgents = Array.isArray(r.data.agents) ? r.data.agents : [];
    nc.agents = nc.allAgents;
    draw();
  }
  function pickProject(p) {
    const nc = S.nc;
    nc.project = p.id;
    nc.agents = projectAgents(p, nc.allAgents || nc.agents); // a WSL project: its distro's switches
    const def = nc.agents.find((a) => a.id === p.agent && a.ok) || nc.agents.find((a) => a.ok);
    nc.agent = def ? def.id : '';
    nc.error = '';
    loadLists();
    draw();
  }
  function pickAgent(a) {
    if (!a.ok) return;
    S.nc.agent = a.id;
    S.nc.error = '';
    loadLists();
    draw();
  }
  let listsTimer = 0;
  async function loadLists(again) {
    const nc = S.nc;
    clearTimeout(listsTimer);
    if (!nc || !nc.project || !nc.agent) return;
    const want = nc.project + '|' + nc.agent;
    if (!again) {
      nc.lists = null;
      nc.model = '';
      nc.mode = '';
    }
    let r = null;
    try {
      r = await call('GET', '/api/remote/new/options?project=' + encodeURIComponent(nc.project) + '&agent=' + encodeURIComponent(nc.agent));
    } catch {
      r = null;
    }
    if (S.nc !== nc || S.screen !== 'new' || nc.project + '|' + nc.agent !== want) return;
    if (!r || r.status !== 200) {
      nc.lists = { model: null, mode: null, loading: false };
      draw();
      return;
    }
    const first = !nc.lists || (!nc.lists.model && !nc.lists.mode);
    nc.lists = { model: r.data.model || null, mode: r.data.mode || null, loading: !!r.data.loading };
    if (first) {
      // what the chat starts with: your saved default, else the agent's own (shown picked; sent only when you pick another)
      const shown = (l) => (l ? l.default || l.current || '' : '');
      nc.model = shown(nc.lists.model);
      nc.mode = shown(nc.lists.mode);
    }
    draw();
    if (nc.lists.loading && !nc.lists.model && !nc.lists.mode && (nc.tries = (nc.tries || 0) + 1) < 20)
      listsTimer = setTimeout(() => loadLists(true), 2500);
  }
  function pills(kind, list, picked, onPick) {
    const box = el('div', 'ph-pills');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', kind === 'model' ? 'Model' : 'Mode');
    for (const c of list.choices) {
      const b = button('ph-pill', '', () => onPick(c.value));
      b.dataset[kind] = c.value;
      b.setAttribute('aria-pressed', picked === c.value ? 'true' : 'false');
      b.append(doc.createTextNode(c.name));
      if (c.value === (list.default || list.current)) b.append(el('small', '', 'default'));
      box.append(b);
    }
    return box;
  }
  function drawNew() {
    const nc = S.nc || {};
    const h = header('New chat', { back: goHome, backLabel: 'Chats', sub: 'Runs on ' + S.pcName, chip: liveChip() });
    const parts = [h];
    if (S.offline) parts.push(offlineBox());
    const body = el('main', 'ph-new' + (S.offline ? ' ph-stale' : ''));
    body.append(el('p', 'ph-ncs', '1 · Project'));
    const project = (nc.projects || []).find((p) => p.id === nc.project);
    if (nc.loadError) {
      const err = el('p', 'ph-error', nc.loadError);
      err.id = 'phNcLoadError';
      err.setAttribute('role', 'alert');
      const again = button('ph-btn sm', 'Try again', () => {
        nc.loadError = '';
        nc.projects = null;
        draw();
        loadNewOptions();
      });
      again.id = 'phNcRetry';
      body.append(err, again);
    } else if (!nc.projects) body.append(el('p', 'ph-empty', 'Loading your projects…'));
    else if (!project) {
      if (!nc.projects.length) body.append(el('p', 'ph-empty', 'No projects in AIB on ' + S.pcName + ' yet. Add one there first.'));
      for (const p of nc.projects) {
        const b = button('ph-pick', '', () => pickProject(p));
        b.dataset.project = p.id;
        const dot = el('span', 'ph-pdot big');
        dot.style.background = projectColor(p.color);
        const t = el('span', 'ph-pt');
        t.append(el('b', '', p.name), el('span', '', p.chats + (p.chats === 1 ? ' chat' : ' chats')));
        b.append(dot, t);
        body.append(b);
      }
      body.append(el('p', 'ph-note', 'New projects (a new folder) are added in AIB on your PC.'));
    } else {
      const chosen = el('div', 'ph-chosen');
      const dot = el('span', 'ph-pdot big');
      dot.style.background = projectColor(project.color);
      const t = el('span', 'ph-pt');
      t.append(el('b', '', project.name), el('span', '', project.chats + (project.chats === 1 ? ' chat' : ' chats')));
      const change = button('ph-btn sm quiet', 'Change', () => {
        nc.project = '';
        nc.agent = '';
        nc.lists = null;
        nc.agents = nc.allAgents || nc.agents;
        draw();
      });
      change.id = 'phNcChange';
      chosen.append(dot, t, change);
      body.append(chosen, el('p', 'ph-ncs', '2 · Agent'));
      let lastGroup = '';
      for (const a of nc.agents) {
        if (a.group && a.group !== lastGroup) body.append(el('p', 'ph-note ph-group', a.group)); // "Model servers"
        lastGroup = a.group || '';
        const b = button('ph-pick', '', () => pickAgent(a));
        b.dataset.agent = a.id;
        b.disabled = !a.ok;
        b.setAttribute('aria-pressed', nc.agent === a.id ? 'true' : 'false');
        const tt = el('span', 'ph-pt');
        const name = el('b', '', a.name);
        // Beta, limited (words from the PC: server/agents/tiers.ts): the label by the name, the limits under it. Full tier: nothing.
        const limited = a.tier === 'limited' && a.tierLabel;
        if (limited) name.append(el('span', 'ph-tag', a.tierLabel));
        else if (a.beta && !a.tier) name.append(el('span', 'ph-tag', 'Beta'));
        tt.append(name, el('span', '', !a.ok ? a.why || a.reason : a.id === project.agent ? 'Default for ' + project.name : ''));
        if (limited && a.tierLimits) tt.append(el('span', 'ph-limits', a.tierLimits));
        b.append(tt);
        if (nc.agent === a.id) b.append(el('span', 'ph-mark', '✓ Picked'));
        body.append(b);
      }
      const agent = nc.agents.find((a) => a.id === nc.agent);
      if (agent && agent.ok) {
        const lists = nc.lists;
        body.append(el('p', 'ph-ncs', '3 · Model'));
        if (!lists) body.append(el('p', 'ph-note', 'Reading ' + agent.name + '’s models…'));
        else if (lists.model) body.append(pills('model', lists.model, nc.model, (v) => ((nc.model = v), draw())));
        else body.append(el('p', 'ph-note', lists.loading ? 'Asking ' + agent.name + ' for its models…' : agent.name + ' uses its own model.'));
        body.append(el('p', 'ph-ncs', '4 · Mode'));
        if (lists && lists.mode) body.append(pills('mode', lists.mode, nc.mode, (v) => ((nc.mode = v), draw())));
        else if (lists) body.append(el('p', 'ph-note', lists.loading ? 'Asking ' + agent.name + ' for its modes…' : agent.name + ' uses its own mode.'));
        const defs = el('div', 'ph-defs');
        defs.append(
          doc.createTextNode('“default” marks your defaults for '),
          el('b', '', agent.name),
          doc.createTextNode(' in '),
          el('b', '', project.name),
          doc.createTextNode('. A change here is for this chat only; your defaults stay as they are.'),
        );
        body.append(defs);
      }
    }
    parts.push(body);
    const ready = !!(project && nc.agents.some((a) => a.id === nc.agent && a.ok));
    const bottom = el('form', 'ph-bottom ph-newbottom');
    bottom.id = 'phNewBottom';
    bottom.noValidate = true;
    bottom.append(el('p', 'ph-ncs', '5 · First message'));
    const ta = el('textarea', 'ph-input');
    ta.id = 'phNewPrompt';
    ta.rows = 2;
    ta.disabled = !ready || nc.starting;
    ta.placeholder = ready ? 'What should ' + (nc.agents.find((a) => a.id === nc.agent) || {}).name + ' do?' : 'Pick a project and an agent first';
    ta.setAttribute('aria-label', 'First message');
    ta.value = S.ncText || '';
    on(ta, 'input', (e) => {
      S.ncText = e.currentTarget.value;
      const go = doc.getElementById('phNewStart');
      if (go) go.disabled = !newChatReady(S.nc, S.ncText, S.attach.new.length) || S.nc.starting || S.offline || S.attachBusy.new > 0;
    });
    bottom.append(chipsEl('new'));
    const nrow = el('div', 'ph-composer-row');
    const clip = attachButton('new');
    clip.disabled = !ready || nc.starting;
    nrow.append(clip, ta);
    bottom.append(nrow);
    if (nc.error) {
      const err = el('p', 'ph-error', nc.error);
      err.id = 'phNewError';
      err.setAttribute('role', 'alert');
      bottom.append(err);
    }
    const go = el('button', 'ph-btn', nc.starting ? 'Starting…' : 'Start chat');
    go.type = 'submit';
    go.id = 'phNewStart';
    go.disabled = !newChatReady(nc, S.ncText, S.attach.new.length) || nc.starting || S.offline || S.attachBusy.new > 0;
    bottom.append(go);
    on(bottom, 'submit', (e) => {
      e.preventDefault();
      startNew();
    });
    parts.push(bottom);
    return parts;
  }
  async function startNew() {
    const nc = S.nc;
    if (!nc || nc.starting) return;
    const text = S.ncText || '';
    const items = S.attach.new;
    const problem = firstMessageProblem(text, items.length);
    if (problem) {
      nc.error = problem;
      return draw();
    }
    if (!newChatReady(nc, text, items.length) || S.attachBusy.new) return;
    nc.starting = true;
    nc.error = '';
    draw();
    // one id for this Start and every retry of it: the PC answers a repeat with the chat the first one started (never a second)
    const cmid = nc.cmid || (nc.cmid = newMessageId());
    const body = { project: nc.project, agent: nc.agent, text, clientMessageId: cmid };
    if (items.length) body.attachments = attachBody(items);
    const model = pickToSend(nc.lists && nc.lists.model, nc.model);
    const mode = pickToSend(nc.lists && nc.lists.mode, nc.mode);
    if (model) body.model = model;
    if (mode) body.mode = mode;
    let r = null;
    try {
      r = await call('POST', '/api/remote/new', body, items.length ? UPLOAD_MS : TIMEOUT_MS);
    } catch {
      r = null;
    }
    if (S.nc !== nc) return;
    nc.starting = false;
    if (r && r.status === 401) return removed();
    if (!r || r.status !== 200 || !r.data.id) {
      // refused or failed on the PC: nothing started, the next Start is a new one; no answer: it may have started (same id again)
      if (r) nc.cmid = '';
      nc.error = r
        ? r.data.error || 'That did not work. Try again.'
        : "Can't reach " + S.pcName + '. The chat may have started there: check your chats, or try again (it will not start twice).';
      return draw();
    }
    const project = nc.projects.find((p) => p.id === nc.project) || {};
    const agent = nc.agents.find((a) => a.id === nc.agent) || {};
    const name = (list, v) => ((list && list.choices.find((c) => c.value === v)) || {}).name || '';
    const picks = [agent.name, name(nc.lists && nc.lists.model, nc.model), name(nc.lists && nc.lists.mode, nc.mode)].filter(Boolean);
    S.ncText = '';
    S.nc = null;
    S.attach.new = [];
    S.attachNote.new = '';
    const id = r.data.id;
    const title = text.trim() || (items[0] && items[0].name) || 'New chat';
    openChat(id, title.length > 60 ? title.slice(0, 58) + '…' : title, false, { project, agent: agent.name });
    S.newJob = {
      id,
      text,
      items, // the first message's pictures and files, back in the box if the PC holds the message
      cmid,
      state: 'opening',
      error: '',
      note: 'Started from this phone in ' + (project.name || 'a project') + ' with ' + picks.join(' · ') + '.',
    };
    draw();
  }
  /* The chat this phone just started: its first message's fate (GET /api/remote/new) while it opens. */
  async function checkNewJob() {
    const j = S.newJob;
    if (!j || j.id !== S.chatId || j.state !== 'opening') return;
    let r = null;
    try {
      r = await call('GET', '/api/remote/new?id=' + encodeURIComponent(j.id));
    } catch {
      return;
    }
    if (S.newJob !== j) return;
    if (r.status === 404) {
      // AIB on the PC no longer knows this start (it restarted): the chat's own events say whether the message went
      if (firstMessageFate(j, S.chatEvents) === 'sent') {
        j.state = 'sent';
        j.error = '';
      } else {
        j.state = 'gone';
        j.error = 'AIB restarted on ' + S.pcName + ' before your first message went. It is in the box below: send it.';
        S.draft = j.text;
        S.attach.chat = j.items || [];
        S.actError = j.error;
        S.actKey = '';
      }
      draw();
      return;
    }
    if (r.status !== 200) return;
    const st = str(r.data.state);
    if (st === 'opening') return;
    j.state = st;
    if (r.data.warning) toast(str(r.data.warning).slice(0, 160));
    if (st === 'sent') {
      j.error = '';
      S.scrollTo = 'end';
    } else {
      j.error = str(r.data.error) || 'Your first message was not sent.';
      S.draft = j.text;
      S.attach.chat = j.items || [];
      S.actError = j.error;
      S.actKey = '';
    }
    draw();
  }

  // ---- a chat's Artifacts page ----
  function openArts(item, from) {
    closeMenu();
    const c = obj(item.chat);
    showArts(
      { key: c.key, id: item.kind === 'live' ? c.id : '', title: item.title, agent: item.agent, from },
      from === 'chat' ? { id: S.chatId, title: S.chatTitle, meta: S.chatMeta } : null,
    );
  }
  /* arts: {key, id, title, agent, from}; back: the chat its Back goes to, or null (home). */
  function showArts(arts, back) {
    S.arts = { ...arts, list: null, error: '' };
    S.artsBack = back;
    S.filterOpen = false;
    S.screen = 'arts';
    draw();
    root.scrollTo(0, 0);
    clearTimeout(S.timer);
    loadArts();
  }
  async function loadArts() {
    const a = S.arts;
    if (!a) return;
    let r = null;
    try {
      r = await call('GET', '/api/remote/artifacts?key=' + encodeURIComponent(a.key) + (a.id ? '&id=' + encodeURIComponent(a.id) : ''));
    } catch {
      r = null;
    }
    if (S.arts !== a) return;
    if (r && r.status === 401) return removed();
    if (!r || r.status !== 200) {
      a.error = r ? r.data.error || 'The artifacts could not be read.' : "Can't reach " + S.pcName + '.';
      a.list = a.list || [];
    } else {
      a.list = Array.isArray(r.data.artifacts) ? r.data.artifacts : [];
      a.error = '';
      S.artCount[a.key] = a.list.length;
    }
    draw();
  }
  /* The ▤ count in a chat's header: read once when the chat opens (never on home polls). */
  async function countArts(key, id) {
    if (!key) return;
    let r = null;
    try {
      r = await call('GET', '/api/remote/artifacts?key=' + encodeURIComponent(key) + (id ? '&id=' + encodeURIComponent(id) : ''));
    } catch {
      return;
    }
    if (r.status !== 200 || !Array.isArray(r.data.artifacts)) return;
    const before = S.artCount[key];
    S.artCount[key] = r.data.artifacts.length;
    if (before !== S.artCount[key] && S.screen === 'chat') draw();
  }
  function artsBack() {
    const b = S.artsBack;
    S.arts = null;
    S.artsBack = null;
    if (b && b.id) return openChat(b.id, b.title, false, b.meta);
    goHome();
  }
  function drawArts() {
    const a = S.arts || {};
    const list = a.list || [];
    const h = header('Artifacts' + (a.list ? ' · ' + list.length : ''), {
      back: artsBack,
      backLabel: a.from === 'chat' ? 'Chat' : 'Chats',
      sub: a.title || '',
      chip: liveChip(),
    });
    const parts = [h];
    if (S.offline) parts.push(offlineBox());
    const body = el('main', 'ph-arts' + (S.offline ? ' ph-stale' : ''));
    if (a.error) body.append(el('p', 'ph-error', a.error));
    if (!a.list) body.append(el('p', 'ph-empty', 'Loading…'));
    else if (!list.length && !a.error) {
      const empty = el('div', 'ph-empty-box');
      empty.id = 'phArtsEmpty';
      empty.append(
        el('b', '', 'No artifacts yet'),
        el('span', '', 'When ' + (a.agent || 'the agent') + ' makes a page, picture, table or document in this chat, it shows up here.'),
      );
      body.append(empty);
    } else {
      const now = Date.now();
      for (const x of list) {
        const here = x.kind !== 'pdf' && !!S.artifacts;
        const card = button('ph-art', '', () => openArtifact(x.id, 0, x));
        card.dataset.artifact = x.id;
        const text = el('span', 'ph-art-text');
        const when = x.updatedAt ? ago(new Date(x.updatedAt * 1000).toISOString(), now) : '';
        text.append(
          el('b', 'ph-art-title', x.title),
          el(
            'span',
            'ph-art-kind',
            [
              artifactKind(x.kind),
              'v' + x.version,
              x.versions > 1 ? x.versions + ' versions' : '',
              when ? (when === 'now' ? 'now' : when + ' ago') : '',
              x.archived ? 'archived' : '',
              here ? '' : 'open on your PC',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        );
        card.append(el('span', 'ph-art-icon', ART_BADGE[x.kind] || 'FILE'), text);
        body.append(card);
      }
    }
    parts.push(body);
    return parts;
  }

  // ---- screens ----
  /* The header: Back (in a chat), the title with a line under it, and a chip on the right. opts: {back, sub (text or node), chip:
     [text, tone], extra (a node under the sub line)} */
  function header(title, opts) {
    const o = opts || {};
    const h = el('header', 'ph-head');
    if (o.back) {
      const b = button('ph-back', '', o.back);
      const label = o.backLabel || 'Chats';
      b.append(el('span', 'ph-chev', '‹'), doc.createTextNode(label));
      b.setAttribute('aria-label', label === 'Chats' ? 'Back to all chats' : 'Back to ' + label.toLowerCase());
      b.id = 'phBack';
      h.append(b);
    }
    const tt = el('div', 'ph-tt');
    const h1 = el('h1', '', title);
    tt.append(h1);
    if (o.sub) {
      const sub = el('span', 'ph-sub');
      if (typeof o.sub === 'string') sub.textContent = o.sub;
      else sub.append(o.sub);
      tt.append(sub);
    }
    if (o.extra) tt.append(o.extra);
    h.append(tt);
    for (const t of o.tools || []) if (t) h.append(t);
    if (o.chip) {
      if (o.chip[2]) {
        const cb = button('ph-chip ' + o.chip[1], o.chip[0], o.chip[2]);
        cb.id = 'phChip';
        h.append(cb);
      } else h.append(el('span', 'ph-chip ' + o.chip[1], o.chip[0]));
    }
    for (const t of o.after || []) if (t) h.append(t);
    return h;
  }

  /* The project mark and name, then more words: "▪ Shop web · Claude Code". */
  function projectLine(project, rest) {
    const frag = doc.createDocumentFragment();
    const p = obj(project);
    const dot = el('span', 'ph-pdot');
    dot.style.background = projectColor(p.color);
    dot.setAttribute('aria-hidden', 'true');
    frag.append(dot, el('span', 'ph-pname', str(p.name) || 'No folder'));
    // words between the marks are one run (the line is a flex row: a gap goes round each run, not round every " · "); on a narrow
    // screen the run is cut short (…) before the project name is
    let words = '';
    for (const r of rest) {
      if (!r) continue;
      words += ' · ';
      if (typeof r === 'string') words += r;
      else {
        frag.append(el('span', 'ph-pw', words), r);
        words = '';
      }
    }
    if (words) frag.append(el('span', 'ph-pw', words));
    return frag;
  }

  const liveChip = () => (S.offline ? ['Offline', 'off'] : ['Live', 'live']);

  function offlineBox() {
    const v = offlineView(S.offlineSince, Date.now(), S.offlineWhy, S.pcName, S.reconnectMs);
    S.offlineShown = v.kind; // what the page says now (goneOffline redraws when it changes)
    const box = el('section', 'ph-offline ' + v.kind);
    box.dataset.offline = v.kind;
    box.setAttribute('role', v.kind === 'reconnecting' ? 'status' : 'alert');
    box.append(el('h2', '', v.title));
    for (const line of v.lines) box.append(el('p', '', line));
    if (S.lastOk && v.kind !== 'reconnecting') {
      const t = new Date(S.lastOk);
      const hhmm = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
      box.append(el('p', 'ph-note', 'Last update ' + hhmm + '. What you see below is from then. It does not update.'));
    }
    if (v.checks.length) {
      box.append(el('p', '', 'Check that:'));
      const ul = el('ul', 'ph-steps');
      for (const c of v.checks) ul.append(el('li', '', c));
      box.append(ul);
    }
    if (v.retry)
      box.append(
        button('ph-btn', 'Try again', () => {
          clearTimeout(S.timer);
          S.offlineSince = Date.now(); // trying again: "Reconnecting…" first
          draw();
          retry();
        }),
      );
    return box;
  }

  /* Try again: the start screen when the page opened offline (no bootstrap yet), else the normal poll. */
  function retry() {
    if (!S.booted && !inChat()) return start();
    tick();
  }

  /* Over a saved copy while the PC can't be reached: when it was saved. */
  function copyNote() {
    const p = el('p', 'ph-copy-note', 'Showing saved copy from ' + copyTime(S.fromCopy || Date.now()) + '.');
    p.id = 'phCopyNote';
    p.setAttribute('role', 'status');
    return p;
  }

  /* The saved copies on this phone, newest first, under "Can't reach <PC>" when the page opened without the PC (read only). */
  function copiesEl() {
    const list = [...S.copies.values()].sort((a, b) => b.lastActive - a.lastActive);
    const box = el('section', 'ph-copies');
    box.id = 'phCopies';
    if (!list.length) return null;
    box.append(el('h2', 'ph-ih', 'Saved on this phone'));
    box.append(el('p', 'ph-note', 'Read only, as they were when saved.'));
    const cards = el('div', 'ph-cards');
    for (const m of list) {
      const card = button('ph-card nr', '', () => openCopy(m));
      card.dataset.copy = m.key;
      const r1 = el('span', 'ph-r1');
      r1.append(el('b', 'ph-title', m.title || 'Chat'));
      const r2 = el('span', 'ph-r2');
      if (m.project) r2.append(projectLine(m.project, [m.agent]));
      else r2.append(el('span', 'ph-pw', m.agent));
      card.append(r1, r2, el('span', 'ph-r3', 'Saved copy from ' + copyTime(m.savedAt)));
      const wrap = el('div', 'ph-cw');
      wrap.setAttribute('data-rk', 'c:' + m.key);
      wrap.append(card);
      cards.append(wrap);
    }
    box.append(cards);
    return box;
  }

  /* ⋯ at the top right of home: this phone's own menu (Theme, Saved copies, Install AIB). */
  function phoneMenuBtn() {
    const b = button('ph-ic', '⋯', () => {
      S.menu = { kind: 'phone', step: 'phone' };
      drawMenu();
    });
    b.id = 'phPhoneMenu';
    b.setAttribute('aria-label', 'This phone: theme and saved copies');
    b.setAttribute('aria-haspopup', 'menu');
    return b;
  }

  /* One chat card (a live chat, or one that is not running: lighter, "Ready"). */
  function chatCard(item, now) {
    const c = item.chat;
    const live = item.kind === 'live';
    const w = live ? stateWords(c, now) : stateWords({ notRunning: true });
    // while the PC can't be reached, a chat saved on this phone still opens (its saved copy, read only)
    const copy = S.offline ? S.copies.get(str(c.key)) : null;
    const card = button('ph-card' + (live ? '' : ' nr') + (w.tone === 'need' ? ' need' : ''), '', () =>
      copy ? openCopy(copy) : live ? openChat(c.id, c.title, false, item) : openSaved(c.key, c.title, item),
    );
    if (live) card.dataset.chat = c.id;
    else card.dataset.saved = c.key;
    const r1 = el('span', 'ph-r1');
    r1.append(el('b', 'ph-title', item.title));
    if (live && c.unread) {
      const dot = el('span', 'ph-unread');
      dot.setAttribute('aria-label', 'Unread');
      dot.setAttribute('role', 'img');
      r1.append(dot);
    }
    r1.append(el('span', 'ph-time', ago(live ? c.changedAt : c.lastActive, now)));
    const r2 = el('span', 'ph-r2');
    r2.append(projectLine(item.project, [str(item.agent), el('span', 'ph-state ' + w.tone, w.text)]));
    card.append(r1, r2);
    const line = str(c.line); // a chat that is not running has one once the PC sends it
    if (copy) card.append(el('span', 'ph-r3 ph-copytag', 'Saved copy from ' + copyTime(copy.savedAt)));
    else if (line) card.append(el('span', 'ph-r3', line));
    // ⋯ (and a long press on the card) opens its menu
    const key = (live ? 'l:' : 's:') + (live ? c.id : c.key);
    const opening = live && (c.state === 'opening' || !/:.+/.test(str(c.key))); // still starting: no menu until it is a chat
    if (!opening) {
      card.dataset.menuKey = key;
      cardItems.set(key, item);
    }
    const wrap = el('div', 'ph-cw' + (copy ? ' ph-copy-ok' : '') + (item.kind === 'live' && c.under && item.sub ? ' ph-helper-row' : ''));
    wrap.setAttribute('data-rk', key);
    const more = button('ph-more-btn', '⋯', () => openCardMenu(item));
    more.disabled = opening;
    more.setAttribute('aria-label', 'More for ' + item.title);
    more.setAttribute('aria-haspopup', 'menu');
    more.dataset.menuFor = key;
    wrap.append(card, more);
    return wrap;
  }

  function setFilter(id) {
    S.filter = id || '';
    S.filterOpen = false;
    try {
      if (S.filter) root.localStorage.setItem(FILTER_KEY, S.filter);
      else root.localStorage.removeItem(FILTER_KEY);
    } catch {
      /* storage blocked: kept for this visit only */
    }
    draw();
  }

  /* The envelope at the top right of home, next to the project picker: the count of chats that need you (every project) on the
     needs-you colour, or a teal dot when only "To review" chats wait. A tap switches between the chat list and the inbox. */
  function envelopeBtn(home) {
    const m = inboxBadge(home);
    const b = button('ph-env' + (m.count ? ' has' : ''), '', () => {
      S.inbox = !S.inbox;
      S.filterOpen = false;
      draw();
      root.scrollTo(0, 0);
    });
    b.id = 'phInbox';
    b.setAttribute('aria-pressed', S.inbox ? 'true' : 'false');
    b.setAttribute(
      'aria-label',
      'Inbox' + (m.count ? ': ' + m.count + (m.count === 1 ? ' chat needs' : ' chats need') + ' you' : m.dot ? ': chats to review' : ''),
    );
    const NS = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 20 20', width: '22', height: '22', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }))
      svg.setAttribute(k, v);
    const path = doc.createElementNS(NS, 'path');
    path.setAttribute('d', 'M3 5.5h14v9H3zM3.5 6l6.5 5 6.5-5'); // the PC's envelope (workspace-ui.js)
    svg.append(path);
    b.append(svg);
    if (m.count) b.append(el('span', 'ph-env-badge', String(m.count)));
    else if (m.dot) b.append(el('span', 'ph-env-dot'));
    return b;
  }

  /* The inbox under the picker: the server's rows in its two sections (inboxGroups), one card per row. */
  function inboxEl(home) {
    const box = el('div', 'ph-inbox');
    box.id = 'phInboxList';
    const now = Date.now();
    const can = abilities(S.scopes);
    for (const g of inboxGroups(home)) {
      const sec = el('section', 'ph-isec');
      sec.dataset.group = g.id;
      sec.setAttribute('data-rk', 'g:' + g.id);
      sec.append(el('h2', 'ph-ih', g.title));
      if (!g.chats.length) sec.append(el('p', 'ph-inone', 'Nothing needs you'));
      for (const r of g.chats) sec.append(inboxCard(r, now, can));
      box.append(sec);
    }
    // Snooze (Inbox v3.1): a quiet "N snoozed" at the foot; a tap shows the Snoozed section (the wake time, Wake now)
    const snoozed = inboxOf(home).snoozed;
    if (!snoozed.length) S.showSnoozed = false;
    if (snoozed.length) {
      if (S.showSnoozed) {
        const sec = el('section', 'ph-isec ph-isnoozed');
        sec.dataset.group = 'snoozed';
        sec.setAttribute('data-rk', 'g:snoozed');
        sec.append(el('h2', 'ph-ih', 'Snoozed'));
        for (const x of snoozed) {
          const card = el('div', 'ph-icard ph-snoozed');
          card.dataset.key = x.key;
          card.setAttribute('data-rk', 'z:' + x.key);
          const l1 = el('div', 'ph-il1');
          l1.append(el('span', 'ph-iwhat', str(x.what)), el('span', 'ph-iage', untilWords(x.until, now)));
          card.append(l1, el('div', 'ph-il2', str(x.title) + ' · ' + (str(obj(x.project).name) || 'No folder')));
          const row = el('div', 'ph-iacts');
          const w = button('ph-btn ph-ib wake', 'Wake now', () => inboxOp(x, 'wake', null, 'Back in Needs you'));
          w.dataset.act = 'wake';
          row.append(w);
          card.append(row);
          sec.append(card);
        }
        box.append(sec);
      }
      const foot = button('ph-isnooze-foot', S.showSnoozed ? 'Hide snoozed' : snoozed.length + ' snoozed', () => {
        S.showSnoozed = !S.showSnoozed;
        draw();
      });
      foot.id = 'phSnoozedFoot';
      foot.setAttribute('aria-expanded', S.showSnoozed ? 'true' : 'false');
      box.append(foot);
    }
    return box;
  }

  /* "until 15:40" / "until tomorrow 9:00" (until in seconds, now in ms). */
  function untilWords(until, now) {
    const d = new Date((Number(until) || 0) * 1000);
    const n = new Date(now || Date.now());
    const hm = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
    return 'until ' + (d.toDateString() === n.toDateString() ? hm : 'tomorrow ' + hm);
  }
  /* The two snooze times: 1 hour, and tomorrow 9:00 (before 6:00 that is today at 9:00), as on the PC (inbox-rules.js). */
  function snoozeChoices(now) {
    const n = new Date(now || Date.now());
    const nine = new Date(n.getFullYear(), n.getMonth(), n.getDate(), 9, 0, 0, 0);
    if (n.getHours() >= 6) nine.setDate(nine.getDate() + 1);
    return [
      { id: 'hour', label: '1 hour', until: Math.floor(n.getTime() / 1000) + 3600 },
      { id: 'tomorrow', label: 'Tomorrow 9:00', until: Math.floor(nine.getTime() / 1000) },
    ];
  }
  const ALARM_D = 'M10 16.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM10 8v3l2 1.3M3.5 5.5l2.5-2M16.5 5.5l-2.5-2';
  function alarmIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 20 20', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }))
      svg.setAttribute(k, v);
    const path = doc.createElementNS(NS, 'path');
    path.setAttribute('d', ALARM_D);
    svg.append(path);
    return svg;
  }

  /* One inbox card, the same row as the PC's (the server built it): line 1 the request and the wait time, line 2 chat · project,
     one action row. A tap on the card opens the chat (at its waiting card when it waits on one). */
  function inboxCard(r, now, can) {
    const item = { project: obj(r.project), agent: r.agent };
    const ask = obj(rowAsk(r));
    const card = el('div', 'ph-icard' + (inboxNeeds(r) ? '' : ' rev'));
    card.dataset.chat = r.id || '';
    card.dataset.key = r.key;
    card.dataset.kind = r.kind || '';
    card.setAttribute('data-rk', 'i:' + r.key);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    const open = () => {
      if (r.id) openChat(r.id, r.title, !!ask.key, item);
      else toast('This chat is not running. Use Continue, or open it on your PC.');
    };
    on(card, 'click', (e) => {
      if (e.target.closest && e.target.closest('button')) return;
      open();
    });
    on(card, 'keydown', (e) => {
      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        open();
      }
    });
    const l1 = el('div', 'ph-il1');
    l1.append(el('span', 'ph-iwhat', inboxWhat(r)));
    const w = inboxWait(r, now);
    if (w.text) l1.append(el('span', 'ph-iage' + (w.long ? ' old' : ''), w.text));
    const l2 = el('div', 'ph-il2', str(r.title) + ' · ' + (str(obj(r.project).name) || 'No folder'));
    card.append(l1, l2);
    const acts = inboxActions(r, can);
    if (inboxNeeds(r)) card.dataset.snooze = '1'; // long press: the snooze choices
    if (inboxNeeds(r) && S.snoozeFor === r.key) {
      // the snooze choices take the action row's place until one is picked (or Cancel)
      const row = el('div', 'ph-iacts ph-isnooze');
      for (const c of snoozeChoices(now)) {
        const x = button('ph-btn ph-ib snooze-pick', c.label, () => {
          S.snoozeFor = '';
          inboxOp(r, 'snooze', { until: c.until }, 'Snoozed ' + (c.id === 'hour' ? 'for 1 hour' : 'until tomorrow 9:00'));
        });
        x.dataset.act = 'snooze-' + c.id;
        row.append(x);
      }
      const no = button('ph-btn ph-ib snooze-cancel', 'Cancel', () => {
        S.snoozeFor = '';
        draw();
      });
      row.append(no);
      card.append(row);
    } else if (acts.length || inboxNeeds(r)) {
      const row = el('div', 'ph-iacts');
      for (const a of acts) {
        const x = button('ph-btn ph-ib ' + a.act, a.label, () => inboxAct(r, a, item));
        x.dataset.act = a.act;
        if (a.optionId) x.dataset.option = a.optionId;
        if (a.act === 'handled') x.setAttribute('aria-label', 'Mark handled');
        x.disabled = S.sending || (S.offline && a.act !== 'reply' && a.act !== 'review');
        row.append(x);
      }
      if (inboxNeeds(r)) {
        // Snooze is visible on every Needs-you card (the owner: "We shouldn't be hiding things"), the same 44 px box as ×
        const z = button('ph-btn ph-ib snooze' + (acts.some((a) => a.act === 'handled') ? '' : ' push'), '', () => {
          S.snoozeFor = r.key;
          draw();
        });
        z.dataset.act = 'snooze';
        z.title = 'Snooze: 1 hour or tomorrow 9:00';
        z.setAttribute('aria-label', 'Snooze ' + str(r.title));
        z.append(alarmIcon());
        z.disabled = S.offline;
        row.append(z);
      }
      card.append(row);
    }
    if (S.actError && ((ask.key && S.actKey === ask.key) || S.actKey === r.key)) {
      const e = el('p', 'ph-error', S.actError);
      e.setAttribute('role', 'alert');
      card.append(e);
    }
    return card;
  }

  /* One of the server's inbox actions from the phone (POST /api/remote/chat-op): handled, continue, retry, snooze, wake. */
  async function inboxOp(r, op, extra, done) {
    let res = null;
    try {
      res = await call('POST', '/api/remote/chat-op', Object.assign({ key: r.key, op }, extra || {}));
    } catch {
      res = null;
    }
    if (res && res.status === 401) return removed();
    if (!res || res.status !== 200) return toast(res ? res.data.error || 'That did not work. Try again.' : "Can't reach " + S.pcName + '. Nothing was changed.');
    S.homeRev = '';
    if (done) toast(done);
    clearTimeout(S.timer);
    tick();
  }

  /* An inbox card's button. Allow once / Deny answer the request from home; Review first and Reply open the chat (Reply with the
     message box ready); Continue sends "Continue where you left off." to a stalled chat; × marks the row handled on the PC. */
  async function inboxAct(r, a, item) {
    const ask = obj(rowAsk(r));
    if (a.act === 'allow' || a.act === 'deny') {
      const done = await act('permission', { id: r.id, key: ask.key, option: a.optionId }, ask.key);
      if (!done) return;
      S.homeRev = '';
      toast(a.act === 'allow' ? 'Allowed once' : 'Denied');
      return;
    }
    if (a.act === 'handled') return inboxOp(r, 'handled', null, 'Marked handled');
    if (a.act === 'continue') return inboxOp(r, 'continue', null, 'Sent: Continue where you left off.');
    if (a.act === 'retry') return inboxOp(r, 'retry', null, 'Sent your last message again.');
    if (!r.id) return toast('This chat is not running. Use Continue, or open it on your PC.');
    openChat(r.id, r.title, !!ask.key, item);
    if (a.act === 'reply') S.focusPrompt = true;
  }

  function drawHome() {
    const parts = [];
    const home = S.home;
    const all = orderHome(home, '');
    const projects = homeProjects(all);
    // a remembered project that has no chats any more: All projects
    const picked = S.filter && projects.find((p) => p.id === S.filter);
    const list = picked ? all.filter((i) => i.project.id === S.filter) : all;
    const phoneBtn = phoneMenuBtn();
    parts.push(
      header('AIB', {
        sub: S.pcName + (home ? ' · ' + all.length + (all.length === 1 ? ' chat' : ' chats') : ''),
        chip: liveChip(),
        after: [phoneBtn],
      }),
    );
    const upLine = updateEl();
    if (upLine) parts.push(upLine);
    // while AIB restarts for an update, the update line says so (not "Can't reach")
    if (S.offline && S.upd.phase !== 'updating') parts.push(offlineBox());
    else if (S.device && !pushReady()) {
      const bar = el('div', 'ph-setup-bar');
      bar.append(el('span', '', 'Get a notification when a chat needs you.'));
      const go = button('ph-btn quiet', 'Set up', () => openSetup());
      go.id = 'setupOpen';
      bar.append(go);
      parts.push(bar);
    }
    // + New chat floats over the list: the list ends with room for it (ph-fab-space, fitFab), so the last card scrolls fully above it
    const fabOn = !!home && !S.offline && abilities(S.scopes).start;
    const body = el('main', 'ph-home' + (S.offline ? ' ph-stale' : '') + (fabOn ? ' ph-fab-space' : ''));
    if (home && all.length) {
      const bar = el('div', 'ph-filter');
      const fb = button('ph-fb', '', () => {
        S.filterOpen = !S.filterOpen;
        draw();
      });
      fb.id = 'phFilter';
      fb.setAttribute('aria-expanded', S.filterOpen ? 'true' : 'false');
      if (picked) {
        const dot = el('span', 'ph-pdot');
        dot.style.background = projectColor(picked.color);
        fb.append(dot);
      }
      fb.append(doc.createTextNode((picked ? picked.name : 'All projects') + ' ▾'));
      bar.append(fb, el('span', 'ph-fn', S.inbox ? 'Inbox' : list.length + (list.length === 1 ? ' chat' : ' chats') + ' · newest first'));
      bar.append(envelopeBtn(home));
      body.append(bar);
      if (S.filterOpen) {
        const fl = el('div', 'ph-flist');
        fl.setAttribute('role', 'group');
        fl.setAttribute('aria-label', 'Show chats of');
        const allBtn = button('', '', () => setFilter(''));
        allBtn.dataset.project = '';
        allBtn.setAttribute('aria-pressed', picked ? 'false' : 'true');
        allBtn.append(doc.createTextNode('All projects'), el('span', 'ph-n', String(all.length)));
        fl.append(allBtn);
        for (const p of projects) {
          const b = button('', '', () => setFilter(p.id));
          b.dataset.project = p.id;
          b.setAttribute('aria-pressed', picked && picked.id === p.id ? 'true' : 'false');
          const dot = el('span', 'ph-pdot');
          dot.style.background = projectColor(p.color);
          b.append(dot, doc.createTextNode(p.name), el('span', 'ph-n', String(p.count)));
          fl.append(b);
        }
        body.append(fl);
      }
    }
    if (!home) body.append(el('p', 'ph-empty', 'Loading your chats…'));
    else if (!all.length) body.append(el('p', 'ph-empty', 'No chats on ' + S.pcName + ' yet. Start one in AIB on the PC.'));
    else if (S.inbox) body.append(inboxEl(home));
    else {
      const now = Date.now();
      const cards = el('div', 'ph-cards');
      cardItems.clear();
      for (const item of list) cards.append(chatCard(item, now));
      body.append(cards);
    }
    parts.push(body);
    if (home && !S.offline) {
      if (fabOn) {
        const fab = button('ph-fab', '+ New chat', openNew);
        fab.id = 'phNewChat';
        parts.push(fab);
      } else {
        const off = el('p', 'ph-startoff');
        off.id = 'phStartOff';
        off.append(
          doc.createTextNode('Starting new chats from this phone is off. To turn it on: AIB on ' + S.pcName + ' → Settings → Remote control → this phone → '),
          el('b', '', 'Start new chats'),
          doc.createTextNode(abilities(S.scopes).send ? '.' : ' (it needs “Send messages, stop turns and continue chats” on first).'),
        );
        parts.push(off);
      }
    }
    return parts;
  }

  // ---- updates from the phone (remote/update.ts) ----
  /* The calm line under the home header: "Update ready · <version>" with Update (and the notes on tap), the confirm row, then
     "Updating AIB on <PC>…" across the restart, "Updated to <version>" once the new AIB answers. */
  function updateEl() {
    const v = updateView(S.upd, S.home && S.home.update, S.pcName, abilities(S.scopes), Date.now());
    if (!v) return null;
    const box = el('section', 'ph-upd ' + v.kind);
    box.id = 'phUpdate';
    box.dataset.update = v.kind;
    box.setAttribute('role', v.kind === 'late' || v.kind === 'failed' ? 'alert' : 'status');
    const row = el('div', 'ph-upd-row');
    const text = el('span', 'ph-upd-text', v.text);
    text.id = 'phUpdateText';
    if (v.kind === 'ready' || v.kind === 'confirm') {
      // the line itself opens the notes
      const t = button('ph-upd-text', v.text, toggleUpdateNotes);
      t.id = 'phUpdateText';
      t.setAttribute('aria-expanded', S.upd.notesOpen ? 'true' : 'false');
      row.append(t);
    } else row.append(text);
    if (v.kind === 'ready' && v.button) {
      const b = button('ph-btn quiet', 'Update', () => {
        S.upd.phase = 'confirm';
        S.upd.msg = '';
        draw();
      });
      b.id = 'phUpdateGo';
      row.append(b);
    }
    if (v.kind === 'confirm') {
      const yes = button('ph-btn', 'Update', () => startUpdate(S.upd.whenIdle));
      yes.id = 'phUpdateYes';
      const no = button('ph-btn quiet', 'Cancel', () => {
        S.upd.phase = '';
        S.upd.msg = '';
        S.upd.whenIdle = false;
        draw();
      });
      no.id = 'phUpdateNo';
      row.append(yes, no);
    }
    if (v.kind === 'done' || v.kind === 'failed') {
      const x = button('ph-ic', '×', () => {
        S.upd.phase = '';
        draw();
      });
      x.id = 'phUpdateClose';
      x.setAttribute('aria-label', 'Close');
      row.append(x);
    }
    box.append(row);
    if (v.note) box.append(el('p', 'ph-upd-note', v.note));
    if ((v.kind === 'ready' || v.kind === 'confirm') && S.upd.notesOpen) {
      const notes = el('div', 'ph-upd-notes');
      notes.id = 'phUpdateNotes';
      if (!S.upd.notes) notes.append(el('p', 'ph-note', 'Loading what’s new…'));
      else if (!S.upd.notes.length) notes.append(el('p', 'ph-note', 'No notes for this version.'));
      for (const n of S.upd.notes || []) {
        notes.append(el('h3', 'ph-upd-ver', 'AIB ' + n.version));
        notes.append(el('p', 'ph-upd-body', n.body));
      }
      box.append(notes);
    }
    return box;
  }
  async function toggleUpdateNotes() {
    S.upd.notesOpen = !S.upd.notesOpen;
    draw();
    if (!S.upd.notesOpen) return;
    try {
      const r = await call('GET', '/api/remote/update');
      S.upd.notes = r.status === 200 && r.data.update ? r.data.update.notes || [] : [];
    } catch {
      S.upd.notes = [];
    }
    draw();
  }
  /* Update (confirmed): the PC runs its own install. Chats working that this update cannot take over: it offers to install when
     they finish instead. */
  async function startUpdate(whenIdle) {
    const from = (S.home && S.home.update && S.home.update.current) || '';
    let r;
    try {
      r = await call('POST', '/api/remote/update/install', { whenIdle: !!whenIdle });
    } catch {
      S.upd.msg = 'Can’t reach ' + S.pcName + '. Nothing was started.';
      draw();
      return;
    }
    if (r.status === 401) return removed();
    if (r.status === 200 && r.data.state === 'installing') {
      S.upd = { ...S.upd, phase: 'updating', from, to: '', at: Date.now(), sawDown: false, msg: '', notesOpen: false, whenIdle: false };
      setTimeout(draw, UPDATE_LATE_MS + 500); // "hasn't come back yet" if it is still away by then
      draw();
      return;
    }
    if (r.status === 200 && r.data.state === 'waiting') {
      S.upd = { ...S.upd, phase: '', msg: '', whenIdle: false };
      if (r.data.update && S.home) S.home.update = r.data.update;
      draw();
      return;
    }
    if (r.data && r.data.code === 'chats_working') {
      S.upd.phase = 'confirm';
      S.upd.whenIdle = true; // the next Update waits for the chats
      S.upd.msg = (r.data.error || 'Chats are working.') + ' Tap Update to install when they finish.';
    } else {
      S.upd.phase = '';
      S.upd.msg = (r.data && r.data.error) || 'The update could not start.';
    }
    draw();
  }
  /* Every home answer: across the restart, the new version answering ends "Updating…". */
  function takeUpdate(update) {
    if (S.upd.phase !== 'updating' || !update) return;
    if (update.current && update.current !== S.upd.from) {
      S.upd = { ...S.upd, phase: 'done', to: update.current };
      setTimeout(() => {
        if (S.upd.phase === 'done') {
          S.upd.phase = '';
          draw();
        }
      }, 20000);
    } else if (S.upd.sawDown) S.upd = { ...S.upd, phase: 'failed', to: update.current };
  }
  /* ⋯ → Check for updates: the PC checks now (GitHub and, on a test build, its local feed); the answer shows on the list. */
  async function checkUpdates() {
    closeMenu();
    toast('Checking for updates on ' + S.pcName + '…');
    try {
      const r = await call('POST', '/api/remote/update/check', {});
      if (r.status === 401) return removed();
      if (r.status !== 200) {
        toast((r.data && r.data.error) || 'Could not check for updates.');
        return;
      }
      let up = r.data.update;
      for (let i = 0; i < 40 && up && up.checking; i++) {
        await new Promise((res) => setTimeout(res, 1500));
        const g = await call('GET', '/api/remote/update');
        up = g.status === 200 ? g.data.update : null;
      }
      if (up && S.home) S.home.update = { ...up, notes: undefined };
      if (up && up.state === 'ready') toast('AIB ' + up.version + ' is ready to install.');
      else if (up && up.error) toast(up.error);
      else if (up) toast('AIB ' + up.current + ' is the newest version.');
      draw();
    } catch {
      toast('Can’t reach ' + S.pcName + '.');
    }
  }

  /* Continue this chat (or why this phone can't): the bottom bar of a chat that is not running. */
  function continueBar(key) {
    const bar = el('div', 'ph-continue');
    bar.id = 'phContinue';
    if (S.actError) {
      const err = el('p', 'ph-error', S.actError);
      err.setAttribute('role', 'alert');
      bar.append(err);
    }
    // An agent AIB no longer runs (OMP): history only, a plain line instead of Continue (the PC refuses a Continue too)
    if (S.saved && S.saved.readOnly) {
      bar.append(el('p', 'ph-note', S.saved.note || 'OMP is no longer supported in AIB. This chat is read-only.'));
      return bar;
    }
    if (!abilities(S.scopes).send) {
      bar.append(
        el(
          'p',
          'ph-note',
          'To continue this chat from this phone, turn on "Send messages, stop turns and continue chats" for this phone in AIB on ' +
            S.pcName +
            ': Settings → Remote control.',
        ),
      );
      return bar;
    }
    const agent = (S.saved && S.saved.agent) || (S.chatMeta && S.chatMeta.agent) || '';
    const p = el('p', 'ph-note');
    p.append(
      el('b', '', 'Continue this chat'),
      doc.createTextNode(
        ' starts it again on ' + S.pcName + ' with its saved agent' + (agent ? ' (' + agent + ')' : '') + ' and settings. Then you can send messages here.',
      ),
    );
    bar.append(p);
    const go = button('ph-btn', S.continuing ? 'Starting…' : 'Continue this chat', () => continueChat(key));
    go.id = 'phContinueBtn';
    go.disabled = S.continuing || S.offline;
    bar.append(go);
    return bar;
  }

  /* The saved chat screen: header, its saved messages (read only), Continue this chat. */
  function drawSaved() {
    const c = S.saved;
    const meta = S.chatMeta || {};
    const title = (c && c.title) || S.chatTitle || 'Chat';
    const agent = (c && c.agent) || meta.agent || '';
    const parts = [
      header(title, {
        back: goHome,
        sub: meta.project ? projectLine(meta.project, [agent]) : agent,
        chip: S.offline ? ['Offline', 'off'] : ['Ready', 'idle'],
      }),
    ];
    if (S.offline) parts.push(offlineBox());
    const body = el('main', 'ph-chat' + (S.offline ? ' ph-stale' : ''));
    if (!c) body.append(el('p', 'ph-empty', 'Loading…'));
    else if (c.gone) body.append(el('p', 'ph-empty', 'This chat is no longer in the list on ' + S.pcName + '.'));
    else {
      if (c.cached && S.offline) body.append(copyNote());
      body.append(el('p', 'ph-earlier', 'Not open on ' + S.pcName + ': these are its saved messages.'));
      if (c.truncated) body.append(earlierEl());
      const rows = rowsFrom(c.events, { turnEnds: true });
      const list = el('div', 'ph-list');
      drawRows(list, rows, null);
      if (!rows.length) list.append(el('p', 'ph-empty', c.history ? 'No messages yet.' : 'The messages of this chat are on your PC.'));
      body.append(list);
    }
    parts.push(body);
    if (c && !c.gone) parts.push(continueBar(S.savedKey));
    return parts;
  }

  /* The rows of a chat. `c`: the live chat (its waiting requests, subagents and agent) or null for a saved one. */
  function drawRows(box, rows, c) {
    const agent = (c && c.agent) || '';
    // The Subagents card goes after the newest prompt (subagents belong to the turn that started them).
    let subsAt = -1;
    if (c && (c.helpers || []).length) {
      subsAt = 0;
      rows.forEach((r, i) => {
        if (r.kind === 'you') subsAt = i + 1;
      });
    }
    rows.forEach((r, i) => {
      if (i === subsAt) box.append(subsCard(c));
      // a row drawn from the same things as the one on screen is not drawn again (a waiting card always is: it has a form)
      const rk = r.kind + ':' + r.key;
      const sig = r.kind === 'req' ? '' : rowSig(r, c, agent);
      const had = sig && rowCache.get(rk);
      if (had && had.__sig === sig && had.isConnected) {
        box.append(keep(had));
        return;
      }
      const at = box.lastChild;
      drawRow(box, rows, r, c, agent);
      const node = box.lastChild;
      if (node && node !== at) {
        node.setAttribute('data-rk', rk);
        if (sig) node.__sig = sig;
      }
    });
    if (subsAt >= rows.length) box.append(subsCard(c));
  }

  /* What a row is drawn from, as a string: the same string draws the same row. */
  function rowSig(r, c, agent) {
    let out = '';
    if (r.kind === 'steps')
      out = JSON.stringify([
        S.open.has(r.key),
        !!c,
        !!(c && c.busy),
        S.pcName,
        r.steps.map((s) => [s.title, s.status, s.done, s.outSeq || 0, s.outSeq && S.outputs[s.outSeq] ? S.outputs[s.outSeq] : 0]),
      ]);
    else if (r.kind === 'artifact') out = JSON.stringify([r.artifact, S.artifacts]);
    else out = JSON.stringify([r, agent]);
    return out;
  }

  /* One row of a chat into `box`. */
  function drawRow(box, rows, r, c, agent) {
    if (r.kind === 'steps') {
      const open = S.open.has(r.key);
      const n = r.steps.length;
      const running = c && c.busy ? r.steps.filter((s) => !s.done).length : 0;
      const fold = button('ph-fold', '', () => {
        if (S.open.has(r.key)) S.open.delete(r.key);
        else S.open.add(r.key);
        draw();
      });
      fold.append(
        running ? el('span', 'ph-spin') : el('span', 'ph-check', '✓'),
        doc.createTextNode(n + (n === 1 ? ' step' : ' steps') + (running ? ' · ' + running + ' running' : '')),
        el('span', 'ph-chev2', '›'),
      );
      fold.setAttribute('aria-expanded', open ? 'true' : 'false');
      const wrap = el('div', 'ph-steps-fold' + (open ? ' open' : ''));
      wrap.append(fold);
      if (open) {
        const ul = el('ol', 'ph-fold-list');
        for (const s of r.steps) {
          const li = el('li', s.done ? '' : 'run', s.title + (s.done ? '' : ' · ' + (s.status === 'pending' ? 'waiting' : 'running')));
          if (c && s.done && s.outSeq) {
            // Show output: the step's output whole, from the PC
            const out = S.outputs[s.outSeq];
            const b = button('ph-btn sm quiet', out && out.state === 'open' ? 'Hide output' : out && out.state === 'loading' ? 'Loading output…' : 'Show output', () => showOutput(s.outSeq));
            b.dataset.out = String(s.outSeq);
            b.setAttribute('aria-expanded', out && out.state === 'open' ? 'true' : 'false');
            const line = el('div');
            line.append(b);
            li.append(line);
            if (out && out.state === 'error') li.append(el('p', 'ph-more', "Couldn't load the output. It may no longer be kept on " + S.pcName + '.'));
            if (out && out.state === 'open') {
              const pre = el('pre', 'ph-cmd ph-out', out.text);
              pre.dataset.out = String(s.outSeq);
              li.append(pre);
            }
          }
          ul.append(li);
        }
        wrap.append(ul);
      }
      box.append(wrap);
      return;
    }
    if (r.kind === 'artifact') {
      box.append(artifactCard(r.artifact));
      return;
    }
    if (r.kind === 'req') {
      box.append(reqCard(c, r.key, reqOpen(rows, r.key, S.reqOpened, S.landKey)));
      return;
    }
    if (r.kind === 'record') {
      const rec = el('div', 'ph-req done');
      rec.dataset.req = r.key;
      rec.dataset.record = '1';
      const line = el('p', 'ph-rec');
      line.append(el('span', 'ph-check', '✓'), doc.createTextNode(r.text));
      rec.append(line);
      box.append(rec);
      return;
    }
    if (r.kind === 'notice' && r.note) {
      box.append(noteLine(c, r));
      return;
    }
    if (r.kind === 'turn') {
      const when = r.time ? new Date(r.time < 1e12 ? r.time * 1000 : r.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      const line = el('p', 'ph-turn', r.text + (when && !/Invalid/.test(when) ? ' · ' + when : ''));
      line.setAttribute('role', 'separator');
      box.append(line);
      return;
    }
    if (r.kind === 'notice') {
      box.append(el('p', 'ph-notice' + (r.mine ? ' mine' : ''), r.text));
      return;
    }
    const m = el('div', 'ph-msg ' + r.kind);
    if (r.kind === 'agent') {
      if (agent) m.append(el('div', 'ph-who', agent));
      const text = el('div', 'ph-text');
      if (root.AgentMarkdown) root.AgentMarkdown.render(text, r.text);
      else text.textContent = r.text;
      m.append(text);
    } else if (r.text) {
      const bub = el('div', 'ph-bub', r.text);
      m.append(bub);
    }
    if (r.steered) m.append(el('span', 'ph-steered', 'Sent while working'));
    if (r.clipped) m.append(el('span', 'ph-steered ph-clipped', 'Message shortened here. The whole message is on your PC.'));
    const imgBox = r.kind === 'you' ? m.querySelector('.ph-bub') || m : m;
    for (const url of r.images || []) {
      const img = el('img', 'ph-img');
      img.loading = 'lazy';
      img.alt = 'Picture';
      img.src = url;
      imgBox.append(img);
    }
    if ((r.files || []).length) {
      const files = el('ul', 'ph-sent-files');
      files.setAttribute('aria-label', 'Attached files');
      for (const name of r.files) files.append(el('li', '', name));
      imgBox.append(files);
    }
    box.append(m);
  }

  /* The Subagents card in the stream, by the PC's Activity rules (subsModel): working and failed ones listed, the other finished
     ones folded into "N finished" (closed at first, remembered per chat on this phone). A row: dot, the subagent's name, its state;
     under it (a working one) its type and, when AIB knows, the worktree line ("Own worktree", "Merged · 3 files"). Its own steps
     are on the PC. */
  /* AIB's own note as one line: ⑂ text… · Undo · time. The word is a button with a 44 px tap area; the time goes first on a narrow screen. */
  function noteLine(c, r) {
    const line = el('div', 'ph-aibnote' + (r.warn ? ' warn' : ''));
    line.setAttribute('role', 'note');
    line.title = r.text;
    const words = noteWords(r.text);
    const name = /“[^”]*”/.exec(words);
    const text = el('span', 'ph-note-text');
    if (name) text.append(doc.createTextNode(words.slice(0, name.index)), el('span', 'ph-note-name', name[0]), doc.createTextNode(words.slice(name.index + name[0].length)));
    else text.textContent = words;
    line.append(el('span', 'ph-note-mark', /^swarm-/.test(r.noteKind) ? '⑂' : '•'), text);
    for (const a of r.actions) {
      const b = button('ph-note-act', a.label, () => act('swarm-act', { id: c && c.id, helper: a.helper, action: a.id === 'swarm-undo' ? 'undo' : 'merge-again' }, r.key));
      line.append(b);
    }
    const when = r.time ? new Date(r.time < 1e12 ? r.time * 1000 : r.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    if (when && !/Invalid/.test(when)) line.append(el('time', 'ph-note-time', when));
    return line;
  }

  const SUBS_DONE_KEY = 'aib-phone-subs-finished:';
  const subsKey = (c) => SUBS_DONE_KEY + (str(c.savedKey) || str(c.id));
  function subsDoneOpen(c) {
    try {
      return root.localStorage.getItem(subsKey(c)) === '1';
    } catch (e) {
      return false;
    }
  }
  function subRow(c, h) {
    const li = el('li');
    li.dataset.sub = h.id;
    const open = S.subOpen.has(h.id);
    const b = button('ph-subrow', '', () => {
      if (S.subOpen.has(h.id)) S.subOpen.delete(h.id);
      else S.subOpen.add(h.id);
      draw();
    });
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
    const text = el('span', 'ph-sub-text');
    text.append(el('span', 'ph-sub-title', h.title));
    // line 2: "<type if not the default> · <model> · <time>" (never empty), then the exceptions ("Not isolated: …", "Didn't land: …",
    // "Stopped …", "Merged · 3 files"); the worktree and landing words are in the opened row
    const meta = [h.meta, h.exc].filter(Boolean).join(' · '); // nothing known: no second line at all (never a blank one)
    if (meta) text.append(el('span', 'ph-sub-meta', meta));
    b.append(el('span', 'ph-dot ' + h.tone), text, el('span', 'ph-sw ' + h.tone, h.word));
    li.append(b);
    if (h.acts) {
      // Land / Diff / Discard: small always-visible buttons under a not-landed or stopped-with-changes row (the same three as the PC's Activity)
      const row = el('div', 'ph-sub-acts');
      const asking = S.workAsk === h.acts;
      if (asking) {
        row.dataset.ask = 'discard';
        row.append(el('span', 'ph-sub-ask', 'Discard this work? It stays on a branch.'));
      }
      const set = asking
        ? [['discard-yes', 'Discard'], ['discard-no', 'Keep']]
        : [['land', 'Land'], ['diff', 'Diff'], ['discard', 'Discard']];
      for (const [id, word] of set) {
        const x = button('ph-sub-act', word, async () => {
          if (id === 'discard' || id === 'discard-no') {
            S.workAsk = id === 'discard' ? h.acts : '';
            draw();
            return;
          }
          S.workAsk = '';
          const r = await act('work-act', { id: c && c.id, work: h.acts, action: id === 'discard-yes' ? 'discard' : id }, 'work:' + h.acts);
          if (id === 'diff' && r) {
            S.workDiff = { work: h.acts, stat: str(r.stat), patch: str(r.patch) || str(r.message) };
            draw();
          }
        });
        x.dataset.act = id;
        x.setAttribute('aria-label', word + ': ' + h.title);
        row.append(x);
      }
      li.append(row);
      if (S.workDiff && S.workDiff.work === h.acts) {
        // the patch opens right here (never a new browser tab): +/- lines coloured, Close below it
        const d = el('div', 'ph-sub-diff');
        d.dataset.diff = h.acts;
        if (S.workDiff.stat) d.append(el('p', 'ph-more', S.workDiff.stat.trim()));
        const pre = el('pre', 'ph-sub-patch');
        for (const line of S.workDiff.patch.split('\n')) {
          const t = el('span', /^\+(?!\+\+ )/.test(line) ? 'ph-d-add' : /^-(?!-- )/.test(line) ? 'ph-d-del' : '', line + '\n');
          pre.append(t);
        }
        d.append(pre, button('ph-sub-act', 'Close', () => {
          S.workDiff = null;
          draw();
        }));
        li.append(d);
      }
    }
    if (open && h.wt) li.append(el('p', 'ph-more ph-sub-wt', h.wt));
    if (open)
      li.append(
        el(
          'p',
          'ph-more',
          'A sub-task ' + (c.agent || 'the agent') + ' started in this chat. The phone shows its name and state; its own steps are on your PC.',
        ),
      );
    return li;
  }
  function subsCard(c) {
    const helpers = c.helpers || [];
    const m = subsModel(helpers, c.subagentIsolation);
    const more = Number(c.helpersMore) || 0;
    const wrap = el('div', 'ph-subs' + (S.subsOpen ? ' open' : ''));
    wrap.id = 'phSubs';
    const head = button('ph-fold', '', () => {
      S.subsOpen = !S.subsOpen;
      draw();
    });
    head.setAttribute('aria-expanded', S.subsOpen ? 'true' : 'false');
    head.append(el('span', 'ph-subs-mark', '⑂'), doc.createTextNode(subsWords(helpers, more).card), el('span', 'ph-chev2', '›'));
    wrap.append(head);
    if (S.subsOpen) {
      const ul = el('ul', 'ph-sub-list');
      ul.setAttribute('aria-label', 'Subagents');
      for (const h of m.top) ul.append(subRow(c, h));
      const fin = m.done.length + more;
      if (fin) {
        const open = subsDoneOpen(c);
        const li = el('li', 'ph-sub-fin');
        const t = button('ph-subrow ph-sub-toggle', '', () => {
          try {
            root.localStorage.setItem(subsKey(c), open ? '0' : '1');
          } catch (e) {}
          draw();
        });
        t.id = 'phSubsDone';
        t.setAttribute('aria-expanded', open ? 'true' : 'false');
        t.setAttribute('aria-label', fin + ' finished subagents, ' + (open ? 'hide' : 'show'));
        t.append(el('span', 'ph-sub-caret', open ? '▾' : '▸'), el('span', 'ph-sub-title', fin + ' finished'));
        li.append(t);
        ul.append(li);
        if (open) {
          for (const h of m.done) ul.append(subRow(c, h));
          if (more) ul.append(el('li', 'ph-more ph-sub-more', more + ' more on your PC (Activity).'));
        }
      }
      wrap.append(ul);
    }
    return wrap;
  }

  const ART_BADGE = { html: 'HTML', svg: 'SVG', md: 'MD', image: 'IMG', pdf: 'PDF', csv: 'CSV', json: 'JSON', text: 'TXT' };
  /* An artifact in the chat: its kind, title and version; a tap shows it here, or it says to open it on the PC. */
  function artifactCard(a) {
    const here = a.kind !== 'pdf' && !!S.artifacts;
    const card = here ? button('ph-art', '', () => openArtifact(a.id, a.version, a)) : el('div', 'ph-art');
    card.dataset.artifact = a.id;
    if (here) {
      card.dataset.openArtifact = a.id;
      card.setAttribute('aria-label', 'Open ' + a.title);
    }
    const text = el('span', 'ph-art-text');
    text.append(
      el('b', 'ph-art-title', a.title),
      el(
        'span',
        'ph-art-kind',
        artifactKind(a.kind) + (a.version > 1 ? ' · v' + a.version : '') + (here ? ' · tap to open' : ' · open on your PC'),
      ),
    );
    card.append(el('span', 'ph-art-icon', ART_BADGE[a.kind] || 'FILE'), text);
    return card;
  }

  // ---- the artifact viewer (full screen, outside #app so polls never reload the frame) ----
  let viewerEl = null;
  const SANDBOX = 'allow-scripts allow-forms allow-popups allow-downloads'; // as on the PC; never allow-same-origin
  async function openArtifact(id, version, known) {
    const k = obj(known);
    S.viewer = { id, version: version || 0, title: str(k.title) || 'Artifact', kind: str(k.kind), state: 'loading' };
    drawViewer();
    let r;
    try {
      r = await call('GET', '/api/remote/artifact?id=' + encodeURIComponent(id) + (version ? '&v=' + version : ''));
    } catch {
      r = null;
    }
    if (!S.viewer || S.viewer.id !== id) return; // closed meanwhile
    if (!r || r.status !== 200) {
      const why = (r && r.data && r.data.error) || "Your PC can't be reached right now. Try again.";
      S.viewer = { ...S.viewer, state: 'error', why };
    } else if (r.data.view === 'pc' || !r.data.url) {
      S.viewer = { ...S.viewer, ...artifactOf(r.data), state: 'pc', why: str(r.data.why) };
    } else {
      S.viewer = { ...S.viewer, ...artifactOf(r.data), state: 'open', view: r.data.view, url: r.data.url };
    }
    if (r && r.status === 200) {
      S.viewer.latest = Math.max(1, Number(r.data.latest) || S.viewer.version || 1);
      S.viewer.versions = Array.isArray(r.data.versions) ? r.data.versions : [];
      S.viewer.drop = false;
    }
    drawViewer();
  }
  function closeArtifact() {
    S.viewer = null;
    drawViewer();
  }
  function drawViewer() {
    const v = S.viewer;
    doc.documentElement.classList.toggle('ph-viewing', !!v);
    if (!v) {
      if (viewerEl) viewerEl.remove();
      viewerEl = null;
      navSync();
      return;
    }
    const box = el('div', 'ph-viewer');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', v.title);
    box.dataset.state = v.state;
    const bar = el('div', 'ph-viewer-bar');
    const name = el('div', 'ph-viewer-name');
    name.append(
      el('b', '', v.title),
      el('span', 'ph-art-kind', artifactKind(v.kind) + (v.version > 1 ? ' · v' + v.version : '')),
    );
    const close = button('ph-btn quiet', 'Close', closeArtifact);
    close.id = 'viewerClose';
    // the version menu (like the PC's version chip): v3 ▾ lists each version with its time, what made it, its note, "latest"
    const versions = Array.isArray(v.versions) ? v.versions : [];
    let chip = null;
    if (versions.length > 1) {
      chip = button('ph-vchip', 'v' + v.version + ' ▾', () => {
        v.drop = !v.drop;
        drawViewer();
      });
      chip.id = 'phVersions';
      chip.setAttribute('aria-haspopup', 'listbox');
      chip.setAttribute('aria-expanded', v.drop ? 'true' : 'false');
    } else if (v.version) chip = el('span', 'ph-vchip plain', 'v' + v.version);
    bar.append(name);
    if (chip) bar.append(chip);
    bar.append(close);
    box.append(bar);
    if (v.drop && versions.length > 1) {
      const drop = el('div', 'ph-vdrop');
      drop.id = 'phVersionList';
      drop.setAttribute('role', 'listbox');
      drop.setAttribute('aria-label', 'Versions');
      const now = Date.now();
      for (const x of versions) {
        const o = button('ph-vopt', '', () => openArtifact(v.id, x.n, { title: v.title, kind: v.kind }));
        o.setAttribute('role', 'option');
        o.setAttribute('aria-selected', x.n === v.version ? 'true' : 'false');
        o.dataset.v = String(x.n);
        const meta = el('span', 'ph-vm', versionMeta(x, now));
        if (str(x.note)) meta.append(el('span', 'ph-vnote', str(x.note)));
        o.append(el('span', 'ph-vn', (x.n === v.version ? '✓ ' : '') + 'v' + x.n), meta);
        drop.append(o);
      }
      box.append(drop);
    }
    if (v.latest && v.version && v.version < v.latest) {
      const old = el('div', 'ph-vold');
      old.id = 'phVersionOld';
      old.append(doc.createTextNode('You are looking at v' + v.version + '. v' + v.latest + ' is available. '));
      const sw = button('ph-vswitch', 'Switch', () => openArtifact(v.id, v.latest, { title: v.title, kind: v.kind }));
      sw.id = 'phVersionSwitch';
      old.append(sw);
      box.append(old);
    }
    const body = el('div', 'ph-viewer-body');
    if (v.state === 'loading') body.append(el('p', 'ph-empty', 'Opening…'));
    else if (v.state === 'open' && v.view === 'image') {
      const img = el('img', 'ph-viewer-img');
      img.alt = v.title;
      img.src = v.url;
      body.append(img);
    } else if (v.state === 'open') {
      const frame = el('iframe', 'ph-viewer-frame');
      frame.setAttribute('sandbox', SANDBOX);
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.title = v.title;
      frame.src = v.url;
      body.append(frame);
    } else {
      const note = el('div', 'ph-viewer-note');
      if (v.state === 'pc') {
        note.className = 'ph-pcmsg';
        note.append(el('b', '', 'Open this on your PC'), doc.createTextNode((v.why ? v.why + ' ' : '') + 'In AIB on ' + S.pcName + ': Artifacts → ' + v.title + '.'));
      } else note.append(el('p', '', v.why));
      body.append(note);
    }
    box.append(body);
    if (viewerEl) viewerEl.replaceWith(box);
    else doc.body.append(box);
    viewerEl = box;
    if (!box.contains(doc.activeElement) || doc.activeElement === box) close.focus({ preventScroll: true });
    navSync();
  }

  /* A waiting approval or question as a card in the stream. Closed: one line with Review / Answer. Open: Deny / Allow once (only
     the options a phone may pick), or the question's fields with Send answer / Decline. */
  function reqCard(c, key, open) {
    const wait = ((c && c.waiting) || []).find((w) => (w.key || 'sign-in') === key);
    const box = el('div', 'ph-req' + (open ? ' open' : '') + (S.landKey === key ? ' flash' : ''));
    box.dataset.req = key;
    if (!wait) return box;
    box.dataset.kind = wait.kind;
    const can = abilities(S.scopes);
    const kindWord = wait.kind === 'permission' ? 'approval' : wait.kind === 'question' ? 'question' : 'sign-in';
    const head = button('ph-req-head', '', () => {
      S.reqOpened[key] = !open;
      if (S.landKey === key) S.landKey = '';
      draw();
    });
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    const rt = el('span', 'ph-rt');
    rt.append(el('b', '', 'Needs you · ' + kindWord));
    const title = wait.kind === 'permission' ? (c.agent ? c.agent + ' asks to: ' : 'Asks to: ') + wait.title : wait.title;
    rt.append(el('span', 'ph-req-title', title));
    if (!open && wait.detail) rt.append(el('span', 'ph-pv', wait.detail));
    head.append(el('span', 'ph-dot need'), rt);
    head.append(
      open
        ? el('span', 'ph-go quiet', 'Hide')
        : el('span', 'ph-go', wait.kind === 'permission' ? 'Review' : wait.kind === 'question' ? 'Answer' : 'Open'),
    );
    box.append(head);
    if (!open) return box;
    const body = el('div', 'ph-rb');
    if (wait.kind === 'permission') {
      if (wait.detail) body.append(el('pre', 'ph-cmd', wait.detail));
      if (c.folder) body.append(el('p', 'ph-note', 'In ' + c.folder));
      const buttons = can.approve && !wait.pcOnly && !S.offline ? approvalButtons(wait) : [];
      if (buttons.length) {
        const row = el('div', 'ph-row ph-answer');
        for (const b of buttons) {
          const x = button('ph-btn ' + b.tone, b.label, () =>
            decide(c, wait, b),
          );
          x.dataset.option = b.optionId;
          x.disabled = S.sending;
          row.append(x);
        }
        body.append(row);
        if (wait.hidden > 0) body.append(el('p', 'ph-note ph-center', 'Other choices are on your PC.'));
      } else if (!can.approve && !wait.pcOnly)
        body.append(
          el('p', 'ph-note', 'Allowing from this phone is off. Answer in AIB on ' + S.pcName + ', or turn it on there in Settings → Remote control.'),
        );
      else if (!S.offline) body.append(el('p', 'ph-note', 'Finish this on your PC.'));
    } else if (wait.kind === 'question') {
      if (wait.pcOnly || !can.answer || S.offline) {
        if (!S.offline)
          body.append(
            el(
              'p',
              'ph-note',
              !wait.pcOnly && !can.answer
                ? 'Answering from this phone is off. Answer in AIB on ' + S.pcName + ', or turn it on there in Settings → Remote control.'
                : 'Finish this on your PC.',
            ),
          );
      } else {
        const values = (S.answers[key] = S.answers[key] || {});
        const fields = fieldsOf(wait.schema);
        for (const f of fields) body.append(fieldEl(key, f, values));
        if (S.actError && S.actKey === key) {
          const e = el('p', 'ph-error', S.actError);
          e.setAttribute('role', 'alert');
          body.append(e);
        }
        const row = el('div', 'ph-row ph-answer');
        const decline = button('ph-btn deny', 'Decline', () => answer(c, wait, fields, false));
        decline.dataset.decline = key;
        decline.disabled = S.sending;
        const go = button('ph-btn allow', 'Send answer', () => answer(c, wait, fields, true));
        go.dataset.answer = key;
        go.disabled = S.sending;
        row.append(decline, go);
        body.append(row);
        body.append(el('p', 'ph-note ph-center', 'Decline tells ' + (c.agent || 'the agent') + ' you won’t answer.'));
      }
    } else if (wait.kind === 'sign-in')
      body.append(el('p', 'ph-note', 'Sign in on the PC: open this chat in AIB on ' + S.pcName + ' and choose Sign in.'));
    else body.append(el('p', 'ph-note', 'Finish this on your PC.'));
    if (wait.kind === 'permission' && S.actError && S.actKey === key) {
      const e = el('p', 'ph-error', S.actError);
      e.setAttribute('role', 'alert');
      body.append(e);
    }
    box.append(body);
    return box;
  }

  async function decide(c, wait, b) {
    const done = await act('permission', { id: c.id, key: wait.key, option: b.optionId }, wait.key);
    if (!done) return;
    S.acted[wait.key] = { kind: b.tone === 'allow' ? 'allow' : 'deny', detail: wait.detail || wait.title };
    toast(b.tone === 'allow' ? 'Allowed once' : 'Denied');
    draw();
  }

  async function answer(c, wait, fields, yes) {
    const values = S.answers[wait.key] || {};
    let body;
    let words = '';
    if (yes) {
      const { content, missing } = contentFrom(fields, values);
      if (missing.length) {
        S.actError = 'Fill in: ' + missing.join(', ') + '.';
        S.actKey = wait.key;
        return draw();
      }
      body = { id: c.id, key: wait.key, action: 'accept', content };
      words = answerWords(fields, content);
    } else body = { id: c.id, key: wait.key, action: 'decline' };
    const done = await act('elicitation', body, wait.key);
    if (!done) return;
    delete S.answers[wait.key];
    S.acted[wait.key] = yes ? { kind: 'answer', answer: words } : { kind: 'decline' };
    toast(yes ? 'Answer sent' : 'Declined');
    draw();
  }

  function unknownBox(c, can) {
    if (!can.send || S.offline || !(c.unknown || []).length) return null;
    const box = el('section', 'ph-wait');
    for (const u of c.unknown) {
      box.append(el('p', '', 'AIB restarted while a message was being sent. The agent may not have received it.'));
      box.append(button('ph-btn quiet', 'It arrived, dismiss', () => act('dismiss-unknown', { id: c.id, clientMessageId: u.clientMessageId })));
    }
    return box;
  }

  /* The "Needs you · Show ↑" bar and what waits to be sent: the top of the bottom bar. */
  function bottomExtra(c, can) {
    const frag = doc.createDocumentFragment();
    const rows = rowsFrom(S.chatEvents, { waiting: c.waiting, acted: S.acted });
    const pending = rows.find((r) => r.kind === 'req');
    if (pending) {
      const wait = (c.waiting || []).find((w) => (w.key || 'sign-in') === pending.key);
      const above = button('ph-above', '', () => {
        S.reqOpened[pending.key] = true;
        S.scrollTo = 'req:' + pending.key;
        draw();
      });
      above.id = 'phAbove';
      above.dataset.above = pending.key;
      above.hidden = true; // checkAbove shows it while the card is out of view
      above.append(
        el('span', 'ph-dot need'),
        el('span', 'ph-above-text', ''),
        el('span', 'ph-above-go', 'Show ↑'),
      );
      above.querySelector('.ph-above-text').append(
        el('b', '', 'Needs you'),
        doc.createTextNode(' · ' + (wait && wait.kind === 'permission' ? 'approval' : wait && wait.kind === 'question' ? 'question' : 'sign-in') + ' above'),
      );
      frag.append(above);
    }
    const q = queueBox(c, can);
    if (q) frag.append(q);
    return frag;
  }

  function queueBox(c, can) {
    const items = (c.queue && c.queue.items) || [];
    const sched = (c.queue && c.queue.scheduled) || []; // Send later: set on the PC; the phone sees them and can cancel one
    if (!items.length && !sched.length) return null;
    const box = el('section', 'ph-queue');
    box.setAttribute('aria-label', 'Messages waiting to send');
    const open = S.qopen || !!S.editing || c.queue.paused || !items.length;
    const head = button('ph-qh', '', () => {
      S.qopen = !open;
      draw();
    });
    head.id = 'phQueueToggle';
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    head.append(
      el(
        'span',
        'ph-qh-title',
        items.length
          ? 'Waiting to send · ' + items.length + (c.queue.paused ? ' · paused' : '') + (sched.length ? ' · ' + sched.length + ' scheduled' : '')
          : 'Scheduled · ' + sched.length,
      ),
      el('span', 'ph-qh-go', open ? 'Hide' : 'Show'),
    );
    box.append(head);
    if (!open) return box;
    let actions = false;
    for (const item of items) {
      const row = el('div', 'ph-queued');
      row.dataset.queued = item.id;
      row.setAttribute('data-rk', 'q:' + item.id);
      const mine = S.editing && S.editing.messageId === item.id;
      if (mine) {
        const ta = el('textarea', 'ph-input');
        ta.id = 'queueEdit';
        ta.rows = 3;
        ta.value = S.editing.text;
        ta.setAttribute('aria-label', 'Edit the queued message');
        on(ta, 'input', (e) => (S.editing.text = e.currentTarget.value));
        row.append(ta);
        const acts = el('div', 'ph-qa');
        const save = button('ph-btn sm', 'Save', () => queueEdit(item.id, 'save'));
        save.dataset.act = 'save';
        acts.append(save, button('ph-btn sm quiet', 'Cancel', () => queueEdit(item.id, 'cancel')));
        row.append(acts);
      } else {
        row.append(el('p', 'ph-queued-text', item.text.length > 400 ? item.text.slice(0, 400) + '…' : item.text));
        if (item.files) row.append(el('p', 'ph-note', item.files === 1 ? 'With 1 file' : 'With ' + item.files + ' files'));
        if (item.sending) row.append(el('p', 'ph-note', 'Sending now…'));
        else if (item.editing) row.append(el('p', 'ph-note', 'Being edited on your PC.'));
        else if (can.send && !S.offline) {
          actions = true;
          const acts = el('div', 'ph-qa');
          const edit = button('ph-btn sm quiet', 'Edit', () => queueEdit(item.id, 'acquire'));
          edit.dataset.act = 'edit';
          const remove = button('ph-btn sm quiet', 'Remove', async () => {
            if (await act('queue-remove', { id: c.id, messageId: item.id })) toast('Removed from the queue');
          });
          remove.dataset.act = 'remove';
          const now = button('ph-btn sm quiet', c.busy && !c.steerable ? 'Send next' : 'Send now', () => act('queue-send-now', { id: c.id, messageId: item.id }));
          now.dataset.act = 'send-now';
          acts.append(edit, remove, now);
          row.append(acts);
        }
      }
      box.append(row);
    }
    for (const item of sched) {
      const row = el('div', 'ph-queued ph-scheduled');
      row.dataset.scheduled = item.id;
      row.setAttribute('data-rk', 's:' + item.id);
      row.append(el('p', 'ph-queued-text', item.text.length > 400 ? item.text.slice(0, 400) + '…' : item.text));
      if (item.error) row.append(el('p', 'ph-note ph-sched-error', item.error));
      row.append(el('p', 'ph-note', 'Scheduled for ' + new Date(item.at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })));
      if (can.send && !S.offline) {
        const acts = el('div', 'ph-qa');
        const cancel = button('ph-btn sm quiet', 'Cancel', async () => {
          if (await act('schedule-cancel', { id: c.id, messageId: item.id })) toast('Scheduled message cancelled');
        });
        cancel.dataset.act = 'cancel-scheduled';
        acts.append(cancel);
        row.append(acts);
      }
      box.append(row);
    }
    if (c.queue.paused && can.send && !S.offline && items.some((i) => !i.sending && !i.editing)) {
      const row = el('div', 'ph-queued ph-paused');
      row.append(el('p', 'ph-note', (c.queue.message ? c.queue.message + '. ' : 'Paused after Stop. ') + 'Resume sends the next message.'));
      const resume = button('ph-btn sm', 'Resume', () => act('queue-resume', { id: c.id }));
      resume.dataset.act = 'resume';
      row.append(resume); // a Stop (or a failed turn) paused the queue: it goes on from here too
      box.append(row);
    } else if (actions && c.busy) box.append(el('p', 'ph-note ph-qnote', 'Send now never stops the current turn: the message goes in now, or first when this turn ends.'));
    return box;
  }

  /* The bottom bar: the Needs you bar, what waits to be sent, the message box and Send, and Stop while the agent works. The same
     form stays between polls, so the text and the caret are never lost; only its parts around the box change. */
  let composerEl = null;
  function composer() {
    if (!composerEl) {
      const bar = el('form', 'ph-bottom ph-composer');
      bar.id = 'phComposer';
      bar.noValidate = true;
      const extra = el('div', 'ph-extra');
      extra.id = 'phBottomExtra';
      const err = el('p', 'ph-error ph-act-error');
      err.id = 'phActError';
      err.setAttribute('role', 'alert');
      const row = el('div', 'ph-composer-row');
      const ta = el('textarea', 'ph-input');
      ta.id = 'phPrompt';
      ta.rows = 1;
      ta.setAttribute('aria-label', 'Message');
      ta.addEventListener('input', () => {
        S.draft = ta.value;
        ta.style.height = 'auto';
        ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
      });
      const stop = el('button', 'ph-stop', '■');
      stop.type = 'button';
      stop.id = 'phStop';
      stop.setAttribute('aria-label', 'Stop the current turn');
      stop.addEventListener('click', async () => {
        if (await act('cancel', { id: S.chatId })) toast('Stopped');
      });
      const send = el('button', 'ph-send', '↑');
      send.type = 'submit';
      send.id = 'phSend';
      send.setAttribute('aria-label', 'Send');
      row.append(attachButton('chat'), ta, stop, send);
      const hint = el('p', 'ph-hint');
      hint.id = 'phHint';
      const chips = el('div', 'ph-chips-slot');
      chips.id = 'phChipsSlot';
      bar.append(extra, err, chips, row, hint);
      bar.addEventListener('submit', (event) => {
        event.preventDefault();
        sendDraft();
      });
      composerEl = bar;
    }
    const bar = composerEl;
    const c = S.chat || {};
    const ta = bar.querySelector('#phPrompt');
    if (ta.value !== S.draft) ta.value = S.draft;
    ta.placeholder = 'Message ' + (c.agent || 'the agent');
    bar.querySelector('#phSend').disabled = S.sending || S.attachBusy.chat > 0;
    patchChildren(bar.querySelector('#phChipsSlot'), [chipsEl('chat')]);
    bar.querySelector('#phStop').hidden = !c.busy;
    patchChildren(bar.querySelector('#phBottomExtra'), [...bottomExtra(c, abilities(S.scopes)).childNodes]);
    const err = bar.querySelector('#phActError');
    err.textContent = S.actKey ? '' : S.actError;
    err.hidden = !err.textContent;
    const hint = bar.querySelector('#phHint');
    hint.textContent = S.sending && S.attach.chat.length
      ? 'Sending ' + sizeWords(S.attach.chat.reduce((n, x) => n + x.size, 0)) + '…'
      : c.busy
      ? (c.agent || 'The agent') + ' is working. Send ' + (c.steerable ? 'gives it your message now' : 'adds your message to the queue') + '; ■ stops the turn.'
      : '';
    hint.hidden = !hint.textContent || !!err.textContent;
    return bar;
  }

  // ---- attachments: 📎 in the message box (a chat and New chat) -> Take photo / Choose photos / Choose files; chips; sent with
  // the message (prompt, steer or queue; New chat's first message). Bytes only, the PC composer's limits (ATTACH); a big photo is
  // scaled to ATTACH.longEdge and sent as JPEG (which also drops its EXIF data, such as where it was taken). ----
  const SVG = 'http://www.w3.org/2000/svg';
  function clipIcon() {
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS(SVG, 'path');
    path.setAttribute('d', 'M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.9-8.9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6l8.2-8.2');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    return svg;
  }
  function attachButton(target) {
    const b = button('ph-attach', '', () => openAttach(target));
    b.id = target === 'new' ? 'phNewAttach' : 'phAttach';
    b.setAttribute('aria-label', 'Attach photos or files');
    b.append(clipIcon());
    return b;
  }
  /* What the agent of `target` can take ({pictures, binary}), or null while unknown (New chat), and its name. */
  function attachTakes(target) {
    if (target === 'chat') {
      const c = S.chat || {};
      return { takes: c.takes && typeof c.takes === 'object' ? c.takes : null, agent: c.agent || 'This agent' };
    }
    const nc = S.nc || {};
    const a = (nc.agents || []).find((x) => x.id === nc.agent);
    return { takes: null, agent: (a && a.name) || 'This agent' };
  }
  /* The three file inputs, outside #app (a poll's draw never takes them). Camera: one photo; photos: several; files: anything. */
  let pickEls = null;
  function pickers() {
    if (pickEls) return pickEls;
    const make = (id, accept, multiple, capture) => {
      const input = el('input', 'ph-pickfile');
      input.type = 'file';
      input.id = id;
      if (accept) input.accept = accept;
      if (multiple) input.multiple = true;
      if (capture) input.setAttribute('capture', 'environment');
      input.tabIndex = -1;
      input.setAttribute('aria-hidden', 'true');
      input.addEventListener('change', () => {
        const files = [...(input.files || [])];
        const target = input.dataset.target === 'new' ? 'new' : 'chat';
        input.value = '';
        if (files.length) addPicked(files, target);
      });
      doc.body.append(input);
      return input;
    };
    pickEls = {
      camera: make('phPickCamera', 'image/*', false, true),
      photos: make('phPickPhotos', 'image/*', true, false),
      files: make('phPickFiles', '', true, false),
    };
    return pickEls;
  }
  function openAttach(target) {
    pickers();
    S.menu = { kind: 'attach', target };
    drawMenu();
  }
  function attachMenu(sheet, m) {
    sheet.setAttribute('aria-label', 'Attach');
    const { takes, agent } = attachTakes(m.target);
    const noPics = takes && !takes.pictures;
    const head = el('div', 'ph-mh');
    head.append(el('b', '', 'Attach'), el('span', '', 'Up to ' + ATTACH.images + ' photos and ' + ATTACH.files + ' files, 20 MB in all'));
    sheet.append(head);
    const pick = (which) => () => {
      const target = m.target;
      const input = pickers()[which];
      input.dataset.target = target;
      S.menu = null;
      drawMenu();
      input.click(); // still inside the tap: the phone opens its camera or picker
    };
    const camera = menuItem('camera', '◉', 'Take photo', pick('camera'), noPics ? agent + ' can’t take pictures' : '');
    const photos = menuItem('photos', '▣', 'Choose photos', pick('photos'), noPics ? agent + ' can’t take pictures' : '');
    camera.disabled = photos.disabled = !!noPics;
    const files = menuItem('files', '▤', 'Choose files', pick('files'), takes && !takes.binary ? 'Text files only' : '');
    sheet.append(camera, photos, files, menuItem('cancel', '', 'Cancel', closeMenu));
  }
  function base64Of(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return root.btoa(bin);
  }
  const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
  const blobOf = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
  function canvasOf(bitmap, width, height) {
    const canvas = doc.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; // a see-through PNG sent as JPEG gets white, not black
    g.fillRect(0, 0, width, height);
    g.drawImage(bitmap, 0, 0, width, height);
    return canvas;
  }
  function thumbOf(bitmap) {
    try {
      const t = fitInside(bitmap.width, bitmap.height, 112);
      return canvasOf(bitmap, t.width, t.height).toDataURL('image/jpeg', 0.7);
    } catch {
      return '';
    }
  }
  const pickId = () => 'att-' + randomHex(6);
  /* A picked picture as it will be sent (image-fit.js, the PC composer's rule): a PNG, JPEG, GIF or WebP that fits (long edge
     ATTACH.longEdge, 5 MB) goes as it is; a bigger one is shrunk (a PNG stays PNG while that fits, else WebP or JPEG) and its chip says
     "resized W×H → w×h"; another type the phone can read (HEIC) is written as JPEG. GIFs go as they are (scaling would stop them moving). */
  async function preparePicture(file, name, mime) {
    let bitmap = null;
    try {
      bitmap = await root.createImageBitmap(file);
    } catch {
      bitmap = null;
    }
    const known = PICTURE_TYPES.includes(mime);
    if (!bitmap) {
      if (!known) throw Error(name + ': this picture type can’t be sent. Pick a JPEG or PNG.');
      const bytes = await bytesOf(file);
      return { id: pickId(), kind: 'image', name, mime, size: bytes.length, data: base64Of(bytes), thumb: '' };
    }
    try {
      const thumb = thumbOf(bitmap);
      const fit = await Fit.shrink(file, { bitmap, name });
      if (fit.error) throw Error(name + ': ' + fit.error);
      const bytes = await bytesOf(fit.file);
      const type = fit.changed ? fit.file.type : mime;
      const item = { id: pickId(), kind: 'image', name: fit.changed ? fit.file.name : name, mime: type, size: bytes.length, data: base64Of(bytes), thumb };
      if (fit.changed) item.note = fit.note;
      return item;
    } finally {
      bitmap.close();
    }
  }
  function decodesAsText(bytes) {
    if (bytes.includes(0)) return false;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return true;
    } catch {
      return false;
    }
  }
  async function prepareFile(file) {
    const name = cleanFileName(file.name);
    const mime = String(file.type || '').toLowerCase().split(';')[0].trim();
    if (!file.size) throw Error(name + ': the file is empty.');
    if (PICTURE_TYPES.includes(mime) || /^image\/(heic|heif|avif|bmp)$/.test(mime)) return preparePicture(file, name, mime);
    if (file.size > ATTACH.binaryBytes) throw Error(name + ': files can be at most 10 MB.');
    const bytes = await bytesOf(file);
    const text = looksText(name, mime) && decodesAsText(bytes);
    return { id: pickId(), kind: 'file', name, mime, size: bytes.length, text, data: base64Of(bytes) };
  }
  async function addPicked(files, target) {
    const { takes, agent } = attachTakes(target);
    const notes = [];
    S.attachNote[target] = '';
    S.attachBusy[target]++;
    draw();
    for (const file of files) {
      let item = null;
      try {
        item = await prepareFile(file);
      } catch (error) {
        notes.push(String((error && error.message) || 'This file could not be read.'));
        continue;
      }
      const why = attachProblem(S.attach[target], item, takes, agent);
      if (why) notes.push(why);
      else S.attach[target] = [...S.attach[target], item];
    }
    S.attachBusy[target]--;
    S.attachNote[target] = [...new Set(notes)].join(' · ');
    draw();
  }
  function removeChip(target, id) {
    S.attach[target] = S.attach[target].filter((x) => x.id !== id);
    S.attachNote[target] = '';
    draw();
  }
  /* The chosen pictures and files above the message box: a thumbnail (pictures) or the file's type, the name, the size, ×. */
  function chipsEl(target) {
    const items = S.attach[target];
    const box = el('div', 'ph-chips');
    box.id = target === 'new' ? 'phNewChips' : 'phChips';
    if (items.length) {
      const list = el('ul', 'ph-chip-list');
      list.setAttribute('aria-label', 'Attached');
      for (const item of items) {
        const chip = el('li', 'ph-chip ' + (item.kind === 'image' ? 'pic' : 'file'));
        chip.dataset.chip = item.id;
        chip.setAttribute('data-rk', 'chip:' + item.id);
        if (item.kind === 'image' && item.thumb) {
          const img = el('img', 'ph-chip-thumb');
          img.src = item.thumb;
          img.alt = '';
          chip.append(img);
        } else chip.append(el('span', 'ph-chip-ext', (extOf(item.name) || (item.kind === 'image' ? 'img' : 'file')).slice(0, 4).toUpperCase()));
        const t = el('span', 'ph-chip-t');
        t.append(el('span', 'ph-chip-name', item.name), el('small', '', sizeWords(item.size)));
        if (item.note) {
          const n = el('small', 'ph-chip-resized', item.note);
          n.dataset.resized = item.id;
          t.append(n);
        }
        chip.append(t);
        const x = button('ph-chip-x', '×', () => removeChip(target, item.id));
        x.setAttribute('aria-label', 'Remove ' + item.name);
        x.dataset.remove = item.id;
        chip.append(x);
        list.append(chip);
      }
      box.append(list);
    }
    if (S.attachBusy[target]) box.append(el('p', 'ph-note ph-chip-busy', 'Adding…'));
    if (S.attachNote[target]) {
      const note = el('p', 'ph-error ph-attach-note', S.attachNote[target]);
      note.id = target === 'new' ? 'phNewAttachNote' : 'phAttachNote';
      note.setAttribute('role', 'alert');
      box.append(note);
    }
    box.hidden = !box.childNodes.length;
    return box;
  }

  /* The bottom bar when this phone can't send here (its switch is off, or the chat can't take messages): what waits, and why. */
  function bottomNote(c, text) {
    const bar = el('div', 'ph-bottom');
    bar.id = 'phBottom';
    bar.append(bottomExtra(c, abilities(S.scopes)));
    if (text) bar.append(el('p', 'ph-pconly', text));
    return bar;
  }

  /* Show the "Needs you · Show ↑" bar while its waiting card is out of view (above or below what the screen shows). */
  function checkAbove() {
    const bar = doc.getElementById('phAbove');
    if (!bar) return;
    const card = doc.querySelector('.ph-req[data-req="' + CSS.escape(bar.dataset.above) + '"]');
    if (!card) {
      bar.hidden = true;
      return;
    }
    const head = doc.querySelector('.ph-head');
    const bottom = bar.closest('.ph-bottom');
    const top = head ? head.getBoundingClientRect().bottom : 0;
    const r = card.getBoundingClientRect();
    bar.hidden = true; // measure the bottom bar without it
    const end = bottom ? bottom.getBoundingClientRect().top : root.innerHeight;
    const out = r.bottom < top + 8 || r.top > end - 8;
    bar.hidden = !out;
  }

  function fieldEl(reqKey, f, values) {
    const wrap = el('div', 'ph-field');
    wrap.dataset.field = f.key;
    wrap.append(el('p', 'ph-field-title', f.title + (f.required ? '' : ' (optional)')));
    if (f.description) wrap.append(el('p', 'ph-note', f.description));
    if (f.type === 'choice' || f.type === 'bool' || f.type === 'multi') {
      for (const ch of f.choices) {
        const picked = f.type === 'multi' ? (values[f.key] || []).includes(ch.value) : values[f.key] === ch.value;
        const b = button('ph-opt' + (picked ? ' on' : ''), ch.label, () => {
          if (f.type === 'multi') {
            const now = new Set(values[f.key] || []);
            if (now.has(ch.value)) now.delete(ch.value);
            else now.add(ch.value);
            values[f.key] = [...now];
          } else values[f.key] = ch.value;
          if (S.actKey === reqKey) S.actError = '';
          draw();
        });
        b.setAttribute('aria-pressed', picked ? 'true' : 'false');
        wrap.append(b);
      }
    } else {
      const input = el(f.type === 'number' ? 'input' : 'textarea', 'ph-input');
      input.id = 'phField-' + reqKey + '-' + f.key;
      if (f.type === 'number') {
        input.type = 'number';
        input.inputMode = f.integer ? 'numeric' : 'decimal';
      } else input.rows = 2;
      input.value = values[f.key] == null ? '' : String(values[f.key]);
      input.setAttribute('aria-label', f.title);
      on(input, 'input', (e) => (values[f.key] = e.currentTarget.value));
      wrap.append(input);
    }
    return wrap;
  }

  function chatMain() {
    const c = S.chat;
    const body = el('main', 'ph-chat' + (S.offline ? ' ph-stale' : ''));
    if (!c) {
      body.append(el('p', 'ph-empty', 'Loading…'));
      return body;
    }
    if (c.gone) {
      body.append(el('p', 'ph-empty', 'This chat has no agent open on ' + S.pcName + ' any more. Go back to your chats: it is in the list as Ready.'));
      return body;
    }
    const can = abilities(S.scopes);
    if (c.cached && S.offline) body.append(copyNote());
    if (c.truncated) body.append(earlierEl());
    const rows = rowsFrom(S.chatEvents, { waiting: c.waiting, acted: S.acted });
    const list = el('div', 'ph-list');
    drawRows(list, rows, c);
    if (!rows.length && !(c.helpers || []).length) list.append(el('p', 'ph-empty', 'No messages yet.'));
    body.append(list);
    const unknown = unknownBox(c, can);
    if (unknown) body.append(unknown);
    const live = liveLine(c, rows);
    if (live) {
      const p = el('p', 'ph-live');
      p.setAttribute('role', 'status');
      p.append(el('span', 'ph-spin'), doc.createTextNode(live));
      body.append(p);
    }
    if (c.closed) body.append(el('p', 'ph-pconly', 'This chat stopped on ' + S.pcName + '.' + (c.error ? ' ' + c.error : '')));
    return body;
  }

  /* The chat screen: header, the conversation, the bottom bar (the composer when this phone may send and the PC answers). */
  function drawChat() {
    const c = S.chat;
    const meta = S.chatMeta || {};
    const title = (c && c.title) || S.chatTitle || 'Chat';
    const w = c && !c.gone ? stateWords(c) : null;
    const agent = (c && c.agent) || meta.agent || '';
    const project = (c && c.project) || meta.project;
    const helpers = (c && !c.gone && c.helpers) || [];
    // the chip says "Working · N subagents" in small text on one line when the reply ended; with subagents running a tap on it scrolls to the Subagents card (their count is in that card)
    const chipGo = () => {
      S.subsOpen = true;
      S.scrollTo = 'subs';
      draw();
    };
    let arts = null;
    if (c && !c.gone && c.savedKey) {
      const n = S.artCount[c.savedKey];
      arts = button('ph-ic ph-hdart', '▤', () =>
        openArts({ kind: 'live', chat: { key: c.savedKey, id: c.id }, title, agent, project }, 'chat'),
      );
      arts.id = 'phArtsBtn';
      arts.setAttribute('aria-label', 'Artifacts' + (n == null ? '' : ' (' + n + ')'));
      if (n != null) arts.append(el('span', 'ph-cnt', String(n)));
    }
    const parts = [
      header(title, {
        back: goHome,
        sub: project ? projectLine(project, [agent]) : agent,
        tools: [arts],
        chip: S.offline
          ? ['Offline', 'off']
          : w && !c.cached
            ? [w.chip || w.text.split(' · ')[0], w.tone, w.chip && helpers.length ? chipGo : null]
            : null,
      }),
    ];
    if (S.offline) parts.push(offlineBox());
    const main = chatMain();
    const job = S.newJob && S.newJob.id === S.chatId ? S.newJob : null;
    if (job && job.note) {
      const note = el('p', 'ph-notice mine', job.note);
      note.id = 'phNewNote';
      const list = main.querySelector('.ph-list');
      if (list) list.prepend(note);
      else main.prepend(note);
    }
    parts.push(main);
    if (!c || c.gone) return parts;
    if (c.cached) {
      parts.push(bottomNote(c, '')); // a saved copy: read only until the PC answers
      return parts;
    }
    const can = abilities(S.scopes);
    if (job && job.state === 'opening' && !c.closed) {
      parts.push(bottomNote(c, 'Starting this chat on ' + S.pcName + '… Your first message goes as soon as it is ready.'));
      return parts;
    }
    if (c.closed) {
      if (c.savedKey) parts.push(continueBar(c.savedKey));
    } else if (!S.offline && can.send && c.ready) parts.push(composer());
    else if (S.offline) parts.push(bottomNote(c, ''));
    else if (!can.send) parts.push(bottomNote(c, 'Sending from this phone is off. Reply in AIB on ' + S.pcName + '.'));
    else if (c.state === 'opening') parts.push(bottomNote(c, 'Starting this chat on ' + S.pcName + '…'));
    else parts.push(bottomNote(c, 'This chat cannot take messages right now. Open it in AIB on your PC.'));
    return parts;
  }

  /* A computer's browser (guessKind): the pairing page says "computer" (the approver on the PC still picks the kind). */
  function computerLike() {
    try {
      return guessKind(deviceFacts()) === 'computer';
    } catch {
      return false;
    }
  }
  const deviceWord = () => (computerLike() ? 'computer' : 'phone');
  function guessName() {
    const ua = String(root.navigator.userAgent || '');
    if (computerLike()) {
      const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
      const what = /Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) && !/Android/.test(ua) ? 'Linux PC' : 'Laptop';
      return browser ? what + ' (' + browser + ')' : what;
    }
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    const m = ua.match(/Android [\d.]+; ([^;)]+?)(?: Build|\))/);
    if (m && m[1] && !/^K$/.test(m[1])) return m[1].trim().slice(0, 40);
    return /Android/.test(ua) ? 'Android phone' : 'Phone';
  }

  function drawPair() {
    const frag = doc.createDocumentFragment();
    frag.append(header('Pair with AIB'));
    const body = el('main');
    const p = S.pairing || {};
    if (p.waiting) {
      body.append(el('h2', 'ph-section', 'Check these match your PC'));
      const words = el('p', 'ph-words', p.checkWords.join(' '));
      words.id = 'checkWords';
      body.append(words);
      body.append(el('p', '', 'Your PC now shows the same two words. Click Approve there.'));
      body.append(el('p', 'ph-note', 'Waiting for you to approve on the PC…'));
      frag.append(body);
      return frag;
    }
    if (p.rejected) {
      body.append(el('p', 'ph-error', 'Pairing was rejected on the PC.'));
      body.append(
        button('ph-btn', 'Start again', () => {
          S.pairing = null;
          S.pairSecret = '';
          draw();
        }),
      );
      frag.append(body);
      return frag;
    }
    body.append(el('p', '', 'Connect this ' + deviceWord() + ' to ' + S.pcName + '.'));
    const form = el('form', 'ph-form');
    form.noValidate = true;
    if (!S.pairSecret) {
      const l = el('label', '', 'Pairing code');
      l.htmlFor = 'pairCode';
      const code = el('input');
      code.id = 'pairCode';
      code.autocomplete = 'off';
      code.autocapitalize = 'none';
      code.spellcheck = false;
      code.placeholder = 'six words';
      code.value = p.code || '';
      form.append(
        l,
        code,
        el(
          'p',
          'ph-note',
          computerLike()
            ? 'In AIB on ' + S.pcName + ': Settings → Remote control → Add a phone or computer shows the six words.'
            : 'On your PC: Settings → Remote control → Add a phone shows the six words.',
        ),
      );
    }
    const nl = el('label', '', 'Name this ' + deviceWord());
    nl.htmlFor = 'pairName';
    const name = el('input');
    name.id = 'pairName';
    name.maxLength = 40;
    name.autocomplete = 'off';
    name.value = p.name || guessName();
    form.append(nl, name);
    if (p.error) {
      const e = el('p', 'ph-error', p.error);
      e.setAttribute('role', 'alert');
      form.append(e);
    }
    const go = el('button', 'ph-btn', p.busy ? 'Pairing…' : 'Pair this ' + deviceWord());
    go.type = 'submit';
    go.id = 'pairGo';
    go.disabled = !!p.busy;
    form.append(go);
    on(form, 'submit', (event) => {
      event.preventDefault();
      const codeInput = doc.getElementById('pairCode');
      claim(codeInput ? codeInput.value : '', doc.getElementById('pairName').value);
    });
    body.append(form);
    frag.append(body);
    return frag;
  }

  function drawRemoved() {
    const frag = doc.createDocumentFragment();
    frag.append(header('AIB', { sub: S.pcName }));
    const body = el('main');
    body.append(el('p', 'ph-error', 'This ' + deviceWord() + ' is no longer paired with ' + S.pcName + '.'));
    body.append(
      el(
        'p',
        '',
        computerLike()
          ? 'To use it again, open Settings → Remote control in AIB on ' + S.pcName + ' and click Add a phone or computer.'
          : 'To use it again, open Settings → Remote control in AIB on the PC and click Add a phone.',
      ),
    );
    body.append(
      button('ph-btn', 'Pair again', () => {
        S.screen = 'pair';
        S.pairing = null;
        draw();
      }),
    );
    frag.append(body);
    return frag;
  }

  /* Put the screen's parts in #app: the same screen (and chat) as before is patched (only what changed); another screen replaces
     it. The composer, when it is already there, is never taken out (the keyboard stays up). */
  let shown = '';
  const shownKey = () => S.screen + ':' + (S.screen === 'chat' ? S.chatId : S.screen === 'saved' ? S.savedKey : '');
  function place(parts, same) {
    if (same) patchChildren(app, parts);
    else {
      const keepNode = composerEl && parts.includes(composerEl) && composerEl.parentNode === app ? composerEl : null;
      if (!keepNode) app.replaceChildren(...parts.map(live));
      else {
        for (const n of [...app.childNodes]) if (n !== keepNode) n.remove();
        const at = parts.indexOf(keepNode);
        keepNode.before(...parts.slice(0, at).map(live));
        keepNode.after(...parts.slice(at + 1).map(live));
      }
    }
    rowCache.clear();
    for (const n of app.querySelectorAll('[data-rk]')) if (n.__sig) rowCache.set(n.getAttribute('data-rk'), n);
  }

  /* The room under the chat list for + New chat: from where the button really sits (its size with the phone's text size, the
     home bar, a browser's bottom toolbar), plus a 16 px gap. phone.css gives the same room for the usual size, so the first draw
     does not move. Only the list's bottom padding changes, never anything above it. */
  function fitFab() {
    const fab = doc.getElementById('phNewChat');
    const home = app.querySelector('.ph-home.ph-fab-space');
    if (!fab || !home) return;
    const r = fab.getBoundingClientRect();
    if (!r.height) return;
    const appPad = parseFloat(root.getComputedStyle(app).paddingBottom) || 0;
    const v = Math.max(0, Math.ceil(root.innerHeight - r.top + 16 - appPad)) + 'px';
    if (home.style.paddingBottom !== v) home.style.paddingBottom = v; // before the frame is painted: nothing jumps
  }

  function draw() {
    const y = root.scrollY;
    const d = doc.documentElement;
    const height = d.scrollHeight;
    const atEnd = root.innerHeight + y >= height - 40;
    const active = doc.activeElement;
    const focusId = active && active.id;
    const range = active && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
    const same = shown === shownKey();
    if (!same) rowCache.clear(); // another screen or chat: nothing on screen is kept
    shown = shownKey();
    const parts =
      S.screen === 'home'
        ? drawHome()
        : S.screen === 'chat'
          ? drawChat()
          : S.screen === 'saved'
            ? drawSaved()
            : S.screen === 'new'
              ? drawNew()
              : S.screen === 'arts'
                ? drawArts()
            : S.screen === 'pair'
              ? drawPair()
              : S.screen === 'removed'
                ? drawRemoved()
                : S.screen === 'setup'
                  ? drawSetup()
                  : S.screen === 'offline'
                    ? drawOfflineStart()
                    : el('p', 'ph-loading', 'Connecting…');
    const list = (Array.isArray(parts) ? parts : [parts]).flatMap((n) => (n.nodeType === 11 ? [...n.childNodes] : [n]));
    // the banner: only inside a chat, about another chat (never on the chat list)
    if (S.banner && inChat() && !S.offline) list.splice(1, 0, bannerEl());
    place(list, same);
    fitFab();
    if (S.viewer && (S.screen === 'removed' || S.screen === 'pair')) closeArtifact(); // this phone may not see it any more
    app.dataset.screen = S.screen;
    navSync();
    if (focusId) {
      const f = doc.getElementById(focusId);
      if (f && f.focus && doc.activeElement !== f) {
        f.focus({ preventScroll: true });
        if (range && f.setSelectionRange) {
          try {
            f.setSelectionRange(range[0], range[1]);
          } catch {
            /* not a text box */
          }
        }
      }
    }
    // Reply on an inbox card: the chat's message box gets the focus once the chat has loaded
    if (S.focusPrompt && S.screen === 'chat' && S.chat) {
      const p = doc.getElementById('phPrompt');
      if (p) {
        S.focusPrompt = false;
        p.focus({ preventScroll: true });
      }
    }
    const to = S.scrollTo;
    if (to && (S.screen === 'chat' || S.screen === 'saved') && (S.chat || S.saved)) {
      S.scrollTo = '';
      let target = null;
      if (to.startsWith('keep:')) {
        // Load earlier put rows in front: the same distance to the end as before, so what you read stays where it was
        root.scrollTo(0, Math.max(0, d.scrollHeight - Number(to.slice(5))));
        checkAbove();
        return;
      }
      if (to.startsWith('req:')) target = doc.querySelector('.ph-req[data-req="' + CSS.escape(to.slice(4)) + '"]');
      else if (to === 'subs') target = doc.getElementById('phSubs');
      if (target) {
        const head = doc.querySelector('.ph-head');
        const top = target.getBoundingClientRect().top + root.scrollY - (head ? head.getBoundingClientRect().height : 0) - 12;
        root.scrollTo(0, Math.max(0, top));
      } else root.scrollTo(0, d.scrollHeight);
    } else if (same) {
      if (inChat() && atEnd && d.scrollHeight > height) root.scrollTo(0, d.scrollHeight); // at the end: keep up with new rows
    } else if (inChat() && atEnd && y > 0) root.scrollTo(0, d.scrollHeight);
    else root.scrollTo(0, y);
    // else nothing: the rows were patched in place, and the browser's scroll anchoring keeps what you read where it is when rows
    // above it change (a fling is never stopped by a scrollTo)
    checkAbove();
  }

  /* Leaving a chat: what belongs to it goes. */
  function leaveChat() {
    if (S.editing) queueEdit(S.editing.messageId, 'cancel');
    flushCopy(); // the chat's newest copy is written now (a held-back write)
    S.copySig = '';
    S.fromCopy = 0;
    S.openedAt = 0;
    S.chat = null;
    S.chatId = '';
    S.chatEvents = [];
    S.chatMeta = null;
    S.savedKey = '';
    S.saved = null;
    S.keepMin = 0;
    S.older = { busy: false, error: false };
    S.outputs = {};
    S.continuing = false;
    S.actError = '';
    S.actKey = '';
    S.open.clear();
    S.reqOpened = {};
    S.land = '';
    S.landKey = '';
    S.scrollTo = '';
    S.subsOpen = false;
    S.subOpen.clear();
    S.qopen = false;
    S.banner = null;
    S.newJob = null;
    S.filterOpen = false;
  }

  function goHome() {
    leaveChat();
    S.focusPrompt = false;
    clearTimeout(S.timer);
    if (!S.booted) {
      // a saved copy opened while the page had never reached the PC: back to that screen (its list of copies), trying again
      S.screen = 'offline';
      draw();
      root.scrollTo(0, 0);
      retry();
      return;
    }
    S.screen = 'home';
    draw();
    root.scrollTo(0, S.inbox ? 0 : S.homeY); // back on the list where you left it
    tick();
  }

  /* A chat that is not running (item: its home card, for the header's project and agent). */
  function openSaved(key, title, item) {
    leaveChat();
    S.screen = 'saved';
    S.savedKey = key;
    S.chatTitle = title || '';
    S.chatMeta = item ? { project: item.project, agent: item.agent } : null;
    S.scrollTo = 'end';
    S.openedAt = Date.now();
    draw();
    root.scrollTo(0, 0);
    clearTimeout(S.timer);
    showCopy('saved', key) // its saved copy at once, if this phone has one
      .then(() => (S.screen === 'saved' && S.savedKey === key ? loadSaved() : null))
      .then(() => schedule(HOME_MS))
      .catch((error) => {
        if (!(error instanceof Offline)) throw error;
        S.offline = true;
        draw();
        schedule(HOME_MS);
      });
  }

  /* Continue this chat: the PC starts it again with its saved settings; then the chat opens here as a live chat. */
  async function continueChat(key) {
    if (S.continuing || !key) return;
    S.continuing = true;
    S.actError = '';
    draw();
    let r = null;
    try {
      r = await call('POST', '/api/remote/continue', { key });
    } catch {
      r = null;
    }
    S.continuing = false;
    if (r && r.status === 401) return removed();
    if (!r || r.status !== 200 || !r.data.id) {
      S.actError = r ? r.data.error || 'That did not work. Try again.' : "Can't reach " + S.pcName + '. Nothing was started.';
      draw();
      return;
    }
    const title = (S.saved && S.saved.title) || (S.chat && S.chat.title) || S.chatTitle;
    const meta = S.chatMeta;
    toast('Running on ' + S.pcName);
    openChat(r.data.id, title, false, meta);
  }

  /* Open a live chat. land: a notification or a banner brought you here (its waiting card opens and comes into view). item: the
     home card (or {project, agent}) for the header before the chat loads. */
  function openChat(id, title, land, item) {
    const meta = item ? { project: item.project, agent: item.agent } : S.chatMeta;
    leaveChat();
    S.screen = 'chat';
    S.chatId = id;
    S.chatTitle = title || '';
    S.chatMeta = meta || null;
    S.land = land ? 'first' : '';
    S.answers = {};
    S.draft = '';
    S.attach.chat = [];
    S.attachNote.chat = '';
    S.editing = null;
    S.openedAt = Date.now();
    draw();
    root.scrollTo(0, 0);
    clearTimeout(S.timer);
    showCopy('chat', id) // its saved copy at once, if this phone has one
      .then(() => (S.screen === 'chat' && S.chatId === id ? loadChat(true) : null))
      .then(() => schedule(CHAT_MS))
      .catch((error) => {
        if (!(error instanceof Offline)) throw error;
        S.offline = true;
        draw();
        schedule(CHAT_MS);
      });
  }

  // ---- actions (answer, approve once, send, stop, queued messages) ----
  /* One phone action; on success the chat reloads at once. A refusal's own words are shown (on the card it came from, `key`, or
     above the composer). */
  async function act(op, body, key) {
    if (S.sending) return null;
    S.sending = true;
    S.actError = '';
    S.actKey = key || '';
    draw();
    let r = null;
    try {
      r = await call('POST', '/api/remote/' + op, body, body && body.attachments ? UPLOAD_MS : TIMEOUT_MS);
    } catch {
      r = null;
    }
    S.sending = false;
    S.actStatus = r ? r.status : 0;
    if (r && r.status === 401) {
      removed();
      return null;
    }
    if (!r || r.status !== 200) {
      S.actError = r ? r.data.error || 'That did not work. Try again.' : "Can't reach " + S.pcName + '. Nothing was sent.';
      draw();
      return null;
    }
    S.actKey = '';
    draw();
    clearTimeout(S.timer);
    tick();
    return r.data;
  }

  function newMessageId() {
    return 'phone-' + randomHex(12);
  }

  async function sendDraft() {
    const text = S.draft;
    const c = S.chat;
    const items = S.attach.chat;
    if (!c || (!text.trim() && !items.length) || S.sending || S.attachBusy.chat) return;
    const job = S.newJob && S.newJob.id === c.id ? S.newJob : null;
    const how = firstSend(job, c.id);
    const op = how.first ? 'new/first' : c.busy ? (c.steerable ? 'steer' : 'queue') : 'prompt';
    // the first message keeps its id (a repeat is dropped by the agent host); after a restart, a changed text is a new message
    const cmid = how.cmid && (how.first || text === job.text) ? how.cmid : newMessageId();
    const body = { id: c.id, text, clientMessageId: cmid };
    if (items.length) body.attachments = attachBody(items);
    const done = await act(op, body);
    if (done && job && (how.first || how.cmid)) job.state = 'sent';
    if (!done && how.first && S.actStatus === 404) {
      // AIB restarted and forgot this start: the next Send is a normal message with the same id
      job.state = 'gone';
      S.actError = 'AIB restarted on ' + S.pcName + '. Your message was not sent: send it again.';
      draw();
    }
    if (done) {
      S.draft = '';
      S.attach.chat = S.attach.chat.filter((x) => !items.includes(x));
      S.attachNote.chat = '';
      const ta = doc.getElementById('phPrompt');
      if (ta) {
        ta.value = '';
        ta.style.height = 'auto';
      }
      if (op === 'queue') {
        S.qopen = true;
        toast('Added to the queue');
      }
      S.scrollTo = 'end';
      draw();
    }
  }

  async function queueEdit(messageId, action) {
    const ed = S.editing;
    const body = { id: S.chatId, messageId, action };
    if (action !== 'acquire') body.leaseId = ed ? ed.leaseId : null;
    if (action === 'save') body.text = ed ? ed.text : '';
    if (action === 'cancel') S.editing = null;
    const r = await act('queue-edit', body);
    if (action === 'acquire' && r && r.leaseId) {
      S.editing = { messageId, leaseId: r.leaseId, text: typeof r.text === 'string' ? r.text : '', renewed: Date.now() };
      draw();
    } else if (action === 'save' && r) {
      S.editing = null;
      draw();
    }
  }

  function renewEdit() {
    const ed = S.editing;
    if (!ed) return;
    ed.renewed = Date.now();
    call('POST', '/api/remote/queue-edit', { id: S.chatId, messageId: ed.messageId, action: 'renew', leaseId: ed.leaseId }).catch(() => {});
  }

  // ---- pairing ----
  function secretHexFromWords(text) {
    const words = root.AIBPhoneWords || [];
    const list = String(text || '')
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter(Boolean);
    if (list.length !== 6) return '';
    const bytes = list.map((w) => words.indexOf(w));
    return bytes.every((b) => b >= 0) ? bytes.map((b) => b.toString(16).padStart(2, '0')).join('') : '';
  }
  function randomHex(n) {
    return [...root.crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function computeCheckWords(secretHex, phoneNonce, pcNonce) {
    if (!root.crypto || !root.crypto.subtle) return null;
    const digest = new Uint8Array(
      await root.crypto.subtle.digest('SHA-256', new TextEncoder().encode(checkInput(secretHex, phoneNonce, pcNonce))),
    );
    const words = root.AIBPhoneWords || [];
    return [words[digest[0]], words[digest[1]]];
  }

  async function claim(codeText, name) {
    const secretHex = S.pairSecret || secretHexFromWords(codeText);
    S.pairing = { code: codeText, name, busy: true };
    if (!secretHex) {
      S.pairing = { code: codeText, name, error: 'Type the six words your PC shows, with spaces between them.' };
      return draw();
    }
    draw();
    const nonce = randomHex(16);
    let r;
    try {
      r = await call('POST', '/api/remote/pair/claim', { code: secretHex, name, nonce, kind: kindHint() });
    } catch {
      S.pairing = { code: codeText, name, error: "Can't reach " + S.pcName + '. Check that Tailscale is on, on this phone.' };
      return draw();
    }
    if (r.status !== 200) {
      S.pairing = { code: codeText, name, error: r.data.error || 'Pairing did not work. Try again.' };
      if (r.data.code === 'expired' || r.data.code === 'already_used') S.pairSecret = '';
      return draw();
    }
    const mine = await computeCheckWords(secretHex, nonce, r.data.pcNonce);
    if (mine && mine.join(' ') !== (r.data.checkWords || []).join(' ')) {
      S.pairing = { error: 'The check words do not match what the PC sent. Do not approve this phone on the PC; start again there.' };
      S.pairSecret = '';
      return draw();
    }
    S.pairing = { waiting: true, checkWords: mine || r.data.checkWords, claim: r.data.claim, claimSecret: r.data.claimSecret, started: Date.now() };
    draw();
    pollClaim();
  }

  async function pollClaim() {
    const p = S.pairing;
    if (!p || !p.waiting) return;
    if (Date.now() - p.started > 10 * 60 * 1000) {
      S.pairing = { error: 'Nobody approved this phone on the PC in 10 minutes. Start again on the PC.' };
      S.pairSecret = '';
      return draw();
    }
    let r = null;
    try {
      r = await call('POST', '/api/remote/pair/status', { claim: p.claim, claimSecret: p.claimSecret });
    } catch {
      r = null; // keep waiting through a short drop
    }
    if (r && r.status === 200 && r.data.state === 'approved' && r.data.token) {
      S.token = r.data.token; // for a computer this is a short session, kept in memory only
      S.device = r.data.device;
      // a computer is not given a key to keep in this browser profile: its HttpOnly cookie is what stays (remote/server.ts #pair)
      if (r.data.session === true) await stored('device', { device: Object.assign({}, r.data.device, { kind: 'computer' }) });
      else await stored('device', { token: r.data.token, device: r.data.device });
      S.pairing = null;
      S.pairSecret = '';
      await loadCopies(); // an earlier pairing's copies go (they belong to another device)
      takeScopes((r.data.device && r.data.device.scopes) || []);
      try {
        const boot = await call('GET', '/api/remote/bootstrap'); // now paired: the push key
        if (boot.status === 200 && boot.data.layout === 'pc') {
          // approved as a computer on the PC: the computer page (it reads the same record)
          if (r.data.session !== true) await stored('device', { token: r.data.token, device: Object.assign({}, r.data.device, { kind: 'computer' }) });
          root.location.replace('/pc.html');
          return;
        }
        const push = (boot.status === 200 && boot.data.push) || {};
        S.push.key = typeof push.key === 'string' ? push.key : '';
        S.push.on = push.on === true;
        if (boot.status === 200) {
          S.artifacts = typeof boot.data.artifacts === 'string' ? boot.data.artifacts : '';
          if (boot.data.pcName) S.pcName = boot.data.pcName;
        }
      } catch {
        /* Finish setup says so when the button is tapped */
      }
      S.booted = true;
      bootPush();
      openSetup(); // Finish setup: notifications (and on an iPhone, the Home Screen first)
      return;
    }
    if (r && r.status === 200 && r.data.state === 'rejected') {
      S.pairing = { rejected: true };
      S.pairSecret = '';
      return draw();
    }
    if (r && r.status !== 200) {
      S.pairing = { error: r.data.error || 'This pairing is no longer open. Start again on the PC.' };
      S.pairSecret = '';
      return draw();
    }
    setTimeout(pollClaim, PAIR_POLL_MS);
  }

  // ---- the service worker, notifications ----
  /* A notification about a chat that is no longer in the inbox (answered on the PC or another phone) is taken away. */
  function tidyNotifications(home) {
    const sw = root.navigator.serviceWorker;
    if (!sw || !obj(home).inbox || typeof sw.getRegistration !== 'function') return;
    const rows = inboxOf(home).rows;
    sw.getRegistration()
      .then((reg) => (reg && reg.getNotifications ? reg.getNotifications({ tag: 'aib-attention' }) : []))
      .then((shown) => staleNotifications(shown, rows).forEach((n) => n.close()))
      .catch(() => {});
  }

  /* Where a notification lands: the chat (its card open), the composer focused (Reply), a short note (a button that failed). */
  function landOn(open) {
    openChat(open.chat, '', open.sheet);
    if (open.note) toast(notifyNote(open.note));
    if (!open.reply) return;
    const until = Date.now() + 8000;
    const focus = () => {
      const ta = doc.getElementById('phPrompt');
      if (S.screen !== 'chat' || S.chatId !== open.chat) return;
      if (ta && !ta.disabled) return ta.focus();
      if (Date.now() < until) setTimeout(focus, 150);
    };
    focus();
  }

  function registerWorker() {
    const sw = root.navigator.serviceWorker;
    if (!sw || S.worker) return;
    S.worker = true;
    sw.register('/sw.js', { scope: '/' }).catch(() => {
      /* no worker: no copy for when AIB is closed, and no notifications */
    });
    sw.addEventListener('message', (event) => {
      const d = event.data || {};
      if (d.type === 'aib-open' && d.chat && S.device) {
        // a tap on a push, or one of its buttons (Reply; a button that did not work brings its note)
        landOn({ chat: String(d.chat), sheet: !!d.sheet, reply: d.reply === true, note: typeof d.note === 'string' ? d.note : '' });
      }
    });
  }

  const pushSupported = () =>
    !!(root.navigator.serviceWorker && root.PushManager && typeof root.Notification === 'function');
  const permissionNow = () => (typeof root.Notification === 'function' ? root.Notification.permission : 'denied');
  const pushAllowed = () => S.scopes.includes('phone.push');
  const standalone = () =>
    root.navigator.standalone === true ||
    !!(root.matchMedia && root.matchMedia('(display-mode: standalone)').matches);
  const iphone = () => isIPhone(root.navigator.userAgent, root.navigator.maxTouchPoints);
  /* Installing the page as an app: what this phone and browser can do now. */
  const installFacts = () => ({
    standalone: standalone(),
    installed: S.install.installed,
    prompt: !!S.install.event && !S.install.used,
    iphone: iphone(),
    firefox: isFirefoxAndroid(root.navigator.userAgent),
  });
  /* Our Install AIB button: the browser's own install dialog (the event kept from beforeinstallprompt; it can be shown once). */
  async function installNow() {
    const e = S.install.event;
    if (!e || S.install.used) {
      S.menu = { kind: 'phone', step: 'install' };
      drawMenu();
      return;
    }
    S.install.used = true;
    let outcome = '';
    try {
      e.prompt();
      const choice = await e.userChoice;
      outcome = choice && choice.outcome;
    } catch {
      outcome = '';
    }
    if (outcome === 'accepted') {
      S.install.installed = true;
      S.install.event = null;
      toast('Installing AIB');
    }
    if (S.menu && S.menu.kind === 'phone') {
      S.menu = null;
      drawMenu();
    }
    if (S.screen === 'setup' || S.screen === 'home') draw();
  }
  root.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // no mini-infobar: our own Install AIB button shows it
    S.install.event = e;
    S.install.used = false;
    if (S.screen === 'setup') draw();
    if (S.menu && S.menu.kind === 'phone') drawMenu();
  });
  root.addEventListener('appinstalled', () => {
    S.install.installed = true;
    S.install.event = null;
    if (S.screen === 'setup') draw();
    if (S.menu && S.menu.kind === 'phone') drawMenu();
  });
  const pushReady = () => !pushAllowed() || (S.push.on && permissionNow() === 'granted');

  function withTimeout(promise, ms) {
    let t;
    return Promise.race([promise, new Promise((_, reject) => (t = setTimeout(() => reject(new Error('timed out')), ms)))]).finally(
      () => clearTimeout(t),
    );
  }

  /* Subscribe (or subscribe again) and give the PC the subscription. Only once permission is granted; never asks for it. */
  async function subscribe() {
    if (!pushSupported() || !pushAllowed() || !S.push.key || permissionNow() !== 'granted') return false;
    const reg = await withTimeout(root.navigator.serviceWorker.ready, 10000);
    let sub = await reg.pushManager.getSubscription();
    const want = keyBytes(S.push.key);
    const have = sub && sub.options && sub.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (sub && have && (have.length !== want.length || have.some((b, i) => b !== want[i]))) {
      await sub.unsubscribe().catch(() => {}); // the PC made new keys (Remove all phones): the old subscription is dead
      sub = null;
    }
    const PE = root.AIBPushEnable;
    try {
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
    } catch (err) {
      S.push.error = PE.subscribeMessage(err, { navigator: root.navigator });
      return false;
    }
    const json = sub.toJSON();
    const r = await call('POST', '/api/remote/push/subscribe', { subscription: json });
    S.push.on = r.status === 200;
    if (r.status !== 200) S.push.error = PE.refusedMessage(r.status, r.data, json.endpoint);
    return S.push.on;
  }

  /* At every page open: subscribe again when notifications are already allowed (quietly; Finish setup shows any problem). */
  async function bootPush() {
    S.push.permission = permissionNow();
    try {
      await subscribe();
    } catch {
      /* Finish setup offers the button again */
    }
  }

  /* "Turn on notifications": a tap (iPhone and Chrome ask only from one). */
  async function turnOnNotifications() {
    if (S.push.busy) return;
    S.push.busy = true;
    S.push.error = '';
    draw();
    try {
      if (!pushSupported()) throw Object.assign(new Error(root.AIBPushEnable.MESSAGES.unsupported), { unsupported: true });
      let perm = permissionNow();
      if (perm !== 'granted') perm = await root.Notification.requestPermission();
      S.push.permission = perm;
      if (perm !== 'granted') S.push.error = root.AIBPushEnable.MESSAGES.blocked;
      if (perm === 'granted' && !(await subscribe()) && !S.push.error) S.push.error = 'Notifications could not be turned on. Try again.';
    } catch (error) {
      if (error && error.unsupported) S.push.error = error.message;
      else if (!(error instanceof Offline)) S.push.error = 'Notifications could not be turned on here. Try again.';
      else S.push.error = "Can't reach " + S.pcName + '. Try again.';
    }
    S.push.busy = false;
    draw();
  }

  function openSetup() {
    S.screen = 'setup';
    S.push.permission = permissionNow();
    draw();
    root.scrollTo(0, 0);
  }

  function drawSetup() {
    const frag = doc.createDocumentFragment();
    frag.append(header('Finish setup'));
    const body = el('main', 'ph-setup');
    body.append(el('p', '', 'Paired with ' + S.pcName + '. You can close this and open it again any time.'));
    const steps = setupSteps({
      iphone: iphone(),
      standalone: standalone(),
      supported: pushSupported(),
      permission: permissionNow(),
      on: S.push.on,
      allowed: pushAllowed(),
      ...installFacts(),
    });
    let n = 0;
    for (const step of steps) {
      n++;
      const box = el('section', 'ph-step ' + step.state);
      box.dataset.step = step.id;
      box.dataset.state = step.state;
      box.append(el('p', 'ph-note', 'Step ' + n + (step.id === 'home' ? ' · iPhone only' : '')));
      box.append(el('h2', '', step.id === 'home' ? 'Add to Home Screen' : step.id === 'install' ? 'Install AIB' : 'Turn on notifications'));
      box.append(el('p', '', step.text));
      if (step.id === 'install' && step.kind === 'prompt') {
        const b = button('ph-btn', 'Install AIB', () => installNow());
        b.id = 'installAib';
        box.append(b);
      }
      if (step.id === 'notify' && step.state === 'todo' && !(iphone() && !standalone())) {
        const b = button('ph-btn', S.push.busy ? 'Turning on…' : 'Turn on notifications', () => turnOnNotifications());
        b.id = 'pushOn';
        b.disabled = S.push.busy;
        box.append(b);
      }
      if (step.id === 'notify' && S.push.error) {
        const e = el('p', 'ph-error', S.push.error);
        e.setAttribute('role', 'alert');
        box.append(e);
      }
      body.append(box);
    }
    const done = button('ph-btn quiet', 'Done', () => {
      S.screen = 'home';
      draw();
      tick();
    });
    done.id = 'setupDone';
    body.append(done);
    frag.append(body);
    return frag;
  }

  /* The page opened while AIB does not answer (the worker's copy): no chats to show, only what is wrong. */
  function drawOfflineStart() {
    const frag = doc.createDocumentFragment();
    frag.append(header('AIB', { sub: S.pcName, chip: ['Offline', 'off'], after: [S.device ? phoneMenuBtn() : null] }));
    frag.append(offlineBox());
    const copies = S.device ? copiesEl() : null; // the chats saved on this phone can be read meanwhile
    if (copies) frag.append(copies);
    return frag;
  }

  // ---- start ----
  /* A paired phone's bootstrap answer: its record and switches, the push key, the artifact origin. */
  function takeBoot(data) {
    S.device = data.device;
    S.artifacts = typeof data.artifacts === 'string' ? data.artifacts : '';
    takeScopes((data.device && data.device.scopes) || []);
    const push = data.push || {};
    S.push.key = typeof push.key === 'string' ? push.key : '';
    S.push.on = push.on === true;
  }

  /* A saved copy was opened before the PC ever answered (the page opened offline): the bootstrap, without leaving the chat.
     False when the phone is no longer paired (removed() shows it). Throws Offline while the PC still can't be reached. */
  async function bootQuiet() {
    const boot = await call('GET', '/api/remote/bootstrap');
    if (boot.status === 401) {
      await removed();
      return false;
    }
    if (boot.status !== 200 || !boot.data.paired) throw new Offline('refused');
    if (boot.data.pcName) S.pcName = boot.data.pcName;
    takeTheme(boot.data);
    takeBoot(boot.data);
    S.booted = true;
    bootPush();
    return true;
  }

  // ---- Back steps: one history entry per screen and sheet (navPlan) ----
  /* stack: the chain the history holds now (its last entry is the current one). ops: history calls in order (a go(-n) finishes
     with a popstate; nothing else runs until it has). applying: a Back is being shown (no new entries meanwhile). */
  const NAV = { on: false, stack: [{ k: 'root' }], ops: [], busy: false, timer: 0, applying: false, waiting: false };
  const navState = (chain) => ({ aib: 1, chain });
  /* The chain on screen: the list, the inbox (when it is up), the screen (a chat under its Artifacts page), then the sheets. */
  function navChain() {
    const c = [{ k: 'root' }];
    const sc = S.screen;
    const deep = sc === 'chat' || sc === 'saved' || sc === 'new' || sc === 'setup' || sc === 'arts';
    if (S.inbox && S.device && (sc === 'home' || deep)) c.push({ k: 'inbox' });
    const chat = (id, title, meta) => ({ k: 'chat:' + id, s: 'chat', id, title: title || '', meta: meta || null });
    if (sc === 'chat' && S.chatId) c.push(chat(S.chatId, S.chatTitle, S.chatMeta));
    else if (sc === 'saved' && S.savedKey) c.push({ k: 'saved:' + S.savedKey, s: 'saved', key: S.savedKey, title: S.chatTitle, meta: S.chatMeta });
    else if (sc === 'new' || sc === 'setup') c.push({ k: sc, s: sc });
    else if (sc === 'arts' && S.arts) {
      const b = S.artsBack;
      if (b && b.id) c.push(chat(b.id, b.title, b.meta));
      const a = S.arts;
      c.push({ k: 'arts:' + a.key + ':' + (a.id || ''), s: 'arts', arts: { key: a.key, id: a.id, title: a.title, agent: a.agent, from: a.from } });
    }
    if (sc === 'home' && S.filterOpen) c.push({ k: 'filter' });
    const m = S.menu;
    if (m) {
      const item = m.kind === 'card' && m.item ? obj(m.item.chat) : null;
      const key = item ? (m.item.kind === 'live' ? 'l:' + item.id : 's:' + item.key) : '';
      c.push({ k: 'menu', menu: { kind: m.kind, target: m.target || '', key } });
    }
    const v = S.viewer;
    if (v) c.push({ k: 'viewer', viewer: { id: v.id, version: v.version || 0, title: v.title, kind: v.kind } });
    return c;
  }
  function navRun() {
    while (!NAV.busy && NAV.ops.length) {
      const op = NAV.ops.shift();
      try {
        if (op.go) {
          NAV.busy = true;
          NAV.timer = setTimeout(navDone, 1000); // a go that never lands (no entry there): carry on
          root.history.go(op.go);
        } else root.history.pushState(navState(op.push), '');
      } catch {
        NAV.busy = false; // a browser that refuses (too many calls): the screen is right, the history catches up next time
      }
    }
  }
  function navDone() {
    clearTimeout(NAV.timer);
    NAV.busy = false;
    navRun();
  }
  /* After every draw: the history follows what is on screen (the same chain: nothing; a poll's redraw adds no entry). New entries
     wait for the first tap on a page that has had none (a browser skips entries a page added on its own: a chat a notification
     opened would else go straight out on Back). */
  function navSync() {
    if (!NAV.on || NAV.applying) return;
    const want = navChain();
    const plan = navPlan(NAV.stack, want);
    if (!plan.back && !plan.push.length) return;
    const ua = root.navigator.userActivation;
    if (plan.push.length && ua && !ua.hasBeenActive) {
      if (!NAV.waiting) {
        NAV.waiting = true;
        const later = () => {
          NAV.waiting = false;
          for (const t of ['pointerup', 'keydown', 'click']) doc.removeEventListener(t, later, true);
          Promise.resolve().then(navSync); // before the tap's own handler opens anything (timers wait in a background tab)
        };
        for (const t of ['pointerup', 'keydown', 'click']) doc.addEventListener(t, later, true);
      }
      if (!plan.back) return; // going back (to the list) needs no tap
      want.length = want.length - plan.push.length;
      plan.push = [];
    }
    if (plan.back) NAV.ops.push({ go: -plan.back });
    for (let i = want.length - plan.push.length; i < want.length; i++) NAV.ops.push({ push: want.slice(0, i + 1) });
    NAV.stack = want;
    navRun();
  }
  /* Back (or Forward) to an entry: show its chain. A sheet that can't be shown again (Forward to a card gone from the list) is
     skipped by going back to what is shown. */
  function navApply(want) {
    NAV.applying = true;
    try {
      const has = (k) => want.find((e) => e.k === k);
      let screen = null;
      for (const e of want) if (e.s) screen = e;
      if (S.viewer && !has('viewer')) closeArtifact();
      if (S.menu && !has('menu')) closeMenu();
      const inbox = !!has('inbox') && !!S.device;
      const filter = !!has('filter');
      const ready = !!S.device && (S.booted || !!S.copies.size);
      const now = navChain().filter((e) => e.s).pop();
      if (!screen) {
        S.inbox = inbox;
        S.filterOpen = filter;
        if (S.screen === 'chat' || S.screen === 'saved' || S.screen === 'new' || S.screen === 'setup' || S.screen === 'arts') goHome();
        else draw();
      } else if (ready && (!now || now.k !== screen.k)) {
        S.inbox = inbox;
        if (screen.s === 'chat') openChat(screen.id, screen.title, false, screen.meta);
        else if (screen.s === 'saved') openSaved(screen.key, screen.title, screen.meta);
        else if (screen.s === 'new') openNew();
        else if (screen.s === 'setup') openSetup();
        else if (screen.s === 'arts') {
          const parent = want[want.indexOf(screen) - 1];
          leaveChat();
          showArts(screen.arts, parent && parent.s === 'chat' ? { id: parent.id, title: parent.title, meta: parent.meta } : null);
        }
      } else if (S.inbox !== inbox) {
        S.inbox = inbox;
        draw();
      }
      const m = has('menu');
      if (m && !S.menu) {
        const mm = m.menu || {};
        if (mm.kind === 'phone') S.menu = { kind: 'phone', step: 'phone' };
        else if (mm.kind === 'attach') S.menu = { kind: 'attach', target: mm.target };
        else if (mm.kind === 'card' && cardItems.get(mm.key)) {
          const item = cardItems.get(mm.key);
          S.menu = { kind: 'card', item, step: 'list', name: item.title, error: '' };
        }
        if (S.menu) drawMenu();
      }
      const v = has('viewer');
      if (v && !S.viewer && v.viewer && S.artifacts) openArtifact(v.viewer.id, v.viewer.version, v.viewer);
    } finally {
      NAV.applying = false;
    }
    NAV.stack = want;
    navSync(); // what could not be shown again: back to what is
  }
  /* The page opens: the address loses its #… (a pairing secret, a chat link), and this entry is the chat list. A page loaded
     again on a deeper entry (a reload in a chat) keeps that chain: the first draw goes back to what it shows. */
  function navStart() {
    const was = root.history.state;
    if (was && was.aib === 1 && Array.isArray(was.chain) && was.chain.length) NAV.stack = was.chain;
    root.history.replaceState(navState(NAV.stack), '', root.location.pathname);
    NAV.on = true;
  }
  root.addEventListener('popstate', (event) => {
    const st = event.state;
    if (NAV.busy) return navDone(); // our own go(-n)
    if (!st || st.aib !== 1 || !Array.isArray(st.chain)) return; // a #chat=… link: hashchange opens it
    navApply(st.chain);
  });

  async function start() {
    const m = /^#p=([0-9a-f]{12})$/i.exec(root.location.hash || '');
    if (m) S.pairSecret = m[1].toLowerCase();
    const unpaired = (root.location.hash || '') === '#unpaired'; // the computer page lost its pairing cookie (remote-auth.js)
    S.openOnStart = openTarget(root.location.hash) || S.openOnStart;
    navStart(); // the secret leaves the address bar
    registerWorker();
    const saved = await stored('device');
    if (unpaired) {
      await removed();
      return;
    }
    // a computer keeps no key here (its pairing cookie is HttpOnly): its page asks the PC for a session
    if (saved && !saved.token && saved.device && saved.device.kind === 'computer') {
      root.location.replace('/pc.html');
      return;
    }
    if (saved && saved.token) {
      S.token = saved.token;
      S.device = saved.device || null;
    }
    if (!S.booted) await loadCopies(); // this phone's saved copies of chats (another pairing's go)
    let boot;
    try {
      boot = await call('GET', '/api/remote/bootstrap');
    } catch (error) {
      if (inChat()) return; // a saved copy was opened meanwhile: its own polls try again
      // AIB is closed or the PC can't be reached: the service worker opened the page from its copy.
      S.screen = 'offline';
      goneOffline(error && error.message);
      draw();
      clearTimeout(S.timer);
      S.timer = setTimeout(() => retry(), S.offline && Date.now() - S.offlineSince < S.reconnectMs ? 2000 : HOME_MS);
      return;
    }
    if (inChat()) return; // a saved copy was opened meanwhile: its own poll boots (bootQuiet) and loads it
    S.booted = true;
    if (S.offline) {
      S.offline = false;
      S.offlineSince = 0;
    }
    if (boot.data.pcName) S.pcName = boot.data.pcName;
    if (boot.status === 401) return removed();
    if (boot.status !== 200) {
      S.screen = 'pair';
      S.pairing = { error: boot.data.error || 'This page only works through Tailscale on your phone.' };
      return draw();
    }
    if (boot.data.layout === 'pc') {
      // a device paired as a computer has the computer page (remote control from other PCs, phase 1b)
      if (saved && saved.device && saved.device.kind !== 'computer') {
        await stored('device', { token: saved.token, device: Object.assign({}, saved.device, { kind: 'computer' }) });
      }
      root.location.replace('/pc.html');
      return;
    }
    if (boot.data.layout !== 'phone') return;
    takeTheme(boot.data);
    if (boot.data.paired) {
      takeBoot(boot.data);
      bootPush(); // subscribe again on every page open (a new key after Remove all, a subscription the browser renewed)
      const open = S.openOnStart;
      S.openOnStart = null;
      if (open && open.chat) {
        landOn(open);
        return;
      }
      S.screen = 'home';
      draw();
      tick();
      return;
    }
    S.screen = 'pair';
    draw();
  }

  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') {
      clearTimeout(S.timer);
      left();
      flushCopy(); // the page may not come back: the chat's newest copy is written now
    }
    else if (S.screen === 'home' || S.screen === 'chat' || S.screen === 'saved') {
      clearTimeout(S.timer);
      tick();
    } else if (S.screen === 'offline') {
      clearTimeout(S.timer);
      retry();
    }
  });
  // A push's link while the page is already open (the same page, only the #chat=... part changes).
  root.addEventListener('hashchange', () => {
    const open = openTarget(root.location.hash);
    if (!open) return;
    // the link added a history entry: it is taken over (no #chat=… left in the address), and the chat opens over the list
    NAV.stack = NAV.stack.concat([{ k: 'link' }]);
    root.history.replaceState(navState(NAV.stack), '', root.location.pathname);
    if (S.device && S.booted) landOn(open);
    else S.openOnStart = open;
  });
  // Artifact links in replies (studio-artifact://<id>, or a link to the phone's artifact origin) open the viewer here.
  app.addEventListener('click', (event) => {
    const a = event.target && event.target.closest ? event.target.closest('a') : null;
    if (!a) return;
    const ref = a.dataset.artifactId
      ? { id: a.dataset.artifactId, version: 0 }
      : artifactRef(a.getAttribute('href'), S.artifacts);
    if (!ref || !ARTIFACT_ID.test(ref.id)) return;
    event.preventDefault();
    if (S.artifacts) openArtifact(ref.id, ref.version);
    else {
      S.viewer = { id: ref.id, version: ref.version, title: 'Artifact', kind: '', state: 'pc', why: '' };
      drawViewer();
    }
  });
  // Scrolled to the end of a chat: mark it read on the PC (markRead keeps to READ_MS).
  // and the "Needs you · Show ↑" bar follows its card in and out of view.
  root.addEventListener(
    'scroll',
    () => {
      if (S.screen === 'home' && !S.inbox) S.homeY = root.scrollY;
      markRead();
      checkAbove();
      nearTop();
    },
    { passive: true },
  );
  root.addEventListener(
    'resize',
    () => {
      checkAbove();
      fitFab();
    },
    { passive: true },
  );
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && S.menu) closeMenu();
    else if (event.key === 'Escape' && S.viewer && S.viewer.drop) {
      S.viewer.drop = false;
      drawViewer();
    } else if (event.key === 'Escape' && S.viewer) closeArtifact();
  });
  root.addEventListener('pagehide', left);
  root.__aibPhone = S; // tests read the page's state
  root.__aibNav = NAV; // and its history steps
  start();
})(typeof window !== 'undefined' ? window : globalThis);
