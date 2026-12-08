/**
 * A chat of any agent that was ended in AIB (listed from its history store, stored_chats_test.ts) opens again by sending a message:
 * the page's Continue is connect {provider, cwd, resume: <session id>}. For OpenCode, Codex and Gemini the reopened chat has the SAME
 * session id, the SAME chat id and goes on in the SAME store; the store of the ended chat now keeps its folder, which is what
 * files it under its project in the list. Real keeper, the fake ACP agent, temp folders.
 */
import { assert, assertEquals } from './_assert.ts';
import { fake, pause, until } from './_connection.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { KeeperLink } from '../../app/server/keeper/link.ts';
import { KeeperClient, keeperBinary, readKeeperInfo } from '../../app/server/keeper/client.ts';
import { pidAlive } from '../../app/server/host/host_client.ts';
import { storedSessions, resetStoredIndex } from '../../app/server/history/stored_chats.ts';

Deno.env.set('AIB_HISTORY_V2', '1');
const T = { sanitizeResources: false, sanitizeOps: false };
const SEP = Deno.build.os === 'windows' ? '\\' : '/';

class Lab {
  readonly dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-stored-reopen-' }));
  readonly state = this.dir + SEP + 'state';
  readonly work = this.dir + SEP + 'work';
  readonly transcript = this.dir + SEP + 'transcript.json';
  readonly aibs: Aib[] = [];
  constructor() {
    Deno.mkdirSync(this.work, { recursive: true });
    Deno.writeTextFileSync(this.transcript, '[]');
  }
  get historyDir(): string {
    return this.state + SEP + 'history';
  }
  aib(): Aib {
    const keeper = new KeeperLink({ dataDir: this.state, orphan: null, extraArgs: ['--exit-after', '2s', '--orphan-after', '30s'] });
    const aib = new Aib({ claudeLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: this.state, port: 0, ownersDir: null }, { keeper, keeperForNew: true });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['fixture'], {}]); // the agent is the fake one: no real OpenCode, Codex or Gemini needed
    aib.connectionFactory = (_command, cwd, provider, options) => new Connection(fake('--replay-file', this.transcript), cwd, provider, options ?? {});
    this.aibs.push(aib);
    return aib;
  }
  async killKeeper(): Promise<void> {
    const info = readKeeperInfo(this.state);
    if (!info || !pidAlive(info.pid)) return;
    try {
      const client = await KeeperClient.connect(info);
      await client.shutdown(true).catch(() => {});
      client.close();
    } catch { /* gone */ }
    await until(() => !pidAlive(info.pid), 'keeper exit', 10).catch(() => Deno.kill(info.pid, 'SIGKILL'));
  }
  async [Symbol.asyncDispose](): Promise<void> {
    for (const s of this.aibs.reverse()) await s.close().catch(() => {});
    await this.killKeeper();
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

for (const provider of ['opencode', 'codex', 'gemini']) {
  Deno.test({
    name: `ended ${provider} chat: listed from its store with its folder, and reopening goes on in the same session, chat and store`,
    ...T,
    async fn() {
      await keeperBinary();
      await using lab = new Lab();
      const a = lab.aib();
      const c = await a.connect(provider, lab.work);
      assertEquals(
        (await a.liveCall('prompt', { id: c.id, text: 'say:hello', clientMessageId: 'm1' }))[0],
        200,
      );
      await until(() => !c.busy && c.events.some((e) => e.kind === 'turn_end'), 'the first turn', 10);
      const id = c.id;
      const session = c.sessionId!;
      // "End this chat's session": the connection closes, the store stays
      await a.liveCall('disconnect', { id });
      await a.close();
      resetStoredIndex();
      const listed = storedSessions(lab.historyDir, { roots: [lab.work], deleted: () => false, known: new Set() });
      assertEquals(listed.length, 1, 'the ended chat is listed from AIB\'s own record');
      assertEquals([listed[0].provider, listed[0].id, listed[0].cwd, listed[0].chat], [provider, session, lab.work, id]);
      assert(String(listed[0].title).includes('say:hello'), String(listed[0].title));
      // sending a message reopens it (the page's Continue)
      const b = lab.aib();
      const r = await b.connect(provider, lab.work, session);
      assertEquals([r.sessionId, r.id], [session, id], 'same session id, same chat id');
      await until(() => r.historyState === 'claimed', 'the store claimed', 10);
      assertEquals([...Deno.readDirSync(lab.historyDir)].filter((e) => e.name.endsWith('.sqlite')).length, 1, 'no second store');
    },
  });
}
