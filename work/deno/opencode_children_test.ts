/**
 * OpenCode's child sessions (app/server/acp/opencode_children.ts): `opencode acp` sends a subagent's updates on the prompt's session
 * with `_meta["opencode/child-session"]` (id, parentID, depth, title) and prefixes its tool ids and titles with the child's.
 * AIB re-tags them as the child's own (so the page shows them in Activity, never as the main chat's tool calls), announces the row
 * once, and ends every child at the turn's end. No agent and no OpenCode needed; the real CLI is not installed on this PC yet.
 */
import { assert, assertEquals } from './_assert.ts';
import { asChildUpdate, childRow, childSession, CHILD_META, OpenCodeChildren } from '../../app/server/acp/opencode_children.ts';
import { toolMethods } from '../../app/server/acp/conn_tools.ts';

type Json = Record<string, unknown>;

const MAIN = 'ses_main';

function meta(id: string, title = 'Explore the codebase', depth = 1, parentID = MAIN): Json {
  return { id, parentID, depth, ...(title ? { title } : {}) };
}

/** One update of child `id`, as `opencode acp` sends it (on the prompt's session). */
function update(id: string, extra: Json = {}, m: Json = meta(id)): Json {
  return {
    sessionId: MAIN,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: `${id}:call_1`,
      title: m.title ? `${m.title}: src/app.ts` : 'src/app.ts',
      ...extra,
      _meta: { [CHILD_META]: m },
    },
  };
}

Deno.test('childSession reads the tag only, and only with a usable id', () => {
  assertEquals(childSession(update('ses_a').update), { id: 'ses_a', parentId: MAIN, depth: 1, title: 'Explore the codebase' });
  assertEquals(childSession({ sessionUpdate: 'tool_call', title: 'x' }), null, 'the chat’s own update');
  assertEquals(childSession({ _meta: { [CHILD_META]: { id: '' } } }), null, 'no id');
  assertEquals(childSession({ _meta: { [CHILD_META]: { id: 'x'.repeat(201) } } }), null, 'an absurd id');
  assertEquals(childSession(null), null);
  assertEquals(childSession(update('ses_a', {}, meta('ses_a', '', 2, 'ses_other')).update)!.depth, 2);
});

Deno.test('asChildUpdate: the child’s own session id, and its tool titles without its name in front', () => {
  const child = childSession(update('ses_a').update)!;
  const sent = asChildUpdate(update('ses_a'), child) as Json;
  assertEquals(sent.sessionId, 'ses_a');
  assertEquals((sent.update as Json).title, 'src/app.ts');
  assert((sent.update as Json)._meta, 'the tag stays');
  assertEquals((sent.update as Json).toolCallId, 'ses_a:call_1', 'the prefixed id is kept as OpenCode sends it');
  // a title that does not start with the child's name is left alone (an error's, a message's)
  const other = asChildUpdate(update('ses_a', { title: 'Running tests' }), child) as Json;
  assertEquals((other.update as Json).title, 'Running tests');
  // no title in the tag: nothing to strip
  const bare = childSession(update('ses_a', {}, meta('ses_a', '')).update)!;
  assertEquals(((asChildUpdate(update('ses_a', {}, meta('ses_a', '')), bare) as Json).update as Json).title, 'src/app.ts');
});

Deno.test('childRow: the row AIB announces (name, state, nesting)', () => {
  assertEquals(childRow({ id: 'ses_a', parentId: MAIN, depth: 1, title: 'Explore the codebase' }, 'running'), {
    sessionUpdate: 'subagent_update',
    sessionId: 'ses_a',
    title: 'Explore the codebase',
    state: 'running',
  });
  assertEquals(childRow({ id: 'ses_b', parentId: 'ses_a', depth: 2, title: '' }, 'completed'), {
    sessionUpdate: 'subagent_update',
    sessionId: 'ses_b',
    depth: 2,
    state: 'completed',
  });
});

Deno.test('OpenCodeChildren: a row once per child, every update re-tagged, the turn ends them all', () => {
  const kids = new OpenCodeChildren();
  const first = kids.note(update('ses_a'));
  assertEquals(first.start, childRow({ id: 'ses_a', parentId: MAIN, depth: 1, title: 'Explore the codebase' }, 'running'));
  assertEquals((first.params as Json).sessionId, 'ses_a');
  const again = kids.note(update('ses_a', { sessionUpdate: 'agent_message_chunk', content: { text: 'Looking' } }));
  assertEquals(again.start, null, 'one row per child');
  assertEquals((again.params as Json).sessionId, 'ses_a');
  const nested = kids.note(update('ses_b', {}, meta('ses_b', 'Tests', 2, 'ses_a')));
  assertEquals(nested.start!.depth, 2, 'a nested child keeps its depth');
  // the chat's own updates are untouched and are not children
  const own: Json = { sessionId: MAIN, update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Hi' } } };
  const kept = kids.note(own);
  assertEquals(kept.params, own);
  assertEquals(kept.start, null);
  assertEquals(kids.open().map((c) => c.id), ['ses_a', 'ses_b']);
  assertEquals(kids.turnOver('completed').map((u) => [u.sessionId, u.state]), [['ses_a', 'completed'], ['ses_b', 'completed']]);
  assertEquals(kids.open(), [], 'nothing open after the turn');
  assertEquals(kids.turnOver('completed'), [], 'a second end says nothing');
});

Deno.test('the connection methods: the start row goes out before the child’s first update, never on replay', () => {
  const sent: Json[] = [];
  const conn = {
    sessionId: MAIN,
    $replaying: false,
    $openCode: new OpenCodeChildren(),
    recordedEvent(kind: string, data: Json) {
      sent.push({ kind, ...data });
    },
  };
  const openCodeUpdate = (toolMethods as unknown as Record<string, (this: unknown, p: Json) => Json>).$openCodeUpdate;
  const turnOver = (toolMethods as unknown as Record<string, (this: unknown, state: string) => void>).$openCodeTurnOver;
  const out = openCodeUpdate.call(conn, update('ses_a'));
  assertEquals(out.sessionId, 'ses_a');
  assertEquals(sent.map((e) => e.kind), ['update']);
  assertEquals((sent[0].update as Json).sessionUpdate, 'subagent_update');
  assertEquals((sent[0].update as Json).title, 'Explore the codebase');
  assertEquals(sent[0].sessionId, MAIN, 'announced on the chat’s own session');
  // its next update: no second row
  openCodeUpdate.call(conn, update('ses_a', { sessionUpdate: 'tool_call_update', status: 'completed' }));
  assertEquals(sent.length, 1);
  turnOver.call(conn, 'cancelled');
  assertEquals(sent.length, 2);
  assertEquals((sent[1].update as Json).state, 'cancelled');
  assertEquals((sent[1].update as Json).sessionId, 'ses_a');
  // replay: the child is tracked and re-tagged, but the rows come from the record, not again
  const replay = { ...conn, $replaying: true, $openCode: new OpenCodeChildren() };
  sent.length = 0;
  const replayed = openCodeUpdate.call(replay, update('ses_b'));
  assertEquals(replayed.sessionId, 'ses_b');
  assertEquals(sent, [], 'nothing announced on replay');
  turnOver.call(replay, 'completed');
  assertEquals(sent, [], 'nothing ended on replay');
});

Deno.test('a background child: the task result with a ses_ id gets a row once, the call stays the chat’s own', () => {
  const kids = new OpenCodeChildren();
  const call: Json = {
    sessionId: MAIN,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_9',
      title: 'task',
      status: 'completed',
      rawInput: { description: 'Check the tests', subagent_type: 'general' },
      rawOutput: { output: 'task_id: ses_dad90d926ffeol9yKm1jlLc8jX (for resuming)\n<task_result>started</task_result>' },
    },
  };
  const first = kids.note(call);
  assertEquals(first.params, call, 'untagged: the call is the chat’s own');
  assertEquals(first.start, childRow({ id: 'ses_dad90d926ffeol9yKm1jlLc8jX', parentId: MAIN, depth: 1, title: 'Check the tests' }, 'running'));
  assertEquals(kids.note(call).start, null, 'one row per child');
  assertEquals(kids.turnOver('completed').map((u) => u.sessionId), ['ses_dad90d926ffeol9yKm1jlLc8jX']);
  const other: Json = { sessionId: MAIN, update: { sessionUpdate: 'tool_call_update', title: 'bash', rawOutput: 'ses_abcdefghijkl' } };
  assertEquals(new OpenCodeChildren().note(other).start, null, 'not a task call');
});
