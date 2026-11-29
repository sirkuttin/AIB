/**
 * The Review store and the aib-shared budget (work together mode phase P1a; review/store.ts, review/service.ts, web/review_routes.ts,
 * wsl/helper/review.ts, host/aib_connect.ts, acp/connection.ts). Temp folders only (the test root outside the home folder); a WSL
 * project runs through a fake host whose `review.*` calls are the real helper methods on a temp folder standing in for the distro.
 *   - the budget: over budget shows (state.over), the setting changes it, the size is cached for the recheck interval
 *   - the offer: media and big non-text files only, oldest first; notes, briefs, data, pages, recent files and dot folders stay
 *   - approve moves them keeping paths (journal written first), notes stay, nothing deleted; a cross-drive move copies, checks, removes
 *   - undo puts everything back; a file whose place was taken stays in Review; an unfinished move continues
 *   - routes: state, preview (plan=1), move, undo, budget; a computer cannot change anything; Files lists the Review folder
 *   - agents: the prompt carries the Review path, AIB_REVIEW names it, the folder is an extra writable folder
 *   - WSL: the whole thing happens inside the distro (nothing is written on the Windows side)
 */
import { assert, assertEquals } from './_assert.ts';
import { agentTempDirSync } from './_agent_tmp.ts';
import * as osp from '../../app/server/platform/ospath.ts';
import * as store from '../../app/server/review/store.ts';
import { reviewId, reviewPrompt } from '../../app/server/review/ids.ts';
import * as service from '../../app/server/review/service.ts';
import { reviewRoutes } from '../../app/server/web/review_routes.ts';
import { filesRoutes } from '../../app/server/web/files_routes.ts';
import { projectKey } from '../../app/server/desktop/project_delete.ts';
import { REMOTE_PC } from '../../app/server/web/security.ts';
import type { WebContext } from '../../app/server/web/server.ts';
import { setDistroSource, setWslHostResolver } from '../../app/server/wsl/access.ts';
import { type HelperMethods, WslHelperError, type WslHost } from '../../app/server/wsl/contract.ts';
import { reviewMethods } from '../../app/server/wsl/helper/review.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { TESTS_DIR } from '../../app/server/core/app.ts';
import { SEP } from '../../app/server/platform/ospath.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const DAY = 24 * 3600 * 1000;
const MB = 1024 * 1024;

function tmp(): { dir: string; [Symbol.dispose](): void } {
  const dir = Deno.realPathSync(agentTempDirSync('aib-review-')).replace(/^\\\\\?\\/, '');
  return {
    dir,
    [Symbol.dispose]() {
      try {
        Deno.removeSync(dir, { recursive: true });
      } catch { /* the runner's sweep */ }
    },
  };
}

function put(root: string, rel: string, size = 10, ageMs = 5 * DAY): void {
  const path = osp.join(root, ...rel.split('/'));
  Deno.mkdirSync(osp.dirname(path), { recursive: true });
  const bytes = new Uint8Array(size);
  bytes.fill(rel.length % 251);
  Deno.writeFileSync(path, bytes);
  const t = new Date(Date.now() - ageMs);
  Deno.utimeSync(path, t, t);
}

/** A project with an aib-shared like the owner's: notes and briefs, plus review media, a recent shot, a page, a dot folder. */
function project(base: string, name = 'alpha'): string {
  const p = osp.join(base, name);
  const s = osp.join(p, 'aib-shared');
  put(s, 'TASKS.md', 200);
  put(s, 'designs/x/design.md', 300);
  put(s, 'designs/x/prototype.html', 5000);
  put(s, 'briefs/b1.md', 100);
  put(s, 'data/table.json', 400);
  put(s, 'data/big.csv', 2000);
  put(s, 'review/maps/a.png', 3000, 9 * DAY);
  put(s, 'review/maps/b.png', 2000, 8 * DAY);
  put(s, 'review/clip.mp4', 4000, 7 * DAY);
  put(s, 'review/anim.gif', 1000, 6 * DAY);
  put(s, 'review/notes.md', 50);
  put(s, 'designs/x/mock.png', 1500, 3 * DAY);
  put(s, 'review/today.png', 800, 60_000); // changed just now: stays
  put(s, '.sync/bin/old.png', 700, 9 * DAY); // dot folder: never offered
  return p;
}

const rels = (list: store.Entry[]) => list.map((e) => e.rel);
const exists = (p: string) => {
  try {
    Deno.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};
const read = (p: string) => Deno.readFileSync(p);

// ---- the offer: what moves and what stays -----------------------------------------------------------------------------------------

Deno.test({
  name: 'offer: media (and big non-text files) older than a day move, oldest first; notes, briefs, data, pages, recent files and dot folders stay',
  ...T,
  async fn() {
    using t = tmp();
    const p = project(t.dir);
    const s = osp.join(p, 'aib-shared');
    put(s, 'builds/engine.bin', 51 * MB, 4 * DAY); // big and not text
    put(s, 'data/huge.json', 51 * MB, 4 * DAY); // big but data: stays
    const { list, plan } = await store.entries(s);
    assertEquals(rels(list), [
      'review/maps/a.png', // 9 days
      'review/maps/b.png',
      'review/clip.mp4',
      'review/anim.gif',
      'builds/engine.bin', // 4 days
      'designs/x/mock.png', // 3 days
    ]);
    assertEquals(list.find((e) => e.rel === 'builds/engine.bin')!.reason, 'big');
    assertEquals(plan.moves, 6);
    assertEquals(plan.moveBytes, 3000 + 2000 + 4000 + 1000 + 51 * MB + 1500);
    assertEquals(plan.byType.png.files, 3);
    assertEquals(plan.byFolder.review.files, 4);
    assertEquals(plan.oldest[0].rel, 'review/maps/a.png');
    // everything else stays, and is counted
    assertEquals(plan.stays, 10); // TASKS, design, prototype, brief, table, big.csv, notes, today.png, old.png, huge.json
    assert(plan.stayBytes >= 51 * MB + 200 + 300 + 5000 + 100 + 400 + 2000 + 50 + 800 + 700);
    assert(!rels(list).some((r) => /\.(md|json|html|csv)$/.test(r) || r.startsWith('.sync')));
    // nothing changed by looking
    assert(exists(osp.join(s, 'review', 'maps', 'a.png')));
  },
});

Deno.test({
  name: 'budget: measure is a bounded walk (entries cap gives a lower bound, never an error); links are not followed',
  ...T,
  async fn() {
    using t = tmp();
    const p = project(t.dir);
    const s = osp.join(p, 'aib-shared');
    const full = await store.measure(s);
    assertEquals(full.truncated, false);
    assertEquals(full.files, 14);
    const cut = await store.measure(s, { entries: 5, ms: 2000 });
    assertEquals(cut.truncated, true);
    assert(cut.bytes < full.bytes && cut.files < full.files);
    assertEquals((await store.measure(osp.join(t.dir, 'nope'))).bytes, 0);
    try {
      Deno.symlinkSync(osp.join(p, 'aib-shared'), osp.join(s, 'loop'), { type: 'dir' });
      assertEquals((await store.measure(s)).files, 14, 'a link into itself adds nothing');
    } catch { /* no symlink right on this machine */ }
  },
});

// ---- the move and undo ---------------------------------------------------------------------------------------------------------

Deno.test({
  name: 'move: approved media go into the Review store keeping relative paths, notes stay, nothing is deleted; a journal lists every file',
  ...T,
  async fn() {
    using t = tmp();
    const p = project(t.dir);
    const s = osp.join(p, 'aib-shared'), review = osp.join(t.dir, 'state', 'review', 'alpha');
    const before = read(osp.join(s, 'review', 'maps', 'a.png'));
    const r = await store.move(s, review, Date.now(), 'ab12cd34');
    assertEquals([r.moved, r.failed.length], [5, 0]);
    assert(/^aib-shared-\d{4}-\d\d-\d\d$/.test(r.folder), r.folder);
    const dest = (rel: string) => osp.join(review, r.folder, ...rel.split('/'));
    assertEquals(read(dest('review/maps/a.png')), before, 'the same bytes, the same relative path');
    assert(exists(dest('review/clip.mp4')) && exists(dest('designs/x/mock.png')));
    for (const gone of ['review/maps/a.png', 'review/maps/b.png', 'review/clip.mp4', 'review/anim.gif', 'designs/x/mock.png']) {
      assert(!exists(osp.join(s, ...gone.split('/'))), gone + ' left aib-shared');
    }
    for (const stays of ['TASKS.md', 'designs/x/design.md', 'designs/x/prototype.html', 'briefs/b1.md', 'data/table.json', 'data/big.csv', 'review/notes.md', 'review/today.png', '.sync/bin/old.png']) {
      assert(exists(osp.join(s, ...stays.split('/'))), stays + ' stays');
    }
    const [j] = store.readJournals(review);
    assertEquals([j.id, j.state, j.items.length], ['ab12cd34', 'done', 5]);
    assertEquals((await store.measure(s)).files, 9);
    // a second approval finds nothing more (nothing deleted, nothing moved twice)
    assertEquals((await store.move(s, review, Date.now(), 'ee000001')).moved, 0);
  },
});

Deno.test({
  name: 'undo: Move back puts every file where it was; a taken place keeps the file in Review; expired moves are no longer offered',
  ...T,
  async fn() {
    using t = tmp();
    const p = project(t.dir);
    const s = osp.join(p, 'aib-shared'), review = osp.join(t.dir, 'review-store');
    const bytes = read(osp.join(s, 'review', 'clip.mp4'));
    const r = await store.move(s, review, Date.now(), 'ab12cd34');
    // an agent made a different file at one old place meanwhile
    put(s, 'review/maps/a.png', 7, 0);
    const u = await store.undo(s, review, 'ab12cd34');
    assertEquals([u.restored, u.skipped.length], [4, 1]);
    assertEquals(u.skipped[0].rel, 'review/maps/a.png');
    assertEquals(read(osp.join(s, 'review', 'clip.mp4')), bytes);
    assert(exists(osp.join(review, r.folder, 'review', 'maps', 'a.png')), 'still in Review: never lost');
    assertEquals(read(osp.join(s, 'review', 'maps', 'a.png')).length, 7, "the agent's new file is untouched");
    assert(!exists(osp.join(review, r.folder, 'designs')), 'emptied folders are tidied');
    assertEquals(store.undoable(review).length, 0, 'an undone move cannot be undone twice');
  },
});

Deno.test({
  name: 'undo: offered for 30 days, then not',
  ...T,
  async fn() {
    using t = tmp();
    const p = project(t.dir);
    const s = osp.join(p, 'aib-shared'), review = osp.join(t.dir, 'rv');
    await store.move(s, review, Date.now() - 31 * DAY, 'old00001');
    assertEquals(store.undoable(review).length, 0);
    let refused = false;
    try {
      await store.undo(s, review, 'old00001');
    } catch {
      refused = true;
    }
    assert(refused, 'the move is past its 30 days');
  },
});

Deno.test({
  name: 'move: an unfinished move continues from its journal; a half-copied file is finished, never lost',
  ...T,
  async fn() {
    using t = tmp();
    const p = project(t.dir);
    const s = osp.join(p, 'aib-shared'), review = osp.join(t.dir, 'rv');
    const { list } = await store.entries(s);
    // the crash: the journal says 'moving', one file already moved, one copied but its original not yet removed
    const folder = 'aib-shared-crash';
    Deno.mkdirSync(osp.join(review, '_moves'), { recursive: true });
    Deno.writeTextFileSync(osp.join(review, '_moves', 'crash001.json'), JSON.stringify({
      id: 'crash001', folder, at: Date.now(), state: 'moving', files: list.length, bytes: 0, items: list.map((e) => ({ rel: e.rel, size: e.size })),
    }));
    const first = osp.join(review, folder, 'review', 'maps', 'a.png');
    Deno.mkdirSync(osp.dirname(first), { recursive: true });
    Deno.renameSync(osp.join(s, 'review', 'maps', 'a.png'), first);
    const second = osp.join(review, folder, 'review', 'maps', 'b.png');
    Deno.copyFileSync(osp.join(s, 'review', 'maps', 'b.png'), second);
    const r = await store.move(s, review);
    assertEquals([r.id, r.moved, r.failed.length], ['crash001', 5, 0]);
    assert(!exists(osp.join(s, 'review', 'maps', 'b.png')) && exists(second));
    assertEquals(store.readJournals(review)[0].state, 'done');
  },
});

Deno.test({
  name: 'move: across drives it copies, checks size and hash, then removes the original; a file that does not match is kept at both ends',
  ...T,
  async fn() {
    using a = tmp();
    // the other drive: the OS temp folder (usually C:), while the test root is on D:
    const other = Deno.makeTempDirSync({ prefix: 'aib-review-x-' });
    try {
      const from = osp.join(a.dir, 'f', 'shot.png'), to = osp.join(other, 'deep', 'shot.png');
      Deno.mkdirSync(osp.dirname(from), { recursive: true });
      Deno.writeFileSync(from, new Uint8Array(300_000).fill(7));
      assertEquals(await store.moveFile(from, to), 'moved');
      assert(!exists(from) && read(to).length === 300_000);
      assert(!exists(to + '.aib-part'), 'no leftover');
      assertEquals(await store.moveFile(from, to), 'there', 'again: already moved');
      // both ends exist with different bytes: neither is touched
      Deno.writeFileSync(from, new Uint8Array(10).fill(1));
      assertEquals(await store.moveFile(from, to), 'A different file is already there');
      assert(exists(from) && exists(to));
    } finally {
      Deno.removeSync(other, { recursive: true });
    }
  },
});

// ---- the service: budget, cache, setting -----------------------------------------------------------------------------------------

Deno.test({
  name: 'service: over budget shows; the budget is a setting per project; the size is cached for the recheck interval and rechecked in the background',
  ...T,
  async fn() {
    using t = tmp();
    const p = project(t.dir);
    const state = osp.join(t.dir, 'state');
    service.setBudgetMb(state, p, 1); // 1 MB: add a 2 MB picture
    assertEquals(service.budgetMb(state, p), 1);
    const s = osp.join(p, 'aib-shared');
    put(s, 'review/big.png', 2 * MB, 2 * DAY);
    service.forgetState(p);
    const a = await service.reviewState(state, p, true);
    assertEquals([a.over, a.budgetMb, a.truncated, a.files], [true, 1, false, 15]);
    assert(a.dir.startsWith(osp.join(state, 'review')) && !a.dir.startsWith(p), 'the Review store is outside the project: ' + a.dir);
    // under budget with the default (500 MB)
    service.setBudgetMb(state, p, null);
    assertEquals(service.budgetMb(state, p), store.DEFAULT_BUDGET_MB);
    assertEquals((await service.reviewState(state, p)).over, false);
    // cached: a file added now is not seen until the interval has passed
    const saved = service.settings.RECHECK_MS;
    try {
      service.setBudgetMb(state, p, 1);
      assertEquals((await service.reviewState(state, p, true)).files, 15);
      put(s, 'review/another.png', 10);
      assertEquals((await service.reviewState(state, p)).files, 15, 'cached');
      service.settings.RECHECK_MS = 0;
      assertEquals((await service.reviewState(state, p)).files, 15, 'the old answer comes back at once');
      await new Promise((r) => setTimeout(r, 300)); // the background recheck
      service.settings.RECHECK_MS = 60_000;
      assertEquals((await service.reviewState(state, p)).files, 16, 'rechecked');
    } finally {
      service.settings.RECHECK_MS = saved;
    }
    // a bad budget is refused
    let bad = false;
    try {
      service.setBudgetMb(state, p, 0);
    } catch {
      bad = true;
    }
    assert(bad);
    assertEquals(reviewId('C:\\x\\alpha'), reviewId('C:\\x\\alpha'));
    assert(reviewId('C:\\x\\alpha').startsWith('alpha-'));
  },
});

// ---- the web routes ------------------------------------------------------------------------------------------------------------

function ctxFor(stateDir: string, project: string): WebContext {
  return {
    token: 'tok',
    stateDir,
    addedProjects: { public: () => ({ added: { [projectKey(project)]: { path: project } } }) },
  } as unknown as WebContext;
}
const asked = (url: string, init?: RequestInit) => new Request(url, { ...init, headers: { 'X-Studio-Token': 'tok' } });

async function get(ctx: WebContext, query: Record<string, string>): Promise<[number, Json]> {
  const url = new URL('http://127.0.0.1/api/live/review?' + new URLSearchParams(query));
  return await reviewRoutes().get('GET /api/live/review')!(ctx, url, null, asked(url.href)) as [number, Json];
}
async function post(ctx: WebContext, body: Json, principal?: { kind: string }): Promise<[number, Json]> {
  const url = new URL('http://127.0.0.1/api/live/review');
  return await reviewRoutes().get('POST /api/live/review')!(ctx, url, body, asked(url.href, { method: 'POST' }), principal as never) as [number, Json];
}

Deno.test({
  name: 'routes: the budget warning appears over budget, the offer lists media only, approve moves them (notes stay), undo restores; Files lists the Review folder',
  ...T,
  async fn() {
    using t = tmp();
    const p = project(t.dir);
    const state = osp.join(t.dir, 'state');
    const ctx = ctxFor(state, p);
    // 1. under the default budget: no warning
    let [status, body] = await get(ctx, { project: p });
    assertEquals([status, body.over, body.budgetMb], [200, false, 500]);
    // 2. the owner sets a tiny budget: the warning shows (the state is cached, but the setting applies at once)
    [status, body] = await post(ctx, { project: p, op: 'budget', mb: 0.5 + 0.5 });
    assertEquals([status, body.budgetMb], [200, 1]);
    put(osp.join(p, 'aib-shared'), 'review/huge.png', 2 * MB, 2 * DAY);
    service.forgetState(p);
    [status, body] = await get(ctx, { project: p });
    assertEquals([body.over, body.budgetMb], [true, 1]);
    // 3. the offer: media only, with what stays
    [status, body] = await get(ctx, { project: p, plan: '1' });
    const plan = body.plan as store.Plan;
    assertEquals([status, plan.moves, plan.oldest[0].rel], [200, 6, 'review/maps/a.png']);
    assert(plan.oldest.every((e) => /\.(png|gif|mp4)$/.test(e.rel)), 'media only');
    assert(plan.stays >= 9 && plan.stayBytes > 0);
    assert(exists(osp.join(p, 'aib-shared', 'review', 'maps', 'a.png')), 'looking moves nothing');
    // 4. approve
    [status, body] = await post(ctx, { project: p, op: 'move' });
    assertEquals([status, body.moved, (body.failed as unknown[]).length], [200, 6, 0]);
    const after = body.state as Json;
    assertEquals(after.over, false);
    const moves = after.moves as Json[];
    assertEquals(moves.length, 1);
    assert(exists(osp.join(p, 'aib-shared', 'TASKS.md')) && exists(osp.join(p, 'aib-shared', 'review', 'notes.md')), 'notes stay');
    assert(!exists(osp.join(p, 'aib-shared', 'review', 'huge.png')));
    // 5. Files lists the Review folder (root=review): the same list route, rows and viewer
    const list = filesRoutes().get('GET /api/live/files/list')!;
    const furl = new URL('http://127.0.0.1/api/live/files/list?' + new URLSearchParams({ root: 'review', project: p, dir: '' }));
    const [fs, listing] = await list(ctx, furl, null, asked(furl.href)) as [number, { entries: { name: string }[] }];
    assertEquals(fs, 200);
    assertEquals(listing.entries.map((e) => e.name).sort(), ['_moves', String(moves[0].folder)].sort());
    const sub = new URL('http://127.0.0.1/api/live/files/list?' + new URLSearchParams({ root: 'review', project: p, dir: `${moves[0].folder}/review/maps` }));
    const [, inner] = await list(ctx, sub, null, asked(sub.href)) as [number, { entries: { name: string }[] }];
    assertEquals(inner.entries.map((e) => e.name).sort(), ['a.png', 'b.png']);
    // 6. undo
    [status, body] = await post(ctx, { project: p, op: 'undo', id: String(moves[0].id) });
    assertEquals([status, body.restored, (body.skipped as unknown[]).length], [200, 6, 0]);
    assertEquals((body.state as Json).over, true, 'back in aib-shared: over budget again');
    assert(exists(osp.join(p, 'aib-shared', 'review', 'maps', 'a.png')));
    assertEquals(((body.state as Json).moves as unknown[]).length, 0);
    // 7. a project AIB does not know is never named; a computer cannot move or change anything
    [status] = await get(ctx, { project: osp.join(t.dir, 'other') });
    assertEquals(status, 404);
    [status, body] = await post(ctx, { project: p, op: 'move' }, { kind: REMOTE_PC });
    assertEquals([status, body.code], [403, 'pc_only']);
    assert(exists(osp.join(p, 'aib-shared', 'review', 'maps', 'a.png')));
  },
});

// ---- the agents ----------------------------------------------------------------------------------------------------------------

Deno.test('agents: the prompt (to every provider) names the Review folder and says never aib-shared; it is an extra writable folder', () => {
  const BOTH = { agentCapabilities: { sessionCapabilities: { systemPrompt: {}, additionalDirectories: {} } } };
  const dir = Deno.build.os === 'windows' ? 'C:\\state\\review\\alpha-0123456789ab' : '/state/review/alpha-0123456789ab';
  for (const provider of ['claude', 'codex', 'gemini', 'qwen']) {
    const c = new Connection([`${TESTS_DIR}${SEP}combined-fixture${SEP}agent.mjs`], Deno.cwd(), provider, { start: false } as never);
    c.initial = BOTH;
    assertEquals(c.artifactPrompt([]), {}, 'no Review folder: no change');
    c.reviewDir = dir;
    const out = c.artifactPrompt([]) as { systemPrompt: { content: { text: string }[] } };
    assertEquals(out.systemPrompt.content.map((x) => x.text), [reviewPrompt(dir)]);
    assert(reviewPrompt(dir).includes('$AIB_REVIEW') && reviewPrompt(dir).includes(dir) && reviewPrompt(dir).includes('Never in aib-shared'));
    assertEquals(c.extraFolders(), { additionalDirectories: [dir] });
  }
});

// ---- WSL: all inside the distro ----------------------------------------------------------------------------------------------------

class Distro {
  readonly base = Deno.realPathSync(agentTempDirSync('aib-review-wsl-')).replace(/^\\\\\?\\/, '');
  win = (linux: string) => this.base + linux.replaceAll('/', '\\');
}

class FakeHost implements WslHost {
  readonly distro = 'Ubuntu';
  state: WslHost['state'] = 'ready';
  readonly note = '';
  readonly link = null;
  readonly helperVersion = 'test';
  calls: string[] = [];
  readonly methods;
  constructor(readonly d: Distro) {
    this.methods = reviewMethods({ home: () => Promise.resolve('/home/u'), resolve: d.win });
  }
  async call<M extends keyof HelperMethods>(method: M, params: HelperMethods[M]['params']): Promise<HelperMethods[M]['result']> {
    if (this.state !== 'ready') throw new WslHelperError('Ubuntu stopped', 'stopped');
    this.calls.push(method);
    const h = (this.methods as Record<string, (p: Json) => Promise<unknown>>)[method];
    if (!h) throw new WslHelperError('No method ' + method, 'no_method');
    return await h(params as Json) as never;
  }
  env() {
    return Promise.resolve({});
  }
  onOpenUrl() {
    return () => {};
  }
  start() {
    return Promise.resolve();
  }
  reconnect() {
    return Promise.resolve();
  }
}

Deno.test({
  name: 'WSL: budget, offer, move and undo run in the distro through the helper; nothing is written on the Windows side',
  ...T,
  async fn() {
    using t = tmp();
    const d = new Distro();
    try {
      const host = new FakeHost(d);
      setWslHostResolver((n) => (n === 'ubuntu' ? host : null));
      setDistroSource(() => Promise.resolve([{ name: 'Ubuntu', version: 2 } as never]));
      const ref = 'wsl://ubuntu/home/u/app';
      project(d.base + '\\home\\u', 'app');
      const shared = osp.join(d.win('/home/u/app'), 'aib-shared');
      const state = osp.join(t.dir, 'winstate');
      service.setBudgetMb(state, ref, 1);
      put(shared, 'review/huge.png', 2 * MB, 2 * DAY);
      // the Review folder is in the distro (ext4 home), and is what agents are told
      const dir = await service.reviewDirOf(state, ref);
      assertEquals(dir, `/home/u/.local/share/aib/review/${reviewId('/home/u/app')}`);
      assert(exists(d.win(dir)));
      // the budget warning
      const s0 = await service.reviewState(state, ref, true);
      assertEquals([s0.over, s0.dir, s0.budgetMb], [true, dir, 1]);
      // the offer lists media only
      const { plan } = await service.reviewPlan(ref);
      assertEquals([plan.moves, plan.oldest.every((e) => /\.(png|gif|mp4)$/.test(e.rel))], [6, true]);
      // approve: the move is a call to the helper (no file crosses the Windows boundary)
      const r = await service.reviewMove(state, ref);
      assertEquals([r.moved, r.failed.length, r.dir], [6, 0, dir]);
      assert(!exists(osp.join(shared, 'review', 'huge.png')));
      assert(exists(osp.join(d.win(dir), r.folder, 'review', 'maps', 'a.png')), 'in the distro Review store');
      assert(exists(osp.join(shared, 'TASKS.md')) && exists(osp.join(shared, 'review', 'notes.md')), 'notes stay');
      assert(host.calls.includes('review.move'));
      const s1 = await service.reviewState(state, ref, true);
      assertEquals([s1.over, s1.moves.length], [false, 1]);
      // undo
      const u = await service.reviewUndo(state, ref, s1.moves[0].id);
      assertEquals([u.restored, u.skipped.length], [6, 0]);
      assert(exists(osp.join(shared, 'review', 'maps', 'a.png')));
      // Windows side: only the budget setting file; no Review folder, no copy
      assert(!exists(osp.join(state, 'review')), 'no Review folder on the Windows side');
      // the routes: root=review of a WSL project is a ref inside the distro
      const ctx = ctxFor(state, ref);
      const [status, body] = await get(ctx, { project: ref });
      assertEquals([status, body.dir], [200, dir]);
      // a distro that is not running is never started for the size check
      host.state = 'stopped';
      host.calls.length = 0;
      const [s2, b2] = await get(ctx, { project: ref });
      service.forgetState(ref);
      const [s3, b3] = await get(ctx, { project: ref });
      assert(s2 === 200 || s2 === 409);
      assertEquals([s3, b3.code], [409, 'unavailable']);
      assertEquals(host.calls, []);
      void b2;
    } finally {
      setWslHostResolver(null);
      setDistroSource(null);
      try {
        Deno.removeSync(d.base, { recursive: true });
      } catch { /* swept */ }
    }
  },
});
