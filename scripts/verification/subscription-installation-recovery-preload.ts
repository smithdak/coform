import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

/** Test-only transport mounted read-only on one explicitly selected runner.
 * A recovery fixture is never accepted as a production launch receipt. */
// Mounted outside a package.json, tsx loads this .ts preload as CommonJS.
// Read its tiny fixture profile before registration without top-level await.
const profile = JSON.parse(readFileSync(process.env['COFORM_SYNTHETIC_SUBSCRIPTION_PROFILE'] ?? '/coform-subscription-fixture/profile.json', 'utf8')) as {
  version: number; phase: 'source' | 'restored'; apiOrigin: string; maximumResponses: number;
};
assert.deepEqual(Object.keys(profile).sort(), ['apiOrigin', 'maximumResponses', 'phase', 'version']);
assert.equal(profile.version, 1); assert.ok(['source', 'restored'].includes(profile.phase));
assert.equal(profile.maximumResponses, profile.phase === 'source' ? 4 : 1);
const api = new URL(profile.apiOrigin);
assert.equal(api.origin, profile.apiOrigin); assert.equal(api.protocol, 'http:');
assert.ok(api.hostname === 'api' && api.port === '3001' || api.hostname === '127.0.0.1' && Number(api.port) >= 1024);
const actualFetch = globalThis.fetch, model = 'synthetic-installation-model';
let calls = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === api.origin && url.pathname.startsWith('/api/')) return actualFetch(input, { ...init, redirect: 'error' });
  assert.equal(url.origin, 'https://api.openai.com'); assert.equal(url.search, ''); assert.equal(url.hash, '');
  assert.equal(init?.redirect, 'manual'); assert.ok(init.signal); init.signal.throwIfAborted();
  assert.match(new Headers(init.headers).get('authorization') ?? '', /^Bearer [A-Za-z0-9_.-]+$/);
  if (url.pathname === '/v1/models') {
    assert.equal(init.method, 'GET');
    return Response.json({ models: [{ slug: model, display_name: 'Synthetic installation model', visibility: 'list' }] });
  }
  assert.equal(url.pathname, '/v1/responses'); assert.equal(init.method, 'POST'); assert.equal(typeof init.body, 'string');
  const body = JSON.parse(init.body as string) as Record<string, unknown>;
  assert.equal(body.model, model); assert.equal(body.store, false); assert.equal(body.stream, true);
  assert.equal(body.max_output_tokens, undefined); assert.equal(body.tools, undefined);
  assert.ok(++calls <= profile.maximumResponses, 'Fixture response limit exceeded');
  const content = JSON.stringify(body.input), held = content.includes('Hold for revocation'), interrupted = content.includes('Recovery interrupted response');
  assert.ok(!interrupted || profile.phase === 'source' && calls === 4, 'Only the fourth source call can be interrupted');
  process.stdout.write(JSON.stringify({ event: 'subscription.fixture.response', phase: profile.phase, sequence: calls, held, interrupted }) + '\n');
  if (interrupted) {
    // The fixture kills this exact runner before provider completion. No
    // terminal response or checkpoint can claim that this request settled.
    await new Promise<never>((_resolve, reject) => {
      const failed = () => { clearTimeout(timer); init.signal!.removeEventListener('abort', failed); reject(new Error('Synthetic interrupted response aborted')); };
      const timer = setTimeout(failed, 65_000);
      init.signal!.addEventListener('abort', failed, { once: true });
    });
  }
  if (held) {
    const until = Date.now() + 15_000;
    while (await readFile('/coform-subscription-fixture/release', 'utf8').catch(() => '') !== 'release\n') {
      init.signal.throwIfAborted(); assert.ok(Date.now() < until, 'Fixture revocation gate expired');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  init.signal.throwIfAborted();
  const response = { id: `resp_fixture_${randomUUID().replaceAll('-', '')}`, model, status: 'completed', output: [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Ready for independent review. This is synthetic subscription fixture output, not real customer work.' }] }], usage: { input_tokens: 24, output_tokens: 18 } };
  return new Response(`data: ${JSON.stringify({ type: 'response.completed', response })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
};
