import {
  TimestampSchema, WorkItemSchema,
  DISPATCHER_INGEST_LIMIT, DispatcherBindingSchema, DispatcherConsumerSchema,
  OutboxCursorSchema, PendingDispatchSchema, PendingDispatchScopeSchema, ReadyEventSequenceSchema,
  DispatcherScannedEventSchema, DispatcherEventEnvelopeSchema, ReadyEventIdentitySchema,
  dispatcherBindingDigest, dispatcherBindingPayload,
  type DispatcherBinding, type DispatcherConsumer, type OutboxCursor, type PendingDispatch, type ReadyEventSequence,
  type DispatcherScannedEvent, type ReadyEventIdentity,
} from '@coform/contracts';

export type { DispatcherScannedEvent, ReadyEventIdentity } from '@coform/contracts';

export class DispatcherInvariantError extends Error {
  constructor(readonly code: 'DISPATCHER_BINDING_MISMATCH' | 'DISPATCHER_GENERATION_CONFLICT' | 'DISPATCHER_INTEGRITY', message: string) {
    super(message); this.name = 'DispatcherInvariantError';
  }
}
export function compareOutboxSequence(a: OutboxCursor, b: OutboxCursor): -1 | 0 | 1 {
  const left = BigInt(OutboxCursorSchema.parse(a)), right = BigInt(OutboxCursorSchema.parse(b));
  return left < right ? -1 : left > right ? 1 : 0;
}
export async function assertDispatcherBinding(configuredInput: DispatcherBinding, storedInput: DispatcherConsumer, requestDigest?: string): Promise<void> {
  const configured = DispatcherBindingSchema.parse(configuredInput), stored = DispatcherConsumerSchema.parse(storedInput);
  const digest = await dispatcherBindingDigest(configured);
  if (dispatcherBindingPayload(configured) !== dispatcherBindingPayload(stored.binding) || digest !== stored.bindingDigest || (requestDigest !== undefined && digest !== requestDigest)) {
    throw new DispatcherInvariantError('DISPATCHER_BINDING_MISMATCH', 'Configured, persisted, and requested dispatcher identity must match');
  }
}
function parseScannedEvent(input: DispatcherScannedEvent): DispatcherScannedEvent {
  const row = DispatcherScannedEventSchema.parse(input), body = DispatcherEventEnvelopeSchema.parse(row.body);
  if (row.eventType !== body.type || row.aggregateId !== body.aggregateId || row.clientId !== body.scope.clientId || row.engagementId !== body.scope.engagementId) {
    throw new DispatcherInvariantError('DISPATCHER_INTEGRITY', 'Outbox indexed columns disagree with its persisted envelope');
  }
  if (row.eventType === 'work.ready') PendingDispatchScopeSchema.parse(body.scope);
  return row;
}
export function assertOutboxPage(cursor: OutboxCursor, rows: readonly DispatcherScannedEvent[]): void {
  let previous = OutboxCursorSchema.parse(cursor);
  if (rows.length > DISPATCHER_INGEST_LIMIT) throw new DispatcherInvariantError('DISPATCHER_INTEGRITY', 'Outbox page exceeds the fixed scan bound');
  for (const input of rows) {
    const row = parseScannedEvent(input);
    if (compareOutboxSequence(row.sequence, previous) !== 1) throw new DispatcherInvariantError('DISPATCHER_INTEGRITY', 'Outbox page must strictly advance in sequence order');
    previous = row.sequence;
  }
}
export function readyEventIdentity(consumerId: string, input: DispatcherScannedEvent): ReadyEventIdentity | undefined {
  ReadyEventIdentitySchema.shape.consumerId.parse(consumerId);
  const row = parseScannedEvent(input);
  if (row.eventType !== 'work.ready') return undefined;
  const body = DispatcherEventEnvelopeSchema.parse(row.body);
  return ReadyEventIdentitySchema.parse({ consumerId, workItemId: row.aggregateId,
    scope: PendingDispatchScopeSchema.parse(body.scope), newestEventSequence: row.sequence });
}
function sameScope(a: PendingDispatch['scope'], b: PendingDispatch['scope']): boolean {
  return a.organizationId === b.organizationId && a.workspaceId === b.workspaceId && a.clientId === b.clientId
    && a.clientSpaceId === b.clientSpaceId && a.engagementId === b.engagementId;
}
export function foldReadyGeneration(existingInput: PendingDispatch | undefined, eventInput: ReadyEventIdentity, now: string): PendingDispatch {
  const event = ReadyEventIdentitySchema.parse(eventInput); TimestampSchema.parse(now);
  if (!existingInput) return PendingDispatchSchema.parse({ ...event, nextEligibleAt: now });
  const existing = PendingDispatchSchema.parse(existingInput);
  if (existing.consumerId !== event.consumerId || existing.workItemId !== event.workItemId || !sameScope(existing.scope, event.scope)) {
    throw new DispatcherInvariantError('DISPATCHER_INTEGRITY', 'A pending work identity cannot change consumer or scope');
  }
  return compareOutboxSequence(event.newestEventSequence, existing.newestEventSequence) === 1
    ? { ...existing, newestEventSequence: event.newestEventSequence } : existing;
}

export type DispatchWorkClassification =
  | { kind: 'start'; workflowId: string; request: { workItemId: string; expectedRevision: number }; reusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY'; conflictPolicy: 'FAIL' }
  | { kind: 'not-runnable'; reason: 'missing' | 'status' | 'assignee' | 'engineering' };
export function classifyDispatchWork(pendingInput: PendingDispatch, current: unknown): DispatchWorkClassification {
  const pending = PendingDispatchSchema.parse(pendingInput);
  if (current === undefined) return { kind: 'not-runnable', reason: 'missing' };
  const work = WorkItemSchema.parse(current);
  if (work.id !== pending.workItemId || !sameScope(work.scope, pending.scope)) {
    throw new DispatcherInvariantError('DISPATCHER_INTEGRITY', 'Current raw work differs from its pending identity');
  }
  if (!Number.isSafeInteger(work.revision)) throw new DispatcherInvariantError('DISPATCHER_INTEGRITY', 'Current work revision must have exact integer identity');
  if (work.status !== 'ready') return { kind: 'not-runnable', reason: 'status' };
  if (work.assignee.kind !== 'agent') return { kind: 'not-runnable', reason: 'assignee' };
  if (work.executionKind === 'engineering') return { kind: 'not-runnable', reason: 'engineering' };
  return { kind: 'start', workflowId: `prepare:${work.id}:${work.revision}`,
    request: { workItemId: work.id, expectedRevision: work.revision }, reusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY', conflictPolicy: 'FAIL' };
}
export type PendingObservation =
  | { disposition: 'retained' | 'superseded'; currentEventSequence: ReadyEventSequence }
  | { disposition: 'removed' | 'absent' };
export function classifyPendingObservation(actualInput: PendingDispatch | undefined, expectedEventSequence: ReadyEventSequence, current: unknown): PendingObservation {
  ReadyEventSequenceSchema.parse(expectedEventSequence);
  if (!actualInput) return { disposition: 'absent' };
  const actual = PendingDispatchSchema.parse(actualInput);
  const generation = compareOutboxSequence(actual.newestEventSequence, expectedEventSequence);
  if (generation === 1) return { disposition: 'superseded', currentEventSequence: actual.newestEventSequence };
  if (generation === -1) throw new DispatcherInvariantError('DISPATCHER_GENERATION_CONFLICT', 'Observation generation is ahead of persisted pending work');
  return classifyDispatchWork(actual, current).kind === 'start'
    ? { disposition: 'retained', currentEventSequence: actual.newestEventSequence } : { disposition: 'removed' };
}
