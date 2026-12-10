/**
 * Scenario migration_e2e (design agent-work-lifecycle S5, the one record store). The owner's workflow end to end, through a real
 * AIB (Aib + Swarm over the state folder, real files, nothing stubbed on the store side):
 *   1. AIB updates BEFORE the owner runs the migration script: it keeps reading and writing the four old files, never starts empty,
 *      and says once that the script is to be run (old-files fallback);
 *   2. the script's dry run reports the counts and writes nothing; it refuses while AIB or its keeper run; it refuses on an old file
 *      that cannot be read;
 *   3. the script migrates (backup first), a second run is a no-op;
 *   4. AIB starts on the new store: every helper, lead (jobs[], Undo facts, landing journal, held messages), subagent entry, hand-off,
 *      chat pick and landed verdict is there, finished subagent entries are found in the history, and writes go to work-items.json
 *      (the old files stay as they were);
 *   5. bounds never refuse a write; a fresh install starts on the new store.
 * The state is a copy-shaped fixture of the owner's real files (sizes like his: 1.1 MB, 602 entries); AIB_REAL_STATE_COPY=<a COPY of
 * the real folder> runs the same migration over real data (the lead runs it that way; the real folder is never written).
 */
import { assert, assertEquals } from './_assert.ts';
import { assertInvariants } from './_invariants.ts';
import { makeOwnerShapedState } from './_work_store_fixture.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { Swarm } from '../../app/server/swarm/service.ts';
import { hiddenChats, readHelpers, Registry } from '../../app/server/swarm/registry.ts';
import { readHandoffs, updateHandoffs } from '../../app/server/swarm/handoff.ts';
import { ChatPicks } from '../../app/server/state/chat_picks.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { HISTORY_FILE, MAX_BYTES, MAX_FILES_LISTED, MAX_ITEMS, readSection, storeInfo, storeNotice, StoreUnreadable, WORK_FILE } from '../../app/server/lifecycle/store.ts';
import { migrate } from '../migrate/migrate_work_store.ts';

type Json = Record<string, any>;
const T = { sanitizeResources: false, sanitizeOps: false };

const temp = () => Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-migration-' }));
const exists = (p: string) => {
  try {
    Deno.statSync(p);
    return true;
  } catch {
    return false;
  }
};
const read = (p: string) => Deno.readFileSync(p);
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const OLD = ['swarm-helpers.json', 'swarm-handoffs.json', 'chat-picks.json', 'landed-memo.json'];
const noProcs = () => Promise.resolve([]);
const quiet = (out: string[] = []) => ({ lister: noProcs, now: () => new Date('2026-12-09T20:00:00Z'), say: (l: string) => void out.push(l) });

/** AIB (and its swarm) started over a state folder, the way a start of the app does it. */
async function startApp(state: string): Promise<{ aib: Aib; swarm: Swarm; stop: () => Promise<void> }> {
  const aib = new Aib({ stateDir: state, port: 0 }, { keeper: null });
  aib.ownerProbe = () => null;
  const swarm = new Swarm({ stateDir: state, host: aib, settings: aib.settings });
  return { aib, swarm, stop: async () => { await swarm.stopWatching(); await aib.close().catch(() => {}); } };
}

function cleanup(dir: string) {
  try {
    Deno.removeSync(dir, { recursive: true });
  } catch { /* temp */ }
}

Deno.test('migration_e2e: before the script, AIB keeps the old files (never starts empty), says to run it', T, async () => {
  const dir = temp();
  try {
    const state = pathOf(dir, 'state');
    const { counts, ids } = makeOwnerShapedState(state);
    const before = Object.fromEntries(OLD.map((f) => [f, read(pathOf(state, f))]));
    assert(before['swarm-helpers.json'].length > 800_000, `fixture is the owner's size: ${before['swarm-helpers.json'].length}`);
    const app = await startApp(state);
    try {
      assertEquals(storeInfo(state).mode, 'old');
      assert(storeNotice(state).includes('migrate_work_store.ts'), 'the update says the script is to be run');
      // every helper, lead and subagent is there; the picks and hand-offs too
      assertEquals(app.swarm.registry.all().length, counts.total);
      assertEquals(app.swarm.registry.all().filter((h) => h.listed).length, counts.leads);
      assertEquals(Object.keys(readHandoffs(state)).length, counts.handoffs);
      assertEquals(Object.keys(app.aib.chatPicks.chats).length, counts.picks);
      // and what the app writes goes to the old files (an update that comes first changes nothing about where things live)
      await app.swarm.registry.patch(ids.leads[0], { reason: 'still the old file' });
      updateHandoffs(state, (items) => { items['h_new'] = { id: 'h_new', kind: 'helper', title: 't', to: { live: 'a', lasting: 'claude:b', name: 'n' }, why: 'kept', files: 1, at: 1 }; });
      assert(app.aib.chatPicks.set('claude', 'brand-new-session', { model: 'm1', mode: 'plan' }));
      assert(!exists(pathOf(state, WORK_FILE)), 'no work-items.json is made before the script runs');
      assert(JSON.parse(Deno.readTextFileSync(pathOf(state, 'swarm-helpers.json'))).helpers[ids.leads[0]].reason === 'still the old file');
      assert('h_new' in JSON.parse(Deno.readTextFileSync(pathOf(state, 'swarm-handoffs.json'))).items);
      assert('claude:brand-new-session' in JSON.parse(Deno.readTextFileSync(pathOf(state, 'chat-picks.json'))).chats);
      assertEquals(Object.keys(readHelpers(state)).length, counts.total);
      assertInvariants(state, null);
    } finally {
      await app.stop();
    }
    // an old file that cannot be read is never replaced by an empty one
    Deno.writeTextFileSync(pathOf(state, 'swarm-helpers.json'), '{"version":1,"helpers":{"h_x":');
    const broken = read(pathOf(state, 'swarm-helpers.json'));
    assert(storeInfo(state).problem.includes('swarm-helpers.json'));
    assertEquals(Object.keys(readHelpers(state)).length, 0);
    let refused = false;
    try {
      await new Registry(state).patch('h_x', { reason: 'x' });
    } catch (error) {
      refused = error instanceof StoreUnreadable;
    }
    assert(refused, 'a write over an unreadable registry is refused, not made over');
    assert(same(read(pathOf(state, 'swarm-helpers.json')), broken), 'the unreadable file is untouched');
    const out: string[] = [];
    const r = await migrate({ state, dryRun: false, keepGoing: true }, quiet(out));
    assertEquals(r.code, 1);
    assert(!exists(pathOf(state, WORK_FILE)) && !exists(pathOf(state, 'backups')), 'the script changed nothing: ' + out.join('\n'));
  } finally {
    cleanup(dir);
  }
});

Deno.test('migration_e2e: dry run reports the counts and writes nothing; refuses while AIB runs', T, async () => {
  const dir = temp();
  try {
    const state = pathOf(dir, 'state');
    const { counts } = makeOwnerShapedState(state);
    const listing = () => [...Deno.readDirSync(state)].map((e) => e.name).sort();
    const files = listing();
    const bytes = Object.fromEntries(OLD.map((f) => [f, read(pathOf(state, f))]));
    const out: string[] = [];
    const dry = await migrate({ state, dryRun: true, keepGoing: true }, quiet(out));
    assertEquals(dry.code, 0);
    const rep = dry.report!;
    assertEquals(rep.items.total, counts.total);
    assertEquals(rep.items.subagents, counts.subagents);
    assertEquals(rep.items.helpers, counts.helpers);
    assertEquals(rep.items.leads, counts.leads);
    assertEquals(rep.items.withJobs, counts.withJobs);
    assertEquals(rep.items.jobsInList, counts.jobsInList);
    assertEquals(rep.items.withUndo, counts.withUndo);
    assertEquals(rep.items.landings, counts.landings);
    assertEquals(rep.items.heldMessages, counts.heldMessages);
    assertEquals(rep.handoffs, counts.handoffs);
    assertEquals(rep.picks, counts.picks);
    assertEquals(rep.memo.kept, counts.memo);
    assertEquals(rep.unmapped.length, 0);
    assertEquals(rep.live + rep.history, counts.total);
    assert(rep.history > 300, 'the finished subagent entries go to the history: ' + rep.history);
    assert(rep.live <= MAX_ITEMS && rep.liveBytes <= MAX_BYTES, `bounds: ${rep.live} entries ${rep.liveBytes} bytes`);
    assert(out.join('\n').includes('Dry run: nothing was written.'));
    assertEquals(listing(), files, 'a dry run writes no file (not even the backup)');
    for (const f of OLD) assert(same(read(pathOf(state, f)), bytes[f]));
    // refuses while AIB runs, naming the process
    const said: string[] = [];
    const refused = await migrate({ state, dryRun: false }, {
      lister: () => Promise.resolve([{ pid: 4242, name: 'AIB.exe', exe: 'C:\\x\\AIB.exe', cmd: '', cwd: '' }]),
      now: () => new Date(), say: (l) => void said.push(l),
    });
    assertEquals(refused.code, 1);
    assert(said.join('\n').includes('4242'), said.join('\n'));
    assertEquals(listing(), files, 'a refused run writes nothing');
  } finally {
    cleanup(dir);
  }
});

Deno.test('migration_e2e: migrate, AIB starts with every record intact, second run is a no-op, writes go to the new store', T, async () => {
  const dir = temp();
  try {
    const state = pathOf(dir, 'state');
    const { counts, ids } = makeOwnerShapedState(state);
    const old = Object.fromEntries(OLD.map((f) => [f, read(pathOf(state, f))]));
    const oldHelpers = JSON.parse(Deno.readTextFileSync(pathOf(state, 'swarm-helpers.json'))).helpers as Record<string, Json>;
    const oldPicks = JSON.parse(Deno.readTextFileSync(pathOf(state, 'chat-picks.json'))).chats as Record<string, Json>;
    const out: string[] = [];
    const done = await migrate({ state, dryRun: false, keepGoing: true }, quiet(out));
    assertEquals(done.code, 0, out.join('\n'));
    const text = out.join('\n');
    assert(text.includes('Backup:') && text.includes('compared'), text);
    // the backup is the old files, byte for byte; the old files are left as they were (frozen)
    const backup = [...Deno.readDirSync(pathOf(state, 'backups'))][0].name;
    for (const f of OLD) {
      assert(same(read(pathOf(state, 'backups', backup, f)), old[f]), `backup of ${f}`);
      assert(same(read(pathOf(state, f)), old[f]), `${f} is frozen`);
    }
    const doc = JSON.parse(Deno.readTextFileSync(pathOf(state, WORK_FILE)));
    assertEquals(doc.migratedFrom.length, 64);
    // a second run changes nothing
    const stamp = Deno.statSync(pathOf(state, WORK_FILE)).mtime!.getTime();
    const again: string[] = [];
    assertEquals((await migrate({ state, dryRun: false }, quiet(again))).code, 0);
    assert(again.join('\n').includes('Already migrated'));
    assertEquals(Deno.statSync(pathOf(state, WORK_FILE)).mtime!.getTime(), stamp);
    assertEquals([...Deno.readDirSync(pathOf(state, 'backups'))].length, 1);

    // AIB starts on the new store
    const app = await startApp(state);
    try {
      assertEquals(storeInfo(state).mode, 'new');
      assertEquals(storeNotice(state), '');
      const reg = app.swarm.registry;
      assertEquals(reg.all().length, done.report!.live);
      // every old record resolves (live or in the history) with its facts: helpers, leads, subagents
      for (const [id, o] of Object.entries(oldHelpers)) {
        const h = reg.get(id) as unknown as Json;
        assert(h, `${id} is there`);
        assertEquals(h.state, o.state);
        assertEquals(h.merge, o.merge ?? null);
        assertEquals(h.jobs, o.jobs);
        assertEquals(h.landing, o.landing);
        assertEquals(h.parent, o.parent);
        assertEquals(h.worktree, o.worktree);
        if (o.kind !== 'subagent') assertEquals(h.brief, o.brief, 'a helper keeps its whole brief');
        assertEquals(h.listed, o.listed);
        assertEquals(h.waitingMessages, o.waitingMessages);
      }
      // leads: all 12, listed, in the registry (the left list), with jobs[] and Undo facts
      assertEquals(reg.all().filter((h) => h.listed).length, counts.leads);
      assertEquals(reg.get(ids.journal)!.landing!.stage, 'moved', 'the landing journal is intact');
      assertEquals(reg.get(ids.held)!.waitingMessages!.length, 2, 'held messages are intact');
      assert(reg.get(ids.leads[0])!.merge!.undo, 'a lead keeps its Undo facts');
      assert(reg.get(ids.undone)!.merge!.undo, 'a landing from 20 days ago can still be undone: found even when it left the live file');
      // hidden chats (the lists) are the same set as before the move
      const hidden = hiddenChats(readHelpers(state));
      assertEquals(hidden.lasting.size, 13, 'the unlisted helpers stay out of the lists');
      // the moved ones are found in the history, and asking does not bring one back
      const movedId = ids.moved;
      assert(!(movedId in readHelpers(state)), 'a finished subagent entry is in the history');
      assert(reg.get(movedId), 'and found there');
      await reg.update(movedId, (h) => h);
      assert(!(movedId in readHelpers(state)), 'a no-change update leaves it in the history');
      await reg.patch(movedId, { reason: 'looked at again' });
      assert(movedId in readHelpers(state), 'a change brings it back to the live file');
      // hand-offs, picks, verdicts
      assertEquals(readHandoffs(state), JSON.parse(Deno.readTextFileSync(pathOf(state, 'swarm-handoffs.json'))).items);
      assertEquals(Object.keys(app.aib.chatPicks.chats).length, counts.picks);
      const picks = new ChatPicks(state);
      for (const [k, v] of Object.entries(oldPicks)) {
        const [provider, session] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
        assertEquals(picks.get(provider, session), { model: v.model, mode: v.mode, effort: v.effort });
      }
      assertEquals(Object.keys(readSection(state, 'memo')).length, counts.memo);
      // writes go to the new store; the old files are not touched again
      assert(app.aib.chatPicks.set('claude', 'brand-new-session', { model: 'm1' }));
      updateHandoffs(state, (items) => { items['h_new'] = { id: 'h_new', kind: 'helper', title: 't', to: { live: 'a', lasting: 'claude:b', name: 'n' }, why: 'kept', files: 1, at: 1 }; });
      await reg.patch(ids.leads[1], { reason: 'new store' });
      const now = JSON.parse(Deno.readTextFileSync(pathOf(state, WORK_FILE)));
      assertEquals(now.items[ids.leads[1]].reason, 'new store');
      assert('claude:brand-new-session' in now.picks && 'h_new' in now.handoffs);
      assertEquals(Object.keys(now.picks).length, counts.picks + 1, 'the picks written before are kept');
      for (const f of OLD) assert(same(read(pathOf(state, f)), old[f]), `${f} is not written after the migration`);
      assert(Deno.statSync(pathOf(state, WORK_FILE)).size < MAX_BYTES);
      assertInvariants(state, null);
    } finally {
      await app.stop();
    }
    // and a second start sees the same
    const second = await startApp(state);
    try {
      assertEquals(second.swarm.registry.get(ids.leads[1])!.reason, 'new store');
      assertEquals(second.aib.chatPicks.get('claude', 'brand-new-session'), { model: 'm1' });
    } finally {
      await second.stop();
    }
  } finally {
    cleanup(dir);
  }
});

Deno.test('migration_e2e: bounds never refuse a write; a fresh install starts on the new store', T, async () => {
  const dir = temp();
  try {
    // fresh: no files at all
    const fresh = pathOf(dir, 'fresh');
    assertEquals(storeInfo(fresh).mode, 'fresh');
    const reg = new Registry(fresh);
    const base = (id: string, extra: Json = {}): any => ({
      id, kind: 'subagent', sub: { record: id }, title: id, project: 'p', parent: { live: 'a', lasting: 'claude:a' }, chat: { live: '', lasting: '', provider: 'claude', model: '', mode: '' },
      brief: { goal: 'g', owns: [], avoid: [], done_when: '', reply_with: '', test_cmd: '', read_only: false, context_files: [] }, picked_by: 'main agent', rule: '', why: '',
      worktree: { path: pathOf(dir, 'gone', id), branch: 'b', base: 'main', start: 's' }, landing: null, state: 'merged', reason: '', createdAt: 1, turnEndedAt: '', cursor: 0, reports: [],
      merge: null, notes: [], ...extra,
    });
    await reg.update('sa_first', () => base('sa_first'));
    assert(exists(pathOf(fresh, WORK_FILE)) && !exists(pathOf(fresh, 'swarm-helpers.json')), 'a fresh install writes the new store');
    assertEquals(JSON.parse(Deno.readTextFileSync(pathOf(fresh, WORK_FILE))).migratedFrom, 'fresh');
    // 600 finished subagents (each with a long note) + one 500-file landing: no write refused, the file stays under the bound
    const long = 'x'.repeat(1500);
    const day = 86400;
    for (let i = 0; i < 600; i++) {
      await reg.update(`sa_${i}`, () => base(`sa_${i}`, { createdAt: 1000 + i, merge: { tipBefore: 'a', landed: 'b', commits: 1, at: Date.now() / 1000 - 20 * day + i, undo: i === 7 ? { revert: 'r', at: 1 } : null, again: null }, notes: [{ at: 1, kind: 'n', text: long, actions: [], delivered: true }] }));
    }
    await reg.update('sa_big', () => base('sa_big', { state: 'failed', sub: { record: 'sa_big', kept: Array.from({ length: 500 }, (_, i) => `page/file${i}.html`) } }));
    const size = Deno.statSync(pathOf(fresh, WORK_FILE)).size;
    assert(size < MAX_BYTES, `work-items.json is ${size} bytes`);
    assert(Object.keys(readHelpers(fresh)).length <= MAX_ITEMS);
    const big = reg.get('sa_big')!;
    assertEquals(big.sub!.kept!.length, MAX_FILES_LISTED, 'a 500-file list is a count and the first 50');
    assertEquals((big.sub as Json).keptCount, 500);
    assert(exists(pathOf(fresh, HISTORY_FILE)), 'the oldest finished entries moved to the history');
    // Undo of a landing 20 days old still finds its facts (it may have moved to the history)
    assert(reg.get('sa_7')!.merge!.undo, 'Undo facts of a 20-day-old landing');
    assertEquals(reg.get('sa_0')!.id, 'sa_0');
    assertInvariants(fresh, null);
  } finally {
    cleanup(dir);
  }
});

Deno.test('migration_e2e: the same migration over a COPY of the real state folder (AIB_REAL_STATE_COPY)', {
  ...T,
  ignore: !Deno.env.get('AIB_REAL_STATE_COPY'),
}, async () => {
  const dir = temp();
  try {
    const from = Deno.env.get('AIB_REAL_STATE_COPY')!;
    const state = pathOf(dir, 'state');
    Deno.mkdirSync(state);
    for (const e of Deno.readDirSync(from)) if (e.isFile) Deno.copyFileSync(pathOf(from, e.name), pathOf(state, e.name));
    const out: string[] = [];
    const r = await migrate({ state, dryRun: false, keepGoing: true }, quiet(out));
    console.log(out.join('\n'));
    assertEquals(r.code, 0, out.join('\n'));
    assertEquals(r.report!.unmapped.length, 0, 'every real record maps');
  } finally {
    cleanup(dir);
  }
});
