/**
 * Real WSL (AIB_WSL_E2E=<distro>; ignored without it): a chat in the distro keeps its own model, mode and effort through the stale
 * restart and through ending the session and opening it again (chat_picks_e2e_test.ts, the WSL variant). The fake agent runs with the
 * distro's node; a new agent process answers session/load with its defaults, so only AIB sending the saved picks again keeps them.
 */
import { assert, assertEquals } from './_assert.ts';
import { until } from './_connection.ts';
import { cleanRoot, KEY, prepareRoot, readyHost, ROOT, T } from './_wsl_e2e.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { refOf } from '../../app/server/platform/location.ts';
import { picksOf } from '../../app/server/state/chat_picks.ts';

type Json = Record<string, unknown>;
const PICKS = { model: 'terra-5', mode: 'plan', effort: 'high' };

Deno.test({
  name: 'wsl e2e: a chat in the distro keeps its model, mode and effort through the stale restart and a reopen',
  ...T,
  async fn() {
    const state = Deno.makeTempDirSync({ prefix: 'aib-wsl-picks-e2e-' });
    await prepareRoot();
    let a: Aib | null = null;
    const said = (c: Connection) => c.events.filter((e) => e.kind === 'update').map((e) => JSON.stringify((e.data as Json).update)).join('\n');
    let n = 0;
    const agentRuns = async (c: Connection) => {
      await until(() => !c.busy && c.ready, 'idle', 30);
      await c.prompt('settings?', `m-settings-${++n}`);
      await until(() => !c.busy && /Fixture settings/.test(said(c)), 'the settings answer', 30);
      const all = [...said(c).matchAll(/Fixture settings: model=([\w.-]*) mode=([\w.-]*) effort=([\w.-]*)/g)];
      const last = all[all.length - 1];
      return { model: last[1], mode: last[2], effort: last[3] };
    };
    try {
      await readyHost();
      const ref = refOf({ kind: 'wsl', distro: KEY, linuxPath: `${ROOT}/repo` });
      a = new Aib({ stateDir: state, port: 0, ownersDir: null });
      a.ownerProbe = () => null;
      a.connectionFactory = (_command, cwd, provider, options) =>
        new Connection(['node', `${ROOT}/fake_acp.mjs`, '--cancel-aware', '--models', '--claude-modes'], cwd, provider, {
          ...options,
          wsl: options?.wsl ? { ...options.wsl, program: '/usr/bin/node' } : options?.wsl,
        });
      const c = await a.connect('claude', ref, null, { picks: PICKS });
      assertEquals(await agentRuns(c), PICKS);
      a.served!.tools(c.id, ['publish']);
      assertEquals(await a.staleScan(), [c.id]);
      const next = a.connections.get(c.id)!;
      assert(next !== c && next.ready);
      assertEquals(await agentRuns(next), PICKS, 'after the stale restart');
      assertEquals(picksOf(next.settings), PICKS);
      const sessionId = next.sessionId!;
      await a.liveCall('disconnect', { id: next.id });
      const again = await a.connect('claude', ref, sessionId, { continueAnyway: true });
      assertEquals(await agentRuns(again), PICKS, 'after ending the session and opening it again');
    } finally {
      await a?.close().catch(() => {});
      await cleanRoot();
      Deno.removeSync(state, { recursive: true });
    }
  },
});
