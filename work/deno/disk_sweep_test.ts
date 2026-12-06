/**
 * Disk bound (backlog "AIB ISSUE (disk, 2026-11-30)"): landed or discarded subagent/helper worktree FOLDERS go (branch kept), chat scratch
 * ages out, and a WSL data folder that is no longer used loses its backups. Temp folders only; nothing real is touched.
 */
import { assert, assertEquals } from './_assert.ts';
import { exists, runGit, Sandbox, write } from './_worktree_fixtures.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';
import { keepWork } from '../../app/server/worktrees/subagent_work.ts';
import { sweepScratch, sweepWorktreeFolders } from '../../app/server/worktrees/disk_sweep.ts';
import { join } from '../../app/server/platform/ospath.ts';
import { BACKUPS, tidyOldData } from '../../app/server/wsl/helper/old_data.ts';
import type { FsInfo, ProcRow, RemoveFs } from '../../app/server/wsl/helper/aib_remove.ts';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const LATER = () => Date.now() + 3 * HOUR; // a clock past the one-hour "just touched" guard

/** A worktree the way AIB makes a subagent's: <state>/worktrees/<hash>/sub-x on branch studio/sub-x, with the aib-shared junction. */
function worktree(box: Sandbox, name: string): { path: string; branch: string } {
  const path = join(box.state, 'worktrees', wt.repoHash(box.project), name);
  Deno.mkdirSync(join(box.state, 'worktrees', wt.repoHash(box.project)), { recursive: true });
  const branch = `studio/${name}`;
  runGit(box.project, 'worktree', 'add', '-q', '-b', branch, path);
  Deno.symlinkSync(join(box.project, 'aib-shared'), join(path, 'aib-shared'), { type: Deno.build.os === 'windows' ? 'junction' : 'dir' });
  return { path, branch };
}
const commit = (path: string, file: string) => {
  write(path, file, `${file}\n`);
  runGit(path, 'add', file);
  runGit(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', `add ${file}`);
};
const land = (box: Sandbox, branch: string) => runGit(box.project, '-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '--no-edit', '-q', branch);
const hasBranch = (box: Sandbox, branch: string) => runGit(box.project, 'branch', '--list', branch).trim() !== '';
const filesOf = (dir: string) => [...Deno.readDirSync(dir)].map((e) => e.name).sort();

function box(): Sandbox {
  const b = new Sandbox();
  Deno.mkdirSync(join(b.project, 'aib-shared'));
  write(join(b.project, 'aib-shared'), 'TASKS.md', 'tasks\n');
  write(join(b.project, 'aib-shared'), 'a.md', 'a\n');
  write(b.project, '.git/info/exclude', 'aib-shared\n');
  return b;
}

Deno.test('worktree folders: landed and no-change folders go (branch kept, aib-shared untouched); the rest stay', async () => {
  using b = box();
  const shared = filesOf(join(b.project, 'aib-shared'));
  const landed = worktree(b, 'sub-aaaaaaaa-1');
  commit(landed.path, 'landed.txt');
  land(b, landed.branch);
  const empty = worktree(b, 'sub-aaaaaaaa-2');
  const dirty = worktree(b, 'sub-aaaaaaaa-3');
  write(dirty.path, 'wip.txt', 'not committed\n');
  const unlanded = worktree(b, 'sub-aaaaaaaa-4');
  commit(unlanded.path, 'unlanded.txt');
  const running = worktree(b, 'sub-aaaaaaaa-5');
  const open = worktree(b, 'sub-aaaaaaaa-6');
  // a running subagent's record, an open chat's folder
  Deno.writeTextFileSync(
    join(b.state, 'subagent-worktrees.json'),
    JSON.stringify({ version: 1, subagents: { r1: { id: 'r1', state: 'running', path: running.path, branch: running.branch, folder: b.project } } }),
  );

  const result = await sweepWorktreeFolders(b.state, { now: LATER, live: [open.path] });
  const gone = result.removed.map((f) => f.path).sort();
  assertEquals(gone, [landed.path, empty.path].sort());
  assert(!exists(landed.path) && !exists(empty.path), 'folders gone');
  for (const w of [dirty, unlanded, running, open]) assert(exists(w.path), `${w.branch} stays`);
  assert(hasBranch(b, landed.branch) && hasBranch(b, empty.branch), 'branches of removed folders kept');
  assertEquals(filesOf(join(b.project, 'aib-shared')), shared, 'the junction target is untouched');
  assertEquals(Deno.readTextFileSync(join(b.project, 'aib-shared', 'a.md')), 'a\n');
  const why = Object.fromEntries(result.kept.map((k) => [k.path, k.why]));
  assertEquals(why[dirty.path], 'uncommitted changes');
  assertEquals(why[unlanded.path], 'work not in main yet');
  assertEquals(why[running.path], 'subagent record (running)');
  assertEquals(why[open.path], 'an open chat works there');
  assert(result.removed.every((f) => f.bytes > 0), 'a size is logged');
  assert(Deno.readTextFileSync(join(b.state, 'cleanup.log')).includes('disk sweep: removed worktree folder'), 'logged once each');

  // a folder touched in the last hour is not looked at (the real clock here)
  const fresh = worktree(b, 'sub-aaaaaaaa-7');
  const again = await sweepWorktreeFolders(b.state, { dryRun: true });
  assert(again.kept.some((k) => k.path === fresh.path && k.why === 'touched in the last hour'));
  assertEquals(again.would.length, 0);
});

Deno.test('worktree folders: a discarded one (its work kept on studio/discarded/*) goes; helpers go only when merged or discarded', async () => {
  using b = box();
  const kept = worktree(b, 'sub-bbbbbbbb-1');
  write(kept.path, 'draft.txt', 'discarded work\n');
  await keepWork({ path: kept.path, folder: b.project, start: '', branch: kept.branch, title: '', scratchDir: join(b.state, 'tmp') }, 'x');
  const helperMerged = worktree(b, 'helper-cccccccc');
  const helperWorking = worktree(b, 'helper-dddddddd');
  const helper = (id: string, path: string, state: string) => ({
    id, state, project: b.project, worktree: { path, branch: '', base: '', start: '' },
  });
  Deno.writeTextFileSync(
    join(b.state, 'swarm-helpers.json'),
    JSON.stringify({ version: 1, helpers: { c: helper('c', helperMerged.path, 'merged'), d: helper('d', helperWorking.path, 'working') } }),
  );
  const result = await sweepWorktreeFolders(b.state, { now: LATER });
  assertEquals(result.removed.map((f) => f.path).sort(), [kept.path, helperMerged.path].sort());
  assert(exists(helperWorking.path));
  assert(runGit(b.project, 'branch', '--list', 'studio/discarded/x').trim() !== '', 'the discarded work is still on its branch');
});

Deno.test('worktree folders: at most `cap` per pass', async () => {
  using b = box();
  for (let i = 1; i <= 5; i++) worktree(b, `sub-eeeeeeee-${i}`);
  const first = await sweepWorktreeFolders(b.state, { now: LATER, cap: 2 });
  assertEquals(first.removed.length, 2);
  const second = await sweepWorktreeFolders(b.state, { now: LATER, cap: 10 });
  assertEquals(second.removed.length, 3);
});

Deno.test('scratch: old closed chats age out; open and recent ones stay; a link inside is unlinked, never followed', () => {
  using b = box();
  const root = join(b.state, 'scratch');
  const make = (id: string, ageDays: number) => {
    const dir = join(root, id);
    Deno.mkdirSync(dir, { recursive: true });
    write(dir, 'note.txt', 'x'.repeat(100));
    const t = new Date(Date.now() - ageDays * DAY);
    Deno.utimeSync(join(dir, 'note.txt'), t, t);
    Deno.utimeSync(dir, t, t);
    return dir;
  };
  const old = make('old1', 30), openOld = make('open1', 30), recent = make('new1', 2);
  const linked = make('old2', 20);
  Deno.symlinkSync(join(b.project, 'aib-shared'), join(linked, 'link'), { type: Deno.build.os === 'windows' ? 'junction' : 'dir' });
  const t = new Date(Date.now() - 20 * DAY);
  Deno.utimeSync(linked, t, t);
  const result = sweepScratch(b.state, { liveChats: ['open1'] });
  assertEquals(result.removed.map((f) => f.path).sort(), [linked, old].sort());
  assert(exists(openOld) && exists(recent));
  assertEquals(filesOf(join(b.project, 'aib-shared')), ['TASKS.md', 'a.md']);
  assert(result.removed.every((f) => f.bytes >= 100));
});

// ---- WSL: backups of data folders that are no longer used -----------------------------------------------------------------------

type Node = { dir: boolean; link?: boolean; size: number; mtimeMs: number };
class MemFs implements RemoveFs {
  nodes = new Map<string, Node>();
  add(path: string, o: Partial<Node> & { dir?: boolean } = {}): this {
    const parts = path.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const p = '/' + parts.slice(0, i).join('/');
      if (!this.nodes.has(p)) this.nodes.set(p, { dir: true, size: 0, mtimeMs: o.mtimeMs ?? 0 });
    }
    this.nodes.set(path, { dir: o.dir ?? false, size: o.size ?? 100, mtimeMs: o.mtimeMs ?? 0, link: o.link });
    return this;
  }
  lstat(p: string): Promise<FsInfo | null> {
    const n = this.nodes.get(p);
    return Promise.resolve(n ? { isFile: !n.dir && !n.link, isDirectory: n.dir && !n.link, isSymlink: !!n.link, size: n.size, blocks: null, dev: 1, mtimeMs: n.mtimeMs } : null);
  }
  realPath(p: string): Promise<string | null> {
    return Promise.resolve(this.nodes.has(p) ? p : null);
  }
  readDir(p: string): Promise<string[]> {
    return Promise.resolve([...this.nodes.keys()].filter((k) => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map((k) => k.slice(p.length + 1)));
  }
  remove(p: string): Promise<void> {
    if ([...this.nodes.keys()].some((k) => k.startsWith(p + '/'))) return Promise.reject(new Error('not empty'));
    this.nodes.delete(p);
    return Promise.resolve();
  }
  has(p: string) {
    return this.nodes.has(p);
  }
}

Deno.test('WSL old data: only the backups of an unused AIB data folder go; the current folder, recent, in-use and non-AIB folders stay', async () => {
  const ROOT = '/tmp/aib-wsl-test-disk';
  const NOW = Date.UTC(2026, 11, 5);
  const old = NOW - 10 * DAY;
  const fs = new MemFs();
  const cur = `${ROOT}/data-111111111111`, abandoned = `${ROOT}/data-222222222222`, recent = `${ROOT}/data-333333333333`;
  const busy = `${ROOT}/data-444444444444`, strange = `${ROOT}/data-555555555555`, odd = `${ROOT}/notes`, linked = `${ROOT}/data-666666666666`;
  fs.add(ROOT, { dir: true, mtimeMs: old });
  for (const d of [cur, abandoned, busy, linked]) {
    fs.add(d, { dir: true, mtimeMs: old }).add(`${d}/keeper`, { dir: true, mtimeMs: old }).add(`${d}/${BACKUPS}`, { dir: true, mtimeMs: old });
    fs.add(`${d}/${BACKUPS}/p.zip`, { size: 5_000_000, mtimeMs: old });
  }
  fs.nodes.set(`${linked}/${BACKUPS}`, { dir: false, link: true, size: 0, mtimeMs: old });
  fs.nodes.delete(`${linked}/${BACKUPS}/p.zip`);
  fs.add(recent, { dir: true, mtimeMs: NOW - DAY }).add(`${recent}/keeper`, { dir: true, mtimeMs: NOW - DAY }).add(`${recent}/${BACKUPS}`, { dir: true, mtimeMs: old });
  fs.add(`${recent}/${BACKUPS}/p.zip`, { mtimeMs: old });
  fs.add(strange, { dir: true, mtimeMs: old }).add(`${strange}/${BACKUPS}`, { dir: true, mtimeMs: old }); // no AIB marker but backups: still has the marker name
  fs.nodes.delete(`${strange}/${BACKUPS}`);
  fs.add(`${strange}/mine.txt`, { mtimeMs: old }); // not laid out like AIB's
  fs.add(`${odd}/${BACKUPS}/x.zip`, { mtimeMs: old });
  const procs = (): Promise<ProcRow[] | null> => Promise.resolve([{ pid: 9, exe: `${busy}/keeper/AIB-keeper`, cwd: '/', args: [] }]);
  const logs: string[] = [];
  const base = { fs, root: ROOT, current: cur, home: '/home/u', test: true, now: () => NOW, procs, log: (l: string) => logs.push(l) };

  const dry = await tidyOldData({ ...base, dryRun: true });
  assertEquals(dry.removed.map((r) => r.path), [`${abandoned}/${BACKUPS}`]);
  assert(fs.has(`${abandoned}/${BACKUPS}/p.zip`), 'a dry run deletes nothing');

  const done = await tidyOldData(base);
  assertEquals(done.removed, [{ path: `${abandoned}/${BACKUPS}`, bytes: done.removed[0].bytes }]);
  assert(!fs.has(`${abandoned}/${BACKUPS}`), 'backups of the abandoned folder removed');
  assert(fs.has(abandoned) && fs.has(`${abandoned}/keeper`), 'the folder itself and its keeper stay');
  assert(fs.has(`${cur}/${BACKUPS}/p.zip`), 'the current data folder keeps its backups');
  assert(fs.has(`${recent}/${BACKUPS}/p.zip`), 'a folder used in the last 7 days keeps them');
  assert(fs.has(`${busy}/${BACKUPS}/p.zip`), 'a folder a program uses keeps them');
  assert(fs.has(`${odd}/${BACKUPS}/x.zip`) && fs.has(`${strange}/mine.txt`), 'non-AIB folders are untouched');
  assert(fs.has(`${linked}/${BACKUPS}`), 'a link in place of the backups is left');
  assertEquals(logs.length, 1);
  assert(logs[0].includes('data-222222222222'), logs[0]);

  // the program list unreadable: nothing is removed
  fs.add(`${abandoned}/${BACKUPS}/p.zip`, { mtimeMs: old });
  const none = await tidyOldData({ ...base, procs: () => Promise.resolve(null) });
  assertEquals(none.removed, []);
  assert(fs.has(`${abandoned}/${BACKUPS}/p.zip`));
});

Deno.test('worktree folders: a "done" record whose work is in main under other commits is dropped with its folder (branch kept); unlanded and dirty ones stay', async () => {
  using b = box();
  const landed = worktree(b, 'sub-eeeeeeee-1');
  commit(landed.path, 'shipped.txt');
  commit(b.project, 'shipped.txt'); // the same content, other commit: never merged
  const unlanded = worktree(b, 'sub-eeeeeeee-2');
  commit(unlanded.path, 'later.txt');
  const dirty = worktree(b, 'sub-eeeeeeee-3');
  commit(dirty.path, 'dirty.txt');
  commit(b.project, 'dirty.txt');
  write(dirty.path, 'wip.txt', 'not committed\n');
  const rec = (id: string, w: { path: string; branch: string }) => ({ id, state: 'done', chat: 'c', path: w.path, branch: w.branch, folder: b.project, description: id });
  Deno.writeTextFileSync(
    join(b.state, 'subagent-worktrees.json'),
    JSON.stringify({ version: 1, subagents: { a: rec('a', landed), b: rec('b', unlanded), c: rec('c', dirty) } }),
  );
  const dry = await sweepWorktreeFolders(b.state, { now: LATER, dryRun: true });
  assertEquals(dry.would.map((f) => f.path), [landed.path]);
  const result = await sweepWorktreeFolders(b.state, { now: LATER });
  assertEquals(result.removed.map((f) => f.path), [landed.path]);
  assertEquals(result.removed[0].why, 'landed under other commits');
  assert(!exists(landed.path) && hasBranch(b, landed.branch), 'folder gone, branch kept');
  const left = JSON.parse(Deno.readTextFileSync(join(b.state, 'subagent-worktrees.json'))).subagents;
  assertEquals(Object.keys(left).sort(), ['b', 'c']);
  const why = Object.fromEntries(result.kept.map((k) => [k.path, k.why]));
  assertEquals(why[unlanded.path], 'subagent record (done)');
  assertEquals(why[dirty.path], 'uncommitted changes');
  assert(exists(unlanded.path) && exists(dirty.path));
});
