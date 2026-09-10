import { z } from 'zod';
import { ActorRefSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';

export const ChannelSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  name: z.string().min(1).max(100),
  description: z.string().max(2_000),
  visibility: z.enum(['internal', 'client']),
  memberIds: z.array(IdSchema),
  createdAt: TimestampSchema,
  revision: RevisionSchema.optional(),
  updatedAt: TimestampSchema.optional(),
  archivedAt: TimestampSchema.optional(),
});
export type Channel = z.infer<typeof ChannelSchema>;

export const ThreadSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  channelId: IdSchema,
  createdAt: TimestampSchema,
  createdBy: ActorRefSchema,
  workItemIds: z.array(IdSchema),
  documentIds: z.array(IdSchema),
});
export type Thread = z.infer<typeof ThreadSchema>;

export const ConversationOriginSchema = z.strictObject({
  channelId: IdSchema,
  threadId: IdSchema,
  messageId: IdSchema,
  messageRevision: RevisionSchema,
});
export type ConversationOrigin = z.infer<typeof ConversationOriginSchema>;

export const MessageRevisionSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  channelId: IdSchema,
  threadId: IdSchema,
  revision: RevisionSchema,
  author: ActorRefSchema,
  body: z.string().trim().min(1).max(50_000),
  mentions: z.array(IdSchema),
  createdAt: TimestampSchema,
  editedAt: TimestampSchema.optional(),
  causalDepth: z.number().int().nonnegative(),
  runId: IdSchema.optional(),
});
export type MessageRevision = z.infer<typeof MessageRevisionSchema>;

export const ParticipationPolicySchema = z.strictObject({
  agentId: IdSchema,
  channelId: IdSchema,
  enabled: z.boolean(),
  respondToMentions: z.boolean(),
  respondToAssignments: z.boolean(),
  allowAgentTriggers: z.boolean(),
  subscribedEventTypes: z.array(z.string().min(1)),
  maxCausalDepth: z.number().int().nonnegative(),
  maxResponsesPerRun: z.number().int().nonnegative(),
});
export type ParticipationPolicy = z.infer<typeof ParticipationPolicySchema>;

export const ParticipationTriggerSchema = z.strictObject({
  channelId: IdSchema,
  runId: IdSchema,
  source: ActorRefSchema,
  mentionedActorIds: z.array(IdSchema),
  assignedActorId: IdSchema.optional(),
  designatedResponderId: IdSchema.optional(),
  eventType: z.string().min(1),
  causalDepth: z.number().int().nonnegative(),
  priorResponseCount: z.number().int().nonnegative(),
});
export type ParticipationTrigger = z.infer<typeof ParticipationTriggerSchema>;
