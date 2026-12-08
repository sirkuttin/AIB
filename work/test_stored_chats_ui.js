'use strict';
/* A chat ended in AIB is listed from AIB's own history store (no transcript of the agent's): the page shows that history, never asks
   for a transcript or commands of it, and sending a message reopens it with the same session id (the Continue connect). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { makePage, flat } = require('./chat_harness.js');

const SESSION = 'ses_dc67778c3ffeItZWE8hUQX78ZO';
const CWD = 'C:/REPOS/commercial-break-launcher';

test('an ended OpenCode chat shows its stored history, and sending reopens it with the same session id', async () => {
  const connects = [];
  const prompts = [];
  const page = makePage({
    routes: {
      '/api/sessions': () => ({
        body: {
          sessions: [
            {
              key: 'store:opencode:' + SESSION,
              source: 'aib',
              provider: 'opencode',
              id: SESSION,
              cwd: CWD,
              title: 'what is up next?',
              hasMessages: true,
              created: 1,
              modified: 2,
              subagentCount: 0,
            },
          ],
        },
      }),
      '/api/live/list': () => ({ body: { connections: [], recovered: [], instanceId: 'A' } }),
      '/api/live/stored': (q) => {
        assert.deepEqual([q.provider, q.id], ['opencode', SESSION]);
        return {
          body: {
            events: [
              { seq: 4, kind: 'user', time: 1, data: { text: 'what is up next for our home launcher?', sessionId: SESSION } },
              {
                seq: 5,
                kind: 'update',
                time: 2,
                data: { sessionId: SESSION, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'QA is next.' } } },
              },
              { seq: 6, kind: 'turn_end', time: 3, data: { stopReason: 'end_turn' } },
            ],
            first: 4,
            last: 6,
            more: false,
          },
        };
      },
      '/api/live/connect': (_q, body) => {
        connects.push(body);
        return { body: { id: 'conn-9' } };
      },
      '/api/live/state': () => ({
        body: { id: 'conn-9', ready: true, closed: false, provider: 'opencode', sessionId: SESSION, cwd: CWD, events: [], cursor: 0 },
      }),
      '/api/live/prompt': (_q, body) => {
        prompts.push(body);
        return { body: { ok: true } };
      },
      '/api/transcript': () => ({ status: 400, body: { error: 'a stored chat has no transcript' } }),
      '/api/commands': () => ({ status: 400, body: { error: 'a stored chat has no commands' } }),
      '/api/agents': () => ({ status: 400, body: { error: 'a stored chat has no agents' } }),
    },
  });
  await page.run('refreshToken()');
  await page.run('listConversations()');
  assert.equal(page.run('conversations.length'), 1, 'the ended chat is in the list');
  assert.equal(page.run('conversations[0].id'), SESSION);
  await page.run('openConversation(conversations[0])');
  await page.tick();
  const shown = flat(page.element('messages'));
  assert.match(shown, /what is up next for our home launcher\?/, 'its history comes from the store');
  assert.match(shown, /QA is next\./);
  assert.equal(page.calls.filter((c) => ['/api/transcript', '/api/commands', '/api/agents'].includes(c.url)).length, 0);
  page.element('prompt').value = 'please continue';
  await page.run('continueConversation()');
  assert.deepEqual(
    connects.map((c) => [c.provider, c.cwd, c.resume]),
    [['opencode', CWD, SESSION]],
    'reopened with the same session id',
  );
});
