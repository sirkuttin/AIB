/**
 * Scenario chat_picks_e2e (owner bug 2026-12-10: "I started a chat with Fable. It keeps reverting back to Opus. I think it is
 * happening when I update AIB."): a chat's own model, mode and effort belong to the chat. Whatever starts its agent again, they go
 * in again before the chat is ready, and the agent itself (not only AIB's bookkeeping) is asked what it runs:
 *   (a) an AIB update takes the chat over from the keeper
 *   (b) the stale-tools / stale-hooks restart when the chat is idle (Continue path)
 *   (c) the session is ended and the person sends a message (the chat opens again from its saved record)
 *   (e) a saved model the agent no longer offers is SAID in the chat, never a silent fall back
 * for a Claude chat (Fable-like non-default model, mode plan, effort high) and a Codex chat (non-default model, mode, effort).
 * Real keeper (built from keeper/ with Go), the fake ACP agent (a new process answers session/load with ITS defaults, like the real
 * adapters), temp folders, no windows. The invariant checker runs at the end of every scenario.
 * (d) is the Codex half of the loop below; (f) the WSL variant is the last test (real distro: AIB_WSL_E2E=<distro>, ignored without).
 */
import { assert, assertEquals } from './_assert.ts';
import { fake, pause, until } from './_connection.ts';
import { withEnv } from './_agents.ts';
import { assertInvariants } from './_invariants.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { KeeperLink } from '../../app/server/keeper/link.ts';
import { keeperBinary, KeeperClient, readKeeperInfo } from '../../app/server/keeper/client.ts';
import { pidAlive } from '../../app/server/host/host_client.ts';
import * as artifactKeys from '../../app/server/artifacts/keys.ts';
import { picksOf } from '../../app/server/state/chat_picks.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === 'windows' ? '\\' : '/';

/** What each agent family is started with, and the picks a person made on the New chat page (not the fake's defaults). */
const SETUPS = {
  claude: {
    flags: ['--cancel-aware', '--models', '--claude-modes'],
    picks: { model: 'terra-5', mode: 'plan', effort: 'high' },
    defaults: { model: 'sol-6-1', mode: 'default', effort: 'medium' },
  },
  codex: {
    flags: ['--cancel-aware', '--codex-modes', 'v2.6'],
    picks: { model: 'orion-2', mode: 'agent-full-access', effort: 'low' },
    defaults: { model: 'sol-6-1', mode: 'read-only', effort: 'medium' },
  },
} as const;
type Provider = keyof typeof SETUPS;

class Lab {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-chat-picks-' }));
  readonly state = this.dir + SEP + 'state';
  readonly work = this.dir + SEP + 'work';
  readonly aibs: Aib[] = [];
  readonly #restore = withEnv({ AGENT_STUDIO_ALLOW_REAL_AGENT: '1', FAKE_ACP_IGNORE_UNKNOWN: '1' });

  constructor(readonly provider: Provider) {
    Deno.mkdirSync(this.work, { recursive: true });
  }

  aib(): Aib {
    const keeper = new KeeperLink({ dataDir: this.state, orphan: null, extraArgs: ['--exit-after', '2s', '--orphan-after', '30s'] });
    const aib = new Aib({ claudeLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: this.state, port: 0, ownersDir: null }, { keeper });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['agent'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) => new Connection(fake(...SETUPS[this.provider].flags), cwd, provider, options);
    this.aibs.push(aib);
    return aib;
  }

  /** The AIB stops without a word (a feed update replaces it): its chats keep running in the keeper. */
  async crash(aib: Aib): Promise<void> {
    aib.keeper!.disconnect();
    for (const c of aib.connections.values()) c.sessionLease?.release();
    aib.reconnectStop.set();
    await aib.historyClient()?.shutdown().catch(() => {});
  }

  async [Symbol.asyncDispose](): Promise<void> {
    for (const s of this.aibs.reverse()) await s.close().catch(() => {});
    const info = readKeeperInfo(this.state);
    if (info && pidAlive(info.pid)) {
      try {
        const client = await KeeperClient.connect(info);
        await client.shutdown(true).catch(() => {});
        client.close();
      } catch { /* gone */ }
      await until(() => !pidAlive(info.pid), 'keeper exit', 5).catch(() => Deno.kill(info.pid, 'SIGKILL'));
    }
    this.#restore();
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

async function list(aib: Aib, id: string): Promise<void> {
  const key = artifactKeys.issue(id)!;
  const answer = await aib.artifactMcpHttp().tunneled(key, id, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assertEquals(answer.status, 200);
}

const said = (c: Connection) => c.events.filter((e) => e.kind === 'update').map((e) => JSON.stringify((e.data as Json).update)).join('\n');
const notes = (c: Connection) => c.events.filter((e) => e.kind === 'studio_note').map((e) => String((e.data as Json).message));

let asked = 0;
/** What the AGENT says it runs (a prompt it answers from its own state), as {model, mode, effort}. */
async function agentRuns(c: Connection): Promise<Record<string, string>> {
  await until(() => !c.busy && c.ready, 'the chat is idle', 15);
  const n = ++asked;
  await c.prompt('settings?', `m-settings-${n}`);
  await until(() => !c.busy, 'the settings answer', 15);
  const all = [...said(c).matchAll(/Fixture settings: model=([\w.-]*) mode=([\w.-]*) effort=([\w.-]*)/g)];
  assert(all.length > 0, 'the agent answered settings?');
  const last = all[all.length - 1];
  return { model: last[1], mode: last[2], effort: last[3] };
}

/** A chat the person made on the New chat page with non-default picks, that has talked, in a folder with a keeper. */
async function openChat(lab: Lab, aib: Aib): Promise<Connection> {
  const s = SETUPS[lab.provider];
  const c = await aib.connect(lab.provider, lab.work, null, { picks: s.picks });
  await list(aib, c.id);
  assertEquals(c.pickResults.map((r) => r.ok), [true, true, true], 'the New chat picks were taken');
  assertEquals(await agentRuns(c), s.picks, 'the agent runs the picks');
  return c;
}

function assertKept(c: Connection, runs: Record<string, string>, provider: Provider, where: string): void {
  const s = SETUPS[provider];
  assertEquals(runs, s.picks, `${where}: the agent itself runs the chat's own picks, not its defaults (${JSON.stringify(s.defaults)})`);
  assertEquals(picksOf(c.settings), s.picks, `${where}: the chips (the settings the page shows) say the real values`);
}

for (const provider of Object.keys(SETUPS) as Provider[]) {
  Deno.test({
    name: `chat picks (${provider}): an AIB update takes the chat over and it still runs its own model, mode and effort`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab(provider);
      const a = lab.aib();
      const c = await openChat(lab, a);
      await lab.crash(a);
      const b = lab.aib();
      assertEquals(await b.adoptKeeper(), 1);
      const r = b.connections.get(c.id)!;
      assert(r && r !== c && r.adopted && !r.closed, 'taken over');
      assertKept(r, await agentRuns(r), provider, 'after the take-over');
      assertInvariants(lab.state, (await b.liveList()) as never);
    },
  });

  Deno.test({
    name: `chat picks (${provider}): a take-over with matching picks applies nothing; a differing pick applies only that one`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab(provider);
      const a = lab.aib();
      const c = await openChat(lab, a);
      await lab.crash(a);
      const b = lab.aib();
      assertEquals(await b.adoptKeeper(), 1);
      const r = b.connections.get(c.id)!;
      assertEquals(r.pickResults, [], 'matching picks: nothing applied on the take-over');
      assertKept(r, await agentRuns(r), provider, 'after a matching take-over');
      await lab.crash(b);
      const d = lab.aib();
      d.chatPicks.set(provider, c.sessionId!, { effort: SETUPS[provider].defaults.effort });
      assertEquals(await d.adoptKeeper(), 1);
      const r2 = d.connections.get(c.id)!;
      assertEquals(r2.pickResults.map((x) => x.kind), ['effort'], 'only the differing pick is applied');
      assertEquals(await agentRuns(r2), { ...SETUPS[provider].picks, effort: SETUPS[provider].defaults.effort });
    },
  });

  Deno.test({
    name: `chat picks (${provider}): the stale idle restart (new AIB tools, hooks, control) keeps the chat's model, mode and effort`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab(provider);
      const a = lab.aib();
      const c = await openChat(lab, a);
      a.served!.tools(c.id, ['publish', 'update', 'list']); // an update: another tool list than this AIB serves now
      assertEquals(a.staleWhy(c), ['tools']);
      assertEquals(await a.staleScan(), [c.id], 'the scan restarts it');
      const next = a.connections.get(c.id)!;
      assert(next !== c && c.closed && next.ready && !next.closed, 'replaced by a new agent process under the same chat id');
      assertKept(next, await agentRuns(next), provider, 'after the restart');
      assertInvariants(lab.state, (await a.liveList()) as never);
    },
  });

  Deno.test({
    name: `chat picks (${provider}): a later change is the chat's own from then on, through an update take-over and a restart`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab(provider);
      const a = lab.aib();
      const c = await openChat(lab, a);
      // the person changes the model in the chat (the chip), then an update: take-over, then a restart
      await a.liveCall('config', { id: c.id, configId: 'model', value: 'atlas-1' });
      await lab.crash(a);
      const b = lab.aib();
      assertEquals(await b.adoptKeeper(), 1);
      const r = b.connections.get(c.id)!;
      assertEquals((await agentRuns(r)).model, 'atlas-1');
      b.served!.tools(r.id, ['publish']);
      assertEquals(await b.staleScan(), [r.id]);
      const next = b.connections.get(r.id)!;
      const runs = await agentRuns(next);
      assertEquals(runs, { ...SETUPS[provider].picks, model: 'atlas-1' }, 'the changed model and the other picks survive both');
      assertInvariants(lab.state, (await b.liveList()) as never);
    },
  });

  Deno.test({
    name: `chat picks (${provider}): ending the session and sending a message opens the chat again with its model, mode and effort`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab(provider);
      const a = lab.aib();
      const c = await openChat(lab, a);
      const sessionId = c.sessionId!;
      await a.liveCall('disconnect', { id: c.id });
      assert(c.closed, 'the session ended');
      const next = await a.connect(provider, lab.work, sessionId, { continueAnyway: true });
      assertKept(next, await agentRuns(next), provider, 'after reopening');
      assertInvariants(lab.state, (await a.liveList()) as never);
    },
  });

  Deno.test({
    name: `chat picks (${provider}): a chat made before AIB saved picks keeps what it runs through its first restart`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab(provider);
      const a = lab.aib();
      const c = await openChat(lab, a);
      // an older AIB left no record: forget it, then an update take-over sees the chat as it runs (it is still on its picks)
      delete a.chatPicks.chats[`${provider}:${c.sessionId}`];
      await lab.crash(a);
      const b = lab.aib();
      assertEquals(await b.adoptKeeper(), 1);
      const r = b.connections.get(c.id)!;
      assertEquals(b.chatPicks.get(provider, r.sessionId!), SETUPS[provider].picks, 'the take-over saved what the chat runs');
      b.served!.tools(r.id, ['publish']);
      assertEquals(await b.staleScan(), [r.id]);
      assertKept(b.connections.get(r.id)!, await agentRuns(b.connections.get(r.id)!), provider, 'after the first restart');
    },
  });

  Deno.test({
    name: `chat picks (${provider}): a saved model the agent no longer offers is said in the chat, the rest still goes back`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab(provider);
      const a = lab.aib();
      const c = await openChat(lab, a);
      a.chatPicks.set(provider, c.sessionId!, { model: 'gone-9' });
      a.served!.tools(c.id, ['publish']);
      assertEquals(await a.staleScan(), [c.id]);
      const next = a.connections.get(c.id)!;
      const runs = await agentRuns(next);
      assertEquals(runs.model, SETUPS[provider].defaults.model, 'the agent runs its own model');
      assertEquals(runs.mode, SETUPS[provider].picks.mode, 'the other picks went back');
      const told = notes(next).filter((n) => n.includes('Could not put this chat')).join(' | ');
      assert(told.includes('model') && told.includes('gone-9') && told.includes('sol-6-1'), `the chat says it: ${told}`);
      assertEquals(a.chatPicks.get(provider, c.sessionId!)!.model, 'gone-9', 'the record is kept (a model that comes back is used again)');
    },
  });
}
