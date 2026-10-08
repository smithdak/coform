import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import type { ArtifactVersion, Budget, BudgetReservation, EngineeringBaseAdoption, EngineeringSpec, DependencyPlanDetail, EngineeringJob, Evidence, Membership, PrerequisiteAcceptanceBinding, WorkItem, WorkReadiness } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import {
  DevelopmentIntegrationIntentSchema, DevelopmentIntegrationReceiptSchema, IntegrationConflictSchema, integrationConflictPayload, digest, manifest, manifestDigest,
  protectedStaticProfileDigest, requiredStaticChecks, type DeliveryConfiguration, type DeliveryJob,
} from '@coform/delivery';
import { createEngineeringApiFixture } from './fixtures/engineering-protocol.js';
import { northstarScope as scope } from '../src/seed.js';

const profile = { version: 'static-campaign-verifier@1' as const, verifierActorId: 'service-independent-fixture', requiredText: ['Fixture site'], navigationPath: '/details.html' };
const configuration: DeliveryConfiguration = {
  repositories: [{ id: 'repository-1', name: 'Registered protocol fixture', scope, revision: 1, baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40) }],
  environments: [{ id: 'staging-fixture', name: 'Synthetic protocol staging', scope, revision: 1, verificationProfileDigest: protectedStaticProfileDigest(profile), verifierActorId: profile.verifierActorId, requirementVersions: [...requiredStaticChecks], planRevision: 1, policyVersion: 'private-v1', requiredText: profile.requiredText, navigationPath: profile.navigationPath }],
  previewOrigin: 'http://127.0.0.2:3004',
};
const workerId = 'trusted-delivery-protocol-fixture';
const schema = `coform_engineering_delivery_${randomUUID().replaceAll('-', '')}`;
let database: Database; let fixture: Awaited<ReturnType<typeof createEngineeringApiFixture>>;
const fence = (job: DeliveryJob) => ({ workerId, fencingGeneration: job.fencingGeneration });
const query = (job: DeliveryJob) => `workerId=${workerId}&fencingGeneration=${job.fencingGeneration}`;
async function internal(path: string, body?: unknown, key = randomUUID()) {
  return fixture.app.request(`/api/internal/delivery${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer delivery-service-test-token', 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function claim(job: DeliveryJob) { return (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/claim`, { workerId }))).job; }
async function published(prepared?: Parameters<typeof fixture.preparedCandidate>[0]) {
  const source = await fixture.preparedCandidate(prepared); await fixture.dispatchCandidate(source);
  const { job } = await fixture.json<{ job: EngineeringJob }>(await fixture.internal(`/jobs/${source.job.id}/candidate`, { ...fixture.fence(source.job), receipt: source.receipt }));
  const work = (await getEntity<WorkItem>(database, 'work', job.workItemId))!;
  return { ...source, job, work };
}
const buildInput = (source: Awaited<ReturnType<typeof published>>, expectedRevision = source.work.revision) => ({ expectedRevision, repositoryId: source.receipt.repositoryId, environmentId: 'staging-fixture', requirementsArtifactId: source.accepted.artifact.id, baseCommit: source.receipt.baseCommit, candidateCommit: source.receipt.candidateCommit, candidateReceiptId: source.receipt.id });
async function queuedBuild() {
  const source = await published();
  const { job } = await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/work-items/${source.work.id}/delivery/build`, buildInput(source)), 201);
  return { source, job };
}
/** Authenticated service assertions only. Real Git and Docker run in separate adapter tests. */
function verifiedPayload(job: DeliveryJob) {
  const receipt = job.engineeringCandidate!;
  const candidate = { id: randomUUID(), scope, repositoryId: job.repositoryId, baseCommit: job.baseCommit, candidateCommit: job.candidateCommit, files: receipt.files, sourceDigest: receipt.sourceDigest, snapshotRef: 'opaque-source-fixture' };
  const files = [{ path: 'index.html', body: '<h1>Fixture site</h1><a href="/details.html">Details</a>' }, { path: 'details.html', body: '<p>Details</p>' }];
  const entries = manifest(files); const log = 'Synthetic protected-verification protocol; no actual build executed by this test.';
  const output = { record: { id: randomUUID(), scope, candidateId: candidate.id, sourceDigest: candidate.sourceDigest, profileVersion: 'offline-node-build@1' as const, imageDigest: 'c'.repeat(64), artifactDigest: manifestDigest(entries), files: entries, exitCode: 0 as const, logDigest: digest(log) }, files, log };
  const verification = { id: randomUUID(), scope, buildId: output.record.id, candidateId: candidate.id, artifactDigest: output.record.artifactDigest, sourceDigest: candidate.sourceDigest, profileVersion: profile.version, profileDigest: protectedStaticProfileDigest(profile), verifier: { id: profile.verifierActorId, kind: 'service' as const }, checks: requiredStaticChecks.map((requirementVersion) => ({ requirementVersion, result: 'passed' as const })), logDigest: digest('Synthetic verification record') };
  return { ...fence(job), status: 'succeeded' as const, summary: 'Synthetic service protocol verified its exact declared checks.', candidate, output, verification };
}
async function verifiedBuild() {
  const queued = await queuedBuild(); const running = await claim(queued.job);
  const { job } = await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${running.id}/checkpoint`, verifiedPayload(running)));
  return { ...queued, job };
}
async function integration(build: DeliveryJob) {
  return (await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/delivery/jobs/${build.id}/authorize-integration`, { expectedWorkRevision: build.resultWorkRevision, reason: 'I authorize only exact base-to-candidate integration into the registered development branch.' }), 201)).job;
}
function integrationIntent(job: DeliveryJob, location: Awaited<ReturnType<typeof published>>['intent']['location']) {
  const initial = DevelopmentIntegrationIntentSchema.parse({ kind: 'development-integration', operationId: job.operationId, scope, repositoryId: job.repositoryId, repositoryRevision: job.repositoryRevision, location, candidateReceipt: job.engineeringCandidate, candidate: job.candidate, build: job.output!.record, verification: job.verification, authorization: job.integrationAuthorization, fingerprint: '0'.repeat(64) });
  const { fingerprint: _fingerprint, ...payload } = initial;
  return { ...initial, fingerprint: digest(JSON.stringify(payload)) };
}
function integrationReceipt(job: DeliveryJob) {
  return DevelopmentIntegrationReceiptSchema.parse({ id: randomUUID(), operationId: job.operationId, scope, repositoryId: job.repositoryId, repositoryRevision: job.repositoryRevision, baseCommit: job.baseCommit, candidateCommit: job.candidateCommit, candidateReceiptId: job.engineeringCandidate!.id, checkpointDigest: job.engineeringCandidate!.checkpointDigest, sourceDigest: job.candidate!.sourceDigest, authorizationId: job.integrationAuthorization!.id, buildId: job.output!.record.id, verificationId: job.verification!.id, artifactDigest: job.output!.record.artifactDigest, status: 'confirmed', observedAt: new Date().toISOString() });
}
const releaseInput = (build: DeliveryJob) => ({ expectedWorkRevision: build.resultWorkRevision, environmentId: build.environmentId, expectedEnvironmentRevision: build.environmentRevision, expectedPreviousReleaseId: null, reason: 'Authorize only staging promotion of the integrated verified candidate.' });

/** Human commands establish a real accepted prerequisite; execution outputs below remain synthetic service protocol fixtures. */
async function plannedEngineering(executionKind = 'engineering') {
  const accepted = await fixture.requirements();
  const predecessor = await fixture.newWork('document');
  const candidate = await fixture.json<{ workItem: WorkItem; artifact: ArtifactVersion }>(await fixture.request('/engagements/eng-northstar/artifacts', {
    workItemId: predecessor.id, expectedRevision: predecessor.revision, body: 'A human-authored prerequisite deliverable for explicit synthetic acceptance review.',
  }), 201);
  await fixture.login('engineering-jordan-token');
  const { evidence } = await fixture.json<{ evidence: Evidence }>(await fixture.request(`/work-items/${predecessor.id}/evidence`, {
    artifactVersionId: candidate.artifact.id, requirementVersion: predecessor.acceptanceRequirementVersions[0], environment: 'Synthetic prerequisite review',
    evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Independent synthetic human review of this exact condition and artifact.',
  }), 201);
  await fixture.json(await fixture.request(`/work-items/${predecessor.id}/decisions`, {
    expectedRevision: candidate.workItem.revision, artifactVersionId: candidate.artifact.id, evidenceIds: [evidence.id], outcome: 'accepted', reason: 'Explicit synthetic customer acceptance of the prerequisite.',
  }), 201);
  await fixture.login();
  let workItem = await fixture.newWork(executionKind, { inputArtifactIds: [accepted.artifact.id] });
  const proposal = await fixture.json<DependencyPlanDetail>(await fixture.request('/engagements/eng-northstar/dependency-plans', {
    expectedAcceptedRevisionId: null, changes: [{ workItemId: workItem.id, expectedWorkRevision: workItem.revision, dependencyIds: [predecessor.id] }], reason: 'Engineering starts after this exact prerequisite receives customer acceptance.',
  }), 201);
  await fixture.json(await fixture.request(`/dependency-plans/${proposal.revision.id}/decisions`, {
    expectedRevisionDigest: proposal.revision.digest, outcome: 'accepted', reason: 'Accept this ordering without starting execution.',
  }), 201);
  workItem = (await getEntity<WorkItem>(database, 'work', workItem.id))!;
  const readiness = await fixture.json<WorkReadiness>(await fixture.request(`/work-items/${workItem.id}/readiness`));
  expect(readiness).toMatchObject({ requiresBinding: true, status: 'ready', prerequisites: [{ workItemId: predecessor.id, status: 'accepted' }] });
  expect(readiness.selectionDigest).toMatch(/^[a-f0-9]{64}$/);
  return { workItem, accepted, expectedPrerequisiteBindingDigest: readiness.selectionDigest!, predecessor, predecessorArtifact: candidate.artifact };
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  fixture = await createEngineeringApiFixture(database, { delivery: configuration });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('requires the exact engineering candidate and current work before admitting a protected build', async () => {
  const source = await published(); const input = buildInput(source);
  expect((await fixture.request(`/work-items/${source.work.id}/delivery/build`, { ...input, candidateReceiptId: undefined })).status).toBe(409);
  expect((await fixture.request(`/work-items/${source.work.id}/delivery/build`, { ...input, candidateCommit: 'd'.repeat(40) })).status).toBe(409);
  expect((await fixture.request(`/work-items/${source.work.id}/delivery/build`, { ...input, expectedRevision: source.work.revision - 1 })).status).toBe(409);
  const other = await fixture.newWork();
  expect((await fixture.request(`/work-items/${other.id}/delivery/build`, { ...input, expectedRevision: other.revision })).status).toBe(409);
  expect(await listEntities(database, 'delivery-job')).toHaveLength(0);
});

test('retains one reviewed prerequisite receipt from engineering through build and both human effect authorizations', async () => {
  const prepared = await plannedEngineering();
  const source = await published(prepared);
  const reference = source.job.prerequisiteBinding;
  expect(reference).toBeDefined();
  const { binding } = await fixture.json<{ binding: PrerequisiteAcceptanceBinding }>(await fixture.request(`/prerequisite-bindings/${reference!.id}`));
  expect(binding.selectionDigest).toBe(prepared.expectedPrerequisiteBindingDigest);
  expect(binding.selection.prerequisites[0]).toMatchObject({ artifactVersionId: prepared.predecessorArtifact.id, artifactDigest: prepared.predecessorArtifact.digest, work: { id: prepared.predecessor.id } });
  expect(source.payload.patchArtifact.prerequisiteBinding).toEqual(reference);
  const readiness = await fixture.json<WorkReadiness>(await fixture.request(`/work-items/${source.work.id}/readiness`));
  expect(readiness.selectionDigest).toBe(prepared.expectedPrerequisiteBindingDigest);
  const before = await listEntities<Budget>(database, 'execution-budget');
  expect((await fixture.request(`/work-items/${source.work.id}/delivery/build`, buildInput(source))).status).toBe(409);
  expect(await listEntities<Budget>(database, 'execution-budget')).toEqual(before);
  let build = (await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/work-items/${source.work.id}/delivery/build`, {
    ...buildInput(source), expectedPrerequisiteBindingDigest: readiness.selectionDigest,
  }), 201)).job;
  expect(build.prerequisiteBinding).toEqual(reference);
  expect(await listEntities(database, 'prerequisite-binding')).toHaveLength(1);
  build = await claim(build);
  build = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${build.id}/checkpoint`, verifiedPayload(build)))).job;
  const artifact = (await getEntity<ArtifactVersion>(database, 'artifact', build.artifactVersionId!))!;
  expect(artifact.prerequisiteBinding).toEqual(reference);
  expect((await fixture.request(`/artifacts/${artifact.id}`)).status).toBe(200);
  let integrated = await claim(await integration(build));
  expect(integrated.prerequisiteBinding).toEqual(reference);
  expect(integrated.integrationAuthorization?.prerequisiteBinding).toEqual(reference);
  const intent = integrationIntent(integrated, source.intent.location);
  const receipt = integrationReceipt(integrated);
  integrated = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${integrated.id}/dispatch`, { ...fence(integrated), integrationIntent: intent }))).job;
  await fixture.json(await internal(`/jobs/${integrated.id}/checkpoint`, { ...fence(integrated), status: 'succeeded', summary: 'Confirmed synthetic integration protocol with original prerequisite proof.', integrationReceipt: receipt }));
  const release = (await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/delivery/jobs/${build.id}/authorize-release`, releaseInput(build)), 201)).job;
  expect(release.prerequisiteBinding).toEqual(reference);
  expect(release.authorization?.prerequisiteBinding).toEqual(reference);
  expect(await listEntities(database, 'prerequisite-binding')).toHaveLength(1);
  expect((await getEntity<WorkItem>(database, 'work', source.work.id))!.customerAcceptance).toBe('pending');
}, 30_000); // Public setup plus four service stages; this bounds the whole protocol, not one request.

test('direct build admission captures an explicitly reviewed prerequisite and revoked access prevents charging its claim', async () => {
  const prepared = await plannedEngineering('document');
  const input = { expectedRevision: prepared.workItem.revision, repositoryId: 'repository-1', environmentId: 'staging-fixture', requirementsArtifactId: prepared.accepted.artifact.id, baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40) };
  expect((await fixture.request(`/work-items/${prepared.workItem.id}/delivery/build`, input)).status).toBe(409);
  expect(await listEntities(database, 'delivery-job')).toHaveLength(0);
  const { job, workItem } = await fixture.json<{ job: DeliveryJob; workItem: WorkItem }>(await fixture.request(`/work-items/${prepared.workItem.id}/delivery/build`, {
    ...input, expectedPrerequisiteBindingDigest: prepared.expectedPrerequisiteBindingDigest,
  }), 201);
  expect(job.prerequisiteBinding).toEqual(workItem.prerequisiteBinding);
  expect(job.prerequisiteBinding).toBeDefined();
  const budget = await listEntities<Budget>(database, 'execution-budget');
  await putEntity(database, 'artifact', { ...prepared.predecessorArtifact, audience: ['human-jordan'] });
  expect((await internal(`/jobs/${job.id}/claim`, { workerId })).status).toBe(403);
  expect(await listEntities<Budget>(database, 'execution-budget')).toEqual(budget);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', job.budgetReservationId!))!.status).toBe('reserved');
});

test('removing the final reviewed prerequisite still requires the exact empty receipt before engineering admission', async () => {
  const prepared = await plannedEngineering(); const work = prepared.workItem;
  const proposal = await fixture.json<DependencyPlanDetail>(await fixture.request('/engagements/eng-northstar/dependency-plans', {
    expectedAcceptedRevisionId: work.dependencyPlanBinding!.revisionId,
    changes: [{ workItemId: work.id, expectedWorkRevision: work.revision, dependencyIds: [] }], reason: 'Explicitly remove the final prerequisite while retaining reviewed-plan provenance.',
  }), 201);
  await fixture.json(await fixture.request(`/dependency-plans/${proposal.revision.id}/decisions`, {
    expectedRevisionDigest: proposal.revision.digest, outcome: 'accepted', reason: 'Approve the exact empty dependency selection without starting work.',
  }), 201);
  const current = (await getEntity<WorkItem>(database, 'work', work.id))!;
  const readiness = await fixture.json<WorkReadiness>(await fixture.request(`/work-items/${work.id}/readiness`));
  expect(current.dependencyIds).toEqual([]);
  expect(readiness).toMatchObject({ requiresBinding: true, status: 'ready', prerequisites: [] });
  expect(readiness.selectionDigest).not.toBe(prepared.expectedPrerequisiteBindingDigest);
  expect((await fixture.request(`/work-items/${work.id}/engineering`, fixture.admission(current, prepared.accepted.artifact))).status).toBe(409);
  const admitted = await fixture.queued({ ...prepared, workItem: current, expectedPrerequisiteBindingDigest: readiness.selectionDigest! });
  expect(admitted.job.prerequisiteBinding).toBeDefined();
  const record = (await getEntity<PrerequisiteAcceptanceBinding>(database, 'prerequisite-binding', admitted.job.prerequisiteBinding!.id))!;
  expect(record.selection.prerequisites).toEqual([]);
  expect(record.selection.work.dependencyPlanBinding.revisionId).toBe(proposal.revision.id);
});

test.each(['dispatch', 'checkpoint'] as const)('revoked prerequisite source prevents engineering %s without replacing its immutable proof', async (phase) => {
  const prepared = await plannedEngineering();
  const run = phase === 'dispatch' ? await fixture.queued(prepared) : await fixture.running(prepared);
  const payload = phase === 'checkpoint' ? await fixture.checkpointPayload(run.job) : undefined;
  const before = await getEntity<EngineeringJob>(database, 'engineering-job', run.job.id);
  await putEntity(database, 'artifact', { ...prepared.predecessorArtifact, audience: ['human-jordan'] });
  const response = phase === 'dispatch'
    ? await fixture.internal(`/jobs/${run.job.id}/dispatch`, fixture.fence(run.job))
    : await fixture.internal(`/jobs/${run.job.id}/checkpoint`, payload);
  expect(response.status).toBe(403);
  expect(await getEntity(database, 'engineering-job', run.job.id)).toEqual(before);
  expect(await listEntities(database, 'engineering-checkpoint')).toHaveLength(0);
  expect((await fixture.request(`/prerequisite-bindings/${run.job.prerequisiteBinding!.id}`)).status).toBe(403);
});

test('revoked prerequisite source denies build admission even with the reviewed engineering source and exact digest', async () => {
  const prepared = await plannedEngineering(); const source = await published(prepared);
  const before = await listEntities<Budget>(database, 'execution-budget');
  await putEntity(database, 'artifact', { ...prepared.predecessorArtifact, audience: ['human-jordan'] });
  expect((await fixture.request(`/work-items/${source.work.id}/delivery/build`, { ...buildInput(source), expectedPrerequisiteBindingDigest: prepared.expectedPrerequisiteBindingDigest })).status).toBe(403);
  expect(await listEntities(database, 'delivery-job')).toHaveLength(0);
  expect(await listEntities<Budget>(database, 'execution-budget')).toEqual(before);
});

test('a recorded Git candidate intent does not bypass current prerequisite access at effect authority or publication', async () => {
  const prepared = await plannedEngineering(); const source = await fixture.preparedCandidate(prepared);
  await fixture.dispatchCandidate(source);
  await putEntity(database, 'artifact', { ...prepared.predecessorArtifact, audience: ['human-jordan'] });
  expect((await fixture.internal(`/jobs/${source.job.id}/candidate-authority?${fixture.query(source.job)}&operationId=${source.intent.operationId}&effect=true`)).status).toBe(403);
  expect((await fixture.internal(`/jobs/${source.job.id}/candidate`, { ...fixture.fence(source.job), receipt: source.receipt })).status).toBe(403);
  expect(await listEntities(database, 'engineering-candidate')).toHaveLength(0);
  expect(await listEntities(database, 'engineering-candidate-intent')).toHaveLength(1);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', source.job.budgetReservationId))!.status).toBe('dispatched');
});

test.each(['integration', 'staging'] as const)('recorded %s dispatch still requires original prerequisite access immediately before its effect', async (phase) => {
  const prepared = await plannedEngineering(); const source = await published(prepared);
  let build = (await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/work-items/${source.work.id}/delivery/build`, {
    ...buildInput(source), expectedPrerequisiteBindingDigest: prepared.expectedPrerequisiteBindingDigest,
  }), 201)).job;
  build = await claim(build);
  build = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${build.id}/checkpoint`, verifiedPayload(build)))).job;
  let job = await claim(await integration(build));
  const intent = integrationIntent(job, source.intent.location);
  const receipt = integrationReceipt(job);
  job = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/dispatch`, { ...fence(job), integrationIntent: intent }))).job;
  if (phase === 'staging') {
    await fixture.json(await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'Confirmed synthetic integration before separately authorized staging.', integrationReceipt: receipt }));
    job = await claim((await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/delivery/jobs/${build.id}/authorize-release`, releaseInput(build)), 201)).job);
    job = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/dispatch`, fence(job)))).job;
  }
  const before = await listEntities<Budget>(database, 'execution-budget');
  await putEntity(database, 'artifact', { ...prepared.predecessorArtifact, audience: ['human-jordan'] });
  expect((await internal(`/jobs/${job.id}/authority?${query(job)}&effect=true`)).status).toBe(403);
  expect((await getEntity<DeliveryJob>(database, 'delivery-job', job.id))!.status).toBe('dispatched');
  expect(await listEntities<Budget>(database, 'execution-budget')).toEqual(before);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', job.budgetReservationId!))!.status).toBe('dispatched');
}, 30_000); // Includes human acceptance and all preceding stages before testing the effect-time refusal.

test('preserves engineering attribution and patch audience through independent verification', async () => {
  const { source, job: queued } = await queuedBuild(); const job = await claim(queued); const payload = verifiedPayload(job);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...payload, candidate: { ...payload.candidate, sourceDigest: 'f'.repeat(64) } })).status).toBe(409);
  const { job: verified } = await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/checkpoint`, payload));
  const artifact = (await getEntity<ArtifactVersion>(database, 'artifact', verified.artifactVersionId!))!;
  expect((await fixture.request(`/artifacts/${artifact.id}`)).status).toBe(200);
  const before = await fixture.json<{ artifacts: ArtifactVersion[]; evidence: { id: string }[] }>(await fixture.request('/engagements/eng-northstar'));
  expect(before.artifacts.map((entry) => entry.id)).toContain(artifact.id);
  expect(before.evidence.map((entry) => entry.id)).toEqual(expect.arrayContaining(verified.evidenceIds!));
  expect(artifact.attributionComplete).toBe(true);
  expect(artifact.contributors).toEqual(expect.arrayContaining(source.receipt.contributors));
  expect(artifact.audience.every((id) => source.receipt.audience.includes(id))).toBe(true);
  const patch = (await getEntity<ArtifactVersion>(database, 'artifact', source.payload.patchArtifact.id))!;
  await putEntity(database, 'artifact', { ...patch, audience: ['human-jordan'] });
  expect((await fixture.request(`/artifacts/${artifact.id}`)).status).toBe(403);
  const after = await fixture.json<{ artifacts: ArtifactVersion[]; evidence: { id: string }[] }>(await fixture.request('/engagements/eng-northstar'));
  expect(after.artifacts.map((entry) => entry.id)).not.toContain(artifact.id);
  expect(after.evidence.some((entry) => verified.evidenceIds!.includes(entry.id))).toBe(false);
  expect((await fixture.request(`/delivery/jobs/${verified.id}/authorize-integration`, { expectedWorkRevision: verified.resultWorkRevision, reason: 'Must not use a revoked patch.' })).status).toBe(403);
  expect((await fixture.request(`/delivery/jobs/${verified.id}`)).status).toBe(403);
});

test('accepts an attributed engineering deliverable only after independent evidence for its exact business condition', async () => {
  const { job: build } = await verifiedBuild();
  const work = (await getEntity<WorkItem>(database, 'work', build.workItemId))!;
  expect(work.acceptanceRequirementVersions).toEqual(work.businessBinding!.requirements.map((ref) => ref.versionId));
  expect(build.businessBinding).toEqual(work.businessBinding);
  expect(build.requirementVersions).toEqual([...requiredStaticChecks]);
  const decision = { expectedRevision: work.revision, artifactVersionId: work.artifactVersionId, evidenceIds: build.evidenceIds, outcome: 'accepted', reason: 'Protected service checks alone must not accept this business condition.' };
  expect((await fixture.request(`/work-items/${work.id}/decisions`, decision)).status).toBe(409);
  await fixture.login('engineering-jordan-token');
  const { evidence } = await fixture.json<{ evidence: Evidence }>(await fixture.request(`/work-items/${work.id}/evidence`, {
    artifactVersionId: work.artifactVersionId, requirementVersion: work.acceptanceRequirementVersions[0], environment: 'Explicit synthetic API review protocol',
    evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Synthetic independent review records the exact business outcome separately from protected delivery checks.',
  }), 201);
  expect(evidence).toMatchObject({ purpose: 'business-acceptance', requirementDigest: work.businessBinding!.requirements[0]!.digest, acceptanceId: work.businessBinding!.requirements[0]!.acceptanceId, createdBy: { id: 'human-jordan', kind: 'human' } });
  const accepted = await fixture.json<{ workItem: WorkItem }>(await fixture.request(`/work-items/${work.id}/decisions`, { ...decision, evidenceIds: [evidence.id], reason: 'Explicit synthetic customer acceptance after independent condition-specific review.' }), 201);
  expect(accepted.workItem).toMatchObject({ status: 'completed', customerAcceptance: 'accepted', businessBinding: work.businessBinding, planRevision: work.planRevision, policyVersion: work.policyVersion });
});

test('requires human integration and exact durable Git intent before staging authority', async () => {
  const { source, job: build } = await verifiedBuild();
  expect((await fixture.request(`/delivery/jobs/${build.id}/authorize-release`, releaseInput(build))).status).toBe(409);
  let job = await claim(await integration(build)); const receipt = integrationReceipt(job);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'Cannot skip intent.', integrationReceipt: receipt })).status).toBe(409);
  expect((await internal(`/jobs/${job.id}/dispatch`, fence(job))).status).toBe(409);
  const intent = integrationIntent(job, source.intent.location);
  expect((await internal(`/jobs/${job.id}/dispatch`, { ...fence(job), integrationIntent: { ...intent, candidateCommit: 'e'.repeat(40) } })).status).toBe(400);
  job = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/dispatch`, { ...fence(job), integrationIntent: intent }))).job;
  expect((await internal(`/jobs/${job.id}/authority?${query(job)}&effect=true`)).status).toBe(200);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'Wrong candidate receipt.', integrationReceipt: { ...receipt, candidateCommit: 'e'.repeat(40) } })).status).toBe(409);
  const key = randomUUID(); const completed = await fixture.json(await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'Confirmed exact synthetic integration.', integrationReceipt: receipt }, key));
  expect(await fixture.json(await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'Confirmed exact synthetic integration.', integrationReceipt: receipt }, key))).toEqual(completed);
  const work = (await getEntity<WorkItem>(database, 'work', job.workItemId))!;
  expect(work).toMatchObject({ status: 'verifying', customerAcceptance: 'pending' });
  const budget = (await listEntities<Budget>(database, 'execution-budget', scope.engagementId))[0]!;
  expect(budget).toMatchObject({ consumedRuntimeSeconds: 270, consumedGenerations: 2, activeReservations: 0 });
  const held = (await getEntity<BudgetReservation>(database, 'budget-reservation', job.budgetReservationId!))!;
  expect(held).toMatchObject({ executionKind: 'delivery-integrate', generationUnits: 0, runtimeSeconds: 30, status: 'reconciled' });
  expect((await fixture.request(`/delivery/jobs/${build.id}/authorize-release`, releaseInput(build))).status).toBe(201);
  expect(await listEntities(database, 'decision')).toHaveLength(0);
});

test('reconciliation restores historical intent for observation and cannot dispatch integration again', async () => {
  const { source, job: build } = await verifiedBuild(); let original = await claim(await integration(build));
  const intent = integrationIntent(original, source.intent.location); const receipt = integrationReceipt(original);
  original = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${original.id}/dispatch`, { ...fence(original), integrationIntent: intent }))).job;
  original = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${original.id}/checkpoint`, { ...fence(original), status: 'uncertain', summary: 'Synthetic lost Git confirmation.' }))).job;
  const requested = await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/delivery/jobs/${original.id}/reconcile-integration`, { expectedRevision: original.revision }), 201);
  const observer = await claim(requested.job);
  expect((await internal(`/jobs/${observer.id}/dispatch`, { ...fence(observer), integrationIntent: intent })).status).toBe(409);
  expect(await fixture.json(await internal(`/jobs/${observer.id}/integration-intent?${query(observer)}`))).toEqual({ intent });
  // The real delivery supervisor always supplies its retained journal before
  // observation, even when the original API intent is already present.
  const retained = (await getEntity<{ id: string; scope: typeof scope; workItemId: string; record: typeof intent }>(database, 'delivery-integration-intent', original.operationId!))!;
  await fixture.json(await internal(`/jobs/${observer.id}/integration-intent`, { ...fence(observer), intent }));
  await fixture.json(await internal(`/jobs/${observer.id}/integration-intent`, { ...fence(observer), intent }));
  expect(await getEntity(database, 'delivery-integration-intent', original.operationId!)).toEqual(retained);
  const changed = DevelopmentIntegrationIntentSchema.parse({ ...intent, location: { ...intent.location, rootPath: '/tmp/different-original-repository' } });
  const { fingerprint: _changedFingerprint, ...changedPayload } = changed; changed.fingerprint = digest(JSON.stringify(changedPayload));
  expect((await internal(`/jobs/${observer.id}/integration-intent`, { ...fence(observer), intent: changed })).status).toBe(409);
  expect(await getEntity(database, 'delivery-integration-intent', original.operationId!)).toEqual(retained);
  await putEntity(database, 'delivery-integration-intent', { ...retained, workItemId: 'unrelated-work' });
  expect((await internal(`/jobs/${observer.id}/integration-intent`, { ...fence(observer), intent })).status).toBe(409);
  await putEntity(database, 'delivery-integration-intent', retained);
  await database.query("DELETE FROM entities WHERE kind = 'delivery-integration-intent' AND id = $1", [original.operationId!]);
  expect(await fixture.json(await internal(`/jobs/${observer.id}/integration-intent?${query(observer)}`))).toEqual({ intent: null });
  expect((await internal(`/jobs/${observer.id}/checkpoint`, { ...fence(observer), status: 'succeeded', summary: 'Missing intent cannot prove this effect.', reconciliation: 'confirmed', integrationReceipt: receipt })).status).toBe(409);
  await fixture.json(await internal(`/jobs/${observer.id}/integration-intent`, { ...fence(observer), intent }));
  await fixture.json(await internal(`/jobs/${observer.id}/checkpoint`, { ...fence(observer), status: 'succeeded', summary: 'Original exact ref observation confirmed the synthetic effect.', reconciliation: 'confirmed', integrationReceipt: receipt }));
  expect((await getEntity<DeliveryJob>(database, 'delivery-job', original.id))?.status).toBe('succeeded');
  expect(await listEntities(database, 'delivery-integration-receipt')).toHaveLength(1);
  const originalHold = (await getEntity<BudgetReservation>(database, 'budget-reservation', original.budgetReservationId!))!;
  expect(originalHold.status).toBe('uncertain');
}, 15_000);

test('denies a stale integration decision and current revoked requester at the effect boundary', async () => {
  const { source, job: build } = await verifiedBuild(); const job = await claim(await integration(build)); const intent = integrationIntent(job, source.intent.location);
  const grant = (await getEntity<{ id: string; scope: typeof scope; expiresAt: string }>(database, 'delivery-grant', job.grantId))!;
  await putEntity(database, 'delivery-grant', { ...grant, expiresAt: new Date(Date.now() - 1).toISOString() });
  expect((await internal(`/jobs/${job.id}/dispatch`, { ...fence(job), integrationIntent: intent })).status).toBe(409);
  const member = (await getEntity<Membership>(database, 'membership', 'membership-alex'))!;
  await putEntity(database, 'membership', { ...member, revokedAt: new Date().toISOString() });
  expect((await internal(`/jobs/${job.id}/authority?${query(job)}&effect=true`)).status).toBe(403);
  expect(await listEntities(database, 'delivery-integration-intent')).toHaveLength(0);
});

test('retries a blocked build only along the unchanged confirmed engineering source lineage', async () => {
  const { source, job: queued } = await queuedBuild(); const job = await claim(queued);
  await fixture.json(await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'blocked', summary: 'Synthetic build failed before verified output.' }));
  const current = (await getEntity<WorkItem>(database, 'work', source.work.id))!;
  // Failed cleanup may still be active. Its fixed deadline must expire before
  // this fixture reuses execution capacity; it does not refund charged runtime.
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 125_000);
  await putEntity(database, 'work', { ...current, policyVersion: 'changed-policy' });
  expect((await fixture.request(`/work-items/${current.id}/delivery/build`, buildInput(source, current.revision))).status).toBe(409);
  await putEntity(database, 'work', current);
  const retry = await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/work-items/${current.id}/delivery/build`, buildInput(source, current.revision)), 201);
  expect(retry.job.engineeringCandidate).toEqual(source.receipt);
  expect(retry.job.engineeringPatchArtifactId).toBe(source.payload.patchArtifact.id);
});

test('an expired read-only integration observer does not permanently block a later observer', async () => {
  const { source, job: build } = await verifiedBuild(); let original = await claim(await integration(build));
  const intent = integrationIntent(original, source.intent.location);
  original = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${original.id}/dispatch`, { ...fence(original), integrationIntent: intent }))).job;
  original = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${original.id}/checkpoint`, { ...fence(original), status: 'uncertain', summary: 'Synthetic integration confirmation loss.' }))).job;
  let observer = await claim((await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/delivery/jobs/${original.id}/reconcile-integration`, { expectedRevision: original.revision }), 201)).job);
  await putEntity(database, 'delivery-job', { ...observer, leaseExpiresAt: new Date(Date.now() - 1).toISOString() });
  await fixture.json(await internal('/jobs'));
  observer = (await getEntity<DeliveryJob>(database, 'delivery-job', observer.id))!; expect(observer.status).toBe('uncertain');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 35_000);
  expect((await fixture.request(`/delivery/jobs/${original.id}/reconcile-integration`, { expectedRevision: original.revision })).status).toBe(201);
});

test('operator configuration changes invalidate a queued integration before any private intent is persisted', async () => {
  const { source, job: build } = await verifiedBuild(); const job = await claim(await integration(build));
  const intent = integrationIntent(job, source.intent.location);
  fixture = await createEngineeringApiFixture(database, { delivery: { ...configuration, environments: [{ ...configuration.environments[0]!, revision: 2 }] } });
  expect((await internal(`/jobs/${job.id}/dispatch`, { ...fence(job), integrationIntent: intent })).status).toBe(409);
  expect(await listEntities(database, 'delivery-integration-intent')).toHaveLength(0);
});

test('revoked engineering provenance hides derived jobs and events and invalidates existing staging preview tickets', async () => {
  const { source, job: build } = await verifiedBuild(); let integrateJob = await claim(await integration(build));
  const intent = integrationIntent(integrateJob, source.intent.location);
  integrateJob = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${integrateJob.id}/dispatch`, { ...fence(integrateJob), integrationIntent: intent }))).job;
  await fixture.json(await internal(`/jobs/${integrateJob.id}/checkpoint`, { ...fence(integrateJob), status: 'succeeded', summary: 'Synthetic integration confirmed.', integrationReceipt: integrationReceipt(integrateJob) }));
  let release = await claim((await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/delivery/jobs/${build.id}/authorize-release`, releaseInput(build)), 201)).job);
  release = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${release.id}/dispatch`, fence(release)))).job;
  await fixture.json(await internal(`/jobs/${release.id}/checkpoint`, { ...fence(release), status: 'succeeded', summary: 'Synthetic staging confirmed.', receipt: { operationId: release.operationId, scope, environmentId: release.environmentId, environmentRevision: release.environmentRevision, artifactDigest: release.output!.record.artifactDigest, authorizationId: release.authorization!.id, previousReleaseId: null, status: 'confirmed', health: 'filesystem-integrity-passed', observedAt: new Date().toISOString() } }));
  const ticket = await fixture.json<{ url: string }>(await fixture.request(`/delivery/jobs/${release.id}/preview`, {}));
  const token = new URL(ticket.url).pathname.split('/').at(-1)!;
  const previewPath = `/preview/authority?ticket=${token}&environmentId=${release.environmentId}&operationId=${release.operationId}`;
  expect((await internal(previewPath)).status).toBe(200);
  const patch = (await getEntity<ArtifactVersion>(database, 'artifact', source.payload.patchArtifact.id))!;
  const buildArtifact = (await getEntity<ArtifactVersion>(database, 'artifact', build.artifactVersionId!))!;
  expect(buildArtifact.audience).toContain('human-alex');
  await putEntity(database, 'artifact', { ...patch, audience: ['human-jordan'] });
  for (const job of [build, integrateJob, release]) expect((await fixture.request(`/delivery/jobs/${job.id}`)).status).toBe(403);
  expect((await fixture.json<{ jobs: DeliveryJob[] }>(await fixture.request('/engagements/eng-northstar/delivery'))).jobs).toHaveLength(0);
  expect((await internal(previewPath)).status).toBe(403);
  expect((await fixture.request(`/delivery/jobs/${release.id}/preview`, {})).status).toBe(403);
  const response = await fixture.request('/events?engagementId=eng-northstar'); const reader = response.body!.getReader(); let text = '';
  try { for (let count = 0; count < 150; count += 1) { const part = await reader.read(); if (part.done) break; text += new TextDecoder().decode(part.value); if (text.includes(': keepalive')) break; } }
  finally { await reader.cancel(); }
  const deliveryEvents: unknown[] = [];
  const refreshCursors: bigint[] = [];
  for (const frame of text.split('\n\n')) {
    const lines = frame.split('\n');
    const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
    if (!data) continue;
    const event = JSON.parse(data) as Record<string, unknown>;
    const eventName = lines.find((line) => line.startsWith('event:'))?.slice(6).trim() ?? 'message';
    if (eventName === 'change') {
      expect(event).toEqual({});
      expect(lines.filter((line) => line.startsWith('id:'))).toHaveLength(1);
      expect(lines.find((line) => line.startsWith('id:'))).toMatch(/^id: \d+$/);
      refreshCursors.push(BigInt(lines.find((line) => line.startsWith('id:'))!.slice(3).trim()));
    } else {
      expect(eventName).toBe('message');
      expect(typeof event['type']).toBe('string');
      if ((event['type'] as string).startsWith('delivery.')) deliveryEvents.push(event);
    }
  }
  expect(refreshCursors.length).toBeGreaterThan(0);
  // A retained replay may span more than one bounded event batch. Each hint
  // advances the cursor while carrying no hidden record payload.
  for (let index = 1; index < refreshCursors.length; index++) expect(refreshCursors[index]!).toBeGreaterThan(refreshCursors[index - 1]!);
  expect(deliveryEvents).toHaveLength(0);
}, 15_000);

test('retains concurrent human integration decisions in FIFO order and permits only the first claim', async () => {
  const first = await verifiedBuild(); const second = await verifiedBuild();
  const [left, right] = await Promise.all([integration(first.job), integration(second.job)]);
  const queued = [left, right].sort((a, b) => a.integrationQueue!.sequence - b.integrationQueue!.sequence);
  expect(queued.map(job => job.integrationQueue!.sequence)).toEqual([1, 2]);
  expect(await listEntities(database, 'delivery-integration-queue')).toHaveLength(2);
  const head = queued[0]!; const next = queued[1]!;
  const denied = await internal(`/jobs/${next.id}/claim`, { workerId });
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'INTEGRATION_WAITING' } });
  const before = (await getEntity<BudgetReservation>(database, 'budget-reservation', next.budgetReservationId!))!;
  expect(before.status).toBe('reserved');
  const running = await claim(head);
  expect((await internal(`/jobs/${next.id}/claim`, { workerId: 'another-supervisor' })).status).toBe(409);
  await fixture.json(await internal(`/jobs/${running.id}/checkpoint`, { ...fence(running), status: 'blocked', summary: 'Synthetic pre-dispatch conflict; no Git effect occurred.' }));
  expect((await claim(next)).id).toBe(next.id);
  const retained = (await getEntity<DeliveryJob>(database, 'delivery-job', next.id))!;
  expect(retained.integrationAuthorization).toEqual(next.integrationAuthorization);
  expect(retained.integrationQueue).toEqual(next.integrationQueue);
}, 20_000);

test('an uncertain integration keeps the next reviewed decision queued until its exact effect is reconciled', async () => {
  const first = await verifiedBuild(); const second = await verifiedBuild();
  let original = await claim(await integration(first.job)); const waiting = await integration(second.job);
  const intent = integrationIntent(original, first.source.intent.location);
  original = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${original.id}/dispatch`, { ...fence(original), integrationIntent: intent }))).job;
  original = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${original.id}/checkpoint`, { ...fence(original), status: 'uncertain', summary: 'The exact Git effect lost confirmation.' }))).job;
  expect((await internal(`/jobs/${waiting.id}/claim`, { workerId })).status).toBe(409);
  // The unconfirmed effect keeps its concurrency hold until its fixed lifetime ends.
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 35_000);
  let observer = (await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/delivery/jobs/${original.id}/reconcile-integration`, { expectedRevision: original.revision }), 201)).job;
  observer = await claim(observer);
  expect((await internal(`/jobs/${waiting.id}/claim`, { workerId })).status).toBe(409);
  await fixture.json(await internal(`/jobs/${observer.id}/checkpoint`, { ...fence(observer), status: 'succeeded', summary: 'The original operation did not integrate.', reconciliation: 'not-integrated' }));
  expect((await claim(waiting)).id).toBe(waiting.id);
  expect((await getEntity<DeliveryJob>(database, 'delivery-job', original.id))!.reconciliation).toBe('not-integrated');
}, 20_000);

test('withdrawing a queued decision releases only its unused reservation and preserves its human decision history', async () => {
  const first = await verifiedBuild(); const second = await verifiedBuild();
  const head = await integration(first.job); const next = await integration(second.job);
  const key = randomUUID(); const input = { expectedRevision: head.revision, reason: 'Withdraw this candidate while the team revises it.' };
  const result = await fixture.json<{ job: DeliveryJob }>(await fixture.request(`/delivery/jobs/${head.id}/cancel-integration`, input, 'POST', key));
  expect(result.job.status).toBe('cancelled'); expect(result.job.integrationAuthorization).toEqual(head.integrationAuthorization);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', head.budgetReservationId!))!.status).toBe('released');
  expect(await listEntities(database, 'delivery-integration-cancellation')).toHaveLength(1);
  expect(await fixture.json(await fixture.request(`/delivery/jobs/${head.id}/cancel-integration`, input, 'POST', key))).toEqual(result);
  expect((await internal(`/jobs/${head.id}/claim`, { workerId })).status).toBe(409);
  const running = await claim(next);
  expect((await fixture.request(`/delivery/jobs/${running.id}/cancel-integration`, { expectedRevision: running.revision, reason: 'Too late for queue withdrawal.' })).status).toBe(409);
}, 20_000);

test('waiting never renews human integration authority and expiry retires the unused queue reservation', async () => {
  const { job: build } = await verifiedBuild(); const queued = await integration(build);
  const decision = queued.integrationAuthorization!;
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse(decision.expiresAt) + 1);
  expect((await internal(`/jobs/${queued.id}/claim`, { workerId })).status).toBe(409);
  await fixture.json(await internal('/jobs'));
  const expired = (await getEntity<DeliveryJob>(database, 'delivery-job', queued.id))!;
  expect(expired.status).toBe('blocked'); expect(expired.integrationAuthorization).toEqual(decision);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', queued.budgetReservationId!))!.status).toBe('released');
});


test('retains exact pre-dispatch conflict evidence and rejects a conflict transplanted from another candidate', async () => {
  const { job: build } = await verifiedBuild(); const running = await claim(await integration(build));
  let conflict = IntegrationConflictSchema.parse({ version: 'git-integration-conflict@1', scope, repositoryId: running.repositoryId, repositoryRevision: running.repositoryRevision, candidateReceiptId: running.engineeringCandidate!.id, expectedBase: running.baseCommit, currentHead: 'd'.repeat(40), candidateCommit: running.candidateCommit, sourceDigest: running.candidate!.sourceDigest, candidateChangedPaths: ['src/client.js'], headChangedPaths: ['src/client.js'], overlappingPaths: ['src/client.js'], conflictingPaths: ['src/client.js'], observedAt: new Date().toISOString(), digest: '0'.repeat(64) });
  conflict = { ...conflict, digest: digest(integrationConflictPayload(conflict)) };
  const payload = { ...fence(running), status: 'blocked', phase: 'integration-conflict', failureCode: 'STALE_HEAD', summary: 'Authenticated conflict protocol; the actual Git adapter is tested separately.', integrationConflict: conflict };
  expect((await internal(`/jobs/${running.id}/checkpoint`, { ...payload, integrationConflict: { ...conflict, candidateReceiptId: 'another-candidate' } })).status).toBe(409);
  expect(await listEntities(database, 'delivery-integration-conflict')).toHaveLength(0);
  const result = await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${running.id}/checkpoint`, payload));
  expect(result.job.integrationConflict).toEqual(conflict);
  expect(await getEntity(database, 'delivery-integration-conflict', running.id)).toMatchObject({ record: conflict });
  expect(await listEntities(database, 'delivery-integration-intent')).toHaveLength(0);
  expect((await getEntity<WorkItem>(database, 'work', running.workItemId))!.customerAcceptance).toBe('pending');
});


async function confirmedIntegrationForBase() {
  const value = await verifiedBuild(); let job = await claim(await integration(value.job));
  const intent = integrationIntent(job, value.source.intent.location);
  job = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/dispatch`, { ...fence(job), integrationIntent: intent }))).job;
  job = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'Confirmed synthetic integration for reviewed base protocol.', integrationReceipt: integrationReceipt(job) }))).job;
  return { ...value, integrated: job };
}
const adoptionInput = (job: DeliveryJob) => ({ repositoryRevision: job.repositoryRevision, expectedBaseCommit: job.baseCommit, expectedAdoption: null, integrationJobId: job.id, reason: 'I reviewed this confirmed integration as the next engineering base; fresh work still requires its own execution and delivery decisions.' });

test('human base adoption uses pointer CAS and pins new jobs while retaining historical source and accounting', async () => {
  const value = await confirmedIntegrationForBase(); const input = adoptionInput(value.integrated); const key = randomUUID();
  const originalSpec = await getEntity<EngineeringSpec>(database, 'engineering-spec', value.source.job.specId);
  const originalJob = await getEntity(database, 'engineering-job', value.source.job.id);
  const before = await listEntities(database, 'execution-budget');
  const [first, second] = await Promise.all([
    fixture.request('/engineering/repositories/repository-1/adopt-base', input, 'POST', key),
    fixture.request('/engineering/repositories/repository-1/adopt-base', input),
  ]);
  expect([first.status, second.status].sort()).toEqual([201, 409]);
  const adopted = await (first.status === 201 ? first : second).json() as { adoption: EngineeringBaseAdoption };
  const reference = { id: adopted.adoption.id, digest: adopted.adoption.digest };
  expect(adopted.adoption).toMatchObject({ baseCommit: value.integrated.candidateCommit, previousCommit: value.integrated.baseCommit, actor: { id: 'human-alex', kind: 'human' } });
  if (first.status === 201) expect(await fixture.json(await fixture.request('/engineering/repositories/repository-1/adopt-base', input, 'POST', key), 201)).toEqual(adopted);
  expect(await listEntities(database, 'execution-budget')).toEqual(before);
  expect(await getEntity(database, 'engineering-spec', value.source.job.specId)).toEqual(originalSpec);
  expect(await getEntity(database, 'engineering-job', value.source.job.id)).toEqual(originalJob);
  const metadata = await fixture.json<{ repositories: Array<{ id: string; baseCommit: string; baseAdoption: unknown }> }>(await fixture.request('/engagements/eng-northstar/engineering'));
  expect(metadata.repositories.find(item => item.id === 'repository-1')).toMatchObject({ baseCommit: value.integrated.candidateCommit, baseAdoption: reference });
  const work = await fixture.newWork(); const admission = { ...fixture.admission(work, value.source.accepted.artifact), baseCommit: value.integrated.candidateCommit };
  expect((await fixture.request(`/work-items/${work.id}/engineering`, { ...admission, baseCommit: value.integrated.baseCommit })).status).toBe(409);
  const { job } = await fixture.json<{ job: EngineeringJob }>(await fixture.request(`/work-items/${work.id}/engineering`, admission), 201);
  const spec = (await getEntity<EngineeringSpec>(database, 'engineering-spec', job.specId))!;
  expect(spec).toMatchObject({ baseCommit: value.integrated.candidateCommit, baseAdoption: reference });
  const running = await fixture.json<{ job: EngineeringJob; attempt: { baseAdoption: unknown } }>(await fixture.internal(`/jobs/${job.id}/dispatch`, fixture.fence(job)));
  expect(running.attempt.baseAdoption).toEqual(reference);
  const authority = await fixture.json<{ authority: { baseProof: Array<{ adoption: EngineeringBaseAdoption }> } }>(await fixture.internal(`/jobs/${job.id}/authority?${fixture.query(running.job)}`));
  expect(authority.authority.baseProof.map(entry => entry.adoption.id)).toEqual([reference.id]);
  const checkpoint = await fixture.checkpointPayload(running.job);
  const saved = (await fixture.json<{ job: EngineeringJob }>(await fixture.internal(`/jobs/${job.id}/checkpoint`, checkpoint))).job;
  const prepared = await fixture.json<{ job: EngineeringJob }>(await fixture.internal(`/jobs/${job.id}/candidate-intent`, { ...fixture.fence(saved), checkpointDigest: checkpoint.checkpoint.digest }));
  const agent = (await getEntity<Membership>(database, 'membership', 'membership-atlas'))!;
  await putEntity(database, 'membership', { ...agent, revokedAt: new Date().toISOString(), revision: agent.revision + 1 });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 125_000);
  const observation = await fixture.json<{ observation: { status: string } }>(await fixture.internal(`/jobs/${prepared.job.id}/candidate-reconciliation/claim`, { workerId: fixture.fence(saved).workerId }));
  expect(observation.observation.status).toBe('running'); // Observation does not revive the removed agent’s execution authority.
}, 20_000);

test('base adoption rejects unconfirmed inputs and rechecks access on replay', async () => {
  const value = await confirmedIntegrationForBase(); const input = adoptionInput(value.integrated); const key = randomUUID();
  expect((await fixture.request('/engineering/repositories/repository-1/adopt-base', { ...input, integrationJobId: value.job.id })).status).toBe(409);
  expect((await fixture.request('/engineering/repositories/repository-1/adopt-base', { ...input, expectedBaseCommit: 'f'.repeat(40) })).status).toBe(409);
  await fixture.json(await fixture.request('/engineering/repositories/repository-1/adopt-base', input, 'POST', key), 201);
  const member = (await getEntity<Membership>(database, 'membership', 'membership-alex'))!;
  await putEntity(database, 'membership', { ...member, revokedAt: new Date().toISOString(), revision: member.revision + 1 });
  expect((await fixture.request('/engineering/repositories/repository-1/adopt-base', input, 'POST', key)).status).toBe(403);
}, 20_000);


test('conflict rework pins the reviewed current base into a fresh work revision and never accepts or starts delivery', async () => {
  const winner = await confirmedIntegrationForBase(); const loser = await verifiedBuild(); const running = await claim(await integration(loser.job));
  let conflict = IntegrationConflictSchema.parse({ version: 'git-integration-conflict@1', scope, repositoryId: running.repositoryId, repositoryRevision: running.repositoryRevision,
    candidateReceiptId: running.engineeringCandidate!.id, expectedBase: running.baseCommit, currentHead: winner.integrated.candidateCommit, candidateCommit: running.candidateCommit,
    sourceDigest: running.candidate!.sourceDigest, candidateChangedPaths: ['src/client.js'], headChangedPaths: ['src/client.js'], overlappingPaths: ['src/client.js'], conflictingPaths: [], observedAt: new Date().toISOString(), digest: '0'.repeat(64) });
  conflict = { ...conflict, digest: digest(integrationConflictPayload(conflict)) };
  const blocked = (await fixture.json<{ job: DeliveryJob }>(await internal(`/jobs/${running.id}/checkpoint`, { ...fence(running), status: 'blocked', phase: 'integration-conflict', failureCode: 'STALE_HEAD', summary: 'Synthetic changed-base observation; actual Git is independently tested.', integrationConflict: conflict }))).job;
  const { adoption } = await fixture.json<{ adoption: EngineeringBaseAdoption }>(await fixture.request('/engineering/repositories/repository-1/adopt-base', adoptionInput(winner.integrated)), 201);
  const reference = { id: adoption.id, digest: adoption.digest }; const work = (await getEntity<WorkItem>(database, 'work', loser.source.work.id))!;
  const body = { expectedRevision: blocked.revision, expectedWorkRevision: work.revision, expectedAdoption: reference, objective: 'Preserve the integrated change and implement the revised objective against the current reviewed base.', reason: 'Reviewed both source outcomes and the recorded base conflict.' };
  expect((await fixture.request(`/delivery/jobs/${blocked.id}/rework-integration`, { ...body, expectedAdoption: { ...reference, digest: 'f'.repeat(64) } })).status).toBe(409);
  const before = await listEntities(database, 'execution-budget'); const key = randomUUID();
  const changed = await fixture.json<{ workItem: WorkItem; rework: { baseCommit: string; conflictDigest: string } }>(await fixture.request(`/delivery/jobs/${blocked.id}/rework-integration`, body, 'POST', key), 201);
  expect(changed.workItem).toMatchObject({ revision: work.revision + 1, status: 'rework', customerAcceptance: 'pending', objective: body.objective, artifactVersionId: work.artifactVersionId });
  expect(changed.rework).toMatchObject({ baseCommit: adoption.baseCommit, conflictDigest: conflict.digest });
  expect(await listEntities(database, 'execution-budget')).toEqual(before);
  expect(await getEntity(database, 'delivery-job', blocked.id)).toEqual(blocked);
  expect(await fixture.json(await fixture.request(`/delivery/jobs/${blocked.id}/rework-integration`, body, 'POST', key), 201)).toEqual(changed);
  const { job } = await fixture.json<{ job: EngineeringJob }>(await fixture.request(`/work-items/${work.id}/engineering`, { ...fixture.admission(changed.workItem, loser.source.accepted.artifact), baseCommit: adoption.baseCommit }), 201);
  expect(await getEntity(database, 'engineering-spec', job.specId)).toMatchObject({ baseCommit: adoption.baseCommit, baseAdoption: reference, work: { objective: body.objective } });
}, 25_000);
