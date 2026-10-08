import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

/** Explicitly injected fixture transport, never production provider authority.
 * Only this file is mounted on the runner; no bearer/body enters diagnostics. */
const actualFetch = globalThis.fetch;
const model = 'synthetic-installation-model';
let calls = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === 'http://api:3001' && url.pathname.startsWith('/api/')) return actualFetch(input, init);
  assert.equal(url.origin, 'https://api.openai.com');
  assert.equal(url.search, ''); assert.equal(url.hash, '');
  assert.equal(init?.redirect, 'manual'); assert.ok(init.signal);
  init.signal.throwIfAborted();
  assert.match(new Headers(init.headers).get('authorization') ?? '', /^Bearer [A-Za-z0-9_.-]+$/);
  if (url.pathname === '/v1/models') {
    assert.equal(init.method, 'GET');
    return Response.json({ models: [{ slug: model, display_name: 'Synthetic installation model', visibility: 'list' }] });
  }
  assert.equal(url.pathname, '/v1/responses'); assert.equal(init.method, 'POST');
  assert.equal(typeof init.body, 'string');
  const body = JSON.parse(init.body as string) as Record<string, unknown>;
  assert.equal(body.model, model); assert.equal(body.store, false); assert.equal(body.stream, true);
  assert.equal(body.max_output_tokens, undefined); assert.equal(body.tools, undefined);
  assert.ok(++calls <= 3, 'Fixture response limit exceeded');
  const hold = JSON.stringify(body.input).includes('Hold for revocation');
  process.stdout.write(JSON.stringify({ event: 'subscription.fixture.response', sequence: calls, held: hold }) + '\n');
  if (hold) {
    const until = Date.now() + 15_000;
    while (await readFile('/coform-subscription-fixture/release', 'utf8').catch(() => '') !== 'release\n') {
      init.signal.throwIfAborted();
      assert.ok(Date.now() < until, 'Fixture revocation gate expired');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  init.signal.throwIfAborted();
  const response = { id: `resp_fixture_${randomUUID().replaceAll('-', '')}`, model, status: 'completed', output: [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Ready for independent review. This is synthetic subscription fixture output, not real customer work.' }] }], usage: { input_tokens: 24, output_tokens: 18 } };
  return new Response(`data: ${JSON.stringify({ type: 'response.completed', response })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
};
