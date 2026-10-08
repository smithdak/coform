import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ContextManifestSchema, SubscriptionExecutionBindingSchema, disciplineMediaType, subscriptionRuntimeName } from '../../packages/contracts/src/index.js';
import { SubscriptionWorkerConfigurationSchema } from '../../packages/subscription-worker/src/index.js';
import { subscriptionSchedulingWorker, type SubscriptionSchedulingEvent } from './subscription-scheduling-provider.js';
import { subscriptionSchedulingLimits, subscriptionSchedulingProfile } from './subscription-scheduling-profile.js';

function fixture() {
  const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
  const connection = { id: 'opaque-account-a', ownerId: 'owner-a', revision: 1, digest: 'a'.repeat(64) }, model = 'synthetic-subscription-scheduling';
  const binding = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection, consentId: 'consent', consentRevision: 1, consentDigest: 'b'.repeat(64), scope, agentId: 'agent', purpose: 'document', model, limits: { runtimeSeconds: 60, attempts: 20, concurrency: 1 }, expiresAt: new Date(Date.now() + 60_000).toISOString() });
  const declaration = SubscriptionWorkerConfigurationSchema.parse({ version: 1, connections: [{ connection, bindings: [{ scope, agentIds: ['agent'], purposes: ['document'], models: [model] }] }] });
  const manifest = ContextManifestSchema.parse({ id: 'context', scope, runId: randomUUID(), workItemId: randomUUID(), workRevision: 1, actor: { id: 'agent', kind: 'agent' }, issuedBy: { id: connection.ownerId, kind: 'human' }, objective: 'Exercise explicitly synthetic document scheduling', sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: new Date().toISOString(), documentProfile: 'discovery@1' });
  const contextBundle = { ...manifest, digest: createHash('sha256').update(JSON.stringify(manifest)).digest('hex') };
  return { binding, declaration, input: { title: 'Synthetic discovery', objective: manifest.objective, contextBundle } };
}

test('prospective profile distinguishes queued, unstarted, completed and unknown subscription work', () => {
  const p = subscriptionSchedulingProfile;
  assert.equal(p.initialChildren + p.laterChildren + p.deliberatelyUnstartedChildren, p.childTasks);
  assert.equal(p.expectedCompletedChildren + p.interruptedInvocations, p.expectedInvocations);
  assert.equal(p.initialChildren + p.laterChildren, p.expectedInvocations);
  assert.equal(p.observedMinor, null); assert.equal(p.connectionOwners, 2); assert.equal(p.distinctConnectionIds, 2);
  assert.ok(p.interruptedRuntimeSeconds * 1000 < subscriptionSchedulingLimits.probeCompletionMaxMs);
});

test('actual subscription runtime produces one exact-bound parsed result with null money and real interval events', async () => {
  const f = fixture(), events: SubscriptionSchedulingEvent[] = []; let checks = 0;
  const worker = subscriptionSchedulingWorker({ declaration: f.declaration, interruptedWorkId: 'none', emit: event => events.push(event) });
  worker.assertBinding(f.binding);
  const runtime = worker.runtimes({ binding: f.binding, deadlineAt: new Date(Date.now() + 5000).toISOString(), authorize: async () => { checks++; } });
  const result = await runtime.preparation.prepare(f.input, new AbortController().signal);
  assert.equal(result.runtime, subscriptionRuntimeName(f.binding.model)); assert.equal(result.mediaType, disciplineMediaType);
  assert.deepEqual(result.usage, { inputTokens: 100, outputTokens: 60, costMinor: null }); assert.ok(checks >= 4);
  assert.deepEqual(events.map(row => row.type), ['provider-started', 'provider-returned']); assert.ok(Date.parse(events[1]!.at) > Date.parse(events[0]!.at));
  assert.deepEqual(events[0]!.connection, f.binding.connection); assert.equal(events[0]!.runId, f.input.contextBundle.runId);
  await assert.rejects(runtime.preparation.prepare(f.input, new AbortController().signal), /ATTEMPT_ALREADY_USED/); assert.equal(events.length, 2);
});

test('interrupted synthetic response respects the original fixed deadline without result or retry', async () => {
  const f = fixture(), events: SubscriptionSchedulingEvent[] = [];
  const worker = subscriptionSchedulingWorker({ declaration: f.declaration, interruptedWorkId: f.input.contextBundle.workItemId, emit: event => events.push(event) });
  const runtime = worker.runtimes({ binding: f.binding, deadlineAt: new Date(Date.now() + 100).toISOString(), authorize: async () => {} });
  await assert.rejects(runtime.preparation.prepare(f.input, new AbortController().signal));
  assert.deepEqual(events.map(row => row.type), ['provider-started']);
  await assert.rejects(runtime.preparation.prepare(f.input, new AbortController().signal), /ATTEMPT_ALREADY_USED/); assert.equal(events.length, 1);
});

test('current authority rejection and changed owner/ref/scope prevent any synthetic model entry', async () => {
  const f = fixture(), events: SubscriptionSchedulingEvent[] = [];
  const worker = subscriptionSchedulingWorker({ declaration: f.declaration, interruptedWorkId: 'none', emit: event => events.push(event) });
  for (const binding of [{ ...f.binding, connection: { ...f.binding.connection, ownerId: 'owner-b' } }, { ...f.binding, connection: { ...f.binding.connection, digest: 'c'.repeat(64) } }, { ...f.binding, scope: { ...f.binding.scope, engagementId: 'another' } }]) assert.throws(() => worker.assertBinding(binding), /not configured/);
  const runtime = worker.runtimes({ binding: f.binding, deadlineAt: new Date(Date.now() + 5000).toISOString(), authorize: async () => { throw new Error('Synthetic authority revoked'); } });
  await assert.rejects(runtime.preparation.prepare(f.input, new AbortController().signal)); assert.equal(events.length, 0);
});
