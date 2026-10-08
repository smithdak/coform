import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export type SubscriptionEngineeringTransportProfile = {
  version: 1; apiOrigin: string; model: string; initialDigest: string; content: string;
};
export type SubscriptionEngineeringTransportObservation = { event: 'subscription.engineering.fixture.response'; sequence: number; responseId: string };

/** Explicit fixture-only fetch seam. It permits the selected loopback API and
 * three locally generated Responses; it never forwards provider credentials. */
export function subscriptionEngineeringRecoveryTransport(raw: SubscriptionEngineeringTransportProfile, actualFetch: typeof fetch, observe: (value: SubscriptionEngineeringTransportObservation) => void): typeof fetch {
  assert.deepEqual(Object.keys(raw).sort(), ['apiOrigin', 'content', 'initialDigest', 'model', 'version']);
  assert.equal(raw.version, 1); assert.match(raw.initialDigest, /^[a-f0-9]{64}$/);
  assert.ok(raw.model.length > 0 && raw.model.length <= 190 && Buffer.byteLength(raw.content) < 100_000);
  const api = new URL(raw.apiOrigin); assert.equal(api.origin, raw.apiOrigin); assert.equal(api.protocol, 'http:'); assert.equal(api.hostname, '127.0.0.1'); assert.ok(Number(api.port) >= 1024);
  const outputDigest = createHash('sha256').update(raw.content).digest('hex');
  let requests = 0;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === api.origin && url.pathname.startsWith('/api/')) return actualFetch(input, { ...init, redirect: 'error' });
    assert.equal(url.origin, 'https://api.openai.com'); assert.equal(url.search, ''); assert.equal(url.hash, '');
    assert.equal(init?.redirect, 'manual'); assert.ok(init.signal); init.signal.throwIfAborted();
    assert.match(new Headers(init.headers).get('authorization') ?? '', /^Bearer [A-Za-z0-9_.-]+$/);
    if (url.pathname === '/v1/models') { assert.equal(init.method, 'GET'); return Response.json({ models: [{ slug: raw.model, display_name: 'Synthetic recovery engineering model', visibility: 'list' }] }); }
    assert.equal(url.pathname, '/v1/responses'); assert.equal(init.method, 'POST'); assert.equal(typeof init.body, 'string');
    assert.ok(Buffer.byteLength(init.body as string) <= 500_000);
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    assert.equal(body.model, raw.model); assert.equal(body.store, false); assert.equal(body.stream, true); assert.equal(body.max_output_tokens, undefined);
    const tools = body.tools as Array<{ type: string; name: string; tools: Array<{ name: string }> }>;
    assert.equal(tools.length, 1); assert.equal(tools[0]!.type, 'namespace'); assert.equal(tools[0]!.name, 'coform');
    assert.deepEqual(tools[0]!.tools.map(tool => tool.name).sort(), ['applyChanges', 'readFiles']);
    assert.ok(++requests <= 3, 'Synthetic engineering response limit exceeded');
    if (requests === 2) assert.ok(JSON.stringify(body.input).includes(raw.initialDigest), 'The actual broker read must precede the exact edit');
    const responseId = `resp_synthetic_recovery_engineering_${requests}`;
    const output = requests === 1 ? [{ type: 'function_call', namespace: 'coform', name: 'readFiles', call_id: 'recovered-read', arguments: JSON.stringify({ paths: ['src/client.js'] }) }]
      : requests === 2 ? [{ type: 'function_call', namespace: 'coform', name: 'applyChanges', call_id: 'recovered-edit', arguments: JSON.stringify({ edits: [{ path: 'src/client.js', expectedDigest: raw.initialDigest, content: raw.content }] }) }]
        : [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: `Recovered source prepared for separate verification. Digest ${outputDigest}; human delivery review remains pending.` }] }];
    observe({ event: 'subscription.engineering.fixture.response', sequence: requests, responseId });
    return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { id: responseId, model: raw.model, status: 'completed', output, usage: { input_tokens: 11, output_tokens: 7 } } })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  };
}
