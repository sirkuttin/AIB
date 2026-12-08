/**
 * Vibe's shell deny list (acp/vibe_deny.ts): AIB's rules are MERGED into the user's own `tools` table (VIBE_TOOLS replaces the whole
 * table), never replacing the user's denylist, Vibe's defaults or any other tool setting. Pure functions on text; no real Vibe, no home folder.
 */
import { assert, assertEquals } from './_assert.ts';
import { parseToolsToml, VIBE_DEFAULT_DENYLIST, VIBE_DENY_PREFIXES, vibeToolsWithDeny, withVibeDeny } from '../../app/server/acp/vibe_deny.ts';
import { AGENT_LIST } from '../../app/server/agents/agent_table.ts';

type Json = Record<string, unknown>;

const USER = `
active_model = "devstral"   # not under tools
[tools.bash]
default_timeout = 30
denylist = [
  "rm -rf",   # the user's own
  'curl',
]
[tools.read_file]
permission = "always"
[tools.mcp_x]
args = ["a", "b"]
env = { K = "v", N = 3 }
[other]
x = 1
`;

Deno.test('vibe deny: the tools table is read, the rest of the file is ignored', () => {
  const tools = parseToolsToml(USER)!;
  assertEquals((tools.bash as Json).default_timeout, 30);
  assertEquals((tools.bash as Json).denylist, ['rm -rf', 'curl']);
  assertEquals(tools.read_file, { permission: 'always' });
  assertEquals((tools.mcp_x as Json).env, { K: 'v', N: 3 });
  assertEquals(parseToolsToml(''), {});
  assertEquals(parseToolsToml('[tools]\nbash.denylist = ["a"]\n'), { bash: { denylist: ['a'] } });
});

Deno.test('vibe deny: TOML it does not know gives null (nothing is set, never a replaced list)', () => {
  assertEquals(parseToolsToml('[tools.bash]\ndenylist = """\na\n"""\n'), null);
  assertEquals(parseToolsToml('[[tools.x]]\na = 1\n'), null);
  assertEquals(vibeToolsWithDeny(null, undefined), null);
  assertEquals(vibeToolsWithDeny('[tools.bash\n', undefined), null);
  assertEquals(vibeToolsWithDeny('', '[1]'), null);
  assertEquals(vibeToolsWithDeny('', 'not json'), null);
});

Deno.test("vibe deny: the user's denylist and other tools are kept, AIB's prefixes are added once", () => {
  const tools = vibeToolsWithDeny(USER, undefined)!;
  const bash = tools.bash as Json;
  const list = bash.denylist as string[];
  assertEquals(list.slice(0, 2), ['rm -rf', 'curl']);
  for (const p of VIBE_DENY_PREFIXES) assert(list.includes(p), p);
  assertEquals(new Set(list).size, list.length);
  assertEquals(bash.default_timeout, 30);
  assertEquals(tools.read_file, { permission: 'always' });
  assertEquals((tools.mcp_x as Json).args, ['a', 'b']);
  assertEquals(vibeToolsWithDeny(USER, JSON.stringify(tools))!.bash, tools.bash, 'a second pass adds nothing');
});

Deno.test("vibe deny: with no denylist of the user's, Vibe's default list is carried over", () => {
  const list = (vibeToolsWithDeny('', undefined)!.bash as Json).denylist as string[];
  for (const d of VIBE_DEFAULT_DENYLIST) assert(list.includes(d), d);
  for (const p of VIBE_DENY_PREFIXES) assert(list.includes(p), p);
});

Deno.test('vibe deny: an earlier VIBE_TOOLS is merged over the file, per tool', () => {
  const earlier = JSON.stringify({ bash: { denylist: ['only-this'] }, grep: { x: 1 } });
  const tools = vibeToolsWithDeny(USER, earlier)!;
  assertEquals(((tools.bash as Json).denylist as string[])[0], 'only-this');
  assertEquals(tools.grep, { x: 1 });
  assertEquals(tools.read_file, { permission: 'always' });
});

Deno.test('vibe deny: only the agent whose table row names a deny variable gets one', () => {
  assertEquals(AGENT_LIST.filter((a) => a.denyEnv).map((a) => a.id), ['vibe']);
  const env = withVibeDeny('vibe', { A: 'b' }, undefined, USER);
  assertEquals(env.A, 'b');
  assert((JSON.parse(env.VIBE_TOOLS).bash.denylist as string[]).includes('git worktree remove'));
  for (const id of ['claude', 'opencode', 'custom-x']) assertEquals(withVibeDeny(id, { A: 'b' }, undefined, USER), { A: 'b' }, id);
  assertEquals(withVibeDeny('vibe', { A: 'b' }, undefined, '[tools.x\n'), { A: 'b' }, 'unreadable config: left alone');
});
