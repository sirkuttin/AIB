/**
 * Owner bug 2026-12-14: a bypass head's helper asked the OWNER for permission (a Bash `rm -f $S/*` in its own worktree: Claude Code's
 * bypass-immune prompt). A helper works for its head exactly like a subagent: its OWN (main) session's requests are decided at the
 * head's live level. At bypass nothing reaches the owner (AIB's hard blocks still deny); at ask level the normal rules apply.
 * Fake agents (Claude and Codex shapes) through a real Aib and Swarm.
 */
import { assert, assertEquals } from './_assert.ts';
import { pause, until } from './_connection.ts';
import { pathOf } from '../../app/server/state/paths.ts';
import { Box } from './_helper_box.ts';
import { Connection } from '../../app/server/acp/connection.ts';
import * as logging from '../../app/server/core/log.ts';

const T = { sanitizeResources: false, sanitizeOps: false };

/** The helper's OWN session asks (5 calls for Claude, 3 for Codex). Cards left open are answered `answer`; the outcomes the agent saw. */
async function ownCalls(box: Box, chat: Connection, shape: 'claude' | 'codex', answer = 'reject_once') {
  const file = pathOf(box.dir, `own-${shape}-${chat.id}-${Math.random().toString(36).slice(2)}.json`);
  if (chat.busy) chat.cancel();
  await until(() => !chat.busy, 'the first turn to end', 20);
  await chat.prompt(`main-asks:${shape}:${file}`, `own-${chat.id}-${Math.random().toString(36).slice(2)}`);
  const asked = new Set<string>();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      if (Deno.statSync(file).isFile) break;
    } catch { /* not yet */ }
    await pause(80);
    for (const [key, p] of [...chat.permissions]) {
      asked.add(String((p.params as Record<string, Record<string, unknown>>).toolCall.title));
      chat.permission(key, answer);
    }
  }
  return { asked: [...asked], got: JSON.parse(Deno.readTextFileSync(file)) as Record<string, string> };
}

function capture(): { lines: string[]; stop: () => void } {
  const lines: string[] = [];
  const handler = { emit: (line: string) => void lines.push(line), close: () => {} };
  const before = logging.rootState().level;
  logging.setLevel(logging.INFO);
  logging.addHandler(handler);
  return { lines, stop: () => (logging.removeHandler(handler), logging.setLevel(before)) };
}

for (const shape of ['claude', 'codex'] as const) {
  Deno.test({
    ...T,
    name: `helper own request (${shape}): at bypass its main session's calls are answered by AIB, never a card; hard blocks deny; INFO trail`,
    async fn() {
      await using box = new Box();
      const main = await box.main('bypassPermissions');
      const { chat } = await box.helperOf(main, { provider: shape, why: 'own request level' });
      const log = capture();
      const r = await ownCalls(box, chat, shape).finally(log.stop);
      assertEquals(r.asked, shape === 'claude' ? ['AskUserQuestion'] : [], 'only the helper own question reaches the owner, in its chat');
      const mine = log.lines.filter((l) => l.includes('permission auto') && l.includes(`chat ${chat.id} `));
      assert(mine.some((l) => l.includes('role helper session main') && l.includes('decision allow')), 'an INFO line for the automatic allow: ' + mine.join('|'));
      assert(mine.some((l) => l.includes('decision deny')), 'an INFO line for the automatic deny');
      assert(!log.lines.some((l) => l.includes('permission card') && l.includes(`chat ${chat.id} `) && !l.includes('tool AskUserQuestion')), 'no other card was raised');
      assertEquals(r.got['rm -f $S/*'], 'allow_once', 'the $VAR rm inside its own worktree is allowed');
      assertEquals(r.got['worktree remove'], 'reject_once', 'a hard block still denies');
      assertEquals(r.got['cd outside'], 'reject_once', 'a command outside its worktree is refused');
      if (shape === 'claude') {
        assertEquals(r.got['Skill'], 'allow_once', 'a Skill call is allowed');
        assertEquals(r.got['AskUserQuestion'], 'reject_once', 'the helper question is a card in its chat (the test answered it)');
      }
    },
  });
}

Deno.test({
  ...T,
  name: 'helper own request: the head lowered to ask: the helper follows the head and its request may ask the owner',
  async fn() {
    await using box = new Box();
    const main = await box.main('default');
    const { chat } = await box.helperOf(main, { provider: 'claude', why: 'own request level' });
    assertEquals(box.modeOf(chat), 'default');
    const r = await ownCalls(box, chat, 'claude');
    assert(r.asked.length > 0, 'at the ask level the owner is asked, as designed: ' + JSON.stringify(r.asked));
  },
});

Deno.test({
  ...T,
  name: 'subagent at bypass: a Skill call is allowed, never a card',
  async fn() {
    await using box = new Box();
    const main = await box.main('bypassPermissions');
    const { chat } = await box.helperOf(main, { provider: 'claude', why: 'own request level' });
    // the subagent's Skill call: a claude tool call from a child session with a parent tool id
    const file = pathOf(box.dir, `skill-${Math.random().toString(36).slice(2)}.json`);
    if (chat.busy) chat.cancel();
    await until(() => !chat.busy, 'the first turn to end', 20);
    await chat.prompt(`sub-asks:claude:${file}`, `skill-${Math.random().toString(36).slice(2)}`);
    await until(() => { try { return Deno.statSync(file).isFile; } catch { return false; } }, 'the outcomes', 20);
    assertEquals(chat.permissions.size, 0, 'no card');
    const out = JSON.parse(Deno.readTextFileSync(file));
    assertEquals(out['Skill'], 'allow_once');
    assertEquals(out['AskUserQuestion'], 'reject_once', 'a bypass subagent question is refused by AIB, never a card');
  },
});
