/**
 * The one-time note to a project's main chats when aib-shared crosses its limit (review/service.ts crossingNote, swarm/service.ts
 * #watchBudget). Temp folders only; a WSL project runs through a fake host whose `review.*` calls are the real helper methods.
 *   - fires once when the size crosses the limit, not again while it stays over (it is remembered on disk, so a restart is quiet too)
 *   - after the size drops under the limit it can fire again at the next crossing
 *   - the swarm poll tells every main chat of the project one line in front of its next prompt (prompt-context), closed chats none
 *   - WSL: the same, the size measured inside the distro
 */
import { assert, assertEquals } from './_assert.ts';
import { agentTempDirSync } from './_agent_tmp.ts';
import * as osp from '../../app/server/platform/ospath.ts';
import * as service from '../../app/server/review/service.ts';
import { reviewRoutes } from '../../app/server/web/review_routes.ts';
import { projectKey } from '../../app/server/desktop/project_delete.ts';
import type { WebContext } from '../../app/server/web/server.ts';
import { BUDGET_EVERY_S, Swarm } from '../../app/server/swarm/service.ts';
import { setDistroSource, setWslHostResolver } from '../../app/server/wsl/access.ts';
import { type HelperMethods, WslHelperError, type WslHost } from '../../app/server/wsl/contract.ts';
import { reviewMethods } from '../../app/server/wsl/helper/review.ts';

type Json = Record<string, unknown>;
const T = { sanitizeResources: false, sanitizeOps: false };
const MB = 1024 * 1024;

const base = () => Deno.realPathSync(agentTempDirSync('aib-review-note-')).replace(/^\\\\\?\\/, '');

function put(root: string, rel: string, size: number): void {
  const path = osp.join(root, ...rel.split('/'));
  Deno.mkdirSync(osp.dirname(path), { recursive: true });
  Deno.writeFileSync(path, new Uint8Array(size));
}
const drop = (root: string, rel: string) => Deno.removeSync(osp.join(root, ...rel.split('/')));

Deno.test({
  ...T,
  name: 'crossingNote: once per crossing, remembered across restarts, again only after the size has been under the limit',
  async fn() {
    const dir = base();
    const state = osp.join(dir, 'state');
    const project = osp.join(dir, 'alpha');
    const shared = osp.join(project, 'aib-shared');
    put(shared, 'TASKS.md', 100);
    service.setBudgetMb(state, project, 1);
    const look = async () => service.crossingNote(state, project, await service.reviewState(state, project, true));
    assertEquals(await look(), null, 'under the limit: nothing');
    put(shared, 'review/big.mp4', 3 * MB);
    const line = await look();
    assert(line !== null && line.startsWith('aib-shared is 3 MB (limit 1 MB)') && line.includes('$AIB_REVIEW') && line.includes('Move…'), String(line));
    assertEquals(await look(), null, 'still over: not again');
    assertEquals(await look(), null);
    drop(shared, 'review/big.mp4');
    assertEquals(await look(), null, 'back under: nothing, and the flag is cleared');
    put(shared, 'review/big2.mp4', 3 * MB);
    assert((await look()) !== null, 'crossed again: told again');
    assertEquals(await look(), null);
    // raising the limit clears it as well
    service.setBudgetMb(state, project, 100);
    assertEquals(await look(), null);
    service.setBudgetMb(state, project, 1);
    assert((await look()) !== null, 'limit lowered under the size: a new crossing');
  },
});

class Host {
  calls: { name: string; body: Json }[] = [];
  chats: Json[] = [];
  liveList() {
    return Promise.resolve({ instanceId: 'x', connections: this.chats });
  }
  liveState() {
    return Promise.resolve(null);
  }
  liveCall(name: string, body: unknown): Promise<[number, unknown]> {
    this.calls.push({ name, body: body as Json });
    return Promise.resolve([200, {}]);
  }
}

Deno.test({
  ...T,
  name: 'swarm poll: each main chat of the project gets one prompt-context line per crossing; nothing while under; no steer',
  async fn() {
    const dir = base();
    const state = osp.join(dir, 'state');
    const project = osp.join(dir, 'alpha');
    const other = osp.join(dir, 'beta');
    Deno.mkdirSync(other, { recursive: true });
    Deno.mkdirSync(state, { recursive: true });
    const shared = osp.join(project, 'aib-shared');
    service.setBudgetMb(state, project, 1);
    const host = new Host();
    host.chats = [
      { id: 'c1', cwd: project, projectRoot: project },
      { id: 'c2', cwd: project, projectRoot: project },
      { id: 'c3', cwd: other, projectRoot: other },
      { id: 'gone', cwd: project, projectRoot: project, closed: true },
    ];
    const swarm = new Swarm({ stateDir: state, host, settings: {} as never });
    let now = 1_000_000;
    swarm.clock = () => now;
    const step = async () => {
      now += (BUDGET_EVERY_S + 1) * 1000;
      service.forgetState(project);
      await swarm.poll();
    };
    put(shared, 'TASKS.md', 100);
    await step();
    assertEquals(host.calls.length, 0, 'under the limit: nobody is told');
    put(shared, 'review/big.mp4', 3 * MB);
    await step();
    assertEquals(host.calls.map((c) => [c.name, c.body.id]), [['prompt-context', 'c1'], ['prompt-context', 'c2']]);
    assert(String(host.calls[0].body.line).includes('limit 1 MB'));
    await step();
    await step();
    assertEquals(host.calls.length, 2, 'not again while over');
    drop(shared, 'review/big.mp4');
    await step();
    put(shared, 'review/big.mp4', 3 * MB);
    await step();
    assertEquals(host.calls.length, 4, 'again after it went under and crossed again');
    // a poll inside the interval does not even look
    host.calls.length = 0;
    drop(shared, 'review/big.mp4');
    await swarm.poll();
    assertEquals(host.calls.length, 0);
  },
});

class Distro {
  readonly base = base();
  win = (linux: string) => this.base + linux.replaceAll('/', '\\');
}

class FakeHost implements WslHost {
  readonly distro = 'Ubuntu';
  state: WslHost['state'] = 'ready';
  readonly note = '';
  readonly link = null;
  readonly helperVersion = 'test';
  readonly methods;
  constructor(d: Distro) {
    this.methods = reviewMethods({ home: () => Promise.resolve('/home/u'), resolve: d.win });
  }
  async call<M extends keyof HelperMethods>(method: M, params: HelperMethods[M]['params']): Promise<HelperMethods[M]['result']> {
    if (this.state !== 'ready') throw new WslHelperError('Ubuntu stopped', 'stopped');
    const h = (this.methods as Record<string, (p: Json) => Promise<unknown>>)[method];
    if (!h) throw new WslHelperError('No method ' + method, 'no_method');
    return await h(params as Json) as never;
  }
  env() {
    return Promise.resolve({});
  }
  onOpenUrl() {
    return () => {};
  }
  start() {
    return Promise.resolve();
  }
  reconnect() {
    return Promise.resolve();
  }
}

Deno.test({
  ...T,
  name: 'WSL: the size is measured in the distro and the note fires once per crossing there too',
  async fn() {
    const d = new Distro();
    const host = new FakeHost(d);
    setWslHostResolver((n) => (n === 'ubuntu' ? host : null));
    setDistroSource(() => Promise.resolve([{ name: 'Ubuntu', version: 2 } as never]));
    try {
      const ref = 'wsl://ubuntu/home/u/app';
      const state = osp.join(base(), 'winstate');
      const shared = osp.join(d.win('/home/u/app'), 'aib-shared');
      put(shared, 'TASKS.md', 100);
      service.setBudgetMb(state, ref, 1);
      const look = async () => service.crossingNote(state, ref, await service.reviewState(state, ref, true));
      assertEquals(await look(), null);
      put(shared, 'review/big.mp4', 3 * MB);
      assert((await look())?.includes('limit 1 MB'));
      assertEquals(await look(), null, 'not again');
      drop(shared, 'review/big.mp4');
      assertEquals(await look(), null);
      put(shared, 'review/big.mp4', 3 * MB);
      assert((await look()) !== null, 'again at the next crossing');
      // through the swarm poll
      const hostApi = new Host();
      hostApi.chats = [{ id: 'w1', cwd: ref, projectRoot: ref }];
      const swarm = new Swarm({ stateDir: state, host: hostApi, settings: {} as never });
      service.setBudgetMb(state, ref, 100);
      await look(); // under: cleared
      service.setBudgetMb(state, ref, 1);
      swarm.clock = () => 5_000_000;
      await swarm.poll();
      assertEquals(hostApi.calls.map((c) => [c.name, c.body.id]), [['prompt-context', 'w1']]);
    } finally {
      setWslHostResolver(null as never);
      setDistroSource(null as never);
    }
  },
});

// ---- the Settings row: change the limit, the warning appears and disappears --------------------------------------------------------------

Deno.test({
  ...T,
  name: 'settings row: changing the limit through the review route makes the warning appear and disappear; blank goes back to 500 MB; bad numbers are refused',
  async fn() {
    const dir = base();
    const state = osp.join(dir, 'state');
    const project = osp.join(dir, 'alpha');
    put(osp.join(project, 'aib-shared'), 'review/big.png', 3 * MB);
    const ctx = {
      token: 'tok',
      stateDir: state,
      addedProjects: { public: () => ({ added: { [projectKey(project)]: { path: project } } }) },
    } as unknown as WebContext;
    const ask = (url: string, init?: RequestInit) => new Request(url, { ...init, headers: { 'X-Studio-Token': 'tok' } });
    const get = async () => {
      const url = new URL('http://127.0.0.1/api/live/review?' + new URLSearchParams({ project }));
      return (await reviewRoutes().get('GET /api/live/review')!(ctx, url, null, ask(url.href))) as [number, Json];
    };
    const set = async (mb: unknown) => {
      const url = new URL('http://127.0.0.1/api/live/review');
      return (await reviewRoutes().get('POST /api/live/review')!(ctx, url, { project, op: 'budget', mb }, ask(url.href, { method: 'POST' }))) as [number, Json];
    };
    let [status, body] = await get();
    assertEquals([status, body.over, body.budgetMb], [200, false, 500]);
    [status, body] = await set(2);
    assertEquals([status, body.over, body.budgetMb], [200, true, 2]);
    [status, body] = await set(10);
    assertEquals([status, body.over, body.budgetMb], [200, false, 10]);
    [status, body] = await set(null);
    assertEquals([status, body.over, body.budgetMb], [200, false, 500]);
    [status] = await set(0);
    assertEquals(status, 409);
    [status] = await set('lots');
    assertEquals(status, 400);
  },
});
