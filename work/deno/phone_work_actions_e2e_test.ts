/**
 * Land / Diff / Discard on the phone (lifecycle S3, the same three as the PC's Activity row): a stopped subagent with changes shows
 * the three buttons; Diff opens the patch under the row (never a new browser tab); Discard asks first ("Discard this work? It stays on
 * a branch.") and sends nothing until Discard is answered; Keep cancels. Headless Chrome, in-process AIB with a fake agent host, a
 * paired phone. The server's answers are its own tests': the page's requests are answered here, so it is judged on what it does.
 *
 * Run (from app): deno test -A ../work/deno/phone_work_actions_e2e_test.ts   (ignored without Chrome or Edge)
 */
import { assert, assertEquals } from './_assert.ts';
import { Browser, browserPath } from './_doc_browser.ts';
import { pairPhone } from './_remote_fixture.ts';
import { liveChat, v2Aib } from './_remote_v2b.ts';
import { phonePage } from './_remote_phone_page.ts';

type Json = Record<string, unknown>;
const NL = String.fromCharCode(10);
const PATCH = ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1,2 +1,2 @@', ' same', '-old line', '+new line', ''].join(NL);
const SHOTS = Deno.env.get('AIB_DOCPAGE_SHOTS') ?? '';

Deno.test({
  sanitizeResources: false,
  sanitizeOps: false,
  name: 'phone: Land / Diff / Discard on a stopped subagent: Diff opens in the page, Discard asks first',
  ignore: !browserPath,
  async fn() {
    const s = await v2Aib();
    const browser = await Browser.launch();
    try {
      s.chats.push(liveChat('c-main', s.project, { breadth: { sessionInfo: { title: 'Main chat' } } }));
      const phone = await pairPhone(s);
      const ph = await phonePage(browser, s, phone);
      // the chat's subagent list gets one stopped subagent with changes; the page's work-act requests are answered here and counted
      const helper = { id: 'sa_1', title: 'Lead job', state: 'idle', lifecycle: 'stopped', files: 3, reason: 'the turn was stopped', where: 'Own worktree', work: 'sa_1' };
      await ph.eval(`window.__work = []; window.__opened = 0; window.open = () => { window.__opened++; return null; };
        const f = window.fetch.bind(window);
        window.fetch = async (u, i) => {
          const url = String(u);
          if (url.includes('/api/remote/work-act')) {
            const b = JSON.parse(i.body); window.__work.push(b);
            const body = b.action === 'diff' ? { ok: true, stat: ' a.txt | 2 +-', patch: ${JSON.stringify(PATCH)} } : { ok: true };
            return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          const r = await f(u, i);
          if (url.includes('/api/remote/chat?')) {
            const j = await r.json();
            j.helpers = [${JSON.stringify(helper)}]; j.helpersMore = 0;
            return new Response(JSON.stringify(j), { status: r.status, headers: { 'content-type': 'application/json' } });
          }
          return r;
        };`);
      await ph.waitFor('document.querySelectorAll(".ph-cw").length >= 1', 15000, 'the cards');
      await ph.click('.ph-card[data-chat="c-main"]');
      await ph.waitFor('!!document.querySelector("#phSubs")', 15000, 'the Subagents card');
      if (!(await ph.eval<boolean>('!!document.querySelector("#phSubs .ph-sub-list")'))) await ph.click('#phSubs .ph-fold');
      await ph.waitFor('!!document.querySelector("#phSubs .ph-sub-act")', 15000, 'the three buttons');
      assertEquals(
        await ph.eval<string[]>('[...document.querySelectorAll("#phSubs .ph-sub-act")].map((b) => b.dataset.act)'),
        ['land', 'diff', 'discard'],
      );
      const click = (act: string) => ph.eval(`document.querySelector('#phSubs .ph-sub-act[data-act="${act}"]').click()`);
      // Diff: the patch is under the row, the +/- lines coloured, no browser tab
      await click('diff');
      await ph.waitFor('!!document.querySelector("#phSubs .ph-sub-diff .ph-d-add")', 10000, 'the diff under the row');
      const shown = await ph.eval<Json>(`(() => { const d = document.querySelector('#phSubs .ph-sub-diff'); return { text: d.textContent, del: !!d.querySelector('.ph-d-del'), opened: window.__opened }; })()`);
      assertEquals(shown.opened, 0, 'no browser tab was opened');
      assert(String(shown.text).includes('new line') && shown.del, `the patch: ${JSON.stringify(shown)}`);
      assertEquals(await ph.eval<number>('window.__work.length'), 1);
      await ph.eval(`[...document.querySelectorAll('#phSubs .ph-sub-diff .ph-sub-act')].find((b) => b.textContent === 'Close').click()`);
      await ph.waitFor('!document.querySelector("#phSubs .ph-sub-diff")', 5000, 'Close hides the diff');
      // Discard asks first; Keep cancels; Discard goes on
      await click('discard');
      await ph.waitFor('!!document.querySelector("#phSubs .ph-sub-acts[data-ask]")', 5000, 'Discard asks');
      assert(String(await ph.eval('document.querySelector("#phSubs .ph-sub-ask").textContent')).includes('Discard this work? It stays on a branch.'));
      assertEquals(await ph.eval<number>('window.__work.length'), 1, 'asking sends nothing');
      if (SHOTS) await ph.shot("after-phone-discard-ask");
      await click('discard-no');
      await ph.waitFor('!document.querySelector("#phSubs .ph-sub-acts[data-ask]")', 5000, 'Keep closes the question');
      assertEquals(await ph.eval<number>('window.__work.length'), 1, 'Keep sends nothing');
      await click('discard');
      await ph.waitFor('!!document.querySelector("#phSubs .ph-sub-acts[data-ask]")', 5000, 'Discard asks again');
      await click('discard-yes');
      await ph.waitFor('window.__work.length >= 2', 10000, 'the discard request after the answer');
      assertEquals(await ph.eval<Json[]>('window.__work.map((w) => [w.work, w.action])'), [['sa_1', 'diff'], ['sa_1', 'discard']]);
      assertEquals(ph.errors, [], 'console errors');
    } finally {
      await browser.close().catch(() => {});
      await s.close();
    }
  },
});
