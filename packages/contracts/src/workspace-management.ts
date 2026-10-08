import { z } from 'zod';
import { ActorRefSchema, ActorSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { ChannelSchema } from './collaboration.js';

export const CreateChannelSchema = z.strictObject({
  name: z.string().trim().min(1).max(100), description: z.string().trim().max(2_000),
  visibility: z.enum(['internal', 'client']), memberIds: z.array(IdSchema).max(200).refine((ids) => new Set(ids).size === ids.length, 'Choose each member once'),
});
export const UpdateChannelSchema = z.strictObject({
  expectedRevision: RevisionSchema, name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(2_000).optional(), archived: z.boolean().optional(),
}).refine((value) => value.name !== undefined || value.description !== undefined || value.archived !== undefined, 'Choose a channel change');
export const UpdateChannelMembersSchema = z.strictObject({
  expectedRevision: RevisionSchema,
  memberIds: z.array(IdSchema).min(1).max(200).refine((ids) => new Set(ids).size === ids.length, 'Choose each member once'),
});
export const ChannelManagementSchema = z.strictObject({ channels: z.array(ChannelSchema), canManage: z.boolean(), members: z.array(ActorSchema), clientMembers: z.array(ActorSchema) });
export const ChannelReceiptSchema = z.strictObject({ channel: ChannelSchema });

export const AttentionItemSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, recipientId: IdSchema,
  kind: z.enum(['mention', 'thread-reply', 'assignment', 'work-attention', 'harness-approval']),
  source: z.strictObject({ kind: z.enum(['message', 'work', 'harness-approval']), id: IdSchema, revision: RevisionSchema }),
  title: z.string().min(1).max(240), summary: z.string().max(2_000), createdAt: TimestampSchema,
  author: ActorRefSchema.optional(),
  destination: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('conversation'), channelId: IdSchema, threadId: IdSchema, messageId: IdSchema }),
    z.strictObject({ kind: z.literal('work'), workItemId: IdSchema }),
    z.strictObject({ kind: z.literal('harness'), sessionId: IdSchema, approvalId: IdSchema }),
  ]),
  readState: z.enum(['unread', 'read']), actionState: z.enum(['needs-action', 'informational']),
  revision: z.number().int().nonnegative(),
});
export type AttentionItem = z.infer<typeof AttentionItemSchema>;
export const PersonalAttentionSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, recipientId: IdSchema, source: AttentionItemSchema.shape.source,
  revision: RevisionSchema, readState: AttentionItemSchema.shape.readState, updatedAt: TimestampSchema,
});
export const AttentionInboxSchema = z.strictObject({ clientSpaceId: IdSchema, recipientId: IdSchema, items: z.array(AttentionItemSchema), nativeAttentionAvailable: z.boolean(), nativeAttentionNotice: z.string().max(500).optional() });
export const ResolveAttentionSchema = z.strictObject({ sourceRevision: RevisionSchema, expectedRevision: z.number().int().nonnegative(), readState: z.enum(['unread', 'read']) });
export const AttentionReceiptSchema = z.strictObject({ item: AttentionItemSchema });
