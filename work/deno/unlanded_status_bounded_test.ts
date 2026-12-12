/**
 * Owner D2 (2026-12-12): with 22 subagent worktrees every poll ran `workStatus` on each (a snapshot: `git add -A` into a fresh index, plus
 * a status), the 60 s limit was passed, the next poll started over, and the WSL helper timed out its other calls. Scenario, headless:
 *   - 22 finished subagent copies, each with unlanded work; the swarm polls (worktrees/subagent_work.ts workStatus, as swarm/service.ts
 *     #judge and the helper's `subagent.work` call it)
 *   - one poll makes a bounded number of snapshots, the rest answer "not read yet" (pending), never a verdict
 *   - later polls finish reading them; then a poll reads NOTHING; one copy changes: exactly one snapshot
 *   - the WSL helper (rpc.ts handleLine) answers a fast call at once while 22 status requests are in flight, and those make a bounded
 *     number of snapshots
 */
import { assert, assertEquals } from './_assert.ts';
import { makeRepo, runGit, write } from './_worktree_fixtures.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';
import * as work from '../../app/server/worktrees/subagent_work.ts';
import { handleLine } from '../../app/server/wsl/helper/rpc.ts';

const T = { sanitizeResources: false, sanitizeOps: false };
const N = 22;
// deno-lint-ignore no-explicit-any
const lim = work as any;

class Box {
  readonly base = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-status-bound-' }));
  readonly project = `${this.base}/proj`;
  readonly scratch = `${this.base}/scratch`;
  readonly specs: work.WorkSpec[] = [];
  /** Snapshots made (`git add` into a scratch index) and statuses run. */
  heavy = { add: 0, status: 0 };

  constructor() {
    makeRepo(this.project);
    const start = runGit(this.project, 'rev-parse', 'HEAD').trim();
    for (let i = 0; i < N; i++) {
      const path = `${this.base}/sub-${i}`;
      runGit(this.project, 'worktree', 'add', '-q', '-b', `studio/sub-${i}`, path);
      write(path, `work-${i}.txt`, `unlanded ${i}\n`);
      this.specs.push({ path, folder: this.project, start, branch: `studio/sub-${i}`, title: `Subagent ${i}`, scratchDir: this.scratch });
    }
    lim.resetWorkStatus?.();
    wt.testing.git = (args, cwd, options) => {
      if (args[0] === 'add') this.heavy.add++;
      if (args[0] === 'status') this.heavy.status++;
      return wt.realGit(args, cwd, options);
    };
  }

  /** One swarm poll: every copy once, one after the other (as #judge does). */
  async poll() {
    const out = [];
    for (const spec of this.specs) out.push(await work.workStatus(spec));
    return out;
  }

  [Symbol.dispose]() {
    wt.testing.git = null;
    try {
      Deno.removeSync(this.base, { recursive: true });
    } catch { /* a git process may still hold it */ }
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.test({
  ...T,
  name: 'D2: 22 worktrees: one poll reads a bounded number, unchanged ones are not read again, one change is one read',
  async fn() {
    using box = new Box();
    let t = 1_000_000; // a fake clock: each later poll is 20 s after the last (the window is 15 s)
    if (lim.statusLimits) lim.statusLimits.clock = () => t;
    const first = await box.poll();
    const perPoll = lim.statusLimits?.PER_WINDOW ?? 2;
    assert(box.heavy.add <= perPoll, `one poll made ${box.heavy.add} snapshots (limit ${perPoll}, ${N} worktrees)`);
    for (const r of first) assert(!(r as { pending?: boolean }).pending || (r.files.length === 0 && !r.landed), 'pending is never a verdict');
    // later polls finish the reading; a copy answered is correct
    for (let i = 0; i < 40 && (await box.poll()).some((r) => (r as { pending?: boolean }).pending); i++) t += 20_000;
    const all = await box.poll();
    all.forEach((r, i) => assertEquals(r.files, [`work-${i}.txt`], `copy ${i}`));
    assertEquals(all.map((r) => r.landed), all.map(() => false));
    // nothing changed: a whole poll reads nothing
    const before = { ...box.heavy };
    await box.poll();
    assertEquals(box.heavy, before, 'an unchanged poll made no snapshot or status');
    // one copy gets more work: exactly one read, the answer shows it
    write(box.specs[7].path, 'more.txt', 'second file\n');
    await pause(30);
    t += 20_000;
    const after = await box.poll();
    assertEquals(box.heavy.add - before.add, 1, 'one changed copy: one snapshot');
    assertEquals(after[7].files.sort(), ['more.txt', 'work-7.txt']);
  },
});

Deno.test({
  ...T,
  name: 'D2: the helper answers a fast call at once while 22 status requests are in flight, and they make a bounded number of snapshots',
  async fn() {
    using box = new Box();
    const handlers = {
      'helper.facts': () => ({ ok: true }),
      'subagent.work': async (p: Record<string, unknown>) => await work.workStatus(box.specs[Number(p.i)]),
    };
    const requests = box.specs.map((_, i) => handleLine(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'subagent.work', params: { i } }), handlers));
    await pause(20);
    const t0 = performance.now();
    const fast = await handleLine(JSON.stringify({ jsonrpc: '2.0', id: 'f', method: 'helper.facts', params: {} }), handlers);
    const took = performance.now() - t0;
    assertEquals((fast as { result: unknown }).result, { ok: true });
    assert(took < 500, `a fast call took ${Math.round(took)} ms behind 22 status requests`);
    const replies = await Promise.all(requests);
    for (const r of replies) assert(!(r as { error?: unknown }).error, 'no status request failed');
    const perPoll = lim.statusLimits?.PER_WINDOW ?? 2;
    assert(box.heavy.add <= perPoll, `22 concurrent status requests made ${box.heavy.add} snapshots (limit ${perPoll})`);
  },
});
