/**
 * Chat-kind parity matrix (owner rule 2026-12-11): "With respect to the main chat, a helper needs to work identically to a subagent.
 * To the helper chat itself, it should be able to do everything and work like a main chat session would in our app."
 *
 * ROWS = main chat, helper chat, subagent. CAPABILITIES = what the owner sees a chat of that kind do. Each cell is measured (a served
 * tool list, a prompt, the matcher's decision at every level) or DECLARED (a gap that is known and not measured yet: its cell says so
 * and has a ledger line). A cell that does not apply to a row is OK. work/deno/chat_kind_parity_ledger.json lists today's gaps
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
  // ---- declared gaps (known, not measured yet): the ledger lists each; fixing one means measuring it here and removing its line ----
  declared('parent-level-exact', 'helper', 'a helper of a default-mode (ask) parent starts at the edit level, never at ask (owner rule 2026-11-29: a copy needs no per-edit asking); subagents ask as the parent would'),
  declared('counted-running', 'helper', "the parent's status chip and inbox count native subagents only, not its running helpers (Activity's header does)"),
  declared('phone-parent-row', 'helper', "the phone's Subagents card of the parent lists native subagents only (remote/payloads.ts)"),
  declared('auto-land', 'helper', 'a helper of a copy-parent waits for merge_helper; only a helper beside a folder chat lands by itself'),
  declared('shutdown-on-finish', 'helper', "a finished helper's processes run up to 30 minutes (a listed one until closed); a subagent's are reaped at once"),
  declared('stale-restart', 'helper', 'a helper restarts after an update only for `control`, not for new tools, prompt, hooks or tool servers'),
  declared('parallel-when-native-off', 'helper', 'an agent whose native subagents are off (OpenCode-style) has no parallel work inside a helper: it cannot start helpers'),
  declared('undo-per-job', 'subagent', "a resumed subagent's second finish overwrites its merge record (a helper keeps jobs[])"),
];

function declared(name: string, row: Row, why: string): Capability {
  return { name, note: `declared gap: ${why}`, run: (r) => r === row ? no(why) : OK };
}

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
