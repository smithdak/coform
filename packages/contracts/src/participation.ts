import { z } from 'zod';
import { ActorRefSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { ParticipationPolicySchema } from './collaboration.js';
import { DocumentProviderBindingSchema } from './document-provider.js';
import { SubscriptionExecutionBindingSchema } from './subscription.js';
import { AgencyContextSchema } from './agency-team.js';

/** First supported shared-response profile has no agent-to-agent or ambient triggers. */
export const SharedParticipationPolicySchema = ParticipationPolicySchema.extend({
  id: IdSchema, scope: ScopeSchema, revision: RevisionSchema, configuredBy: ActorRefSchema, updatedAt: TimestampSchema,
  allowAgentTriggers: z.literal(false), subscribedEventTypes: z.tuple([]),
  maxCausalDepth: z.literal(1), maxResponsesPerRun: z.literal(1),
});
export type SharedParticipationPolicy = z.infer<typeof SharedParticipationPolicySchema>;
export const ParticipationContextSchema = z.strictObject({
  agent: z.strictObject({ id: IdSchema, name: z.string().min(1).max(200), role: z.string().min(1).max(120) }),
  agencyContext: AgencyContextSchema.optional(),
  channelName: z.string().min(1).max(100),
  messages: z.array(z.strictObject({ id: IdSchema, revision: RevisionSchema, authorName: z.string().max(200), body: z.string().min(1).max(20_000) })).min(1).max(12),
  omittedMessages: z.number().int().nonnegative(),
  assignment: z.strictObject({ id: IdSchema, revision: RevisionSchema, title: z.string().max(240), objective: z.string().max(20_000) }).optional(),
}).refine(value => JSON.stringify(value).length <= 48_000, 'Shared response context exceeds its fixed allowance');
export type ParticipationContext = z.infer<typeof ParticipationContextSchema>;
export const ParticipationJobSchema = z.strictObject({
  documentProvider: DocumentProviderBindingSchema.optional(),
  subscription: SubscriptionExecutionBindingSchema.optional(),
  id: IdSchema, scope: ScopeSchema, channelId: IdSchema, threadId: IdSchema,
  agentId: IdSchema, requestedBy: ActorRefSchema,
  policyId: IdSchema, policyRevision: RevisionSchema,
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('mention'), messageId: IdSchema, messageRevision: RevisionSchema }),
    z.strictObject({ kind: z.literal('assignment'), workItemId: IdSchema, workRevision: RevisionSchema, messageId: IdSchema, messageRevision: RevisionSchema }),
  ]),
  context: ParticipationContextSchema, contextDigest: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(['queued', 'running', 'replied', 'blocked', 'cancelled']),
  summary: z.string().max(1000), fencingGeneration: z.literal(1),
  createdAt: TimestampSchema, updatedAt: TimestampSchema, consideredAt: TimestampSchema.optional(),
  budgetReservationId: IdSchema.optional(), attemptId: IdSchema.optional(), workerId: IdSchema.optional(), executionDeadlineAt: TimestampSchema.optional(),
  reservationClosedAt: TimestampSchema.optional(),
  responseMessageId: IdSchema.optional(), runtime: z.string().max(300).optional(),
  usage: z.strictObject({ inputTokens: z.number().int().nonnegative().optional(), outputTokens: z.number().int().nonnegative().optional(), costMinor: z.null() }).optional(),
});
export type ParticipationJob = z.infer<typeof ParticipationJobSchema>;
export const ParticipationResultSchema = z.strictObject({
  body: z.string().trim().min(1).max(12_000), runtime: z.string().min(1).max(300),
  usage: z.strictObject({ inputTokens: z.number().int().nonnegative().optional(), outputTokens: z.number().int().nonnegative().optional(), costMinor: z.null() }),
});
export type ParticipationResult = z.infer<typeof ParticipationResultSchema>;
