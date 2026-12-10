/**
 * A chat is never started without its subagent hooks (owner bug 2026-12-08: reconnect workers kept reopening chats while AIB closed
 * for an update; their hook setup threw "This AIB is closed", the chat ran hookless in the keeper).
 *   - connect() during a release/close starts nothing
 *   - a hook setup that throws fails the connect (a Claude chat), no connection is made
 * Take-over of a hookless chat: stale_restart_test.ts. Headless; temp folders.
 */
import { assert, assertEquals, assertRejects } from './_assert.ts';
import { gitCommand } from '../../tools/git_env.ts';
import { fake } from './_connection.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { keeperBinary } from '../../app/server/keeper/client.ts';
import { KeeperLink } from '../../app/server/keeper/link.ts';

const T = { sanitizeResources: false, sanitizeOps: false };

function lab(): { dir: string; state: string; project: string; aib: Aib; made: number[] } {
  const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-hooks-closed-' }));
  const state = dir + '/state';
  const project = dir + '/project';
  Deno.mkdirSync(project, { recursive: true });
  const git = (...args: string[]) => gitCommand({ args, cwd: project, stdout: 'null', stderr: 'null' }).outputSync();
  git('init', '-q');
  Deno.writeTextFileSync(project + '/a.txt', 'a');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const keeper = new KeeperLink({ dataDir: state, orphan: null, extraArgs: ['--exit-after', '2s', '--orphan-after', '30s'] });
  const aib = new Aib({ claudeLauncher: import.meta.filename!, nodeCommand: 'node', stateDir: state, port: 0, ownersDir: null }, { keeper });
  aib.ownerProbe = () => null;
  const made: number[] = [];
  aib.connectionFactory = (_c, cwd, provider, options) => {
    made.push(1);
    return new Connection(fake('--rich', '--not-claude'), cwd, provider, options);
  };
  return { dir, state, project, aib, made };
}

Deno.test({
  name: 'connect while AIB is released does nothing: no chat is made',
  ...T,
  async fn() {
    await keeperBinary();
    const l = lab();
    try {
      await l.aib.release();
      const error = await assertRejects(() => l.aib.connect('claude', l.project, 'a16e40ca-0000-0000-0000-000000000000', { auto: true }));
      assert(error.message.includes('closing'), error.message);
      assertEquals(l.made.length, 0);
    } finally {
      await l.aib.close().catch(() => {});
      try { Deno.removeSync(l.dir, { recursive: true }); } catch { /* the keeper exits by itself in 2s */ }
    }
  },
});

Deno.test({
  name: 'a Claude hook setup that throws fails the connect: the chat never runs hookless',
  ...T,
  async fn() {
    await keeperBinary();
    Deno.env.set('AIB_TEST_PREPARE_FIXTURES', '1');
    const l = lab();
    try {
      let calls = 0;
      l.aib.artifactMcpHttp = () => {
        calls++;
        throw new Error('hook server broke');
      };
      const error = await assertRejects(() => l.aib.connect('claude', l.project, null, {}));
      assert(error.message.includes('subagent hooks'), error.message);
      assert(calls > 0, 'the hook setup ran (Git Bash and the keeper program were found)');
      assertEquals(l.made.length, 0, 'no connection was made');
      assertEquals(l.aib.connections.size, 0);
    } finally {
      Deno.env.delete('AIB_TEST_PREPARE_FIXTURES');
      await l.aib.close().catch(() => {});
      try { Deno.removeSync(l.dir, { recursive: true }); } catch { /* the keeper exits by itself in 2s */ }
    }
  },
});
