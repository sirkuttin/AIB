/**
 * Scenarios for "opening a saved chat is enough" (owner, 2026-12-22, after a PC reboot: "all chats are 'elsewhere' when they really
 * aren't" and "I don't want to send a message just to restart the chat"). A real AIB (web server with its in-process agent host, temp
 * state and owner folders), the fake ACP agent as Claude and as Codex (work/wake-fixture), and a headless Chrome/Edge on chat.html.
 * Every test asserts what the owner sees and what the agent received.
 *
 *   W1  reboot: the notes AIB left behind name pids that now belong to other, later processes (an unreadable system one too).
 *       Every saved chat opens with no "Elsewhere" and connects by itself; the agent got no prompt. Claude and Codex.
 *   W2  open, change the model, attach a picture, send at once: the agent gets the model first, then ONE prompt with the picture.
 *   W3  the agent refuses the picked model: nothing is sent, the words and the picture stay, the chat says why; Send again goes.
 *   W4  another app's note with a fresh heartbeat still shows "Elsewhere": no connect.
 *   W5  flicking across five chats connects only the one you stop on.
 */
import { assert, assertEquals } from './_assert.ts';
import { browserPath, Browser, type Page } from './_doc_browser.ts';
import { Fixture, nativePath, sleep, until, type Web } from './_host_fixture.ts';
import { WORK } from './_work.ts';
import { iso } from '../../app/server/ownership/probe.ts';
import { announcementPrefix, FORMAT_NAME } from '../../app/server/ownership/probe.ts';
import { processList, processStartTime } from '../../app/server/platform/process_info.ts';

type Json = Record<string, unknown>;
const CLAUDE = nativePath(new URL('wake-fixture/claude.mjs', WORK));
const CODEX = nativePath(new URL('wake-fixture/codex.mjs', WORK));
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

class WakeFixture extends Fixture {
  override agentFlags(): string[] {
    const flags = super.agentFlags();
    flags[flags.indexOf('--claude-launcher') + 1] = CLAUDE;
    return [...flags, '--codex-launcher', CODEX];
  }
}

class Box {
  readonly fx = new WakeFixture();
  web!: Web;
  browser!: Browser;
  page!: Page;
  #saved = 0;

  static open(flags: string[] = []): Box {
    const box = new Box();
    Deno.writeTextFileSync(`${box.fx.root}/wake-agent.json`, JSON.stringify({ flags }));
    return box;
  }

  /** The AIB server (again), and a page on it. delayMs: how long a chat must stay open before it connects (default: the app's). */
  async start(delayMs = 0, port = 0): Promise<void> {
    this.web = await this.fx.startWeb(['--in-process', '--no-auto-reconnect'], { port });
    this.browser ??= await Browser.launch();
    this.page = await this.browser.open('about:blank', 1500, 900);
    if (delayMs) await this.page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__aibTestOpenConnectMs = ${delayMs};` });
    await this.page.goto(`http://127.0.0.1:${this.web.port}/chat.html`);
    await this.page.waitFor('!!document.getElementById("messages")', 15000, 'chat page');
  }

  /** A saved Claude Code transcript (a chat that is not running). */
  savedClaude(title: string): string {
    const session = `${String(++this.#saved).padStart(8, '0')}-aaaa-bbbb-cccc-000000000000`, cwd = this.fx.workspace;
    const folder = `${this.fx.root}/claude/${cwd.replace(/[^A-Za-z0-9]/g, '-')}`;
    Deno.mkdirSync(folder, { recursive: true });
    const at = (s: number) => new Date(Date.now() - 3600_000 + (this.#saved * 10 + s) * 1000).toISOString();
    const row = (type: string, content: string, s: number) =>
      JSON.stringify({ type, sessionId: session, cwd, timestamp: at(s), uuid: `${session}-${s}`, message: { role: type, content: type === 'user' ? content : [{ type: 'text', text: content }] } });
    Deno.writeTextFileSync(`${folder}/${session}.jsonl`, row('user', title, 1) + '\n' + row('assistant', 'done', 2) + '\n');
    const old = new Date(Date.now() - 3600_000); // quiet for an hour: nothing is writing it
    Deno.utimeSync(`${folder}/${session}.jsonl`, old, old);
    return session;
  }

  /** A Codex chat that was open when the PC went down: it talked, then AIB was cut off. */
  async cutOffCodex(): Promise<string> {
    const web = await this.fx.startWeb(['--in-process', '--no-auto-reconnect']);
    const [status, c] = await web.post('connect', { provider: 'codex', cwd: this.fx.workspace });
    assertEquals(status, 200, JSON.stringify(c));
    const sid = c.sessionId as string;
    assertEquals((await web.post('prompt', { id: c.id, text: 'settings?', clientMessageId: 'before' }))[0], 200);
    await until(async () => !(await web.state(c.id as string)).busy, 'the turn', 30);
    await web.kill();
    Deno.removeSync(`${this.fx.root}/agent-codex.log`);
    return sid;
  }

  /** An owner announcement as AIB writes it (or another app, by `client`). */
  note(provider: string, sessionId: string, fields: { pid: number; pidStart?: number | null; heartbeat: number; client?: string; ttl?: number }): string {
    const instance = `cut${fields.pid}`;
    const path = `${this.fx.owners}/${announcementPrefix(provider, sessionId)}--${instance}.json`;
    Deno.writeTextFileSync(
      path,
      JSON.stringify({
        format: FORMAT_NAME,
        version: 1,
        provider,
        sessionId,
        client: { name: fields.client ?? 'agent-studio', version: '0.1.0', instanceId: instance },
        pid: fields.pid,
        pidStart: fields.pidStart ? iso(fields.pidStart) : null,
        hostname: Deno.hostname(),
        cwd: this.fx.workspace,
        state: 'ready',
        announcedAt: iso(fields.heartbeat),
        heartbeatAt: iso(fields.heartbeat),
        ttlSeconds: fields.ttl ?? 30,
      }),
    );
    return path;
  }

  received(provider: 'claude' | 'codex' = 'claude'): Json[] {
    try {
      return Deno.readTextFileSync(`${this.fx.root}/agent-${provider}.log`).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  }
  methods(provider: 'claude' | 'codex' = 'claude'): string[] {
    return this.received(provider).map((m) => String(m.method ?? '')).filter(Boolean);
  }

  /** The chats connected right now, as AIB lists them. */
  async connections(): Promise<Json[]> {
    return ((await this.web.listing()).connections as Json[]).filter((c) => !c.closed);
  }

  row(sessionId: string): string {
    return `[...document.querySelectorAll('button.connection[data-key]')].find((b) => b.dataset.key.includes(${JSON.stringify(sessionId)}))`;
  }
  async select(sessionId: string): Promise<void> {
    await this.page.waitFor(`!!${this.row(sessionId)}`, 20000, `sidebar row ${sessionId}`);
    await this.page.eval(`${this.row(sessionId)}.click()`);
  }
  async connected(sessionId: string): Promise<Json> {
    return await until(async () => (await this.connections()).find((c) => c.sessionId === sessionId && c.ready !== false), `${sessionId} connected`, 30);
  }

  /** What the owner reads about where the chat is: the header, the line under it, and the row. */
  async words(sessionId: string): Promise<string> {
    return await this.page.eval<string>(
      `[document.getElementById('status'), document.getElementById('turnStatus'), document.getElementById('ownershipHint'), ${this.row(sessionId)}]
        .filter((e) => e && !e.hidden).map((e) => e.textContent + ' ' + (e.title || '')).join(' | ')`,
    );
  }
  chip(id: string): Promise<string> {
    return this.page.eval<string>(`document.querySelector('#composerChips .chip-${id} .chip-v')?.textContent || ''`);
  }
  async pick(id: string, value: string): Promise<void> {
    await this.page.waitFor(`!!document.getElementById('chip-${id}')`, 10000, `the ${id} chip`);
    await this.page.click(`#chip-${id}`);
    await this.page.click(`.chip-menu [data-value="${value}"]`);
  }
  async type(text: string): Promise<void> {
    await this.page.click('#prompt');
    await this.page.type(text);
  }
  /** Drop a picture on the composer, as from Explorer. */
  async dropPicture(): Promise<void> {
    await this.page.eval(`(() => {
      const bytes = Uint8Array.from(atob('${PNG}'), (c) => c.charCodeAt(0)), dt = new DataTransfer();
      dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
      const form = document.getElementById('promptForm');
      for (const type of ['dragenter', 'dragover', 'drop']) form.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    })()`);
    await this.page.waitFor(`document.querySelectorAll('#attachmentList .attachment-card').length === 1`, 10000, 'the picture in the composer');
  }
  text(id: string): Promise<string> {
    return this.page.eval<string>(`(() => { const e = document.getElementById('${id}'); return !e || e.hidden ? '' : (e.value ?? '') || e.textContent; })()`);
  }

  async close(): Promise<void> {
    try {
      await this.page?.close();
    } catch { /* gone */ }
    try {
      await this.browser?.close();
    } catch { /* gone */ }
    await this.fx.cleanup();
  }
}

function e2e(name: string, flags: string[], fn: (box: Box) => Promise<void>) {
  Deno.test({
    name,
    ignore: !browserPath,
    sanitizeResources: false,
    sanitizeOps: false,
    async fn() {
      const box = Box.open(flags);
      try {
        await fn(box);
      } finally {
        await box.close();
      }
    },
  });
}

const prompts = (box: Box, p: 'claude' | 'codex' = 'claude') => box.received(p).filter((m) => m.method === 'session/prompt');

e2e('W1 reboot: leftover notes whose pids went to later processes: no "Elsewhere", every chat connects, nothing is sent', [], async (box) => {
  const chats = [box.savedClaude('first chat'), box.savedClaude('second chat'), box.savedClaude('third chat'), box.savedClaude('fourth chat')];
  const codex = await box.cutOffCodex();
  const long = Date.now() / 1000 - 11 * 86400;
  // the owner's case: AIB's note, its pid now a system process started at boot whose start time cannot be read
  const system = Deno.build.os === 'windows' ? (processList().find((p) => p.exe.toLowerCase() === 'svchost.exe' && processStartTime(p.pid) === null)?.pid ?? 4) : 1;
  const notes = [
    box.note('claude', chats[0], { pid: system, pidStart: long - 100, heartbeat: long }),
    box.note('claude', chats[1], { pid: system, pidStart: null, heartbeat: long }),
    box.note('claude', chats[2], { pid: Deno.pid, pidStart: long - 100, heartbeat: long }), // a readable process, started later
    box.note('codex', codex, { pid: system, pidStart: long - 100, heartbeat: long }),
  ];
  // another client's ancient note on an unreadable process does not block either (but is not AIB's to remove)
  const foreign = box.note('claude', chats[3], { pid: system, heartbeat: long, client: 'some-other-app' });
  await box.start();
  for (const [provider, sid] of [...chats.map((s) => ['claude', s]), ['codex', codex]] as [string, string][]) {
    await box.select(sid);
    await box.connected(sid);
    await box.page.waitFor(`document.getElementById('messages').textContent.includes('old answer') || document.getElementById('messages').textContent.includes('done') || document.getElementById('messages').textContent.includes('settings?')`, 15000, 'history');
    const words = await box.words(sid);
    assert(!/elsewhere|another app/i.test(words), `${provider} ${sid}: ${words}`);
    assertEquals(await box.page.eval(`document.getElementById('ownershipPrompt').hidden`), true);
  }
  assertEquals(prompts(box).length, 0, 'Claude was sent nothing');
  assertEquals(prompts(box, 'codex').length, 0, 'Codex was sent nothing');
  assertEquals(box.methods().filter((m) => m === 'session/load').length, 4);
  assert(box.methods('codex').some((m) => m === 'session/load' || m === 'session/resume'), 'Codex loaded its chat');
  await until(() => notes.every((p) => !exists(p)), 'AIB removed its own dead notes', 10);
  assert(exists(foreign), "another app's note is left alone");
});

function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

for (const provider of ['claude', 'codex'] as const) {
  const picked = 'terra-5';
  const openOne = async (box: Box, delay: number) => {
    const sid = provider === 'claude' ? box.savedClaude('change and send') : await box.cutOffCodex();
    await box.start(delay);
    await box.select(sid);
    return sid;
  };
  // the chips need the lists an agent reported: a first chat of the agent leaves them in AIB's memory
  const remember = async (box: Box) => {
    const web = await box.fx.startWeb(['--in-process', '--no-auto-reconnect']);
    const [status, c] = await web.post('connect', { provider, cwd: box.fx.workspace });
    assertEquals(status, 200, JSON.stringify(c));
    await web.post('disconnect', { id: c.id });
    await web.kill();
    Deno.removeSync(`${box.fx.root}/agent-${provider}.log`);
  };

  e2e(`W2 ${provider}: open, pick a model, attach a picture, send at once: model first, then one prompt with the picture`, [], async (box) => {
    await remember(box);
    const sid = await openOne(box, 4000); // the pick and the send come before it would connect by itself
    await box.page.waitFor(`!!document.getElementById('chip-model')`, 10000, 'the model chip before the connection');
    assertEquals(await box.connections(), [], 'not connected yet');
    assert((await box.chip('effort')) !== '' && (await box.chip('mode')) !== '', 'mode and effort show too');
    await box.pick('model', picked);
    assertEquals(await box.chip('model'), 'Terra 5');
    await box.dropPicture();
    await box.type('look at this');
    await box.page.key('Enter');
    await until(() => prompts(box, provider).length === 1, 'the prompt', 30);
    await sleep(1500);
    const got = box.received(provider);
    const change = got.findIndex((m) => m.method === 'session/set_config_option' && (m.params as Json).value === picked);
    const sent = got.findIndex((m) => m.method === 'session/prompt');
    assert(change >= 0 && change < sent, `model before prompt: ${box.methods(provider).join(',')}`);
    assertEquals(prompts(box, provider).length, 1, 'once');
    const blocks = (prompts(box, provider)[0].params as Json).prompt as Json[];
    assertEquals(blocks.filter((b) => b.type === 'image').length, 1, 'with the picture');
    assert(blocks.some((b) => String(b.text ?? '').includes('look at this')));
    await box.page.waitFor(`document.getElementById('prompt').value === '' && !document.querySelector('#attachmentList .attachment-card')`, 10000, 'the composer is empty');
    assertEquals(await box.chip('model'), 'Terra 5');
    const c = await box.connected(sid);
    assert(JSON.stringify(c.settings).includes('"currentValue":"terra-5"'), 'the chat runs on it');
  });

  e2e(`W3 ${provider}: the agent refuses the picked model: nothing is sent, the draft stays, Send again goes`, ['--reject-config'], async (box) => {
    await remember(box);
    await openOne(box, 4000);
    await box.page.waitFor(`!!document.getElementById('chip-model')`, 10000, 'the model chip');
    await box.pick('model', picked);
    await box.dropPicture();
    await box.type('on the new model only');
    await box.page.key('Enter');
    await box.page.waitFor(`/did not take the model/.test(document.getElementById('error').textContent)`, 30000, 'it says why');
    await sleep(2000);
    assertEquals(prompts(box, provider).length, 0, 'nothing went out on another model');
    assertEquals(await box.text('prompt'), 'on the new model only');
    assertEquals(await box.page.eval(`document.querySelectorAll('#attachmentList .attachment-card').length`), 1);
    assert((await box.chip('model')) !== 'Terra 5', 'the chip shows the real model');
    await box.page.waitFor(`!document.getElementById('send').disabled`, 10000, 'Send');
    await box.page.click('#send');
    await until(() => prompts(box, provider).length === 1, 'the owner chose to send', 30);
  });
}

e2e('W2b a message and a model pick while the chat is still connecting: it waits, then goes once, on the new model', [], async (box) => {
  Deno.writeTextFileSync(`${box.fx.root}/wake-agent.json`, JSON.stringify({ loadDelayMs: 4000 }));
  const sid = box.savedClaude('slow one');
  await box.start(50);
  await box.select(sid);
  await until(() => box.methods().includes('session/load'), 'the background connect has started', 30);
  await box.pick('model', 'terra-5');
  await box.type('while connecting');
  await box.page.key('Enter');
  await until(() => prompts(box).length === 1, 'the prompt', 40);
  await sleep(1500);
  assertEquals(prompts(box).length, 1);
  const got = box.received(), change = got.findIndex((m) => m.method === 'session/set_config_option' && (m.params as Json).value === 'terra-5');
  assert(change >= 0 && change < got.findIndex((m) => m.method === 'session/prompt'), `model before prompt: ${box.methods().join(',')}`);
  assertEquals(box.methods().filter((m) => m === 'session/load').length, 1, 'one agent, not two');
});

e2e('W4 another app holding the chat, heartbeat fresh: "Elsewhere", and it does not connect', [], async (box) => {
  const sid = box.savedClaude('held');
  const other = new Deno.Command(Deno.execPath(), { args: ['eval', 'await new Promise((r) => setTimeout(r, 60000))'], stdin: 'null', stdout: 'null', stderr: 'null' }).spawn();
  try {
    box.note('claude', sid, { pid: other.pid, pidStart: processStartTime(other.pid), heartbeat: Date.now() / 1000, ttl: 300, client: 'another-aib' });
    await box.start();
    await box.select(sid);
    await box.page.waitFor(`/Elsewhere/.test(${box.row(sid)}.textContent) || /in use elsewhere/i.test(document.getElementById('ownershipHint').textContent)`, 20000, 'Elsewhere');
    await sleep(2500);
    assertEquals(await box.connections(), []);
    assert(!box.methods().includes('session/load'), 'its conversation was not loaded');
  } finally {
    other.kill('SIGKILL');
    await other.status;
  }
});

e2e('W5 flicking across five chats connects only the one you stop on', [], async (box) => {
  const chats = [1, 2, 3, 4, 5].map((n) => box.savedClaude(`flick ${n}`));
  await box.start(1500);
  for (const sid of chats) await box.page.waitFor(`!!${box.row(sid)}`, 20000, 'rows');
  for (const sid of chats) {
    await box.select(sid);
    await sleep(120);
  }
  const last = chats[4];
  await box.connected(last);
  await sleep(2500);
  assertEquals((await box.connections()).map((c) => c.sessionId), [last]);
  assertEquals(box.methods().filter((m) => m === 'session/load').length, 1);
  assertEquals(prompts(box).length, 0);
});

