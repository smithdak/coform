import { expect, test, vi } from 'vitest';
import { browserProfileDigest, browserRequirementVersions, DeliveryJobSchema, issueTrackerProfile, protectedStaticProfileDigest, type DeliveryJob } from '@coform/delivery';
import { createDeliveryWorker } from '../src/worker.js';
import { DeliveryWorkerConfigSchema } from '../src/config.js';
import { DeliveryApiError, type DeliveryApi } from '../src/api.js';

function fixture() {
  const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
  const profile = { version: 'static-campaign-verifier@1' as const, verifierActorId: 'verifier', requiredText: ['Synthetic candidate'], navigationPath: '/details.html' };
  const verificationProfileDigest = protectedStaticProfileDigest(profile);
  const config = DeliveryWorkerConfigSchema.parse({
    version: 1, workerId: 'worker', dataRoot: '/tmp/coform-unreached-budget-fixture', buildImage: `sha256:${'a'.repeat(64)}`,
    repositories: [{ id: 'repository', scope, rootPath: '/this-path-must-not-be-read', ref: 'refs/heads/main', revision: 1 }],
    environments: [{ id: 'staging', scope, rootPath: '/this-path-must-not-be-written', revision: 1, requirementVersions: ['requirement-v1'], planRevision: 1, policyVersion: 'policy-v1', verificationProfileDigest, profile }],
  });
  const job = DeliveryJobSchema.parse({
    id: 'build', scope, revision: 1, kind: 'build', status: 'running', summary: 'Explicit supervisor protocol fixture.',
    workItemId: 'work', workRevision: 1, requestedBy: { id: 'human', kind: 'human' },
    repositoryId: 'repository', repositoryRevision: 1, environmentId: 'staging', environmentRevision: 1,
    verificationProfileDigest, requirementVersions: ['requirement-v1'], planRevision: 1, policyVersion: 'policy-v1',
    businessBinding: { schemaVersion: 1, requirements: [{ requirementId: 'condition', versionId: 'condition-v1', artifactVersionId: 'condition-body', digest: 'c'.repeat(64), acceptanceId: 'condition-accepted' }], planRevision: 7, policyVersion: 'business-v1' },
    requirementsArtifactId: 'requirements', requirementsDigest: 'b'.repeat(64), baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40),
    grantId: 'grant', fencingGeneration: 1, workerId: 'worker', budgetReservationId: 'reservation', attemptId: 'attempt',
    executionDeadlineAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  const api: DeliveryApi = {
    queued: vi.fn(async () => [job]), claim: vi.fn(async () => job), authority: vi.fn(async () => job),
    heartbeat: vi.fn(async () => job), dispatch: vi.fn(async () => job),
    integrationIntent: vi.fn(async () => null), recordIntegrationObservation: vi.fn(async () => undefined),
    checkpoint: vi.fn(async (current, body) => ({ ...current, ...body })),
    previewAuthority: vi.fn(async () => ({ environmentId: 'staging', operationId: 'operation', artifactDigest: 'a'.repeat(64) })),
  };
  return { config, job, api };
}

test('browser worker configuration pins every independent scenario, boundary check, and profile byte', () => {
  const { config } = fixture(); const profile = issueTrackerProfile('verifier');
  const environment = { ...config.environments[0]!, profile, verificationProfileDigest: browserProfileDigest(profile), requirementVersions: browserRequirementVersions(profile) };
  expect(DeliveryWorkerConfigSchema.parse({ ...config, environments: [environment] }).environments[0]?.profile.version).toBe('browser-application-verifier@1');
  expect(() => DeliveryWorkerConfigSchema.parse({ ...config, environments: [{ ...environment, requirementVersions: ['issue-lifecycle@1'] }] })).toThrow('all independently protected scenarios');
  const changed = structuredClone(profile); changed.scenarios[0]!.viewport.width = 1366;
  expect(() => DeliveryWorkerConfigSchema.parse({ ...config, environments: [{ ...environment, profile: changed }] })).toThrow('digest differs');
});

test('an exhausted engagement cannot monopolize delivery polling; an expired claim never reads source', async () => {
  const f = fixture();
  const first: DeliveryJob = { ...f.job, id: 'exhausted', scope: { ...f.job.scope, engagementId: 'exhausted-engagement' } };
  const expired = { ...f.job, executionDeadlineAt: new Date(Date.now() - 1_000).toISOString() };
  f.api.queued = vi.fn(async () => [first, expired]);
  f.api.claim = vi.fn(async (job) => { if (job.id === first.id) throw new DeliveryApiError(409, 'BUDGET_EXHAUSTED', 'No shared allowance remains'); return job; });
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect(await createDeliveryWorker(f.config, f.api).runNext()).toMatchObject({ id: expired.id, status: 'blocked', failureCode: 'BUDGET_EXHAUSTED' });
    expect(f.api.claim).toHaveBeenCalledTimes(2);
    expect(f.api.authority).not.toHaveBeenCalled();
    expect(f.api.checkpoint).toHaveBeenCalledTimes(1);
  } finally { diagnostic.mockRestore(); }
});

test('an authority renewal cannot extend the reservation deadline before repository access', async () => {
  const f = fixture();
  f.api.authority = vi.fn(async () => ({ ...f.job, executionDeadlineAt: new Date(Date.now() + 120_000).toISOString() }));
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect(await createDeliveryWorker(f.config, f.api).runNext()).toMatchObject({ status: 'blocked', failureCode: 'BUDGET_EXHAUSTED' });
    expect(f.api.checkpoint).toHaveBeenCalledTimes(1);
    expect(f.api.dispatch).not.toHaveBeenCalled();
  } finally { diagnostic.mockRestore(); }
});

test('fresh unbound delivery fails before source access while immutable business authority cannot change during renewal', async () => {
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const legacy = fixture(); delete legacy.job.businessBinding;
    expect(await createDeliveryWorker(legacy.config, legacy.api).runNext()).toMatchObject({ status: 'blocked', failureCode: 'BUSINESS_BINDING_REQUIRED' });
    expect(legacy.api.authority).not.toHaveBeenCalled();
    const changed = fixture();
    changed.api.authority = vi.fn(async () => ({ ...changed.job, businessBinding: { ...changed.job.businessBinding!, policyVersion: 'replacement-business-policy' } }));
    expect(await createDeliveryWorker(changed.config, changed.api).runNext()).toMatchObject({ status: 'blocked', failureCode: 'STALE_BUSINESS_BINDING' });
    expect(changed.api.dispatch).not.toHaveBeenCalled();
  } finally { diagnostic.mockRestore(); }
});

test.each(['removed', 'replaced', 'redigested'] as const)('a %s prerequisite proof stops renewal before repository access or an external effect', async (change) => {
  const f = fixture();
  f.job.prerequisiteBinding = { id: 'reviewed-prerequisites', digest: 'd'.repeat(64) };
  f.api.authority = vi.fn(async () => {
    const { prerequisiteBinding, ...rest } = f.job;
    if (change === 'removed') return rest;
    return { ...rest, prerequisiteBinding: { id: change === 'replaced' ? 'other-prerequisites' : prerequisiteBinding!.id, digest: change === 'redigested' ? 'e'.repeat(64) : prerequisiteBinding!.digest } };
  });
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect(await createDeliveryWorker(f.config, f.api).runNext()).toMatchObject({ status: 'blocked', failureCode: 'STALE_PREREQUISITES' });
    expect(f.api.authority).toHaveBeenCalledTimes(1);
    expect(f.api.checkpoint).toHaveBeenCalledTimes(1);
    expect(f.api.dispatch).not.toHaveBeenCalled();
  } finally { diagnostic.mockRestore(); }
});

test.each(['INTEGRATION_WAITING', 'GITHUB_UNAVAILABLE', 'GITHUB_RATE_LIMIT'])('a %s dependency cannot monopolize unrelated delivery polling', async code => {
  const f = fixture(); const waiting = { ...f.job, id: 'waiting', scope: { ...f.job.scope, engagementId: 'waiting-engagement' } };
  const expired = { ...f.job, executionDeadlineAt: new Date(Date.now() - 1000).toISOString() };
  f.api.queued = vi.fn(async () => [waiting, expired]);
  f.api.claim = vi.fn(async job => { if (job.id === waiting.id) throw new DeliveryApiError(code === 'INTEGRATION_WAITING' ? 409 : 503, code, 'Dependency unavailable'); return job; });
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect(await createDeliveryWorker(f.config, f.api).runNext()).toMatchObject({ id: expired.id, failureCode: 'BUDGET_EXHAUSTED' });
    expect(f.api.claim).toHaveBeenCalledTimes(2); expect(f.api.authority).not.toHaveBeenCalled(); expect(f.api.dispatch).not.toHaveBeenCalled();
  } finally { diagnostic.mockRestore(); }
});
