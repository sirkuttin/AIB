/**
 * Agent work lifecycle S3 (design 2.4, 9): the page reads `state`. One item is driven through all NINE states of design 2.2, and the
 * real Activity panel shows each row's label, its place (above the "N finished" fold or inside it) and its icons:
 *
 *   starting            "Starting"                                                         above the fold
 *   working             "Working"                                                          above
 *   waiting-for-input   "Waiting on you"                                                   above
 *   finished-unlanded   "Waiting to land: <reason>"                                        above
 *   landing             "Landing…" and "1 message waiting"                                 above
 *   landed-idle         "Landed"                                                           folded
 *   not-landed          "Not landed: <reason>"            icons Land, Diff, Discard        above
 *   stopped (changes)   "Stopped, not landed (N files): <why>"  icons Land, Diff, Discard  above
 *   closed              "Closed"                                                           folded
 *
 * Test 1 (headless Chrome or Edge, a real AIB, the scripted chats; skipped without a browser): the nine rows, then a click on each of
 * the three icons posts the request of that action. AIB_ACTIVITY_SHOTS=<folder> keeps PNGs of the panel (light and dark) for the states
 * that look different; AIB_ACTIVITY_SHOTS_ONLY=1 takes them without asserting (to shoot the page of an older commit).
 * Test 2 (no browser, real git): a FAILED subagent with changes shows "Stopped, not landed" above the fold and does not land until
 * Land is used; Land lands it. The lifecycle invariant checker runs at the end of both.
 *
 * Run (from app): deno test -A ../work/deno/activity_states_e2e_test.ts
 */
import { createRequire } from 'node:module';
import { assert, assertEquals } from './_assert.ts';
import { browserPath, Lab, ownerProblems, sleep } from './_scroll_lab.ts';
import { FAKE_UNIQUE, NODE, pause, until } from './_connection.ts';
import { makeRepo, runGit } from './_worktree_fixtures.ts';
import { assertInvariants } from './_invariants.ts';
import { Registry } from '../../app/server/swarm/registry.ts';
import { readHandoffs, updateHandoffs } from '../../app/server/swarm/handoff.ts';
import { newLanding, Swarm } from '../../app/server/swarm/service.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { readSubagents, type SubagentRecord } from '../../app/server/subagents/service.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';

type Json = Record<string, unknown>;
const NOW = Date.now() / 1000;
const SHOTS = Deno.env.get('AIB_ACTIVITY_SHOTS') ?? '';
const SHOTS_ONLY = Deno.env.get('AIB_ACTIVITY_SHOTS_ONLY') === '1';
const SHOT_TAG = Deno.env.get('AIB_ACTIVITY_SHOTS_TAG') ?? 'after';

const SEC = (key: string) => `#projectActivity > .sp-grp[data-key=${JSON.stringify(key)}]`;
/** The Lead row of one section: where it is, its words and its icons (null when it is not drawn: folded away). */
const ROW = (main: string) => `(() => {
  const sec = document.querySelector(${JSON.stringify(SEC(main))});
  if (!sec) return { section: false };
  const cards = [...sec.querySelectorAll('.sa-scroll .subagent-card')];
  const toggle = sec.querySelector('.sa-toggle');
  const at = cards.findIndex((b) => b.querySelector('.sa-title') && b.querySelector('.sa-title').textContent === 'Lead job');
  const card = at < 0 ? null : cards[at];
  const tAt = toggle ? [...sec.querySelectorAll('.sa-scroll > *')].indexOf(toggle) : -1;
  return {
    section: true,
    present: !!card,
    above: !!card && (!toggle || [...sec.querySelectorAll('.sa-scroll > *')].indexOf(card.closest('.sa-askwrap') || card) < tAt),
    label: card ? card.title.split('\\n').pop() : '',
    text: card ? card.innerText.replace(/\\s+/g, ' ').trim() : '',
    acts: card ? [...card.querySelectorAll('.sa-act')].map((x) => x.dataset.act) : [],
    toggle: toggle ? toggle.getAttribute('aria-label') : '',
    open: toggle ? toggle.getAttribute('aria-expanded') === 'true' : false,
  };
})()`;
interface Row {
  section: boolean;
  present: boolean;
  above: boolean;
  label: string;
  text: string;
  acts: string[];
  toggle: string;
  open: boolean;
}

const record = (id: string, chatId: string, chatKey: string, parentId: string, parentKey: string, project: string): Json => ({
  id,
  title: 'Lead job',
  project,
  parent: { live: parentId, lasting: parentKey },
  chat: { live: chatId, lasting: chatKey, provider: 'codex', model: '', mode: 'auto', label: 'Codex' },
  brief: { goal: 'g', owns: [], avoid: [], done_when: 'd', reply_with: 'r', test_cmd: 'none', read_only: false, context_files: [] },
  picked_by: 'main agent',
  rule: '',
  why: '',
  worktree: { path: '', branch: `studio/helper-${id}`, base: 'main', start: '' },
  state: 'working',
  reason: '',
  createdAt: NOW - 300,
  turnEndedAt: 'x', // a scripted chat: the swarm watcher never reports it
  cursor: 0,
  reports: [],
  merge: null,
  notes: [],
  listed: true, // AIB never closes a listed chat: the row stays while the state changes
  byUser: true,
  listedAt: NOW - 300,
});

interface Step {
  state: string;
  patch: Json;
  files?: number;
  label: string;
  above: boolean;
  acts: string[];
  text?: string[];
}

const queued = () => ({ ...newLanding('merge', 'tool', Date.now(), 0), lastRefusal: 'its tests are still running' });
const STEPS: Step[] = [
  { state: 'starting', patch: { state: 'starting' }, label: 'Starting', above: true, acts: [] },
  { state: 'working', patch: { state: 'working' }, label: 'Working', above: true, acts: [] },
  { state: 'waiting-for-input', patch: { state: 'waiting' }, label: 'Waiting on you', above: true, acts: [] },
  {
    state: 'finished-unlanded',
    patch: { state: 'done', endedAt: NOW, landing: queued() },
    label: 'Waiting to land: its tests are still running',
    above: true,
    acts: [],
  },
  {
    state: 'landing',
    patch: { state: 'done', endedAt: NOW, landing: { ...newLanding('merge', 'tool', Date.now(), 0), stage: 'landing' }, waitingMessages: [{ text: 'one more thing', at: NOW }] },
    label: 'Landing…',
    above: true,
    acts: [],
    text: ['Landing…', '1 message waiting'],
  },
  {
    state: 'landed-idle',
    patch: { state: 'merged', landing: null, waitingMessages: [], merge: { tipBefore: 'a', landed: 'b', commits: 1, at: NOW, undo: null, again: null } },
    label: 'Landed',
    above: false,
    acts: [],
  },
  {
    state: 'not-landed',
    patch: { state: 'failed', reason: 'conflicts', merge: null, landing: null },
    label: 'Not landed: it conflicts with the branch',
    above: true,
    acts: ['land', 'diff', 'discard'],
  },
  {
    state: 'stopped',
    patch: { state: 'stopped', reason: 'the turn was stopped', endedAt: NOW, merge: null, landing: null },
    files: 3,
    label: 'Stopped, not landed (3 files): the turn was stopped',
    above: true,
    acts: ['land', 'diff', 'discard'],
  },
  { state: 'closed', patch: { state: 'merged', reason: '', cleanedAt: NOW, merge: { tipBefore: 'a', landed: 'b', commits: 1, at: NOW, undo: null, again: null } }, label: 'Closed', above: false, acts: [] },
];

Deno.test({
  name: 'activity_states_e2e: one item through all nine states: each row\'s label, fold and icons; the three icons post their action',
  ignore: !browserPath,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const lab = await Lab.open(1600, 900, undefined, { fastList: true });
    try {
      const page = lab.page;
      const registry = new Registry(lab.fx.state);
      const project = lab.fx.workspace;
      const main = await lab.chat();
      await main.start();
      main.say('MAINEND');
      const helper = await lab.chat();
      await helper.start();
      helper.say('HELPEREND');
      await lab.select(main);
      await page.waitFor(`!!document.querySelector(${JSON.stringify(SEC(main.key))})`, 20000, 'the main chat has its section');
      const id = 'h_state0001';
      await registry.update(id, () => record(id, helper.id, helper.key, main.id, main.key, project) as never);
      const seen: Record<string, Row> = {};
      let posted: Json[] = [];
      for (const step of STEPS) {
        if (step.state === 'finished-unlanded') {
          helper.end(); // its turn is over: from here the chat is idle and the work is what the row is about
          await sleep(1500);
        }
        // the ledger entry the swarm writes when it tells the main agent of stopped work (the lab has no real copy, so the swarm's own
        // sweep drops it as gone: it is written again each time the row is read)
        const handoff = () => {
          // the lab's swarm settles made-up records (a landing nothing runs is rolled back, a waiting helper with no open request goes back
          // to working): the step's record is put back each time the row is read, so the page is judged on the state it is given
          void registry.patch(id, step.patch as never);
          if (step.files) {
            updateHandoffs(lab.fx.state, (items) => {
              items[id] = { id, kind: 'helper', title: 'Lead job', to: { live: main.id, lasting: main.key, name: 'main' }, why: 'stopped', files: step.files!, at: NOW };
            });
          }
        };
        handoff();
        await registry.patch(id, step.patch as never);
        const want = SHOTS_ONLY ? '' : step.label;
        const read = async (): Promise<Row> => {
          handoff();
          let row = await page.eval<Row>(ROW(main.key));
          if (row.toggle && !row.present && !step.above && !SHOTS_ONLY) { // folded: open "N finished" to find the row, then close it again
            await page.eval(`document.querySelector(${JSON.stringify(SEC(main.key) + ' .sa-toggle')}).click()`);
            await sleep(200);
            row = await page.eval<Row>(ROW(main.key));
            await page.eval(`document.querySelector(${JSON.stringify(SEC(main.key) + ' .sa-toggle')}).click()`);
          }
          return row;
        };
        if (!SHOTS_ONLY) {
          let row: Row | null = null;
          const deadline = Date.now() + 25_000;
          while (Date.now() < deadline) {
            row = await read();
            if (row.present && row.label === want) break;
            await sleep(250);
          }
          assert(row && row.present && row.label === want, `${step.state}: the row says ${JSON.stringify(want)}, got ${JSON.stringify(row)}`);
          if (step.above) assert(row.above, `${step.state}: above the fold: ${JSON.stringify(row)}`);
          else {
            const closed = await page.eval<Row>(ROW(main.key));
            assert(!closed.present || !closed.open, `${step.state}: folded away`);
            assert(closed.toggle.includes('finished'), `${step.state}: it is under "N finished": ${JSON.stringify(closed)}`);
          }
          assertEquals(row.acts, step.acts, `${step.state}: icons`);
          for (const said of step.text ?? []) assert(row.text.includes(said), `${step.state}: ${JSON.stringify(row.text)} says ${said}`);
          seen[step.state] = row;
        } else await sleep(2500);
        if (SHOTS && ["finished-unlanded", "landing", "not-landed", "stopped"].includes(step.state)) {
          // the swarm of the lab may settle a made-up record under the shot: shoot again until the row still says what the step says
          for (let attempt = 0; attempt < 6; attempt++) {
            handoff();
            await registry.patch(id, step.patch as never);
            await sleep(600);
            await shoot(page, main.key, `${SHOT_TAG}-${step.state}`);
            if (SHOTS_ONLY || (await page.eval<Row>(ROW(main.key))).label === step.label) break;
          }
        }
        if (step.state === 'stopped' && !SHOTS_ONLY) {
          // the three icons of the stopped row post their action for this work (the server's answer is its own tests': there is no real copy here)
          await page.eval(`window.__work = []; const f = window.fetch; window.fetch = function (u, i) { if (String(u).includes('swarm/work')) window.__work.push(JSON.parse(i.body)); return f.apply(this, arguments); }`);
          for (const [n, act] of ['land', 'diff', 'discard'].entries()) {
            const click = `(() => { const b = document.querySelector(${JSON.stringify(SEC(main.key) + ' .sa-act-' + act)}); if (b) b.click(); return !!b; })()`;
            let clicked = false;
            for (let i = 0; i < 40 && !clicked; i++) {
              handoff();
              clicked = await page.eval<boolean>(click);
              if (!clicked) await sleep(250);
            }
            assert(clicked, `the ${act} icon is on the stopped row`);
            await page.waitFor(`window.__work.length >= ${n + 1}`, 10000, `the ${act} request`);
          }
          posted = await page.eval<Json[]>('window.__work');
        }
      }
      if (SHOTS_ONLY) return;
      assertEquals(Object.keys(seen), STEPS.map((s) => s.state), 'every one of the nine states was shown');

      assertEquals(posted.map((p) => [p.work, p.action, p.conversationId]), [[id, 'land', main.id], [id, 'diff', main.id], [id, 'discard', main.id]]);
      assert(page.errors.length === 0 || page.errors.every((e) => /swarm\/work|404|409/.test(e)), `console errors: ${page.errors.join(' | ')}`);
      assertInvariants(lab.fx.state);
      const owner = await ownerProblems(page);
      assert(!owner, owner);
    } finally {
      await lab.close();
    }
  },
});

/** The Activity panel (the right column) as a PNG in the light and the dark theme. */
async function shoot(page: Awaited<ReturnType<typeof Lab.open>>['page'], key: string, name: string): Promise<void> {
  await Deno.mkdir(SHOTS, { recursive: true });
  const before = await page.eval<string>(`document.documentElement.getAttribute('data-theme') || ''`);
  const clip = await page.eval<{ x: number; y: number; width: number; height: number }>(`(() => {
    const r = document.querySelector(${JSON.stringify(SEC(key))}).getBoundingClientRect();
    return { x: Math.max(0, r.left - 8), y: Math.max(0, r.top - 30), width: Math.min(innerWidth - Math.max(0, r.left - 8), r.width + 16), height: Math.min(innerHeight, r.height + 60) };
  })()`);
  for (const theme of ['teal-light', 'teal-dark']) {
    await page.eval(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)})`);
    await sleep(200);
    const png = await page.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 2 } });
    Deno.writeFileSync(`${SHOTS}/${name}-${theme.replace('teal-', '')}.png`, Uint8Array.from(atob(String(png.data ?? '')), (c) => c.charCodeAt(0)));
  }
  if (before) await page.eval(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(before)})`);
}

// ---- test 2: a failed subagent with changes ----------------------------------------------------------------------------------------
const T = { sanitizeResources: false, sanitizeOps: false };

Deno.test({
  ...T,
  name: 'activity_states_e2e: a failed subagent with changes is "Stopped, not landed" above the fold, never lands by itself, and lands when Land is used',
  async fn() {
    const dir = Deno.realPathSync(Deno.makeTempDirSync({ prefix: 'aib-activity-states-' }));
    const state = pathOf(dir, 'state');
    const project = makeRepo(pathOf(dir, 'proj'));
    runGit(project, 'config', 'user.name', 't');
    runGit(project, 'config', 'user.email', 't@t');
    runGit(project, 'config', 'core.autocrlf', 'false');
    const aib = new Aib({ stateDir: state, port: 0 }, { keeper: null });
    aib.ownerProbe = () => null;
    aib.agentLaunch = () => Promise.resolve([['unused'], {}]);
    aib.connectionFactory = (_command, cwd, provider, options) =>
      new Connection([NODE, FAKE_UNIQUE, '--models'], cwd, provider, { ...(options ?? {}), env: { ...(options?.env ?? {}), PYTHONUTF8: '1' } });
    const swarm = new Swarm({ stateDir: state, host: aib, settings: aib.settings });
    try {
      const main = await aib.connect('claude', project, null, {});
      for (let i = 0; i < 300 && main.busy; i++) await pause(50);
      // the subagent's worktree and record, as subagents/service.ts makes them; it FAILED (an API error): stopped, with a file changed
      const root = aib.subagents!.root;
      const hash = wt.repoHash(project);
      const slug = 'sub-failed1';
      const path = pathOf(root, hash, slug);
      Deno.mkdirSync(pathOf(root, hash), { recursive: true });
      const start = runGit(project, 'rev-parse', 'HEAD').trim();
      runGit(project, 'worktree', 'add', '-q', '-b', `studio/${slug}`, path, start);
      runGit(project, 'worktree', 'lock', '--reason', 'AIB subagent', path);
      Deno.writeTextFileSync(pathOf(path, 'half_done.txt'), 'the work before it failed\n');
      runGit(path, 'add', '-A');
      runGit(path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'half done');
      const id = 'sa_failed1';
      const rec: SubagentRecord = {
        id, kind: 'subagent', chat: main.id, lasting: '', project, folder: project, slug, branch: `studio/${slug}`, path, snapshot: start, tree: '',
        state: 'stopped', toolUseId: 'toolu_f1', agentId: 'agentF1', agentType: 'general-purpose', description: 'Failed builder',
        createdAt: NOW, stoppedAt: NOW, stoppedWhy: 'the agent failed (API error)',
      } as SubagentRecord;
      Deno.writeTextFileSync(pathOf(state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: { [id]: rec } }));
      for (let i = 0; i < 4; i++) await swarm.poll();
      // it is stopped: the main agent was told once, the Activity row says it is not landed, and nothing landed
      await until(() => (readSubagents(state)[id] ? true : false) && !!readHandoffs(state)[id], 'the stopped work was handed to the main agent', 20);
      for (let i = 0; i < 4; i++) await swarm.poll();
      const words = aib.subagents!.activity(main.id).agentF1;
      assertEquals([words.state, words.files, words.work], ['stopped', 1, id], JSON.stringify(words));
      const U = createRequire(import.meta.url)('../../app/page/subagents-ui.js');
      const model = U.model([{ key: 'agentF1', agentId: 'agentF1', live: true, state: 'idle', title: 'Failed builder', created: 1, since: 2, worktree: words }], 9000, '', true);
      assertEquals(model.top.map((i: Json) => [i.key, i.label, i.acts]), [['agentF1', 'Stopped, not landed (1 file): the agent failed (API error)', id]], 'above the fold with its icons');
      assertEquals(model.done.length, 0);
      assert(wt.lexists(path), 'its worktree is kept');
      assertEquals(runGit(project, 'log', '--format=%s', '-n', '5').includes('half done'), false, 'it did not land by itself');
      assertEquals(swarm.registry.get(id)?.landing ?? null, null, 'no landing entry nobody asked for');
      assertInvariants(state, (await aib.liveList()) as never);
      // Land (what the icon posts): queued explicit, then landed
      const [code, reply] = await swarm.tool(main.id, 'unlanded_work', { work: id, action: 'land' });
      assertEquals(code, 200, JSON.stringify(reply));
      for (let i = 0; i < 40 && !runGit(project, 'log', '--format=%s', '-n', '10').includes('AIB: subagent'); i++) {
        await swarm.poll();
        await pause(300);
      }
      assert(runGit(project, 'log', '--format=%s', '-n', '10').includes('AIB: subagent'), 'Land landed it');
      assertEquals(Deno.readTextFileSync(pathOf(project, 'half_done.txt')), 'the work before it failed\n');
      for (let i = 0; i < 3; i++) await swarm.poll();
      assertInvariants(state, (await aib.liveList()) as never);
    } finally {
      await swarm.stopWatching();
      await aib.close().catch(() => {});
      for (let i = 0; i < 20; i++) {
        try {
          Deno.removeSync(dir, { recursive: true });
          break;
        } catch {
          await pause(200);
        }
      }
    }
  },
});

