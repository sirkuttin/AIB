/**
 * Claude Code 2.1.271+ hands a subagent's report back as a tool input (SubagentHandback, tool_input.message); SubagentStop's
 * last_assistant_message "is not the delivered report" then. Every reader of a Claude subagent's final report is pinned here with both
 * payload shapes (old: last_assistant_message / Agent result text; new: the hand-back call and tool_response.handbackReport):
 *
 *   subagents/handback.ts          the shared readers (finalMessage, deliveredReport, reportOfTranscript, reportOfText)
 *   transcripts/store.ts           Activity's "Result" and its Completed marker for a subagent's transcript
 *   .claude/hooks/aib-guard.ts     the stop-anyway escape hatch of the repo's SubagentStop guard
 * The readers that do not read a report (subagents/service.ts hooks, landing commit "AIB: subagent <description>", swarm hand-off lines,
 * keeper hookforward*.go, the stream's agentId / toolResponse reads) are pinned as unchanged by their own tests; the real-Claude run
 * is subagent_handback_e2e_test.ts.
 */
import { assert, assertEquals } from './_assert.ts';
import { deliveredReport, finalMessage, handbackMessage, reportOfText, reportOfTranscript } from '../../app/server/subagents/handback.ts';
import { Catalog } from '../../app/server/transcripts/monitor.ts';
import { subagentMessage } from '../../app/server/worktrees/merge.ts';

const REPORT = 'Built it.\n\nTwo files changed.';
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:';
const framed = (report: string) => `${FRAME}\n${report.split('\n').map((l) => (l ? '  ' + l : l)).join('\n')}\nagentId: a1 (use SendMessage with to: 'a1')\n<usage>subagent_tokens: 15\ntool_uses: 0\nduration_ms: 311</usage>`;
const row = (role: string, content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: role, message: { role, content, ...extra } });
const handBackCall = (message: string) => row('assistant', [{ type: 'tool_use', id: 'toolu_h1', name: 'SubagentHandback', input: { message } }], { stop_reason: 'tool_use' });

Deno.test('handback.ts: reportOfText strips the hand-back frame and the trailing agentId / usage lines', () => {
  assertEquals(reportOfText(framed(REPORT)), REPORT);
  assertEquals(reportOfText('plain old text\n'), 'plain old text');
});

Deno.test('handback.ts: deliveredReport reads the Agent tool result in both shapes', () => {
  // old: content[0].text is the report (observed with the real Claude Code 2.1.310)
  assertEquals(deliveredReport({ tool_response: { status: 'completed', agentId: 'a1', content: [{ type: 'text', text: REPORT }] } }), REPORT);
  // the stream's rawOutput form: the framed text
  assertEquals(deliveredReport([{ type: 'text', text: framed(REPORT) }]), REPORT);
  // new: handbackReport.text wins over the framed content
  assertEquals(
    deliveredReport({ status: 'completed', handback: 'send', handbackReport: { text: REPORT }, content: [{ type: 'text', text: framed('something else') }] }),
    REPORT,
  );
  // new, content only (frame)
  assertEquals(deliveredReport({ handback: 'send', content: [{ type: 'text', text: framed(REPORT) }] }), REPORT);
  assertEquals(deliveredReport({ status: 'async_launched', agentId: 'a1' }), '');
  assertEquals(deliveredReport(null), '');
});

Deno.test('handback.ts: finalMessage (SubagentStop) takes the delivered report, falls back to last_assistant_message', () => {
  const old = { hook_event_name: 'SubagentStop', agent_id: 'a1', last_assistant_message: REPORT };
  assertEquals(finalMessage(old), REPORT);
  // new: last_assistant_message is not the report; the hand-back message is (named by the input, or found in the transcript)
  const named = { ...old, last_assistant_message: 'Done.', tool_input: { message: REPORT } };
  assertEquals(finalMessage(named), REPORT);
  const transcript = [row('user', 'task'), handBackCall(REPORT)].join('\n');
  assertEquals(finalMessage({ ...old, last_assistant_message: 'Done.' }, transcript), REPORT);
  // a transcript that never handed back does not override the old field
  assertEquals(finalMessage(old, [row('user', 'task'), row('assistant', [{ type: 'text', text: 'other' }])].join('\n')), REPORT);
  assertEquals(finalMessage({}), '');
});

Deno.test('handback.ts: reportOfTranscript and handbackMessage', () => {
  assertEquals(reportOfTranscript([row('user', 't'), handBackCall(REPORT), row('user', [{ type: 'tool_result', tool_use_id: 'toolu_h1', content: 'ok' }])].join('\n')), { report: REPORT, handedBack: true });
  assertEquals(reportOfTranscript([row('user', 't'), row('assistant', [{ type: 'text', text: 'old style' }], { stop_reason: 'end_turn' })].join('\n')), { report: 'old style', handedBack: false });
  // a hand-back that a later text turn followed (the agent was continued) is no longer the end
  assertEquals(reportOfTranscript([handBackCall('first'), row('assistant', [{ type: 'text', text: 'second' }])].join('\n')).handedBack, false);
  assertEquals(handbackMessage({ tool_input: { message: ' hi ' } }), 'hi');
  assertEquals(handbackMessage({ name: 'SubagentHandback', input: { message: 'x' } }), 'x');
});

// ---- Activity: a subagent's transcript (transcripts/store.ts) -------------------------------------------------------------------
async function catalogWith(transcripts: Record<string, string[]>) {
  const claude = Deno.makeTempDirSync({ prefix: 'aib-handback-' });
  try {
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const write = (path: string, text: string) => {
      Deno.mkdirSync(path.replace(/[\\/][^\\/]+$/, ''), { recursive: true });
      Deno.writeTextFileSync(path, text);
    };
    write(`${claude}/enc/sess.jsonl`, JSON.stringify({ type: 'user', sessionId: 'sess', timestamp: now, message: { role: 'user', content: 'go' } }) + '\n');
    for (const [id, rows] of Object.entries(transcripts)) {
      const stamped = rows.map((r) => JSON.stringify({ ...JSON.parse(r), sessionId: 'sess', cwd: 'C:/x', timestamp: now, isSidechain: true }));
      write(`${claude}/enc/sess/subagents/agent-${id}.jsonl`, stamped.join('\n') + '\n');
      write(`${claude}/enc/sess/subagents/agent-${id}.meta.json`, JSON.stringify({ description: id, agentType: 'general-purpose' }));
    }
    const catalog = await Catalog.open(null, claude);
    const agents = (await catalog.agents('claude/enc/sess.jsonl')).filter((a) => !a.main);
    return Object.fromEntries(agents.map((a) => [a.agentId as string, a]));
  } finally {
    try {
      Deno.removeSync(claude, { recursive: true });
    } catch { /* a file still open */ }
  }
}

Deno.test('Activity: a subagent that ended on SubagentHandback is Completed and its Result is the delivered report', async () => {
  const by = await catalogWith({
    oldstyle: [row('user', 'task'), row('assistant', [{ type: 'text', text: 'Old style report' }], { stop_reason: 'end_turn' })],
    handback: [
      row('user', 'task'),
      row('assistant', [{ type: 'text', text: 'Working on it' }], { stop_reason: 'tool_use' }),
      handBackCall('New style report'),
      row('user', [{ type: 'tool_result', tool_use_id: 'toolu_h1', content: 'delivered' }]),
    ],
  });
  assertEquals([by.oldstyle.completedMarker, by.oldstyle.result], [true, 'Old style report']);
  assertEquals([by.handback.completedMarker, by.handback.result], [true, 'New style report']);
});

// ---- the readers that never read a report keep working with either shape ----------------------------------------------------------
Deno.test('Landing commit names the subagent by its description, never its report', () => {
  assertEquals(subagentMessage('sr edit'), 'AIB: subagent sr edit');
});

// ---- .claude/hooks/aib-guard.ts stop-anyway ------------------------------------------------------------------------------------------
const GUARD = decodeURIComponent(new URL('../../.claude/hooks/aib-guard.ts', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');

async function guardStop(input: Record<string, unknown>, tmp: string): Promise<string> {
  const child = new Deno.Command(Deno.execPath(), {
    args: ['run', '--quiet', '--no-prompt', '--no-config', '--no-lock', '--allow-read', '--allow-write', '--allow-env', '--allow-run=git', GUARD, 'stop'],
    env: { TEMP: tmp, TMP: tmp, TMPDIR: tmp },
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'null',
  }).spawn();
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(JSON.stringify(input)));
  await writer.close();
  return new TextDecoder().decode((await child.output()).stdout).trim();
}

Deno.test('aib-guard stop: [stop-anyway: ...] is read from last_assistant_message (old) and from the hand-back message (new)', async () => {
  const tmp = Deno.makeTempDirSync({ prefix: 'aib-guard-hb-' });
  try {
    const transcriptPath = `${tmp}/agent.jsonl`;
    const base = (n: string, last: string, extra: Record<string, unknown> = {}) => ({
      hook_event_name: 'SubagentStop',
      agent_id: `guard-${n}`,
      agent_type: 'general-purpose',
      agent_transcript_path: transcriptPath,
      last_assistant_message: last,
      background_tasks: [{ id: 'bgtask1', type: 'shell', status: 'running', command: 'sleep 999' }],
      ...extra,
    });
    // the agent's own transcript names the running shell, so the guard blocks a stop without the tag
    Deno.writeTextFileSync(transcriptPath, row('assistant', [{ type: 'text', text: 'started bgtask1' }]) + '\n');
    assert((await guardStop(base('none', 'Done.'), tmp)).includes('"decision":"block"'), 'no tag: must block');
    assertEquals(await guardStop(base('old', 'Stopping. [stop-anyway: owner asked]'), tmp), '');
    assertEquals(await guardStop(base('named', 'Done.', { tool_input: { message: 'Report. [stop-anyway: owner asked]' } }), tmp), '');
    Deno.writeTextFileSync(transcriptPath, [row('assistant', [{ type: 'text', text: 'started bgtask1' }]), handBackCall('Report. [stop-anyway: owner asked]')].join('\n') + '\n');
    assertEquals(await guardStop(base('transcript', 'Done.'), tmp), '');
    // a hand-back WITHOUT the tag still blocks
    Deno.writeTextFileSync(transcriptPath, [row('assistant', [{ type: 'text', text: 'started bgtask1' }]), handBackCall('Report only')].join('\n') + '\n');
    assert((await guardStop(base('untagged', 'Done.'), tmp)).includes('"decision":"block"'), 'hand-back without tag: must block');
  } finally {
    Deno.removeSync(tmp, { recursive: true });
  }
});
