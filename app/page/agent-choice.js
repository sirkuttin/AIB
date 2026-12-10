(function (root) {
  'use strict';
  // Pure logic for the Agent chip: which agents exist, which one a new chat starts with, which folder it starts in,
  // and the editable hand-off text used when a conversation is continued in the other agent. No DOM, no network.
  // The built-ins are always known (the page works before the server list arrives, and when it cannot be read).
  const BUILTINS = [
    { id: 'claude', name: 'Claude Code', letter: 'C', builtin: true, enabled: true },
    { id: 'codex', name: 'Codex', letter: 'X', builtin: true, enabled: true },
  ];
  const ID_RE = /^(?:custom-|(?:claude|codex|maki|qwen)@)[a-z0-9]+(?:-[a-z0-9]+)*$/; // user-added agents and model servers (<agent>@<slug>)
  // The Beta agents (server/agents/beta_catalog.ts): known to AIB, untested by us, off until turned on in Settings. They are listed after
  // the tested agents (and the ones you added), under a "Beta" group label in the agent menus.
  const BETA_IDS = ['copilot', 'opencode', 'gemini', 'qwen', 'cursor', 'goose', 'vibe', 'cline', 'kimi', 'kilo', 'maki', 'antigravity'];
  const BETA_GROUP = 'Beta, limited'; // the Beta agents the server marks tier "limited" (server/agents/tiers.ts)
  const LIMITED_LABEL = 'Beta, limited';
  const SERVER_GROUP = 'Model servers'; // entries built from a model server (Settings > Model servers)
  const isBeta = (id) => BETA_IDS.includes(id);
  // AGENTS: the agents a new chat can use (enabled ones). ALL: every agent AIB knows, including ones turned off in Settings,
  // so existing chats still show the right name. Both are updated IN PLACE by setRegistry, so other modules can hold them.
  const AGENTS = BUILTINS.map((a) => Object.assign({}, a));
  const ALL = BUILTINS.map((a) => Object.assign({}, a));
  // Beta agents that cannot start a chat yet (not installed, turned off, needs sign-in): shown greyed with the reason, never pickable.
  const UNAVAILABLE = [];

  // The Status column says "Needs sign-in": not offered for new chats. "Not checked" (and no status at all) stays offered.
  const needsSignIn = (row) => !!row.signin && row.signin.state === 'signin';

  // The tier fields of a server row (server/agents/tiers.ts writes the words: ONE source of truth, never written here). A row without
  // them (an older server, a test) is full for the built-ins and limited for every other agent.
  function tierOfRow(row, builtin) {
    const limited = row.tier === 'limited' || (row.tier !== 'full' && !builtin && row.modelServer !== true);
    return limited
      ? { tier: 'limited', tierLabel: LIMITED_LABEL, tierLimits: typeof row.tierLimits === 'string' && row.tierLimits ? row.tierLimits : LIMITED_LABEL + '.' }
      : { tier: 'full', tierLabel: '', tierLimits: '' };
  }
  // Merge the server's agent list ([{id, name, builtin, enabled, ...}]) over the built-ins. Pure.
  // Built-ins are never dropped (a list that omits them still shows them, on); unknown or malformed rows are skipped.
  function mergeRegistry(serverAgents) {
    const all = BUILTINS.map((a) => Object.assign({}, a));
    const beta = [],
      servers = [],
      unavailable = [];
    for (const row of Array.isArray(serverAgents) ? serverAgents : []) {
      if (!row || typeof row.id !== 'string') continue;
      const at = all.findIndex((a) => a.id === row.id);
      if (row.beta === true && isBeta(row.id)) {
        if (beta.some((a) => a.id === row.id)) continue;
        const name =
          String(row.name == null ? '' : row.name)
            .trim()
            .slice(0, 40) || row.id;
        const tf = tierOfRow(row, false);
        beta.push({
          ...tf,
          id: row.id,
          name,
          letter: String(row.letter || name.charAt(0) || '?')
            .charAt(0)
            .toUpperCase(),
          builtin: false,
          beta: true,
          group: tf.tier === 'limited' ? BETA_GROUP : '', // a full-tier agent (Gemini, OpenCode) is listed with the tested ones
          // Ready (found, signed in) is offered unless the person turned it Off; the server sends enabled false for that and for an
          // agent that is not installed.
          enabled: row.enabled !== false && row.found !== false && !needsSignIn(row),
        });
        if (!beta[beta.length - 1].enabled)
          unavailable.push({
            id: row.id,
            name: beta[beta.length - 1].name,
            group: beta[beta.length - 1].group,
            tier: tf.tier,
            tierLimits: tf.tierLimits,
            found: row.found !== false,
            reason: row.found === false ? 'Not installed' : needsSignIn(row) && row.enabled !== false ? 'Needs sign-in' : row.enabled === false ? 'Turned off in Settings' : 'Needs sign-in',
          });
        continue;
      }
      if (at >= 0) {
        if (all[at].builtin) Object.assign(all[at], tierOfRow(row, true));
        if (all[at].builtin) all[at].enabled = row.enabled !== false && row.found !== false && !needsSignIn(row); // not installed or needs sign-in: listed in Settings, not offered for new chats
        continue;
      }
      if (!ID_RE.test(row.id) || row.id.length > 48) continue;
      const name =
        String(row.name == null ? '' : row.name)
          .trim()
          .slice(0, 40) || row.id;
      const entry = {
        ...tierOfRow(row, false),
        id: row.id,
        name,
        letter: String(row.letter || name.charAt(0) || '?')
          .charAt(0)
          .toUpperCase(),
        builtin: false,
        enabled: row.enabled !== false && row.found !== false && !needsSignIn(row),
      };
      if (row.modelServer === true) {
        // An entry built from a model server ("Claude Code · strata"): its own group in the menu; a server that does not answer
        // (row.down, "strata is not answering at 127.0.0.1:8080") is listed greyed with that line, never pickable.
        entry.group = SERVER_GROUP;
        entry.server = true;
        if (entry.enabled && typeof row.down === 'string' && row.down) {
          entry.enabled = false;
          unavailable.push({ id: row.id, name, group: SERVER_GROUP, found: true, server: true, reason: row.down });
        }
        servers.push(entry);
        continue;
      }
      all.push(entry);
    }
    all.push(...servers, ...beta); // after the tested agents and the ones you added: model servers, then Beta
    return { all, enabled: all.filter((a) => a.enabled), unavailable };
  }
  // The rows an agent menu lists, with the Beta group label on the Beta agents ({value, name, group}).
  function menuItems(list) {
    return (Array.isArray(list) ? list : []).map((a) => ({
      value: a.id,
      name: a.name,
      group: a.group || '',
      tier: a.tier || 'full',
      limits: a.tierLimits || '',
    }));
  }
  // Menu order: tested agents, then the Model servers group, then Beta.
  const GROUP_RANK = { '': 0, [SERVER_GROUP]: 1, [BETA_GROUP]: 2 };
  // The rows an agent menu lists: the agents a chat can start with, then (Beta group) the ones that cannot yet, disabled, with their reason.
  function menuRows() {
    return menuItems(AGENTS)
      .concat(
        UNAVAILABLE.map((a) => ({ value: a.id, name: a.name, group: a.group || '', tier: a.tier || 'full', limits: a.tierLimits || '', disabled: true, reason: a.reason, server: !!a.server })),
      )
      .map((r, i) => ({ r, i }))
      .sort((x, y) => (GROUP_RANK[x.r.group] || 0) - (GROUP_RANK[y.r.group] || 0) || x.i - y.i)
      .map((x) => x.r);
  }
  // The agent the "Set up in Settings" link opens: an installed one that still needs setting up first, else the first listed.
  const setupTarget = () => {
    const agents = UNAVAILABLE.filter((a) => !a.server); // a server that does not answer is fixed by starting it, not in Settings
    return (agents.find((a) => a.found) || agents[0] || {}).id || '';
  };
  // True when at least one enabled agent in the server's list can start a chat: found, and not "Needs sign-in". "Not checked" is ready.
  // An unreadable or empty list says true, so the first-run start page never shows for a list nobody could read.
  function anyReady(serverAgents) {
    if (!Array.isArray(serverAgents) || !serverAgents.length) return true;
    return serverAgents.some((r) => r && r.enabled !== false && r.found !== false && !needsSignIn(r));
  }
  // Replace the registry contents (in place). If every agent were off, the first built-in stays usable so the New chat form is never empty.
  function setRegistry(serverAgents) {
    const m = mergeRegistry(serverAgents);
    const usable = m.enabled.length ? m.enabled : [m.all[0]];
    ALL.splice(0, ALL.length, ...m.all);
    UNAVAILABLE.splice(0, UNAVAILABLE.length, ...m.unavailable);
    AGENTS.splice(0, AGENTS.length, ...usable);
    return AGENTS;
  }
  const KEY = 'studio-new-chat-agent';
  const PROJECT_KEY = 'studio-new-chat-agent-by-project';
  const OPTIONS_KEY = 'studio-agent-options-v1';
  const MAX_PROJECTS = 200;
  const MAX_HANDOFF = 4000,
    MAX_MESSAGE = 700,
    MAX_MESSAGES = 6;

  // ONE registry (built-ins + the agents added in Settings, read from the server). The New chat dropdown, the Agent chip, the
  // remembered choice and the cached model / mode lists all read it.
  const isAgent = (id) => AGENTS.some((a) => a.id === id);
  // OMP is no longer an AIB agent (owner decision 2026-11-23). Its saved chats stay in the list as read-only history, still named OMP.
  const RETIRED = { omp: 'OMP' };
  const isRetired = (id) => Object.prototype.hasOwnProperty.call(RETIRED, id);
  const RETIRED_NOTE = 'OMP is no longer supported in AIB. This chat is read-only.';
  const info = (id) =>
    ALL.find((a) => a.id === id) || {
      id: String(id || ''),
      name: isRetired(id) ? RETIRED[id] : String(id || 'Agent'),
      letter: String(id || '?')
        .charAt(0)
        .toUpperCase(),
    };
  const nameOf = (id) => info(id).name;
  const other = (id) => (AGENTS.find((a) => a.id !== id) || AGENTS[0]).id; // used by the hand-off: the next enabled agent

  // The agent a new chat starts with: the remembered pick when valid, else the first agent (Claude Code).
  function resolveAgent(stored) {
    return isAgent(stored) ? stored : AGENTS[0].id;
  }

  // ---- defaults for new chats (Settings is the source of truth) ----------------------------------------------------
  // {agent, byAgent: {id: {model, mode}}, projects: {projectKey: {agent, model, mode}}}, loaded from /api/live/settings.
  // `sink` is called when the user starts a chat in a project, so the agent they used there becomes that project's default.
  let defaults = { agent: '', byAgent: {}, projects: {} };
  let sink = null;
  function setDefaults(d) {
    const o = d && typeof d === 'object' ? d : {};
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    defaults = {
      agent: typeof o.agent === 'string' ? o.agent : '',
      byAgent: obj(o.byAgent),
      projects: obj(o.projects),
    };
  }
  const getDefaults = () => defaults;
  const setSink = (fn) => {
    sink = typeof fn === 'function' ? fn : null;
  };
  // The model and mode a new chat starts with for this agent in this project: the project's own default when it names this agent
  // (or no agent), else the agent's global default. "" = leave the agent's own setting alone.
  function defaultPicks(project, agentId) {
    const key = project ? projectKey(project) : '';
    const mine = key ? defaults.projects[key] : null;
    const pick = mine && (!mine.agent || mine.agent === agentId) ? mine : null;
    const glob = defaults.byAgent[agentId] || {};
    const str = (v) => (typeof v === 'string' ? v : '');
    return { model: str(pick && pick.model) || str(glob.model), mode: str(pick && pick.mode) || str(glob.mode) };
  }
  // Codex mode ids renamed by codex-acp 2.6 (server/agents/mode_ids.ts has the same table): a saved old id maps to its same-breadth twin.
  const RENAMED_MODES = {
    auto: 'workspace-write',
    'workspace-write': 'auto',
    'full-access': 'agent-full-access',
    'agent-full-access': 'full-access',
  };
  const renamedMode = (id) => (Object.prototype.hasOwnProperty.call(RENAMED_MODES, id) ? RENAMED_MODES[id] : '');
  // "C:\\Repos\\App\\", "c:/repos/app" -> one key; POSIX paths keep their case. Empty for no folder.
  function projectKey(cwd) {
    const raw = String(cwd == null ? '' : cwd).trim();
    if (!raw) return '';
    const p = raw
      .replace(/^\\\\\?\\/, '')
      .replace(/\\/g, '/')
      .replace(/\/{2,}/g, '/')
      .replace(/\/+$/, '');
    return /^[a-zA-Z]:/.test(p) || raw.indexOf('\\') >= 0 ? 'w:' + p.toLowerCase() : 'p:' + p;
  }
  function readJson(storage, key) {
    try {
      const v = JSON.parse(storage.getItem(key));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) {
      return {};
    }
  }
  // The default agent for this project (Settings), else the global default, else the agent last chosen in this browser
  // (project first), else the first agent.
  function loadChoice(storage, project) {
    try {
      const key = project ? projectKey(project) : '';
      const set = key ? defaults.projects[key] : null;
      if (set && isAgent(set.agent)) return set.agent;
      if (isAgent(defaults.agent)) return defaults.agent;
      const mine = key ? readJson(storage, PROJECT_KEY)[key] : null;
      if (isAgent(mine)) return mine;
      return resolveAgent(storage && storage.getItem(KEY));
    } catch (e) {
      return AGENTS[0].id;
    }
  }
  // Remembers the pick globally and, when a folder is given, for that project.
  function saveChoice(storage, id, project) {
    try {
      if (!storage || !isAgent(id)) return false;
      storage.setItem(KEY, id);
      const key = project ? projectKey(project) : '';
      if (key && sink) {
        try {
          sink(id, key);
        } catch (e) {
          /* Settings could not be updated; the browser memory below still works */
        }
      }
      if (key) {
        const map = readJson(storage, PROJECT_KEY);
        delete map[key];
        map[key] = id;
        const keys = Object.keys(map);
        for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PROJECTS))) delete map[k];
        storage.setItem(PROJECT_KEY, JSON.stringify(map));
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---- model / mode lists an agent reported, cached per agent for the New chat form ------------------------------
  // The form cannot ask an agent for its lists before a session exists, so it shows the lists the agent reported the last
  // time any session of that agent opened. {model: {configId, choices:[{value,name}]}, mode: {kind:"mode"|"config", configId, choices}}.
  const choicesOf = (option) => {
    const out = [];
    for (const item of Array.isArray(option && option.options) ? option.options : []) {
      for (const o of item && Array.isArray(item.options) ? item.options : [item])
        if (o && typeof o.value === 'string' && o.value)
          out.push({ value: o.value, name: String(o.name || o.value).slice(0, 80) });
    }
    return out;
  };
  const selectOf = (settings, test) =>
    (Array.isArray(settings && settings.configOptions) ? settings.configOptions : []).find(
      (o) =>
        o &&
        typeof o.id === 'string' &&
        test(o) &&
        (o.type === 'select' || (o.type === undefined && Array.isArray(o.options))) &&
        choicesOf(o).length,
    );
  function extractOptions(settings) {
    const out = { model: null, mode: null };
    if (!settings || typeof settings !== 'object') return out;
    const model = selectOf(settings, (o) => o.category === 'model' || o.id === 'model');
    if (model) out.model = { configId: model.id, choices: choicesOf(model) };
    const modes =
      settings.modes && Array.isArray(settings.modes.availableModes)
        ? settings.modes.availableModes.filter((m) => m && typeof m.id === 'string')
        : [];
    if (modes.length)
      out.mode = {
        kind: 'mode',
        choices: modes.map((m) => ({ value: m.id, name: String(m.name || m.id).slice(0, 80) })),
      };
    else {
      const mode = selectOf(settings, (o) => o.category === 'mode' || o.id === 'mode');
      if (mode) out.mode = { kind: 'config', configId: mode.id, choices: choicesOf(mode) };
    }
    return out;
  }
  function loadOptions(storage, agentId) {
    try {
      const entry = readJson(storage, OPTIONS_KEY)[agentId];
      const ok = (x) => (x && Array.isArray(x.choices) && x.choices.length ? x : null);
      return entry && typeof entry === 'object'
        ? { model: ok(entry.model), mode: ok(entry.mode) }
        : { model: null, mode: null };
    } catch (e) {
      return { model: null, mode: null };
    }
  }
  // Called whenever a session of this agent reports its settings. Writes only when something changed. true = written.
  function saveOptions(storage, agentId, settings) {
    try {
      if (!storage || !isAgent(agentId)) return false;
      const found = extractOptions(settings);
      if (!found.model && !found.mode) return false;
      const all = readJson(storage, OPTIONS_KEY),
        before = JSON.stringify(all[agentId] || null);
      const merged = Object.assign({}, all[agentId] || {});
      if (found.model) merged.model = found.model;
      if (found.mode) merged.mode = found.mode;
      if (JSON.stringify(merged) === before) return false;
      all[agentId] = merged;
      storage.setItem(OPTIONS_KEY, JSON.stringify(all));
      return true;
    } catch (e) {
      return false;
    }
  }
  // What the dropdown lists: "Default" (leave the agent's own setting alone) first, then the cached choices.
  function pickList(option) {
    return [{ value: '', name: 'Default' }].concat(option && Array.isArray(option.choices) ? option.choices : []);
  }
  // The calls to make right after the session starts and before the first prompt: [{op:"mode", modeId} | {op:"config", configId, value}].
  // A pick that is empty or no longer in the cached list is skipped.
  function applyPlan(options, picks) {
    const o = options || {},
      p = picks || {},
      plan = [];
    const has = (opt, v) => !!(opt && v && opt.choices.some((c) => c.value === v));
    if (has(o.model, p.model)) plan.push({ op: 'config', configId: o.model.configId, value: p.model });
    if (has(o.mode, p.mode))
      plan.push(
        o.mode.kind === 'mode'
          ? { op: 'mode', modeId: p.mode }
          : { op: 'config', configId: o.mode.configId, value: p.mode },
      );
    return plan;
  }

  // The folder a new chat starts in: an explicit one (a hand-off keeps the old chat's folder), a folder typed under
  // "More options" (preferInput), the active project's path, else what is in the folder input, else nothing.
  // projectKey: the project this window shows; with no path known for it the answer is source 'pending', never the input.
  // source tells the UI whether the user still has to type one.
  function resolveFolder(opts) {
    const o = opts || {},
      explicit = typeof o.explicit === 'string' ? o.explicit.trim() : '';
    if (explicit) return { cwd: explicit, source: 'explicit' };
    const typed0 = typeof o.inputValue === 'string' ? o.inputValue.trim() : '';
    if (o.preferInput && typed0) return { cwd: typed0, source: 'input' };
    const project = o.activeProject && typeof o.activeProject.path === 'string' ? o.activeProject.path.trim() : '';
    const projectKey = typeof o.projectKey === 'string' ? o.projectKey.trim() : '';
    if (project) return projectKey ? { cwd: project, source: 'project', project: projectKey } : { cwd: project, source: 'project' };
    // The window belongs to a project whose folder the page does not know yet (just added, the list is still loading): the
    // folder box (a value another window typed, shared through localStorage) is never used for it. The send waits for the path.
    if (projectKey) return { cwd: '', source: 'pending', project: projectKey };
    const typed = typeof o.inputValue === 'string' ? o.inputValue.trim() : '';
    if (typed) return { cwd: typed, source: 'input' };
    return { cwd: '', source: 'none' };
  }

  function squash(s) {
    return String(s == null ? '' : s)
      .replace(/\r/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function clip(s, n) {
    return s.length <= n ? s : s.slice(0, Math.max(0, n - 1)).trimEnd() + '…';
  }

  // Hand-off text: the title plus the last few user / assistant messages, trimmed, capped at MAX_HANDOFF characters.
  // opts: {title, rows:[{role,value}], from, limit}
  function handoffText(opts) {
    const o = opts || {},
      limit = Math.max(200, o.limit || MAX_HANDOFF);
    const rows = (Array.isArray(o.rows) ? o.rows : []).filter(
      (r) => r && (r.role === 'user' || r.role === 'assistant') && squash(r.value),
    );
    const picked = rows
      .slice(-MAX_MESSAGES)
      .map((r) => ({ who: r.role === 'user' ? 'You' : nameOf(o.from), text: clip(squash(r.value), MAX_MESSAGE) }));
    const title = squash(o.title).replace(/\n/g, ' ');
    const head =
      'Continuing from a ' + nameOf(o.from) + ' conversation' + (title ? ': ' + clip(title, 160) : '') + '.\n';
    const tail = '\n\n---\nPlease pick up from here. ';
    if (!picked.length) return head + tail.trimStart();
    const render = (list) => head + 'Recent messages:\n\n' + list.map((m) => m.who + ': ' + m.text).join('\n\n') + tail;
    let list = picked;
    while (list.length > 1 && render(list).length > limit) list = list.slice(1);
    let out = render(list);
    if (out.length > limit) {
      const over = out.length - limit;
      list = [{ who: list[0].who, text: clip(list[0].text, Math.max(20, list[0].text.length - over)) }];
      out = render(list);
    }
    return out.length > limit ? out.slice(0, limit - 1) + '…' : out;
  }

  const api = {
    AGENTS,
    ALL,
    BUILTINS,
    mergeRegistry,
    menuItems,
    menuRows,
    setupTarget,
    UNAVAILABLE,
    BETA_IDS,
    BETA_GROUP,
    LIMITED_LABEL,
    isBeta,
    anyReady,
    setRegistry,
    setDefaults,
    getDefaults,
    setSink,
    defaultPicks,
    renamedMode,
    STORAGE_KEY: KEY,
    MAX_HANDOFF,
    info,
    nameOf,
    other,
    isAgent,
    isRetired,
    RETIRED_NOTE,
    resolveAgent,
    projectKey,
    loadChoice,
    saveChoice,
    extractOptions,
    loadOptions,
    saveOptions,
    pickList,
    applyPlan,
    resolveFolder,
    handoffText,
  };
  // The "Default" row of a model / mode / effort menu: it leaves the agent's own setting alone and names that setting when the
  // agent reported it. A name that already says Default ("Default (recommended)", Claude Code's) is shown as it is, never
  // wrapped again into "Default (Default (recommended))".
  function defaultLabel(list) {
    const hit = list && list.current && Array.isArray(list.choices) && list.choices.find((c) => c.value === list.current);
    const name = hit ? String(hit.name || hit.value || '').trim() : '';
    if (!name) return 'Default';
    return /^default(?![a-z0-9])/i.test(name) ? name : 'Default (' + name + ')';
  }
  api.defaultLabel = defaultLabel;
  root.AgentChoice = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
