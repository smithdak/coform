import { z } from 'zod';
import { ScopeSchema, TimestampSchema } from './core.js';

export const DISPATCHER_INGEST_LIMIT = 200;
export const DISPATCHER_POLL_LIMIT = 25;
export const DISPATCHER_RETRY_MS = 10_000;
const MAX_SEQUENCE = 9223372036854775807n;
const IdentifierSchema = z.string().min(1).max(128).regex(/^[^\u0000-\u001f\u007f]+$/);
const BindingDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
function validSequence(value: string): boolean {
  return /^(0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= MAX_SEQUENCE;
}
export const OutboxCursorSchema = z.string().regex(/^(0|[1-9]\d{0,18})$/).refine(
  validSequence,
  'Expected a canonical PostgreSQL bigint sequence',
);
export const ReadyEventSequenceSchema = OutboxCursorSchema.refine((value) => value !== '0', 'Ready generations must be positive');
export type OutboxCursor = z.infer<typeof OutboxCursorSchema>;
export type ReadyEventSequence = z.infer<typeof ReadyEventSequenceSchema>;

export const DispatcherBindingSchema = z.strictObject({
  schemaVersion: z.literal(1),
  consumerId: IdentifierSchema,
  installationId: IdentifierSchema,
  logicalTemporalTargetId: IdentifierSchema,
  namespace: z.string().min(1).max(255).regex(/^[^\u0000-\u001f\u007f]+$/),
  taskQueue: z.literal('coform-delivery-v1'),
  workflowType: z.literal('prepareDeliverable'),
  workflowIdentityVersion: z.literal('prepare-v1'),
  profileVersion: z.literal('document-ready-v1'),
});
export type DispatcherBinding = z.infer<typeof DispatcherBindingSchema>;
export const DispatcherBindingsSchema = z.array(DispatcherBindingSchema).max(32).refine(
  (bindings) => new Set(bindings.map((binding) => binding.consumerId)).size === bindings.length,
  'Dispatcher consumer IDs must be unique in operator configuration',
);
export const DispatcherConsumerSchema = z.strictObject({
  binding: DispatcherBindingSchema,
  bindingDigest: BindingDigestSchema,
  cursor: OutboxCursorSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
}).refine((value) => Date.parse(value.updatedAt) >= Date.parse(value.createdAt), 'Consumer update precedes its creation');
export type DispatcherConsumer = z.infer<typeof DispatcherConsumerSchema>;
export const PendingDispatchScopeSchema = ScopeSchema;
export const PendingDispatchSchema = z.strictObject({
  consumerId: IdentifierSchema,
  workItemId: IdentifierSchema,
  scope: PendingDispatchScopeSchema,
  newestEventSequence: ReadyEventSequenceSchema,
  nextEligibleAt: TimestampSchema,
  lastConsideredAt: TimestampSchema.optional(),
}).refine((value) => !value.lastConsideredAt || Date.parse(value.nextEligibleAt) >= Date.parse(value.lastConsideredAt), 'Retry date precedes consideration');
export type PendingDispatch = z.infer<typeof PendingDispatchSchema>;

export const DispatcherStateResponseSchema = z.strictObject({ consumer: DispatcherConsumerSchema });
export const DispatcherIngestRequestSchema = z.strictObject({ bindingDigest: BindingDigestSchema, expectedCursor: OutboxCursorSchema });
export const DispatcherIngestResponseSchema = z.strictObject({
  consumerId: IdentifierSchema,
  bindingDigest: BindingDigestSchema,
  previousCursor: OutboxCursorSchema,
  cursor: OutboxCursorSchema,
  scanned: z.number().int().min(0).max(DISPATCHER_INGEST_LIMIT),
  readyEvents: z.number().int().min(0).max(DISPATCHER_INGEST_LIMIT),
}).superRefine((value, ctx) => {
  if (value.readyEvents > value.scanned) ctx.addIssue({ code: 'custom', message: 'Ready count exceeds scanned count' });
  if (!validSequence(value.cursor) || !validSequence(value.previousCursor)) return;
  if (value.scanned === 0 ? value.cursor !== value.previousCursor : BigInt(value.cursor) <= BigInt(value.previousCursor)) {
    ctx.addIssue({ code: 'custom', message: 'Only a nonempty scanned page advances its cursor' });
  }
});
export const DispatcherPollRequestSchema = z.strictObject({ bindingDigest: BindingDigestSchema });
export const DispatcherPollResponseSchema = z.strictObject({
  consumerId: IdentifierSchema,
  bindingDigest: BindingDigestSchema,
  pending: z.array(PendingDispatchSchema).max(DISPATCHER_POLL_LIMIT),
}).superRefine((value, ctx) => {
  if (new Set(value.pending.map((row) => row.workItemId)).size !== value.pending.length) ctx.addIssue({ code: 'custom', message: 'Poll contains duplicate work identities' });
  for (const row of value.pending) {
    if (row.consumerId !== value.consumerId) ctx.addIssue({ code: 'custom', message: 'Poll contains a different consumer' });
    if (!row.lastConsideredAt || Date.parse(row.nextEligibleAt) - Date.parse(row.lastConsideredAt) !== DISPATCHER_RETRY_MS) {
      ctx.addIssue({ code: 'custom', message: 'Polled rows require the fixed ten-second persisted deferral' });
    }
  }
});
export const DispatcherObserveRequestSchema = z.strictObject({ bindingDigest: BindingDigestSchema, expectedEventSequence: ReadyEventSequenceSchema });
export const DispatcherObserveResponseSchema = z.strictObject({
  consumerId: IdentifierSchema,
  bindingDigest: BindingDigestSchema,
  workItemId: IdentifierSchema,
  expectedEventSequence: ReadyEventSequenceSchema,
  disposition: z.enum(['retained', 'removed', 'superseded', 'absent']),
  currentEventSequence: ReadyEventSequenceSchema.optional(),
}).superRefine((value, ctx) => {
  const current = value.currentEventSequence;
  if (!validSequence(value.expectedEventSequence) || (current !== undefined && !validSequence(current))) return;
  const correct = value.disposition === 'retained' ? current === value.expectedEventSequence
    : value.disposition === 'superseded' ? current !== undefined && BigInt(current) > BigInt(value.expectedEventSequence)
    : current === undefined;
  if (!correct) ctx.addIssue({ code: 'custom', message: 'Observation disposition differs from its exact generation witness' });
});
export type DispatcherStateResponse = z.infer<typeof DispatcherStateResponseSchema>;
export type DispatcherIngestRequest = z.infer<typeof DispatcherIngestRequestSchema>;
export type DispatcherIngestResponse = z.infer<typeof DispatcherIngestResponseSchema>;
export type DispatcherPollRequest = z.infer<typeof DispatcherPollRequestSchema>;
export type DispatcherPollResponse = z.infer<typeof DispatcherPollResponseSchema>;
export type DispatcherObserveRequest = z.infer<typeof DispatcherObserveRequestSchema>;
export type DispatcherObserveResponse = z.infer<typeof DispatcherObserveResponseSchema>;

/** Internal server-loaded event records, never accepted as an ingest request. */
export const DispatcherScannedEventSchema = z.strictObject({
  sequence: ReadyEventSequenceSchema,
  eventType: z.string().min(1).max(200),
  aggregateId: IdentifierSchema,
  clientId: IdentifierSchema,
  engagementId: IdentifierSchema,
  body: z.unknown(),
});
export type DispatcherScannedEvent = z.infer<typeof DispatcherScannedEventSchema>;
export const ReadyEventIdentitySchema = z.strictObject({
  consumerId: IdentifierSchema,
  workItemId: IdentifierSchema,
  scope: ScopeSchema,
  newestEventSequence: ReadyEventSequenceSchema,
});
export type ReadyEventIdentity = z.infer<typeof ReadyEventIdentitySchema>;
/** Unrelated retained events may contain only appendEvent's indexed scope. */
export const DispatcherEventEnvelopeSchema = z.strictObject({
  type: z.string().min(1).max(200),
  aggregateId: IdentifierSchema,
  scope: z.object({ clientId: IdentifierSchema, engagementId: IdentifierSchema }).passthrough(),
  payload: z.unknown(),
});

export function dispatcherBindingPayload(input: DispatcherBinding): string {
  // Zod normalizes field order; strict parsing rejects unknown config fields.
  return JSON.stringify(DispatcherBindingSchema.parse(input));
}
export async function dispatcherBindingDigest(input: DispatcherBinding): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(dispatcherBindingPayload(input)));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}
