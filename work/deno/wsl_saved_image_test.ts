/**
 * WSL parity: a picture in a SAVED chat of a WSL project still shows after the chat is saved and reopened. The picture's bytes are
 * inside the chat's transcript in the distro (a base64 image block), so there is no Windows or distro file path involved: the page asks
 * /api/transcript/image, AIB asks the distro's helper (transcripts.read with path '/api/transcript/image'), which decodes the block,
 * and AIB answers the bytes with their media type. Before this the route answered a flat 404 (wsl_image) for every WSL chat.
 *
 * No distro: the helper's real methods (makeMethods) on a temp folder through a FakeWslHost. Run (from app):
 *   deno test -A ../work/deno/wsl_saved_image_test.ts
 */
import { assert, assertEquals } from './_assert.ts';
import { FakeWslHost } from './_wsl_fake.ts';
import { makeMethods } from '../../app/server/wsl/helper/methods.ts';
import { setWslHostResolver } from '../../app/server/wsl/access.ts';
import { wslTranscriptGet } from '../../app/server/wsl/transcripts.ts';
import { handleGet } from '../../app/server/transcripts/monitor.ts';
import { Store } from '../../app/server/transcripts/store.ts';
import { parseQs } from '../../app/server/transcripts/pycompat.ts';

type Json = Record<string, unknown>;
Deno.env.set('AIB_WSL_ROOT', '/tmp/aib-wsl-test-saved-image');
// a 1x1 PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG = Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0));

function fixture(dir: string): string {
  const folder = `${dir}/home/.claude/projects/-home-u-app`;
  Deno.mkdirSync(folder, { recursive: true });
  const iso = (ago: number) => new Date(Date.now() - ago * 1000).toISOString();
  const rows = [
    {
      type: 'user',
      sessionId: 'sess-img',
      cwd: '/home/u/app',
      timestamp: iso(60),
      message: { role: 'user', content: [{ type: 'text', text: 'what is in this screenshot?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_B64 } }] },
    },
    { type: 'assistant', sessionId: 'sess-img', timestamp: iso(50), message: { role: 'assistant', content: [{ type: 'text', text: 'A single pixel.' }] } },
  ];
  Deno.writeTextFileSync(`${folder}/sess-img.jsonl`, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return 'proj-key';
}

/** Every {n, i} an /api/transcript page names as a picture (events carry images: [{n, i, j?, mediaType}]). */
function shots(value: unknown, out: { n: number; i: number; j?: number }[] = []) {
  if (Array.isArray(value)) value.forEach((v) => shots(v, out));
  else if (value && typeof value === 'object') {
    const o = value as Json;
    if (typeof o.n === 'number' && typeof o.i === 'number' && typeof o.mediaType === 'string') out.push({ n: o.n, i: o.i, ...(typeof o.j === 'number' ? { j: o.j } : {}) });
    else Object.values(o).forEach((v) => shots(v, out));
  }
  return out;
}

Deno.test({
  name: 'a picture in a saved WSL chat is read in its distro and shown: bytes and media type, through the route; an older helper means no picture',
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const dir = Deno.makeTempDirSync({ prefix: 'aib-wsl-img-' }).replaceAll('\\', '/');
    const host = new FakeWslHost(`${dir}/linux-keeper`);
    setWslHostResolver((d) => (d === 'ubuntu' ? host : null));
    try {
      fixture(dir);
      const methods = makeMethods({ env: () => Promise.resolve({ env: { CLAUDE_CONFIG_DIR: `${dir}/home/.claude` }, shell: '/bin/sh', home: `${dir}/home`, arch: 'amd64' }) });
      // AIB names a Linux claudeDir under test; the temp folder stands for it
      host.handlers['transcripts.read'] = (p) => methods['transcripts.read']({ ...p, claudeDir: undefined });
      const key = 'wsl.ubuntu.claude/-home-u-app/sess-img.jsonl';
      // reopen the saved chat: its page names the picture
      const page = await wslTranscriptGet('/api/transcript', parseQs(`key=${encodeURIComponent(key)}`));
      assertEquals(page?.status, 200, JSON.stringify(page?.body));
      const [shot] = shots(page!.body);
      assert(shot, `the page names a picture: ${JSON.stringify(page!.body).slice(0, 400)}`);
      const q = `key=${encodeURIComponent(key)}&n=${shot.n}&i=${shot.i}`;
      const img = await wslTranscriptGet('/api/transcript/image', parseQs(q));
      assertEquals([img?.status, img?.contentType], [200, 'image/png']);
      assertEquals(Array.from(img!.body as Uint8Array), Array.from(PNG), 'the same bytes the transcript holds');
      // the real route (monitor handleGet) answers the bytes with their type, not JSON
      const store = await Store.open(`${dir}/none`);
      const routed = await handleGet(store, '/api/transcript/image', q);
      assertEquals([routed.status, routed.contentType], [200, 'image/png']);
      assertEquals(Array.from(routed.body as Uint8Array), Array.from(PNG));
      // a picture that is not there: the helper's own 400, never the Windows lookup
      const gone = await wslTranscriptGet('/api/transcript/image', parseQs(`key=${encodeURIComponent(key)}&n=999&i=0`));
      assertEquals(gone?.status, 400);
      // an older helper (answers a page for the unknown path): no picture, plainly
      host.handlers['transcripts.read'] = (p) => methods['transcripts.read']({ ...p, claudeDir: undefined, path: undefined });
      const old = await wslTranscriptGet('/api/transcript/image', parseQs(q));
      assertEquals([old?.status, (old?.body as Json).code], [404, 'wsl_image']);
    } finally {
      setWslHostResolver(null);
      Deno.removeSync(dir, { recursive: true });
    }
  },
});
