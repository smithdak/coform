import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActorSchema, ChannelSchema, MessageRevisionSchema, SharedDocumentSchema, WorkItemSchema } from '@coform/contracts';
import { Composer, MessageBody } from './conversation-components';
import { PinnedDiscussionSource } from './DocumentDiscussion';
import { discussionThread, MESSAGE_COMMAND_LIMIT, pinnedMessageRevision, resolveDocumentDiscussion } from './document-discussion';
import type { EngagementData } from './api';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const createdAt = '2026-09-09T12:00:00.000Z';
const actor = ActorSchema.parse({ id: 'alex', kind: 'human', name: 'Alex', role: 'admin', availability: 'active' });
const author = { id: actor.id, kind: actor.kind };
function fixture() {
  const channel = ChannelSchema.parse({ id: 'channel', scope, name: 'discovery', description: '', visibility: 'internal', memberIds: [actor.id], createdAt });
  const root = MessageRevisionSchema.parse({ id: 'root', scope, channelId: channel.id, threadId: 'root', revision: 1, author, body: 'Thread root', mentions: [], createdAt, causalDepth: 0 });
  const reply = MessageRevisionSchema.parse({ ...root, id: 'reply', body: 'Original source <script>escaped</script>', createdAt: '2026-09-09T12:01:00.000Z' });
  const work = WorkItemSchema.parse({ id: 'work', scope, revision: 3, title: 'Source-linked work', objective: 'Discuss the linked draft', status: 'verifying', customerAcceptance: 'pending', accountableOwner: author, assignee: author, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: 'policy-v1', origin: { channelId: channel.id, threadId: root.id, messageId: reply.id, messageRevision: 1 }, createdAt, updatedAt: createdAt });
  const document = SharedDocumentSchema.parse({ id: 'document', scope, title: 'Linked draft', revision: 2, durableRevision: 2, content: '<p>Shared text</p>', updatedBy: author, updatedAt: createdAt, workItemId: work.id });
  const data: EngagementData = { scope, engagement: { id: scope.engagementId, name: 'Fixture', description: '' }, members: [actor], channels: [channel], documents: [document], workItems: [work], artifacts: [], evidence: [], runs: [], events: [] };
  const resolution = resolveDocumentDiscussion(data, document.id);
  if (resolution.state !== 'available') throw new Error('Invalid fixture');
  const historical = { ...reply, id: `${reply.id}:1`, messageId: reply.id };
  return { data, channel, root, reply, work, document, binding: resolution.binding, historical };
}

describe('document discussion source boundary', () => {
  it('resolves only the document’s explicit work and originating channel', () => {
    const { data, document, binding } = fixture();
    expect(resolveDocumentDiscussion(data, document.id)).toEqual({ state: 'available', binding });
    expect(resolveDocumentDiscussion({ ...data, documents: [{ ...document, workItemId: undefined }] }, document.id)).toMatchObject({ state: 'no-origin', message: 'This document has no linked discussion.' });
    expect(resolveDocumentDiscussion({ ...data, workItems: [{ ...binding.work, origin: undefined }] }, document.id)).toMatchObject({ state: 'no-origin' });
    // Neither the first channel nor a similarly scoped other work is an origin fallback.
    expect(resolveDocumentDiscussion({ ...data, workItems: [{ ...binding.work, id: 'other' }] }, document.id).state).toBe('unavailable');
    expect(resolveDocumentDiscussion({ ...data, channels: [{ ...binding.channel, id: 'other' }] }, document.id).state).toBe('unavailable');
  });
  it('denies missing or foreign records at every relationship boundary', () => {
    const { data, document, work, channel } = fixture();
    const foreignScope = { ...scope, clientSpaceId: 'foreign' };
    for (const changes of [
      { documents: [] }, { workItems: [] }, { channels: [] },
      { documents: [{ ...document, scope: foreignScope }] },
      { workItems: [{ ...work, scope: foreignScope }] },
      { channels: [{ ...channel, scope: foreignScope }] },
    ]) expect(resolveDocumentDiscussion({ ...data, ...changes }, document.id).state).toBe('unavailable');
  });
  it('keeps the actual thread root and highlights a reply origin with stable chronological ordering', () => {
    const { binding, root, reply } = fixture();
    const later = { ...reply, id: 'later', createdAt: '2026-09-09T12:02:00.000Z' };
    const sameTime = { ...later, id: 'a-same-time' };
    const unrelated = { ...root, id: 'unrelated', threadId: 'unrelated' };
    const messages = [later, { ...reply, id: 'foreign', scope: { ...scope, workspaceId: 'foreign' } }, sameTime, reply, unrelated, root];
    const result = discussionThread(binding, messages);
    expect(result?.root.id).toBe(root.id); expect(result?.origin.id).toBe(reply.id);
    expect(result?.messages.map((message) => message.id)).toEqual([root.id, reply.id, sameTime.id, later.id]);
    expect(messages[0]?.id).toBe(later.id);
    expect(discussionThread(binding, [reply])).toBeUndefined();
    expect(discussionThread(binding, [root])).toBeUndefined();
    expect(discussionThread(binding, [root, { ...reply, channelId: 'other' }])).toBeUndefined();
  });
  it('uses immutable row messageId plus exact revision, scope, channel and thread, never latest text', () => {
    const { binding, historical, reply } = fixture();
    const edited = { ...historical, id: `${reply.id}:2`, revision: 2, body: 'New discussion text' };
    expect(pinnedMessageRevision(binding, [edited, historical])?.body).toBe(reply.body);
    for (const changes of [
      { messageId: 'other' }, { id: reply.id }, { revision: 2 }, { channelId: 'other' },
      { threadId: 'other' }, { scope: { ...scope, organizationId: 'other' } },
    ]) expect(pinnedMessageRevision(binding, [{ ...historical, ...changes }])).toBeUndefined();
    expect(pinnedMessageRevision(binding, [edited])).toBeUndefined();
    expect(pinnedMessageRevision(binding, [historical, historical])).toBeUndefined();
    expect(() => pinnedMessageRevision(binding, [{ ...reply }])).toThrow();
  });
  it('renders pinned source as escaped immutable text rather than editable current discussion', () => {
    const { reply } = fixture();
    const html = renderToStaticMarkup(<PinnedDiscussionSource message={reply} revision={1} />);
    expect(html).toContain('Source message v1'); expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('immutable message revision'); expect(html).not.toContain('<textarea'); expect(html).not.toContain('<script>');
  });
  it('labels the real human or agent author while preserving current-message edit ownership', () => {
    const { reply } = fixture();
    const human = renderToStaticMarkup(<MessageBody message={reply} author={actor} actor={actor} refresh={async () => undefined} onNotice={() => undefined} showKind />);
    expect(human).toContain('Human'); expect(human).toContain('Edit message by Alex');
    const agent = { ...actor, id: 'agent', kind: 'agent' as const, name: 'Atlas' };
    const robot = renderToStaticMarkup(<MessageBody message={{ ...reply, author: { id: agent.id, kind: agent.kind } }} author={agent} actor={actor} refresh={async () => undefined} onNotice={() => undefined} showKind />);
    expect(robot).toContain('Agent'); expect(robot).toContain('Atlas'); expect(robot).not.toContain('Edit message');
  });
  it('keeps the public reply controls and uses the command’s 20,000 character ceiling', () => {
    const { channel, root } = fixture();
    const html = renderToStaticMarkup(<Composer channel={channel} members={[actor]} threadId={root.id} onSent={async () => undefined} compact />);
    expect(MESSAGE_COMMAND_LIMIT).toBe(20_000); expect(html).toContain('maxLength="20000"');
    expect(html).toContain('Write a reply'); expect(html).toContain('Send message'); expect(html).toContain('Mention a person or agent');
    expect(html).not.toContain('Run agent');
  });
});
