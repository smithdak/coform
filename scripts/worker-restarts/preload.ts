import assert from 'node:assert/strict';

// Fixture-only transport seam. The production runner, SDK and adapter stay unchanged.
assert.equal(process.env['COFORM_RESTART_SYNTHETIC_TRANSPORT'], '1');
const api = new URL(process.env['COFORM_API_URL']!);
const provider = new URL(process.env['COFORM_RESTART_PROVIDER_URL']!);
for (const url of [api, provider]) assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/');
assert.equal(process.env['OPENAI_API_KEY'], 'coform-synthetic-restart-key');
const actualFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin === api.origin && url.pathname.startsWith('/api/')) return actualFetch(new Request(request, { redirect: 'error' }));
  assert.equal(url.href, 'https://api.openai.com/v1/responses', 'The synthetic child refuses every other outbound destination.');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.get('authorization'), 'Bearer coform-synthetic-restart-key');
  const body = await request.text();
  assert.ok(Buffer.byteLength(body) <= 100_000);
  assert.equal((JSON.parse(body) as { model: string }).model, 'coform-synthetic-restart-model');
  return actualFetch(new URL('/responses', provider), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, redirect: 'error', signal: request.signal });
};
