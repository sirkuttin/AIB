/**
 * Every agent's sign-in probe goes through the test auth guard (parity audit 2026-12: sign-in launches were unguarded, so a test that
 * checked sign-in status could run a real CLI against the owner's account). Nothing here starts a process: the refusal comes first.
 */
import { assert, assertEquals, assertThrows } from './_assert.ts';
import { Handshake } from '../../app/server/agents/signin.ts';
import { BETA_AGENTS } from '../../app/server/agents/beta_catalog.ts';
import { signinStatus } from '../../app/server/wsl/helper/signin_status.ts';
import { signinReadProblem } from '../../app/server/acp/test_auth_guard.ts';

const IDS = ['claude', 'codex', ...BETA_AGENTS.map((a) => a.id)];

function underTest<T>(fn: () => T): T {
  const was = Deno.env.get('AGENT_STUDIO_TEST');
  Deno.env.set('AGENT_STUDIO_TEST', '1');
  try {
    return fn();
  } finally {
    if (was === undefined) Deno.env.delete('AGENT_STUDIO_TEST');
    else Deno.env.set('AGENT_STUDIO_TEST', was);
  }
}

for (const id of IDS) {
  Deno.test(`sign-in probe of ${id} is refused under test (no stub, no key)`, () => {
    underTest(() => {
      for (const command of [[id], [`/real/bin/${id}`, '--acp']]) {
        assert(assertThrows(() => new Handshake(command, {}, id), Error).message.includes('Test auth guard'));
      }
    });
  });
}

Deno.test('WSL sign-in status reads no real home under test, and still reads a temp home', () => {
  underTest(() => {
    const rows = signinStatus(['claude', 'codex', 'opencode'], {}, '/home/someone');
    for (const row of rows) {
      assertEquals(row.state, 'unknown');
      assert((row.note ?? '').includes('Test auth guard'));
    }
    assert(signinReadProblem('/home/someone', true) !== null);
    assertEquals(signinReadProblem('/home/someone', false), null);
    const tmp = Deno.makeTempDirSync();
    try {
      assertEquals(signinReadProblem(tmp, true), null);
    } finally {
      Deno.removeSync(tmp, { recursive: true });
    }
  });
});
