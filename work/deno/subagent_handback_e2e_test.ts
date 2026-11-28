/**
 * Claude Code 2.1.271+: a subagent's report is a tool input (SubagentHandback, tool_input.message); SubagentStop's
 * last_assistant_message "is not the delivered report". This runs the REAL Claude Code adapter (work/acp_probe.js) against the stub
 * model API (stub model + dummy key, temp config folder, nothing of the owner's), with command hooks that record what every hook
 * delivers and the ACP stream, for a foreground subagent that answers a known report. It then checks that AIB's readers
 * (subagents/handback.ts) get that report from what was recorded. The recording is also written to $AIB_HANDBACK_RECORD when set.
 *
 * Needs node and the Claude Code ACP adapter (AIB_CLAUDE_ACP or a global npm install).
 */
import { assert, assertEquals } from './_e2e.ts';
import { CLAUDE_ACP, dumped, join, makeProject, NODE_EXE, OwnerUntouched, Stub, stubClaudeEnv, stubText, T, Temp, uuid } from './_e2e_real.ts';
import { acpProbe } from './_e2e.ts';
import { deliveredReport, finalMessage, tailText } from '../../app/server/subagents/handback.ts';
import { Catalog } from '../../app/server/transcripts/monitor.ts';
import { subagentMessage } from '../../app/server/worktrees/merge.ts';

const REPORT = 'REPORT-KNOWN-4711 the build is green and two files changed';
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

const RECORDER = `const fs = require('node:fs');
let s = '';
process.stdin.on('data', (d) => (s += d));
process.stdin.on('end', () => {
  let body = null;
  try { body = JSON.parse(s); } catch { body = s; }
  fs.appendFileSync(process.argv[2], JSON.stringify({ label: process.argv[3], body }) + '\\n');
});
`;

Deno.test({
  name: 'SubagentHandbackE2E real Claude Code: what each hook and the ACP stream deliver for a subagent report',
  ignore: !(NODE_EXE && CLAUDE_ACP),
  ...T,
  async fn() {
    using temp = new Temp('aib-hb-');
    const mark = `hb${uuid().slice(0, 6)}`;
    const project = makeProject(temp.path, mark);
    using _own = new OwnerUntouched([mark]);
    const home = temp.join('home');
    for (const sub of ['claude', 'home/AppData/Roaming', 'home/AppData/Local', 'tmp']) temp.mkdir(...sub.split('/'));
    const recorder = temp.join('rec.js');
    const log = temp.join('hooks.jsonl');
    Deno.writeTextFileSync(recorder, RECORDER);
    const hook = (label: string) => ({ hooks: [{ type: 'command', command: `"${NODE_EXE!.replaceAll('\\', '/')}" "${recorder.replaceAll('\\', '/')}" "${log.replaceAll('\\', '/')}" ${label}` }] });
    const hooks: Record<string, unknown[]> = {};
    for (const event of ['PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'Stop']) hooks[event] = [hook(event)];
    const rules = [
      { when: 'HB-PARENT', reply: { tools: [{ id: 'toolu_hbAgent01', name: 'Agent', input: { description: 'hb report', prompt: 'SUBTASK-HB: answer with the known report', subagent_type: 'general-purpose', run_in_background: false } }] } },
      { when: 'SUBTASK-HB', reply: { text: REPORT } },
      { when: 'toolu_hbAgent01', reply: { text: 'PARENT-DONE' } },
    ];
    await using stub = await Stub.start(temp.path, rules);
    const env: Record<string, string> = {
      ...stubClaudeEnv({
        ...Deno.env.toObject(),
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: home,
        APPDATA: join(home, 'AppData', 'Roaming'),
        LOCALAPPDATA: join(home, 'AppData', 'Local'),
        CLAUDE_CONFIG_DIR: temp.join('claude'),
        TEMP: temp.join('tmp'),
        TMP: temp.join('tmp'),
        TMPDIR: temp.join('tmp'),
      }, stub),
    };
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT']) delete env[name];
    const meta = temp.join('meta.json');
    Deno.writeTextFileSync(meta, JSON.stringify({ claudeCode: { options: { settings: { hooks } } } }));
    const events = temp.join('events.jsonl');
    const out = await new Deno.Command(NODE_EXE!, {
      args: [acpProbe, '--allow', '--mode', 'bypassPermissions', '--meta', meta, '--events', events, CLAUDE_ACP!, 'new', project, 'HB-PARENT go'],
      env,
      clearEnv: true,
      stdin: 'null',
      stdout: 'piped',
      stderr: 'piped',
    }).output();
    assert((dec(out.stdout) + stubText(stub)).includes('PARENT-DONE'), dec(out.stderr).slice(-1500));
    // hooks run async to the turn end: give the last ones a moment
    for (let i = 0; i < 40; i++) {
      try {
        if (Deno.readTextFileSync(log).includes('"label":"Stop"')) break;
      } catch { /* not yet */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    const recorded = Deno.readTextFileSync(log).trim().split('\n').map((l) => JSON.parse(l) as { label: string; body: Record<string, unknown> });
    const streamed = Deno.readTextFileSync(events);
    const keep = Deno.env.get('AIB_HANDBACK_RECORD');
    if (keep) Deno.writeTextFileSync(keep, JSON.stringify({ recorded, events: streamed.split('\n').filter(Boolean).map((l) => JSON.parse(l)), dumped: dumped(stub).slice(-6000) }, null, 1));

    // what the hooks delivered
    const stops = recorded.filter((r) => r.label === 'SubagentStop');
    assert(stops.length === 1, `one SubagentStop expected: ${JSON.stringify(recorded.map((r) => r.label))}`);
    const stopBody = stops[0].body;
    // the subagent's own PostToolUse / the parent's Agent PostToolUse
    const posts = recorded.filter((r) => r.label === 'PostToolUse').map((r) => r.body);
    const agentPost = posts.find((b) => b.tool_name === 'Agent' || b.tool_name === 'Task');
    assert(agentPost, `no PostToolUse for the Agent call: ${JSON.stringify(posts.map((b) => b.tool_name))}`);
    // every reader gets the known report from what this Claude version delivered (old shape: the report is in each of them; with the
    // hand-back tool on, last_assistant_message is not, and finalMessage / the transcript reader take the call's message)
    const fromStop = finalMessage(stopBody, tailText(String(stopBody.agent_transcript_path)));
    const fromAgentPost = deliveredReport(agentPost);
    const updates = streamed.split('\n').filter(Boolean).map((l) => JSON.parse(l).update?.update);
    const fromStream = deliveredReport(updates.find((u) => u?.sessionUpdate === 'tool_call_update' && u.rawOutput)?.rawOutput);
    const fromStreamMeta = deliveredReport(updates.map((u) => u?._meta?.claudeCode?.toolResponse).find(Boolean));
    assertEquals({ fromStop, fromAgentPost, fromStream, fromStreamMeta }, { fromStop: REPORT, fromAgentPost: REPORT, fromStream: REPORT, fromStreamMeta: REPORT });
    // Activity: the subagent's own transcript, read the way the page's roster reads it, says Completed with the report as its Result
    const projects = temp.join('claude', 'projects');
    const catalog = await Catalog.open(null, projects);
    const sessions = [...Deno.readDirSync(projects)].flatMap((d) => [...Deno.readDirSync(`${projects}/${d.name}`)].filter((f) => f.name.endsWith('.jsonl')).map((f) => `claude/${d.name}/${f.name}`));
    assertEquals(sessions.length, 1);
    const agent = (await catalog.agents(sessions[0])).find((a) => !a.main);
    assert(agent, 'the subagent is not in Activity');
    assertEquals([agent!.completedMarker, agent!.result], [true, REPORT.slice(0, 200)]);
    // landing text: the commit is named by the Agent call's description, never by the report
    assertEquals(subagentMessage(agentPost.tool_input && (agentPost.tool_input as Record<string, unknown>).description), 'AIB: subagent hb report');
  },
});
