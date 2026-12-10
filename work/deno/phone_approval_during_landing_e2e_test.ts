/**
 * Agent work lifecycle S2 (design 3.3, review R9, invariant I5b): while a landing holds a folder, no edit or shell call starts there.
 * The chat that works in the folder asks to edit a file while a helper lands into the same folder; the person approves from the PHONE
 * (POST /api/remote/permission -> the host's `permission` op) or from the DESKTOP (the page's permission call). The answer is shown
 * as given, but it reaches the agent only when the landing lets go (seconds), so the edit starts after the landing. The same one
 * place (Connection.$answerPermission) serves an allow rule. Read-only requests and a cancel are never held. The pre-tool hook of an
 * agent whose calls need no approval waits for the landing the same way.
 *
 * Before S2 an answer written to the agent at once, so the edit raced `git` in the folder the landing was changing.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { makeRepo } from './_worktree_fixtures.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { holdForLanding } from '../../app/server/host/landing_hold.ts';
import { pathOf } from '../../app/server/state/paths.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };

class Box {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-phone-landing-' }));
  readonly state = pathOf(this.dir, 'state');
  readonly project = makeRepo(pathOf(this.dir, 'proj'));
  readonly aib: Aib;

  constructor() {
    const aib = new Aib({ stateDir: this.state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) =>
      new Connection([NODE, FAKE_UNIQUE, '--models'], cwd, provider, { ...(options ?? {}), env: { ...(options?.env ?? {}), PYTHONUTF8: '1' } });
    this.aib = aib;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.aib.close().catch(() => {});
    for (let i = 0; i < 20; i++) {
      try {
        Deno.removeSync(this.dir, { recursive: true });
        return;
      } catch {
        await pause(200);
      }
    }
  }
}

const editRequest = (n: number): Json => ({
  sessionId: 's',
  toolCall: { toolCallId: `edit-${n}`, kind: 'edit', title: `Edit src/a${n}.ts`, rawInput: { file_path: `src/a${n}.ts` }, status: 'pending' },
  options: [{ optionId: 'allow_once', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }],
});
const readRequest = (): Json => ({
  sessionId: 's',
  toolCall: { toolCallId: 'read-1', kind: 'read', title: 'Read src/a.ts', status: 'pending' },
  options: [{ optionId: 'allow_once', name: 'Yes', kind: 'allow_once' }],
});

/** A request of the agent arrives (as session/request_permission does), the writes to the agent are collected. */
function arrive(c: Connection, rpc: string, params: Json): string {
  c.$permissionCard({ id: rpc }, params);
  return [...c.permissions.keys()].at(-1)!;
}

const answersOf = (writes: Json[]) => writes.filter((w) => (w.result as Json | undefined)?.outcome).map((w) => String(w.id));

Deno.test({
  ...T,
  name: 'phone_approval_during_landing: the phone and the desktop answers to an edit request are held until the landing lets go; the edit starts after it',
  async fn() {
    await using box = new Box();
    const c = await box.aib.connect('claude', box.project, null, {});
    await until(() => !c.busy, 'idle', 15);
    const writes: Json[] = [];
    const real = c.write.bind(c);
    c.write = ((message: unknown, once?: string) => {
      if ((message as Json).result) writes.push(message as Json);
      else real(message, once);
    }) as typeof c.write;

    // the helper's landing holds the folder (what the Swarm does: the host's landing-lock op)
    const lock = await box.aib.liveCall('landing-lock', { id: c.id, lock: 'L1', owner: 'swarm:h1', title: 'Helper one', ttlMs: 60_000 });
    assertEquals((lock[1] as Json).ok, true);

    // the chat asks to edit while the landing runs; the person answers on the phone
    const k1 = arrive(c, 'rpc-phone', editRequest(1));
    const phone = await box.aib.liveCall('permission', { id: c.id, key: k1, option: 'allow_once' }); // /api/remote/permission
    assertEquals(phone[0], 200);
    assertEquals(c.permissions.has(k1), false, 'the card shows as answered');
    // the same from the desktop
    const k2 = arrive(c, 'rpc-desktop', editRequest(2));
    c.permission(k2, 'allow_once');
    assertEquals(answersOf(writes), [], 'neither answer reached the agent: no edit starts during the landing');
    assertEquals(c.$heldAnswers.length, 2);

    // read-only calls and a cancel are never held
    const kr = arrive(c, 'rpc-read', readRequest());
    c.permission(kr, 'allow_once');
    const kc = arrive(c, 'rpc-cancel', editRequest(3));
    c.permission(kc, null);
    assertEquals(answersOf(writes), ['rpc-read', 'rpc-cancel']);

    // an allow rule answers through the same place
    c.$answerPermission('rpc-rule', { outcome: 'selected', optionId: 'allow_once' }, editRequest(4));
    assertEquals(c.$heldAnswers.length, 3);

    // the landing lets go: the held answers are delivered, in order, once
    assertEquals((await box.aib.liveCall('landing-release', { id: c.id, lock: 'L1' }))[1], { ok: true });
    assertEquals(answersOf(writes), ['rpc-read', 'rpc-cancel', 'rpc-phone', 'rpc-desktop', 'rpc-rule']);
    assertEquals(c.$heldAnswers.length, 0);
    // after the landing nothing is held
    const k5 = arrive(c, 'rpc-after', editRequest(5));
    c.permission(k5, 'allow_once');
    assertEquals(answersOf(writes).at(-1), 'rpc-after');
  },
});

Deno.test({
  ...T,
  name: "phone_approval_during_landing: a call that needs no approval waits in the agent's pre-tool hook until the landing lets go; a read or a subagent call never waits",
  async fn() {
    await using box = new Box();
    const c = await box.aib.connect('claude', box.project, null, {});
    await until(() => !c.busy, 'idle', 15);
    assertEquals(await holdForLanding(box.aib, c.id, 'Edit', false, 5000), undefined, 'no landing: it passes at once');
    assertEquals(c.landingLock('L1', 'swarm:h1', 'Helper one', 60_000), '');
    const t0 = Date.now();
    await holdForLanding(box.aib, c.id, 'Read', false, 5000);
    await holdForLanding(box.aib, c.id, 'Edit', true, 5000); // a subagent works in its own worktree
    assert(Date.now() - t0 < 1000, 'a read and a subagent call never wait');
    let passed = false;
    const waiting = holdForLanding(box.aib, c.id, 'Bash', false, 5000).then(() => (passed = true));
    await pause(300);
    assertEquals(passed, false, 'the shell call waits while the landing holds the folder');
    c.landingRelease('L1');
    await waiting;
    assert(passed && Date.now() - t0 < 4000, 'it goes the moment the landing lets go');
    // bounded: a landing that never lets go does not hold a call past the bound
    assertEquals(c.landingLock('L2', 'swarm:h2', 'Helper two', 60_000), '');
    const t1 = Date.now();
    await holdForLanding(box.aib, c.id, 'Write', false, 400);
    assert(Date.now() - t1 >= 350 && Date.now() - t1 < 3000, 'the wait is bounded');
    c.landingRelease('L2');
  },
});
