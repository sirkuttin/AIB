/**
 * Owner D2 (2026-12-12): at 01:26 the owner's Claude login in WSL expired. Every builder and lead failed one by one, each as its own
 * "failed" row, and nothing told him to sign in. Scenario, headless, with a fake host (no real CLI, no credentials), the real error text
 * (work/fakes/fake_acp.mjs --prompt-auth: "Failed to authenticate: OAuth session expired and could not be refreshed" then
 * "Authentication required"; Claude Code's own 401 `authentication_error` body):
 *   - a lead and three builders (helpers) in WSL Ubuntu all fail for sign-in, within a few looks of each other
 *   - ONE "needs you to sign in" news item goes out (desktop + phone take the one Fire): "Claude Code in WSL Ubuntu is signed out.
 *     Run `claude auth login` in Ubuntu."; no per-chat "failed" news
 *   - the builders are "stopped" with that reason, not "failed"
 *   - a restart announces nothing again
 *   - when a chat of that agent ends a turn again the alert clears; a later outage is news again
 *   - another agent on the same host, and the same agent on Windows, get their own alert; a plain usage-limit failure is not an alert
 *   - Windows: a passing sign-in check clears the alert
 */
import { assert, assertEquals } from './_assert.ts';
import { AttentionWatcher, type Fire } from '../../app/server/attention/watcher.ts';
import { Registry, readHelpers, type Helper } from '../../app/server/swarm/registry.ts';
import { setDistroSource, wslOverview } from '../../app/server/wsl/access.ts';

type Json = Record<string, unknown>;

const FAILED_TEXT = 'Failed to authenticate: OAuth session expired and could not be refreshed Authentication required';
const API_401 = 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please run /login"}}';
const WSL = (name: string) => `wsl://ubuntu/home/me/proj/${name}`;
const TEXT = 'Claude Code in WSL Ubuntu is signed out. Run `claude auth login` in Ubuntu.';

interface Chat {
  id: string;
  provider?: string;
  cwd: string;
  facts: Json;
  auth?: boolean;
}

async function lab(options: { authCheck?: (agent: string, host: string) => Promise<boolean | null> } = {}) {
  setDistroSource(() => Promise.resolve([{ name: 'Ubuntu', version: 2 } as never]));
  await wslOverview();
  const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-signedout-' }));
  const chats: Chat[] = [];
  let clock = Date.parse('2026-12-12T01:26:00Z');
  const host = {
    liveList: () =>
      Promise.resolve({
        instanceId: 'test',
        connections: chats.map((c) => ({
          id: c.id,
          provider: c.provider ?? 'claude',
          sessionId: 's-' + c.id,
          cwd: c.cwd,
          projectRoot: c.cwd,
          closed: false,
          cursor: 3,
          ...(c.auth ? { auth: { methods: [] } } : {}),
          attention: { state: c.auth ? 'needs_you' : 'idle', needs: c.auth ? 1 : 0, turnEndedAt: null, busySince: null, ...c.facts },
          elicitations: [],
          queue: { items: [], paused: false },
          breadth: { sessionInfo: { title: 'Chat ' + c.id } },
        })),
      }),
    liveState: (id: string) => Promise.resolve({ id, permissions: [], events: [] }),
    busyConnections: () => Promise.resolve([]),
  };
  const fired: Fire[][] = [];
  const sources = {
    host: host as never,
    conversations: { public: () => ({ entries: {} }) } as never,
    projectPrefs: { public: () => ({ projects: {} }) } as never,
    viewPrefs: { public: () => ({ prefs: {} }) } as never,
  };
  const make = () =>
    new AttentionWatcher(sources, {
      stateDir: dir,
      clock: () => clock,
      settleMs: 1000,
      kinds: () => ({ worktree: false, scratch: false }),
      onFire: (f) => void fired.push(f),
      ...(options.authCheck ? { authCheck: options.authCheck } : {}),
    });
  const registry = new Registry(dir);
  return {
    dir,
    chats,
    fired,
    make,
    registry,
    tick: (ms: number) => void (clock += ms),
    get now() {
      return clock;
    },
    iso: (offsetMs = 0) => new Date(Math.floor((clock + offsetMs) / 1000) * 1000).toISOString().slice(0, 19) + 'Z',
    flat: () => fired.flat().map((f) => `${f.kind}/${f.reason} ${f.chat}`),
    async helper(id: string, state: string, reason: string, chat: string, cwd: string) {
      await registry.update(id, () =>
        ({
          id,
          title: 'Builder ' + id,
          project: WSL(''),
          parent: { live: 'lead', lasting: 'claude:s-lead' },
          chat: { live: chat, lasting: `claude:s-${chat}`, provider: 'claude', model: '', mode: '' },
          brief: {},
          worktree: { path: cwd, branch: 'studio/' + id, base: 'main', start: '' },
          state,
          reason,
          createdAt: 1,
          endedAt: 2,
          turnEndedAt: '',
          cursor: 0,
          reports: [],
          notes: [],
        }) as unknown as Helper);
    },
    states: () => Object.fromEntries(Object.values(readHelpers(dir)).map((h) => [h.id, `${h.state}: ${h.reason}`])),
    close() {
      setDistroSource(null);
      Deno.removeSync(dir, { recursive: true });
    },
  };
}

Deno.test('D2: the owner\'s login expires in WSL: one sign-in alert, the builders stopped (not failed), clears when it works again', async () => {
  const t = await lab();
  try {
    const w = t.make();
    for (const id of ['lead', 'b1', 'b2', 'b3']) t.chats.push({ id, cwd: WSL(id), facts: {} });
    await t.helper('h1', 'stopped', 'its turn failed', 'b1', WSL('b1'));
    await t.helper('h2', 'failed', 'The brief could not be sent: ' + FAILED_TEXT, 'b2', WSL('b2'));
    await t.helper('h3', 'stopped', 'its turn failed', 'b3', WSL('b3'));
    await w.poll();
    assertEquals(t.flat(), []);
    // 01:26 the login expires: every chat fails within a few seconds, each with the agent's own words
    t.tick(5000);
    t.chats[0].facts = { failedAt: t.iso(), error: FAILED_TEXT };
    await w.poll();
    t.tick(2000);
    t.chats[1].facts = { failedAt: t.iso(), error: API_401 };
    t.chats[2].facts = { failedAt: t.iso(), error: FAILED_TEXT };
    t.tick(3000);
    t.chats[3].facts = { failedAt: t.iso(), error: API_401 };
    for (let i = 0; i < 4; i++) {
      await w.poll();
      t.tick(2000);
    }
    assertEquals(t.fired.flat().length, 1, 'ONE piece of news, not one per chat: ' + t.flat().join(', '));
    const news = t.fired[0][0];
    assertEquals([news.kind, news.reason, news.title], ['needs', 'signin', TEXT]);
    // the builders are stopped with that reason, never failed
    assertEquals(t.states(), { h1: 'stopped: ' + TEXT, h2: 'stopped: ' + TEXT, h3: 'stopped: ' + TEXT });
    // an AIB restart (a new watcher over the same state folder) announces nothing again
    await w.stop();
    const w2 = t.make();
    await w2.poll();
    await w2.poll();
    assertEquals(t.fired.flat().length, 1, 'a restart is quiet');
    // it works again: a chat of that agent + host ends a turn after the failure: the alert clears
    t.tick(60_000);
    t.chats[0].facts = { turnEndedAt: t.iso(), endedHow: 'natural' };
    await w2.poll();
    // a later outage (new failure after the clear) is news again
    t.tick(60_000);
    t.chats[1].facts = { failedAt: t.iso(), error: FAILED_TEXT };
    await w2.poll();
    await w2.poll();
    assertEquals(t.fired.flat().filter((f) => f.reason === 'signin').length, 2, 'a new outage is a new alert');
    assertEquals(t.fired.flat().filter((f) => f.reason === 'signin').map((f) => f.title), [TEXT, TEXT]);
    await w2.stop();
  } finally {
    t.close();
  }
});

Deno.test('D2: other agents and hosts get their own alert; a usage limit is not a sign-in alert; a sign-in card joins the alert', async () => {
  const t = await lab();
  try {
    const w = t.make();
    t.chats.push({ id: 'c1', cwd: WSL('a'), facts: {}, provider: 'claude' });
    t.chats.push({ id: 'c2', cwd: 'C:\\code\\shop', facts: {}, provider: 'claude' });
    t.chats.push({ id: 'c3', cwd: WSL('c'), facts: {}, provider: 'codex' });
    t.chats.push({ id: 'c4', cwd: WSL('d'), facts: {}, provider: 'claude' });
    t.chats.push({ id: 'c5', cwd: WSL('e'), facts: {}, provider: 'claude', auth: true }); // its card is part of c1's alert
    await w.poll();
    t.tick(5000);
    t.chats[0].facts = { failedAt: t.iso(), error: FAILED_TEXT };
    t.chats[1].facts = { failedAt: t.iso(), error: FAILED_TEXT };
    t.chats[2].facts = { failedAt: t.iso(), error: 'Not logged in. Run codex login' };
    t.chats[3].facts = { failedAt: t.iso(), error: 'You have hit your session limit' };
    await w.poll();
    await w.poll();
    const titles = t.fired.flat().map((f) => `${f.reason}: ${f.title}`);
    assertEquals(titles.sort(), [
      'failed: Chat c4', // a usage limit stays its own failed turn
      'signin: Claude Code in WSL Ubuntu is signed out. Run `claude auth login` in Ubuntu.',
      'signin: Claude Code is signed out. Run `claude auth login` in a terminal.',
      'signin: Codex in WSL Ubuntu is signed out. Run `codex login` in Ubuntu.',
    ]);
    await w.stop();
  } finally {
    t.close();
  }
});

Deno.test('D2: on Windows a passing sign-in check clears the alert; one that fails keeps it', async () => {
  let answer: boolean | null = false;
  const asked: string[] = [];
  const t = await lab({ authCheck: (agent, host) => (asked.push(`${agent}@${host}`), Promise.resolve(answer)) });
  try {
    const w = t.make();
    t.chats.push({ id: 'c1', cwd: 'C:\\code\\shop', facts: {} }, { id: 'c2', cwd: 'C:\\code\\shop', facts: {} });
    await w.poll();
    t.tick(5000);
    t.chats[0].facts = { failedAt: t.iso(), error: API_401 };
    await w.poll();
    await w.poll();
    assertEquals(t.fired.flat().length, 1);
    t.tick(61_000);
    await w.poll();
    assertEquals(asked, ['claude@windows', 'claude@windows'], 'the standing alert is checked when it is raised and then once a minute');
    t.tick(61_000);
    answer = true; // the owner signed in
    t.chats[0].facts = {}; // and its chat is dismissed
    await w.poll();
    t.tick(5000);
    t.chats[1].facts = { failedAt: t.iso(), error: API_401 };
    await w.poll();
    await w.poll();
    assert(t.fired.flat().length === 2, 'after the check passed, a new failure is a new alert: ' + t.fired.flat().length);
    await w.stop();
  } finally {
    t.close();
  }
});
