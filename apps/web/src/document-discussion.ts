import { IdSchema, MessageRevisionSchema, type Channel, type ConversationOrigin, type MessageRevision, type Scope, type SharedDocument, type WorkItem } from '@coform/contracts';
import type { EngagementData } from './api';

export const MESSAGE_COMMAND_LIMIT = 20_000;
export interface DiscussionBinding { document: SharedDocument; work: WorkItem; channel: Channel; origin: ConversationOrigin }
export type DiscussionResolution = { state: 'available'; binding: DiscussionBinding } | { state: 'no-origin' | 'unavailable'; message: string };
const scopeKeys = ['organizationId', 'workspaceId', 'clientId', 'clientSpaceId', 'engagementId'] as const;
const sameScope = (left: Scope, right: Scope) => scopeKeys.every((key) => left[key] === right[key]);

export function resolveDocumentDiscussion(data: EngagementData, documentId: string): DiscussionResolution {
  const document = data.documents.find((item) => item.id === documentId);
  if (!document || !sameScope(document.scope, data.scope)) return { state: 'unavailable', message: 'The linked discussion is not available.' };
  if (!document.workItemId) return { state: 'no-origin', message: 'This document has no linked discussion.' };
  const work = data.workItems.find((item) => item.id === document.workItemId);
  if (!work || !sameScope(work.scope, document.scope)) return { state: 'unavailable', message: 'The linked discussion is not available.' };
  if (!work.origin) return { state: 'no-origin', message: 'This work has no originating discussion.' };
  const channel = data.channels.find((item) => item.id === work.origin?.channelId);
  if (!channel || !sameScope(channel.scope, document.scope)) return { state: 'unavailable', message: 'The linked discussion is not available.' };
  return { state: 'available', binding: { document, work, channel, origin: work.origin } };
}

export function discussionThread(binding: DiscussionBinding, messages: readonly MessageRevision[]) {
  const matching = messages.filter((message) => message.channelId === binding.origin.channelId && message.threadId === binding.origin.threadId && sameScope(message.scope, binding.document.scope));
  const root = matching.find((message) => message.id === binding.origin.threadId && message.threadId === message.id);
  const origin = matching.find((message) => message.id === binding.origin.messageId);
  if (!root || !origin) return undefined;
  const replies = matching.filter((message) => message.id !== root.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { root, origin, messages: [root, ...replies] };
}

const HistoricalMessageSchema = MessageRevisionSchema.extend({ messageId: IdSchema });
export function pinnedMessageRevision(binding: DiscussionBinding, rows: unknown): MessageRevision | undefined {
  const revisions = HistoricalMessageSchema.array().parse(rows);
  const { origin } = binding;
  const matches = revisions.filter((row) => row.messageId === origin.messageId && row.id === `${origin.messageId}:${origin.messageRevision}` && row.revision === origin.messageRevision && row.channelId === origin.channelId && row.threadId === origin.threadId && sameScope(row.scope, binding.document.scope));
  if (matches.length !== 1) return undefined;
  return matches[0];
}
