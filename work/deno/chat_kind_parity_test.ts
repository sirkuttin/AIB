/**
 * Chat-kind parity matrix (owner rule 2026-12-11): "With respect to the main chat, a helper needs to work identically to a subagent.
 * To the helper chat itself, it should be able to do everything and work like a main chat session would in our app."
 *
 * ROWS = main chat, helper chat, subagent. CAPABILITIES = what the owner sees a chat of that kind do. Each cell is measured (a served
 * tool list, a prompt, the matcher's decision at every level, or a whole AIB with fake agents: gather()). Every cell is measured; a gap
 * has a ledger line saying why it stays. A cell that does not apply to a row is OK. work/deno/chat_kind_parity_ledger.json lists today's gaps
 * ("<row> x <capability>": why). The test fails both ways, like agent_parity_test.ts: a gap that is fixed must leave the ledger,
 * and a cell that breaks without a ledger line is a new gap. The behaviours that need a whole AIB (a helper following its main chat's
 * mode, a refused mode on reopen, a lead's subagent landing through the lead) are the scenarios of
 * helper_parent_level_scenario_test.ts, named in each capability below.
 *
 * Owner-decided exceptions (2026-12-11, NOT gaps): a helper chat cannot start helpers (only a main chat does) and has no
 * merge_into_project (the chat that started it lands its work).
 *
 * Run (from app): deno test -A ../work/deno/chat_kind_parity_test.ts   (AIB_KIND_PARITY_PRINT=1 prints the measured gaps as ledger JSON)
 */
import { assert, assertEquals } from './_assert.ts';
import { until, pause } from './_connection.ts';
import { Box } from './_helper_box.ts';
import { assertInvariants } from './_invariants.ts';
import { runGit, write } from './_worktree_fixtures.ts';
import { nativeOffByConfig } from '../../app/server/acp/native_off_env.ts';
import { readHelpers } from '../../app/server/swarm/registry.ts';
import { END_IDLE_MS } from '../../app/server/swarm/service.ts';
import { levelOf } from '../../app/server/swarm/levels.ts';
import { swarmHelperRows } from '../../app/server/remote/payloads.ts';
import { readSubagents } from '../../app/server/subagents/service.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { servedToolList } from '../../app/server/artifacts/mcp.ts';
import { HELPER_WORKTREE_PROMPT, WORKTREE_PROMPT, worktreePromptFor } from '../../app/server/acp/prompts.ts';
import { type MatchContext, parentLevelDecision } from '../../app/server/allow/matcher.ts';

type Json = Record<string, unknown>;
const ROWS = ['main', 'helper', 'subagent'] as const;
type Row = typeof ROWS[number];
type Cell = { ok: true } | { ok: false; why: string };
const OK: Cell = { ok: true };
const no = (why: string): Cell => ({ ok: false, why });

const ctxOf: Record<Row, Json> = {
  main: { main: true, worktree: true, restricted: false },
  helper: { nested: true, worktree: false, restricted: false },
  subagent: {},
};
const actionsOf = (row: Row, tool: string): string[] => {
  const t = servedToolList(ctxOf[row] as never).find((x) => x.name === tool) as Json | undefined;
  return (((t?.inputSchema as Json | undefined)?.properties as Json | undefined)?.action as Json | undefined)?.enum as string[] ?? [];
};
const toolsOf = (row: Row): string[] => servedToolList(ctxOf[row] as never).map((t) => String(t.name));

/** The matcher's decision for a Claude-shaped edit request inside / outside the subagent's folder at a parent level. */
function decide(level: 0 | 1 | 2 | 3, where: 'inside' | 'outside'): string {
  const root = 'C:\\aib-kind-parity\\proj';
  const file = where === 'inside' ? `${root}\\made.txt` : 'C:\\aib-kind-parity\\elsewhere\\x.txt';
  const params = { sessionId: 's', toolCall: { toolCallId: 't1', title: 'Write', kind: 'edit', rawInput: { file_path: file }, locations: [{ path: file }] } };
  const ctx: MatchContext = { provider: 'claude', toolName: 'Write', mode: null, cwd: root, project: root, scratch: null, stateDir: null };
  const d = parentLevelDecision(params, ctx, [root], level);
  return d === null ? 'ask' : d.allow ? 'allow' : 'refuse';
}

// ---- what a real AIB shows (one box for the whole matrix) -----------------------------------------------------------------------
interface Facts {
  parentLevel: number | null;
  helperLevel: number | null;
  mainHelpersCounted: number;
  phoneRows: string[];
  autoLanded: boolean;
  helperEnded: boolean;
  stale: { main: string[]; helper: string[] };
  resumedJobs: number;
  /** A bypass helper's OWN session's `rm -f $S/*` in its worktree: the decision at its head's level (null: it would ask the owner). */
  ownRequest: string;
}

async function gather(): Promise<Facts> {
  await using box = new Box();
  // a chat in its own copy at the default (ask) mode, its helper working
  const main = await box.main('default');
  const { id, chat } = await box.helperOf(main, { provider: 'claude', why: 'parity measure' }); // a provider that offers every level (Codex has no ask mode)
  const record = box.swarm.registry.get(id)!;
  const parentLevel = levelOf('claude', 'default');
  const helperLevel = levelOf(record.chat.provider, box.modeOf(chat));
  await box.swarm.poll();
  const mainHelpersCounted = Number(main.attention().helpers);
  const phoneRows = swarmHelperRows(readHelpers(box.state), main.id).map((r) => r.state);
  // stale: both chats were served an old tool list (a stand-in keeper: the check needs one)
  const stale = { main: [] as string[], helper: [] as string[] };
  for (const [name, c] of [['main', main], ['helper', chat]] as const) {
    Object.defineProperty(c, 'keeper', { value: {}, configurable: true });
    box.aib.served?.tools(c.id, ['publish', 'update', 'list']);
    stale[name] = box.aib.staleWhy(c);
  }
  // its work, ended naturally: it lands in the project's main branch by itself (no merge_helper), the chat stays idle
  await until(() => {
    for (const key of [...chat.permissions.keys()]) chat.permission(key, 'yes'); // its brief turn asks once (the fake's approval)
    return !chat.busy;
  }, 'the helper turn to end', 20);
  write(record.worktree.path, 'helper-made.txt', 'made\n');
  runGit(record.worktree.path, 'add', '--', 'helper-made.txt');
  runGit(record.worktree.path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'helper work');
  const landDeadline = Date.now() + 30_000;
  while (Date.now() < landDeadline && !readTree(box.project, 'helper-made.txt')) {
    await box.swarm.poll();
    await pause(150);
  }
  const autoLanded = readTree(box.project, 'helper-made.txt');
  // a finished helper: its turn is over, its report is in; the idle limit (the app's own default) passes
  if (chat.busy) chat.cancel();
  await until(() => !chat.busy, 'the helper idle', 20);
  await until(async () => (await box.swarm.poll(), ['stopped', 'done', 'merged'].includes(box.swarm.registry.get(id)?.state ?? '')), 'the helper finished', 20);
  box.swarm.clock = () => Date.now() + END_IDLE_MS + 5_000;
  let helperEnded = false;
  for (let i = 0; i < 30 && !helperEnded; i++) {
    await box.swarm.poll();
    helperEnded = chat.closed;
    if (!helperEnded) await pause(150);
  }
  box.swarm.clock = Date.now;
  // a subagent that finishes twice: its first merge is kept as job 1
  const folder = await box.main('bypassPermissions', {});
  const first = box.subagent(folder.id, 'first.txt', 'one\n');
  write(first.path, 'notes.md', 'scratch\n'); // a scratch file keeps the worktree after the landing, so it can be resumed (one_landing_path_e2e (c))
  await landed(box, first.id);
  const all = readSubagents(box.state);
  all[first.id] = { ...all[first.id], state: 'running', continuedAt: Date.now() / 1000 };
  Deno.writeTextFileSync(pathOf(box.state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: all }));
  await pause(20);
  write(first.path, 'second.txt', 'two\n');
  runGit(first.path, 'add', 'second.txt');
  runGit(first.path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'second work');
  const done = readSubagents(box.state);
  done[first.id] = { ...done[first.id], state: 'done', doneAt: Date.now() / 1000 + 1 };
  Deno.writeTextFileSync(pathOf(box.state, 'subagent-worktrees.json'), JSON.stringify({ version: 1, subagents: done }));
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await box.swarm.poll();
    const h = box.swarm.registry.get(first.id);
    if (h && !h.landing && readTree(box.project, 'second.txt')) break;
    await pause(150);
  }
  const resumedJobs = box.swarm.registry.get(first.id)?.jobs?.length ?? 0;
  const bypassHead = await box.main('bypassPermissions');
  const bypassHelper = (await box.helperOf(bypassHead, { provider: 'claude', why: 'own request parity' })).chat;
  const own = {
    sessionId: bypassHelper.sessionId,
    toolCall: { toolCallId: 'own-1', title: 'rm', kind: 'execute', rawInput: { command: 'S=out; rm -f $S/*' } },
    options: [],
  };
  const answer = (bypassHelper as unknown as { $parentLevelAnswer(p: unknown): { allow: boolean } | null }).$parentLevelAnswer(own);
  const ownRequest = answer === null ? 'asks the owner' : answer.allow ? 'allow' : 'deny';
  assertInvariants(box.state, (await box.aib.liveList()) as never);
  return { parentLevel, helperLevel, mainHelpersCounted, phoneRows, helperEnded, stale, resumedJobs, autoLanded, ownRequest };
}

const readTree = (project: string, file: string): boolean => runGit(project, 'ls-tree', '-r', '--name-only', 'HEAD').split(/\r?\n/).includes(file);

/** The subagent's first work is in the folder's branch and its landing is over. */
async function landed(box: Box, id: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await box.swarm.poll();
    const h = box.swarm.registry.get(id);
    if (h?.state === 'merged' && !h.landing && readTree(box.project, 'first.txt')) return;
    await pause(150);
  }
  throw new Error('the first subagent never landed');
}

const facts = await gather();

interface Capability {
  name: string;
  /** What the owner sees; the scenario test (if any) that proves the whole-AIB part. */
  note: string;
  run(row: Row): Cell;
}

const CAPABILITIES: Capability[] = [
  {
    name: 'tools-unlanded-work',
    note: 'the work_* actions of the helper tool (handle the leftovers of its own subagents)',
    run: (row) => row === 'subagent' || actionsOf(row, 'helper').includes('work_land') ? OK : no('no work_* actions'),
  },
  {
    name: 'tools-subagent-merge',
    note: "the merge action of the helper tool (retry its own subagents' landing); a scenario lands a lead's subagent through the lead",
    run: (row) => row === 'subagent' || actionsOf(row, 'helper').includes('merge') ? OK : no('no merge action'),
  },
  {
    name: 'tools-start-helpers',
    note: 'OWNER EXCEPTION: only a main chat starts helpers; a helper chat must keep NO start action',
    run: (row) => row === 'helper' ? (actionsOf(row, 'helper').includes('start') ? no('a helper can start helpers (the owner decided: it cannot)') : OK) : OK,
  },
  {
    name: 'tools-merge-into-project',
    note: "OWNER EXCEPTION: a helper's work is landed by the chat that started it, so it has no merge_into_project",
    run: (row) => row === 'main' ? (toolsOf(row).includes('merge_into_project') ? OK : no('a main chat in its own copy lacks merge_into_project')) : row === 'helper' && toolsOf(row).includes('merge_into_project') ? no('a helper must not merge itself') : OK,
  },
  {
    name: 'tools-publish-docs',
    note: 'publish, artifacts, doc and drawing',
    run: (row) => row === 'subagent' || ['publish', 'artifacts', 'doc', 'drawing'].every((n) => toolsOf(row).includes(n)) ? OK : no('missing an artifact or doc tool'),
  },
  {
    name: 'instructions-match-tools',
    note: 'the own-copy text names only tools the chat has (a helper is not told to merge_into_project)',
    run: (row) => {
      if (row === 'subagent') return OK;
      const text = worktreePromptFor(row === 'helper' ? 'helper' : 'main');
      const told = /with the merge_into_project tool|merge_into_project tool \(action merge\)/.test(text);
      if (told && !toolsOf(row).includes('merge_into_project')) return no('its instructions tell it to use merge_into_project, which it lacks');
      return row === 'helper' && text === WORKTREE_PROMPT ? no('a helper gets the main chat text') : OK;
    },
  },
  {
    name: 'own-subagents-parent-level',
    note: "a chat's own native subagents are decided at the chat's level at EVERY level (scenarios: bypass/default/plan, accept-edits, project-folder chat)",
    run: (row) => {
      if (row === 'subagent') return OK;
      const got = [decide(0, 'inside'), decide(1, 'inside'), decide(2, 'inside'), decide(2, 'outside'), decide(3, 'inside'), decide(3, 'outside')].join(',');
      const want = 'refuse,ask,allow,ask,allow,refuse'; // plan, default, accept-edits (in, out), bypass (in, out)
      return got === want ? OK : no(`levels decide ${got}, want ${want}`);
    },
  },
  {
    name: 'start-helpers-block-kept',
    note: 'OWNER EXCEPTION kept: a helper never gets the start tool, its prompt says it cannot start helpers',
    run: (row) => row === 'helper' && !/cannot start helpers/.test(HELPER_WORKTREE_PROMPT) ? no('its text does not say it cannot start helpers') : OK,
  },
  // ---- measured through a real AIB (Aib, Swarm, real git, fake agents): gather() above ----
  {
    name: 'parent-level-exact',
    note: "a helper starts at the level of its main chat (ask -> ask); a subagent is decided at its parent's level",
    run: (row) =>
      row !== 'helper' || facts.helperLevel === facts.parentLevel ? OK : no(
        `a helper of a default-mode (ask) parent starts at level ${facts.helperLevel}, its parent is at ${facts.parentLevel}: edits in its copy are never asked, a subagent's are (owner rule 2026-11-29: a copy needs no per-edit asking; the 2026-12-11 rule asks for the parent's level; the owner decides)`,
      ),
  },
  {
    name: 'counted-running',
    note: "the main chat's status chip, inbox and phone count its working helpers with its subagents (attention().helpers)",
    run: (row) => row !== 'helper' || facts.mainHelpersCounted === 1 ? OK : no(`the parent's attention counts ${facts.mainHelpersCounted} working helpers, want 1`),
  },
  {
    name: 'phone-parent-row',
    note: "the phone's Subagents card of the main chat lists its working helper",
    run: (row) => row !== 'helper' || (facts.phoneRows.length === 1 && facts.phoneRows[0] === 'running') ? OK : no(`the phone card lists ${JSON.stringify(facts.phoneRows)}`),
  },
  {
    name: 'auto-land',
    note: "a finished helper lands in the project by itself through the one landing queue, the way a finished subagent does",
    run: (row) => row !== 'helper' || facts.autoLanded ? OK : no('a helper of a chat in its own copy, finished naturally with changes, did not land in the project by itself'),
  },
  {
    name: 'shutdown-on-finish',
    note: 'a finished helper chat ends (its processes stop) soon after its report, like a subagent that is reaped when it finishes',
    run: (row) => row !== 'helper' || facts.helperEnded ? OK : no('a finished helper stayed open past the idle limit: its processes keep running'),
  },
  {
    name: 'stale-restart',
    note: 'a helper chat served an old tool list is stale like a main chat (it restarts to pick up new tools, prompt, hooks, tool servers)',
    run: (row) => row === 'subagent' || facts.stale[row].includes('tools') ? OK : no(`a ${row} chat served an old tool list is not stale (${JSON.stringify(facts.stale[row])})`),
  },
  {
    name: 'parallel-when-native-off',
    note: 'an agent whose native subagents are off by config (OpenCode, Kilo, Vibe) works in parallel through the helper tool; a helper has no start action',
    run: (row) =>
      row !== 'helper' || !nativeOffByConfig('opencode') || actionsOf('helper', 'helper').includes('start') ? OK : no(
        'an agent whose native subagents are off (OpenCode-style) has no isolated parallel work inside a helper: it cannot start helpers (owner decision), so its own subagents stay on and are asked not to edit files',
      ),
  },
  {
    name: 'own-request-head-level',
    note: "a helper's OWN session request is decided at its head's level like a subagent's (bypass: answered, never a card for the owner)",
    run: (row) => row !== 'helper' || facts.ownRequest === 'allow' ? OK : no(`a bypass helper's own request: ${facts.ownRequest}, want allow`),
  },
  {
    name: 'undo-per-job',
    note: 'a subagent that finishes twice (resumed) keeps its first merge as job 1 with its own Undo',
    run: (row) => row !== 'subagent' || facts.resumedJobs === 1 ? OK : no(`a resumed subagent's second finish overwrote its merge record (jobs kept: ${facts.resumedJobs}, want 1)`),
  },
];

// ---- the ledger ----------------------------------------------------------------------------------------------------------------
const LEDGER_URL = new URL('./chat_kind_parity_ledger.json', import.meta.url);
const LEDGER: Record<string, string> = JSON.parse(Deno.readTextFileSync(LEDGER_URL));
const key = (row: string, capability: string) => `${row} x ${capability}`;

const measured: Record<string, string> = {};
for (const row of ROWS) {
  for (const cap of CAPABILITIES) {
    const cell = cap.run(row);
    if (!cell.ok) measured[key(row, cap.name)] = cell.why;
  }
}

Deno.test({
  name: 'chat-kind parity: every cell of main / helper / subagent x capability works or is a ledgered gap',
  fn() {
    const problems: string[] = [];
    for (const row of ROWS) {
      for (const cap of CAPABILITIES) {
        const k = key(row, cap.name);
        const why = measured[k];
        const listed = Object.hasOwn(LEDGER, k);
        if (!why && listed) problems.push(`"${k}" works now; remove it from work/deno/chat_kind_parity_ledger.json (it said: ${LEDGER[k]})`);
        if (why && !listed) problems.push(`"${k}" is a new gap: ${why}. Fix it, or add it to work/deno/chat_kind_parity_ledger.json`);
      }
    }
    assertEquals(problems, [], problems.join('\n'));
  },
});

Deno.test({
  name: 'chat-kind parity ledger: every entry names a row and a capability that exist',
  fn() {
    const names = new Set(CAPABILITIES.map((c) => c.name));
    for (const k of Object.keys(LEDGER)) {
      const [row, cap] = k.split(' x ');
      assert((ROWS as readonly string[]).includes(row) && names.has(cap), `ledger entry "${k}" names a row or capability that does not exist any more`);
    }
  },
});

Deno.test({
  name: 'chat-kind parity: the owner exceptions hold (a helper cannot start helpers, has no merge_into_project, and says so)',
  fn() {
    assert(!actionsOf('helper', 'helper').includes('start'), 'no start action for a helper');
    assert(!toolsOf('helper').includes('merge_into_project'), 'no merge_into_project for a helper');
    assert(actionsOf('main', 'helper').includes('start'), 'a main chat starts helpers');
    assert(toolsOf('main').includes('merge_into_project'));
  },
});

if (Deno.env.get('AIB_KIND_PARITY_PRINT') === '1') console.log(JSON.stringify(measured, null, 2));
