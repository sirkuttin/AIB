/**
 * Work together mode, the download route for large payloads (git bundles, job outputs): `GET /pcsync/blob/<id>` on the sync listener,
 * never through the text socket. The socket only carries "blob ready {id, size, sha}" (the `work.blob` op).
 *
 *  - The sending PC publishes a file it made itself (BlobStore.publish): an unguessable id bound to ONE paired PC, its size and sha256.
 *    The index is on disk, so a restart keeps serving. At most MAX_BLOBS are published, each up to maxBytes, each for BLOB_TTL_MS.
 *  - The route is behind the same gate as the rest of the sync listener plus the peer token (`Authorization: Bearer`), and answers
 *    Range requests (`bytes=N-` or `bytes=N-M`) with 206 and Content-Range, so a transfer resumes from an offset.
 *  - The downloading PC (downloadBlob) keeps `<dest>.part`, resumes from its size, caps what it writes at the announced size, checks the
 *    sha256 of the whole file before the rename, and throws a BlobError that says whether trying again can help.
 */
import { createHash } from 'node:crypto';
import { inDir } from '../../state/base.ts';
import { readJsonFile, saveJson } from '../../state/json.ts';
import { randomToken } from '../../remote/words.ts';
import { BLOB_ID, SHA256 } from './frames.ts';

export const MAX_BLOBS = 64;
export const BLOB_TTL_MS = 24 * 3600 * 1000;
/** The largest blob either side handles (design: bundles over 2 GB are refused except the one setup transfer). */
export const MAX_BLOB_BYTES = 2 * 1024 ** 3;
export const MAX_BLOB_STREAMS = 4;
const CHUNK = 256 * 1024;

export interface BlobRef {
  id: string;
  size: number;
  sha: string;
}
interface BlobRec extends BlobRef {
  peerId: string;
  path: string;
  expires: number;
}

export class BlobError extends Error {
  constructor(
    readonly code: 'interrupted' | 'checksum' | 'too_big' | 'refused' | 'gone' | 'bad_ref' | 'busy',
    message: string,
    readonly retry = false,
  ) {
    super(message);
  }
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  using file = await Deno.open(path, { read: true });
  const buf = new Uint8Array(CHUNK);
  for (;;) {
    const n = await file.read(buf);
    if (n === null) break;
    hash.update(buf.subarray(0, n));
  }
  return hash.digest('hex');
}

export class BlobStore {
  readonly path: string;
  #blobs = new Map<string, BlobRec>();
  #streams = 0;

  constructor(readonly stateDir: string, readonly maxBytes = MAX_BLOB_BYTES, readonly clock: () => number = Date.now) {
    this.path = inDir(inDir(inDir(stateDir, 'pcsync'), 'work'), 'blobs.json');
    const [status, data] = readJsonFile(this.path);
    if (status !== 'ok' || !data || typeof data !== 'object') return;
    const list = (data as { blobs?: unknown }).blobs;
    for (const raw of Array.isArray(list) ? list.slice(0, MAX_BLOBS) : []) {
      const r = raw as Partial<BlobRec> | null;
      if (!r || typeof r.id !== 'string' || !BLOB_ID.test(r.id) || typeof r.sha !== 'string' || !SHA256.test(r.sha)) continue;
      if (typeof r.path !== 'string' || typeof r.peerId !== 'string' || !Number.isInteger(r.size) || !Number.isFinite(r.expires)) continue;
      this.#blobs.set(r.id, { id: r.id, size: r.size!, sha: r.sha, peerId: r.peerId, path: r.path, expires: r.expires! });
    }
  }

  #save(): void {
    Deno.mkdirSync(inDir(inDir(this.stateDir, 'pcsync'), 'work'), { recursive: true });
    saveJson(this.path, { version: 1, blobs: [...this.#blobs.values()] }, 'work-blobs-');
  }

  #expire(): void {
    const now = this.clock();
    let changed = false;
    for (const [id, b] of this.#blobs) {
      if (b.expires <= now) {
        this.#blobs.delete(id);
        changed = true;
      }
    }
    if (changed) this.#save();
  }

  get count(): number {
    this.#expire();
    return this.#blobs.size;
  }

  /** Make a file this PC created available to one peer. The file stays where it is; unpublish when the peer has it. */
  async publish(peerId: string, path: string): Promise<BlobRef> {
    this.#expire();
    if (this.#blobs.size >= MAX_BLOBS) throw new BlobError('busy', 'Too many files are waiting to be fetched.');
    const info = await Deno.stat(path);
    if (!info.isFile) throw new BlobError('bad_ref', 'Not a file.');
    if (info.size < 1 || info.size > this.maxBytes) {
      throw new BlobError('too_big', `A file of ${info.size} bytes is not allowed (limit ${this.maxBytes}).`);
    }
    const sha = await sha256File(path);
    const after = await Deno.stat(path);
    if (after.size !== info.size) throw new BlobError('bad_ref', 'The file changed while it was read.');
    const id = randomToken(24);
    this.#blobs.set(id, { id, size: info.size, sha, peerId, path, expires: this.clock() + BLOB_TTL_MS });
    this.#save();
    return { id, size: info.size, sha };
  }

  unpublish(id: string): void {
    if (this.#blobs.delete(id)) this.#save();
  }

  /** A published blob, only for the PC it was published to. */
  get(id: string, peerId: string): BlobRec | null {
    this.#expire();
    const b = this.#blobs.get(id);
    return b && b.peerId === peerId ? b : null;
  }

  /** The route's answer for a blob (the caller has passed the gate and the peer token). */
  async serve(request: Request, id: string, peerId: string): Promise<Response> {
    const plain = (status: number, error: string, extra: Record<string, string> = {}) =>
      new Response(JSON.stringify({ error }), {
        status,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...extra,
        },
      });
    if (request.method !== 'GET') return plain(405, 'GET only');
    const b = BLOB_ID.test(id) ? this.get(id, peerId) : null;
    if (!b) return plain(404, 'Not found');
    let stat: Deno.FileInfo;
    try {
      stat = await Deno.stat(b.path);
    } catch {
      return plain(410, 'Gone');
    }
    if (!stat.isFile || stat.size !== b.size) return plain(410, 'Gone');
    let start = 0;
    let end = b.size - 1;
    const range = request.headers.get('Range');
    if (range !== null) {
      const m = /^bytes=(\d{1,15})-(\d{0,15})$/.exec(range.trim());
      if (!m) return plain(416, 'Bad range', { 'Content-Range': `bytes */${b.size}` });
      start = Number(m[1]);
      if (m[2] !== '') end = Math.min(end, Number(m[2]));
      if (start >= b.size || start > end) return plain(416, 'Bad range', { 'Content-Range': `bytes */${b.size}` });
    }
    if (this.#streams >= MAX_BLOB_STREAMS) return plain(503, 'Busy', { 'Retry-After': '2' });
    this.#streams++;
    const length = end - start + 1;
    const file = await Deno.open(b.path, { read: true });
    await file.seek(start, Deno.SeekMode.Start);
    let left = length;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.#streams--;
      try {
        file.close();
      } catch { /* closed */ }
    };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (left <= 0) {
          release();
          return controller.close();
        }
        const buf = new Uint8Array(Math.min(CHUNK, left));
        const n = await file.read(buf);
        if (n === null) {
          release();
          return controller.error(new Error('file shrank'));
        }
        left -= n;
        controller.enqueue(buf.subarray(0, n));
      },
      cancel() {
        release();
      },
    });
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(length),
      'Accept-Ranges': 'bytes',
      'X-Blob-Sha256': b.sha,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (range !== null) headers['Content-Range'] = `bytes ${start}-${end}/${b.size}`;
    return new Response(body, { status: range !== null ? 206 : 200, headers });
  }
}

export type BlobFetch = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;

export interface DownloadOptions {
  fetch: BlobFetch;
  /** `<peer's sync address>/pcsync/blob/<id>` */
  url: string;
  token: string;
  ref: BlobRef;
  dest: string;
  maxBytes?: number;
}

/** One attempt: continue `<dest>.part` from its size, check the sha256, rename to dest. Throws BlobError (retry says if trying again can help). */
export async function downloadBlob(o: DownloadOptions): Promise<{ resumedFrom: number }> {
  const { ref } = o;
  const max = o.maxBytes ?? MAX_BLOB_BYTES;
  if (!BLOB_ID.test(ref.id) || !SHA256.test(ref.sha) || !Number.isInteger(ref.size) || ref.size < 1) {
    throw new BlobError('bad_ref', 'Bad file reference.');
  }
  if (ref.size > max) throw new BlobError('too_big', `That file is ${ref.size} bytes; the limit is ${max}.`);
  const part = o.dest + '.part';
  let have = 0;
  try {
    have = (await Deno.stat(part)).size;
  } catch { /* none yet */ }
  if (have > ref.size) {
    await Deno.remove(part).catch(() => {});
    have = 0;
  }
  const resumedFrom = have;
  if (have < ref.size) {
    const headers: Record<string, string> = { Authorization: `Bearer ${o.token}` };
    if (have > 0) headers.Range = `bytes=${have}-`;
    let response: Response;
    try {
      response = await o.fetch(o.url, { headers });
    } catch (error) {
      throw new BlobError('interrupted', `Could not reach the other PC: ${error instanceof Error ? error.message : error}`, true);
    }
    const drain = () => response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 410) {
      await drain();
      throw new BlobError(
        response.status === 404 || response.status === 410 ? 'gone' : 'refused',
        `The other PC answered ${response.status}.`,
      );
    }
    if (response.status === 416) {
      await drain();
      await Deno.remove(part).catch(() => {});
      throw new BlobError('interrupted', 'The partial file did not fit; starting over.', true);
    }
    if (response.status !== 200 && response.status !== 206) {
      await drain();
      throw new BlobError('interrupted', `The other PC answered ${response.status}.`, true);
    }
    if ((response.headers.get('X-Blob-Sha256') ?? ref.sha) !== ref.sha) {
      await drain();
      throw new BlobError('checksum', 'The other PC offers a different file than announced.');
    }
    // a server that ignores Range sends 200 from the start: begin again
    const append = response.status === 206 && have > 0;
    if (!append) have = 0;
    if (response.status === 206) {
      const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
      if (!cr || Number(cr[1]) !== have || Number(cr[3]) !== ref.size) {
        await drain();
        await Deno.remove(part).catch(() => {});
        throw new BlobError('interrupted', 'The other PC sent a different part than asked for; starting over.', true);
      }
    }
    using file = await Deno.open(part, { write: true, create: true, truncate: !append, append });
    let written = have;
    try {
      const reader = response.body?.getReader();
      if (!reader) throw new Error('no body');
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (written + value.byteLength > ref.size) {
          await reader.cancel().catch(() => {});
          throw new BlobError('too_big', 'The other PC sent more than announced.');
        }
        let at = 0;
        while (at < value.byteLength) at += await file.write(value.subarray(at));
        written += value.byteLength;
      }
    } catch (error) {
      if (error instanceof BlobError) {
        await Deno.remove(part).catch(() => {});
        throw error;
      }
      throw new BlobError('interrupted', `The transfer was interrupted at ${written} of ${ref.size} bytes.`, true);
    }
    if (written < ref.size) throw new BlobError('interrupted', `The transfer stopped at ${written} of ${ref.size} bytes.`, true);
  }
  if ((await sha256File(part)) !== ref.sha) {
    await Deno.remove(part).catch(() => {});
    throw new BlobError('checksum', 'The file does not match its checksum; it was discarded.', true);
  }
  await Deno.rename(part, o.dest);
  return { resumedFrom };
}

/** Download with retries (backoff) on interruptions; a bad checksum is retried once from scratch (the partial file is already gone). */
export async function fetchBlob(
  o: DownloadOptions & { attempts?: number; retryMs?: number },
): Promise<{ resumedFrom: number; attempts: number }> {
  const attempts = o.attempts ?? 6;
  for (let n = 1;; n++) {
    try {
      const r = await downloadBlob(o);
      return { resumedFrom: r.resumedFrom, attempts: n };
    } catch (error) {
      if (!(error instanceof BlobError) || !error.retry || n >= attempts) throw error;
      await new Promise((r) => setTimeout(r, Math.min(5000, (o.retryMs ?? 500) * 2 ** (n - 1))));
    }
  }
}
