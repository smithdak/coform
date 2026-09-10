import type {
  ActorRef, ArtifactVersion, Budget, Decision, Evidence, ExecutionGrant,
  Membership, RunnerLease, Scope, SharedDocument, ToolInvocation, WorkItem,
} from '@coform/contracts';
import { requirementFixture } from '../src/requirements-fixture.js';
import { createBusinessBinding } from '../src/requirements.js';

export const now = '2026-09-09T12:00:00.000Z';
export const later = '2026-09-09T12:01:00.000Z';
export const scope: Scope = {
  organizationId: 'org-1', workspaceId: 'workspace-1', clientId: 'client-1',
  clientSpaceId: 'space-1', engagementId: 'engagement-1',
};
export const human: ActorRef = { id: 'human-1', kind: 'human' };
export const agent: ActorRef = { id: 'agent-1', kind: 'agent' };
export const verifier: ActorRef = { id: 'verifier-1', kind: 'human' };
export const digest = 'a'.repeat(64);
export const membership: Membership = {
  id: 'membership-1', actorId: human.id, scope, role: 'admin',
  channelIds: ['channel-1'], revision: 1,
};
export const requirements = [await requirementFixture({ scope, author: human, audience: [human.id, agent.id, verifier.id], createdAt: now })];
export const work: WorkItem = {
  id: 'work-1', scope, revision: 1, title: 'Deliver accessible campaign page',
  objective: 'Launch the campaign page with keyboard navigation and an accepted design',
  status: 'verifying', customerAcceptance: 'pending', accountableOwner: human,
  assignee: agent, contributors: [], dependencyIds: [],
  acceptanceRequirementVersions: ['keyboard-navigation@1'], planRevision: 1,
  policyVersion: 'review@1', createdAt: now, updatedAt: now,
  businessBinding: createBusinessBinding({ scope, planRevision: 1, policyVersion: 'review@1' }, requirements),
  inputArtifactIds: requirements.flatMap((record) => [record.artifact.id, record.sourceArtifact.id]),
  artifactVersionId: 'artifact-1',
  origin: { channelId: 'channel-1', threadId: 'thread-1', messageId: 'message-1', messageRevision: 1 },
};
export const artifact: ArtifactVersion = {
  id: 'artifact-1', scope, workItemId: work.id, revision: 1, sourceRevision: 1,
  digest, mediaType: 'text/html', body: '<button>Start</button>',
  createdBy: agent, createdAt: now, audience: [human.id, agent.id, verifier.id], durable: true,
  contributors: [agent], attributionComplete: true,
};
export const evidence: Evidence = {
  id: 'evidence-1', scope, workItemId: work.id, artifactVersionId: artifact.id,
  artifactDigest: artifact.digest, requirementVersion: 'keyboard-navigation@1',
  purpose: 'business-acceptance', requirementDigest: requirements[0]!.version.digest, acceptanceId: requirements[0]!.acceptance.id,
  environment: 'preview', evaluatorVersion: 'human-review@1', createdBy: verifier,
  result: 'passed', summary: 'Keyboard focus reaches and activates the campaign call to action.', createdAt: now,
};
export const decision: Decision = {
  id: 'decision-1', scope, workItemId: work.id, workRevision: work.revision,
  artifactDigest: artifact.digest, requirementVersions: [...work.acceptanceRequirementVersions],
  planRevision: 1, policyVersion: 'review@1', evidenceIds: [evidence.id], actor: human,
  outcome: 'accepted', reason: 'The preview satisfies the accepted brief.', createdAt: now,
};
export const grant: ExecutionGrant = {
  id: 'grant-1', scope, actor: agent, issuedBy: human, operations: ['document.patch'],
  targetIds: ['document-1'], environments: ['development'], maxCostMinor: 100,
  maxRuntimeSeconds: 60, expiresAt: '2026-09-09T13:00:00.000Z',
  revocationGeneration: 1, delegationDepth: 0, maxDelegationDepth: 2,
};
export const invocation: ToolInvocation = {
  scope, actor: agent, operation: 'document.patch', targetId: 'document-1',
  environment: 'development', grantGeneration: 1, estimatedCostMinor: 20, estimatedRuntimeSeconds: 10,
};
export const lease: RunnerLease = {
  runId: 'run-1', workItemId: work.id, runnerId: 'runner-1', scope, holder: agent,
  fencingGeneration: 5, expiresAt: '2026-09-09T13:00:00.000Z', status: 'active',
};
export const budget: Budget = {
  id: 'budget-1', scope, currency: 'USD', limitMinor: 100, reservedMinor: 0,
  revision: 1, accountingStartedAt: now, historicalUsage: 'none',
  observedMinor: 0, unknownUsage: false, runtimeLimitSeconds: 120,
  reservedRuntimeSeconds: 0, concurrencyLimit: 2, activeReservations: 0,
  consumedRuntimeSeconds: 0, generationLimit: 20, reservedGenerations: 0, consumedGenerations: 0,
};
export const document: SharedDocument = {
  id: 'document-1', scope, title: 'Campaign brief', revision: 1,
  content: 'Launch the page.', durableRevision: 1, updatedAt: now, updatedBy: human,
  attributionComplete: true,
};
