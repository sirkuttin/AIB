/**
 * Work together mode, the transport foundation (server/pcsync/work/, link.ts hello caps). Two in-process AIB servers on one machine
 * (_pcsync_fixture.ts: temp state folders, fake Tailscale, Serve stand-in), loopback only, ports from the OS.
 * Covered: capability announce and gating (an older peer never gets a work frame; a work frame from a peer that did not announce is a
 * bad frame), delivery in order with acks, the per-PC switch (off by default, enforced by the receiver, mutual-trust wording stored,
 * reports on a run this PC started need no switch), a persisted outbox that survives a restart of both sides, duplicates handled once
 * (also across a restart), retry after a dropped link and after lost acks, digest reconciliation (a lost frame without a link drop, a
 * state difference after a "sleep"), bounds, and the blob route (auth, Range, resume after an interruption with sha256, checksum
 * mismatch, size cap).
 */
import { assert, assertEquals } from './_assert.ts';
import { closeAll, type Node, paired, serveHeaders, TEST_FILES, tokenToA, until } from './_pcsync_fixture.ts';
import type { PcSyncOptions } from '../../app/server/pcsync/service.ts';
import type { WorkMsg } from '../../app/server/pcsync/work/frames.ts';
import { WorkError } from '../../app/server/pcsync/work/channel.ts';
import { BlobError, type BlobFetch } from '../../app/server/pcsync/work/blobs.ts';
import { tempDir } from './_remote_fixture.ts';

const OPTS = { sanitizeOps: false, sanitizeResources: false };
const WORK: NonNullable<PcSyncOptions['work']> = {
  timings: { tickMs: 60, backoffMin: 120, backoffMax: 300, digestMs: 300 },
  blobRetryMs: 20,
};
const START = { kind: 'job', project: 'proj-12345678', at: 'a'.repeat(40), cwd: 'sub/dir', base: 'b'.repeat(40), template: 'render' };
const OPS = ['work.start', 'work.event', 'work.finish', 'work.stop', 'work.blob'];

const pidOf = (n: Node) => n.s.ctx.pcsync.peers.list()[0].id;
const work = (n: Node) => n.s.ctx.pcsync.work;
/** Handlers that record every message they get (into `into`, which survives a restart of the node). */
function sink(n: Node, into: WorkMsg[] = []): WorkMsg[] {
  for (const op of OPS) work(n).on(op, (_p, m) => void into.push(m));
  return into;
}
const connected = (n: Node) => n.s.ctx.pcsync.links.state(pidOf(n)) === 'connected';
const bothUp = (a: Node, b: Node) => until('both linked', () => connected(a) && connected(b));
function cutLink(...nodes: Node[]) {
  for (const n of nodes) {
    for (const c of [...n.sockets]) {
      try {
        c.close();
      } catch { /* closed */ }
    }
  }
}
const enqueue = (n: Node, run: string, op: string, data: Record<string, unknown>) => work(n).enqueue(pidOf(n), run, op, data);
const idle = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pairedWork(extra: Partial<PcSyncOptions> = {}): Promise<[Node, Node]> {
  return await paired(TEST_FILES, { work: WORK, ...extra });
}

// ---- capability announce and gating --------------------------------------------------------------------------------------------------
Deno.test({
  ...OPTS,
  name:
    'caps: both AIBs announce work1; an older peer never gets a work frame, and a work frame from a peer that did not announce is a bad frame',
  async fn() {
    const [a, b] = await pairedWork();
    try {
      await bothUp(a, b);
      assertEquals(a.s.ctx.pcsync.links.peerCaps(pidOf(a)), ['work1']);
      assertEquals(b.s.ctx.pcsync.links.peerCaps(pidOf(b)), ['work1']);
      assert(work(a).status(pidOf(a)).canWork);

      // B becomes "an older AIB": a program that says hello without caps and would drop the link on a frame it does not know
      b.s.ctx.pcsync.links.stop();
      await until('A lost its link', () => !connected(a));
      // queued while there is no link (A cannot know yet); nothing is sent to the old peer later
      work(b).setAllow(pidOf(b), true);
      enqueue(a, 'studio-pc.old-0001', 'work.start', START);
      const ws = new WebSocket(`ws://127.0.0.1:${(a.front.addr as Deno.NetAddr).port}/pcsync/sync`);
      const seen: string[] = [];
      const closed = new Promise<number>((resolve) => (ws.onclose = (e) => resolve(e.code)));
      ws.onmessage = (e) => seen.push(String(e.data));
      await new Promise((r) => (ws.onopen = r));
      ws.send(JSON.stringify({ t: 'hello', v: 1, token: tokenToA(b), name: 'ubuntu-pc', host: b.name }));
      await until('A linked to the old peer', () => connected(a));
      assertEquals(a.s.ctx.pcsync.links.peerCaps(pidOf(a)), []);
      await idle(700); // several retry ticks and a digest interval
      assert(seen.length >= 1 && seen.every((s) => JSON.parse(s).t !== 'work'), `old peer saw: ${seen.join(' | ')}`);
      assertEquals(work(a).status(pidOf(a)).queued, 1, 'the message waits');
      assert(!work(a).status(pidOf(a)).canWork);
      // with the link up and no announcement, enqueue says so at once
      let error: unknown;
      try {
        enqueue(a, 'studio-pc.old-0002', 'work.start', START);
      } catch (e) {
        error = e;
      }
      assert(error instanceof WorkError && error.code === 'peer_cannot');
      assert(connected(a), 'the link stayed up');
      // a work frame from a peer that never announced work1 is refused like any unknown frame
      ws.send(JSON.stringify({ t: 'work', m: 'ack', run: 'studio-pc.old-0001', seq: 1 }));
      assertEquals(await closed, 4400);
    } finally {
      await closeAll([a, b]);
    }
  },
});

// ---- delivery, the switch, scope -----------------------------------------------------------------------------------------------------
Deno.test({
  ...OPTS,
  name:
    'switch: off by default so the start is refused; on, messages arrive in order and are acked; reports on your own run need no switch',
  async fn() {
    const [a, b] = await pairedWork();
    try {
      await bothUp(a, b);
      const gotB = sink(b);
      const gotA = sink(a);
      const refused: string[] = [];
      work(a).hooks = { onRefused: (_p, run, reason) => void refused.push(`${run}:${reason}`) };
      work(b).hooks = { onRefused: (_p, run, reason) => void refused.push(`B:${run}:${reason}`) };

      assertEquals(work(b).allowed(pidOf(b)), false, 'off by default');
      enqueue(a, 'studio-pc.job-0001', 'work.start', START);
      await until('refused', () => refused.length >= 1);
      assertEquals(refused, ['studio-pc.job-0001:off']);
      assertEquals(gotB.length, 0);
      assertEquals(work(a).runs(pidOf(a))[0].state, 'refused');
      assertEquals(work(a).status(pidOf(a)).queued, 0);

      // the owner turns it on in B's own window; the stored record carries the mutual-trust wording
      const rec = work(b).setAllow(pidOf(b), true);
      assert(rec.allow && rec.trust.includes('mutual trust') && rec.trust.includes('studio-pc'));
      assert(Deno.readTextFileSync(work(b).store.dir + '/allow.json').includes('mutual trust'));
      enqueue(a, 'studio-pc.job-0002', 'work.start', START);
      enqueue(a, 'studio-pc.job-0002', 'work.event', { kind: 'log', text: 'one' });
      enqueue(a, 'studio-pc.job-0002', 'work.event', { kind: 'log', text: 'two' });
      await until('three messages', () => gotB.length === 3);
      assertEquals(gotB.map((m) => m.seq), [1, 2, 3]);
      assertEquals(gotB[0].data.cwd, 'sub/dir', 'cwd and base travel in work frames');
      await until('acked', () => work(a).status(pidOf(a)).queued === 0);

      // B reports back on A's run: A's switch for B is still off, and that is fine (A started the run)
      assertEquals(work(a).allowed(pidOf(a)), false);
      enqueue(b, 'studio-pc.job-0002', 'work.finish', { state: 'done' });
      await until('A got the report', () => gotA.length === 1);
      assertEquals(gotA[0].op, 'work.finish');
      // but B cannot start work on A
      enqueue(b, 'ubuntu-pc.job-0003', 'work.start', START);
      await until('A refused B', () => refused.some((r) => r.startsWith('B:ubuntu-pc.job-0003:off')));
      assertEquals(gotA.length, 1);

      // an unknown run, and an op this AIB does not know, are refused (the link stays)
      let error: unknown;
      try {
        enqueue(a, 'studio-pc.job-0009', 'work.event', { kind: 'log' });
      } catch (e) {
        error = e;
      }
      assert(error instanceof WorkError && error.code === 'unknown_run');
      enqueue(a, 'studio-pc.job-0004', 'work.start', START);
      await until('4 delivered', () => gotB.length === 4);
      enqueue(a, 'studio-pc.job-0004', 'work.futureop', { x: 1 });
      await until('unsupported', () => refused.includes('studio-pc.job-0004:unsupported'));
      assert(connected(a));

      // switch off again: the next message of a running run is refused on the receiving side
      enqueue(a, 'studio-pc.job-0005', 'work.start', START);
      await until('5 delivered', () => gotB.length === 5);
      work(b).setAllow(pidOf(b), false);
      enqueue(a, 'studio-pc.job-0005', 'work.event', { kind: 'log', text: 'late' });
      await until('refused off', () => refused.includes('studio-pc.job-0005:off'));
      assertEquals(gotB.length, 5);
      // it survives a restart of B
      await b.restart();
      assertEquals(work(b).allowed(pidOf(b)), false);
      work(b).setAllow(pidOf(b), true);
      await b.restart();
      assertEquals(work(b).allowed(pidOf(b)), true);
    } finally {
      await closeAll([a, b]);
    }
  },
});

// ---- the outbox survives restarts, duplicates, retries -------------------------------------------------------------------------------
Deno.test({
  ...OPTS,
  name: 'outbox: messages queued while the peer is away survive a restart of both PCs and arrive once, in order',
  async fn() {
    const [a, b] = await pairedWork();
    try {
      await bothUp(a, b);
      work(b).setAllow(pidOf(b), true);
      b.s.ctx.pcsync.links.stop(); // B is "off"
      await until('A lost its link', () => !connected(a));
      enqueue(a, 'studio-pc.long-0001', 'work.start', START);
      enqueue(a, 'studio-pc.long-0001', 'work.event', { kind: 'log', text: 'while away' });
      enqueue(a, 'studio-pc.long-0001', 'work.event', { kind: 'log', text: 'still away' });
      assert(Deno.readDirSync(work(a).store.dir).some((e) => e.name.startsWith('peer-')), 'written to disk');
      await a.restart(); // A quits and starts again
      assertEquals(work(a).status(pidOf(a)).queued, 3);
      const got: WorkMsg[] = [];
      await b.restart(); // B comes back (new process state, same folder)
      sink(b, got);
      sink(a);
      await until('delivered', () => got.length === 3);
      await until('acked', () => work(a).status(pidOf(a)).queued === 0);
      await idle(500); // nothing arrives twice
      assertEquals(got.map((m) => m.seq), [1, 2, 3]);
      assertEquals(got.map((m) => m.data.text), [undefined, 'while away', 'still away']);
    } finally {
      await closeAll([a, b]);
    }
  },
});

Deno.test({
  ...OPTS,
  name: 'dedupe: a frame delivered twice is handled once, also after the receiver restarted',
  async fn() {
    const [a, b] = await pairedWork();
    try {
      await bothUp(a, b);
      work(b).setAllow(pidOf(b), true);
      const got = sink(b);
      const frame = { t: 'work', m: 'msg', run: 'studio-pc.dup-0001', seq: 1, op: 'work.start', data: START } as const;
      enqueue(a, 'studio-pc.dup-0001', 'work.start', START);
      await until('first', () => got.length === 1);
      for (let i = 0; i < 3; i++) assertEquals(a.s.ctx.pcsync.links.sendWork(pidOf(a), frame), 'sent');
      await idle(400);
      assertEquals(got.length, 1);
      await b.restart();
      sink(b, got);
      await until('relinked', () => connected(a) && connected(b));
      assertEquals(a.s.ctx.pcsync.links.sendWork(pidOf(a), frame), 'sent');
      await idle(400);
      assertEquals(got.length, 1, 'the receiver remembers what it took in, across a restart');
      // a skipped-ahead message waits for the one before it
      assertEquals(a.s.ctx.pcsync.links.sendWork(pidOf(a), { ...frame, seq: 3, op: 'work.event', data: { kind: 'log' } }), 'sent');
      await idle(300);
      assertEquals(got.length, 1);
    } finally {
      await closeAll([a, b]);
    }
  },
});

Deno.test({
  ...OPTS,
  name:
    'retry: a message lost together with the link is resent when the link is back; lost acks make the sender resend and the receiver re-ack',
  async fn() {
    const [a, b] = await pairedWork();
    try {
      await bothUp(a, b);
      work(b).setAllow(pidOf(b), true);
      const got = sink(b);
      sink(a);
      // the first message and the link both go down
      let dropped = 0;
      work(b).hooks = {
        dropIncoming: (_p, f) => {
          if (f.m !== 'msg' || dropped > 0) return false;
          dropped++;
          cutLink(a, b);
          return true;
        },
      };
      enqueue(a, 'studio-pc.retry-0001', 'work.start', START);
      await until('delivered after the relink', () => got.length === 1, 10_000);
      assertEquals(dropped, 1);
      await until('acked', () => work(a).status(pidOf(a)).queued === 0);

      Object.assign(work(b).timings, { digestMs: 60_000 }); // only the resend may heal the lost acks here
      // acks are lost: A resends (backoff), B only re-acks
      let acks = 0;
      work(a).hooks = { dropIncoming: (_p, f) => f.m === 'ack' && acks++ < 2 };
      enqueue(a, 'studio-pc.retry-0001', 'work.event', { kind: 'log', text: 'x' });
      await until('acked at last', () => work(a).status(pidOf(a)).queued === 0 && acks >= 3);
      assertEquals(got.length, 2, 'handled once each');
    } finally {
      await closeAll([a, b]);
    }
  },
});

// ---- reconciliation ------------------------------------------------------------------------------------------------------------------
Deno.test({
  ...OPTS,
  name: 'digest: a frame lost without a link drop is resent from the digest (not the backoff); after a sleep the PCs report what differs',
  async fn() {
    const [a, b] = await pairedWork();
    try {
      await bothUp(a, b);
      work(b).setAllow(pidOf(b), true);
      const got = sink(b);
      sink(a);
      // A would only retry after a minute; the digest has to do it
      Object.assign(work(a).timings, { backoffMin: 60_000, backoffMax: 60_000 });
      let lost = 0;
      work(b).hooks = { dropIncoming: (_p, f) => f.m === 'msg' && lost++ === 0 };
      const t0 = Date.now();
      enqueue(a, 'studio-pc.dig-0001', 'work.start', START);
      await until('the digest healed it', () => got.length === 1);
      assert(Date.now() - t0 < 8000, 'long before the 60 s backoff');
      assert(lost >= 2, 'the first frame was lost; the second send came from the digest (the backoff is a minute, the link never dropped)');
      await until('acked', () => work(a).status(pidOf(a)).queued === 0);

      // B finishes while A "sleeps"; when A wakes, the digest tells A what B finished
      const mismatches: string[] = [];
      work(a).hooks = { onMismatch: (_p, run, mine, theirs) => void mismatches.push(`${run}:${mine?.state}->${theirs?.state}`) };
      a.s.ctx.pcsync.links.stop(); // A's PC goes to sleep: no link in either direction
      await until('both offline', () => !connected(a) && !connected(b));
      work(b).setRunState(pidOf(b), 'studio-pc.dig-0001', 'done');
      await idle(300);
      a.s.ctx.pcsync.links.start(); // and wakes
      a.s.ctx.pcsync.links.ensure();
      await bothUp(a, b);
      await until('A learns B finished', () => mismatches.includes('studio-pc.dig-0001:open->done'));
    } finally {
      await closeAll([a, b]);
    }
  },
});

Deno.test({
  ...OPTS,
  name: 'bounds: queue length, queue bytes, run count and message size are capped',
  async fn() {
    const [a, b] = await pairedWork({ work: { ...WORK, timings: { ...WORK.timings, maxOutbox: 5, maxOutboxBytes: 3000, maxRuns: 3 } } });
    try {
      await bothUp(a, b);
      b.s.ctx.pcsync.links.stop();
      await until('A lost its link', () => !connected(a));
      const code = (fn: () => unknown) => {
        try {
          fn();
        } catch (e) {
          return e instanceof WorkError ? e.code : String(e);
        }
        return 'none';
      };
      enqueue(a, 'studio-pc.cap-0001', 'work.start', START);
      for (let i = 0; i < 4; i++) enqueue(a, 'studio-pc.cap-0001', 'work.event', { kind: 'log' });
      assertEquals(code(() => enqueue(a, 'studio-pc.cap-0001', 'work.event', { kind: 'log' })), 'queue_full');
      assertEquals(code(() => enqueue(a, 'studio-pc.cap-0002', 'work.start', START)), 'queue_full');
      assertEquals(work(a).runs(pidOf(a)).length, 1, 'a refused first message leaves no run behind');
      assertEquals(code(() => enqueue(a, 'studio-pc.cap-0003', 'work.event', { kind: 'log', big: 'x'.repeat(70_000) })), 'bad_message');
      assertEquals(code(() => enqueue(a, 'studio-pc.cap-0004', 'rm -rf', START)), 'bad_message');
      assertEquals(work(a).store.peer(pidOf(a)).outbox.length, 5);
      // runs: three at most (cap-0001 is one)
      Object.assign(work(a).timings, { maxOutbox: 100, maxOutboxBytes: 1_000_000 });
      enqueue(a, 'studio-pc.cap-0005', 'work.start', START);
      enqueue(a, 'studio-pc.cap-0006', 'work.start', START);
      assertEquals(code(() => enqueue(a, 'studio-pc.cap-0007', 'work.start', START)), 'too_many_runs');
    } finally {
      await closeAll([a, b]);
    }
  },
});

// ---- the blob route ------------------------------------------------------------------------------------------------------------------
interface Bytes {
  status: number;
  headers: Headers;
  body: Uint8Array;
}
/** One HTTP/1.1 GET straight to a PC's sync listener with exactly these headers (Host included), binary body. */
async function getBytes(port: number, path: string, headers: Record<string, string>): Promise<Bytes> {
  const conn = await Deno.connect({ hostname: '127.0.0.1', port });
  try {
    const head = `GET ${path} HTTP/1.1\r\n` + Object.entries({ Connection: 'close', ...headers }).map(([k, v]) =>
      `${k}: ${v}\r\n`
    ).join('') + '\r\n';
    await conn.write(new TextEncoder().encode(head));
    const chunks: Uint8Array[] = [];
    const buf = new Uint8Array(65536);
    for (;;) {
      const n = await conn.read(buf);
      if (n === null) break;
      chunks.push(buf.slice(0, n));
    }
    const all = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.length;
    }
    let end = -1;
    for (let i = 0; i + 3 < all.length; i++) {
      if (all[i] === 13 && all[i + 1] === 10 && all[i + 2] === 13 && all[i + 3] === 10) {
        end = i;
        break;
      }
    }
    const lines = new TextDecoder().decode(all.subarray(0, end)).split('\r\n');
    return {
      status: Number(lines[0].split(' ')[1]),
      headers: new Headers(lines.slice(1).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()])),
      body: all.subarray(end + 4),
    };
  } finally {
    conn.close();
  }
}

async function bytesFile(dir: string, name: string, size: number): Promise<{ path: string; data: Uint8Array }> {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(data.subarray(i, Math.min(size, i + 65536)));
  const path = `${dir}/${name}`;
  await Deno.writeFile(path, data);
  return { path, data };
}
const same = (x: Uint8Array, y: Uint8Array) => x.length === y.length && x.every((v, i) => v === y[i]);

Deno.test({
  ...OPTS,
  name: 'blob route: needs the gate and the pairing token, is bound to one peer, answers Range, refuses bad ranges',
  async fn() {
    const [a, b] = await pairedWork();
    const dir = await tempDir('aib-blob-');
    try {
      await bothUp(a, b);
      const { path, data } = await bytesFile(dir, 'bundle.bin', 300_000);
      const ref = await a.s.ctx.pcsync.blobs.publish(pidOf(a), path);
      assertEquals(ref.size, 300_000);
      const url = `/pcsync/blob/${ref.id}`;
      const port = a.s.ctx.pcsync.port;
      const token = b.s.ctx.pcsync.peers.outToken(b.s.ctx.pcsync.peers.list()[0])!;
      const auth = { Authorization: `Bearer ${token}` };

      assertEquals((await getBytes(port, url, serveHeaders(a))).status, 401, 'no token');
      assertEquals((await getBytes(port, url, serveHeaders(a, { Authorization: 'Bearer ' + 'x'.repeat(43) }))).status, 401, 'wrong token');
      assertEquals((await getBytes(port, url, serveHeaders(a, { ...auth, Host: 'elsewhere.ts.net' }))).status, 403, 'wrong Host');
      assertEquals((await getBytes(port, url, serveHeaders(a, { ...auth, Origin: 'https://evil.example' }))).status, 403, 'a web page');
      assertEquals((await getBytes(port, url, serveHeaders(a, { ...auth, 'Tailscale-User-Login': null }))).status, 403, 'no login');
      assertEquals((await getBytes(port, '/pcsync/blob/' + 'z'.repeat(32), serveHeaders(a, auth))).status, 404, 'unknown id');

      const full = await getBytes(port, url, serveHeaders(a, auth));
      assertEquals(full.status, 200);
      assertEquals(full.headers.get('x-blob-sha256'), ref.sha);
      assertEquals(full.headers.get('accept-ranges'), 'bytes');
      assert(same(full.body, data));

      const part = await getBytes(port, url, serveHeaders(a, { ...auth, Range: 'bytes=1000-' }));
      assertEquals(part.status, 206);
      assertEquals(part.headers.get('content-range'), 'bytes 1000-299999/300000');
      assert(same(part.body, data.subarray(1000)));
      const mid = await getBytes(port, url, serveHeaders(a, { ...auth, Range: 'bytes=10-19' }));
      assertEquals(mid.status, 206);
      assert(same(mid.body, data.subarray(10, 20)));
      for (const r of ['bytes=300000-', 'bytes=20-10', 'bytes=-5', 'bytes=0-1,5-6', 'pages=1-2']) {
        assertEquals((await getBytes(port, url, serveHeaders(a, { ...auth, Range: r }))).status, 416, r);
      }
      // a blob published for another PC is not served to this one (and looks like any unknown id)
      const other = await a.s.ctx.pcsync.blobs.publish('someone-else', path);
      assertEquals((await getBytes(port, `/pcsync/blob/${other.id}`, serveHeaders(a, auth))).status, 404);
      // the published file changed on disk: gone
      await Deno.writeFile(path, new Uint8Array(10));
      assertEquals((await getBytes(port, url, serveHeaders(a, auth))).status, 410);
      // the index is on disk: a restart keeps serving
      await Deno.writeFile(path, data);
      await a.restart();
      await until('A back', () => a.s.ctx.pcsync.port > 0);
      assertEquals((await getBytes(a.s.ctx.pcsync.port, url, serveHeaders(a, auth))).status, 200);
    } finally {
      await closeAll([a, b]);
    }
  },
});

Deno.test({
  ...OPTS,
  name:
    'blob download: an interrupted transfer resumes from its offset and is checked by sha256; a wrong checksum and an oversize file are refused',
  async fn() {
    const calls: string[] = [];
    const plan = { cutAfter: null as number | null };
    const holder: { a?: Node } = {};
    const A = () => holder.a!;
    // B's transport to A's listener: real route and headers, with a connection that can break mid-body
    const blobFetch: BlobFetch = async (url, init) => {
      calls.push(init.headers.Range ?? '');
      const r = await getBytes(A().s.ctx.pcsync.port, new URL(url).pathname, serveHeaders(A(), init.headers));
      let body = r.body;
      let cut = false;
      if (plan.cutAfter !== null && r.status < 300 && body.length > plan.cutAfter) {
        body = body.subarray(0, plan.cutAfter);
        cut = true;
        plan.cutAfter = null;
      }
      let sent = false;
      const stream = new ReadableStream<Uint8Array>({
        pull(c) {
          if (!sent) {
            sent = true;
            c.enqueue(body);
          } else if (cut) c.error(new Error('connection reset'));
          else c.close();
        },
      });
      return new Response(stream, { status: r.status, headers: r.headers });
    };
    const [a, b] = await pairedWork({ work: { ...WORK, blobFetch, maxBlobBytes: 2_000_000 } });
    holder.a = a;
    const dir = await tempDir('aib-blob-');
    try {
      await bothUp(a, b);
      const { path, data } = await bytesFile(dir, 'bundle.bin', 1_500_000);
      const ref = await a.s.ctx.pcsync.blobs.publish(pidOf(a), path);

      // announced over the work channel as a `work.blob` message (the socket carries only the reference)
      work(b).setAllow(pidOf(b), true);
      const got = sink(b);
      enqueue(a, 'studio-pc.blob-0001', 'work.start', START);
      enqueue(a, 'studio-pc.blob-0001', 'work.blob', { ...ref, name: 'bundle.bin' });
      await until('announced', () => got.length === 2);
      assertEquals(got[1].data.id, ref.id);

      // the connection breaks after 700,000 bytes; the retry asks for the rest from that offset
      plan.cutAfter = 700_000;
      const dest = `${dir}/received.bin`;
      const result = await b.s.ctx.pcsync.fetchBlob(pidOf(b), {
        id: got[1].data.id as string,
        size: got[1].data.size as number,
        sha: got[1].data.sha as string,
      }, dest);
      assertEquals(result.attempts, 2);
      assertEquals(result.resumedFrom, 700_000);
      assertEquals(calls, ['', 'bytes=700000-']);
      assert(same(await Deno.readFile(dest), data), 'the file is whole and identical');
      assert(!(await Deno.stat(dest + '.part').then(() => true, () => false)), 'no partial file is left');

      // a partial file from an earlier run (killed process) is continued, not started again
      const dest2 = `${dir}/second.bin`;
      await Deno.writeFile(dest2 + '.part', data.subarray(0, 400_000));
      calls.length = 0;
      const second = await b.s.ctx.pcsync.fetchBlob(pidOf(b), ref, dest2);
      assertEquals([second.attempts, second.resumedFrom, calls], [1, 400_000, ['bytes=400000-']]);
      assert(same(await Deno.readFile(dest2), data));

      // a partial file that is bad (right size so far, wrong bytes) fails the checksum, is thrown away, and the retry starts from zero
      const dest3 = `${dir}/third.bin`;
      const wrong = data.slice(0, 300_000);
      wrong[5] ^= 0xff;
      await Deno.writeFile(dest3 + '.part', wrong);
      calls.length = 0;
      const third = await b.s.ctx.pcsync.fetchBlob(pidOf(b), ref, dest3);
      assertEquals([third.attempts, calls], [2, ['bytes=300000-', '']]);
      assert(same(await Deno.readFile(dest3), data));

      // a file that never matches its announced checksum is never put in place
      const tampered = await bytesFile(dir, 'tampered.bin', 200_000);
      const tref = await a.s.ctx.pcsync.blobs.publish(pidOf(a), tampered.path);
      const changed = tampered.data.slice();
      changed[0] ^= 0xff;
      await Deno.writeFile(tampered.path, changed);
      let error: unknown;
      try {
        await b.s.ctx.pcsync.fetchBlob(pidOf(b), tref, `${dir}/tampered-received.bin`);
      } catch (e) {
        error = e;
      }
      assert(error instanceof BlobError && error.code === 'checksum', String(error));
      assert(!(await Deno.stat(`${dir}/tampered-received.bin`).then(() => true, () => false)));
      assert(!(await Deno.stat(`${dir}/tampered-received.bin.part`).then(() => true, () => false)));

      // size caps: publishing and fetching more than the limit is refused before any bytes move
      const huge = await bytesFile(dir, 'huge.bin', 2_100_000);
      let e2: unknown;
      try {
        await a.s.ctx.pcsync.blobs.publish(pidOf(a), huge.path);
      } catch (e) {
        e2 = e;
      }
      assert(e2 instanceof BlobError && e2.code === 'too_big');
      calls.length = 0;
      let e3: unknown;
      try {
        await b.s.ctx.pcsync.fetchBlob(pidOf(b), { ...ref, size: 5_000_000 }, `${dir}/x.bin`);
      } catch (e) {
        e3 = e;
      }
      assert(e3 instanceof BlobError && e3.code === 'too_big');
      assertEquals(calls.length, 0);
      // a blob the peer does not hold: not retried
      let e4: unknown;
      try {
        await b.s.ctx.pcsync.fetchBlob(pidOf(b), { ...ref, id: 'q'.repeat(32) }, `${dir}/y.bin`);
      } catch (e) {
        e4 = e;
      }
      assert(e4 instanceof BlobError && e4.code === 'gone');
    } finally {
      await closeAll([a, b]);
    }
  },
});
