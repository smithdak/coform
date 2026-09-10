import {
  ArtifactVersionSchema, ContextBundleSchema, ContextManifestSchema, EngineeringAttemptSchema,
  EngineeringBrokerActionSchema, EngineeringBrokerRequestSchema, EngineeringSpecSchema,
  RuntimeConformanceSchema, RuntimeRegistrationSchema, WorkspaceCheckpointSchema,
  engineeringCheckpointPayload, engineeringManifestPayload, engineeringSpecPayload, runtimeConformanceCheckIds,
  type EngineeringBrokerAction, type EngineeringFile, type WorkspaceCheckpoint,
} from '@coform/contracts';
import { dispatchBudget, reserveBudget, engineeringDigest, engineeringFileManifest, type EngineeringEligibilityInput } from '../src/index.js';
import { agent, budget, human, membership, now as fixtureNow, requirements as baselineRequirements, scope, work as baselineWork } from '../test/fixtures.js';
import { requirementFixture } from './requirements-fixture.js';
import { createBusinessBinding } from './requirements.js';

/** Explicit deterministic protocol fixture; never certifies a native account. */
export async function engineeringFixture(now = fixtureNow) {
  const requirements = await Promise.all(baselineRequirements.map((record) => requirementFixture({
    scope, author: human, audience: record.artifact.audience, createdAt: now,
    id: record.version.id, requirementId: record.version.requirementId, condition: record.version.condition, sourceBody: record.sourceArtifact.body,
  })));
  const work = { ...baselineWork, createdAt: now, updatedAt: now, businessBinding: createBusinessBinding(baselineWork, requirements) };
  const expiresAt = new Date(Date.parse(now) + 3_600_000).toISOString();
  const capabilities = { structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint' as const, toolAuthorization: 'pre-execution' as const, usage: 'unavailable' as const, isolationProfiles: ['brokered-files@1'] };
  const runtime = RuntimeRegistrationSchema.parse({ id: 'runtime-fixture', scope, revision: 1, adapterId: 'deterministic-files', adapterVersion: 'fixture@1', mode: 'fixture', enabled: true, capabilities, conformanceId: 'conformance-fixture', profileVersion: 'brokered-files@1' });
  const evidenceBody = JSON.stringify({ runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'fixture', evidenceKind: 'fixture-protocol', profileVersion: runtime.profileVersion, executionSource: 'deterministic-fixture', checks: runtimeConformanceCheckIds.map((id) => ({ id, result: 'passed' })) });
  const conformanceEvidence = [ArtifactVersionSchema.parse({ id: 'conformance-evidence', scope, revision: 1, sourceRevision: 1, digest: await engineeringDigest(evidenceBody), mediaType: 'text/plain', body: evidenceBody, createdBy: human, createdAt: now, audience: [human.id], durable: true })];
  const conformance = RuntimeConformanceSchema.parse({ id: runtime.conformanceId, scope, runtimeId: runtime.id, adapterVersion: runtime.adapterVersion, mode: 'fixture', evidenceKind: 'fixture-protocol', profileVersion: runtime.profileVersion, testedCapabilities: capabilities, checks: runtimeConformanceCheckIds.map((id) => ({ id, result: 'passed' })), evidenceArtifactIds: conformanceEvidence.map((artifact) => artifact.id), observedAt: now, expiresAt, recordedBy: human });
  const currentWork = { ...work, status: 'running' as const, executionKind: 'engineering' as const, origin: undefined };
  const held = reserveBudget(budget, { id: 'engineering-reservation', workItemId: work.id, executionKind: 'engineering', executionId: 'engineering-run', attemptId: 'engineering-attempt', fencingGeneration: 3, runtimeSeconds: 60, costMinor: 0, moneyApplies: false, now });
  const running = dispatchBudget(held.budget, held.reservation, { workerId: 'engineering-worker', fencingGeneration: 3, now });
  const grant = { id: 'engineering-grant', scope, actor: agent, issuedBy: human, operations: ['repository.readFiles', 'workspace.applyChanges', 'workspace.checkpoint'], targetIds: ['repository-1', 'workspace-attempt'], environments: ['development'], maxCostMinor: 100, maxRuntimeSeconds: 60, expiresAt, revocationGeneration: 2, delegationDepth: 0, maxDelegationDepth: 0 };
  const requiredArtifacts = requirements.flatMap((record) => [record.artifact, record.sourceArtifact]);
  const contextManifest = ContextManifestSchema.parse({ id: 'engineering-context', scope, runId: held.reservation.executionId, workItemId: work.id, workRevision: work.revision, actor: agent, issuedBy: human, objective: work.objective, sources: requiredArtifacts.map((artifact) => ({ kind: 'artifact', id: artifact.id, revision: artifact.revision, digest: artifact.digest, mediaType: artifact.mediaType, body: artifact.body })), omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: now });
  const contextBundle = ContextBundleSchema.parse({ ...contextManifest, digest: await engineeringDigest(JSON.stringify(contextManifest)) });
  const pathPolicy = { version: 'fixture-paths@1', allowedPaths: ['build.mjs', 'src/client.js', 'src/site.css', 'src/new.js'], protectedPaths: ['verification', 'operator'] };
  const repository = { id: 'repository-1', scope, revision: 1, baseCommit: 'a'.repeat(40), pathPolicy };
  let spec = EngineeringSpecSchema.parse({ id: 'engineering-spec', scope, work: { id: work.id, revision: work.revision, scope, accountableOwner: human, assignee: agent, objective: work.objective, capabilityVersion: 'brokered-files@1', inputArtifactDigests: requiredArtifacts.map((artifact) => artifact.digest), dependencyIds: [], acceptanceRequirementVersions: work.acceptanceRequirementVersions, businessBinding: work.businessBinding, planRevision: work.planRevision, policyVersion: work.policyVersion, executionGrantId: grant.id, budgetReservationId: held.reservation.id }, contextBundleId: contextBundle.id, contextBundleDigest: contextBundle.digest, repositoryId: repository.id, repositoryRevision: repository.revision, baseCommit: repository.baseCommit, pathPolicy, runtimeId: runtime.id, runtimeRevision: runtime.revision, requiredCapabilities: capabilities, outputAudience: [human.id, agent.id], digest: '0'.repeat(64) });
  spec = { ...spec, digest: await engineeringDigest(engineeringSpecPayload(spec)) };
  const attempt = EngineeringAttemptSchema.parse({ id: 'engineering-run', scope, specId: spec.id, specDigest: spec.digest, workItemId: work.id, workRevision: work.revision, runId: held.reservation.executionId, attemptId: held.reservation.attemptId, actor: agent, runtimeId: runtime.id, runtimeRevision: runtime.revision, adapterVersion: runtime.adapterVersion, mode: runtime.mode, conformanceId: conformance.id, repositoryId: repository.id, repositoryRevision: repository.revision, baseCommit: repository.baseCommit, contextBundleId: contextBundle.id, contextBundleDigest: contextBundle.digest, budgetReservationId: held.reservation.id, grantId: grant.id, grantGeneration: grant.revocationGeneration, workspaceId: 'workspace-attempt', workerId: 'engineering-worker', fencingGeneration: 3, deadlineAt: running.reservation.deadlineAt, status: 'dispatched' });
  const eligibility: EngineeringEligibilityInput = { spec, currentWork, acceptedRequirements: requirements, runtime, conformance, conformanceEvidence, contextBundle, repository, memberships: [membership, { ...membership, id: 'agent-member', actorId: agent.id, role: 'agent' }], dependencies: [], sources: requiredArtifacts.map((artifact) => ({ kind: 'artifact', id: artifact.id, revision: artifact.revision, digest: artifact.digest, scope, audience: artifact.audience })), budget: running.budget, reservation: running.reservation, grant, now };
  const files: EngineeringFile[] = [{ path: 'build.mjs', kind: 'regular', body: 'console.log("build fixture");' }, { path: 'src/client.js', kind: 'regular', body: 'export const label = "Old";' }];
  return { ...eligibility, attempt, files };
}
export type EngineeringFixture = Awaited<ReturnType<typeof engineeringFixture>>;

export async function engineeringRequest(fixture: EngineeringFixture, action: EngineeringBrokerAction) {
  const { id: _id, status: _status, sessionRef: _session, checkpointId: _checkpointId, checkpointDigest: _checkpointDigest, ...binding } = fixture.attempt;
  const parsed = EngineeringBrokerActionSchema.parse(action);
  return { ...fixture, action: parsed, request: EngineeringBrokerRequestSchema.parse({ id: 'operation-1', ...binding, operation: parsed.operation, expectedCheckpointDigest: fixture.attempt.checkpointDigest ?? null, bodyDigest: await engineeringDigest(JSON.stringify(parsed)) }) };
}

export async function engineeringCheckpoint(fixture: EngineeringFixture, files = fixture.files, previous?: WorkspaceCheckpoint) {
  const { now, currentWork: work } = fixture;
  const manifest = await engineeringFileManifest(files);
  const body = 'Deterministic source patch fixture';
  const patchArtifact = ArtifactVersionSchema.parse({ id: 'engineering-patch', scope, workItemId: work.id, revision: work.revision, sourceRevision: work.revision, contextBundleId: fixture.contextBundle.id, prerequisiteBinding: fixture.spec.work.prerequisiteBinding, digest: await engineeringDigest(body), body, mediaType: 'application/vnd.coform.engineering-patch+json', createdBy: agent, contributors: [human, agent], attributionComplete: true, createdAt: now, audience: fixture.spec.outputAudience, durable: true });
  const { id: _id, status: _status, sessionRef: _session, checkpointId: _checkpointId, checkpointDigest: _checkpointDigest, ...binding } = fixture.attempt;
  let checkpoint = WorkspaceCheckpointSchema.parse({ id: 'checkpoint-1', ...binding, previousDigest: previous?.digest ?? null, files: manifest, sourceDigest: await engineeringDigest(engineeringManifestPayload(manifest)), patchArtifactId: patchArtifact.id, patchDigest: patchArtifact.digest, contributors: patchArtifact.contributors, audience: patchArtifact.audience, durable: true, createdBy: agent, createdAt: now, digest: '0'.repeat(64) });
  checkpoint = { ...checkpoint, digest: await engineeringDigest(engineeringCheckpointPayload(checkpoint)) };
  return { spec: fixture.spec, attempt: fixture.attempt, checkpoint, patchArtifact, files, ...(previous ? { previous } : {}) };
}
