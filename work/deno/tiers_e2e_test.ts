/**
 * Agent tiers end to end (lifecycle slice S6, owner decision 2026-12-09): a real AIB server and a headless browser, no window.
 *
 *   T1  New chat: the Agent menu lists every agent. Claude Code, Codex, Gemini and OpenCode (full) carry no label and no limits;
 *       every other agent sits under "Beta, limited" with its limits under the name, and those words are the ones the server
 *       generates from the agent table (agents/tiers.ts), the same words the phone's New chat reads from /api/remote/new/options.
 *   T2  Pick Cursor (a fake program on PATH answers as Cursor): the Agent chip says "Beta, limited" and the New chat form shows
 *       its limits; start the chat: the chat's Agent chip says "Beta, limited" and its tooltip has the limits ("its own subagents
 *       edit this folder directly": Cursor's subagents cannot be turned off).
 *   T3  A Claude Code chat: the chip carries no beta label and no limits anywhere.
 *   Screenshots (light and dark): AIB_DOCPAGE_SHOTS=<folder> keeps them.
 */
import { assert, assertEquals } from './_assert.ts';
import { Fixture, FAKE_LAUNCHER, SEP, TEST_OPTIONS, until } from './_host_fixture.ts';
import { NODE } from './_fakes.ts';
import { Browser, browserPath, type Page } from './_doc_browser.ts';
import { projectKey } from '../../app/server/desktop/project_delete.ts';
import { AGENT_LIST } from '../../app/server/agents/agent_table.ts';
import { betaAgent } from '../../app/server/agents/beta_catalog.ts';
import { tierView } from '../../app/server/agents/tiers.ts';

const WIN = Deno.build.os === 'windows';
const FULL = ['claude', 'codex', 'gemini', 'opencode'];

Deno.test({
  name: 'tiers: New chat and the chat chip show full or Beta, limited with the right limits (Cursor limited, Claude Code full)',
  ignore: !browserPath,
  ...TEST_OPTIONS,
  async fn() {
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      giveUp = setTimeout(() => reject(new Error('gave up after 10 minutes')), 10 * 60_000);
    });
    await using fx = new Fixture();
    let browser: Browser | undefined;
    try {
      await Promise.race([deadline, run(fx, (b) => (browser = b))]);
    } finally {
      clearTimeout(giveUp);
      await browser?.close();
    }
  },
});

/** AIB teal light or dark (the page's own themes: data-theme on <html>). */
const theme = (page: Page, value: 'light' | 'dark') =>
  page.eval(`document.documentElement.setAttribute('data-theme', 'teal-${value}')`);

const MENU = `JSON.stringify({
  groups: [...document.querySelectorAll('.chip-menu-group')].map((g) => g.textContent),
  items: [...document.querySelectorAll('.chip-menu-item')].map((b) => ({
    id: b.dataset.value,
    name: b.querySelector('.chip-menu-name')?.firstChild?.textContent || '',
    tag: b.querySelector('.chip-menu-tag')?.textContent || '',
    desc: b.querySelector('.chip-menu-desc')?.textContent || '',
    group: (() => { let n = b.previousElementSibling; while (n && !n.classList.contains('chip-menu-group')) n = n.previousElementSibling; return n ? n.textContent : ''; })(),
  })),
})`;

async function run(fx: Fixture, keep: (b: Browser) => void): Promise<void> {
  const r = fx.root;
  // a program the agent table knows as Cursor (cursor-agent on PATH) that is the fake ACP agent
  const bin = `${r}${SEP}fakebin`;
  Deno.mkdirSync(bin, { recursive: true });
  if (WIN) Deno.writeTextFileSync(`${bin}${SEP}cursor-agent.cmd`, `@"${NODE}" "${FAKE_LAUNCHER}"\r\n`); // no %*: the fake takes no arguments (Cursor's "acp")
  else Deno.writeTextFileSync(`${bin}${SEP}cursor-agent`, `#!/bin/sh\nexec "${NODE}" "${FAKE_LAUNCHER}"\n`, { mode: 0o755 });
  const home = `${r}${SEP}home`;
  for (const d of ['appdata', 'localappdata', 'home']) Deno.mkdirSync(`${r}${SEP}${d}`, { recursive: true });
  const path = bin + (WIN ? ';' : ':') + (Deno.env.get('PATH') ?? Deno.env.get('Path') ?? '');
  const web = await fx.startWeb(['--in-process', '--no-auto-reconnect'], {
    env: {
      USERPROFILE: home,
      HOME: home,
      APPDATA: `${r}${SEP}appdata`,
      LOCALAPPDATA: `${r}${SEP}localappdata`,
      CODEX_HOME: `${home}${SEP}.codex`,
      AIB_UPDATE_API_BASE: 'http://127.0.0.1:9',
      // the Cursor stand-in is a temp program (not under work/): allowed, on the test auth the guard asks for (loopback, dummy key, temp config)
      AGENT_STUDIO_ALLOW_REAL_AGENT: '1',
      CURSOR_API_ENDPOINT: 'http://127.0.0.1:9',
      CURSOR_API_KEY: 'dummy-test-key',
      CURSOR_CONFIG_DIR: `${home}${SEP}cursor-config`,
      PATH: path,
      Path: path,
    },
  });
  try {
    const browser = await Browser.launch();
    keep(browser);
    const url = `http://127.0.0.1:${web.port}/?w=w1&kind=project&project=${encodeURIComponent(projectKey(fx.workspace))}`;
    const ready = `document.body.classList.contains('new-chat') && !!document.getElementById('chip-agent')`;

    // T1: the Agent menu of New chat
    const page = await browser.open(url, 1400, 900);
    await page.waitFor(ready, 30_000, 'the New chat view');
    await page.waitFor(`document.getElementById('chip-agent').textContent.includes('Claude Code')`, 30_000, 'the agent chip');
    await page.click('#chip-agent');
    await page.waitFor(`document.querySelectorAll('.chip-menu-item').length >= 3`, 15_000, 'the Agent menu');
    const menu = JSON.parse(await page.eval<string>(MENU)) as {
      groups: string[];
      items: { id: string; name: string; tag: string; desc: string; group: string }[];
    };
    assertEquals(menu.items.map((i) => i.id).filter((id) => AGENT_LIST.some((a) => a.id === id)).sort(), AGENT_LIST.map((a) => a.id).filter((id) => id !== 'codex').sort(), 'every catalog agent is in the menu (Codex is not installed here: a built-in that is missing is not offered)');
    for (const a of AGENT_LIST) {
      const item = menu.items.find((i) => i.id === a.id);
      if (!item) continue; // Codex: checked through the settings rows below
      const want = tierView(a.id);
      if (FULL.includes(a.id)) {
        assertEquals(a.tier, 'full');
        assertEquals([item.group, item.desc], ['', ''], `${a.id}: full tier shows no beta label`);
        assert(!/beta|limited/i.test(item.tag), `${a.id}: tag ${item.tag}`); // the tag may be a reason (Not installed)
      } else {
        assertEquals(item.group, 'Beta, limited', `${a.id}: listed under Beta, limited`);
        const only = want.limits.replace(/^Beta, limited:? ?/, '').replace(/^[a-z]/, (c) => c.toUpperCase()).replace(/^.$/, '');
        assertEquals(item.desc, only, `${a.id}: its limits (under the group label) are the words generated from the agent table`);
        if (['cursor', 'goose', 'cline', 'kimi', 'antigravity'].includes(a.id)) {
          assert(item.desc.toLowerCase().includes('its own subagents edit this folder directly'), `${a.id} is marked as editing the folder directly`);
        } else {
          assert(!item.desc.toLowerCase().includes('its own subagents edit'), `${a.id}: subagents are controlled, no such line`);
        }
        assert(betaAgent(a.id), `${a.id} is a Beta catalog agent`);
      }
    }
    for (const mode of ['light', 'dark'] as const) {
      await theme(page, mode);
      if (await page.eval<boolean>(`!document.querySelector('.chip-menu-item')`)) await page.click('#chip-agent'); // a poll may have closed it
      await page.waitFor(`!!document.querySelector('.chip-menu-item[data-value="cursor"]')`, 15_000, 'the Agent menu');
      await page.shot(`1-new-chat-agent-menu-${mode}`);
    }
    await theme(page, 'light');

    // the phone's New chat reads the same words from the PC
    const tiers = await page.eval<string>(`fetch('/api/live/settings').then((r) => r.json()).then((s) => JSON.stringify((s.agents || []).map((a) => [a.id, a.tier, a.tierLabel, a.tierLimits])))`);
    for (const [id, tier, label, limits] of JSON.parse(tiers) as [string, string, string, string][]) {
      const want = tierView(id);
      assertEquals([tier, label, limits], [want.tier, want.label, want.limits], `settings row of ${id}`);
    }

    // T2: pick Cursor (the menu closed while the page polled: open it again)
    assertEquals(menu.items.find((i) => i.id === 'cursor')?.tag, '', 'Cursor is found on PATH and can start a chat');
    if (await page.eval<boolean>(`!document.querySelector('.chip-menu-item')`)) await page.click('#chip-agent');
    await page.waitFor(`!!document.querySelector('.chip-menu-item[data-value="cursor"]')`, 15_000, 'the Agent menu');
    await page.click('.chip-menu-item[data-value="cursor"]');
    await page.waitFor(`document.getElementById('chip-agent').textContent.includes('Beta, limited')`, 15_000, 'the chip says Beta, limited');
    const cursor = tierView('cursor');
    assertEquals(await page.eval<string>(`document.getElementById('ncLimits').textContent`), cursor.limits, 'New chat shows Cursor limits');
    assert(await page.eval<boolean>(`!document.getElementById('ncLimits').hidden`));
    await page.shot('2-new-chat-cursor-picked');
    await page.eval(`(() => { const p = document.getElementById('prompt'); p.value = 'hello cursor'; p.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await page.click('#send');
    await page.waitFor(`!document.body.classList.contains('new-chat') && !!document.querySelector('.chip-agent.chip-static')`, 60_000, 'the Cursor chat opens').catch(async (e) => {
      throw new Error(e.message + ' :: ' + (await page.eval<string>('document.body.innerText.slice(0, 1500)')) + ' :: ' + JSON.stringify(await web.listing()));
    });
    const chip = await page.eval<string>(`JSON.stringify({ text: document.querySelector('.chip-agent.chip-static .chip-v').textContent, title: document.querySelector('.chip-agent.chip-static').title })`);
    const c = JSON.parse(chip) as { text: string; title: string };
    assert(c.text.includes('Beta, limited'), `Cursor chat chip: ${c.text}`);
    assert(c.title.includes(cursor.limits) && c.title.includes('edit this folder directly'), `Cursor chat chip tooltip: ${c.title}`);
    await theme(page, 'light');
    await page.shot('3-cursor-chat-chip-light');
    await theme(page, 'dark');
    await page.shot('3-cursor-chat-chip-dark');
    await theme(page, 'light');

    // T3: a Claude Code chat has no beta label anywhere
    const page2 = page; // the same window: New chat again, Claude Code picked from the menu
    await page2.eval(`document.getElementById('new').click()`);
    await page2.waitFor(ready, 30_000, 'the New chat view');
    await page2.click('#chip-agent');
    await page2.waitFor(`!!document.querySelector('.chip-menu-item[data-value="claude"]')`, 15_000, 'the Agent menu');
    await page2.click('.chip-menu-item[data-value="claude"]');
    await page2.waitFor(`document.getElementById('chip-agent').textContent.includes('Claude Code')`, 30_000, 'Claude Code is picked');
    assertEquals(await page2.eval<string>(`document.getElementById('ncLimits').hidden ? '' : 'shown'`), '', 'no limits line for a full-tier agent');
    await page2.eval(`(() => { const p = document.getElementById('prompt'); p.value = 'hello claude'; p.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    await page2.click('#send');
    await page2.waitFor(`!document.body.classList.contains('new-chat') && !!document.querySelector('.chip-agent.chip-static')`, 60_000, 'the Claude chat opens');
    const chip2 = JSON.parse(
      await page2.eval<string>(`JSON.stringify({ text: document.querySelector('.chip-agent.chip-static .chip-v').textContent, title: document.querySelector('.chip-agent.chip-static').title })`),
    ) as { text: string; title: string };
    assert(!/beta|limited/i.test(chip2.text + chip2.title), `Claude chat chip has no beta label: ${JSON.stringify(chip2)}`);
    await theme(page2, 'light');
    await page2.shot('4-claude-chat-chip-light');
    await theme(page2, 'dark');
    await page2.shot('4-claude-chat-chip-dark');
    await until(async () => ((await web.listing()).connections as unknown[]).length >= 2, 'both chats listed', 30);
  } finally {
    await web.kill();
  }
}
