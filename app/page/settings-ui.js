(function (root) {
  'use strict';
  // Settings page: opens over the chat area (the chat list stays). Search on the left filters settings across sections by label
  // and keywords; every change is saved at once through POST /api/live/settings (no Save button). The server owns the data
  // (agents, defaults for new chats, server options); this file draws it and keeps AgentChoice (the page's agent registry) in step.
  // Notification preferences are drawn by notify-ui.js: per browser in a browser (its permission), AIB's own in the desktop app.
  const doc = () => root.document;
  const el = (tag, content, cls) => {
    const n = doc().createElement(tag);
    if (content != null && content !== '') n.textContent = String(content);
    if (cls) n.className = cls;
    return n;
  };

  const SECTIONS = [
    { id: 'agents', label: 'AIB Linking' },
    { id: 'wsl', label: 'AIB Linking (WSL)', windowsOnly: true }, // drawn by wsl-settings-ui.js; only when AIB runs on Windows
    { id: 'servers', label: 'Model servers' }, // addresses agents talk to: a local model server, a gateway
    { id: 'defaults', label: 'Defaults' },
    { id: 'tools', label: 'Tool servers' }, // which MCP servers and tools a project's chats load (toolservers-ui.js)
    { id: 'notifications', label: 'Notifications' },
    { id: 'devices', label: 'Remote control' }, // id kept: old links to #devices still open it
    { id: 'sync', label: 'Sync' }, // sync between your PCs, pairing (pcsync-ui.js)
    { id: 'allow', label: 'Allow rules' },
    { id: 'editors', label: 'Editors' },
    { id: 'keyboard', label: 'Keyboard' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'server', label: 'AIB server' },
    { id: 'computer', label: 'This computer', remoteOnly: true }, // only on another computer (remote-auth.js): this device's own
  ];
  // Every searchable setting. label + keywords are what the search box matches; `title` is the heading drawn on its card.
  const INDEX = [
    {
      id: 'agents-list',
      section: 'agents',
      label: 'Agents AIB knows',
      keywords: [
        'found',
        'not found',
        'signed in',
        'sign in',
        'command',
        'path',
        'enable',
        'disable',
        'turn off',
        'claude code',
        'codex',
        'launcher',
        'not installed',
        'adapter',
        'edit',
        'remove',
      ],
    },
    {
      id: 'agents-beta',
      section: 'agents',
      label: 'Beta agents',
      keywords: [
        'beta',
        'untested',
        'github copilot',
        'copilot',
        'opencode',
        'gemini',
        'qwen',
        'cursor',
        'goose',
        'mistral',
        'vibe',
        'cline',
        'kimi',
        'kilo',
        'maki',
        'antigravity',
        'agy',
        'api key',
      ],
    },
    {
      id: 'agents-add',
      section: 'agents',
      label: 'Add an ACP agent',
      keywords: [
        'custom',
        'new agent',
        'adapter',
        'command',
        'arguments',
        'environment variables',
        'env',
        'codex',
        'gemini',
        'acp',
      ],
    },
    {
      id: 'swarm-helpers',
      section: 'agents',
      label: 'Helpers from other agents',
      keywords: ['helper', 'helpers', 'swarm', 'subagent', 'other providers', 'other agents', 'codex', 'gemini', 'claude code', 'strata', 'model server', 'start_helper'],
    },
    {
      id: 'wsl-linking',
      section: 'wsl',
      label: 'Agents in your WSL distros',
      keywords: [
        'wsl',
        'ubuntu',
        'debian',
        'linux',
        'distro',
        'install',
        'update',
        'claude code',
        'codex',
        'node',
        'helper',
        'wsl --install',
        'not supported',
        'nvm',
        'prerequisites',
        'git',
        'uninstall',
        'sign in',
        'limits',
        'remove',
        'disk space',
        'aib-server',
      ],
    },
    {
      id: 'model-servers',
      section: 'servers',
      label: 'Model servers',
      keywords: [
        'model server',
        'server',
        'strata',
        'local model',
        'ollama',
        'lm studio',
        'llama.cpp',
        'openrouter',
        'gateway',
        'base url',
        'api address',
        'address',
        'openai compatible',
        'anthropic compatible',
        'use with',
        'key',
        'check',
        'claude code',
        'maki',
        'qwen',
        'qwen code',
        'migrate',
      ],
    },
    {
      id: 'default-agent',
      section: 'defaults',
      label: 'Default agent for new chats',
      keywords: ['agent', 'start with', 'new chat', 'claude'],
    },
    {
      id: 'default-picks',
      section: 'defaults',
      label: 'Default model and mode',
      keywords: ['model', 'mode', 'permission', 'plan', 'new chat', 'per agent'],
    },
    {
      id: 'default-projects',
      section: 'defaults',
      label: 'Defaults per project',
      keywords: ['project', 'folder', 'agent', 'model', 'mode', 'remember', 'last used', 'aib-shared', 'size', 'limit', 'review', 'budget'],
    },
    {
      id: 'tool-servers',
      section: 'tools',
      label: 'Tool servers: which MCP servers and tools a project loads',
      keywords: [
        'mcp',
        'server',
        'tool',
        'tools',
        'memory',
        'rea',
        'connector',
        'claude.ai',
        'project',
        'processes',
        'turn off',
        'restart',
        'new projects',
        'agents follow',
      ],
    },
    {
      id: 'notifications',
      section: 'notifications',
      label: 'Desktop notifications, sound and muted projects',
      keywords: ['notify', 'desktop', 'sound', 'chime', 'mute', 'needs you', 'your turn', 'alert', 'inbox'],
    },
    {
      id: 'devices-access',
      section: 'devices',
      label: 'Phone access',
      keywords: [
        'phone',
        'mobile',
        'android',
        'iphone',
        'remote',
        'remote control',
        'tailscale',
        'serve',
        'share',
        'install',
        'https',
        'funnel',
        'away',
        'devices',
        'connect',
      ],
    },
    {
      id: 'devices-phones',
      section: 'devices',
      label: 'Phones: add, remove, activity',
      keywords: [
        'phone',
        'pair',
        'qr',
        'code',
        'add a phone',
        'remove',
        'devices',
        'remote control',
        'activity',
        'lost',
        'stolen',
        'silent',
        'reminder',
        'reminders',
        'notification',
      ],
    },
    {
      id: 'sync-pcs',
      section: 'sync',
      label: 'Sync between your PCs',
      keywords: ['sync', 'pair', 'pairing', 'chain', 'join', 'start a sync chain', 'tailscale', 'pc', 'aib-docs', 'aib-shared', 'docs', 'peers', 'remove'],
    },
    {
      id: 'allow-rules',
      section: 'allow',
      label: 'Allow rules: what AIB approves for you',
      keywords: ['allow', 'always', 'approve', 'approval', 'permission', 'rule', 'safe reads', 'scratch', 'syntax'],
    },
    {
      id: 'editors',
      section: 'editors',
      label: 'Open a project in VS Code, Explorer or a terminal',
      keywords: ['editor', 'vs code', 'explorer', 'terminal', 'open folder', 'ide'],
    },
    {
      id: 'keyboard',
      section: 'keyboard',
      label: 'Keyboard shortcuts',
      keywords: ['keys', 'hotkeys', 'cheat sheet', 'ctrl', 'shortcut', 'bindings'],
    },
    {
      id: 'theme',
      section: 'appearance',
      label: 'Theme',
      keywords: [
        'colour',
        'color',
        'dark',
        'light',
        'teal',
        'dracula',
        'monokai',
        'nord',
        'solarized',
        'github',
        'ember',
        'system',
        'appearance',
        'contrast',
        'colour blind',
        'symbols',
        'glyphs',
      ],
    },
    {
      id: 'text-size',
      section: 'appearance',
      label: 'Text size',
      keywords: ['font', 'zoom', 'bigger', 'smaller', 'appearance', 'theme', 'dark'],
    },
    {
      id: 'default-view',
      section: 'appearance',
      label: 'Default chat view',
      keywords: ['view', 'full', 'chat', 'condensed', 'prompts', 'new chat', 'compact', 'summary'],
    },
    {
      id: 'auto-reconnect',
      section: 'server',
      label: 'Reconnect chats after a restart',
      keywords: ['auto reconnect', 'restart', 'recover', 'open before', 'no-auto-reconnect'],
    },
    {
      id: 'keep-awake',
      section: 'server',
      label: 'Keep this PC awake while AIB runs',
      keywords: ['sleep', 'awake', 'caffeinate', 'power', 'standby', 'idle', 'phone', 'wake lock', 'insomnia'],
    },
    {
      id: 'start-at-login',
      section: 'server',
      label: 'Start AIB when I sign in',
      keywords: ['startup', 'start up', 'sign in', 'log in', 'login', 'logon', 'boot', 'autostart', 'auto start', 'tray', 'restart', 'reboot', 'windows update'],
    },
    {
      id: 'commit-identity',
      section: 'server',
      label: "Name and email for AIB's commits",
      keywords: ['git', 'commit', 'author', 'email', 'name', 'identity', 'noreply', 'privacy', 'push', 'github', 'landing', 'snapshot'],
    },
    {
      id: 'server-info',
      section: 'server',
      label: 'State folder, versions and process IDs',
      keywords: [
        'pid',
        'state folder',
        'state dir',
        'version',
        'protocol',
        'host',
        'port',
        'python',
        'about',
        'diagnostics',
      ],
    },
    {
      id: 'updates',
      section: 'server',
      label: 'Updates: check for a newer version',
      keywords: [
        'update',
        'upgrade',
        'new version',
        'check for updates',
        'automatic',
        'github',
        'install',
        'download',
        'about',
        'version',
      ],
    },
    {
      id: 'repo-cleanup',
      section: 'server',
      label: "Remove AIB's data from my repos",
      keywords: ['uninstall', 'remove', 'cleanup', 'clean up', 'branches', 'worktrees', 'copies', 'git', 'leftovers', 'stash'],
    },
    {
      id: 'server-restart',
      section: 'server',
      label: 'Restart the web server',
      keywords: ['deploy', 'restart', 'update', 'reload', 'stop host'],
    },
    // another computer only (remote-auth.js)
    {
      id: 'this-computer',
      section: 'computer',
      label: 'Notifications on this computer',
      keywords: ['notifications', 'push', 'install', 'app', 'remote', 'lost', 'extensions', 'this computer', 'device'],
    },
  ];
  const sectionLabel = (id) => (SECTIONS.find((s) => s.id === id) || { label: id }).label;
  // Does AIB itself run on Windows? Its state folder says so (C:\... or a \\server share); before bootstrap has answered, the
  // browser's own platform (Settings is shown by the desktop app or a browser on the same PC).
  function windowsHost() {
    const dir = S.boot && typeof S.boot.stateDir === 'string' ? S.boot.stateDir : '';
    if (dir) return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(dir);
    const n = root.navigator;
    const p = (n && ((n.userAgentData && n.userAgentData.platform) || n.platform || n.userAgent)) || '';
    return /win/i.test(String(p));
  }
  // Another computer (remote control from other PCs, phase 1b; remote-auth.js): Settings has two sections of its own, Appearance
  // (this computer's theme and text size) and This computer; every other section belongs to the PC and says so.
  const remote = () => !!(root.AIBRemote && root.AIBRemote.kind === 'pc');
  const pcName = () => (root.AIBRemote && root.AIBRemote.pcName()) || 'the PC';
  const REMOTE_SECTIONS = new Set(['appearance', 'computer']);
  const REMOTE_ENTRIES = new Set(['theme', 'text-size', 'this-computer']);
  // The section drawn: the chosen one, or AIB Linking while the chosen one is not shown here (AIB Linking (WSL) on a Mac or Linux AIB).
  const shownSection = () => (sectionShown(S.section) ? S.section : remote() ? 'appearance' : 'agents');
  const sectionShown = (id) => {
    const s = SECTIONS.find((x) => x.id === id);
    if (!s || (s.remoteOnly && !remote())) return false;
    if (remote() && s.windowsOnly) return false; // the PC's WSL linking is the PC's
    return !s.windowsOnly || windowsHost();
  };
  // Entries that draw their own cards (several, with group headings) instead of going into one card with a title.
  const OWN_CARDS = new Set(['wsl-linking', 'this-computer', 'tool-servers']);
  // Page headings that differ from the short name in the section list.
  const PAGE_HEADINGS = {};
  const pageHeadingRemote = (id) => (remote() && id === 'appearance' ? 'Appearance on this computer' : '');
  const pageHeading = (id) => pageHeadingRemote(id) || PAGE_HEADINGS[id] || sectionLabel(id);

  // ---- search ----------------------------------------------------------------------------------------------------
  // entries matching `query` (every word must match the label, a keyword or the section name), best first. No query: all, in order.
  function filterIndex(index, query, rank) {
    const q = String(query == null ? '' : query).trim();
    if (!q) return index.slice();
    const ranker =
      typeof rank === 'function'
        ? rank
        : (root.AgentCommands && root.AgentCommands.rank) ||
          ((term, fields) => {
            const words = term.toLowerCase().split(/\s+/).filter(Boolean);
            return words.every((w) => fields.some((f) => String(f.text).toLowerCase().includes(w))) ? 1 : -1;
          });
    const scored = [];
    index.forEach((entry, order) => {
      const fields = [
        { text: entry.label, weight: 1 },
        { text: sectionLabel(entry.section), weight: 0.5 },
      ].concat((entry.keywords || []).map((k) => ({ text: k, weight: 0.7 })));
      const s = ranker(q, fields);
      if (s >= 0) scored.push({ entry, s, order });
    });
    scored.sort((a, b) => b.s - a.s || a.order - b.order);
    return scored.map((x) => x.entry);
  }
  // {sectionId: number of matching entries}, for the counts beside the section names while searching.
  function sectionCounts(index, query) {
    const out = {};
    for (const s of SECTIONS) out[s.id] = 0;
    for (const e of filterIndex(index, query)) out[e.section] += 1;
    return out;
  }

  // ---- state -----------------------------------------------------------------------------------------------------
  const S = {
    host: null,
    data: null,
    boot: null,
    rev: '',
    open: false,
    section: remote() ? 'appearance' : 'agents', // another computer opens on its own Appearance
    query: '',
    form: null,
    busy: false,
    error: '',
    loadError: '',
    page: null,
    nav: null,
    content: null,
    search: null,
    title: null,
    last: null,
    loading: null,
    flash: '',
  };

  function applyData(data) {
    S.data = data;
    S.rev = data.revision || '';
    syncInstalls(data.agents);
    syncSignins(data.agents);
    recheckUninstallRefusals();
    const AC = root.AgentChoice;
    if (AC) {
      if (AC.setRegistry) AC.setRegistry(agentsWithHealth(data.agents));
      if (AC.setDefaults) AC.setDefaults(data.settings && data.settings.defaults);
    }
    if (S.host && S.host.registryChanged) S.host.registryChanged();
    notify();
    if (S.host && S.host.settingsChanged) S.host.settingsChanged();
  }
  // Other pages (the first-run start page) draw the same agent rows; they redraw when the list or a job changes.
  const listeners = [];
  let hold = 0; // while an install or sign-in finishes and its follow-up status check runs, nothing is painted from the middle state
  function notify() {
    if (hold > 0) return;
    for (const fn of listeners.slice()) {
      try {
        fn();
      } catch (e) {
        /* one listener's failure must not stop the others */
      }
    }
  }
  const releaseHold = () => {
    hold = Math.max(0, hold - 1);
    if (!hold) {
      if (S.open) renderAll();
      notify();
    }
  };
  const onChange = (fn) => {
    if (typeof fn === 'function') listeners.push(fn);
  };
  // Load (or reload) the settings from the server. Resolves with the data, or null when the server could not be read
  // (the built-in agents then stay in use).
  function load(recheck) {
    if (S.loading) return S.loading;
    S.loading = Promise.resolve()
      .then(() => (recheck ? S.host.get('/api/live/settings', { recheck: '1' }) : S.host.get('/api/live/settings')))
      .then(
        (data) => {
          applyData(data);
          S.loadError = '';
          if (S.open) renderAll();
          return S.data;
        },
        (error) => {
          S.loadError = error && error.message ? error.message : 'Settings could not be loaded.';
          if (S.open) renderAll();
          return null;
        },
      )
      .finally(() => {
        S.loading = null;
      });
    return S.loading;
  }
  function sync(revision) {
    if (revision && S.data && revision !== S.rev && !S.busy) return load();
    return Promise.resolve();
  }

  // POST a settings patch. Resolves with the new data; rejects with the server's message (and shows it).
  function save(patch, quiet) {
    S.busy = true;
    return Promise.resolve()
      .then(() => S.host.post('settings', patch))
      .then(
        (data) => {
          S.busy = false;
          S.error = '';
          applyData(data);
          if (!quiet && S.open) renderAll();
          return data;
        },
        (error) => {
          S.busy = false;
          S.error = error && error.message ? error.message : 'Could not save.';
          if (S.open) renderAll();
          throw error;
        },
      );
  }
  const saveQuiet = (patch) => save(patch).catch(() => {});

  // The agent you start a chat with in a project becomes that project's default (shown and editable under Defaults).
  function remember(agentId, projectKey) {
    if (!S.data || !projectKey) return;
    const current = (S.data.settings.defaults.projects || {})[projectKey] || {};
    if (current.agent === agentId) return;
    save({ defaults: { projects: { [projectKey]: { agent: agentId } } } }, true).catch(() => {});
  }

  // ---- drawing helpers ------------------------------------------------------------------------------------------
  function card(title, note) {
    const c = el('section', null, 'st-card');
    c.append(el('h3', title, 'st-card-title'));
    if (note) c.append(el('p', note, 'st-note'));
    return c;
  }
  function field(label, control, hint) {
    const l = el('label', null, 'st-field');
    l.append(el('span', label, 'st-label'), control);
    if (hint) l.append(el('span', hint, 'st-hint'));
    return l;
  }
  function button(text, onClick, cls) {
    const b = el('button', text, cls || '');
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  function toggle(label, checked, onChange) {
    const l = el('label', null, 'st-toggle'),
      cb = el('input');
    cb.type = 'checkbox';
    cb.checked = !!checked;
    cb.addEventListener('change', () => onChange(cb.checked));
    l.append(cb, el('span', label));
    return l;
  }
  function select(options, value, onChange, label) {
    const sel = el('select');
    if (label) sel.setAttribute('aria-label', label);
    for (const [v, t] of options) {
      const o = el('option', t);
      o.value = v;
      sel.append(o);
    }
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }
  // One order everywhere: Claude Code, Codex, then the agents you added (in the order the server lists them).
  const AGENT_ORDER = ['claude', 'codex'];
  const orderAgents = (list) =>
    (Array.isArray(list) ? list : [])
      .map((a, i) => ({ a, i, r: AGENT_ORDER.includes(a.id) ? AGENT_ORDER.indexOf(a.id) : AGENT_ORDER.length }))
      .sort((x, y) => x.r - y.r || x.i - y.i)
      .map((x) => x.a);
  const agents = () => (S.data && Array.isArray(S.data.agents) ? S.data.agents : []);
  const enabledAgents = () => agents().filter((a) => a.enabled);
  const defaults = () =>
    (S.data && S.data.settings && S.data.settings.defaults) || { agent: '', byAgent: {}, projects: {} };
  function note(text, cls) {
    return el('p', text, 'st-note' + (cls ? ' ' + cls : ''));
  }

  // ---- Agents ---------------------------------------------------------------------------------------------------
  function statusText(a) {
    const job = installOf(a);
    if (job && job.state === 'failed') return { text: 'Install failed', cls: 'bad' };
    if (!a.found)
      return a.launcherSource === 'missing'
        ? { text: 'Not installed', cls: 'warn' }
        : { text: 'Not found', cls: 'bad' };
    if (a.signin) {
      // The Status column: Ready / Needs sign-in / Not checked (not checked counts as ready for new chats)
      if (a.signin.state === 'signin') return { text: 'Needs sign-in', cls: 'warn' };
      if (a.signin.state === 'ready') return { text: 'Ready', cls: 'ok' };
      return { text: 'Not checked', cls: 'dim' };
    }
    if (a.status === 'signin') return { text: 'Found · sign-in needed', cls: 'warn' };
    if (a.status === 'running') return { text: 'Found · running', cls: 'ok' };
    if (a.launcherSource === 'studio') return { text: 'Ready', cls: 'ok' }; // AIB's own install
    return { text: 'Found', cls: 'ok' };
  }

  // ---- Installing AIB's own copy of an agent's adapter (Claude Code, Codex) -------------------------------------------
  // The job runs in the agent host; the server reports it as agent.install ({state: running|failed, stage, percent, message}) and
  // through GET /api/live/agents/install. Here: Install / Cancel / Retry, a progress bar, and polling while a job runs.
  const installs = {}; // agent id -> latest job state; {state: 'idle'} = no job; {state: 'refused', message} = refused before starting
  const pollTimers = {};
  const STAGE_TEXT = {
    preparing: 'Getting ready…',
    verifying: 'Checking the install…',
  };
  const BYTES_PER_SECOND = 5000000; // a rough pace for download plus unpack, only used for the "about N seconds" estimate
  function progressText(a, job) {
    if (STAGE_TEXT[job.stage]) return STAGE_TEXT[job.stage];
    const bytes = Number(a.packageBytes) || 0;
    if (!bytes) return 'Installing the ACP adapter…';
    const left = (bytes / BYTES_PER_SECOND) * (1 - Math.max(0, Math.min(95, Number(job.percent) || 0)) / 100);
    return 'Installing the ACP adapter… about ' + Math.max(5, Math.round(left / 5) * 5) + ' seconds';
  }
  const installOf = (a) => installs[a.id] || a.install || null;
  const installRunning = (a) => {
    const job = installOf(a);
    return !!job && job.state === 'running';
  };
  const installBlock = (a) => (a.installable && !a.found && a.launcherSource === 'missing' && a.installBlock) || '';
  const canInstall = (a) => !!a.installable && !a.found && a.launcherSource === 'missing' && !installBlock(a);
  // Uninstall only for the copy AIB installed itself (AIB's own install is what this row runs), never for one the person made.
  const canUninstall = (a) => (!!a.builtin || !!a.beta) && !!a.installable && a.launcherSource === 'studio';
  const repaint = () => {
    if (S.open) renderAll();
    notify();
  };
  function syncInstalls(list) {
    for (const a of list || []) {
      if (a.install) {
        installs[a.id] = a.install;
        if (a.install.state === 'running') pollInstall(a.id);
      } else if (installs[a.id] && installs[a.id].state === 'idle') delete installs[a.id];
    }
  }
  function pollInstall(id) {
    if (pollTimers[id]) return;
    pollTimers[id] = root.setTimeout(() => {
      delete pollTimers[id];
      Promise.resolve()
        .then(() => S.host.get('/api/live/agents/install', { agent: id }))
        .then(
          (state) => applyInstall(id, state),
          () => pollInstall(id), // the web server is restarting: the job goes on in the agent host, so keep asking
        );
    }, 1000);
  }
  function applyInstall(id, state) {
    if (state && state.state === 'running') {
      installs[id] = state;
      repaint();
      pollInstall(id);
      return Promise.resolve();
    }
    const failed = state && state.state === 'failed';
    installs[id] = failed ? state : { state: 'idle' };
    if (failed) {
      repaint();
      return load();
    }
    // Finished (or cancelled): read the list, then run the sign-in check at once so the row says Needs sign-in or Ready, not Not checked.
    hold++;
    return load()
      .then(() => checkSignins(true))
      .then(() => autoOn(id))
      .finally(releaseHold);
  }
  function startInstall(a) {
    installs[a.id] = { state: 'running', stage: 'preparing', percent: 2 };
    repaint();
    return Promise.resolve()
      .then(() => S.host.post('agents/install', { agent: a.id }))
      .then(
        (state) => applyInstall(a.id, state),
        (error) => {
          installs[a.id] = {
            state: 'refused',
            message: (error && error.message) || 'The install could not be started.',
          };
          repaint();
          // A refusal for Node.js is shown as the grey line instead, with no Retry: ask the server again for it
          return load(true).then(() => {
            const fresh = ((S.data && S.data.agents) || []).find((x) => x.id === a.id);
            if (fresh && installBlock(fresh) && installs[a.id] && installs[a.id].state === 'refused') {
              delete installs[a.id];
              repaint();
            }
          });
        },
      );
  }
  // What the confirm question promises about saved chats: AIB lists saved Claude Code chats from their transcripts; other
  // agents' chats show only once opened here, so their promise is narrower.
  const LISTS_SAVED_CHATS = ['claude'];
  function uninstallQuestion(a) {
    const chats = LISTS_SAVED_CHATS.includes(a.id)
      ? ' Saved chats stay in the list.'
      : ' ' + a.name + ' keeps its own saved chats, but AIB shows them only while they are open here.';
    return (
      'Uninstall ' +
      a.name +
      '? This deletes the copy AIB installed on this PC.' +
      chats +
      ' To use ' +
      a.name +
      ' again, install it again here.'
    );
  }
  const uninstallRefused = (a, error) => {
    installs[a.id] = {
      state: 'refused',
      uninstall: true,
      message: (error && error.message) || 'The agent could not be uninstalled.',
    };
    repaint();
  };
  // Every refusal the server can know (a chat open, a sign-in or install running, nothing installed) comes before the question.
  // A host that does not know the check (404) just goes on to the question; the real uninstall still refuses then.
  function uninstallCheck(a) {
    return Promise.resolve()
      .then(() => S.host.post('agents/install/uninstall', { agent: a.id, check: true }))
      .then(
        () => null,
        (error) => (error && error.status === 404 ? null : error || Error('The agent could not be uninstalled.')),
      );
  }
  function uninstallAgent(a) {
    return uninstallCheck(a).then((refusal) => {
      if (refusal) return uninstallRefused(a, refusal);
      if (installs[a.id] && installs[a.id].uninstall) {
        delete installs[a.id]; // the earlier refusal's cause is gone
        repaint();
      }
      const ok = typeof root.confirm === 'function' ? root.confirm(uninstallQuestion(a)) : false;
      if (!ok) return;
      delete installs[a.id];
      return Promise.resolve()
        .then(() => S.host.post('agents/install/uninstall', { agent: a.id }))
        .then(
          () => {
            delete installs[a.id];
            delete signins[a.id];
            return load(true);
          },
          (error) => uninstallRefused(a, error),
        );
    });
  }
  // An uninstall refusal stays only while its cause does: after each reload of the list it is asked again, and cleared (or updated)
  // by the answer.
  function recheckUninstallRefusals() {
    for (const a of agents()) {
      const job = installs[a.id];
      if (!job || !job.uninstall) continue;
      uninstallCheck(a).then((refusal) => {
        if (installs[a.id] !== job) return;
        if (!refusal) delete installs[a.id];
        else if (refusal.message && refusal.message !== job.message) job.message = refusal.message;
        else return;
        repaint();
      });
    }
  }
  function cancelInstall(a) {
    return Promise.resolve()
      .then(() => S.host.post('agents/install/cancel', { agent: a.id }))
      .then(
        (state) => applyInstall(a.id, state),
        (error) => {
          S.error = (error && error.message) || 'The install could not be cancelled.';
          repaint();
        },
      );
  }
  // ---- Sign-in: the Status column, the Sign in button, and "Waiting for sign-in…" ---------------------------------------------
  // The agent's own login runs in a visible console window (Windows), started by the agent host; AIB never sees what it produces.
  // The server reports the job as agent.signin.job ({state: waiting|failed|done|manual, message, command}) and through GET /api/live/agents/signin.
  const signins = {}; // agent id -> latest job; {state: 'idle'} = none
  const signinTimers = {};
  const signinOf = (a) => signins[a.id] || (a.signin && a.signin.job) || null;
  const signinWaiting = (a) => {
    const job = signinOf(a);
    return !!job && job.state === 'waiting';
  };
  // A Beta agent can also be signed in while Not checked (its check runs only once it is on); one that signs in with an API key only
  // has the key box. Copilot offers account sign-in even when the ACP readiness check succeeds.
  const canSignIn = (a) =>
    !!a.found &&
    !!a.signin &&
    !signinWaiting(a) &&
    (a.signin.state === 'signin' || (!!a.beta && (a.signin.state !== 'ready' || a.id === 'copilot'))) &&
    !(a.beta && betaInfo(a).signin === 'key');
  function syncSignins(list) {
    for (const a of list || []) {
      const job = a.signin && a.signin.job;
      if (job) {
        signins[a.id] = job;
        if (job.state === 'waiting') pollSignin(a.id);
      } else if (signins[a.id] && signins[a.id].state !== 'waiting') delete signins[a.id];
    }
  }
  function pollSignin(id) {
    if (signinTimers[id]) return;
    signinTimers[id] = root.setTimeout(() => {
      delete signinTimers[id];
      Promise.resolve()
        .then(() => S.host.get('/api/live/agents/signin', { agent: id }))
        .then(
          (state) => applySignin(id, state && state.job),
          () => pollSignin(id), // the web server is restarting: the sign-in goes on in the agent host
        );
    }, 1500);
  }
  function applySignin(id, job) {
    if (job && job.state === 'waiting') {
      signins[id] = job;
      repaint();
      pollSignin(id);
      return Promise.resolve();
    }
    signins[id] = job && job.state !== 'idle' ? job : { state: 'idle' };
    hold++; // the process ended and the server re-checked the status: read the list again before painting anything
    return load()
      .then(() => (job && job.state === 'done' ? autoOn(id) : undefined))
      .finally(releaseHold);
  }
  function startSignin(a) {
    if (a.beta && betaInfo(a).signin === 'terminal') return startTerminalSignin(a);
    signins[a.id] = { state: 'waiting' };
    repaint();
    return Promise.resolve()
      .then(() => S.host.post('agents/signin', { agent: a.id }))
      .then(
        (state) => applySignin(a.id, state && state.job ? state.job : state),
        (error) => {
          signins[a.id] = { state: 'failed', message: (error && error.message) || 'The sign-in could not be started.' };
          repaint();
        },
      );
  }
  function cancelSignin(a) {
    return Promise.resolve()
      .then(() => S.host.post('agents/signin/cancel', { agent: a.id }))
      .then(
        (job) => applySignin(a.id, job),
        (error) => {
          S.error = (error && error.message) || 'The sign-in could not be cancelled.';
          repaint();
        },
      );
  }
  // Refresh the cached status of the installed agents: once when Settings opens, and on "Check again" (force). Never on a settings poll.
  function checkSignins(force) {
    if (remote() || !agents().some((a) => a.found && a.signin)) return Promise.resolve(); // sign-ins are the PC's
    return Promise.resolve()
      .then(() => S.host.post('agents/signin/check', { force: !!force }))
      .then(
        () => load(),
        () => {},
      );
  }

  function progressBar(a, job, label) {
    const percent = Math.max(0, Math.min(100, Number(job.percent) || 0));
    const bar = el('div', null, 'st-progress');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', label || 'Installing ' + a.name);
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(percent));
    const fill = el('div', null, 'st-progress-bar');
    fill.style.width = percent + '%';
    bar.append(fill);
    return bar;
  }

  // ---- where an agent row's state lives: an env adapter ------------------------------------------------------------------------
  // agentRow draws one agent's card from `a` and an env: the env says where its install and sign-in jobs are kept and what the
  // buttons do. WIN_ENV is this PC's Windows agents (the stores above, keyed by agent id); a WSL distro passes its own
  // (wsl-settings-ui.js: the job store of wsl-ui.js, keys "wsl:<distro>:<agent>"), so the same agent in Windows and in a distro
  // never shares a job, a terminal or a card key.
  const WIN_ENV = {
    key: (a) => a.id, // the card's data-agent (keepView, openAgent) and the key of its terminal and setup note
    tag: (a) => (a.beta ? '' : a.builtin ? 'Built in' : 'Added by you'), // Beta agents carry no tag: the section heading says Beta
    installOf: (a) => installOf(a),
    installRunning: (a) => installRunning(a),
    signinOf: (a) => signinOf(a),
    signinWaiting: (a) => signinWaiting(a),
    statusText: (a) => statusText(a),
    canSignIn: (a) => canSignIn(a),
    startSignin: (a) => startSignin(a),
    cancelSignin: (a) => cancelSignin(a),
    showCheck: (a) => !!(a.found && a.signin),
    checkAgain: (a) => (a.beta ? checkOne(a) : checkSignins(true)),
    setupOf: (a) => setupOf(a),
    canInstall: (a) => canInstall(a),
    installLabel: () => 'Install',
    installOff: () => '', // why an offered Install cannot run yet ('' = it can)
    installTitle: () => '',
    startInstall: (a) => startInstall(a),
    cancelInstall: (a) => cancelInstall(a),
    installBlock: (a) => installBlock(a),
    recheck: () => load(true),
    progressLabel: (a) => 'Installing ' + a.name,
    progressText: (a, job) => progressText(a, job),
    launcherLine: (a, st) => (st.text !== 'Not installed' ? ['Launcher', a.launcher || a.command || '(no command)'] : null),
    terminal: (a) => betaTerms[a.id] || null,
    toggle: true, // false: no On/Off switch on this card; toggleNote says where it is
    toggleNote: () => '',
    sharedKey: false, // true: the Beta key box is not drawn; the card says the Windows key is used
    canUninstall: (a) => canUninstall(a),
    uninstall: (a) => uninstallAgent(a),
    extraLines: null, // (a, row, {job, running}): lines of the env's own, after the row's status lines
    editable: true, // agents you added: Edit and Remove
  };
  // An env for agents outside Windows: nothing it does not name reaches Windows' stores (no sign-in, no uninstall, no switch).
  const nothing = () => null;
  function makeEnv(spec) {
    return Object.assign(
      {
        key: (a) => a.id,
        tag: () => '',
        installOf: nothing,
        installRunning: () => false,
        signinOf: nothing,
        signinWaiting: () => false,
        statusText: (a) => (a.found ? { text: 'Found', cls: 'ok' } : { text: 'Not installed', cls: 'warn' }),
        canSignIn: () => false,
        startSignin: nothing,
        cancelSignin: nothing,
        showCheck: () => false,
        checkAgain: nothing,
        setupOf: nothing,
        canInstall: () => false,
        installLabel: () => 'Install',
        installOff: () => '',
        installTitle: () => '',
        startInstall: nothing,
        cancelInstall: nothing,
        installBlock: () => '',
        recheck: nothing,
        progressLabel: (a) => 'Installing ' + a.name,
        progressText: () => 'Installing…',
        launcherLine: nothing,
        terminal: nothing,
        toggle: false,
        toggleNote: () => '',
        toggleLabel: null, // (a) => the switch's label; null: On / Off
        onToggle: null, // (a, on): the env's own switch; required with toggle: true (never Windows' save)
        sharedKey: true,
        canUninstall: () => false,
        uninstall: nothing,
        extraLines: null,
        editable: false,
      },
      spec || {},
    );
  }

  // opts.sharedBlock: the page draws the "Node.js is needed" line once for all rows, so the row does not repeat it.
  // env: where the row's state lives (WIN_ENV when not given: this PC's Windows agents).
  function agentRow(a, opts, env) {
    const E = env || WIN_ENV;
    const shared = !!(opts && opts.sharedBlock);
    const row = el('div', null, 'st-agent' + (a.enabled ? '' : ' off'));
    row.dataset.agent = E.key(a); // keepView finds this card again after a repaint
    const head = el('div', null, 'st-agent-head');
    head.append(el('span', a.letter || '?', 'st-letter'), el('strong', a.name));
    const tag = E.tag(a);
    if (tag) head.append(el('span', tag, 'st-tag'));
    const job = E.installOf(a),
      running = E.installRunning(a),
      refused = !!job && job.state === 'refused';
    const waiting = !running && E.signinWaiting(a);
    // The start page has no On/Off switch (.st-actions is hidden there): a turned-off agent says so and offers Turn on, instead of
    // looking ready (Found, Not checked) while the page says no agent is set up.
    // A Beta card keeps its full look while off (cost, install command, the Off switch): that is what you decide from.
    if (shared && E.toggle && !a.enabled && !a.beta && !running && !waiting) {
      head.append(
        el('span', 'Turned off', 'st-status dim'),
        button('Turn on', () => saveQuiet(togglePatch(a.id, true)), 'st-primary'),
      );
      row.append(
        head,
        note('Turned off in Settings, so new chats cannot use it. Turn it on to set it up here.', 'dim'),
      );
      return row;
    }
    if (running) head.append(button('Cancel', () => E.cancelInstall(a), 'st-cancel'));
    else if (waiting)
      head.append(
        el('span', 'Waiting for sign-in…', 'st-status warn'),
        button('Cancel', () => E.cancelSignin(a), 'st-cancel'),
      );
    else {
      const st = E.statusText(a);
      head.append(el('span', st.text, 'st-status ' + st.cls));
      if (E.canSignIn(a)) head.append(button('Sign in', () => E.startSignin(a), 'st-primary'));
      if (E.showCheck(a)) head.append(button('Check again', () => E.checkAgain(a), 'st-link'));
      if (!a.found && E.setupOf(a)) betaInstallButton(a, head, job, refused);
      else if (E.canInstall(a)) {
        const go = button(
          job && (job.state === 'failed' || refused) ? 'Retry' : E.installLabel(a),
          () => E.startInstall(a),
          'st-primary',
        );
        const off = E.installOff(a),
          title = off || E.installTitle(a);
        if (off) go.disabled = true;
        if (title) go.title = title;
        head.append(go);
      }
    }
    row.append(head);
    // Beta, limited (server/agents/tiers.ts writes the words): the label next to the name, the limits under it. Full tier: nothing.
    if (a.tier === 'limited' && a.tierLimits) {
      head.insertBefore(el('span', a.tierLabel || 'Beta, limited', 'st-tag st-tier'), head.children[2] || null);
      row.append(note(a.tierLimits, 'dim st-limits'));
    }
    const blockedBy = !a.found && !running && (E.setupOf(a) || {}).blockedBy;
    if (blockedBy) row.append(note(blockedBy, 'dim st-beta-blocked'));
    // A built-in AIB installs (Claude Code, Codex) that cannot install yet: the same "Needs first:" as a Beta card, on the card.
    if (blockedBy && !a.beta) row.append(needsFirst(a, E.setupOf(a), true));
    if (running) {
      row.append(progressBar(a, job, E.progressLabel(a)), note(E.progressText(a, job)));
    } else if (waiting) {
      row.append(
        note(
          a.beta
            ? 'Finish signing in to ' +
                a.name +
                ' in your browser if it opened one. AIB does not see your password or sign-in details.'
            : 'Finish signing in to ' +
                a.name +
                ' in the window that opened. AIB does not see your password or sign-in details.',
        ),
      );
    } else {
      const st = E.statusText(a);
      const launcher = E.launcherLine(a, st);
      if (launcher) row.append(el('span', launcher[0], 'st-hint'), el('code', launcher[1], 'st-command'));
      const sign = E.signinOf(a);
      if (sign && sign.state === 'failed') row.append(note(sign.message || 'The sign-in failed.', 'bad'));
      else if (sign && sign.state === 'manual') {
        const line = note(
          (sign.message || 'Run this in a terminal, finish the sign-in there, then choose Check again.') + ' ',
          'dim',
        );
        line.append(el('code', sign.command || '', 'st-command'));
        row.append(line);
      }
      if (a.cliHint) row.append(note(a.cliHint, 'dim')); // the adapter is here, the Codex program it asks about the sign-in is not
      // One line under the row: a failure wins, then why installs cannot run, then what the agent is missing.
      const block = E.installBlock(a);
      if (job && job.state === 'failed') row.append(note(job.message || 'The install failed.', 'bad'));
      else if (refused) row.append(note(job.message, 'bad'));
      else if (block && E.setupOf(a)) {
        // "Needs first:" above says it; only the do-it-yourself npm line stays
        if (a.installHint) row.append(note(a.installHint, 'dim'));
      } else if (block && shared) {
        /* drawn once by the page */
      } else if (block) {
        const line = note(block + (a.installHint ? ' ' + a.installHint : ''), 'dim');
        line.append(
          ' ',
          button('Check again', () => E.recheck(a), 'st-link'),
        );
        row.append(line);
      } else if (
        !a.found &&
        a.problem &&
        !(a.installable && /^Not installed/.test(a.problem)) &&
        !(a.beta && /^Not installed/.test(a.problem)) // the Beta card shows the install command itself
      )
        row.append(note(a.problem, E.canInstall(a) || (a.installable && a.launcherSource === 'missing') ? 'dim' : 'bad'));
    }
    if (E.extraLines) E.extraLines(a, row, { job, running });
    // Servers are set up in Settings > Model servers; a card only says which ones this agent is also on (read only).
    if (E === WIN_ENV && Array.isArray(a.alsoOnServers) && a.alsoOnServers.length) {
      const also = note('Also on model servers: ' + a.alsoOnServers.join(' · ') + ' ', 'dim st-also-servers');
      also.append(button('Model servers', () => goSection('servers'), 'st-link'));
      row.append(also);
    }
    if (a.beta) betaLines(a, row, E);
    else if (E.terminal(a)) row.append(E.terminal(a).node); // a built-in's Node.js install runs in the card's terminal
    if (!a.builtin && !a.beta) {
      const bits = [];
      if (a.args && a.args.length) bits.push(a.args.length + (a.args.length === 1 ? ' argument' : ' arguments'));
      if (a.env && a.env.length)
        bits.push(
          a.env.length + (a.env.length === 1 ? ' environment variable' : ' environment variables') + ' (hidden)',
        );
      if (bits.length) row.append(note(bits.join(' · ')));
    }
    const actions = el('div', null, 'st-actions');
    if (E.toggle)
      actions.append(
        toggle(E.toggleLabel ? E.toggleLabel(a) : a.enabled ? 'On' : 'Off', a.enabled, (on) => {
          if (E.onToggle) return E.onToggle(a, on); // a distro's own switch (wsl-settings-ui.js), never the Windows one
          if (E !== WIN_ENV) return;
          saveQuiet(togglePatch(a.id, on)); // on/off only: the agent's command, arguments and environment are never sent back
        }),
      );
    else if (E.toggleNote(a)) actions.append(el('span', E.toggleNote(a), 'st-hint'));
    if (opts && opts.uninstall && E.canUninstall(a) && !running && !waiting) {
      actions.append(button('Uninstall', () => E.uninstall(a), 'st-danger'));
    }
    if (E.editable && !a.builtin && !a.beta) {
      actions.append(
        button('Edit', () => {
          S.form = formFrom(a);
          renderContent();
          focusForm();
        }),
        button('Remove', () => removeAgent(a), 'st-danger'),
      );
    }
    row.append(actions);
    if (E.editable && !a.builtin && S.form && S.form.id === a.id) row.append(agentForm());
    return row;
  }
  function removeAgent(a) {
    const ok =
      typeof root.confirm === 'function'
        ? root.confirm(
            'Remove ' +
              a.name +
              '? Chats already saved with it stay in the list but cannot be reopened until you add it again with the same name.',
          )
        : true;
    if (ok) saveQuiet({ agents: { remove: a.id } });
  }
  // Environment values never reach this page: the server sends {name, set: true}. A row keeps `set` (a value is stored) and `value`
  // (only what the user typed this time). Sending a row without a value tells the server to keep the stored one.
  const togglePatch = (id, on) => ({ agents: { enabled: { [id]: !!on } } });
  // A Beta agent that was installed or signed in from its card is On, even when the person had turned it Off before (the box ticks
  // itself): that clears the explicit Off.
  function autoOn(id) {
    const a = agents().find((x) => x.id === id);
    if (!a || !a.beta || !a.userOff) return Promise.resolve();
    return save(togglePatch(id, true), true).catch(() => {});
  }
  const envRowsFrom = (env) =>
    (Array.isArray(env) ? env : [])
      .filter((e) => e && typeof e.name === 'string')
      .map((e) => ({ name: e.name, set: e.set !== false, value: '' }));
  const envForSave = (rows) =>
    rows
      .filter((r) => r.name.trim())
      .map((r) => (r.value !== '' || !r.set ? { name: r.name.trim(), value: r.value } : { name: r.name.trim() }));
  const formFrom = (a) => ({
    id: a ? a.id : null,
    name: a ? a.name : '',
    command: a ? a.command : '',
    args: a ? (a.args || []).join('\n') : '',
    env: envRowsFrom(a && a.env),
    enabled: a ? a.enabled : true,
    show: false,
  });
  function focusForm() {
    const n = S.content && S.content.querySelector('.st-form input');
    if (n && n.focus) n.focus();
  }
  function agentForm() {
    const f = S.form,
      form = el('form', null, 'st-form');
    form.setAttribute('aria-label', f.id ? 'Edit agent' : 'Add an ACP agent');
    const name = el('input');
    name.type = 'text';
    name.value = f.name;
    name.maxLength = 40;
    name.autocomplete = 'off';
    name.addEventListener('input', () => {
      f.name = name.value;
    });
    const command = el('input');
    command.type = 'text';
    command.value = f.command;
    command.autocomplete = 'off';
    command.spellcheck = false;
    command.placeholder = 'C:\\path\\to\\adapter.exe  or  a name on PATH';
    command.addEventListener('input', () => {
      f.command = command.value;
    });
    const args = el('textarea');
    args.rows = 3;
    args.value = f.args;
    args.spellcheck = false;
    args.placeholder = 'one argument per line';
    args.addEventListener('input', () => {
      f.args = args.value;
    });
    form.append(
      field('Name', name, 'Shown in the New chat list.'),
      field(
        'Command',
        command,
        'An existing program file, or a name found on PATH. Run directly, never through a shell.',
      ),
      field('Arguments', args, 'One per line.'),
    );
    // One line per variable: its name, and a value box that stays blank unless you type a new value (blank keeps the stored one).
    const envField = el('div', null, 'st-field'),
      envRows = el('div', null, 'st-env-rows');
    const drawEnv = () => {
      envRows.textContent = '';
      f.env.forEach((r, i) => {
        const line = el('div', null, 'st-line st-env-row');
        const n = el('input');
        n.type = 'text';
        n.value = r.name;
        n.placeholder = 'NAME';
        n.spellcheck = false;
        n.autocomplete = 'off';
        n.readOnly = !!r.set;
        n.setAttribute('aria-label', 'Variable name');
        n.addEventListener('input', () => {
          r.name = n.value;
        });
        const v = el('input');
        v.type = f.show ? 'text' : 'password';
        v.value = r.value;
        v.autocomplete = 'new-password';
        v.spellcheck = false;
        v.placeholder = r.set ? '•••• (set)' : 'value';
        v.setAttribute(
          'aria-label',
          r.set ? 'New value for ' + r.name + ' (leave blank to keep the stored value)' : 'Value',
        );
        v.addEventListener('input', () => {
          r.value = v.value;
        });
        line.append(
          n,
          v,
          button(
            'Remove',
            () => {
              f.env.splice(i, 1);
              drawEnv();
            },
            'st-danger',
          ),
        );
        envRows.append(line);
      });
    };
    drawEnv();
    envField.append(
      el('span', 'Environment variables', 'st-label'),
      envRows,
      button('Add a variable', () => {
        f.env.push({ name: '', set: false, value: '' });
        drawEnv();
      }),
    );
    envField.append(
      toggle('Show values I type', f.show, (on) => {
        f.show = on;
        drawEnv();
      }),
    );
    envField.append(
      el(
        'span',
        'Values are stored as plain text in the state folder' +
          (S.boot && S.boot.stateDir ? ' (' + S.boot.stateDir + ')' : '') +
          ' and passed to the agent as they are. Do not paste anything you would not keep in a file there. Saved values are never shown on this page; type a new value to replace one.',
        'st-hint warn',
      ),
    );
    form.append(envField);
    form.append(
      toggle('Enabled (offered in the New chat list)', f.enabled, (on) => {
        f.enabled = on;
      }),
    );
    const bar = el('div', null, 'st-actions');
    const submit = el('button', f.id ? 'Save changes' : 'Add agent', 'primary');
    submit.type = 'submit';
    submit.disabled = S.busy;
    bar.append(
      submit,
      button('Cancel', () => {
        S.form = null;
        S.error = '';
        renderAll();
      }),
    );
    form.append(bar);
    if (S.error) {
      const e = el('p', S.error, 'st-error');
      e.setAttribute('role', 'alert');
      form.append(e);
    }
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const upsert = { name: f.name, command: f.command, args: f.args, env: envForSave(f.env), enabled: f.enabled };
      if (f.id) upsert.id = f.id;
      save({ agents: { upsert } }).then(
        () => {
          S.form = null;
          renderAll();
        },
        () => {},
      );
    });
    return form;
  }
  function renderAgentsList(box) {
    const list = agents();
    if (!list.length)
      box.append(note(S.loadError ? 'The agent list could not be read from the server: ' + S.loadError : 'Loading…'));
    const blocked = list.find((a) => !a.beta && !a.modelServer && installBlock(a) && !setupOf(a)); // a card with setup says it itself
    if (blocked) {
      const line = note(blocked.installBlock + (blocked.installHint ? ' ' + blocked.installHint : ''), 'dim');
      line.append(
        ' ',
        button('Check again', () => load(true), 'st-link'),
      );
      box.append(line);
    }
    // The tested agents and the ones you added; the Beta agents have their own card (renderAgentsBeta).
    for (const a of orderAgents(list.filter((x) => !x.beta && !x.modelServer))) // model-server entries are set up under Model servers
      box.append(agentRow(a, { sharedBlock: true, uninstall: true })); // Settings only, not the start page
    box.append(
      note(
        '"Found" means the program exists. Sign-in state comes from a quick status check AIB runs when Settings opens and after an install or sign-in; agents with no status check show Not checked. Saved chats and transcripts are found for Claude Code only; chats with agents you add appear in the list once opened here.',
      ),
    );
  }
  // ---- Beta agents -----------------------------------------------------------------------------------------------
  // ACP agents AIB knows but we have not tested (server/agents/beta_catalog.ts). Off until turned on. The heading says Beta; the
  // cards carry no tag. Each card: status, Install (npm agents) or the official install command and docs link, the cost line, Sign in
  // (an AIB terminal panel for terminal-type sign-ins, ACP authenticate for agent-type ones) and an API key box where the agent takes one.
  const BETA_NOTE = "These connect the same way but haven't been tested by us yet. Tell us what breaks.";
  const betaInfo = (a) => (a && a.betaInfo) || {};
  // What a card needs before it can install (server/agents/beta_setup.ts): a Beta agent's betaInfo.setup, or a built-in's setup.
  const setupOf = (a) => (a ? (a.beta ? betaInfo(a).setup : a.setup) : null) || null;
  const betaAgents = () => agents().filter((a) => a.beta);
  function renderAgentsBeta(box) {
    box.append(note(BETA_NOTE, 'st-beta-lead'));
    const list = betaAgents();
    if (!list.length)
      box.append(note(S.loadError ? 'The agent list could not be read from the server: ' + S.loadError : 'Loading…'));
    const blocked = list.find((a) => installBlock(a));
    if (blocked) {
      const line = note(blocked.installBlock, 'dim');
      line.append(
        ' ',
        button('Check again', () => load(true), 'st-link'),
      );
      box.append(line);
    }
    for (const a of list) box.append(agentRow(a, { sharedBlock: true, uninstall: true }));
  }
  function copyText(text, b) {
    const done = () => {
      b.textContent = 'Copied';
      root.setTimeout(() => (b.textContent = 'Copy'), 1200);
    };
    try {
      const p = root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText(text);
      if (p && p.then) p.then(done, () => {});
      else done();
    } catch (e) {
      /* no clipboard: the command stays selectable */
    }
  }
  // The card's own lines: cost, the agent's note, how to install it when it is missing, the API key box, the sign-in terminal.
  function betaLines(a, row, env) {
    const E = env || WIN_ENV;
    const info = betaInfo(a);
    if (info.cost) row.append(el('p', info.cost, 'st-beta-cost'));
    if (info.note) row.append(note(info.note, 'dim'));
    if (!a.found && !E.installRunning(a)) {
      const setup = E.setupOf(a) || null;
      if (setup && setup.prereqs && setup.prereqs.length) row.append(needsFirst(a, setup));
      const how = el('div', null, 'st-beta-install');
      // npm agents: AIB installs the package into its own folder (Install); the global npm command is the do-it-yourself way.
      // download (Maki): AIB downloads the vendor's GitHub release and checks it (Install); the vendor's command is the other way.
      // Others: Install runs the vendor's installer for this computer in a terminal on this card; this is that command.
      const kind = setup ? setup.kind : a.installable ? 'npm' : 'none';
      const hint =
        kind === 'npm' || kind === 'download'
          ? 'Or install it yourself:'
          : kind === 'terminal'
            ? 'Install runs this in a terminal here:'
            : "AIB can't install this one for you. Run this command, then choose Check again.";
      how.append(el('span', hint, 'st-hint'));
      const line = el('div', null, 'st-beta-row st-beta-command');
      const code = el('code', info.installCommand || '', 'st-command');
      const copy = button('Copy', () => copyText(info.installCommand || '', copy), 'st-link');
      copy.setAttribute('aria-label', 'Copy the install command of ' + a.name);
      line.append(code, copy);
      how.append(line);
      if (info.docs) how.append(externalLink('Install instructions', info.docs, 'st-link st-beta-docs'));
      const again = button('Check again', () => E.recheck(a), 'st-link');
      how.append(' ', again);
      if (setup && setup.uninstallDocs)
        how.append(' ', externalLink('How to uninstall', setup.uninstallDocs, 'st-link st-beta-docs'));
      row.append(how);
    }
    const msg = setupNotes[E.key(a)];
    if (msg && !a.found) row.append(note(msg, 'dim'));
    // A distro's card uses the key saved on Windows (one key per agent): it says so instead of a second key box.
    if (info.keyEnv && (a.id !== 'copilot' || E.sharedKey)) {
      row.append(E.sharedKey ? note('API key (' + info.keyEnv + '): uses your Windows key, saved in AIB Linking.', 'dim st-beta-key-shared') : keyBox(a, info));
    }
    const term = E.terminal(a);
    if (term) row.append(term.node);
  }
  // A link to a page on the web: target=_blank, which the desktop app hands to the system browser (desktop-bridge.js).
  function externalLink(text, href, cls) {
    const link = el('a', text, cls);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  // ---- Beta setup: prerequisites and installs in the card's terminal (server/agents/beta_setup.ts) ------------------------
  const setupNotes = {}; // agent id -> a line about the last setup step (e.g. installed but not seen until AIB restarts)
  const prereqText = (p) =>
    p.need +
    ': ' +
    (p.state === 'found'
      ? 'found' + (p.version ? ' ' + p.version : '')
      : p.state === 'old'
        ? 'too old' + (p.version ? ' (' + p.version + ')' : '')
        : 'missing');
  // "Needs first:" each prerequisite with its state; a missing or too-old one shows its installer command and an Install button.
  function needsFirst(a, setup, withCheck) {
    const box = el('div', null, 'st-beta-needs');
    box.append(el('span', 'Needs first:', 'st-hint'));
    const list = el('ul', null, 'st-beta-needs-list');
    for (const p of setup.prereqs) {
      const item = el('li', null, 'st-beta-need ' + (p.state === 'found' ? 'ok' : 'bad'));
      item.append(el('span', prereqText(p), 'st-beta-need-text'));
      if (p.state !== 'found') {
        if (p.command) {
          const line = el('div', null, 'st-beta-row st-beta-command');
          const busy = !!betaTerms[a.id] && betaTerms[a.id].running;
          const go = button(p.installLabel, () => startSetup(a, 'prereq:' + p.id, p.command, p), 'st-primary');
          go.disabled = busy;
          line.append(el('code', p.command, 'st-command'), go);
          item.append(line);
        } else item.append(' ', externalLink('Get ' + p.name, p.page, 'st-link st-beta-docs'));
      }
      list.append(item);
    }
    box.append(list);
    if (withCheck) box.append(button('Check again', () => load(true), 'st-link'));
    return box;
  }
  // The head's Install for a Beta card that is not installed: AIB's own npm install, or the vendor's installer in the card's terminal.
  // Off while a prerequisite is missing, with the reason next to it.
  function betaInstallButton(a, head, job, refused) {
    const setup = setupOf(a);
    const own = setup && (setup.kind === 'npm' || setup.kind === 'download'); // AIB's own install job (installer.ts)
    if (!setup || setup.kind === 'none' || (own && !a.installable)) return;
    const retry = !!job && (job.state === 'failed' || refused);
    const go = button(
      retry ? 'Retry' : 'Install',
      () => (own ? startInstall(a) : startSetup(a, 'install', setup.command, null)),
      'st-primary',
    );
    const busy = !!betaTerms[a.id] && betaTerms[a.id].running;
    if (setup.blockedBy || busy) go.disabled = true;
    if (setup.blockedBy) go.title = setup.blockedBy;
    head.append(go); // the reason ("Install uv first") is a line under the header (agentRow), so Install keeps its place
  }
  // Run one setup step in an AIB terminal on the card: 'install' (the vendor's installer) or 'prereq:<id>'. The command is shown
  // first; the server runs its own copy of it. Exit 0: Check again (PATH re-read), then the card shows what it finds.
  function startSetup(a, step, command, prereq) {
    const T = root.AibTerminal;
    if (!T || !T.runSetup) {
      setupNotes[a.id] = 'The terminal is not available on this page.';
      return repaint();
    }
    closeTerminal(a.id);
    delete setupNotes[a.id];
    const node = el('div', null, 'st-beta-term');
    const head = el('div', null, 'st-beta-term-head');
    head.append(
      el('span', (prereq ? 'Installing ' + prereq.name + ': ' : 'Installing: ') + command, 'st-beta-term-title'),
      button('Close', () => closeTerminal(a.id, true), 'st-link'),
    );
    const view = el('div', null, 'st-beta-term-view');
    const status = el('p', 'Starting…', 'st-note');
    status.setAttribute('role', 'status');
    node.append(head, view, status);
    const entry = { node, status, run: null, done: null, key: 'setup:' + a.id, running: true };
    betaTerms[a.id] = entry;
    repaint();
    showPanel(a.id);
    const fresh = () => agents().find((x) => x.id === a.id) || a;
    entry.run = T.runSetup(view, a.id, step, {
      onReady: () => (status.textContent = 'Installing. Answer here if the installer asks something.'),
      onExit: (code) => {
        entry.running = false;
        if (code !== 0) {
          status.textContent = 'Install failed. See the output above.';
          status.className = 'st-note bad';
          return repaint();
        }
        status.textContent = 'Installed. Checking…';
        return load(true).then(() => {
          const now = fresh();
          const need = prereq && ((setupOf(now) || {}).prereqs || []).find((p) => p.id === prereq.id);
          const seen = prereq ? !need || need.state === 'found' : now.found;
          if (seen) {
            if (!prereq) autoOn(a.id);
            if (betaTerms[a.id] === entry) closeTerminal(a.id);
          } else {
            const what = prereq ? prereq.name : a.name;
            status.textContent =
              'The install finished, but AIB cannot find ' + what + ' yet. Restart AIB, then choose Check again.';
            status.className = 'st-note warn';
          }
          repaint();
        });
      },
      onError: (message) => {
        entry.running = false;
        status.textContent = message;
        status.className = 'st-note bad';
        repaint();
      },
    });
  }
  // The API key box: the key is saved encrypted (Windows DPAPI, the macOS Keychain, the Linux keyring; on Linux without a keyring
  // an owner-only file, which info.keyStorage says), passed to the agent as its environment variable, never shown on this page.
  const keyDrafts = {};
  function keyBox(a, info) {
    const wrap = el('div', null, 'st-field st-beta-key');
    const label = el('span', 'API key (' + info.keyEnv + ')', 'st-label');
    const line = el('div', null, 'st-beta-row');
    const input = el('input');
    input.type = 'password';
    input.autocomplete = 'new-password';
    input.spellcheck = false;
    input.value = keyDrafts[a.id] || '';
    input.placeholder = info.keySet ? '•••• (stored)' : 'Paste a key';
    input.setAttribute('aria-label', 'API key for ' + a.name);
    input.addEventListener('input', () => {
      keyDrafts[a.id] = input.value;
    });
    const store = button(
      'Save key',
      () => {
        const value = (keyDrafts[a.id] || '').trim();
        if (!value) return;
        save({ agents: { betaKey: { [a.id]: value } } }).then(
          () => {
            delete keyDrafts[a.id];
            if (a.enabled) checkOne(a);
          },
          () => {},
        );
      },
      'st-primary',
    );
    line.append(input, store);
    if (info.keySet)
      line.append(button('Remove key', () => saveQuiet({ agents: { betaKey: { [a.id]: null } } }), 'st-danger'));
    // The provider's own page where the key is made (beta_catalog.ts keyUrl), opened in the system browser.
    let getKey = null;
    if (info.keyUrl) {
      getKey = externalLink('Get an API key', info.keyUrl, 'st-link st-beta-keylink');
      getKey.setAttribute('aria-label', 'Get an API key for ' + a.name + ' (opens in your browser)');
    }
    wrap.append(
      label,
      line,
      ...(getKey ? [getKey] : []),
      el(
        'span',
        (info.keyStorage ? String(info.keyStorage).replace(/\.?$/, '') : 'Saved in the data folder') +
          '. Passed to ' +
          a.name +
          ' as ' +
          info.keyEnv +
          '; never shown again here.',
        'st-hint',
      ),
    );
    if (info.baseUrlEnv) wrap.append(serverLine(a, info));
    return wrap;
  }
  // A model server is a Model servers setting (Settings > Model servers, "Use with"): it adds its own New chat entry and never changes
  // this card's agent. An address saved on the card before that move (not yet moved by the migration script) is shown, read only.
  function serverLine(a, info) {
    const box = el('div', null, 'st-beta-url');
    let text;
    if (info.baseUrl)
      text = 'Address: ' + info.baseUrl + ' (saved here before addresses moved to Model servers; the migration script moves it).';
    else text = 'Use a model server (a local model, a gateway) as a separate "' + a.name + ' · server" entry in New chat:';
    const line = el('span', text + ' ', 'st-hint');
    line.append(button('Model servers', () => goSection('servers'), 'st-link'));
    box.append(line);
    return box;
  }
  // One agent's sign-in check (force), then the list again.
  function checkOne(a) {
    hold++;
    return Promise.resolve()
      .then(() => S.host.post('agents/signin/check', { agent: a.id, force: true }))
      .then(
        () => load(),
        () => load(),
      )
      .finally(releaseHold);
  }
  // Terminal-type sign-in (ACP auth type "terminal"): the agent host reads the agent's own login command, the page runs it in an AIB
  // terminal panel on this card (never a separate window). Exit code 0: the sign-in is checked again.
  const betaTerms = {}; // agent id -> {node, run, state: running|done|failed, message}; the node is kept across repaints
  // opts.onDone(ok): called once the sign-in ends (true: exit 0 and checked again); a chat that asked for it then reconnects.
  function startTerminalSignin(a, opts) {
    const T = root.AibTerminal;
    let finished = false;
    const done = (ok) => {
      if (finished) return;
      finished = true;
      if (opts && typeof opts.onDone === 'function') opts.onDone(ok);
    };
    signins[a.id] = { state: 'idle' };
    return Promise.resolve()
      .then(() => S.host.post('agents/signin', { agent: a.id }))
      .then(
        (answer) => {
          if (!T || !T.runSignin) throw Error('The terminal is not available on this page.');
          closeTerminal(a.id);
          const node = el('div', null, 'st-beta-term');
          const head = el('div', null, 'st-beta-term-head');
          const title = el('span', 'Signing in: ' + ((answer && answer.command) || a.name), 'st-beta-term-title');
          const stop = button('Close', () => closeTerminal(a.id, true), 'st-link');
          head.append(title, stop);
          const view = el('div', null, 'st-beta-term-view');
          const status = el('p', 'Starting…', 'st-note');
          status.setAttribute('role', 'status');
          node.append(head, view, status);
          const entry = { node, status, run: null, done, fromChat: !!(opts && opts.onDone) };
          betaTerms[a.id] = entry;
          repaint();
          showPanel(a.id);
          entry.run = T.runSignin(view, a.id, {
            onReady: () =>
              (status.textContent = 'Finish the sign-in in this terminal. AIB does not see what you type here.'),
            onExit: (code) => {
              if (code === 0) {
                status.textContent = 'The sign-in finished. Checking…';
                checkOne(a).then(() => {
                  autoOn(a.id);
                  done(true);
                  if (betaTerms[a.id] === entry) closeTerminal(a.id);
                });
              } else {
                status.textContent = 'The sign-in did not finish (it ended with code ' + code + '). Try again.';
                status.className = 'st-note bad';
                done(false);
              }
            },
            onError: (message) => {
              status.textContent = message;
              status.className = 'st-note bad';
              done(false);
            },
          });
        },
        (error) => {
          signins[a.id] = { state: 'failed', message: (error && error.message) || 'The sign-in could not be started.' };
          repaint();
          done(false);
        },
      )
      .catch((error) => {
        signins[a.id] = { state: 'failed', message: (error && error.message) || 'The sign-in could not be started.' };
        repaint();
        done(false);
      });
  }
  // From a chat that needs sign-in (elicitation-ui.js renderAuth): open Settings > AIB Linking and run this Beta agent's terminal
  // sign-in on its card. Resolves true when it finished (exit 0) and Settings closed again, false when it failed or was closed.
  function signInBeta(agentId) {
    return Promise.resolve(S.data ? S.data : load()).then(
      () =>
        new Promise((resolve, reject) => {
          const a = betaAgents().find((x) => x.id === agentId);
          if (!a || betaInfo(a).signin !== 'terminal')
            return reject(Error('AIB cannot run a terminal sign-in for this agent.'));
          if (!a.found) return reject(Error(a.name + ' is not installed. ' + (a.problem || '')));
          openPage('agents');
          startTerminalSignin(a, {
            onDone: (ok) => {
              if (ok) closePage();
              resolve(ok);
            },
          });
          root.setTimeout(() => {
            const node = betaTerms[a.id] && betaTerms[a.id].node;
            if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center' });
          }, 300);
        }),
    );
  }
  function closeTerminal(id, paint) {
    const entry = betaTerms[id];
    if (!entry) return;
    delete betaTerms[id];
    if (entry.done) entry.done(false); // closed before it finished (a finished one has already reported)
    try {
      if (entry.run) entry.run.close();
    } catch (e) {
      /* already closed */
    }
    if (entry.node && entry.node.remove) entry.node.remove();
    // End the sign-in program too (the server keeps a terminal running after its socket closes).
    Promise.resolve()
      .then(() => S.host.post('terminal/end', { key: entry.key || 'signin:' + id }))
      .catch(() => {});
    if (paint) repaint();
  }

  function renderAgentsAdd(box) {
    if (S.form && !S.form.id) {
      box.append(agentForm());
      return;
    }
    box.append(
      note('Any agent that speaks the Agent Client Protocol over standard input and output can be added here.'),
    );
    box.append(
      button(
        'Add an ACP agent…',
        () => {
          S.form = formFrom(null);
          S.error = '';
          renderContent();
          focusForm();
        },
        'primary st-add',
      ),
    );
  }

  // ---- Defaults --------------------------------------------------------------------------------------------------
  function agentOptions(extra) {
    return (extra ? [['', extra]] : []).concat(enabledAgents().map((a) => [a.id, a.name]));
  }
  function renderDefaultAgent(box) {
    const d = defaults();
    box.append(
      field(
        'Agent',
        select(
          agentOptions('Last used in the project, else ' + ((enabledAgents()[0] || {}).name || 'the first agent')),
          d.agent || '',
          (v) => saveQuiet({ defaults: { agent: v } }),
          'Default agent',
        ),
        'Used when a project has no default of its own.',
      ),
    );
  }
  // A model or mode picker: a list when the agent has reported its choices before, else a text box.
  function pickControl(agentId, kind, value, onChange) {
    const AC = root.AgentChoice,
      opts = AC && AC.loadOptions ? AC.loadOptions(root.localStorage, agentId) : {};
    const option = opts[kind];
    if (option && option.choices && option.choices.length) {
      const list = [['', 'Agent default']].concat(option.choices.map((c) => [c.value, c.name]));
      if (value && !list.some((x) => x[0] === value)) list.push([value, value]);
      return select(list, value || '', onChange, kind === 'model' ? 'Model' : 'Mode');
    }
    const input = el('input');
    input.type = 'text';
    input.value = value || '';
    input.placeholder = 'Agent default';
    input.maxLength = 200;
    input.spellcheck = false;
    input.title = 'The list appears after a chat with this agent has opened once.';
    input.addEventListener('change', () => onChange(input.value.trim()));
    return input;
  }
  function renderDefaultPicks(box) {
    const d = defaults(),
      list = enabledAgents();
    if (!list.length) box.append(note('No agent is turned on.'));
    for (const a of list) {
      const mine = (d.byAgent || {})[a.id] || {},
        row = el('div', null, 'st-line');
      row.append(
        el('strong', a.name, 'st-line-name'),
        field(
          'Model',
          pickControl(a.id, 'model', mine.model, (v) => saveQuiet({ defaults: { byAgent: { [a.id]: { model: v } } } })),
        ),
        field(
          'Mode',
          pickControl(a.id, 'mode', mine.mode, (v) => saveQuiet({ defaults: { byAgent: { [a.id]: { mode: v } } } })),
        ),
      );
      box.append(row);
    }
    box.append(
      note(
        'A text box means this agent has not reported its models or modes yet: they are listed after a chat with it has opened once. A pick that the agent no longer offers is skipped.',
      ),
    );
  }
  function knownProjects() {
    const W = root.AgentWorkspaceUI,
      AC = root.AgentChoice,
      out = new Map();
    try {
      for (const p of W && W.paletteProjects ? W.paletteProjects() : [])
        if (p.path)
          out.set(AC.projectKey(p.path), { key: AC.projectKey(p.path), name: p.name || p.path, path: p.path });
    } catch (e) {
      /* the workspace module is not ready */
    }
    for (const key of Object.keys(defaults().projects || {}))
      if (!out.has(key)) out.set(key, { key, name: key.replace(/^[wp]:/, ''), path: key.replace(/^[wp]:/, '') });
    return [...out.values()];
  }
  function renderDefaultProjects(box) {
    const d = defaults(),
      set = d.projects || {},
      projects = knownProjects();
    box.append(
      note(
        'The agent you start a chat with in a project is remembered here automatically. Change or clear it any time.',
      ),
    );
    const withDefaults = projects.filter((p) => set[p.key]);
    for (const p of withDefaults) {
      const mine = set[p.key],
        agentId = mine.agent || d.agent || (enabledAgents()[0] || {}).id,
        row = el('div', null, 'st-line');
      const name = el('strong', p.name, 'st-line-name');
      name.title = p.path;
      row.append(
        name,
        field(
          'Agent',
          select(
            agentOptions('Same as global default'),
            mine.agent || '',
            (v) => saveQuiet({ defaults: { projects: { [p.key]: { agent: v } } } }),
            'Agent for ' + p.name,
          ),
        ),
        field(
          'Model',
          pickControl(agentId, 'model', mine.model, (v) =>
            saveQuiet({ defaults: { projects: { [p.key]: { model: v } } } }),
          ),
        ),
        field(
          'Mode',
          pickControl(agentId, 'mode', mine.mode, (v) =>
            saveQuiet({ defaults: { projects: { [p.key]: { mode: v } } } }),
          ),
        ),
        button('Clear', () => saveQuiet({ defaults: { projects: { [p.key]: null } } }), 'st-danger'),
      );
      box.append(row);
    }
    const rest = projects.filter((p) => !set[p.key]);
    if (rest.length) {
      const sel = select(
        [['', 'Set defaults for a project…']].concat(rest.map((p) => [p.key, p.name])),
        '',
        (v) => {
          if (v) saveQuiet({ defaults: { projects: { [v]: { agent: (enabledAgents()[0] || {}).id || '' } } } });
        },
        'Add project defaults',
      );
      sel.className = 'st-add-project';
      box.append(sel);
    } else if (!withDefaults.length) box.append(note('No projects yet. Add one with + above the chat list.'));
    renderSharedLimit(box, projects);
  }

  // ---- the aib-shared size limit (server review/service.ts; the Files tab warns when aib-shared is over it) --------------
  const SHARED_DEFAULT_MB = 500;
  /** The typed limit in MB: '' is the default (null), a whole number of MB is kept, anything else is refused (undefined). */
  function parseSharedLimit(text) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return null;
    if (!/^\d+$/.test(t)) return undefined;
    const n = Number(t);
    return n >= 1 && n <= 10000000 ? n : undefined;
  }
  function sharedLimitHint(state) {
    if (!state || typeof state.bytes !== 'number') return '';
    const size = state.bytes >= 1e9 ? (state.bytes / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(state.bytes / 1e6)) + ' MB';
    return 'aib-shared is ' + (state.truncated ? 'at least ' : '') + size + (state.over ? ', over the limit.' : '.');
  }
  /** Saves one project's limit through the review route; resolves with the project's new state (budgetMb, over). */
  function saveSharedLimit(project, text) {
    const mb = parseSharedLimit(text);
    if (mb === undefined) return Promise.reject(new Error('Use a whole number of MB, or leave it empty for ' + SHARED_DEFAULT_MB + ' MB.'));
    return Promise.resolve(S.host.post('review', { project, op: 'budget', mb }));
  }
  function renderSharedLimit(box, projects) {
    if (!projects.length || !S.host || !S.host.get) return;
    const sel = select(
      projects.map((p) => [p.path, p.name]),
      projects[0].path,
      () => load(),
      'Project for the aib-shared size limit',
    );
    const input = el('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.placeholder = String(SHARED_DEFAULT_MB);
    input.setAttribute('aria-label', 'aib-shared size limit in MB');
    input.className = 'st-shared-limit';
    const hint = el('span', '', 'st-hint');
    const set = (state) => {
      input.value = state && state.budgetMb !== SHARED_DEFAULT_MB ? String(state.budgetMb) : '';
      hint.textContent = sharedLimitHint(state);
    };
    function load() {
      hint.textContent = '';
      return Promise.resolve(S.host.get('/api/live/review', { project: sel.value }))
        .then(set)
        .catch(() => {
          hint.textContent = '';
        });
    }
    input.addEventListener('change', () => {
      saveSharedLimit(sel.value, input.value)
        .then(set)
        .catch((e) => {
          hint.textContent = (e && e.message) || 'Could not save the limit';
        });
    });
    const row = field('aib-shared size limit (MB)', input, 'Files warns when a project’s aib-shared is bigger than this. Empty: ' + SHARED_DEFAULT_MB + ' MB.');
    const line = el('div', null, 'st-line');
    line.append(el('strong', 'aib-shared size limit', 'st-line-name'), field('Project', sel), row, hint);
    box.append(line);
    load();
  }

  // ---- Notifications / Editors / Keyboard / Appearance ----------------------------------------------------------
  function renderNotifications(box) {
    // The desktop app shows notifications itself and keeps these choices with AIB's data; a browser needs its own permission.
    const app = !!(root.AibDesktop && root.AibDesktop.available());
    box.append(
      note(
        app
          ? "AIB shows these itself. They are saved with AIB's data."
          : "These apply to this browser only: desktop notifications need this browser's permission.",
      ),
    );
    const slot = el('div', null, 'st-notify');
    box.append(slot);
    if (root.AgentNotifyUI && root.AgentNotifyUI.mountSettings) root.AgentNotifyUI.mountSettings(slot);
  }
  // Settings > Remote control is drawn by devices-ui.js (phone access, the Tailscale setup steps, pairing, paired phones).
  function renderDevices(kind, box) {
    if (root.AIBDevicesUI && root.AIBDevicesUI.render) root.AIBDevicesUI.render(kind, box, S.host);
    else box.append(note('This part could not be drawn: devices-ui.js is missing.', 'bad'));
  }
  function renderEditors(box) {
    const E = root.AgentEditors;
    if (!E || !E.loaded()) {
      box.append(note('Looking for editors on this PC…'));
      if (E && E.refresh)
        E.refresh().then(() => {
          if (S.open) renderContent();
        });
      return;
    }
    const eds = E.editors();
    if (!eds.length) {
      box.append(
        note(
          'No editor found. AIB looks for VS Code, Cursor, Windsurf and Devin on PATH and in their usual install folders.',
        ),
      );
    } else {
      const sel = select(
        eds.map((e) => [e.id, e.name + (e.capabilities.fileAtLine ? '' : ' (folders only)')]),
        E.default,
        (v) => {
          E.setDefault(v)
            .then(() => E.refresh())
            .then(() => {
              if (S.open) renderContent();
            });
        },
        'Default editor',
      );
      box.append(
        field(
          'Default editor',
          sel,
          'Used by Open in editor on projects, chats and file rows. Files and workspaces open in the first editor that supports them when this one cannot.',
        ),
      );
    }
    const others = E.list()
      .filter((e) => e.kind !== 'editor')
      .map((e) => e.name);
    box.append(note('Also available: ' + (others.length ? others.join(', ') : 'nothing else') + '.'));
  }
  function renderKeyboard(box) {
    const C = root.AgentCommands,
      W = root.AgentSwitcherUI;
    let groups = [];
    try {
      groups = C && C.sheetModel ? C.sheetModel(W && W.makeCtx ? W.makeCtx() : { do: {} }) : [];
    } catch (e) {
      groups = C && C.sheetModel ? C.sheetModel({ do: {} }) : [];
    }
    for (const g of groups) {
      box.append(el('h4', g.name, 'st-group'));
      const ul = el('ul', null, 'st-keys');
      for (const r of g.rows) {
        const li = el('li');
        li.append(el('span', r.label));
        const keys = el('span', null, 'st-kbd');
        r.keys.split(' / ').forEach((k, i) => {
          if (i) keys.append(doc().createTextNode(' / '));
          keys.append(el('kbd', k));
        });
        li.append(keys);
        ul.append(li);
      }
      box.append(ul);
    }
    box.append(note('Read-only for now. Press ? anywhere to see this list in a sheet.'));
  }

  // Theme: owned by themes.js (the list and <html data-theme>), saved in localStorage and the data folder (view-prefs.js).
  // Each choice is a radio with a small preview drawn in that theme's own colours (data-theme on the preview itself).
  function swatch(id) {
    const sw = el('span', null, 'st-swatch');
    sw.setAttribute('aria-hidden', 'true');
    sw.setAttribute('data-theme', id);
    const side = el('span', null, 'st-swatch-side'),
      main = el('span', null, 'st-swatch-main');
    side.append(el('span', null, 'st-swatch-row sel'), el('span', null, 'st-swatch-row'));
    const dots = el('span', null, 'st-swatch-dots');
    for (const d of ['working', 'needs', 'done']) dots.append(el('span', null, 'st-swatch-dot ' + d));
    main.append(
      el('span', null, 'st-swatch-line'),
      el('span', null, 'st-swatch-line short'),
      dots,
      el('span', null, 'st-swatch-btn'),
    );
    sw.append(side, main);
    return sw;
  }
  function renderTheme(box) {
    const A = root.AibThemes;
    if (!A) {
      box.append(note('Themes are not available on this page.'));
      return;
    }
    const now = A.current();
    const group = el('div', null, 'st-themes');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Theme');
    const options = A.THEMES.concat([A.SYSTEM]);
    for (const g of A.GROUPS) {
      const inGroup = options.filter((t) => t.group === g);
      if (!inGroup.length) continue;
      if (A.GROUPS.length > 1) group.append(el('h5', g, 'st-theme-group'));
      for (const t of inGroup) {
        const l = el('label', null, 'st-theme'),
          r = el('input');
        r.type = 'radio';
        r.name = 'aib-theme';
        r.value = t.id;
        r.checked = t.id === now;
        r.addEventListener('change', () => {
          if (!r.checked) return;
          A.choose(t.id);
          box.textContent = '';
          renderTheme(box); // the symbols note depends on the theme
          const again = box.querySelector(`input[value="${t.id}"]`);
          if (again) again.focus();
        });
        let pic;
        if (t.id === A.SYSTEM.id) {
          pic = el('span', null, 'st-swatch-pair');
          pic.setAttribute('aria-hidden', 'true');
          pic.append(swatch(A.SYSTEM.dark), swatch(A.SYSTEM.light));
        } else pic = swatch(t.id);
        l.append(r, pic, el('span', t.label, 'st-theme-name'));
        group.append(l);
      }
    }
    box.append(
      note('Applies at once and is saved with your AIB data. "Match system" follows your light or dark setting.'),
      group,
    );
    // Status symbols: a symbol (▲ Needs you, ✓ Done ...) in place of each status dot, so a state never depends on colour alone.
    const always = A.themeShowsSymbols(now);
    box.append(toggle('Show status symbols', always || A.symbolsOn(), (v) => A.setSymbols(v)));
    box.append(
      note(
        always
          ? 'The colour-blind safe theme always shows them.'
          : 'Off by default. Draws ◔ Working, ▲ Needs you, ✓ Done, ○ Ready and ✕ Failed in place of the coloured dots.',
      ),
    );
  }

  // Text size: owned by textsize-ui.js (per window-width bucket, localStorage), kept in the data folder by view-prefs.js, not by the server settings.
  function renderTextSize(box) {
    const T = root.AgentTextSize;
    if (!T || typeof T.getChat !== 'function') {
      box.append(note('Text size is not available on this page.'));
      return;
    }
    const lim = T.limits(),
      steps = (r) => {
        const a = [];
        for (let v = r.min; v <= r.max; v += r.step) a.push([String(v), v + '%']);
        return a;
      };
    const paint = () => {
      box.textContent = '';
      renderTextSize(box);
    };
    box.append(
      note(
        'Saved with your AIB data for the current window width: a laptop screen and a big monitor each remember their own.',
      ),
    );
    box.append(
      field(
        'Chat text',
        select(
          steps(lim.chat),
          String(T.getChat()),
          (v) => {
            T.setChat(Number(v));
          },
          'Chat text size',
        ),
        'Messages, tables, tool rows, code, subagent history and the message box. Ctrl+= / Ctrl+- / Ctrl+0 in the chat.',
      ),
    );
    box.append(
      field(
        'Interface',
        select(
          steps(lim.ui),
          String(T.getUi()),
          (v) => {
            T.setUi(Number(v));
          },
          'Interface size',
        ),
        'Chat list, tabs, header, Activity and menus. Ctrl+Shift+= / Ctrl+Shift+- anywhere.',
      ),
    );
    box.append(
      field(
        'Code font',
        select(
          T.fontOptions().map((o) => [o.name, o.label]),
          T.getCodeFont(),
          (v) => T.setCodeFont(v),
          'Code font',
        ),
        'Only fonts this computer can draw are listed.',
      ),
    );
    box.append(
      field(
        'Line spacing',
        select(
          T.spacingOptions().map((o) => [o.name, o.label]),
          T.getLineSpacing(),
          (v) => T.setLineSpacing(v),
          'Line spacing',
        ),
        'Comfortable is the normal spacing.',
      ),
    );
    box.append(
      button('Reset to normal', () => {
        T.setChat(100);
        T.setUi(100);
        T.setCodeFont('');
        T.setLineSpacing('comfortable');
        paint();
      }),
    );
  }

  // ---- AIB server ---------------------------------------------------------------------------------------------
  const when = (seconds) => {
    if (!seconds) return 'unknown';
    try {
      return new Date(seconds * 1000).toLocaleString();
    } catch (e) {
      return 'unknown';
    }
  };
  // The chat view a new chat (or one with no saved choice) starts in. "Prompts" is a switch-to view, so it is not offered here.
  const DEFAULT_VIEWS = [
    ['full', 'Full', 'everything, as today'],
    ['chat', 'Chat', "your prompts and the AI's messages, with the steps between folded"],
  ];
  function defaultView() {
    const v = S.data && S.data.settings && S.data.settings.appearance && S.data.settings.appearance.defaultView;
    return DEFAULT_VIEWS.some((x) => x[0] === v) ? v : 'full';
  }
  function renderDefaultView(box) {
    const now = defaultView(),
      group = el('div', null, 'st-radios');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Default chat view');
    for (const [value, name, what] of DEFAULT_VIEWS) {
      const l = el('label', null, 'st-toggle st-radio'),
        r = el('input');
      r.type = 'radio';
      r.name = 'default-chat-view';
      r.value = value;
      r.checked = value === now;
      r.addEventListener('change', () => {
        if (r.checked) saveQuiet({ appearance: { defaultView: value } });
      });
      const t = el('span');
      t.append(el('b', name), doc().createTextNode(' · ' + what));
      l.append(r, t);
      group.append(l);
    }
    box.append(
      note(
        'New chats, and chats you have not switched yourself, start in this view. Every chat has its own switch in its header.',
      ),
      group,
      note('"Prompts" isn\'t offered here: it\'s for finding something, so it is a switch-to view only.'),
    );
  }
  function renderAutoReconnect(box) {
    const on = !(S.data && S.data.settings.server && S.data.settings.server.autoReconnect === false);
    box.append(
      toggle('Reconnect the chats that were open before a restart', on, (v) =>
        saveQuiet({ server: { autoReconnect: v } }),
      ),
    );
    box.append(
      note(
        'Applies after restart (the next time the agent host starts). Nothing is ever sent when chats reconnect. The command-line flag --no-auto-reconnect still wins.',
      ),
    );
    const running = S.boot && S.boot.server ? S.boot.server.hostAutoReconnect : null;
    if (typeof running === 'boolean')
      box.append(note('The agent host that is running now started with this ' + (running ? 'on' : 'off') + '.'));
  }
  function renderSwarmHelpers(box) {
    const on = !!(S.data && S.data.swarm && S.data.swarm.enabled);
    box.append(toggle('Helpers from other agents', on, (v) => saveQuiet({ swarm: { enabled: v } })));
    box.append(
      note(
        'Let a chat start helper agents (Codex, Gemini, Claude Code, or a model server like strata), each in its own copy of the project. You merge their work.',
      ),
    );
    box.append(note('Applies to chats started or reopened after you change it.'));
  }
  function renderKeepAwake(box) {
    const on = !!(S.data && S.data.settings.server && S.data.settings.server.keepAwake);
    box.append(toggle('Keep this PC awake while AIB runs', on, (v) => saveQuiet({ server: { keepAwake: v } })));
    box.append(
      note(
        'Stops sleep while AIB is open, so agents keep working and your phone can reach AIB. The screen can still turn off. Closing a laptop lid still sleeps the PC.',
      ),
    );
    const st = (S.data && S.data.keepAwake) || {};
    if (st.on && st.error) {
      const line = note('The PC may still sleep: ' + st.error, 'bad');
      line.setAttribute('role', 'alert');
      line.dataset.keepAwakeError = '1';
      box.append(line);
    }
  }
  function renderStartAtLogin(box) {
    const st = (S.data && S.data.logonStart) || {};
    box.append(toggle('Start AIB when I sign in', st.enabled !== false, (v) => saveQuiet({ logonStart: { enabled: v } })));
    box.append(
      note(
        'AIB starts in the tray, with no window, so your chats and phone access are there after a restart or an update. Open it from the tray icon.',
      ),
    );
    if (st.backend === 'none') box.append(note('Only the installed AIB app on Windows starts at sign-in; this one does not.'));
    else if (st.on && st.error) {
      const line = note('AIB could not set this up: ' + st.error, 'bad');
      line.setAttribute('role', 'alert');
      box.append(line);
    }
  }
  // "Name <email>" for the commits AIB makes itself (landings, snapshots, merges); empty = each repository's own identity.
  function renderCommitIdentity(box) {
    const saved = (S.data && S.data.settings.server && S.data.settings.server.commitIdentity) || '';
    const input = el('input');
    input.type = 'text';
    input.spellcheck = false;
    input.value = saved;
    input.placeholder = 'Name <email@example.com>';
    input.setAttribute('aria-label', "Name and email for AIB's commits");
    const err = note('', 'bad');
    err.hidden = true;
    const apply = () => {
      const v = input.value.trim();
      if (v === saved) return;
      err.hidden = true;
      save({ server: { commitIdentity: v } }).then(
        () => {},
        (e) => {
          err.textContent = (e && e.message) || 'Use the form: Name <email@example.com>';
          err.hidden = false;
        },
      );
    };
    input.addEventListener('change', apply);
    const line = el('div', null, 'st-beta-row');
    line.append(input, button('Save', apply, 'st-primary'));
    box.append(
      field("Name and email for AIB's commits", line),
      note(
        "Used for the commits AIB makes itself: helper landings, snapshots and merges. Leave it empty to use each repository's own git name and email. GitHub refuses pushes that contain a private email address; use your noreply address, for example: sirku <907051+sirkuttin@users.noreply.github.com>. Your repository's git settings are never changed.",
      ),
      err,
    );
  }
  function renderUpdates(box) {
    const server = () => (S.data && S.data.settings.server) || {};
    if (!root.AibUpdates) return;
    const slot = el('div', null, 'st-updates'); // the card redraws only this, so its heading stays
    box.append(slot);
    root.AibUpdates.renderCard(slot, {
      autoCheck: () => server().autoUpdateCheck !== false,
      saveAuto: (v) => saveQuiet({ server: { autoUpdateCheck: v } }),
      testBuilds: () => server().getTestBuilds === true,
      saveTestBuilds: (v) => saveQuiet({ server: { getTestBuilds: v } }),
    });
  }
  function wslRows() {
    const W = root.AIBWsl;
    if (!W || !W.available()) return [];
    return W.distros().map((d) => [
      'WSL: ' + d.name,
      d.helper
        ? 'AIB helper ' + d.helper
        : d.problem || d.line || (d.state === 'off' ? 'Not started (starts when a WSL project needs it)' : 'Not started'),
    ]);
  }
  function renderServerInfo(box) {
    const b = S.boot || {},
      sv = b.server || {};
    const rows = [
      ['Version', sv.version ? 'AIB ' + sv.version : sv.versionLabel], // the full version, beta number included, as Updates shows it
      ['About', sv.aboutLine],
      ['State folder', b.stateDir || 'unknown'],
      ['Web server PID', b.pid],
      ['Agent host PID', b.hostPid],
      [
        'Mode',
        b.hostMode === 'split'
          ? 'Web server and separate agent host'
          : b.hostMode === 'keeper'
            ? 'One process; running agents are held by the keeper'
            : b.hostMode,
      ],
      ['Web server port', sv.webPort],
      ['Web server started', sv.webStartedAt ? when(sv.webStartedAt) : ''],
      ['Agent host started', sv.hostStartedAt ? when(sv.hostStartedAt) : ''],
      ['Host protocol', sv.protocol],
      ['Host file format', sv.hostFormat],
      ['Python', sv.python],
      ['Host instance', b.instanceId],
      // One line per WSL2 distro (wsl-ui.js): the AIB helper version running there, else what is wrong.
      ...wslRows(),
    ];
    const dl = el('dl', null, 'st-facts');
    for (const [k, v] of rows) if (v !== undefined && v !== null && v !== '') dl.append(el('dt', k), el('dd', v));
    box.append(dl);
    if (wslRows().length && sectionShown('wsl')) {
      const more = note('WSL distros: details and agent installs in ');
      more.append(button('AIB Linking (WSL)', () => goSection('wsl'), 'st-link'), '.');
      box.append(more);
    }
    if (b.stateDir && root.navigator && root.navigator.clipboard)
      box.append(
        button('Copy state folder path', () => {
          root.navigator.clipboard
            .writeText(b.stateDir)
            .then(() => flash('Copied'))
            .catch(() => {});
        }),
      );
    if (b.hostProblem) box.append(note(b.hostProblem, 'bad'));
    // The keeper could not run (AIB fell back to running chats without it): one quiet line, no switch to change.
    if (sv.keeperProblem)
      box.append(note('Chats run without the keeper, so a restart or update stops them: ' + sv.keeperProblem));
  }
  // Decision 6 (build plan 1b 5.7): what an uninstall runs. For every added project, project removal's cleanup: the chat copies,
  // studio/ branches, refs and stash entries this AIB made; aib-shared/ folders, transcripts and the projects themselves stay. Check
  // first (nothing changes), then one list of the copies with work that was never merged (ticked) and what another AIB install made
  // (unticked), then Remove. An uninstaller calls the same route (POST /api/live/cleanup/all).
  function renderRepoCleanup(box) {
    const c = S.repoCleanup || (S.repoCleanup = { state: 'idle', projects: [], ticks: {}, message: '' });
    const DP = root.AgentDeleteProjectUI;
    box.append(
      note(
        "Removes the chat copies, studio/ branches and other git leftovers AIB made in your projects' repositories. Your project folders, their aib-shared/ folders and your chats stay. Do this before you delete AIB.",
      ),
    );
    const run = (mode) => {
      c.state = mode === 'check' ? 'checking' : 'removing';
      c.message = '';
      renderContent();
      const remove = {};
      for (const p of c.projects) remove[p.project] = (p.items || []).filter((i) => c.ticks[p.project + '|' + i.id]).map((i) => i.id);
      Promise.resolve(S.host.post('cleanup/all', mode === 'check' ? { mode } : { mode, remove })).then(
        (r) => {
          if (mode === 'check') {
            c.projects = (r && r.projects) || [];
            c.ticks = {};
            for (const p of c.projects)
              for (const i of p.items || []) c.ticks[p.project + '|' + i.id] = DP ? DP.tickedByDefault(i) : false;
            c.state = 'checked';
          } else {
            const n = ((r && r.projects) || []).reduce((t, p) => t + (p.removed || []).length, 0);
            c.state = 'idle';
            c.projects = [];
            c.message = n ? 'Removed ' + n + (n === 1 ? ' item.' : ' items.') : 'Nothing was left to remove.';
          }
          renderContent();
        },
        (e) => {
          c.state = 'idle';
          c.message = (e && e.message) || String(e);
          renderContent();
        },
      );
    };
    if (c.state === 'checked') {
      const silent = c.projects.reduce((t, p) => t + (p.silent || 0), 0);
      const listed = c.projects.filter((p) => (p.items || []).length);
      box.append(
        note(
          silent || listed.length
            ? (silent ? silent + (silent === 1 ? ' item goes' : ' items go') + ' without asking.' : '') +
                (listed.length ? (silent ? ' ' : '') + 'These need your say:' : '')
            : 'AIB has left nothing in your repositories.',
        ),
      );
      for (const p of listed) {
        box.append(el('p', p.project, 'st-note st-repo'));
        if (DP && DP.cleanupText) box.append(note(DP.cleanupText(p.items), 'bad'));
        for (const i of p.items) {
          const k = p.project + '|' + i.id;
          box.append(toggle(DP ? DP.itemLabel(i) : i.title, c.ticks[k], (on) => (c.ticks[k] = on)));
        }
      }
      if (silent || listed.length) box.append(button('Remove', () => run('apply'), 'st-danger'));
      box.append(button('Cancel', () => ((c.state = 'idle'), (c.projects = []), renderContent())));
    } else {
      const b = button(c.state === 'checking' ? 'Checking…' : c.state === 'removing' ? 'Removing…' : "Check what AIB left in my repos", () => run('check'));
      b.disabled = c.state !== 'idle';
      box.append(b);
    }
    if (c.message) box.append(note(c.message));
  }
  function renderServerRestart(box) {
    box.append(note(serverRestartText(!!(root.AibDesktop && root.AibDesktop.available()))));
  }
  // In the desktop app: quit and start again (it asks before stopping chats that are working). From source: deploy in a terminal.
  function serverRestartText(desktopApp) {
    return desktopApp
      ? 'Restarting is not done from this page, so that a running turn is never cut off by accident: quit AIB (tray icon > Quit AIB) and start it again. AIB asks before it stops chats that are working.'
      : 'Restarting is done from a terminal, not from this page, so that a running turn is never cut off by accident: run "deno run -A app/server/main.ts deploy" (web server only; agents keep working), or add --host to also restart the agent host once nothing is working. See docs/agent-host.md.';
  }
  function flash(text) {
    S.flash = text;
    renderContent();
    root.setTimeout(() => {
      S.flash = '';
      renderContent();
    }, 1500);
  }

  // ---- Model servers ----------------------------------------------------------------------------------------------------------
  // An address agents talk to (a local model server such as strata, Ollama or LM Studio, or a gateway): its own section, apart from the
  // agent cards. Each server has a name, an address, an optional key (never shown back) and a model from the server's /v1/models.
  // "Use with" has one switch per agent (Claude Code, Codex, Maki, Qwen Code), all the same: it adds that agent's own New chat entry
  // ("Claude Code · strata", "Codex · strata", ...) and is greyed, with the reason, when the server's API kinds do not fit. The row icons (Check, Edit, Remove) are always
  // visible: no hover or right-click menus, no popups. The server side: /api/live/model-servers (list with health) and
  // /api/live/model-servers/check; edits go through POST /api/live/settings {agents: {modelServer: {upsert | remove}}}.
  const MS = { health: {}, at: 0, busy: null, form: null, confirm: '', drafts: {}, error: '', checking: {} };
  const MS_USE = [
    { agent: 'claude', label: 'Claude Code', kinds: ['anthropic'] },
    { agent: 'codex', label: 'Codex', kinds: ['responses', 'chat'] },
    { agent: 'maki', label: 'Maki', kinds: ['anthropic'] },
    { agent: 'qwen', label: 'Qwen Code', kinds: ['chat'] },
  ];
  const MS_KINDS = { anthropic: 'Anthropic Messages', responses: 'OpenAI Responses', chat: 'Chat Completions' };
  const serversList = () => (S.data && Array.isArray(S.data.modelServers) ? S.data.modelServers : []);
  // The agent list with each model server's last answer: a server that did not answer greys its New chat entries ("down").
  function agentsWithHealth(list) {
    return (Array.isArray(list) ? list : []).map((a) => {
      const h = a && a.modelServer ? MS.health[a.serverId] : null;
      return h && h.down ? Object.assign({}, a, { down: h.down }) : a;
    });
  }
  // Ask the server for every server's health (it keeps an answer 30 s; fresh asks again), then grey or ungrey the New chat entries.
  function loadServerHealth(fresh) {
    if (MS.busy) return MS.busy;
    MS.busy = Promise.resolve()
      .then(() => S.host.get('/api/live/model-servers', fresh ? { fresh: '1' } : undefined))
      .then(
        (r) => {
          const map = {};
          for (const s of (r && r.servers) || []) map[s.id] = s;
          MS.health = map;
        },
        () => {},
      )
      .then(() => {
        MS.at = Date.now();
        MS.busy = null;
        const AC = root.AgentChoice;
        if (AC && AC.setRegistry && S.data) {
          AC.setRegistry(agentsWithHealth(S.data.agents));
          if (S.host && S.host.registryChanged) S.host.registryChanged();
        }
        if (S.open) renderAll();
      });
    return MS.busy;
  }
  // New chat asks when it opens (kept 30 s on the server): nothing else polls.
  function checkServers(fresh) {
    if (!S.host) return Promise.resolve();
    return Promise.resolve(S.data ? S.data : load()).then(() => (serversList().length ? loadServerHealth(fresh) : undefined));
  }
  function msStatus(srv, h) {
    if (MS.checking[srv.id] || !h) return { text: 'Checking…', cls: 'dim' };
    if (!h.reachable) return { text: 'Not answering', cls: 'warn' };
    if (h.keyRefused) return { text: 'Key refused', cls: 'warn' };
    if (h.needsKey && !srv.keySet) return { text: 'Needs a key', cls: 'warn' };
    return { text: 'Answering', cls: 'ok' };
  }
  // A small always-visible icon button (createElementNS: no markup is parsed). paths: SVG path data in a 16x16 box.
  function msIcon(label, paths, onClick, cls) {
    const b = el('button', null, 'ms-icon' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = doc().createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = doc().createElementNS(NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', '1.3');
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
      svg.append(p);
    }
    b.append(svg);
    b.addEventListener('click', onClick);
    return b;
  }
  const MS_ICON_CHECK = ['M13 8a5 5 0 1 1-1.5-3.5', 'M13 2.5v3h-3'];
  const MS_ICON_EDIT = ['M3 13l.7-3L10.5 3.2a1.4 1.4 0 0 1 2 2L5.7 12.3 3 13z', 'M9.5 4.2l2.3 2.3'];
  const MS_ICON_REMOVE = ['M3 4.5h10', 'M6.5 4.5V3h3v1.5', 'M4.5 4.5l.6 8.5h5.8l.6-8.5', 'M6.8 7v4M9.2 7v4'];
  function msSave(patch) {
    return save(patch).then(
      () => {
        MS.error = '';
        S.error = '';
      },
      (error) => {
        MS.error = (error && error.message) || 'Could not save.';
        S.error = '';
        if (S.open) renderAll();
      },
    );
  }
  const msUpsert = (id, fields) => msSave({ agents: { modelServer: { upsert: Object.assign({ id }, fields) } } });
  // Check again: the server asks the model server now (no model output is generated), then the list is read from the kept answer.
  function checkServer(srv) {
    MS.checking[srv.id] = true;
    renderAll();
    return Promise.resolve()
      .then(() => S.host.post('model-servers/check', { id: srv.id }))
      .catch(() => {})
      .then(() => {
        delete MS.checking[srv.id];
        MS.busy = null;
        return loadServerHealth(false);
      });
  }
  function msUseLine(srv, h) {
    const box = el('div', null, 'st-field ms-use');
    box.append(el('span', 'Use with', 'st-label'));
    for (const u of MS_USE) {
      const on = (srv.useWith || []).includes(u.agent);
      const speaks = !h || !h.reachable || u.kinds.some((k) => (h.kinds || []).includes(k));
      const sw = toggle(u.label, on, (checked) => {
        const next = MS_USE.filter((x) => (x.agent === u.agent ? checked : (srv.useWith || []).includes(x.agent))).map((x) => x.agent);
        msUpsert(srv.id, { useWith: next });
      });
      const cb = sw.querySelector('input');
      sw.classList.add('ms-use-row');
      cb.dataset.useWith = u.agent;
      cb.setAttribute('aria-label', 'Use ' + srv.name + ' with ' + u.label);
      cb.disabled = !speaks && !on;
      const hint = cb.disabled
        ? u.label + ' needs a server that speaks ' + u.kinds.map((k) => MS_KINDS[k]).join(' or ') + '.'
        : 'Adds "' + u.label + ' · ' + srv.name + '" to New chat.';
      sw.append(el('span', hint, 'st-hint'));
      box.append(sw);
    }
    return box;
  }
  function msKeyLine(srv) {
    const wrap = el('div', null, 'st-field st-beta-key');
    wrap.append(el('span', 'Key (optional)', 'st-label'));
    const line = el('div', null, 'st-beta-row');
    const input = el('input');
    input.type = 'password';
    input.autocomplete = 'new-password';
    input.spellcheck = false;
    input.value = MS.drafts[srv.id] || '';
    input.placeholder = srv.keySet ? '•••• (stored)' : 'Paste a key';
    input.setAttribute('aria-label', 'Key for ' + srv.name);
    input.addEventListener('input', () => {
      MS.drafts[srv.id] = input.value;
    });
    line.append(
      input,
      button(
        'Save key',
        () => {
          const value = (MS.drafts[srv.id] || '').trim();
          if (!value) return;
          msUpsert(srv.id, { key: value }).then(() => {
            delete MS.drafts[srv.id];
            checkServer(srv);
          });
        },
        'st-primary',
      ),
    );
    if (srv.keySet) line.append(button('Remove key', () => msUpsert(srv.id, { key: null }).then(() => checkServer(srv)), 'st-danger'));
    wrap.append(
      line,
      el(
        'span',
        (srv.keyStorage ? String(srv.keyStorage).replace(/\.?$/, '') : 'Saved in the data folder') +
          '. Sent to the agents you switch on below; never shown again here.',
        'st-hint',
      ),
    );
    return wrap;
  }
  function msModelLine(srv, h) {
    const models = (h && h.models) || [];
    const line = el('div', null, 'st-field ms-model');
    line.append(el('span', 'Model', 'st-label'));
    if (models.length > 1 || (models.length === 1 && srv.model && srv.model !== models[0])) {
      const opts = [['', 'First model listed (' + models[0] + ')']].concat(models.map((m) => [m, m]));
      if (srv.model && !models.includes(srv.model)) opts.push([srv.model, srv.model + ' (not listed)']);
      const sel = select(opts, srv.model || '', (value) => msUpsert(srv.id, { model: value }), 'Model for ' + srv.name);
      sel.dataset.serverModel = srv.id;
      line.append(sel);
    } else {
      line.append(el('span', srv.model || models[0] || (h && h.reachable ? 'The server lists no models' : 'Not known yet'), 'ms-model-text'));
    }
    return line;
  }
  function msRow(srv) {
    const h = MS.health[srv.id] || null;
    const row = el('div', null, 'st-agent ms-row');
    row.dataset.server = srv.id;
    const head = el('div', null, 'st-agent-head');
    head.append(el('span', (srv.name || '?').charAt(0).toUpperCase(), 'st-letter'), el('strong', srv.name), el('span', srv.url, 'st-tag'));
    const st = msStatus(srv, h);
    head.append(
      el('span', st.text, 'st-status ' + st.cls),
      msIcon('Check ' + srv.name + ' again', MS_ICON_CHECK, () => checkServer(srv), 'ms-check'),
      msIcon('Edit ' + srv.name, MS_ICON_EDIT, () => {
        MS.form = { id: srv.id, name: srv.name, url: srv.url };
        MS.confirm = '';
        renderAll();
      }, 'ms-edit'),
      msIcon('Remove ' + srv.name, MS_ICON_REMOVE, () => {
        MS.confirm = srv.id;
        renderAll();
      }, 'ms-remove'),
    );
    row.append(head);
    if (MS.confirm === srv.id) {
      const ask = note('Remove ' + srv.name + '? Its key and its New chat entries go too. The server itself is not touched. ', 'bad');
      ask.append(
        button('Remove', () => {
          MS.confirm = '';
          msSave({ agents: { modelServer: { remove: srv.id } } });
        }, 'st-danger'),
        ' ',
        button('Keep', () => {
          MS.confirm = '';
          renderAll();
        }, 'st-link'),
      );
      row.append(ask);
    }
    if (MS.form && MS.form.id === srv.id) {
      row.append(msForm(MS.form));
      return row;
    }
    if (h && !h.reachable) {
      row.append(note(h.down + '. ' + (h.error || '') + ' AIB never starts or stops your server: start it, then choose Check.', 'dim ms-down'));
    } else if (h) {
      const speaks = (h.kinds || []).map((k) => MS_KINDS[k]).filter(Boolean);
      row.append(note('Speaks: ' + (speaks.length ? speaks.join(' · ') : 'no API AIB knows') + (h.needsKey ? ' (wants a key)' : ''), 'dim ms-speaks'));
    }
    row.append(msModelLine(srv, h), msKeyLine(srv), msUseLine(srv, h));
    if (srv.wslNote) row.append(note(srv.wslNote, 'dim ms-wsl'));
    return row;
  }
  // The add / edit form: name, address (and a key when adding). Adding asks the server once (no model output) to pick the first
  // model and switch Claude Code on when the server speaks Anthropic Messages.
  function msForm(form) {
    const adding = !form.id;
    const box = el('div', null, 'ms-form');
    const name = el('input');
    name.type = 'text';
    name.spellcheck = false;
    name.value = form.name || '';
    name.placeholder = 'strata';
    name.setAttribute('aria-label', 'Name');
    name.addEventListener('input', () => (form.name = name.value));
    const url = el('input');
    url.type = 'url';
    url.spellcheck = false;
    url.value = form.url || '';
    url.placeholder = 'http://127.0.0.1:8080';
    url.setAttribute('aria-label', 'Address');
    url.addEventListener('input', () => (form.url = url.value));
    box.append(field('Name (optional)', name, 'Shown in New chat, for example "Claude Code · strata". Empty: the address.'), field('Address', url, 'A local server (127.0.0.1) or a gateway. AIB does not start it.'));
    let key = null;
    if (adding) {
      key = el('input');
      key.type = 'password';
      key.autocomplete = 'new-password';
      key.spellcheck = false;
      key.placeholder = 'Paste a key';
      key.setAttribute('aria-label', 'Key (optional)');
      key.addEventListener('input', () => (form.key = key.value));
      key.value = form.key || '';
      box.append(field('Key (optional)', key, 'Most local servers need none.'));
    }
    const actions = el('div', null, 'st-beta-row');
    const go = button(
      adding ? 'Add' : 'Save',
      () => {
        const address = (form.url || '').trim();
        if (!address) {
          MS.error = 'Type the server address, for example http://127.0.0.1:8080';
          renderAll();
          return;
        }
        go.disabled = true;
        const fields = { url: address };
        if ((form.name || '').trim() || !adding) fields.name = (form.name || '').trim();
        if (!adding) {
          msUpsert(form.id, fields).then(() => {
            MS.form = null;
            if (!MS.error) checkServer({ id: form.id });
            else renderAll();
          });
          return;
        }
        if ((form.key || '').trim()) fields.key = form.key.trim();
        Promise.resolve()
          .then(() => S.host.post('model-servers/check', { url: address, key: (form.key || '').trim() }))
          .catch(() => null)
          .then((r) => {
            const speaksClaude = !r || !r.reachable || (r.kinds || []).includes('anthropic');
            fields.useWith = speaksClaude ? ['claude'] : [];
            if (r && r.models && r.models.length) fields.model = r.models[0];
            return msSave({ agents: { modelServer: { upsert: fields } } });
          })
          .then(() => {
            if (!MS.error) MS.form = null;
            MS.busy = null;
            return loadServerHealth(true);
          });
      },
      'st-primary',
    );
    actions.append(
      go,
      button(
        'Cancel',
        () => {
          MS.form = null;
          MS.error = '';
          renderAll();
        },
        'st-link',
      ),
    );
    box.append(actions);
    return box;
  }
  function renderModelServers(box) {
    box.append(
      note(
        'A model server is an address an agent talks to: a local model server such as strata, Ollama or LM Studio, or a gateway. It stays on your PC, and any agent that speaks its API can use it. Each agent you switch on below gets its own entry in New chat.',
        'ms-lead',
      ),
    );
    if (MS.error) box.append(note(MS.error, 'bad st-error ms-error'));
    const list = serversList();
    if (S.data && !MS.busy && Date.now() - MS.at > 5000 && list.length) loadServerHealth(false);
    if (!list.length && !(MS.form && !MS.form.id)) box.append(note('No model servers yet.', 'dim ms-none'));
    for (const srv of list) box.append(msRow(srv));
    if (MS.form && !MS.form.id) box.append(msForm(MS.form));
    else
      box.append(
        button(
          'Add a model server',
          () => {
            MS.form = { id: '', name: '', url: '', key: '' };
            MS.error = '';
            renderAll();
          },
          'st-primary ms-add',
        ),
      );
  }

  const RENDER = {
    'agents-list': renderAgentsList,
    'agents-beta': renderAgentsBeta,
    'agents-add': renderAgentsAdd,
    'model-servers': renderModelServers,
    'wsl-linking': (box) =>
      root.AIBWslSettings
        ? root.AIBWslSettings.render(box)
        : box.append(note('This part could not be drawn: wsl-settings-ui.js is missing.', 'bad')),
    'default-agent': renderDefaultAgent,
    'default-picks': renderDefaultPicks,
    'default-projects': renderDefaultProjects,
    'tool-servers': (box) =>
      root.AIBToolServersUI ? root.AIBToolServersUI.render(box, S.host) : box.append(note('This part could not be drawn: toolservers-ui.js is missing.', 'bad')),
    notifications: renderNotifications,
    'devices-access': (box) => renderDevices('access', box),
    'devices-phones': (box) => renderDevices('phones', box),
    'sync-pcs': (box) =>
      root.AIBPcSyncUI ? root.AIBPcSyncUI.render(box, S.host) : box.append(note('This part could not be drawn: pcsync-ui.js is missing.', 'bad')),
    'allow-rules': (box) =>
      root.AllowRulesUI ? root.AllowRulesUI.renderSettings(box, S.host) : box.append(note('This part could not be drawn: allow-rules-ui.js is missing.', 'bad')),
    editors: renderEditors,
    keyboard: renderKeyboard,
    theme: renderTheme,
    'text-size': renderTextSize,
    'default-view': renderDefaultView,
    'auto-reconnect': renderAutoReconnect,
    'swarm-helpers': renderSwarmHelpers,
    'keep-awake': renderKeepAwake,
    'start-at-login': renderStartAtLogin,
    'commit-identity': renderCommitIdentity,
    'server-info': renderServerInfo,
    updates: renderUpdates,
    'repo-cleanup': renderRepoCleanup,
    'server-restart': renderServerRestart,
    'this-computer': renderThisComputer,
  };
  const TITLES = {
    'agents-list': 'Agents',
    'agents-beta': 'Beta agents',
    'agents-add': 'Add an ACP agent',
    'model-servers': 'Model servers',
    'default-agent': 'Default agent',
    'default-picks': 'Default model and mode',
    'default-projects': 'Per project',
    notifications: 'Notifications',
    'devices-access': 'Phone access',
    'devices-phones': 'Phones',
    'sync-pcs': 'Sync between your PCs',
    editors: 'Editors',
    keyboard: 'Keyboard shortcuts',
    theme: 'Theme',
    'text-size': 'Text size',
    'default-view': 'Default chat view',
    'auto-reconnect': 'Reconnect after a restart',
    'swarm-helpers': 'Helper agents',
    'keep-awake': 'Keep the PC awake',
    'start-at-login': 'Start when I sign in',
    'commit-identity': "Name and email for AIB's commits",
    'server-info': 'About AIB',
    updates: 'Updates',
    'repo-cleanup': "Remove AIB's data from my repos",
    'server-restart': 'Restart the web server',
    'this-computer': 'Notifications',
  };

  // ---- This computer (another computer only: remote-auth.js) ---------------------------------------------------------------
  // Notifications on this computer (Web Push through this browser), Install AIB as an app, and the two help lines of the design
  // (a lost computer; browser extensions). Nothing here changes anything on the PC except this device's own subscription.
  function renderThisComputer(cards) {
    const R = root.AIBRemote;
    if (!R) return;
    const box = card('Notifications');
    const push = R.push.state();
    const status = el('p', null, 'st-note');
    status.setAttribute('role', 'status');
    const line = (t) => {
      status.textContent = t;
    };
    const turn = (on) => {
      line(on ? 'Turning notifications on…' : 'Turning notifications off…');
      (on ? R.push.on() : R.push.off()).then(
        () => renderAll(false),
        (e) => {
          // a failure stays on the page, in the note's own place, with the fix in it (push-enable.js has the lines)
          status.classList.add('bad');
          line(e && e.message ? e.message : 'That did not work. Try again.');
        },
      );
    };
    if (!push.supported) line("This browser can't receive push notifications here.");
    else if (!push.allowed) line(pcName() + ' has notifications turned off for this computer. Turn them on there: Settings → Remote control.');
    else if (push.blocked) line("Notifications are blocked for this site. Allow them in the browser's site settings, then try again.");
    else {
      // phase 2: news goes to the device you used in the last 2 minutes (server/attention/presence.ts where())
      line(
        push.on
          ? 'On. Notifications go to the device you used in the last 2 minutes. While you work here, they show on this computer, not on ' +
              pcName() + ' or your phone; while you work on ' + pcName() + ', this computer stays quiet. Away from every device, all of them get it.'
          : 'Off.',
      );
    }
    box.append(status);
    if (push.supported && push.allowed && !push.blocked) {
      box.append(button(push.on ? 'Turn off' : 'Turn on notifications', () => turn(!push.on), push.on ? '' : 'primary'));
    }
    if (push.on && R.push.test) {
      box.append(
        button('Send a test notification', () => {
          status.classList.remove('bad');
          R.push.test().then(
            () => line('Test notification sent from this browser. If you do not see it, check this computer’s notification settings.'),
            (e) => {
              status.classList.add('bad');
              line(e && e.message ? e.message : 'The test notification did not show. Try again.');
            },
          );
        }),
      );
    }
    box.append(
      note(
        'With Edge or Chrome on Windows, notifications arrive while the browser runs (an open window, or running in the background).',
      ),
    );
    const install = card('Install AIB');
    if (R.install.can()) {
      install.append(note('Open AIB in its own window, with its own icon.'));
      install.append(button('Install AIB', () => R.install.run().then(() => renderAll(false)), 'primary'));
    } else install.append(note(R.install.installed() ? 'Installed.' : 'Use your browser’s Install button in the address bar, if it shows one.'));
    const help = card('If this computer is lost');
    help.append(note('Lost a computer? Remove it, then sign the agents out and in again.'));
    help.append(
      note(
        'Removing it in AIB on ' + pcName() + ' (Settings → Remote control) stops AIB access at once, but agent sign-ins it could reach stay valid until you sign out. Away from ' +
          pcName() +
          '? Remove the device in Tailscale’s admin page.',
      ),
    );
    help.append(note('Browser extensions can see AIB pages. Use a browser profile without extensions for AIB.'));
    cards.append(box, install, help);
  }

  // ---- the page --------------------------------------------------------------------------------------------------
  function build() {
    const page = el('section', null, 'st-page');
    page.id = 'settingsPage';
    page.hidden = true;
    page.setAttribute('role', 'dialog');
    page.setAttribute('aria-label', 'Settings');
    page.setAttribute('aria-modal', 'false');
    const nav = el('nav', null, 'st-nav');
    nav.setAttribute('aria-label', 'Settings sections');
    const search = el('input', null, 'st-search');
    search.type = 'search';
    search.placeholder = 'Search settings';
    search.setAttribute('aria-label', 'Search settings');
    search.autocomplete = 'off';
    search.addEventListener('input', () => {
      S.query = search.value;
      renderAll(false);
    });
    const list = el('div', null, 'st-sections');
    nav.append(search, list);
    const body = el('div', null, 'st-main');
    const head = el('header', null, 'st-head');
    const title = el('h2', 'Settings');
    const close = el('button', '×', 'st-close');
    close.type = 'button';
    close.title = 'Close (Esc)';
    close.setAttribute('aria-label', 'Close settings');
    close.addEventListener('click', closePage);
    head.append(title, close);
    const content = el('div', null, 'st-content');
    // The user's own scrolling (wheel, touch, keys, dragging the bar) ends any scroll restore still waiting for the page to grow.
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
      content.addEventListener(type, () => (S.inputAt = (S.inputAt || 0) + 1), { passive: true });
    }
    body.append(head, content);
    // The page is a size container (settings.css): when it is too narrow for the section list beside the settings (a big
    // Interface size in a small window), the list moves above them instead of squeezing them.
    const frame = el('div', null, 'st-frame');
    frame.append(nav, body);
    page.append(frame);
    S.page = page;
    S.nav = list;
    S.content = content;
    S.search = search;
    S.title = title;
    return page;
  }
  function renderNav() {
    const counts = sectionCounts(INDEX, S.query),
      searching = !!S.query.trim(),
      current = shownSection();
    S.nav.replaceChildren(
      ...SECTIONS.filter((s) => sectionShown(s.id)).map((s) => {
        const b = el(
          'button',
          null,
          'st-section' +
            (!searching && current === s.id ? ' active' : '') +
            (searching && !counts[s.id] ? ' empty' : ''),
        );
        b.type = 'button';
        b.append(el('span', s.label));
        if (searching) b.append(el('span', String(counts[s.id]), 'st-count'));
        if (!searching && current === s.id) b.setAttribute('aria-current', 'page');
        b.addEventListener('click', () => {
          S.query = '';
          S.search.value = '';
          S.section = s.id;
          renderAll();
        });
        return b;
      }),
    );
  }
  function renderContent() {
    if (!S.content) return;
    const searching = !!S.query.trim();
    const shown = INDEX.filter((e) => sectionShown(e.section) && (!remote() || REMOTE_ENTRIES.has(e.id)));
    const current = shownSection();
    const entries = searching ? filterIndex(shown, S.query) : shown.filter((e) => e.section === current);
    // another computer: the PC's own sections say where they are changed, in the same place their settings would be
    const elsewhere = remote() && !searching && !REMOTE_SECTIONS.has(current);
    S.title.textContent = searching ? 'Search results' : pageHeading(current);
    const frag = doc().createDocumentFragment();
    if (S.loadError && !S.data) {
      const n = note(
        'Settings could not be loaded: ' + S.loadError + ' The built-in agents are still available.',
        'bad',
      );
      n.setAttribute('role', 'alert');
      frag.append(n);
    }
    if (S.error && !S.form) {
      const n = el('p', S.error, 'st-error');
      n.setAttribute('role', 'alert');
      frag.append(n);
    }
    if (S.data && S.data.warning) frag.append(note(S.data.warning, 'bad'));
    if (elsewhere) frag.append(note('Change this on ' + pcName() + '.', 'st-elsewhere'));
    else if (!entries.length) frag.append(note('No settings match "' + S.query.trim() + '".'));
    S.drawn = entries.map((e) => e.id);
    let lastSection = '';
    for (const e of entries) {
      if (searching && e.section !== lastSection) {
        lastSection = e.section;
        frag.append(el('h4', sectionLabel(e.section), 'st-group'));
      }
      const c = OWN_CARDS.has(e.id) ? el('div', null, 'st-cards') : card(TITLES[e.id] || e.label);
      c.dataset.setting = e.id;
      try {
        RENDER[e.id](c);
      } catch (err) {
        c.append(note('This part could not be drawn: ' + err.message, 'bad'));
      }
      frag.append(c);
    }
    if (S.flash) {
      const f = el('div', S.flash, 'st-flash');
      f.setAttribute('role', 'status');
      frag.append(f);
    }
    // Keep typing places: the agent form's focus survives because it is only redrawn by explicit actions.
    const restoreView = keepView();
    S.content.replaceChildren(frag);
    restoreView();
  }
  // Array.from: a browser's querySelectorAll is a NodeList, which has no find
  const rowOf = (agent) =>
    S.content ? Array.from(S.content.querySelectorAll('.st-agent')).find((r) => r.dataset && r.dataset.agent === agent) || null : null;
  const topOf = (n) => (n && n.getBoundingClientRect ? n.getBoundingClientRect().top : 0);
  // Redrawing the page replaces every node, which drops the scroll position (the page is briefly empty, so the scroll clamps to 0)
  // and the focus (the clicked button is gone). keepView() records both before the redraw; the function it returns puts them back:
  // the same scroll offset, the clicked card at the same place on screen, focus on the button's replacement.
  // A redraw while the page is still settling (cards that fill in a moment later) can leave it too short for the old offset, so the
  // browser clamps the scroll (to 0 if the page was empty). Try again for a second as the page grows, unless the user scrolls meanwhile.
  function keepScroll(c, want) {
    if (!want || (c.scrollTop || 0) >= want - 1) return;
    const token = (S.scrollToken = (S.scrollToken || 0) + 1);
    const started = (S.inputAt = S.inputAt || 0);
    let tries = 0;
    const again = () => {
      if (token !== S.scrollToken || S.inputAt !== started || !S.open || tries++ > 20) return;
      if ((c.scrollTop || 0) < want - 1) c.scrollTop = want;
      if ((c.scrollTop || 0) < want - 1) root.setTimeout(again, 50);
    };
    root.setTimeout(again, 50);
  }
  function keepView() {
    const c = S.content;
    if (!c) return () => {};
    const scroll = c.scrollTop || 0;
    const act = doc().activeElement;
    const inside = act && act !== c && c.contains && c.contains(act);
    const row = inside && act.closest ? act.closest('.st-agent') : null;
    const agent = row && row.dataset ? row.dataset.agent : '';
    const rowTop = row ? topOf(row) : 0;
    const label = inside ? act.textContent : '';
    const cls = inside && act.className;
    return () => {
      c.scrollTop = scroll;
      keepScroll(c, scroll);
      const now = agent ? rowOf(agent) : null;
      if (inside && !c.contains(doc().activeElement)) {
        const here = now || c;
        const buttons = here.querySelectorAll ? Array.from(here.querySelectorAll('button,input,select,textarea,a')) : [];
        const next =
          buttons.find((b) => b.textContent === label && b.className === cls) ||
          buttons.find((b) => b.textContent === label) ||
          (now ? buttons[0] : null);
        if (next && next.focus) {
          try {
            next.focus({ preventScroll: true });
          } catch (e) {
            next.focus();
          }
        }
      }
      // The card itself keeps its on-screen position even when what is above it changed height.
      if (now) {
        const drift = topOf(now) - rowTop;
        if (drift) c.scrollTop = scroll + drift;
      }
    };
  }
  // When a card's terminal panel opens below the card: keep the card's top where it is; scroll only as far as it takes to show
  // the panel's bottom (never past the card's own top).
  function showPanel(agent) {
    const c = S.content,
      row = rowOf(agent),
      entry = betaTerms[agent];
    if (!c || !row || !entry || !entry.node || !c.getBoundingClientRect) return;
    const view = c.getBoundingClientRect();
    const need = entry.node.getBoundingClientRect().bottom - view.bottom;
    const room = topOf(row) - view.top;
    const by = Math.min(need, room);
    if (by > 0) c.scrollTop = (c.scrollTop || 0) + by;
  }
  function renderAll() {
    if (!S.page) return;
    renderNav();
    renderContent();
  }

  function bootstrap() {
    return Promise.resolve()
      .then(() => S.host.get('/api/live/bootstrap'))
      .then(
        (b) => {
          S.boot = b;
        },
        () => {},
      );
  }
  // Settings -> Agents with the "Add an ACP agent" form open (the start page links here).
  function openAddAgent() {
    openPage('agents');
    S.form = formFrom(null);
    S.error = '';
    renderContent();
    focusForm();
  }
  // Why an agent row is stuck, for the start page: 'node' (installs cannot run), 'failed' (the install or sign-in failed), 'missing'
  // (not installed and AIB cannot install it), or '' (still usable: an Install or Sign in button works, or a job is running).
  function trouble(a) {
    if (installBlock(a)) return 'node';
    const job = installOf(a),
      sign = signinOf(a);
    if (job && (job.state === 'failed' || job.state === 'refused')) return 'failed';
    if (sign && sign.state === 'failed') return 'failed';
    if (!a.found && !a.installable) return 'missing';
    return '';
  }
  function openPage(section) {
    if (!S.page) return;
    if (section && SECTIONS.some((s) => s.id === section)) {
      S.section = section;
      S.query = '';
      S.search.value = '';
    }
    S.last = doc().activeElement;
    S.open = true;
    S.page.hidden = false;
    doc().body.classList.add('settings-open');
    S.error = '';
    renderAll();
    Promise.all([load(), bootstrap()]).then(() => {
      if (S.open) renderAll();
      return checkSignins(false); // refreshes the Status column once per open
    });
    S.search.focus();
  }
  function closePage() {
    if (!S.page || !S.open) return;
    S.open = false;
    S.page.hidden = true;
    // A sign-in a chat started ends with Settings: the chat's Sign in button is released and says to try again.
    for (const id of Object.keys(betaTerms)) if (betaTerms[id].fromChat) closeTerminal(id);
    doc().body.classList.remove('settings-open');
    S.form = null;
    S.error = '';
    const back = S.last;
    S.last = null;
    if (back && back.focus && doc().contains(back)) {
      try {
        back.focus();
      } catch (e) {
        /* element is gone */
      }
    }
  }
  // Another section of the open page, as its button in the section list does (opens the page when it is closed).
  function goSection(id) {
    if (!S.open || !S.page) return openPage(id);
    if (!sectionShown(id)) return;
    S.query = '';
    S.search.value = '';
    S.section = id;
    renderAll();
  }
  // Open Settings > AIB Linking with the Beta agent's card in view (from a menu that lists the agent as not ready).
  // section/key: another section's card (AIB Linking (WSL): 'wsl', 'wsl:<distro>:<agent>').
  function openAgent(id, section) {
    openPage(section || 'agents');
    const show = () => {
      const row = rowOf(id);
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center' });
      if (row && row.querySelector) {
        const b = row.querySelector('button');
        if (b && b.focus) b.focus({ preventScroll: true });
      }
    };
    show();
    return Promise.resolve(S.data ? S.data : load()).then(() => {
      if (S.open) show();
    });
  }
  const toggleOpen = (section) => (S.open && !section ? closePage() : openPage(section));

  function onKey(event) {
    const key = String(event.key || ''),
      mod = event.ctrlKey || event.metaKey;
    if (mod && !event.shiftKey && !event.altKey && key === ',') {
      event.preventDefault();
      toggleOpen();
      return true;
    }
    if (key === 'Escape' && S.open && !event.defaultPrevented) {
      if (doc().querySelector('dialog[open]')) return false; // the command bar or the sheet is on top: it closes first
      if (S.form) {
        S.form = null;
        S.error = '';
        renderAll();
        event.preventDefault();
        return true;
      }
      event.preventDefault();
      closePage();
      return true;
    }
    return false;
  }

  // host: {get(path), post(name, body), registryChanged()}
  function init(host) {
    S.host = host;
    const mount = doc().querySelector('main') || doc().body;
    mount.append(build());
    doc().addEventListener('keydown', onKey);
    const gear = doc().getElementById('openSettings');
    if (gear) gear.addEventListener('click', () => toggleOpen());
    if (root.AgentChoice && root.AgentChoice.setSink) root.AgentChoice.setSink(remember);
  }

  const api = {
    init,
    load,
    sync,
    open: openPage,
    openAgent,
    close: closePage,
    isOpen: () => S.open,
    onKey,
    remember,
    defaultView,
    DEFAULT_VIEWS,
    renderDefaultView,
    renderNotifications,
    filterIndex,
    sectionCounts,
    checkSignins, // refresh the cached sign-in status (once per Settings open; force for "Check again")
    checkServers, // the model servers' health (New chat asks when it opens; the server keeps an answer 30 s)
    openAddAgent,
    trouble,
    onChange,
    agentList: agents,
    loaded: () => !!S.data,
    recheck: () => load(true), // "Check again": ask the server for a fresh Node.js and agent status, once
    orderAgents,
    installBlockOf: installBlock,
    agentRow, // one agent's row (status, Install / Cancel / Retry); a start page can draw the same row
    renderAgentsBeta,
    makeEnv, // an env for agentRow outside Windows (wsl-settings-ui.js)
    goSection,
    redraw: () => {
      if (S.open) renderAll();
    },
    showing: (id) => S.open && (S.drawn || []).includes(id), // is this entry on the page now (its section, or a search hit)
    windowsHost,
    BETA_NOTE,
    signInBeta, // a chat's Sign in for a Beta agent's terminal sign-in (resolves true on success)
    betaSigninKind: (id) => betaInfo(betaAgents().find((x) => x.id === id)).signin || '',
    togglePatch,
    envRowsFrom,
    envForSave,
    SECTIONS,
    INDEX,
    serverRestartText,
    parseSharedLimit,
    sharedLimitHint,
    saveSharedLimit,
    _state: S,
  };
  root.AgentSettingsUI = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
