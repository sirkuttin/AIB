/**
 * Owner's real night (D2, 2026-12-13): a lead's question did not reach the owner. A helper's chat lives in a worktree folder, and the
 * notification rules hold worktree chats back (no "finished" noise from builders). A helper that is not a subagent (a lead, a listed or
 * opened helper) asks the person like a main chat does: its question (a reply that asks, a needs-you card) notifies, desktop and phone
 * (the Fire), while its "finished" stays quiet. attention-fired.json records for each key whether it was notified or held.
 */
import { assert, assertEquals } from './_assert.ts';
import { AttentionWatcher, type Fire } from '../../app/server/attention/watcher.ts';
import { FIRED_FILE } from '../../app/server/attention/fired.ts';
import { Registry } from '../../app/server/swarm/registry.ts';

type Json = Record<string, unknown>;

function lab() {
  const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-attn-helper-q-' }));
  let clock = Date.parse('2026-12-13T03:00:00Z');
  const chats: Json[] = [];
  const host = {
    liveList: () =>
      Promise.resolve({
        instanceId: 'test',
        connections: chats.map((c) => ({
          provider: 'claude', closed: false, cursor: 3, elicitations: [], queue: { items: [], paused: false },
          breadth: { sessionInfo: { title: 'Chat' } }, projectRoot: c.cwd, ...c,
        })),
      }),
    liveState: (id: string) => Promise.resolve({ id, permissions: [], events: [] }),
    busyConnections: () => Promise.resolve([]),
  };
  const fired: Fire[][] = [];
  const watcher = new AttentionWatcher({
    host: host as never,
    conversations: { public: () => ({ entries: {} }) } as never,
    projectPrefs: { public: () => ({ projects: {} }) } as never,
    viewPrefs: { public: () => ({ prefs: {} }) } as never,
  }, {
    stateDir: dir,
    clock: () => clock,
    settleMs: 1000,
    kinds: (path) => ({ worktree: /[\\/]worktrees[\\/]/.test(path), scratch: false }),
    onFire: (f) => void fired.push(f),
  });
  return {
    dir, chats, fired, watcher,
    tick: (ms: number) => (clock += ms),
    iso: (offsetMs = 0) => new Date(Math.floor((clock + offsetMs) / 1000) * 1000).toISOString().slice(0, 19) + 'Z',
    exact: (offsetMs = 0) => new Date(clock + offsetMs).toISOString(),
    fired_file: () => JSON.parse(Deno.readTextFileSync(`${dir}/${FIRED_FILE}`)) as { fired: Json; how?: Record<string, string> },
    close: () => Deno.removeSync(dir, { recursive: true }),
  };
}

const record = (id: string, live: string, kind: string): never =>
  (<never> {
    id, title: 'Level lead', project: '/code/shop', parent: { live: 'main1', lasting: '' },
    chat: { live, lasting: '', provider: 'claude', model: '', mode: '' },
    brief: { goal: '', owns: [], avoid: [], done_when: '', reply_with: '', test_cmd: '', read_only: false, context_files: [] },
    state: 'merged', notes: [], reports: [], ...(kind ? { kind } : {}),
  });

Deno.test('a lead (helper chat in a worktree folder) that ends on a question notifies; its "finished" and a subagent-less worktree chat stay quiet', async () => {
  const t = lab();
  try {
    await new Registry(t.dir).update('h_lead0001', () => record('h_lead0001', 'lead1', ''));
    t.chats.push(
      { id: 'main1', sessionId: 'sm', cwd: '/code/shop', attention: { state: 'idle', needs: 0, turnEndedAt: null, busySince: null } },
      { id: 'lead1', sessionId: 'sl', cwd: '/code/shop/.aib/worktrees/lead1', attention: { state: 'working', needs: 0, turnEndedAt: null, busySince: t.iso() } },
      // an ordinary worktree chat that is nobody's helper: still held back, as on the page
      { id: 'wt1', sessionId: 'sw', cwd: '/code/shop/.aib/worktrees/other', attention: { state: 'working', needs: 0, turnEndedAt: null, busySince: t.iso() } },
    );
    await t.watcher.poll();
    t.tick(2000);
    // 03:31: the lead's turn ended on a question
    t.chats[1].attention = { state: 'idle', needs: 0, turnEndedAt: t.iso(), busySince: null, asksAt: t.exact(), question: 'Shall I go ahead with plan B?' };
    t.chats[2].attention = { state: 'idle', needs: 0, turnEndedAt: t.iso(), busySince: null, asksAt: t.exact(), question: 'Shall I?' };
    await t.watcher.poll();
    t.tick(2000);
    await t.watcher.poll();
    await t.watcher.poll();
    assertEquals(t.fired.flat().map((f) => [f.kind, f.reason, f.chat]), [['needs', 'asks', 'lead1']], 'the lead notifies once; the plain worktree chat does not');
    // a needs-you card (an approval) of the lead notifies too
    t.tick(1000);
    t.chats[1].attention = { state: 'needs_you', needs: 1, turnEndedAt: t.iso(), busySince: null };
    t.chats[1].permissions = [{ key: 'p1', params: {} }];
    await t.watcher.poll();
    // and its plain "finished" (no question) is held back
    t.chats[1].permissions = [];
    t.tick(5000);
    t.chats[1].attention = { state: 'idle', needs: 0, turnEndedAt: t.iso(), busySince: null };
    await t.watcher.poll();
    t.tick(2000);
    await t.watcher.poll();
    const kinds = t.fired.flat().map((f) => `${f.kind}:${f.reason}:${f.chat}`);
    assert(!kinds.some((k) => k.startsWith('turn:')), `a lead's plain finished turn stays quiet: ${kinds}`);
    // attention-fired records how each ended
    const fired = t.fired_file();
    const how = fired.how ?? {};
    const asks = Object.keys(fired.fired).filter((k) => k.startsWith('asks|claude:sl|'));
    assertEquals(asks.map((k) => how[k]), ['notified'], 'the question: notified');
    const turns = Object.keys(fired.fired).filter((k) => k.startsWith('turn|'));
    assert(turns.length > 0 && turns.every((k) => how[k] === 'held'), `the plain finished turns: held (${JSON.stringify(how)})`);
    await t.watcher.stop();
  } finally {
    t.close();
  }
});
