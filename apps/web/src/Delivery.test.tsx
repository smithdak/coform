import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { browserProfileDigest, browserRequirementVersions, DeliveryJobSchema, EnvironmentRegistrationSchema, issueTrackerProfile, type DeliveryJob } from '@coform/delivery';
import { EngineeringJobSchema, WorkItemSchema } from '@coform/contracts';
import { buildNextStep, deliveryStatus, engineeringBuildCandidateIsCurrent, engineeringSourceDescription, hasIntegrationReceipt, IntegrationReceipt, isIntegrationOperation, releaseCandidateState, releaseOperationState, releaseReconciliationState, requiredDeliveryWorkRevision, VerificationScope, type DeliverySnapshot } from './Delivery';
import type { EngagementData } from './api';

const scope = { organizationId: 'org-fixture', workspaceId: 'workspace-fixture', clientId: 'client-fixture', clientSpaceId: 'space-fixture', engagementId: 'eng-fixture' };
const digest = 'a'.repeat(64);
const baseCommit = 'b'.repeat(40);
const candidateCommit = 'c'.repeat(40);
const files = [{ path: 'index.html', digest, byteLength: 1 }];
const businessBinding = { schemaVersion: 1 as const, requirements: [{ requirementId: 'condition-fixture', versionId: 'business-outcome@1', artifactVersionId: 'condition-artifact-fixture', digest, acceptanceId: 'condition-acceptance-fixture' }], planRevision: 3, policyVersion: 'business-policy@1' };
function fixture(): DeliveryJob {
  const engineeringCandidate = {
    id: 'candidate-receipt-fixture', scope, specId: 'spec-fixture', specDigest: digest, workItemId: 'work-fixture', workRevision: 2,
    runId: 'engineering-job-fixture', attemptId: 'engineering-attempt-fixture', actor: { id: 'agent-fixture', kind: 'agent' },
    runtimeId: 'runtime-fixture', runtimeRevision: 1, adapterVersion: 'fixture@1', mode: 'fixture', conformanceId: 'conformance-fixture',
    repositoryId: 'repository-fixture', repositoryRevision: 1, baseCommit, contextBundleId: 'context-fixture', contextBundleDigest: digest,
    budgetReservationId: 'reservation-fixture', grantId: 'grant-fixture', grantGeneration: 1, workspaceId: 'source-workspace-fixture',
    workerId: 'worker-fixture', fencingGeneration: 1, deadlineAt: '2026-09-09T12:02:00.000Z', operationId: 'publication-fixture',
    checkpointId: 'checkpoint-fixture', checkpointDigest: digest, candidateCommit, candidateRefId: 'private-ref-fixture',
    sourceDigest: digest, files, contributors: [{ id: 'agent-fixture', kind: 'agent' }], audience: ['human-fixture'], status: 'confirmed',
    createdBy: { id: 'service-fixture', kind: 'service' }, observedAt: '2026-09-09T12:00:00.000Z',
  };
  return DeliveryJobSchema.parse({
    id: 'integration-job-fixture', scope, revision: 1, kind: 'integrate', status: 'succeeded', summary: 'Explicit display fixture.',
    workItemId: 'work-fixture', workRevision: 3, requestedBy: { id: 'human-fixture', kind: 'human' }, repositoryId: 'repository-fixture', repositoryRevision: 1,
    environmentId: 'environment-fixture', environmentRevision: 1, verificationProfileDigest: digest, requirementVersions: ['served-files@1'], planRevision: 1,
    policyVersion: 'policy@1', businessBinding, requirementsArtifactId: 'requirements-fixture', requirementsDigest: digest, baseCommit, candidateCommit,
    grantId: 'integration-grant-fixture', fencingGeneration: 1, createdAt: '2026-09-09T12:00:00.000Z', updatedAt: '2026-09-09T12:00:00.000Z',
    engineeringCandidate, candidate: { id: 'snapshot-fixture', scope, repositoryId: 'repository-fixture', baseCommit, candidateCommit, sourceDigest: digest, files, snapshotRef: 'snapshot-fixture' },
    output: { record: { id: 'build-fixture', scope, candidateId: 'snapshot-fixture', sourceDigest: digest, profileVersion: 'offline-node-build@1', imageDigest: digest, artifactDigest: digest, files, exitCode: 0, logDigest: digest }, files: [{ path: 'index.html', body: 'x' }], log: 'Display fixture only' },
    verification: { id: 'verification-fixture', scope, buildId: 'build-fixture', candidateId: 'snapshot-fixture', artifactDigest: digest, sourceDigest: digest, profileVersion: 'static-campaign-verifier@1', profileDigest: digest, verifier: { id: 'verifier-fixture', kind: 'service' }, checks: [{ requirementVersion: 'served-files@1', result: 'passed' }], logDigest: digest },
    operationId: 'integration-operation-fixture', integrationReceipt: { id: 'integration-receipt-fixture', operationId: 'integration-operation-fixture', scope, repositoryId: 'repository-fixture', repositoryRevision: 1, baseCommit, candidateCommit, candidateReceiptId: engineeringCandidate.id, checkpointDigest: digest, sourceDigest: digest, authorizationId: 'human-authorization-fixture', buildId: 'build-fixture', verificationId: 'verification-fixture', artifactDigest: digest, status: 'confirmed', observedAt: '2026-09-09T12:01:00.000Z' },
  });
}

// These records test UI claims only; real Git/Docker effects are verified separately.
it('describes engineering provenance from the retained receipt mode without guessing model execution', () => {
  const candidate = fixture().engineeringCandidate!;
  expect(engineeringSourceDescription(candidate)).toContain('deterministic engineering fixture');
  expect(engineeringSourceDescription({ ...candidate, mode: 'provider' })).toContain('provider-backed run');
  expect(engineeringSourceDescription({ ...candidate, mode: 'provider' })).not.toContain('No model call');
  expect(engineeringSourceDescription({ ...candidate, mode: 'native' })).not.toMatch(/fixture|provider-backed|model call/);
  expect(engineeringSourceDescription(undefined)).not.toMatch(/fixture|provider-backed|model call/);
});

it('shows independently configured browser scenarios and their limits separately from static fixture checks', () => {
  const profile = issueTrackerProfile('verifier-fixture');
  const environment = EnvironmentRegistrationSchema.parse({ id: 'environment-fixture', name: 'Browser application staging', scope, revision: 1, requirementVersions: browserRequirementVersions(profile), planRevision: 1, policyVersion: 'issue-tracker@1', verificationProfileDigest: browserProfileDigest(profile), verifierActorId: profile.verifierActorId, browserProfile: profile });
  const html = renderToStaticMarkup(<VerificationScope environment={environment} expanded />);
  expect(html).toContain('observed behavior for these scenarios');
  expect(html).toContain('Human review is still required');
  expect(html).toContain('browser-application-verifier@1');
  expect(html).toContain('issue-lifecycle@1'); expect(html).toContain('390 × 844');
  expect(html).toContain('Playwright 1.63.0'); expect(html).toContain('axe-core 4.14.0');
  expect(html).not.toContain('Required text:');
  const { browserProfile: _browser, ...common } = environment;
  const staticHtml = renderToStaticMarkup(<VerificationScope environment={{ ...common, requiredText: ['Fixture heading'], navigationPath: '/details.html' }} />);
  expect(staticHtml).toContain('static-campaign-verifier@1'); expect(staticHtml).toContain('Required text:');
  expect(staticHtml).not.toContain('observed behavior');
});

describe('separate development integration display', () => {
  it('offers reconciliation only for an original uncertain release without an active reconciliation', () => {
    const release = { ...fixture(), kind: 'release' as const, status: 'uncertain' as const, id: 'original-release' };
    const delivery = { jobs: [release], activeReleases: [] } as unknown as DeliverySnapshot;
    expect(releaseReconciliationState(release, delivery)).toEqual({ allowed: true, existing: undefined });
    for (const status of ['queued', 'running', 'dispatched', 'uncertain'] as const) {
      const reconciliation = { ...release, kind: 'reconcile' as const, id: 'original-inspection', sourceReleaseJobId: release.id, status };
      expect(releaseReconciliationState(release, { ...delivery, jobs: [release, reconciliation] })).toEqual({ allowed: false, existing: reconciliation });
      expect(releaseReconciliationState(reconciliation, delivery).allowed).toBe(false);
    }
    const unresolved = { ...release, kind: 'reconcile' as const, sourceReleaseJobId: release.id };
    expect(releaseOperationState(unresolved, delivery)).toMatchObject({ action: 'wait', title: 'Reconciliation needs an operator' });
    for (const status of ['succeeded', 'cancelled', 'blocked'] as const) {
      expect(releaseReconciliationState({ ...release, status }, delivery).allowed).toBe(false);
      const resolved = { ...release, kind: 'reconcile' as const, id: 'old-inspection', sourceReleaseJobId: release.id, status };
      expect(releaseReconciliationState(release, { ...delivery, jobs: [release, resolved] }).allowed).toBe(true);
    }
  });

  it('keeps candidate readiness bound to current work, accepted conditions, target, exact evidence and prior release', () => {
    const build = { ...fixture(), id: 'build-job', kind: 'build' as const, resultWorkRevision: 3 };
    const ref = businessBinding.requirements[0]!;
    const work = { id: build.workItemId, revision: 3, businessBinding, planRevision: businessBinding.planRevision, policyVersion: businessBinding.policyVersion, acceptanceRequirementVersions: [ref.versionId] };
    const data = { workItems: [work], requirementVersions: [{ id: ref.versionId, requirementId: ref.requirementId, artifactVersionId: ref.artifactVersionId, digest: ref.digest, title: 'Fixture condition', revision: 1 }], requirementAcceptances: [{ id: ref.acceptanceId, requirementVersionId: ref.versionId, requirementDigest: ref.digest, outcome: 'accepted', actor: { kind: 'human' } }] } as unknown as EngagementData;
    const environment = { id: build.environmentId, revision: build.environmentRevision, verificationProfileDigest: digest };
    const delivery = { environments: [environment], jobs: [build], activeReleases: [] } as unknown as DeliverySnapshot;
    expect(releaseCandidateState(build, data, delivery)).toMatchObject({ kind: 'ready', ready: true });
    for (const changed of [{ revision: 4 }, { policyVersion: 'other' }, { acceptanceRequirementVersions: [] }, { businessBinding: { ...businessBinding, planRevision: 4 } }]) {
      expect(releaseCandidateState(build, { ...data, workItems: [{ ...data.workItems[0]!, ...changed }] }, delivery).ready).toBe(false);
    }
    expect(releaseCandidateState(build, { ...data, requirementAcceptances: [] }, delivery).ready).toBe(false);
    expect(releaseCandidateState(build, data, { ...delivery, environments: [{ ...delivery.environments[0]!, revision: 2 }] }).ready).toBe(false);
    expect(releaseCandidateState(build, data, { ...delivery, environments: [{ ...delivery.environments[0]!, verificationProfileDigest: 'd'.repeat(64) }] }).ready).toBe(false);
    expect(releaseCandidateState({ ...build, verification: { ...build.verification!, buildId: 'wrong-build' } }, data, delivery).ready).toBe(false);
    const missingIntegration = { ...build }; delete missingIntegration.integrationReceipt;
    expect(releaseCandidateState(missingIntegration, data, delivery)).toMatchObject({ kind: 'integration', ready: false });
    for (const status of ['queued', 'running', 'dispatched', 'uncertain', 'succeeded'] as const) {
      expect(releaseCandidateState(build, data, { ...delivery, jobs: [build, { ...build, id: 'release-job', kind: 'release', sourceBuildJobId: build.id, status }] })).toMatchObject({ kind: 'recorded', ready: false });
    }
  });

  it('offers staging inspection only for a confirmed active release and preserves unresolved or historical outcomes', () => {
    const base = { ...fixture(), kind: 'release' as const, id: 'release-job', operationId: 'promotion' };
    const receipt = { status: 'confirmed' as const } as NonNullable<DeliveryJob['receipt']>;
    const current = { activeReleases: [{ environmentId: base.environmentId, jobId: base.id, releaseId: base.operationId }] } as DeliverySnapshot;
    expect(releaseOperationState({ ...base, receipt }, current).action).toBe('preview');
    expect(releaseOperationState(base, current).action).toBe('review');
    expect(releaseOperationState({ ...base, receipt }, { ...current, activeReleases: [] }).action).toBe('history');
    expect(releaseOperationState({ ...base, receipt, status: 'uncertain' }, current).action).toBe('reconcile');
    expect(releaseOperationState({ ...base, status: 'running', leaseExpiresAt: '2000-01-01T00:00:00Z' }, current)).toMatchObject({ action: 'wait', confirmed: false });
    expect(releaseOperationState({ ...base, reconciliation: 'not-promoted' }, current).title).toBe('The target was not changed');
  });

  it('offers only the recorded next decision, never release from an incomplete build or mismatched integration receipt', () => {
    const build = { ...fixture(), kind: 'build' as const };
    expect(buildNextStep(build).action).toBe('release');
    const withoutIntegration = { ...build }; delete withoutIntegration.integrationReceipt;
    expect(buildNextStep(withoutIntegration).action).toBe('integrate');
    expect(buildNextStep({ ...build, integrationReceipt: { ...build.integrationReceipt!, candidateCommit: 'f'.repeat(40) } }).action).toBe('integrate');
    const incomplete = { ...build }; delete incomplete.verification;
    expect(buildNextStep(incomplete).action).toBe('inspect');
    expect(buildNextStep({ ...build, status: 'uncertain' }).action).toBe('wait');
    expect(buildNextStep({ ...build, status: 'blocked' }).action).toBe('review');
  });
  it('labels Git integration distinctly from staging and preserves pending customer acceptance', () => {
    const job = fixture();
    expect(deliveryStatus(job).label).toBe('Integration confirmed');
    const html = renderToStaticMarkup(<IntegrationReceipt job={job} />);
    expect(html).toContain(candidateCommit);
    expect(html).toContain('Staging release and customer acceptance remain separate decisions.');
    expect(html).not.toContain('Promotion receipt');
    expect(isIntegrationOperation(job)).toBe(true);
    expect(isIntegrationOperation({ ...job, kind: 'reconcile', sourceIntegrationJobId: job.id })).toBe(true);
  });

  it('does not claim integration without the receipt for the exact checkpoint, build, and evidence', () => {
    const original = fixture();
    const { integrationReceipt: _receipt, ...missing } = original;
    expect(hasIntegrationReceipt(missing)).toBe(false);
    expect(deliveryStatus(missing).label).toBe('Result incomplete');
    for (const changed of [{ checkpointDigest: 'd'.repeat(64) }, { buildId: 'other-build' }, { verificationId: 'other-evidence' }, { candidateCommit: baseCommit }]) {
      const job = { ...original, integrationReceipt: { ...original.integrationReceipt!, ...changed } };
      expect(hasIntegrationReceipt(job)).toBe(false);
      expect(renderToStaticMarkup(<IntegrationReceipt job={job} />)).toBe('');
    }
  });

  it('keeps nonintegration reconciliation separate from a successful ref update', () => {
    const { integrationReceipt: _receipt, ...original } = fixture();
    const job: DeliveryJob = { ...original, kind: 'reconcile', sourceIntegrationJobId: original.id, reconciliation: 'not-integrated' };
    expect(deliveryStatus(job).label).toBe('Not integrated');
    expect(deliveryStatus({ ...job, status: 'uncertain' }).label).toBe('Needs reconciliation');
    expect(renderToStaticMarkup(<IntegrationReceipt job={job} />)).toBe('');
    expect(deliveryStatus({ ...fixture(), status: 'dispatched' }).label).toBe('Integrating');
  });

  it('holds retry admission until the work projection catches up with recorded delivery revisions', () => {
    const blocked: DeliveryJob = { ...fixture(), kind: 'build', status: 'blocked', workRevision: 2, resultWorkRevision: 3 };
    const latest = requiredDeliveryWorkRevision(blocked.workItemId, [blocked, { ...blocked, workItemId: 'unrelated-work', workRevision: 90, resultWorkRevision: 91 }]);
    expect(latest).toBe(3);
    expect(1 < latest).toBe(true);
    expect(2 < latest).toBe(true);
    expect(3 < latest).toBe(false);
    const { resultWorkRevision: _resultRevision, ...admitted } = blocked;
    expect(requiredDeliveryWorkRevision(blocked.workItemId, [admitted])).toBe(2);
    expect(requiredDeliveryWorkRevision('new-work', [blocked])).toBe(0);
  });

  it('retains an engineering candidate only for the exact latest blocked build and unchanged target', () => {
    const source = fixture();
    const receipt = source.engineeringCandidate!;
    const engineering = EngineeringJobSchema.parse({ id: receipt.runId, scope, revision: 4, workItemId: source.workItemId, workRevision: 2,
      requestedBy: source.requestedBy, specId: receipt.specId, runtimeId: receipt.runtimeId, repositoryId: receipt.repositoryId,
      requirementsArtifactId: source.requirementsArtifactId, requirementsDigest: source.requirementsDigest, businessBinding, status: 'verifying', summary: 'Fixture candidate recorded',
      budgetReservationId: receipt.budgetReservationId, attemptId: receipt.attemptId, grantId: receipt.grantId, workspaceId: receipt.workspaceId,
      fencingGeneration: receipt.fencingGeneration, checkpointId: receipt.checkpointId, checkpointDigest: receipt.checkpointDigest,
      candidateOperationId: receipt.operationId, candidateOutcome: 'confirmed', candidateReceiptId: receipt.id, candidateCommit: receipt.candidateCommit,
      artifactVersionId: 'patch-fixture', resultWorkRevision: 3, createdAt: source.createdAt, updatedAt: source.updatedAt });
    const work = WorkItemSchema.parse({ id: source.workItemId, scope, revision: 5, title: 'Retry the same fixture build', objective: 'Use the retained immutable source',
      executionKind: 'engineering', status: 'blocked', customerAcceptance: 'pending', accountableOwner: source.requestedBy, assignee: receipt.actor,
      contributors: [receipt.actor], dependencyIds: [], acceptanceRequirementVersions: businessBinding.requirements.map((ref) => ref.versionId), planRevision: businessBinding.planRevision,
      policyVersion: businessBinding.policyVersion, businessBinding, inputArtifactIds: [source.requirementsArtifactId], artifactVersionId: engineering.artifactVersionId,
      createdAt: source.createdAt, updatedAt: source.updatedAt });
    const environment = EnvironmentRegistrationSchema.parse({ id: source.environmentId, name: 'Fixture target', scope, revision: source.environmentRevision,
      requirementVersions: source.requirementVersions, planRevision: source.planRevision, policyVersion: source.policyVersion,
      verificationProfileDigest: source.verificationProfileDigest, verifierActorId: 'verifier-fixture', requiredText: ['fixture'], navigationPath: '/details.html' });
    const previous: DeliveryJob = { ...source, id: 'blocked-build', kind: 'build', status: 'blocked', workRevision: 4, resultWorkRevision: 5,
      engineeringSourceJobId: engineering.id, engineeringPatchArtifactId: engineering.artifactVersionId };
    const delivery = { jobs: [previous], repositories: [{ id: source.repositoryId, name: 'Fixture repository', scope, revision: source.repositoryRevision, baseCommit }] };
    expect(engineeringBuildCandidateIsCurrent(engineering, work, delivery, environment)).toBe(true);
    expect(source.requirementVersions).not.toEqual(work.acceptanceRequirementVersions);
    expect(source.planRevision).not.toBe(work.planRevision);
    expect(source.policyVersion).not.toBe(work.policyVersion);
    for (const changed of [{ revision: 6 }, { artifactVersionId: 'other-patch' }, { inputArtifactIds: [] }, { policyVersion: 'changed-policy' }, { status: 'verifying' as const }]) {
      expect(engineeringBuildCandidateIsCurrent(engineering, { ...work, ...changed }, delivery, environment)).toBe(false);
    }
    for (const changed of [{ status: 'succeeded' as const }, { engineeringSourceJobId: 'other-source' }, { engineeringPatchArtifactId: 'other-patch' },
      { requirementsArtifactId: 'other-requirements' }, { requirementsDigest: 'd'.repeat(64) }, { candidateCommit: baseCommit }, { baseCommit: candidateCommit }]) {
      expect(engineeringBuildCandidateIsCurrent(engineering, work, { ...delivery, jobs: [{ ...previous, ...changed }] }, environment)).toBe(false);
    }
    expect(engineeringBuildCandidateIsCurrent(engineering, work, { ...delivery, jobs: [{ ...previous, businessBinding: { ...businessBinding, requirements: [{ ...businessBinding.requirements[0]!, acceptanceId: 'different-human-decision' }] } }] }, environment)).toBe(false);
    expect(engineeringBuildCandidateIsCurrent(engineering, work, delivery, { ...environment, id: 'another-environment' })).toBe(false);
    expect(engineeringBuildCandidateIsCurrent(engineering, work, delivery, { ...environment, revision: 2 })).toBe(false);
    expect(engineeringBuildCandidateIsCurrent(engineering, work, { ...delivery, repositories: delivery.repositories.map((repository) => ({ ...repository, revision: 2 })) }, environment)).toBe(false);
    expect(engineeringBuildCandidateIsCurrent(engineering, work, { ...delivery, jobs: [previous, { ...previous, id: 'newer-success', workRevision: 6, status: 'succeeded' }] }, environment)).toBe(false);
    expect(engineeringBuildCandidateIsCurrent(engineering, { ...work, revision: 3, status: 'verifying' }, { ...delivery, jobs: [] }, environment)).toBe(true);
  });
});
