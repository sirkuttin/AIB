/**
 * One set of notification rules for the page and the server (app/page/notify-rules.js; review break 10). The page reads
 * a chat with its own code (sidebar-ui.js rootOf / pathKey with the folder kinds the server reports, workspace-state.js folder rules,
 * the conversation marks, the project preferences) and asks notify-rules.js flags; the server's AttentionWatcher reads the same
 * stores and asks the same function. For a table of chats both must say the same: may it notify, is it muted, is it held.
 * Real folders on disk (a git worktree whose .git is a file, a Claude scratch folder, a .claude/worktrees folder).
 */
import { assert, assertEquals } from './_assert.ts';
import { APP_ROOT } from '../../app/server/core/app.ts';
import { folderKinds } from '../../app/server/desktop/folders.ts';
import { RULES } from '../../app/server/attention/rules.ts';
import { AttentionWatcher } from '../../app/server/attention/watcher.ts';

type Json = Record<string, unknown>;
const SEP = Deno.build.os === 'windows' ? '\\' : '/';
const g = globalThis as unknown as Json;

/** The page's modules, loaded the way chat.html loads them (classic scripts on the global object). notify-rules.js is already
 * there: the server's rules.ts imported the very file, and the page's scripts find it on the global object as in the browser. */
function loadPage(): { S: Json; W: Json; R: Json } {
  for (const name of ['workspace-state.js', 'sidebar-ui.js']) {
    (0, eval)(Deno.readTextFileSync(APP_ROOT + SEP + 'page' + SEP + name));
  }
  return { S: g.AgentSidebarUI as Json, W: g.AgentWorkspaceState as Json, R: g.AgentNotifyRules as Json };
}

/** The page's reading of one live chat (workspace-ui.js normalize + notifyChats), with the kinds /api/live/folders/kinds gives. */
// deno-lint-ignore no-explicit-any
function pageFlags(page: any, c: Json, marks: Json, prefs: Json): Json {
  const base = String(c.projectRoot || c.cwd || '');
  const kinds = new Map<string, Json>();
  for (const [k, v] of Object.entries(folderKinds([base], true))) if (v.worktree || v.scratch) kinds.set(k, v as unknown as Json);
  page.S.setWorktreeHook((path: string) => {
    const k = kinds.get(path);
    return k && k.worktreeOf ? { of: k.worktreeOf, branch: k.branch || '' } : null;
  });
  const conv = { provider: c.provider, sessionId: c.sessionId, id: c.id, cwd: c.cwd, projectRoot: c.projectRoot, live: c };
  const root = page.S.rootOf(conv);
  const projectKey = page.S.pathKey(root) || 'none';
  const path = page.S.projectOf(conv).path || root;
  if (!kinds.has(path)) {
    for (const [k, v] of Object.entries(folderKinds([path], true))) if (v.worktree || v.scratch) kinds.set(k, v as unknown as Json);
  }
  const k = kinds.get(path) || {};
  const entry = (marks[`${c.provider}:${c.sessionId}`] || {}) as Json;
  return page.R.flags(
    {
      archived: !!entry.archivedAt,
      deleted: !!entry.deletedAt,
      held: !!entry.holdAt,
      projectKey,
      worktree: !!k.worktree || page.W.isWorktreePath(path),
      scratch: !!k.scratch || page.W.isScratchPath(path),
    },
    prefs,
  );
}

Deno.test('notification rules: the page and the server read the same chats the same way (one shared module)', () => {
  const page = loadPage();
  assertEquals(page.R === (RULES as unknown as Json), true, 'the server uses the very module the page loads');
  const source = Deno.readTextFileSync(APP_ROOT + SEP + 'page' + SEP + 'notify-rules.js');
  assertEquals(source.includes('root.AgentNotifyRules = api;'), true);
  const root = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-rules-' }));
  try {
    const repo = `${root}${SEP}Repo`;
    const claudeWt = `${repo}${SEP}.claude${SEP}worktrees${SEP}feature`;
    const linked = `${root}${SEP}linked-wt`;
    const scratch = `${root}${SEP}scratch-1234`;
    const other = `${root}${SEP}Other`;
    const muted = `${root}${SEP}Quiet`;
    const hidden = `${root}${SEP}Hidden`;
    for (const d of [repo, claudeWt, linked, scratch, other, muted, hidden]) Deno.mkdirSync(d, { recursive: true });
    Deno.mkdirSync(`${repo}${SEP}.git${SEP}worktrees${SEP}linked-wt`, { recursive: true });
    // a git worktree folder elsewhere: its .git is a FILE pointing into <repo>/.git/worktrees/<name>
    Deno.writeTextFileSync(`${linked}${SEP}.git`, `gitdir: ${repo}${SEP}.git${SEP}worktrees${SEP}linked-wt\n`);
    const key = (p: string) => RULES.pathKey(p);
    const prefs = {
      projects: {
        [key(muted)]: { name: '', color: '', hidden: false, muted: true },
        [key(hidden)]: { name: '', color: '', hidden: true },
      },
    };
    const marks: Json = {
      'claude:archived': { archivedAt: 5 },
      'claude:deleted': { deletedAt: 5 },
      'claude:held': { holdAt: 5 },
    };
    const chat = (sessionId: string, cwd: string, projectRoot?: string): Json => ({
      id: 'c-' + sessionId,
      provider: 'claude',
      sessionId,
      cwd,
      projectRoot: projectRoot ?? cwd,
    });
    const chats = [
      chat('plain', other),
      chat('archived', other),
      chat('deleted', other),
      chat('held', other),
      chat('muted', muted),
      chat('hidden', hidden),
      chat('scratch', scratch),
      chat('claude-wt', claudeWt), // a .claude/worktrees chat: filed under its repository, as on the page
      chat('linked-wt', linked),
      chat('sub-folder', `${other}${SEP}src`, other),
      chat('windows-case', other.toUpperCase()),
    ];
    const watcher = new AttentionWatcher(
      {
        host: {} as never,
        conversations: { public: () => ({ entries: marks }) } as never,
        projectPrefs: { public: () => prefs } as never,
        viewPrefs: { public: () => ({ prefs: {} }) } as never,
      },
      { stateDir: null, onFire: () => {} },
    );
    const rows: [string, Json, Json][] = [];
    for (const c of chats) {
      const server = RULES.flags(watcher.facts(c, marks), prefs) as unknown as Json;
      rows.push([String(c.sessionId), pageFlags(page, c, marks, prefs), server]);
    }
    for (const [name, mine, theirs] of rows) assertEquals(theirs, mine, name);
    // and the answers themselves (what the rules say, not only that both sides agree)
    const by = Object.fromEntries(rows.map(([n, , s]) => [n, s]));
    const may = (n: string) => RULES.notifies('needs', by[n] as never);
    const finished = (n: string) => RULES.notifies('turn', by[n] as never);
    assertEquals(
      ['plain', 'archived', 'deleted', 'held', 'muted', 'hidden', 'scratch', 'sub-folder'].map((n) => [n, may(n), finished(n)]),
      [
        ['plain', true, true],
        ['archived', false, false],
        ['deleted', false, false],
        ['held', true, false], // a parked chat: its question still notifies, "finished" does not
        ['muted', false, false],
        ['hidden', false, false],
        ['scratch', false, false],
        ['sub-folder', true, true],
      ],
    );
    // A worktree folder whose repository AIB cannot name (an unknown .git/worktrees target) is not a project: no notification.
    assertEquals((by['linked-wt'] as Json).eligible, (pageFlags(page, chats[8], marks, prefs) as Json).eligible);
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test('notification rules: the desktop app choices, the 60 s groups and the push text', () => {
  const app = RULES.appPrefs(undefined);
  assertEquals(app, { desktop: true, sound: 'needs', notifyFor: 'both' }, 'the app starts on, Needs you + Finished');
  assertEquals([RULES.desktopWants('needs', app), RULES.desktopWants('turn', app)], [true, true]);
  const saved = RULES.appPrefs(JSON.stringify({ desktop: true, sound: 'needs', notifyFor: 'needs' }));
  assertEquals(RULES.desktopWants('turn', saved), false, 'a saved "Needs you only" keeps Finished off');
  const both = RULES.appPrefs(JSON.stringify({ notifyFor: 'both' }));
  assertEquals([RULES.desktopWants('needs', both), RULES.desktopWants('turn', both)], [true, true]);
  assertEquals(RULES.desktopWants('needs', RULES.appPrefs('{"desktop":false}')), false);
  assertEquals(RULES.appPrefs('not json').notifyFor, 'both');

  let g1 = RULES.addToGroup(null, [{ key: 'claude:a', title: 'Blog', kind: 'needs', chat: 'c1' }], 1000).group;
  assertEquals(RULES.describe(g1), {
    tag: 'studio-attention',
    title: 'Blog',
    body: 'Needs your approval',
    target: { type: 'inbox', key: 'claude:a' },
    silent: false,
  });
  assertEquals(RULES.pushText(g1), {
    title: 'A chat needs you',
    body: 'Blog',
    tag: 'aib-attention',
    chat: 'c1',
    sheet: true,
    silent: false,
  });
  g1 = RULES.addToGroup(g1, [{ key: 'claude:b', title: 'Shop', kind: 'turn', chat: 'c2' }], 30_000).group;
  assertEquals(RULES.describe(g1).title, '1 needs you \u00b7 1 to review');
  assertEquals(RULES.describe(g1).silent, false);
  assertEquals(RULES.pushText(g1), {
    title: '2 chats are waiting for you',
    body: 'Blog\nShop',
    tag: 'aib-attention',
    chat: 'c1',
    sheet: true,
    silent: false,
  });
  const later = RULES.addToGroup(g1, [{ key: 'claude:c', title: 'Docs', kind: 'turn', chat: 'c3' }], 30_000 + 61_000).group;
  assertEquals(
    RULES.pushText(later),
    { title: 'Chat finished', body: 'Docs', tag: 'aib-attention', chat: 'c3', sheet: false, silent: true },
    'a new group after 60 s',
  );
});

Deno.test('notification rules: where news goes by where the owner is looking (route, one table for the page file and the server)', () => {
  const r = (kind: 'needs' | 'turn', chat: string, pcFocused: boolean, pcActive: boolean, phones: (string | null)[]) => {
    const o = RULES.route(kind, chat, { pcFocused, pcActive, phones });
    return [o.desktop, o.push, o.banner, o.read].map((b) => (b ? 1 : 0)).join('');
  };
  // desktop push banner read
  assertEquals(r('turn', 'x', false, false, []), '1100', 'nobody looking: as before');
  assertEquals(r('needs', 'x', false, false, []), '1100');
  assertEquals(r('turn', 'x', false, false, ['x']), '0011', 'phone shows x: nothing, marked read');
  assertEquals(r('needs', 'x', false, false, ['x']), '0010', 'phone shows x: its sheet is right there');
  assertEquals(r('needs', 'x', false, false, [null]), '1010', 'phone on home: banner, no push; the PC follows its own rules');
  assertEquals(r('turn', 'x', false, false, ['y']), '1010', 'phone on another chat: banner, no push');
  assertEquals(r('needs', 'x', true, false, []), '0100', 'PC focused, idle: no desktop, still a push');
  assertEquals(r('needs', 'x', true, true, []), '0000', 'working at the PC: neither');
  assertEquals(r('turn', 'x', true, true, ['y', 'x']), '0011', 'two phones, one shows x');
  // the page loads the same file: the same answers from the page's global
  const page = (globalThis as unknown as { AgentNotifyRules: typeof RULES }).AgentNotifyRules;
  const view = { pcFocused: false, pcActive: false, phones: ['x'] };
  assertEquals(page.route('turn', 'x', view), RULES.route('turn', 'x', view));
});

Deno.test('notification rules: grouped toasts name the kinds, Finished alone is silent (phase 1b)', () => {
  let g = RULES.addToGroup(null, [{ key: 'k:a', title: 'A', kind: 'needs', reason: 'question' }], 0).group;
  assertEquals(RULES.describe(g).body, 'Has a question for you');
  g = RULES.addToGroup(g, [{ key: 'k:b', title: 'B', kind: 'needs', reason: 'approval' }], 1000).group;
  g = RULES.addToGroup(g, [{ key: 'k:c', title: 'C', kind: 'turn', reason: 'finished' }], 2000).group;
  g = RULES.addToGroup(g, [{ key: 'k:d', title: 'D', kind: 'needs', reason: 'failed' }], 3000).group;
  const d = RULES.describe(g);
  assertEquals(d.title, '2 need you \u00b7 1 failed \u00b7 1 to review', 'finished and blocked are never one "waiting" count');
  assertEquals(d.silent, false);
  // a finish of a chat already listed as needing you does not hide its reason
  g = RULES.addToGroup(g, [{ key: 'k:a', title: 'A', kind: 'turn', reason: 'finished' }], 4000).group;
  assertEquals(g.entries[0], { key: 'k:a', title: 'A', kind: 'needs', reason: 'question' });
  // Finished only: silent on the desktop and on the phone
  const f = RULES.addToGroup(null, [{ key: 'k:x', title: 'X', kind: 'turn', reason: 'finished' }, { key: 'k:y', title: 'Y', kind: 'turn' }], 0)
    .group;
  assertEquals([RULES.describe(f).title, RULES.describe(f).silent, RULES.pushText(f).silent], ['2 to review', true, true]);
  assertEquals(RULES.describe({ startedAt: 0, entries: [f.entries[0]], sounded: null }).body, 'To review');
  // an older caller with no reason: approval for needs, finished for a turn
  assertEquals([RULES.reasonFor({ kind: 'needs' }), RULES.reasonFor({ kind: 'turn' })], ['approval', 'finished']);
});

Deno.test('notification rules: one desktop notification says "<project> · <the request>" within 63 / 255 (inbox v3)', () => {
  const g = RULES.addToGroup(
    null,
    [{ key: 'claude:a', title: 'Checkout', kind: 'needs', reason: 'approval', chat: 'c1', project: 'shopfront', what: 'Run npm install stripe@18.0.0' }],
    0,
  ).group;
  const d = RULES.describe(g);
  assertEquals([d.title, d.body], ['Checkout', 'shopfront · Run npm install stripe@18.0.0']);
  assertEquals(d.target, { type: 'inbox', key: 'claude:a' }, 'a click opens the inbox on that request; the chat on screen stays');
  // the phone push never carries the request or the project
  assertEquals(RULES.pushText(g).body, 'Checkout');
  // cut to the Windows balloon limits
  const long = RULES.describe(
    RULES.addToGroup(null, [{ key: 'k', title: 'T'.repeat(100), kind: 'needs', project: 'p', what: 'x'.repeat(400) }], 0).group,
  );
  assertEquals([Array.from(long.title).length, Array.from(long.body).length], [RULES.MAX_TITLE, RULES.MAX_BODY]);
  assert(long.body.endsWith('…') && long.title.endsWith('…'));
  // no request words: the reason line; To review replaces "Finished"
  const turn = RULES.describe(RULES.addToGroup(null, [{ key: 'k', title: 'T', kind: 'turn', project: 'blog' }], 0).group);
  assertEquals(turn.body, 'blog · ' + RULES.TO_REVIEW);
  assertEquals(RULES.TO_REVIEW, 'To review');
  // grouped wording stays
  const two = RULES.addToGroup(g, [{ key: 'k2', title: 'B', kind: 'needs', reason: 'failed', project: 'blog' }], 10).group;
  // the group's click carries the chat that needs your answer (not the failed one), so it opens in the window that owns it
  assertEquals([RULES.describe(two).title, RULES.describe(two).target], ['1 needs you · 1 failed', { type: 'inbox', key: 'claude:a' }]);
  assertEquals(RULES.describe(two).body, 'Checkout: Needs your approval\nB');
});

Deno.test('notification rules: risky commands (push, force push, delete) are never one tap', () => {
  for (const c of ['git push origin main', 'Run git push --force origin fix', 'rm -rf _site', 'git branch -D old', 'Remove-Item -Recurse x', 'del /q a.txt', 'git reset --hard HEAD~1']) {
    assertEquals(RULES.isRisky(c), true, c);
  }
  for (const c of ['npm install stripe', 'git status', 'Edit src/cart.ts', 'git log --format=%H', 'npm run format', '']) {
    assertEquals(RULES.isRisky(c), false, c);
  }
});
