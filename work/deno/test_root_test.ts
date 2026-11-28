import { assert, assertEquals } from './_assert.ts';
import { MARKER, sweepStaleRoots } from '../../tools/test_root.ts';

const SEP = Deno.build.os === 'windows' ? '\\' : '/';

function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

Deno.test('the stale sweep removes only old folders that hold the marker', () => {
  const dir = Deno.makeTempDirSync({ prefix: 'aib-root-sweep-' });
  try {
    for (const name of ['old', 'young', 'foreign']) Deno.mkdirSync(dir + SEP + name);
    for (const name of ['old', 'young']) Deno.writeTextFileSync(dir + SEP + name + SEP + MARKER, '1\n');
    Deno.writeTextFileSync(dir + SEP + 'foreign' + SEP + 'keep.txt', 'not ours');
    Deno.writeTextFileSync(dir + SEP + 'loose-file', 'x');
    const tenHours = new Date(Date.now() - 10 * 3600_000);
    Deno.utimeSync(dir + SEP + 'old' + SEP + MARKER, tenHours, tenHours);
    assertEquals(sweepStaleRoots(4, Date.now(), dir), ['old']);
    assert(!exists(dir + SEP + 'old'));
    assert(exists(dir + SEP + 'young'));
    assert(exists(dir + SEP + 'foreign' + SEP + 'keep.txt'), 'a folder without the marker is never touched');
    assert(exists(dir + SEP + 'loose-file'));
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
