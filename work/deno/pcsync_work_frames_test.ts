/** Work together mode: the work frame's validator (server/pcsync/work/frames.ts) and the hello's `caps`. */
import { assert, assertEquals } from './_assert.ts';
import { parseFrame } from '../../app/server/pcsync/frames.ts';

const RUN = 'studio-pc.run-0001';
const start = { kind: 'job', project: 'proj-12345678', at: 'a'.repeat(40), base: 'b'.repeat(40), cwd: 'sub/dir', where: 'sub/dir' };
const msg = (over: Record<string, unknown> = {}, data: Record<string, unknown> = start) =>
  JSON.stringify({ t: 'work', m: 'msg', run: RUN, seq: 1, op: 'work.start', data, ...over });

Deno.test('work frame: cwd and base are allowed in a work frame, and still refused in a file-sync item', () => {
  const ok = parseFrame(msg());
  assert(ok.ok, JSON.stringify(ok));
  const batch = parseFrame(JSON.stringify({ t: 'batch', id: 'b1', items: [{ op: 'stat', area: 'shared', path: 'a.md', cwd: 'x' }] }));
  assert(!batch.ok);
});

Deno.test('work frame: structure is checked (run id, seq, op, data shape, size, keys, depth)', () => {
  for (
    const bad of [{ run: 'x' }, { run: '../../etc/passwd' }, { seq: 0 }, { seq: 1.5 }, { op: 'file.state' }, { op: 'Work.start' }, {
      data: [],
    }, { data: null }]
  ) {
    assert(!parseFrame(msg(bad)).ok, JSON.stringify(bad));
  }
  assert(!parseFrame(msg({}, { ...start, kind: 'shell' })).ok, 'bad kind');
  assert(!parseFrame(msg({}, { ...start, at: 'main' })).ok, 'at must be a commit');
  assert(!parseFrame(msg({}, { ...start, cwd: '/etc' })).ok, 'cwd is never absolute');
  assert(!parseFrame(msg({}, { ...start, cwd: 'a/../b' })).ok, 'no dot segments');
  assert(!parseFrame(msg({}, { ...start, ['bad key']: 1 })).ok, 'key names are limited');
  assert(!parseFrame(msg({}, { ...start, deep: { a: { b: { c: { d: { e: { f: 1 } } } } } } })).ok, 'depth is limited');
  assert(!parseFrame(msg({}, { ...start, text: 'x'.repeat(9000) })).ok, 'text is limited');
  const many: Record<string, number> = {};
  for (let i = 0; i < 700; i++) many['k' + i] = i;
  assert(!parseFrame(msg({}, { ...start, many })).ok, 'node count is limited');
  const big = Array.from({ length: 12 }, () => 'y'.repeat(7000));
  assert(!parseFrame(msg({}, { ...start, big })).ok, 'a message is at most 64 KB of data');
});

Deno.test('work frame: an op nobody knows parses (the receiver refuses it; the link is not dropped); blob refs are checked', () => {
  assert(parseFrame(msg({ op: 'work.futureop' }, { anything: 1 })).ok);
  const blob = (b: Record<string, unknown>) => parseFrame(msg({ op: 'work.blob' }, b));
  assert(blob({ id: 'a'.repeat(32), size: 10, sha: 'c'.repeat(64) }).ok);
  assert(!blob({ id: 'short', size: 10, sha: 'c'.repeat(64) }).ok);
  assert(!blob({ id: 'a'.repeat(32), size: 0, sha: 'c'.repeat(64) }).ok);
  assert(!blob({ id: 'a'.repeat(32), size: 10, sha: 'nope' }).ok);
});

Deno.test('work frame: ack, refuse and digest', () => {
  assert(parseFrame(JSON.stringify({ t: 'work', m: 'ack', run: RUN, seq: 3 })).ok);
  assert(!parseFrame(JSON.stringify({ t: 'work', m: 'ack', run: RUN })).ok);
  assert(parseFrame(JSON.stringify({ t: 'work', m: 'refuse', run: RUN, seq: 1, reason: 'off' })).ok);
  assert(!parseFrame(JSON.stringify({ t: 'work', m: 'refuse', run: RUN, seq: 1, reason: 'because' })).ok);
  const run = { run: RUN, state: 'open', out: 2, in: 1 };
  assert(parseFrame(JSON.stringify({ t: 'work', m: 'digest', runs: [run] })).ok);
  assert(!parseFrame(JSON.stringify({ t: 'work', m: 'digest', runs: [{ ...run, state: 'Open!' }] })).ok);
  assert(!parseFrame(JSON.stringify({ t: 'work', m: 'digest', runs: Array.from({ length: 501 }, () => run) })).ok);
  assert(!parseFrame(JSON.stringify({ t: 'work', m: 'nope' })).ok);
});

Deno.test('hello caps: listed, deduplicated, bounded; an old hello without caps still parses', () => {
  const hello = (extra: Record<string, unknown>) =>
    parseFrame(JSON.stringify({ t: 'hello', v: 1, name: 'x', host: 'x.ts.net', ...extra }), true);
  const old = hello({});
  assert(old.ok && old.value.t === 'hello' && old.value.caps === undefined);
  const withCaps = hello({ caps: ['work1', 'work1'] });
  assert(withCaps.ok && withCaps.value.t === 'hello');
  assertEquals((withCaps.value as { caps?: string[] }).caps, ['work1']);
  assert(!hello({ caps: 'work1' }).ok);
  assert(!hello({ caps: ['Work 1'] }).ok);
  assert(!hello({ caps: Array.from({ length: 17 }, (_, i) => 'c' + i) }).ok);
});
