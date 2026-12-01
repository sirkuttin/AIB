import { assert, assertEquals } from './_assert.ts';
import { MARKER, osTemp, sweepStaleRoots, TestRoot, tempEnvFor } from '../../tools/test_root.ts';
import { runFile } from '../../tools/test.ts';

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

Deno.test("a test process the runner starts gets a temp folder inside the run's test root", async () => {
  const saved = Deno.env.get('AIB_TEST_AGENT_TMP');
  const root = new TestRoot(`probe-${crypto.randomUUID().slice(0, 8)}`);
  try {
    const r = await runFile({ file: '_temp_probe.ts' }, ['--no-check'], '');
    assert(r.ok, r.output);
    const low = (p: string) => (Deno.build.os === 'windows' ? p.replaceAll('/', '\\').toLowerCase() : p);
    const made = r.output.match(/PROBE_TEMP=(.*)/)?.[1]?.trim();
    assert(made, r.output);
    const rootReal = Deno.realPathSync(root.path).replace(/^\\\\\?\\/, '');
    assert(low(made).startsWith(low(rootReal + SEP + 'tmp' + SEP)), `${made} is not inside ${rootReal}${SEP}tmp`);
    const tmp = root.tmp;
    assertEquals(r.output.match(/PROBE_ENV=(.*)/)?.[1]?.trim(), `${tmp}|${tmp}|${tmp}`);
    assert(!exists(made), 'the probe removed its own folder');
  } finally {
    root.remove();
    if (saved === undefined) Deno.env.delete('AIB_TEST_AGENT_TMP');
    else Deno.env.set('AIB_TEST_AGENT_TMP', saved);
  }
});

Deno.test('tempEnvFor keeps the real OS temp folder for the build cache', () => {
  const root = Deno.makeTempDirSync({ prefix: 'aib-root-env-' });
  try {
    const env = tempEnvFor(root);
    assertEquals(env.AIB_TEST_OS_TEMP, osTemp());
    assertEquals([env.TEMP, env.TMP, env.TMPDIR], [root + SEP + 'tmp', root + SEP + 'tmp', root + SEP + 'tmp']);
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});
