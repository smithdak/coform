import { assert, expect, test } from 'vitest';
import { WorkItemSchema } from '@coform/contracts';
import {
  DispatcherBindingSchema, DispatcherIngestRequestSchema, DispatcherIngestResponseSchema,
  DispatcherObserveRequestSchema, DispatcherObserveResponseSchema, DispatcherPollRequestSchema, DispatcherPollResponseSchema,
  OutboxCursorSchema, ReadyEventSequenceSchema, dispatcherBindingDigest, dispatcherBindingPayload,
  type DispatcherBinding, type DispatcherConsumer, type PendingDispatch,
} from '@coform/contracts';
import {
  assertDispatcherBinding, assertOutboxPage, classifyDispatchWork, classifyPendingObservation,
  compareOutboxSequence, foldReadyGeneration, readyEventIdentity, type DispatcherScannedEvent,
} from '../src/dispatcher.js';

const now = '2026-09-09T18:00:00.000Z';
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const binding: DispatcherBinding = { schemaVersion: 1, consumerId: 'dispatcher', installationId: 'installation', logicalTemporalTargetId: 'temporal-local', namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
const digest = await dispatcherBindingDigest(binding);
const consumer: DispatcherConsumer = { binding, bindingDigest: digest, cursor: '0', createdAt: now, updatedAt: now };
const pending: PendingDispatch = { consumerId: binding.consumerId, workItemId: 'work', scope, newestEventSequence: '9007199254740993', nextEligibleAt: now };
const work = WorkItemSchema.parse({ id: pending.workItemId, revision: 42, scope, title: 'Current task', objective: 'The API still owns actual admission.', status: 'ready', customerAcceptance: 'pending', accountableOwner: { id: 'human', kind: 'human' }, assignee: { id: 'agent', kind: 'agent' }, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: '1', createdAt: now, updatedAt: now });
function event(sequence: string, eventType = 'work.ready'): DispatcherScannedEvent {
  return { sequence, eventType, aggregateId: work.id, clientId: scope.clientId, engagementId: scope.engagementId,
    body: { type: eventType, aggregateId: work.id, scope, payload: { note: 'Opaque retained event payload; not current execution authority' } } };
}

test('canonical sequence strings retain adjacent values beyond 2^53 and sparse SQL identity gaps', () => {
  assert.equal(compareOutboxSequence('9007199254740992', '9007199254740993'), -1);
  assert.equal(compareOutboxSequence('9223372036854775807', '9007199254740993'), 1);
  assert.equal(compareOutboxSequence('0', '0'), 0);
  assertOutboxPage('9007199254740991', [event('9007199254740993'), event('9223372036854775807')]);
  for (const value of ['', '00', '01', '+1', '-1', ' 1', '1 ', '1e3', '1.0', '9223372036854775808', 'abc']) {
    assert.equal(OutboxCursorSchema.safeParse(value).success, false, value);
    assert.equal(DispatcherIngestResponseSchema.safeParse({ consumerId: binding.consumerId, bindingDigest: digest, previousCursor: '0', cursor: value, scanned: 1, readyEvents: 0 }).success, false, value);
    assert.equal(DispatcherObserveResponseSchema.safeParse({ consumerId: binding.consumerId, bindingDigest: digest, workItemId: work.id, expectedEventSequence: value, disposition: 'superseded', currentEventSequence: '2' }).success, false, value);
  }
  assert.equal(ReadyEventSequenceSchema.safeParse('0').success, false);
});

test('binding digest normalizes JSONB field order and binds each immutable routing field', async () => {
  const reordered = Object.fromEntries(Object.entries(binding).reverse()) as DispatcherBinding;
  assert.equal(dispatcherBindingPayload(binding), dispatcherBindingPayload(reordered));
  assert.equal(digest, await dispatcherBindingDigest(reordered));
  await assertDispatcherBinding(reordered, consumer, digest);
  for (const field of ['consumerId', 'installationId', 'logicalTemporalTargetId', 'namespace'] as const) {
    await expect(assertDispatcherBinding({ ...binding, [field]: binding[field] + '-different' }, consumer)).rejects.toThrow(/identity must match/);
  }
  for (const field of ['taskQueue', 'workflowType', 'workflowIdentityVersion', 'profileVersion'] as const) {
    assert.equal(DispatcherBindingSchema.safeParse({ ...binding, [field]: 'unknown-profile' }).success, false);
  }
  await expect(assertDispatcherBinding(binding, { ...consumer, bindingDigest: 'a'.repeat(64) })).rejects.toThrow(/identity must match/);
  await expect(assertDispatcherBinding(binding, consumer, 'a'.repeat(64))).rejects.toThrow(/identity must match/);
});

test('transport cannot assert events, next cursor, arbitrary retry timing, or cleanup outcome', () => {
  assert.equal(DispatcherIngestRequestSchema.safeParse({ bindingDigest: digest, expectedCursor: '0', events: [] }).success, false);
  assert.equal(DispatcherIngestRequestSchema.safeParse({ bindingDigest: digest, expectedCursor: '0', cursor: '100' }).success, false);
  assert.equal(DispatcherPollRequestSchema.safeParse({ bindingDigest: digest, limit: 100 }).success, false);
  assert.equal(DispatcherPollRequestSchema.safeParse({ bindingDigest: digest, nextEligibleAt: now }).success, false);
  assert.equal(DispatcherObserveRequestSchema.safeParse({ bindingDigest: digest, expectedEventSequence: '1', disposition: 'removed' }).success, false);
});

test('server-owned pages require ordered consistent envelopes; irrelevant partial-scope events still advance', () => {
  const unrelated = event('1', 'budget.updated');
  unrelated.body = { type: unrelated.eventType, aggregateId: unrelated.aggregateId, scope: { clientId: scope.clientId, engagementId: scope.engagementId }, payload: {} };
  assertOutboxPage('0', [unrelated]); assert.equal(readyEventIdentity(binding.consumerId, unrelated), undefined);
  assert.throws(() => assertOutboxPage('1', [event('1')]), /strictly advance/);
  assert.throws(() => assertOutboxPage('0', [event('2'), event('1')]), /strictly advance/);
  assert.throws(() => assertOutboxPage('0', Array.from({ length: 201 }, (_, index) => event(String(index + 1)))), /scan bound/);
  for (const bad of [ { ...event('1'), aggregateId: 'wrong' }, { ...event('1'), eventType: 'wrong' }, { ...event('1'), clientId: 'wrong' } ]) assert.throws(() => assertOutboxPage('0', [bad]), /disagree/);
  const partialReady = { ...unrelated, eventType: 'work.ready', body: { ...(unrelated.body as object), type: 'work.ready' } };
  assert.throws(() => assertOutboxPage('0', [partialReady]));
});

test('a full irrelevant page and empty tail are valid; counts cannot claim cursor progress without rows', () => {
  assertOutboxPage('0', Array.from({ length: 200 }, (_, index) => event(String(index * 2 + 1), 'work.updated')));
  assertOutboxPage('399', []);
  assert.equal(DispatcherIngestResponseSchema.safeParse({ consumerId: binding.consumerId, bindingDigest: digest, previousCursor: '0', cursor: '399', scanned: 200, readyEvents: 0 }).success, true);
  for (const invalid of [{ previousCursor: '3', cursor: '4', scanned: 0, readyEvents: 0 }, { previousCursor: '4', cursor: '4', scanned: 1, readyEvents: 0 }, { previousCursor: '3', cursor: '4', scanned: 1, readyEvents: 2 }]) {
    assert.equal(DispatcherIngestResponseSchema.safeParse({ consumerId: binding.consumerId, bindingDigest: digest, ...invalid }).success, false);
  }
});

test('newer Ready generations preserve persisted rotation and full scope; replay cannot reset a due date', () => {
  const identity = readyEventIdentity(binding.consumerId, event('9007199254740993'))!;
  assert.deepEqual(foldReadyGeneration(undefined, identity, now), pending);
  const rotated = { ...pending, lastConsideredAt: now, nextEligibleAt: '2026-09-09T18:00:10.000Z' };
  const newer = { ...identity, newestEventSequence: '9007199254740994' };
  assert.deepEqual(foldReadyGeneration(rotated, newer, '2026-09-09T18:00:03.000Z'), { ...rotated, newestEventSequence: newer.newestEventSequence });
  assert.deepEqual(foldReadyGeneration(rotated, identity, now), rotated);
  assert.deepEqual(foldReadyGeneration(rotated, { ...identity, newestEventSequence: '1' }, now), rotated);
  for (const field of Object.keys(scope) as (keyof typeof scope)[]) assert.throws(() => foldReadyGeneration(rotated, { ...newer, scope: { ...scope, [field]: 'foreign' } }, now), /scope/);
});

test('polled snapshots prove bounded distinct identities and fixed retry deferral without execution authority', () => {
  const polled = { ...pending, lastConsideredAt: now, nextEligibleAt: '2026-09-09T18:00:10.000Z' };
  const response = { consumerId: binding.consumerId, bindingDigest: digest, pending: [polled] };
  assert.equal(DispatcherPollResponseSchema.safeParse(response).success, true);
  assert.equal(DispatcherPollResponseSchema.safeParse({ ...response, pending: [pending] }).success, false);
  assert.equal(DispatcherPollResponseSchema.safeParse({ ...response, pending: [polled, polled] }).success, false);
  assert.equal(DispatcherPollResponseSchema.safeParse({ ...response, pending: [{ ...polled, nextEligibleAt: '2026-09-09T18:00:11.000Z' }] }).success, false);
  assert.equal(DispatcherPollResponseSchema.safeParse({ ...response, pending: Array.from({ length: 26 }, (_, i) => ({ ...polled, workItemId: 'work-' + i })) }).success, false);
  assert.equal(DispatcherPollResponseSchema.safeParse({ ...response, pending: [{ ...polled, consumerId: 'foreign' }] }).success, false);
});

test('legacy preparation and exact suggestion use the same stable current work/revision workflow identity', () => {
  const expected = { kind: 'start', workflowId: 'prepare:work:42', request: { workItemId: 'work', expectedRevision: 42 }, reusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY', conflictPolicy: 'FAIL' } as const;
  assert.deepEqual(classifyDispatchWork(pending, work), expected);
  assert.deepEqual(classifyDispatchWork(pending, { ...work, scope: Object.fromEntries(Object.entries(scope).reverse()) }), expected);
  assert.deepEqual(classifyDispatchWork(pending, { ...work, executionKind: 'document', documentTask: { kind: 'prepare-document' } }), expected);
  assert.deepEqual(classifyDispatchWork(pending, { ...work, documentTask: { kind: 'suggest-document', targetId: 'target', targetDigest: 'f'.repeat(64) } }), expected);
  assert.equal((classifyDispatchWork(pending, { ...work, revision: 43 }) as { workflowId: string }).workflowId, 'prepare:work:43');
});

test('wrong identity/full scope or malformed work never becomes a cleanup permission', () => {
  assert.throws(() => classifyDispatchWork(pending, { ...work, id: 'wrong', status: 'completed' }), /pending identity/);
  for (const field of Object.keys(scope) as (keyof typeof scope)[]) assert.throws(() => classifyDispatchWork(pending, { ...work, scope: { ...scope, [field]: 'foreign' }, status: 'completed' }), /pending identity/);
  for (const patch of [{ status: 'unknown' }, { executionKind: 'native' }, { documentTask: { kind: 'unknown' } }, { revision: 0 }, { revision: 9007199254740992 }, { assignee: { id: 'agent', kind: 'unknown' } }]) assert.throws(() => classifyPendingObservation(pending, pending.newestEventSequence, { ...work, ...patch }));
  assert.throws(() => classifyPendingObservation(pending, pending.newestEventSequence, null));
});

test('exact observation removes only actual missing or structurally nonrunnable metadata', () => {
  assert.deepEqual(classifyPendingObservation(pending, pending.newestEventSequence, work), { disposition: 'retained', currentEventSequence: pending.newestEventSequence });
  for (const current of [undefined, { ...work, status: 'running' }, { ...work, assignee: { id: 'human', kind: 'human' } }, { ...work, executionKind: 'engineering' }]) {
    assert.deepEqual(classifyPendingObservation(pending, pending.newestEventSequence, current), { disposition: 'removed' });
  }
});

test('older observation cannot delete newer generation and future observation cannot invent supersession', () => {
  const newer = { ...pending, newestEventSequence: '9007199254740994' };
  assert.deepEqual(classifyPendingObservation(newer, pending.newestEventSequence, undefined), { disposition: 'superseded', currentEventSequence: newer.newestEventSequence });
  assert.throws(() => classifyPendingObservation(pending, newer.newestEventSequence, undefined), /ahead/);
  assert.deepEqual(classifyPendingObservation(undefined, pending.newestEventSequence, undefined), { disposition: 'absent' });
  // An event committed before cleanup but ingested after removal recreates work.
  assert.equal(foldReadyGeneration(undefined, readyEventIdentity(binding.consumerId, event(newer.newestEventSequence))!, now).newestEventSequence, newer.newestEventSequence);
});

test('observation transport carries exactly the witness appropriate to its disposition', () => {
  const base = { consumerId: binding.consumerId, bindingDigest: digest, workItemId: work.id, expectedEventSequence: '2' };
  for (const body of [{ disposition: 'retained', currentEventSequence: '2' }, { disposition: 'superseded', currentEventSequence: '3' }, { disposition: 'removed' }, { disposition: 'absent' }]) assert.equal(DispatcherObserveResponseSchema.safeParse({ ...base, ...body }).success, true);
  for (const body of [{ disposition: 'retained' }, { disposition: 'retained', currentEventSequence: '3' }, { disposition: 'superseded', currentEventSequence: '2' }, { disposition: 'removed', currentEventSequence: '2' }]) assert.equal(DispatcherObserveResponseSchema.safeParse({ ...base, ...body }).success, false);
});
