import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContextBundleSchema, EngineeringJobSchema, EngineeringSpecSchema, RepositoryCandidateReceiptSchema, type EngineeringJob } from '@coform/contracts';
import { EngineeringJobDetail, engineeringNextStep } from './Engineering';
import { configuredEngineering, engineeringStatus, readEngineeringCandidate, readEngineeringContext, readEngineeringSnapshot } from './engineering-api';
import type { EngagementData } from './api';

const scope = { organizationId: 'org-fixture', workspaceId: 'workspace-fixture', clientId: 'client-fixture', clientSpaceId: 'space-fixture', engagementId: 'eng-fixture' };
const digest = 'a'.repeat(64);
const candidateCommit = 'b'.repeat(40);
const baseCommit = 'c'.repeat(40);
const job = (change: Partial<EngineeringJob> = {}): EngineeringJob => EngineeringJobSchema.parse({
  id: 'engineering-display-job', scope, revision: 1, workItemId: 'engineering-work', workRevision: 2, requestedBy: { id: 'human-fixture', kind: 'human' },
  specId: 'spec-fixture', runtimeId: 'deterministic-fixture', repositoryId: 'repository-fixture', requirementsArtifactId: 'requirements-fixture', requirementsDigest: digest,
  status: 'queued', summary: 'Reserved for the deterministic engineering fixture.', budgetReservationId: 'reservation-fixture', attemptId: 'attempt-fixture',
  grantId: 'grant-fixture', workspaceId: 'isolated-source-fixture', fencingGeneration: 1, createdAt: '2026-09-09T12:00:00.000Z', updatedAt: '2026-09-09T12:00:00.000Z', ...change,
});
const complete = () => job({ status: 'verifying', checkpointId: 'checkpoint-fixture', checkpointDigest: digest, artifactVersionId: 'patch-fixture', candidateOperationId: 'publication-fixture', candidateOutcome: 'confirmed', candidateReceiptId: 'candidate-fixture', candidateCommit });
const configuration = () => ({
  repositories: [{ id: 'repository-fixture', name: 'Scoped fixture repository', scope, revision: 1, baseCommit, pathPolicy: { version: 'fixture-paths@1', allowedPaths: ['index.html'], protectedPaths: ['build.mjs'] } }],
  runtimes: [{ id: 'deterministic-fixture', scope, revision: 1, adapterId: 'fixture-adapter', adapterVersion: 'fixture@1', mode: 'fixture', enabled: true,
    capabilities: { structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint', toolAuthorization: 'pre-execution', usage: 'unavailable', isolationProfiles: ['brokered-files@1'] }, conformanceId: 'operator-conformance', profileVersion: 'brokered-files@1' }],
  jobs: [],
});
const data: EngagementData = { scope, engagement: { id: scope.engagementId, name: 'Fixture engagement', description: 'Rendering fixture only' }, members: [], channels: [], workItems: [], documents: [], artifacts: [], evidence: [], runs: [], events: [] };
const render = (value: EngineeringJob) => renderToStaticMarkup(<EngineeringJobDetail job={value} data={data} onSelectWork={() => undefined} />);

// Static display/projection fixtures do not execute tools, publish Git objects, or invoke a provider.
describe('engineering UI boundaries', () => {
  it('offers scoped enabled fixture and provider configuration while rejecting native profiles', () => {
    expect(configuredEngineering(readEngineeringSnapshot(configuration(), scope.engagementId))).toBe(true);
    expect(configuredEngineering(readEngineeringSnapshot({ ...configuration(), repositories: [] }, scope.engagementId))).toBe(false);
    expect(configuredEngineering(readEngineeringSnapshot({ ...configuration(), runtimes: configuration().runtimes.map((runtime) => ({ ...runtime, enabled: false })) }, scope.engagementId))).toBe(false);
    expect(() => readEngineeringSnapshot({ ...configuration(), runtimes: configuration().runtimes.map((runtime) => ({ ...runtime, mode: 'native' })) }, scope.engagementId)).toThrow('incomplete engineering configuration');
    const provider = { provider: 'openai', model: 'operator-selected-model', maxSteps: 4, maxOutputTokens: 1024, reservationMinor: 100 };
    const configured = { ...configuration(), runtimes: configuration().runtimes.map(runtime => ({ ...runtime, mode: 'provider', provider })) };
    expect(configuredEngineering(readEngineeringSnapshot(configured, scope.engagementId))).toBe(true);
    expect(() => readEngineeringSnapshot({ ...configured, runtimes: configured.runtimes.map(({ provider: _provider, ...runtime }) => runtime) }, scope.engagementId)).toThrow('incomplete engineering configuration');
  });

  it('identifies queued provider work without claiming a model has completed or its cost is known', () => {
    const provider = { provider: 'openai' as const, model: 'operator-selected-model', maxSteps: 4, maxOutputTokens: 1024, reservationMinor: 100 };
    const html = render(job({ mode: 'provider', provider, summary: 'Reserved for provider-backed engineering.' }));
    expect(html).toContain('Provider execution · operator-selected-model');
    expect(html).toContain('Queued');
    expect(html).not.toContain('no model call');
    expect(html).not.toContain('Provider reported');
    expect(html).not.toContain('Native execution');
  });

  it('rejects incomplete or foreign engagement projections instead of treating them as configured', () => {
    expect(() => readEngineeringSnapshot({}, scope.engagementId)).toThrow('incomplete engineering configuration');
    expect(() => readEngineeringSnapshot(configuration(), 'eng-other')).toThrow('does not belong to this engagement');
    expect(() => readEngineeringSnapshot({ repositories: [], runtimes: [], jobs: [job()] }, 'eng-other')).toThrow('does not belong to this engagement');
  });

  it('shows a durable checkpoint separately from a confirmed candidate or verified outcome', () => {
    const html = render(job({ status: 'running', checkpointId: 'checkpoint-fixture', checkpointDigest: digest, artifactVersionId: 'patch-fixture' }));
    expect(html).toContain('Durable checkpoint recorded');
    expect(html).toContain('Download immutable patch');
    expect(html).toContain('Deterministic fixture · no model call');
    expect(html).not.toContain('Private Git candidate recorded');
    expect(html).not.toContain('Checks passed');
    expect(engineeringStatus(job({ status: 'verifying' })).label).toBe('Result incomplete');
  });

  it('keeps an unresolved publication visible as a blocker instead of presenting it as retryable success', () => {
    const value = job({ status: 'blocked', candidateOperationId: 'publication-fixture', summary: 'The repository effect needs reconciliation.' });
    expect(engineeringStatus(value).label).toBe('Publication unresolved');
    expect(render(value)).toContain('must complete or be reconciled before another attempt');
    expect(render(value)).not.toContain('Candidate recorded');
  });

  it('displays only the recorded candidate commit and keeps integration and acceptance separate', () => {
    const html = render(complete());
    expect(engineeringStatus(complete()).label).toBe('Candidate recorded');
    expect(html).toContain(candidateCommit);
    expect(html).toContain('Inspect candidate receipt');
    expect(html).toContain('It has not been integrated or released by this request.');
    expect(html).toContain('customer acceptance remain separate decisions');
    expect(html).not.toContain('Checks passed');
  });

  it('offers build review only after the complete candidate receipt and checkpoint are recorded', () => {
    expect(engineeringNextStep(complete()).canReviewBuild).toBe(true);
    for (const missing of ['candidateReceiptId', 'candidateCommit', 'checkpointId', 'checkpointDigest', 'artifactVersionId'] as const) {
      const incomplete = { ...complete() }; delete incomplete[missing];
      expect(engineeringNextStep(incomplete).canReviewBuild).toBe(false);
    }
    expect(engineeringNextStep({ ...complete(), status: 'running' }).canReviewBuild).toBe(false);
    expect(engineeringNextStep(job({ status: 'blocked', candidateOperationId: 'unresolved-effect' }))).toMatchObject({ canReviewBuild: false, title: 'Wait for candidate confirmation' });
  });

  it('rejects a candidate receipt belonging to a different execution or checkpoint', () => {
    const current = complete();
    const record = RepositoryCandidateReceiptSchema.parse({
      id: current.candidateReceiptId, scope, workItemId: current.workItemId, workRevision: current.workRevision,
      specId: current.specId, specDigest: digest, runId: current.id, attemptId: current.attemptId, actor: { id: 'agent-fixture', kind: 'agent' },
      runtimeId: current.runtimeId, runtimeRevision: 1, adapterVersion: 'fixture@1', mode: 'fixture', conformanceId: 'operator-conformance',
      repositoryId: current.repositoryId, repositoryRevision: 1, baseCommit, contextBundleId: 'context-fixture', contextBundleDigest: digest,
      budgetReservationId: current.budgetReservationId, grantId: current.grantId, grantGeneration: 1, workspaceId: current.workspaceId,
      workerId: 'worker-fixture', fencingGeneration: 1, deadlineAt: '2026-09-09T12:02:00.000Z', operationId: current.candidateOperationId,
      checkpointId: current.checkpointId, checkpointDigest: current.checkpointDigest, candidateCommit, candidateRefId: 'private-candidate-fixture',
      sourceDigest: digest, files: [{ path: 'index.html', digest, byteLength: 1 }], contributors: [{ id: 'agent-fixture', kind: 'agent' }],
      audience: ['human-fixture', 'agent-fixture'], status: 'confirmed', createdBy: { id: 'service-fixture', kind: 'service' }, observedAt: current.updatedAt,
    });
    const envelope = { candidate: { id: record.id, scope, workItemId: current.workItemId, jobId: current.id, record } };
    expect(readEngineeringCandidate(envelope, current).record.candidateCommit).toBe(candidateCommit);
    expect(() => readEngineeringCandidate({ candidate: { ...envelope.candidate, record: { ...record, runId: 'other-execution' } } }, current)).toThrow('does not match');
    expect(() => readEngineeringCandidate({ candidate: { ...envelope.candidate, record: { ...record, checkpointDigest: 'd'.repeat(64) } } }, current)).toThrow('does not match');
  });
  it('shows captured context only for its original work, execution, and business binding', () => {
    const businessBinding = { schemaVersion: 1 as const, requirements: [{ requirementId: 'condition', versionId: 'condition-v1', artifactVersionId: 'condition-artifact', digest, acceptanceId: 'definition-decision' }], planRevision: 2, policyVersion: 'business@1' };
    const current = job({ businessBinding });
    const contextBundle = ContextBundleSchema.parse({ id: 'context-fixture', scope, runId: current.id, workItemId: current.workItemId, workRevision: current.workRevision,
      actor: { id: 'agent-fixture', kind: 'agent' }, issuedBy: current.requestedBy, objective: 'Display fixture only', sources: [], omissions: [],
      retrieval: { version: 'explicit-sources-v1', maxCharacters: 60000 }, createdAt: current.createdAt, digest });
    const spec = EngineeringSpecSchema.parse({ id: current.specId, scope, work: { id: current.workItemId, revision: current.workRevision, scope,
      accountableOwner: current.requestedBy, assignee: contextBundle.actor, objective: contextBundle.objective, capabilityVersion: 'brokered-files@1',
      inputArtifactDigests: [digest], dependencyIds: [], acceptanceRequirementVersions: ['condition-v1'], businessBinding, planRevision: 2, policyVersion: 'business@1',
      executionGrantId: current.grantId, budgetReservationId: current.budgetReservationId }, contextBundleId: contextBundle.id, contextBundleDigest: digest,
      repositoryId: current.repositoryId, repositoryRevision: 1, baseCommit, pathPolicy: configuration().repositories[0]!.pathPolicy,
      runtimeId: current.runtimeId, runtimeRevision: 1, requiredCapabilities: configuration().runtimes[0]!.capabilities, outputAudience: [current.requestedBy.id], digest });
    expect(readEngineeringContext({ spec, contextBundle }, current).contextBundle.id).toBe(contextBundle.id);
    expect(() => readEngineeringContext({ spec, contextBundle: { ...contextBundle, runId: 'other-execution' } }, current)).toThrow('does not match');
    expect(() => readEngineeringContext({ spec: { ...spec, work: { ...spec.work, revision: 9 } }, contextBundle }, current)).toThrow('does not match');
    expect(() => readEngineeringContext({ spec, contextBundle }, { ...current, businessBinding: { ...businessBinding, policyVersion: 'changed-business@2' } })).toThrow('does not match');
    const { businessBinding: _binding, ...legacy } = current;
    expect(() => readEngineeringContext({ spec, contextBundle }, legacy)).toThrow('does not match');
  });

});
