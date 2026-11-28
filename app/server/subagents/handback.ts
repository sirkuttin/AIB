/**
 * A Claude subagent's final report, from whatever Claude Code delivered (readers of it: transcripts/store.ts for Activity's "Result",
 * the repo guard .claude/hooks/aib-guard.ts carries its own copy of reportOfTranscript / stopMessage because it must stand alone).
 *
 * Claude Code 2.1.271+: a subagent may hand its report back through the SubagentHandback tool (`tool_input.message`); the
 * SubagentStop hook's `last_assistant_message` "is not the delivered report" then. Older versions (and subagents that do not use the
 * tool: forks, the installed 2.1.310 with the flag off) end with a plain assistant text, which is last_assistant_message and the Agent
 * tool result's `content[0].text`. Each reader takes the delivered report when there is one and falls back to the old field.
 *
 * Shapes seen with the real Claude Code (work/deno/subagent_handback_e2e_test.ts, CC 2.1.310, hand-back off):
 *   SubagentStop           {agent_id, agent_transcript_path, last_assistant_message: "<report>"}
 *   PostToolUse(Agent)     tool_response {status, agentId, content: [{type: "text", text: "<report>"}], ...}
 *   ACP tool_call_update   rawOutput [{type: "text", text: "[Subagent hand-back] ... The report follows:\n  <report>\nagentId: ..."}],
 *                          _meta.claudeCode.toolResponse = the same tool_response as the hook's
 * Shape from the binary's schema when the subagent reports through the tool (hand-back on):
 *   PostToolUse(Agent)     tool_response {handback: "send"|"flagged"|"withheld", handbackReport: {text, warning?}, content: [<frame + report>]}
 *   the subagent's transcript: an assistant tool_use {name: "SubagentHandback", input: {message: "<report>"}}
 */

type Json = Record<string, unknown>;
const isDict = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export const HANDBACK_TOOL = 'SubagentHandback';
const FRAME = /^\[Subagent hand-back\][^\n]*?The report follows:[ \t]*\r?\n/;

/** The text of a content value: a string, a {text}, or a list of text blocks. */
export function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (isDict(content)) return str(content.text) || textOfContent(content.content);
  if (Array.isArray(content)) return content.map((b) => (isDict(b) && b.type !== 'tool_use' ? textOfContent(b) : '')).filter(Boolean).join('\n');
  return '';
}

/** A result text without Claude Code's hand-back frame: the report lines (indented by the harness) up to the agentId / usage lines. */
export function reportOfText(text: string): string {
  const frame = FRAME.exec(text);
  if (!frame) return text.trim();
  const out: string[] = [];
  for (const line of text.slice(frame[0].length).split(/\r?\n/)) {
    if (line === '' || /^ {2}/.test(line)) out.push(line.replace(/^ {2}/, ''));
    else break;
  }
  return out.join('\n').trim();
}

/** The report in an Agent tool result (PostToolUse tool_response, or the ACP stream's _meta.claudeCode.toolResponse / rawOutput). */
export function deliveredReport(source: unknown): string {
  let response: unknown = source;
  if (isDict(response) && 'tool_response' in response) response = response.tool_response;
  if (typeof response === 'string') return reportOfText(response);
  if (Array.isArray(response)) return reportOfText(textOfContent(response));
  if (!isDict(response)) return '';
  const handed = response.handbackReport;
  if (isDict(handed) && str(handed.text).trim()) return str(handed.text).trim();
  if (typeof handed === 'string' && handed.trim()) return handed.trim();
  return reportOfText(textOfContent(response.content));
}

/** The message of a SubagentHandback tool call, from the call's input (or the whole tool_use block). */
export function handbackMessage(call: unknown): string {
  if (!isDict(call)) return '';
  const input = isDict(call.tool_input) ? call.tool_input : isDict(call.input) ? call.input : call;
  return str(input.message).trim();
}

/**
 * The report in a subagent's transcript (JSON lines, newest last): the newest SubagentHandback call's message, else the newest
 * assistant text. Pass the tail of the file; a cut first line is skipped.
 */
export function reportOfTranscript(jsonl: string): { report: string; handedBack: boolean } {
  const lines = jsonl.split('\n');
  let text = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    let row: unknown;
    try {
      row = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const msg = isDict(row) && isDict(row.message) ? row.message : null;
    if (!msg || (msg.role !== 'assistant' && !(isDict(row) && row.type === 'assistant')) || !Array.isArray(msg.content)) continue;
    for (const block of [...msg.content].reverse()) {
      if (!isDict(block)) continue;
      if (block.type === 'tool_use' && block.name === HANDBACK_TOOL) {
        const m = handbackMessage(block);
        if (m) return { report: m, handedBack: true };
      } else if (block.type === 'text' && !text && str(block.text).trim()) text = str(block.text).trim();
    }
    if (text) break;
  }
  return { report: text, handedBack: false };
}

/**
 * The final report from a SubagentStop hook input: the delivered report when the input names it (tool_input.message, message of a
 * hand-back), else last_assistant_message (older versions). `transcriptTail` (the agent's own transcript) is the last resort and wins
 * over last_assistant_message when it holds a hand-back call.
 */
export function finalMessage(input: unknown, transcriptTail = ''): string {
  if (!isDict(input)) return '';
  const direct = handbackMessage({ tool_input: input.tool_input }) || (isDict(input.handback) ? handbackMessage(input.handback) : '');
  if (direct) return direct;
  if (transcriptTail) {
    const t = reportOfTranscript(transcriptTail);
    if (t.handedBack) return t.report;
  }
  return str(input.last_assistant_message).trim();
}

/** Reads the last `bytes` of a file as text ('' when unreadable). */
export function tailText(path: string, bytes = 262144): string {
  try {
    using file = Deno.openSync(path, { read: true });
    const size = file.statSync().size;
    file.seekSync(Math.max(0, size - bytes), Deno.SeekMode.Start);
    const buf = new Uint8Array(Math.min(size, bytes));
    const n = file.readSync(buf) ?? 0;
    return new TextDecoder().decode(buf.subarray(0, n));
  } catch {
    return '';
  }
}
