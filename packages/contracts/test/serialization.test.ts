import { describe, expect, it } from 'vitest';
import { ActorSchema, ArtifactVersionSchema, MessageRevisionSchema, SharedDocumentSchema, StartRunSchema, WorkItemSchema } from '../src/index.js';

const scope = {
  organizationId: 'org-1', workspaceId: 'workspace-1', clientId: 'client-1',
  clientSpaceId: 'space-1', engagementId: 'engagement-1',
};
const human = { id: 'human-1', kind: 'human' as const };
const agent = { id: 'agent-1', kind: 'agent' as const };
const now = '2026-09-09T12:00:00.000Z';

describe('runtime trust boundaries', () => {
  it('retains explicit agent identity through JSON serialization', () => {
    const actor = ActorSchema.parse({ ...agent, name: 'Analyst', role: 'Business analysis', availability: 'waiting' });
    expect(ActorSchema.parse(JSON.parse(JSON.stringify(actor)))).toEqual(actor);
  });

  it('rejects unknown privileged fields, fake actor kinds, and non-UTC timestamps', () => {
    expect(ActorSchema.safeParse({ ...agent, name: 'Analyst', role: 'Analysis', availability: 'idle', isAdmin: true }).success).toBe(false);
    expect(ActorSchema.safeParse({ id: 'fake', kind: 'administrator', name: 'Admin', role: 'Admin', availability: 'idle' }).success).toBe(false);
    expect(MessageRevisionSchema.safeParse({
      id: 'message-1', scope, channelId: 'channel-1', threadId: 'thread-1', revision: 1,
      author: human, body: 'Prepare the campaign brief.', mentions: [agent.id],
      createdAt: '2026-09-09T07:00:00-05:00', causalDepth: 0,
    }).success).toBe(false);
  });

  it('requires a valid content digest and a durable immutable snapshot', () => {
    const base = {
      id: 'artifact-1', scope, documentId: 'document-1', revision: 1,
      digest: 'a'.repeat(64), mediaType: 'text/markdown', body: '# Brief',
      createdBy: human, createdAt: now, audience: [human.id], sourceRevision: 1, durable: true,
    };
    expect(ArtifactVersionSchema.parse(JSON.parse(JSON.stringify(base)))).toEqual(base);
    expect(ArtifactVersionSchema.safeParse({ ...base, digest: 'placeholder' }).success).toBe(false);
    expect(ArtifactVersionSchema.safeParse({ ...base, durable: false }).success).toBe(false);
  });

  it('keeps save confirmation behind or equal to the mutable draft frontier', () => {
    expect(SharedDocumentSchema.safeParse({
      id: 'document-1', scope, title: 'Brief', revision: 1, content: '# Brief',
      durableRevision: 2, updatedAt: now, updatedBy: human,
    }).success).toBe(false);
  });

  it('round-trips all attributed coauthors on drafts and immutable versions', () => {
    const draft = SharedDocumentSchema.parse({
      id: 'document-coauthored', scope, title: 'Shared brief', revision: 2, content: '# Revised brief',
      durableRevision: 2, updatedAt: now, updatedBy: human, contributors: [agent, human],
    });
    const version = ArtifactVersionSchema.parse({
      id: 'version-coauthored', scope, documentId: draft.id, revision: 2, sourceRevision: 2,
      digest: 'a'.repeat(64), mediaType: 'text/markdown', body: draft.content, createdBy: human,
      contributors: draft.contributors, createdAt: now, audience: [human.id, agent.id], durable: true,
    });
    expect(SharedDocumentSchema.parse(JSON.parse(JSON.stringify(draft))).contributors).toEqual([agent, human]);
    expect(ArtifactVersionSchema.parse(JSON.parse(JSON.stringify(version))).contributors).toEqual([agent, human]);
    expect(ArtifactVersionSchema.safeParse({ ...version, contributors: [{ id: 'spoofed', kind: 'admin' }] }).success).toBe(false);
  });

  it('round-trips an execution with a pinned conversation revision and bounded authority', () => {
    const run = {
      scope, runId: 'run-1', attemptId: 'attempt-1', idempotencyKey: 'run-work-1', fencingGeneration: 3,
      workspaceRef: 'workspaces/run-1', contextBundleDigest: 'b'.repeat(64),
      work: {
        id: 'work-1', revision: 1, scope, accountableOwner: human, assignee: agent,
        origin: { channelId: 'channel-1', threadId: 'thread-1', messageId: 'message-1', messageRevision: 2 },
        objective: 'Prepare accepted requirements', capabilityVersion: 'analysis@1', inputArtifactDigests: [],
        dependencyIds: [], acceptanceRequirementVersions: ['requirements@1'], planRevision: 1,
        policyVersion: 'prepare@1', executionGrantId: 'grant-1', budgetReservationId: 'reservation-1',
      },
    };
    expect(StartRunSchema.parse(JSON.parse(JSON.stringify(run)))).toEqual(run);
    expect(StartRunSchema.safeParse({ ...run, fencingGeneration: 0 }).success).toBe(false);
  });

  it('keeps customer acceptance separate from execution state', () => {
    const parsed = WorkItemSchema.parse({
      id: 'work-1', scope, title: 'Review design', objective: 'Choose an accessible direction', revision: 1,
      status: 'verifying', customerAcceptance: 'pending', accountableOwner: human, assignee: agent,
      contributors: [], dependencyIds: [], acceptanceRequirementVersions: ['design@1'], planRevision: 1,
      policyVersion: 'design-review@1', createdAt: now, updatedAt: now,
    });
    expect(parsed.customerAcceptance).toBe('pending');
  });
});
