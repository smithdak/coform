import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { ContextManifestSchema } from '@coform/contracts';
import { reviewSchema } from '@coform/runtime-api';
import { createSubscriptionRuntimes, type SubscriptionRuntimeConfiguration } from './index.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const connection = { id: 'connection', ownerId: 'review-owner', revision: 2, digest: hash('connection') };
const model = 'selected-subscription-model';
function input() {
  const sources = [{ kind: 'artifact' as const, id: 'candidate', revision: 3, mediaType: 'text/plain', body: 'A proposed implementation; no executed test evidence.' }, { kind: 'artifact' as const, id: 'condition-artifact', revision: 1, mediaType: 'text/plain', body: 'The implementation passes the required smoke test.' }].map(source => ({ ...source, digest: hash(source.body) }));
  const manifest = ContextManifestSchema.parse({ id: 'context', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, runId: 'review-run', workItemId: 'review-work', workRevision: 2, actor: { id: 'reviewer', kind: 'agent' }, issuedBy: { id: connection.ownerId, kind: 'human' }, objective: 'Review the supplied candidate.', sources, omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: '2026-10-09T12:00:00.000Z' });
  return reviewSchema.parse({ assignment: { id: 'assignment', digest: hash('assignment') }, target: { workItemId: 'target-work', workRevision: 4, policyDigest: hash('policy') }, title: 'Review: Delivery', objective: manifest.objective, contextBundle: { ...manifest, digest: hash(JSON.stringify(manifest)) },
    artifact: { id: sources[0]!.id, revision: sources[0]!.revision, digest: sources[0]!.digest, body: sources[0]!.body, mediaType: sources[0]!.mediaType }, conditions: [{ id: 'condition', digest: sources[1]!.digest, acceptanceId: 'acceptance', title: 'Smoke test', body: sources[1]!.body }] });
}
const output = { checks: [{ requirementVersion: 'condition', result: 'inconclusive', summary: 'The source contains no observed test execution.' }], summary: 'Explicitly synthetic response; external verification remains unproven.' };
function fixture(value: unknown = output, status = 'completed') {
  let authorized = true;
  const config: SubscriptionRuntimeConfiguration = { model, expectedConnection: connection, deadlineAt: new Date(Date.now() + 120_000).toISOString(), credential: vi.fn(async () => ({ accessToken: 'synthetic-not-an-account-token', connection })), authorize: vi.fn(async () => { if (!authorized) throw new Error('Review authority revoked'); }) };
  const requests: Record<string, unknown>[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ models: [{ slug: model, display_name: 'Selected model', visibility: 'list' }] });
    if (String(url) !== 'https://api.openai.com/v1/responses') throw new Error('Unexpected external path');
    requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const event = { type: `response.${status}`, response: { id: 'resp_synthetic_review', model, status, output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(value) }] }], usage: null } };
    return new Response(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  });
  return { config, fetch, requests, revoke: () => { authorized = false; } };
}

test('subscription review uses exact input, no tools or output-token cap, and unmeasured monetary/token usage', async () => {
  const f = fixture(); const runtimes = createSubscriptionRuntimes(f.config, { fetch: f.fetch }); const review = input();
  expect(await runtimes.review.review(review, new AbortController().signal)).toEqual({ ...output, runtime: `openai-chatgpt-plan:${model}`, usage: { costMinor: null } });
  expect(f.requests).toHaveLength(1); expect(f.requests[0]).toMatchObject({ model, stream: true, store: false, text: { format: { type: 'json_schema', name: 'deliverable_review', strict: true } } });
  const schema = (f.requests[0]?.['text'] as { format: { schema: { properties: { checks: { items: { properties: Record<string, unknown>; required: string[] } } } } } }).format.schema;
  expect(schema.properties.checks.items.required.toSorted()).toEqual(Object.keys(schema.properties.checks.items.properties).toSorted());
  expect(schema.properties.checks.items.properties).not.toHaveProperty('disciplineReview');
  expect(f.requests[0]).not.toHaveProperty('tools'); expect(f.requests[0]).not.toHaveProperty('max_output_tokens');
  expect(f.requests[0]?.['instructions']).toContain('Never claim those actions occurred');
  const sent = (f.requests[0]?.['input'] as Array<{ content: string }>)[0]!.content;
  for (const source of review.contextBundle.sources) expect(sent.split(source.body)).toHaveLength(2);
  await expect(runtimes.review.review(review, new AbortController().signal)).rejects.toThrow('ATTEMPT_ALREADY_USED');
  expect(f.requests).toHaveLength(1);
});

test('invalid immutable review input cannot reach credential or model discovery', async () => {
  const f = fixture(); const value = input(); value.artifact.body = 'Changed candidate';
  await expect(createSubscriptionRuntimes(f.config, { fetch: f.fetch }).review.review(value, new AbortController().signal)).rejects.toThrow();
  expect(f.config.credential).not.toHaveBeenCalled(); expect(f.fetch).not.toHaveBeenCalled();
});

test.each(['wrong-condition', 'missing-condition', 'incomplete'] as const)('a %s subscription response cannot publish a review or retry inference', async change => {
  const value = change === 'wrong-condition' ? { ...output, checks: [{ ...output.checks[0], requirementVersion: 'another-condition' }] } : change === 'missing-condition' ? { ...output, checks: [] } : output;
  const f = fixture(value, change === 'incomplete' ? 'incomplete' : 'completed');
  const runtimes = createSubscriptionRuntimes(f.config, { fetch: f.fetch });
  await expect(runtimes.review.review(input(), new AbortController().signal)).rejects.toThrow();
  await expect(runtimes.review.review(input(), new AbortController().signal)).rejects.toThrow('ATTEMPT_ALREADY_USED');
  expect(f.requests).toHaveLength(1);
});

test('revocation after a completed response and an expired original deadline prevent output without fallback', async () => {
  const f = fixture(); const fetch = f.fetch;
  await expect(createSubscriptionRuntimes(f.config, { fetch: async (...args) => { const response = await fetch(...args); if (String(args[0]).endsWith('/responses')) f.revoke(); return response; } }).review.review(input(), new AbortController().signal)).rejects.toThrow();
  expect(f.requests).toHaveLength(1);
  const expired = fixture(); expired.config.deadlineAt = new Date(Date.now() - 1).toISOString();
  await expect(createSubscriptionRuntimes(expired.config, { fetch: expired.fetch }).review.review(input(), new AbortController().signal)).rejects.toThrow();
  expect(expired.fetch).not.toHaveBeenCalled();
});
