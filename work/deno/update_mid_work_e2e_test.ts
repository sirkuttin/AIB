/**
 * Lifecycle S4, scenario update_mid_work_e2e (agent-work-lifecycle design 9, I2 and I10): the owner updates AIB while an agent works.
 * For every agent with a subagent control (the full tier: Claude, Codex, Gemini, OpenCode; and Copilot, Kilo, Vibe), a real keeper holds
 * the chat, the first AIB goes away mid-turn (a feed update), and a new AIB takes the chat over:
 *   - the turn keeps working, and after the take-over its subagent control is IN FORCE: hooks restored, fence in place, or (OpenCode,
 *     Kilo, Copilot, Vibe) proven from the record the keeper stored with the spawn (lifecycle/control.ts), never assumed;
 *   - the launch really carried the deny (the fake agent writes the environment it got), the live list says `control.ok`, and the
 *     invariant checker (I2) agrees;
 *   - a chat whose stored record has NO proof (what an older AIB left) is "unproven": its whole turn holds a landing, it is not
 *     restarted mid-turn, it restarts once with its control when idle, and the new session is proven.
 * Real keeper (built from keeper/ with Go), the fake ACP agent, temp folders, no windows.
 */
import { assert, assertEquals } from './_assert.ts';
import { fake, pause, until } from './_connection.ts';
import { withEnv } from './_agents.ts';
import { assertInvariants } from './_invariants.ts';
import { makeRepo, runGit } from './_worktree_fixtures.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { KeeperLink } from '../../app/server/keeper/link.ts';
import { keeperBinary, KeeperClient, readKeeperInfo } from '../../app/server/keeper/client.ts';
import { pidAlive } from '../../app/server/host/host_client.ts';
import { subagentControlOf } from '../../app/server/agents/agent_table.ts';
import { withLaunchDeny } from '../../app/server/acp/launch_deny.ts';
import { nativeOffAgent, nativeOffCommand } from '../../app/server/subagents/native_off.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === 'windows' ? '\\' : '/';

/** The agents with a control, per tier (design 6). Gemini's fence and Claude/Codex's hooks come from the connect setup. */
const AGENTS = ['claude', 'codex', 'gemini', 'opencode', 'copilot', 'kilo', 'vibe'] as const;

class Lab {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-update-mid-' }));
  readonly state = this.dir + SEP + 'state';
  readonly work = makeRepo(this.dir + SEP + 'work');
  readonly aibs: Aib[] = [];
  /** The launches of the fake agents: [provider, the command AIB gave, the env file this one wrote]. */
  readonly launches: { provider: string; launch: string[]; envFile: string }[] = [];
  readonly #restore = withEnv({
    AGENT_STUDIO_ALLOW_REAL_AGENT: '1', // the launch command is not a fixture, so the agents' own rules (flags, deny) apply
    FAKE_ACP_IGNORE_UNKNOWN: '1', // the fake takes the real agents' flags (--acp, --deny-tool=...) without complaint
    VIBE_HOME: this.dir + SEP + 'vibe-home', // Vibe's own config is read: an empty folder of ours, never the owner's
  });
  /** An "older AIB": the spawn leaves no proof of its control in the chat note. */
  noProof = false;

  constructor() {
    Deno.mkdirSync(this.dir + SEP + 'vibe-home', { recursive: true });
    runGit(this.work, 'config', 'user.name', 't');
    runGit(this.work, 'config', 'user.email', 't@t');
  }

  aib(provider: string): Aib {
    const keeper = new KeeperLink({ dataDir: this.state, orphan: null, extraArgs: ['--exit-after', '2s', '--orphan-after', '30s'] });
    const aib = new Aib({ claudeLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: this.state, port: 0, ownersDir: null }, { keeper, keeperForNew: true });
    aib.ownerProbe = () => null;
    aib.settings.worktreePerChat = () => false;
    aib.agentLaunch = () => {
      // what the agent's launch looks like before AIB adds its flags (a Copilot or Maki program that takes --acp / acp)
      const agent = nativeOffAgent(provider);
      return Promise.resolve([agent === 'copilot' ? ['copilot', '--acp'] : agent === 'maki' ? ['maki', 'acp'] : ['agent'], {}]);
    };
    aib.connectionFactory = (launch, cwd, p, options) => {
      const envFile = this.dir + SEP + `env-${this.launches.length + 1}.json`;
      this.launches.push({ provider: p, launch: [...launch], envFile });
      // the real agents' flags are part of the command (the proof reads them); the fake takes them and ignores them
      const flags = launch.filter((a) => a.startsWith('--') && a.includes('=')).concat(launch.filter((a) => a.startsWith('--') && !a.includes('=')));
      const c = new Connection([...fake('--cancel-aware', '--held-turn', '--not-claude'), ...flags], cwd, p, {
        ...(options ?? {}),
        env: { ...(options?.env ?? {}), FAKE_ACP_ENV_FILE: envFile },
      });
      if (this.noProof) c.$proveSpawn = () => {}; // an older AIB left no proof in the note
      return c;
    };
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

  envOf(file: string): Json | null {
    try {
      return JSON.parse(Deno.readTextFileSync(file)) as Json;
    } catch {
      return null;
    }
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

async function working(lab: Lab, aib: Aib, provider: string): Promise<{ c: Connection; gate: string }> {
  const c = await aib.connect(provider, lab.work, null, {});
  await until(() => c.ready, `${provider} ready`, 20);
  const gate = lab.dir + SEP + `gate-${provider}`;
  void c.prompt(`gate:${gate}`, 'm-gate').catch(() => {});
  await until(() => c.busy, `${provider}: the turn runs`, 15);
  await until(() => c.events.some((e) => e.kind === 'user'), `${provider}: the prompt is recorded`, 15);
  await pause(800); // the keeper has the prompt and the agent's first lines before the "update"
  return { c, gate };
}

for (const provider of AGENTS) {
  const control = subagentControlOf(provider);
  Deno.test({
    name: `update mid work (${provider}, ${control}): the turn survives the take-over and its control is in force, proven`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab();
      const a = lab.aib(provider);
      const { c, gate } = await working(lab, a, provider);
      const before = c.controlState();
      assert(before.ok, `${provider}: control in force before the update (${before.why})`);
      assertEquals(before.control, control);
      // what the launch really carried, read from the process (not from AIB's own bookkeeping)
      const launched = lab.envOf(lab.launches[0].envFile);
      if (control === 'deny') {
        const names = provider === 'kilo' ? ['KILO_CONFIG_CONTENT', 'OPENCODE_CONFIG_CONTENT'] : ['OPENCODE_CONFIG_CONTENT'];
        for (const n of names) {
          const config = JSON.parse(String(launched?.[n])) as Json;
          assertEquals((config.permission as Json).task, 'deny', `${provider}: ${n} denies the task tool in the spawn env`);
        }
      }
      if (control === 'env-off') assertEquals(launched?.VIBE_DISABLED_TOOLS, '["task"]');
      if (control === 'off-flag') {
        const command = c.command;
        assert(command.some((x) => x.startsWith('--excluded-tools') || x.startsWith('--disallowed-tools')), `${provider}: its off flag is in the launch command`);
      }

      await lab.crash(a); // the update: the old AIB is gone, the agent keeps working in the keeper
      const b = lab.aib(provider);
      assertEquals(await b.adoptKeeper(), 1);
      const r = b.connections.get(c.id)!;
      assert(r && r !== c && r.adopted && !r.closed, 'the chat was taken over');
      assert(r.busy, 'the turn is still running after the take-over');
      // the record the control is read from came back too (not "not decided")
      if (control === 'hooks') assert(r.subagentHooks, `${provider}: its hooks record was restored from the note`);
      if (control === 'fence') assert(r.geminiSubagents, `${provider}: its fence was restored`);
      const after = r.controlState();
      assert(after.ok, `${provider}: control in force after the take-over (${after.why})`);
      assertEquals(r.controlUnproven, '', 'nothing is unproven');
      assertEquals(r.landingFacts().subagentsNone, control === 'none', 'its target is held only for the usual reasons');
      // the proof of a config control came back from the keeper's stored record
      if (control === 'deny' || control === 'env-off' || control === 'off-flag') assert(r.controlProof?.ok, `${provider}: proof read back from the spawn record`);
      const live = (await b.liveList()) as { connections: Json[] };
      const entry = live.connections.find((x) => x.id === r.id) as { control: Json };
      assertEquals(entry.control.ok, true);
      assertInvariants(lab.state, live as never);
      // the update changes nothing for the turn: it ends normally
      Deno.writeTextFileSync(gate, 'go');
      await until(() => !r.busy, `${provider}: the turn ends`, 15);
      assertInvariants(lab.state, (await b.liveList()) as never);
    },
  });
}

for (const provider of ['opencode', 'copilot', 'vibe'] as const) {
  Deno.test({
    name: `update mid work (${provider}): a chat an older AIB left with no proof of its control is unproven, holds its target for the whole turn, and restarts with the control when idle`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab();
      lab.noProof = true; // the first AIB is "older": its note carries no proof
      const a = lab.aib(provider);
      const { c, gate } = await working(lab, a, provider);
      await lab.crash(a);
      lab.noProof = false;
      const b = lab.aib(provider);
      assertEquals(await b.adoptKeeper(), 1);
      const r = b.connections.get(c.id)!;
      assert(r.busy && r.adopted, 'taken over mid-turn');
      assert(!r.controlState().ok, 'no proof: the control cannot be shown to be in force');
      assert(r.controlUnproven.length > 0, 'it is marked unproven');
      assertEquals(r.landingFacts().subagentsNone, true, 'its target is held for its whole turn until it is proven');
      assertEquals(b.staleWhy(r).includes('control'), true);
      const unproven = (await b.liveList() as { connections: Json[] }).connections.find((x) => x.id === r.id) as { control: Json };
      assertEquals(unproven.control.ok, false);
      assertEquals(await b.staleScan(), [], 'mid-turn: never restarted while it works');
      assert(b.connections.get(r.id) === r);
      Deno.writeTextFileSync(gate, 'go');
      await until(() => !r.busy, 'the turn ends', 15);
      assertEquals(await b.staleScan(), [r.id], 'idle: restarted once with its control');
      const next = b.connections.get(r.id)!;
      assert(next !== r && next.ready && !next.adopted, 'a fresh session under the same chat id');
      assert(next.controlState().ok && next.controlUnproven === '', 'the new session has its control in force, proven');
      const notes = next.events.filter((e) => e.kind === 'studio_note').map((e) => String((e.data as Json).message));
      assert(notes.some((n) => n.includes('subagent control')), `the chat says why it restarted: ${notes.join(' | ')}`);
      assertEquals(await b.staleScan(), [], 'not restarted again');
      assertInvariants(lab.state, (await b.liveList()) as never);
    },
  });
}

Deno.test('update mid work: the launch of Copilot and Maki gets its off flag and every deny flag (the proof reads them)', () => {
  const copilot = withLaunchDeny('copilot', nativeOffCommand('copilot', ['copilot', '--acp'])!);
  assert(copilot.includes('--excluded-tools=task,run_dynamic_workflow,dynamic_workflows_manage'));
  assert(copilot.some((a) => a.startsWith('--deny-tool=shell(git worktree remove')));
});
