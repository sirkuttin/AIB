/**
 * The one fallback path for AIB's chat instructions (acp/connection.ts artifactPrompt): an agent that takes an ACP system prompt
 * gets the text there; every other agent gets the same text in front of its next message, once per opening (the first turn, and
 * again after a resume or take-over), inside a <studio-context> block so the chat view never shows it as the user's words.
 * Connection-level: no agent process is started.
 */
import { assert, assertEquals } from './_assert.ts';
import { FAKE, NODE } from './_connection.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import { ARTIFACT_PROMPT, HELPER_RULE, INSTRUCTIONS_MARK, NATIVE_ASKED_NOTE, nativeSubagentLine, PARALLEL_RULE } from '../../app/server/acp/prompts.ts';
import { artifactToolCommand } from '../../app/server/artifacts/mcp.ts';
import { Aib } from '../../app/server/host/aib.ts';
import { AGENT_LIST } from '../../app/server/agents/agent_table.ts';
import { stripAibContext } from '../../app/server/transcripts/normalize.ts';

const T = { sanitizeResources: false, sanitizeOps: false };

function chat(provider: string, systemPrompt: boolean): Connection {
  const c = new Connection([NODE, FAKE], Deno.cwd(), provider, { start: false });
  const own = artifactToolCommand();
  c.mcpServers = [{ name: 'studio_artifact', command: own.command, args: [...own.args], env: [] }] as never;
  if (systemPrompt) c.initial = { agentCapabilities: { sessionCapabilities: { systemPrompt: {} } } };
  return c;
}

Deno.test({
  name: 'instructions: an agent with a system prompt gets it there; no fallback text is queued',
  ...T,
  fn() {
    const c = chat('claude', true);
    let fallback = '';
    c.promptFallback = (t) => {
      fallback = t;
    };
    const out = c.artifactPrompt(c.mcpServers) as { systemPrompt?: { content: { text: string }[] } };
    assert(out.systemPrompt?.content.some((x) => x.text.includes(ARTIFACT_PROMPT)));
    assertEquals(fallback, '');
  },
});

Deno.test({
  name: 'instructions: every catalog agent with no system prompt gets the same text, on the first turn and again after a resume, hidden from the chat view',
  ...T,
  async fn() {
    const state = Deno.makeTempDirSync({ prefix: 'aib-instr-' });
    const aib = new Aib({ stateDir: state, port: 0, ownersDir: null, autoReconnect: false, artifactTransport: 'stdio' } as never);
    try {
      const seen = new Set<string>();
      for (const a of AGENT_LIST) {
        const c = chat(a.id, false);
        aib.$wire(c);
        const next = async () => (await c.contextForPrompt!(c)) as [string, unknown] | null;
        // first turn: session/new
        assertEquals(c.artifactPrompt(c.mcpServers), {}, `${a.id}: no systemPrompt in session/new`);
        const first = await next();
        assert(first, `${a.id}: instructions in front of the first message`);
        for (const part of [INSTRUCTIONS_MARK, ARTIFACT_PROMPT, HELPER_RULE, PARALLEL_RULE]) assert(first[0].includes(part), `${a.id}: has ${part.slice(0, 30)}`);
        assertEquals(stripAibContext(first[0]).trim(), '', `${a.id}: nothing of it is visible as the user's words`);
        // the one per-agent line: agents whose own subagents AIB cannot turn off are asked not to let them edit files (agent table, subagent control)
        assertEquals(first[0].includes(NATIVE_ASKED_NOTE), nativeSubagentLine(a.id, false) === NATIVE_ASKED_NOTE, `${a.id}: that request is there exactly for the agents that need it`);
        seen.add(first[0].replace(`\n${NATIVE_ASKED_NOTE}`, '').replaceAll(c.id, '<chat>').replace(/\s+/g, ' ').trim()); // the scratch folder is per chat
        // a second opening before the first message is sent replaces the unsent copy (no stacking)
        c.artifactPrompt(c.mcpServers);
        assertEquals((aib.$ownContext.get(c.id) ?? []).length, 1, `${a.id}: not stacked`);
        // sent once, then gone
        await c.contextSent!(c, (await next())![1]);
        assertEquals(await next(), null, `${a.id}: said once`);
        // resume / take-over: session/load tells it again
        c.artifactPrompt(c.mcpServers);
        const again = await next();
        assert(again && again[0].includes(INSTRUCTIONS_MARK), `${a.id}: told again after a resume`);
      }
      assertEquals(seen.size, 1, 'one text for every agent, apart from the subagent request');
    } finally {
      await aib.close().catch(() => {});
      try {
        Deno.removeSync(state, { recursive: true });
      } catch { /* held */ }
    }
  },
});
