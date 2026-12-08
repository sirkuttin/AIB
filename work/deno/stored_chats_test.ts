/**
 * Chats ended in AIB stay listed (owner report 2026-12-07: the OpenCode chat "API Credits" vanished after "End this chat's session").
 * The page lists saved chats from Claude Code / OMP transcripts only; every other agent's closed chat has only AIB's own record: its
 * history store. The list (/api/sessions) now adds those, from the stores' small index data, for every agent and for WSL projects:
 *
 *   - an ended OpenCode chat (shaped like the real one: no folder in its events, the folder only in a tool path) is listed with its
 *     first words as title, in its project, and its history reads from the store (/api/live/stored)
 *   - Codex / Gemini chats (the folder in the store's meta), and a WSL project's chat
 *   - a chat the transcripts already list is not listed twice; a deleted one is hidden; a chat of a folder that is not a project is hidden
 *   - reopening goes on in the same session id, store and chat id (the same connect Continue sends)
 *
 * Temp folders only.
 */
import { assert, assertEquals } from './_assert.ts';
import { Fixture, SEP, TEST_OPTIONS, until } from './_host_fixture.ts';
import { HistoryStore } from '../../app/server/history/store.ts';
import { inferFolder, resetStoredIndex, storedSessions, storedTail } from '../../app/server/history/stored_chats.ts';
import { projectKey } from '../../app/server/desktop/project_delete.ts';

type Json = Record<string, unknown>;

interface Seed {
  chat: string;
  provider: string;
  session: string;
  said: string;
  /** The folder the store keeps (stores written by this version); none: an older store. */
  cwd?: string;
  /** An older store names its folder only in what the agent did. */
  toolPath?: string;
  at: number;
}

/** One closed chat's store, as AIB leaves it. */
function seed(historyDir: string, s: Seed): void {
  Deno.mkdirSync(historyDir, { recursive: true });
  const { store } = HistoryStore.open(historyDir, s.chat, { mainSession: s.session, ...(s.cwd ? { cwd: s.cwd, projectRoot: s.cwd } : {}) });
  try {
    store.claim(1);
    const events: { seq: number; kind: string; time: number; data: unknown }[] = [
      { seq: 2, kind: 'connected', time: s.at, data: { sessionId: s.session, provider: s.provider } },
      { seq: 4, kind: 'user', time: s.at + 1, data: { text: s.said, attachments: [], sessionId: s.session } },
      {
        seq: 5,
        kind: 'update',
        time: s.at + 2,
        data: { sessionId: s.session, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer to: ${s.said}` } } },
      },
      ...(s.toolPath
        ? [{
          seq: 6,
          kind: 'artifact',
          time: s.at + 3,
          data: { type: 'artifact', artifact: { id: 'a1', title: 'plan', sourcePath: s.toolPath, conversationId: `${s.provider}:${s.session}` } },
        }]
        : []),
      { seq: 8, kind: 'turn_end', time: s.at + 4, data: { stopReason: 'end_turn' } },
      { seq: 9, kind: 'disconnected', time: s.at + 5, data: { message: 'Agent connection closed' } },
    ];
    store.append(events);
  } finally {
    store.close();
  }
}

const hex = (n: number) => n.toString(16).padStart(32, '0');

function lab() {
  const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-stored-chats-' }));
  const history = dir + SEP + 'history';
  const repo = dir + SEP + 'commercial-break-launcher';
  Deno.mkdirSync(repo + SEP + 'docs', { recursive: true });
  resetStoredIndex();
  return { dir, history, repo, [Symbol.dispose]: () => Deno.removeSync(dir, { recursive: true }) };
}

const nobody = () => false;

Deno.test({
  name: 'closed chats: an ended OpenCode chat (copy-shaped: folder only in a tool path) stays listed with its title and its history',
  ...TEST_OPTIONS,
  fn() {
    using l = lab();
    const session = 'ses_dc67778c3ffeItZWE8hUQX78ZO';
    seed(l.history, {
      chat: 'e9da0fc7fea24317b039486de9fc87f6',
      provider: 'opencode',
      session,
      said: 'Continuing from a Claude Code conversation: Commercial Break Launcher. what is up next?',
      toolPath: l.repo + SEP + 'docs' + SEP + 'plan.md',
      at: 1796261578,
    });
    const listed = storedSessions(l.history, { roots: [l.repo], deleted: nobody, known: new Set() });
    assertEquals(listed.length, 1);
    const [item] = listed;
    assertEquals([item.provider, item.id, item.cwd, item.hasMessages], ['opencode', session, l.repo, true]);
    assert(String(item.title).startsWith('Continuing from a Claude Code conversation'), String(item.title));
    assertEquals(item.key, `store:opencode:${session}`);
    // its history reads from the store
    const tail = storedTail(l.history, 'opencode', session)!;
    assertEquals(tail.events.map((e) => e.kind), ['connected', 'user', 'update', 'artifact', 'turn_end', 'disconnected']);
    assertEquals(tail.more, false);
    // no project it could be filed under: not listed (never guessed)
    assertEquals(storedSessions(l.history, { roots: [l.dir + SEP + 'other'], deleted: nobody, known: new Set() }), []);
  },
});

Deno.test({
  name: 'closed chats: Codex and Gemini chats (folder kept in the store) and a WSL project chat are listed too; marks and transcripts decide',
  ...TEST_OPTIONS,
  fn() {
    using l = lab();
    const wsl = 'wsl://ubuntu/home/kirk/REPOS/proj';
    seed(l.history, { chat: hex(1), provider: 'codex', session: '01a2-codex', said: 'fix the codex thing', cwd: l.repo, at: 1000 });
    seed(l.history, { chat: hex(2), provider: 'gemini', session: 'gem-1', said: 'ask gemini', cwd: l.repo, at: 2000 });
    seed(l.history, { chat: hex(3), provider: 'opencode', session: 'ses_wsl', said: 'wsl chat', cwd: wsl, at: 3000 });
    seed(l.history, { chat: hex(4), provider: 'opencode', session: 'ses_wsl_old', said: 'older wsl chat', toolPath: '/home/kirk/REPOS/proj/docs/plan.md', at: 3500 });
    seed(l.history, { chat: hex(5), provider: 'qwen', session: 'qw-1', said: 'to delete', cwd: l.repo, at: 4000 });
    seed(l.history, { chat: hex(6), provider: 'claude', session: 'has-transcript', said: 'claude with transcript', cwd: l.repo, at: 5000 });
    const all = storedSessions(l.history, {
      roots: [l.repo, wsl],
      deleted: (p, s) => `${p}:${s}` === 'qwen:qw-1',
      known: new Set(['claude:has-transcript']),
    });
    const byId = Object.fromEntries(all.map((s) => [`${s.provider}:${s.id}`, s]));
    assertEquals(Object.keys(byId).sort(), ['codex:01a2-codex', 'gemini:gem-1', 'opencode:ses_wsl', 'opencode:ses_wsl_old']);
    assertEquals(byId['opencode:ses_wsl'].cwd, wsl);
    assertEquals(byId['opencode:ses_wsl_old'].cwd, wsl, 'an older WSL store: its Linux paths place it in the WSL project');
    assertEquals(inferFolder(['/home/kirk/REPOS/proj/a.txt'], [l.repo, wsl]), wsl);
  },
});

Deno.test({
  name: 'closed chats: the app lists them in /api/sessions, hides a deleted one, and serves the history of a closed chat',
  ...TEST_OPTIONS,
  async fn() {
    await using fx = new Fixture();
    const history = fx.state + SEP + 'history';
    const session = 'ses_dc67778c3ffeItZWE8hUQX78ZO';
    const folder = fx.workspace;
    seed(history, { chat: hex(10), provider: 'opencode', session, said: 'API credits question', toolPath: folder + SEP + 'plan.md', at: 1796261578 });
    seed(history, { chat: hex(11), provider: 'codex', session: 'cx-1', said: 'codex question', cwd: folder, at: 1796261600 });
    seed(history, { chat: hex(12), provider: 'gemini', session: 'gm-1', said: 'elsewhere', cwd: fx.root + SEP + 'not-a-project', at: 1796261700 });
    const web = await fx.startWeb(['--in-process', '--no-auto-reconnect', '--no-owner-announcements']);
    try {
      const [status, listed] = await web.get('/api/sessions');
      assertEquals(status, 200);
      const rows = (listed.sessions as Json[]).filter((s) => s.source === 'aib');
      assertEquals(rows.map((s) => `${s.provider}:${s.id}`).sort(), [`codex:cx-1`, `opencode:${session}`]);
      assert(rows.every((s) => projectKey(String(s.cwd)) === projectKey(folder)));
      const [hs, stored] = await web.get(`/api/live/stored?provider=opencode&id=${session}`);
      assertEquals(hs, 200);
      assertEquals((stored.events as Json[]).map((e) => e.kind).slice(0, 2), ['connected', 'user']);
      assertEquals((await web.get('/api/live/stored?provider=opencode&id=nope'))[0], 404);
      // deleting it hides it
      const [ds] = await web.post('conversation-state', { action: 'delete', provider: 'codex', sessionId: 'cx-1', cwd: folder });
      assertEquals(ds, 200);
      const after = await until(async () => {
        const [, l] = await web.get('/api/sessions');
        const ids = (l.sessions as Json[]).filter((s) => s.source === 'aib').map((s) => `${s.provider}:${s.id}`);
        return ids.includes('codex:cx-1') ? null : ids;
      }, 'the deleted chat is hidden', 10);
      assertEquals(after, [`opencode:${session}`]);
    } finally {
      await web.kill();
    }
  },
});
