import { getEntity, putEntity, type Database } from '@coform/persistence';
import type { Actor, ActorRef, Channel, Membership, MessageRevision, Scope, SharedDocument, WorkItem } from '@coform/contracts';

export const northstarScope: Scope = {
  organizationId: 'org-coform', workspaceId: 'workspace-studio', clientId: 'client-northstar',
  clientSpaceId: 'space-northstar', engagementId: 'eng-northstar',
};
export const cedarScope: Scope = {
  ...northstarScope, clientId: 'client-cedar', clientSpaceId: 'space-cedar', engagementId: 'eng-cedar',
};
export const alex: ActorRef = { id: 'human-alex', kind: 'human' };
export const jordan: ActorRef = { id: 'human-jordan', kind: 'human' };
export const analyst: ActorRef = { id: 'agent-analyst', kind: 'agent' };

/** Explicit sample data for a private installation, never a substitute for live delivery evidence. */
export async function seed(database: Database): Promise<void> {
  await database.transaction(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(782814)');
    if (await getEntity(sql, 'installation', 'sample-v1')) return;
    const now = new Date().toISOString();
    const actors: Actor[] = [
      { ...alex, name: 'Alex Morgan', role: 'Delivery lead', availability: 'offline' },
      { ...jordan, name: 'Jordan Lee', role: 'Designer & reviewer', availability: 'offline' },
      { ...analyst, name: 'Atlas', role: 'Analysis agent', availability: 'idle' },
      { id: 'human-morgan', kind: 'human', name: 'Morgan Chen', role: 'Client lead', availability: 'offline' },
      { id: 'service-worker', kind: 'service', name: 'Delivery worker', role: 'Workflow service', availability: 'idle' },
    ];
    for (const actor of actors) await putEntity(sql, 'actor', actor);
    const engagements = [
      { id: northstarScope.engagementId, scope: northstarScope, name: 'Campaign workspace', clientName: 'Northstar', description: 'A sample engagement for planning a clearer campaign publishing experience.' },
      { id: cedarScope.engagementId, scope: cedarScope, name: 'Cedar discovery', clientName: 'Cedar', description: 'A separate client space used to verify access isolation.' },
    ];
    for (const engagement of engagements) await putEntity(sql, 'engagement', engagement);
    const channels: Channel[] = [
      { id: 'channel-general', scope: northstarScope, name: 'general', description: 'Updates and shared decisions', visibility: 'internal', memberIds: [alex.id, jordan.id, analyst.id], createdAt: now },
      { id: 'channel-discovery', scope: northstarScope, name: 'discovery', description: 'Requirements, questions, and assumptions', visibility: 'internal', memberIds: [alex.id, jordan.id, analyst.id], createdAt: now },
      { id: 'channel-design', scope: northstarScope, name: 'design', description: 'Design explorations and review', visibility: 'internal', memberIds: [alex.id, jordan.id, analyst.id], createdAt: now },
      { id: 'channel-engineering', scope: northstarScope, name: 'engineering', description: 'Implementation and verification', visibility: 'internal', memberIds: [alex.id, jordan.id, analyst.id], createdAt: now },
      { id: 'channel-releases', scope: northstarScope, name: 'releases', description: 'Release readiness and evidence', visibility: 'internal', memberIds: [alex.id, jordan.id, analyst.id], createdAt: now },
      { id: 'channel-cedar', scope: cedarScope, name: 'general', description: 'Cedar project discussion', visibility: 'client', memberIds: ['human-morgan'], createdAt: now },
    ];
    for (const channel of channels) await putEntity(sql, 'channel', channel);
    const memberships: Membership[] = [
      { id: 'membership-alex', actorId: alex.id, scope: northstarScope, role: 'admin', channelIds: channels.filter((c) => c.scope.engagementId === northstarScope.engagementId).map((c) => c.id), revision: 1 },
      { id: 'membership-jordan', actorId: jordan.id, scope: northstarScope, role: 'member', channelIds: channels.filter((c) => c.scope.engagementId === northstarScope.engagementId).map((c) => c.id), revision: 1 },
      { id: 'membership-atlas', actorId: analyst.id, scope: northstarScope, role: 'agent', channelIds: channels.filter((c) => c.scope.engagementId === northstarScope.engagementId).map((c) => c.id), revision: 1 },
      { id: 'membership-morgan', actorId: 'human-morgan', scope: cedarScope, role: 'admin', channelIds: ['channel-cedar'], revision: 1 },
    ];
    for (const membership of memberships) await putEntity(sql, 'membership', membership);
    const messages: MessageRevision[] = [
      { id: 'message-welcome', scope: northstarScope, channelId: 'channel-general', threadId: 'message-welcome', revision: 1, author: alex, body: 'Welcome to the campaign workspace. Let’s keep our brief, delivery work, and review decisions connected here.', mentions: [], createdAt: now, causalDepth: 0 },
      { id: 'message-brief', scope: northstarScope, channelId: 'channel-discovery', threadId: 'message-brief', revision: 1, author: alex, body: 'Map the campaign publishing workflow and capture the approval steps, open questions, and acceptance criteria before implementation.', mentions: [analyst.id], createdAt: now, causalDepth: 0 },
      { id: 'message-response', scope: northstarScope, channelId: 'channel-general', threadId: 'message-response', revision: 1, author: jordan, body: 'I’ll help review the requirements and explore the publishing experience. The board is ready for us to assign work.', mentions: [], createdAt: now, causalDepth: 0 },
    ];
    for (const message of messages) {
      await putEntity(sql, 'message', message);
      await putEntity(sql, 'message-revision', { ...message, id: `${message.id}:1`, messageId: message.id }, true);
    }
    const work: WorkItem[] = [
      { id: 'work-discovery', scope: northstarScope, revision: 1, title: 'Map the campaign publishing workflow', objective: 'Document the current steps, people, approval points, and unanswered questions. This sample work has not been executed.', status: 'proposed', customerAcceptance: 'pending', accountableOwner: alex, assignee: analyst, contributors: [jordan], dependencyIds: [], acceptanceRequirementVersions: ['acceptance-v1'], planRevision: 1, policyVersion: 'private-v1', origin: { channelId: 'channel-discovery', threadId: 'message-brief', messageId: 'message-brief', messageRevision: 1 }, createdAt: now, updatedAt: now },
      { id: 'work-design', scope: northstarScope, revision: 1, title: 'Explore the campaign review experience', objective: 'Develop a review direction once publishing requirements are accepted.', status: 'proposed', customerAcceptance: 'pending', accountableOwner: alex, assignee: jordan, contributors: [], dependencyIds: ['work-discovery'], acceptanceRequirementVersions: ['acceptance-v1'], planRevision: 1, policyVersion: 'private-v1', createdAt: now, updatedAt: now },
    ];
    for (const item of work) await putEntity(sql, 'work', item);
    const document: SharedDocument = {
      id: 'document-brief', scope: northstarScope, title: 'Campaign publishing brief', revision: 1, durableRevision: 1,
      content: '<h1>Campaign publishing brief</h1><p>This is a sample starting brief. Replace these assumptions with evidence from your client.</p><h2>Objective</h2><p>Make it easier for the team to prepare, review, and publish a campaign with a clear record of approval.</p><h2>Questions to resolve</h2><ul><li>Who owns content review and final approval?</li><li>Which systems publish the campaign today?</li><li>What evidence is required before release?</li></ul>',
      updatedAt: now, updatedBy: alex, contributors: [alex], attributionComplete: true,
    };
    await putEntity(sql, 'document', document);
    await putEntity(sql, 'installation', { id: 'sample-v1' });
  });
}
