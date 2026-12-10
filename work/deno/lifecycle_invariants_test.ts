/**
 * Slice S0 of the agent work lifecycle (design 2.2, 5): the pure stateOf and the invariant checker.
 *   - stateOf: EVERY (run, work, endedHow, queued messages) combination maps to exactly one of the nine states; the landing rule holds
 *     (only a natural end is finished-unlanded; a stopped, failed or lost job with changes is `stopped`, never auto-landed);
 *   - today's records map to facts (every helper state, every subagent state);
 *   - the checker finds seeded violations (strict) and stays quiet on clean data, reports pending ones without failing;
 *   - the grep invariants I14 and I15 hold for app/server/ now, and the scan finds a planted violation;
 *   - the LEDGER names every invariant of the design.
 */
import { assert, assertEquals } from './_assert.ts';
import { checkInvariants, checkSource, LEDGER } from '../../app/server/lifecycle/invariants.ts';
import { ENDED_HOWS, factsOfHelper, factsOfSubagent, RUNS, stateOf, STATES, WORKS } from '../../app/server/lifecycle/state.ts';
import type { Helper, HelperState } from '../../app/server/swarm/registry.ts';
import type { SubagentRecord } from '../../app/server/subagents/service.ts';
import { assertInvariants, SERVER_ROOT } from './_invariants.ts';

Deno.test('stateOf: every (run, work, endedHow, queued messages) maps to exactly one state, and every state is reachable', () => {
  const seen = new Set<string>();
  let n = 0;
  for (const run of RUNS) {
    for (const work of WORKS) {
      for (const endedHow of ENDED_HOWS) {
        for (const queuedMessages of [0, 1]) {
          seen.add(stateOf({ run, work, endedHow, queuedMessages })); // throws unless exactly one row matches
          n++;
        }
      }
    }
  }
  assertEquals(n, 6 * 6 * 4 * 2);
  assertEquals([...seen].sort(), [...STATES].sort());
  // facts without endedHow (natural) or messages
  assertEquals(stateOf({ run: 'idle', work: 'landed' }), 'landed-idle');
});

Deno.test('stateOf: the landing rule and the table rows of design 2.2', () => {
  // only a natural end is finished-unlanded
  assertEquals(stateOf({ run: 'idle', work: 'unlanded', endedHow: 'natural' }), 'finished-unlanded');
  assertEquals(stateOf({ run: 'closed', work: 'unlanded', endedHow: 'natural' }), 'finished-unlanded');
  for (const how of ['stopped', 'failed', 'lost'] as const) {
    assertEquals(stateOf({ run: 'stopped', work: 'unlanded', endedHow: how }), 'stopped', `${how}: stopped with its work kept`);
    assertEquals(stateOf({ run: 'closed', work: 'unlanded', endedHow: how }), 'stopped', `${how}: never auto-lands`);
  }
  assertEquals(stateOf({ run: 'stopped', work: 'none' }), 'stopped');
  assertEquals(stateOf({ run: 'stopped', work: 'not-landed', endedHow: 'stopped' }), 'stopped');
  // landing: idle, closed, or working with messages queued; working otherwise; waiting and starting win
  assertEquals(stateOf({ run: 'idle', work: 'landing' }), 'landing');
  assertEquals(stateOf({ run: 'closed', work: 'landing' }), 'landing');
  assertEquals(stateOf({ run: 'working', work: 'landing', queuedMessages: 1 }), 'landing');
  assertEquals(stateOf({ run: 'working', work: 'landing', queuedMessages: 0 }), 'working');
  assertEquals(stateOf({ run: 'waiting', work: 'landing', queuedMessages: 1 }), 'waiting-for-input');
  assertEquals(stateOf({ run: 'starting', work: 'landed' }), 'starting');
  // not-landed, landed-idle, closed
  assertEquals(stateOf({ run: 'idle', work: 'not-landed' }), 'not-landed');
  assertEquals(stateOf({ run: 'closed', work: 'not-landed' }), 'not-landed');
  for (const work of ['landed', 'none', 'discarded'] as const) {
    assertEquals(stateOf({ run: 'idle', work }), 'landed-idle');
    assertEquals(stateOf({ run: 'closed', work }), 'closed');
  }
});

const HELPER_STATES: HelperState[] = ['starting', 'working', 'waiting', 'done', 'merged', 'stopped', 'failed', 'discarded'];

function helper(id: string, fields: Record<string, unknown> = {}): Helper {
  return <Helper> <unknown> {
    id,
    title: id,
    project: '/p',
    parent: { live: 'main-1', lasting: 'claude:sm' },
    chat: { live: '', lasting: '', provider: 'codex', model: '', mode: 'auto' },
    brief: { goal: '', owns: [], avoid: [] },
    state: 'working',
    reason: '',
    createdAt: 1,
    turnEndedAt: '',
    cursor: 0,
    reports: [],
    merge: null,
    notes: [],
    worktree: { path: '', branch: '', base: '', start: '' },
    ...fields,
  };
}

Deno.test('today -> facts: every helper state and every subagent state maps; a merged helper is not a run state', () => {
  for (const state of HELPER_STATES) {
    for (
      const extra of [{}, { kind: 'subagent' }, { listed: true }, { landing: { what: 'merge', job: 0, explicit: true } }, {
        merge: { undo: { revert: 'x', at: 1 }, again: null },
      }]
    ) {
      stateOf(factsOfHelper(helper('h', { state, ...extra }), true)); // throws when a combination maps to no state
    }
  }
  // the owner's bug: a listed lead that landed job 1 is idle and landed (it takes the next job), not closed
  const lead = helper('lead', {
    state: 'merged',
    listed: true,
    merge: { tipBefore: '', landed: '', commits: 1, at: 1, undo: null, again: null },
  });
  assertEquals(stateOf(factsOfHelper(lead, true)), 'landed-idle');
  // a failed or stopped helper keeps its work and never auto-lands
  assertEquals(stateOf(factsOfHelper(helper('f', { state: 'failed' }))), 'stopped');
  assertEquals(stateOf(factsOfHelper(helper('s', { state: 'stopped' }))), 'stopped');
  assertEquals(stateOf(factsOfHelper(helper('d', { state: 'done' }), true)), 'finished-unlanded');
  assertEquals(stateOf(factsOfHelper(helper('x', { state: 'discarded' }))), 'closed');
  const sub = (state: string) => <SubagentRecord> <unknown> { id: 'r', state };
  assertEquals(factsOfSubagent(sub('spare')), null);
  assertEquals(factsOfSubagent(sub('prepared')), null);
  for (const state of ['preparing', 'running', 'user-hook', 'done', 'stopped']) stateOf(factsOfSubagent(sub(state))!);
  assertEquals(stateOf(factsOfSubagent(sub('stopped'))!), 'stopped');
  assertEquals(stateOf(factsOfSubagent(sub('done'))!), 'finished-unlanded');
});

function stateWith(helpers: Record<string, Helper>, subagents: Record<string, unknown> = {}): string {
  const dir = Deno.makeTempDirSync({ prefix: 'aib-invariants-' });
  Deno.writeTextFileSync(`${dir}/swarm-helpers.json`, JSON.stringify({ version: 1, helpers }));
  Deno.writeTextFileSync(`${dir}/subagent-worktrees.json`, JSON.stringify({ version: 1, subagents }));
  return dir;
}

Deno.test('checkInvariants: clean data passes; seeded violations are found (strict) and pending ones do not fail by default', () => {
  const now = 10_000;
  const good = stateWith({
    a: helper('a', { chat: { live: 'ca', lasting: 'codex:a', provider: 'codex', model: '', mode: '' } }),
    // a sub-helper whose parent is another helper: the chain ends at the main chat
    b: helper('b', { parent: { live: 'ca', lasting: 'codex:a' }, state: 'done' }),
  });
  try {
    const report = checkInvariants(good, null, { now });
    assertEquals([report.violations, report.pending, report.items], [[], [], 2]);
    assertEquals(report.states.working, 1);
    assertInvariants(good);
  } finally {
    Deno.removeSync(good, { recursive: true });
  }

  const link = { live: 'cx', lasting: 'codex:x', provider: 'codex', model: '', mode: '' };
  const link2 = { live: 'cy', lasting: 'codex:y', provider: 'codex', model: '', mode: '' };
  const bad = stateWith({
    orphan: helper('orphan', { parent: { live: '', lasting: '' } }),
    x: helper('x', { chat: link, parent: { live: 'cy', lasting: 'codex:y' } }),
    y: helper('y', { chat: link2, parent: { live: 'cx', lasting: 'codex:x' } }),
    gone: helper('gone', { state: 'discarded', landing: { what: 'merge', job: 0, explicit: true } }),
    lead: helper('lead', { state: 'merged', listed: true, ended: { at: 5, why: 'helper finished', processes: 0 } }),
    slow: helper('slow', { state: 'starting', createdAt: 1 }),
    weird: helper('weird', { state: 'nonsense' }),
  });
  try {
    const strict = checkInvariants(bad, null, { now, strict: true });
    const found = strict.violations.map((v) => `${v.id}:${v.item}`).sort();
    assertEquals(found, ['I13:orphan', 'I13:x', 'I13:y', 'I3:gone', 'I7:lead', 'I8:slow', 'STATE:weird'].sort());
    // default: the enforced slices' rows fail (S0, S2, S4: I8 now); the S1 row (I7) is still pending
    const normal = checkInvariants(bad, null, { now, strict: false });
    assertEquals(normal.violations.map((v) => v.id).sort(), ['I13', 'I13', 'I13', 'I3', 'I8', 'STATE']);
    assertEquals(normal.pending.map((v) => v.id).sort(), ['I7']);
    let thrown = '';
    try {
      assertInvariants(bad);
    } catch (error) {
      thrown = String(error);
    }
    assert(thrown.includes('lifecycle invariants broken') && thrown.includes('I13') && thrown.includes('I3'), thrown);
  } finally {
    Deno.removeSync(bad, { recursive: true });
  }

  // with a live list: a working chat whose session is gone
  const lost = stateWith({
    w: helper('w', { state: 'working', chat: { live: 'gone-1', lasting: '', provider: 'codex', model: '', mode: '' } }),
  });
  try {
    const r = checkInvariants(lost, { connections: [{ id: 'other' }] }, { now, strict: true });
    assertEquals(r.violations.map((v) => v.id), ['I8']);
    assertEquals(checkInvariants(lost, { connections: [{ id: 'gone-1' }] }, { now, strict: true }).violations, []);
  } finally {
    Deno.removeSync(lost, { recursive: true });
  }
});

Deno.test('I14 and I15: app/server/ has no `git worktree remove` call and no git spawn outside gitCommand; the scan finds a planted one', () => {
  assertEquals(checkSource(SERVER_ROOT), []);
  const dir = Deno.makeTempDirSync({ prefix: 'aib-source-scan-' });
  try {
    Deno.mkdirSync(`${dir}/worktrees`);
    Deno.writeTextFileSync(
      `${dir}/worktrees/bad.ts`,
      [
        "await git(['worktree', 'remove', '--force', path], project);",
        "const p = new Deno.Command(" + "'git', { args: ['status'] });",
        "// await git(['worktree', 'remove', path]) in a comment is fine",
        "const deny = 'git worktree remove';",
      ].join('\n'),
    );
    const found = checkSource(dir).map((v) => v.id).sort();
    assertEquals(found, ['I14', 'I15']);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test('LEDGER: names every invariant of the design (I1-I15, STATE) with the slice that enforces it', () => {
  const ids = LEDGER.map((row) => row.id);
  for (
    const id of ['I1', 'I2', 'I3', 'I4', 'I4b', 'I5', 'I5b', 'I6', 'I7', 'I8', 'I9', 'I10', 'I11', 'I12', 'I13', 'I14', 'I15', 'STATE']
  ) {
    assert(ids.includes(id), `${id} is in the ledger`);
  }
  assertEquals(new Set(ids).size, ids.length);
});

Deno.test('I2: an open session whose subagent control is not in force is a violation (enforced since S4); a closed one and a proven one are not', () => {
  const dir = stateWith({});
  try {
    const off = { id: 'c1', provider: 'opencode', closed: false, control: { kind: 'deny', ok: false, why: 'OPENCODE_CONFIG_CONTENT does not deny the task tool' } };
    const report = checkInvariants(dir, { connections: [off, { ...off, id: 'c2', closed: true }, { ...off, id: 'c3', control: { kind: 'deny', ok: true, why: '' } }] }, { now: 1 });
    assertEquals(report.violations.map((v) => `${v.id}:${v.item}`), ['I2:c1'], 'enforced without strict mode');
    assert(report.violations[0].message.includes('opencode') && report.violations[0].message.includes('deny'));
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});
