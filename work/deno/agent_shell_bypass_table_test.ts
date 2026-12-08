/** Table-driven checks of two agent-table columns: shellCommand (allow rules read the command) and the bypass mode ids. */
import { assert, assertEquals } from './_assert.ts';
import { AGENT_LIST } from '../../app/server/agents/agent_table.ts';
import { type MatchContext, readRequest } from '../../app/server/allow/matcher.ts';
import { bypassModesOf, PARENT_LEVELS } from '../../app/server/swarm/levels.ts';

const ctx = (provider: string): MatchContext => ({
  provider, toolName: null, mode: 'default', cwd: Deno.cwd(), project: Deno.cwd(), scratch: null, stateDir: null, limitMs: 500,
});
const execute = (rawInput: unknown) => ({ toolCall: { kind: 'execute', title: 'x', rawInput, status: 'pending' }, options: [] });

const titled = (title: unknown) => ({ toolCall: { kind: 'execute', title, status: 'pending' }, options: [] });

for (const a of AGENT_LIST.filter((a) => a.requestShape === 'generic')) {
  Deno.test(`shellCommand of ${a.id}: ${a.shellCommand ?? 'none (every command asks)'}`, () => {
    const read = readRequest(execute({ command: 'git status' }), ctx(a.id));
    if (a.shellCommand === 'rawInput.command') {
      assertEquals(read.kind, 'shell');
      assertEquals(readRequest(execute({}), ctx(a.id)).kind, 'unknown'); // no command text: asks
      assertEquals(readRequest(execute({ command: 'git status', url: 'http://x' }), ctx(a.id)).kind, 'unknown');
    } else if (a.shellCommand === 'title-backticks') {
      assertEquals(read.kind, 'unknown'); // rawInput.command is not what this agent sends
      const shell = readRequest(titled('`git status`'), ctx(a.id));
      assertEquals(shell.kind, 'shell');
      assertEquals(shell.kind === 'shell' ? shell.command : '', 'git status');
      const escaped = readRequest(titled('`echo \\`x\\``'), ctx(a.id));
      assertEquals(escaped.kind === 'shell' ? escaped.command : '', 'echo `x`');
      assertEquals(readRequest(titled('git status'), ctx(a.id)).kind, 'unknown'); // not wrapped in backticks: not its shape
      assertEquals(readRequest(titled('``'), ctx(a.id)).kind, 'unknown');
    } else assertEquals(read.kind, 'unknown');
  });
}

Deno.test('shellCommand: a custom agent reads the ACP common shape; shapes with their own reader say so', () => {
  assertEquals(readRequest(execute({ command: 'git status' }), ctx('custom-x')).kind, 'shell');
  for (const a of AGENT_LIST) assert((a.shellCommand === 'shape') === (a.requestShape !== 'generic'), a.id);
});

for (const a of AGENT_LIST) {
  Deno.test(`bypass mode ids of ${a.id} come from the table`, () => {
    assertEquals(bypassModesOf(a.id), PARENT_LEVELS[a.id][3]);
    if (a.modelServer) assertEquals(bypassModesOf(`${a.id}@x`), PARENT_LEVELS[a.id][3]);
  });
}
