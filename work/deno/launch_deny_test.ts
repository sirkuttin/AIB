/** Copilot's shell deny rules as launch flags (acp/launch_deny.ts): where they go, never twice, never for another agent. The real CLI is checked in agent_cli_facts_test.ts. */
import { assert, assertEquals } from './_assert.ts';
import { copilotDenyFlags, denyFlagsOf, withLaunchDeny } from '../../app/server/acp/launch_deny.ts';
import { killByNameGlobs } from '../../app/server/allow/kill_by_name.ts';

Deno.test('Copilot deny flags: one --deny-tool=shell(<start>:*) per rule, with the worktree and kill-by-name rules', () => {
  const flags = copilotDenyFlags();
  assert(flags.every((f) => /^--deny-tool=shell\(.+:\*\)$/.test(f)), flags.join(' '));
  for (const rule of ['git worktree remove', 'pkill', 'killall', 'taskkill /IM', 'Stop-Process -Name', 'mklink']) {
    assert(flags.includes(`--deny-tool=shell(${rule}:*)`), rule);
  }
  assert(killByNameGlobs().length > 0);
  assertEquals(denyFlagsOf('copilot'), flags);
  assertEquals(denyFlagsOf('copilot@x'), []); // not a model-server agent: no such entry id
});

Deno.test('Copilot deny flags go right after --acp, once, and a command without --acp is left alone', () => {
  const flags = copilotDenyFlags();
  const placed = withLaunchDeny('copilot', ['copilot', '--acp', '--no-auto-update']);
  assertEquals(placed, ['copilot', '--acp', ...flags, '--no-auto-update']);
  assertEquals(withLaunchDeny('copilot', placed), placed, 'never added twice');
  assertEquals(withLaunchDeny('copilot', ['copilot']), ['copilot']);
  assertEquals(withLaunchDeny('copilot', ['--acp']), ['--acp'], 'the program is first, never the flag');
  const input = ['copilot', '--acp'];
  withLaunchDeny('copilot', input);
  assertEquals(input, ['copilot', '--acp'], 'the input is not changed');
});

Deno.test('every other agent takes no deny flags', () => {
  for (const id of ['claude', 'codex', 'opencode', 'gemini', 'qwen', 'cursor', 'goose', 'vibe', 'cline', 'kimi', 'kilo', 'maki', 'antigravity', 'custom-x']) {
    assertEquals(withLaunchDeny(id, [id, '--acp']), [id, '--acp'], id);
  }
});
