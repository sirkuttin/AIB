/** Run by test_root_test.ts through the runner's runFile (not collected: no _test.ts name): prints where Deno.makeTempDir puts a folder. */
Deno.test('probe: where a temp folder goes', () => {
  const dir = Deno.makeTempDirSync({ prefix: 'aib-probe-' });
  try {
    console.log(`PROBE_TEMP=${Deno.realPathSync(dir)}`);
    console.log(`PROBE_ENV=${Deno.env.get('TEMP')}|${Deno.env.get('TMP')}|${Deno.env.get('TMPDIR')}`);
  } finally {
    Deno.removeSync(dir);
  }
});
