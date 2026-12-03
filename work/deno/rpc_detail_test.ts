/**
 * An agent's bare "Internal error" keeps its reason in `data`; a failed opening (session/new) says it (acp/rpc_errors.ts withDetail).
 * Any other error, or an Internal error with no usable reason, is left as the agent sent it.
 */
import { assertEquals } from './_assert.ts';
import { RpcError, withDetail } from '../../app/server/acp/rpc_errors.ts';

const text = (error: unknown) => new RpcError(withDetail(error)).message;

Deno.test('withDetail: a bare Internal error gets its reason from data (a string, or details / message / error / reason)', () => {
  assertEquals(text({ code: -32603, message: 'Internal error', data: 'config.toml: bad key' }), 'Internal error: config.toml: bad key');
  assertEquals(text({ code: -32603, message: 'Internal error', data: { details: 'no such\nfolder' } }), 'Internal error: no such folder');
  assertEquals(text({ code: -32603, message: 'Internal error.', data: { error: 'boom' } }), 'Internal error: boom');
  assertEquals(text({ code: -32603, message: 'Internal error', data: { reason: 'r', message: 'm' } }), 'Internal error: m');
});

Deno.test('withDetail: other errors and an Internal error without a reason stay as they are', () => {
  const plain = { code: -32603, message: 'Internal error', data: null };
  assertEquals(withDetail(plain), plain);
  assertEquals(withDetail({ code: -32603, message: 'Internal error', data: { details: 5 } }), { code: -32603, message: 'Internal error', data: { details: 5 } });
  const other = { code: -32601, message: 'Method not found', data: 'x' };
  assertEquals(withDetail(other), other);
  assertEquals(withDetail({ code: -32603, message: 'Internal error: already said', data: 'x' }), { code: -32603, message: 'Internal error: already said', data: 'x' });
  assertEquals(withDetail('text'), 'text');
  assertEquals(withDetail(null), null);
});

Deno.test('withDetail: the reason is clipped and the code and data stay on the error', () => {
  const error = new RpcError(withDetail({ code: -32603, message: 'Internal error', data: 'x'.repeat(1000) }));
  assertEquals(error.message.length < 430, true);
  assertEquals(error.code, -32603);
  assertEquals(error.data, 'x'.repeat(1000));
});
