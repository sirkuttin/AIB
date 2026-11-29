/**
 * The right panel's tabs (Activity | Changes | Artifacts | Docs) sit in the TOP window row (owner, 2026-11-28): the row of the chat tabs,
 * split at the panel's left edge. Real AIB (the scroll lab: temp state folder, free port, never the live ports), two live chats open as
 * tabs, headless Chrome or Edge. Checks, with one chat and in split view, light and dark:
 *  - the panel starts at the top of the window; its tab row has the chat tab strip's height and top; its tabs start at the panel's left edge;
 *  - the first tab keeps today's left padding (box 9 px from the panel's left edge: 1 px border + 8 px row padding; label text 12 px in with 3 px tab padding at
 *    the 320 px column, measured from the old CSS), the gap between tabs is unchanged;
 *  - the panel's x (hide) button is in the tab row, at its right end, vertically centred;
 *  - the chat tab strip ends at the panel edge; the chat header sits under the top row and ends there too;
 *  - the panel's width and tab row do not change when the other chat is chosen.
 * Screenshots: AIB_PANEL_SHOTS=<folder> (and AIB_PANEL_TAG=before|after) saves light and dark, one chat and split.
 *
 * Run (from app): deno test -A ../work/deno/panel_tabs_top_e2e_test.ts   (ignored without Chrome or Edge)
 */
import { assert } from './_assert.ts';
import { browserPath, Lab, ownerProblems, settle, shown } from './_scroll_lab.ts';

Lab.pollScale = 1;
const SHOTS = Deno.env.get('AIB_PANEL_SHOTS') ?? '';
const TAG = Deno.env.get('AIB_PANEL_TAG') ?? 'after';

const MEASURE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, w: b.width, h: b.height }; };
  const tabs = document.querySelector('#subagentsPane > .pane-tabs'), q = (s) => tabs && tabs.querySelector(s);
  const pt = [...(tabs ? tabs.querySelectorAll('.pane-tab') : [])];
  const strip = document.getElementById('chatTabs');
  const paneStrip = document.querySelector('.pane-strip');
  return {
    pane: r(document.getElementById('subagentsPane')),
    tabs: r(tabs),
    first: r(pt[0]),
    gaps: pt.slice(1).map((t, i) => Math.round(t.getBoundingClientRect().x - pt[i].getBoundingClientRect().right)),
    names: pt.map((t) => t.dataset.tab),
    hide: r(q('.activity-hide')),
    hideInRow: !!q('.activity-hide'),
    strip: strip && !strip.hidden ? r(strip) : null,
    paneStrip: r(paneStrip),
    header: r(document.querySelector('main > header')),
    groups: document.querySelectorAll('.pane-tabs').length,
    badgeGap: (() => { const b = q('#paneTab-changes .pane-badge'), l = q('#paneTab-changes .pane-tab-label'); return b && l && !b.hidden ? Math.round(b.getBoundingClientRect().x - l.getBoundingClientRect().right) : null; })(),
  };
})()`;

type Box = { x: number; y: number; right: number; bottom: number; w: number; h: number };
type M = {
  pane: Box; tabs: Box; first: Box; gaps: number[]; names: string[]; hide: Box | null; hideInRow: boolean;
  strip: Box | null; paneStrip: Box | null; header: Box; groups: number; badgeGap: number | null;
};
const problems: string[] = []; // collected, so the screenshots are taken even when a check fails
const check = (ok: unknown, what: string) => { if (!ok) problems.push(what); };
const near = (a: number, b: number, what: string, tol = 1) => check(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);

Deno.test({
  name: 'panel tabs sit in the top row at the panel edge: one chat and split, light and dark, width stable across a chat switch',
  ignore: !browserPath,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const lab = await Lab.open(1600, 900);
    try {
      const page = lab.page;
      const a = await lab.chat();
      await a.start();
      a.say('Ad-free streaming ALPHAEND');
      await lab.select(a);
      const b = await lab.chat();
      await b.start();
      b.say("What's new BETAEND");
      await lab.select(b);
      await shown(page, 'BETAEND');
      await lab.select(a);
      await shown(page, 'ALPHAEND');
      await settle(800);
      const theme = (id: string) => page.eval(`AibThemes.paint(${JSON.stringify(id)})`);
      const shot = async (name: string) => {
        if (!SHOTS) return;
        Deno.mkdirSync(SHOTS, { recursive: true });
        const r = (await page.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
        Deno.writeFileSync(`${SHOTS}/${TAG}-${name}.png`, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)));
      };
      const measure = () => page.eval<M>(MEASURE);

      for (const [id, label] of [['teal-light', 'light'], ['teal-dark', 'dark']]) {
        await theme(id);
        await settle(300);
        await shot(`${label}-chats`);
      }
      await theme('teal-light');
      await settle(300);
      const one = await measure();
      console.log(`one chat: ${JSON.stringify(one)}`);
      if (!one.strip) throw new Error('the chat tab strip shows');
      near(one.pane.y, 0, 'panel starts at the top of the window');
      near(one.tabs.y, one.strip.y, 'tab row top = chat tab strip top');
      near(one.tabs.h, one.strip.h, 'tab row height = chat tab strip height');
      near(one.tabs.x, one.pane.x, 'tabs start at the panel edge');
      near(one.strip.right, one.pane.x, 'chat tab strip ends at the panel edge');
      near(one.first.x - one.pane.x, 9, 'first tab box from the panel edge (old CSS: 1 px border + 8 px row padding; label text 12 px in)');
      check(one.gaps.every((g) => g === 5 || g === 2 || g === 3 || g === 6), `tab gaps ${one.gaps}`);
      check(one.hideInRow && one.hide, 'the hide button is in the tab row');
      if (one.hide) {
        near(one.hide.y + one.hide.h / 2, one.tabs.y + one.tabs.h / 2, 'hide button vertically centred');
        near(one.tabs.right - one.hide.right, 6, 'hide button at the right end of the row', 3);
      }
      check(one.header.y >= one.strip!.bottom - 1 && one.header.right <= one.pane.x + 1, 'chat header: under the top row, ends at the panel edge');

      // choosing the other chat changes nothing about the panel
      await lab.select(b);
      await shown(page, 'BETAEND');
      await settle(500);
      const sw = await measure();
      near(sw.pane.w, one.pane.w, 'panel width after a chat switch', 0);
      near(sw.pane.x, one.pane.x, 'panel left edge after a chat switch', 0);
      near(sw.tabs.h, one.tabs.h, 'tab row height after a chat switch', 0);
      near(sw.first.x, one.first.x, 'first tab after a chat switch', 0);
      await lab.select(a);
      await shown(page, 'ALPHAEND');

      for (const [id, label] of [['teal-light', 'light'], ['teal-dark', 'dark']]) {
        await theme(id);
        await settle(300);
        await shot(`${label}-one-chat`);
      }

      // split view: one panel tab group, still at the panel edge in the top row
      await page.eval(`AgentSplitUI.splitTab(${JSON.stringify(b.key)}, 'row')`);
      await page.waitFor(`AgentSplitUI.panes().length === 2 && !!document.querySelector('.mirror-msgs')`, 15000, 'two panes');
      await settle(800);
      const sp = await measure();
      console.log(`split: ${JSON.stringify(sp)}`);
      check(sp.groups === 1, 'one panel tab group in split view');
      near(sp.pane.y, 0, 'split: panel starts at the top of the window');
      near(sp.tabs.x, sp.pane.x, 'split: tabs at the panel edge');
      near(sp.first.x - sp.pane.x, 9, 'split: first tab box from the panel edge');
      if (sp.paneStrip) near(sp.tabs.h, sp.paneStrip.h, 'split: tab row height = pane tab strip height');
      near(sp.pane.w, one.pane.w, 'split: panel width unchanged', 0);
      for (const [id, label] of [['teal-light', 'light'], ['teal-dark', 'dark']]) {
        await theme(id);
        await settle(300);
        await shot(`${label}-split`);
      }
      check(page.errors.length === 0, `console errors: ${page.errors.join(' | ')}`);
      const owner = await ownerProblems(page);
      check(!owner, String(owner));
      assert(problems.length === 0, problems.join(' | '));
    } finally {
      await lab.close();
    }
  },
});
