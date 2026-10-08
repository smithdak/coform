import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { ArtifactVersion, Budget, BudgetReservation, DependencyPlanDetail, Evidence, Membership, SharedDocument, WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { browserProfileDigest, browserRequirementVersions, digest, issueTrackerProfile, manifest, manifestDigest, protectedStaticProfileDigest, requiredStaticChecks, type DeliveryConfiguration, type DeliveryJob } from '@coform/delivery';
import { createApp } from '../src/app.js';
import { cedarScope, northstarScope as scope } from '../src/seed.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';

const origin = 'http://localhost:5173';
const modelToken = 'ordinary-model-service-token';
const deliveryToken = 'isolated-delivery-service-token';
const workerId = 'api-boundary-test-supervisor';
const profile = { version: 'static-campaign-verifier@1' as const, verifierActorId: 'service-delivery-verifier', requiredText: ['Approved campaign'], navigationPath: '/details.html' };
const configuration: DeliveryConfiguration = {
  repositories: [{ id: 'fixture-repository', name: 'Operator fixture repository', scope, revision: 1, baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40) }, { id: 'other-client-repository', name: 'Other client', scope: cedarScope, revision: 1 }],
  environments: [{ id: 'fixture-staging', name: 'Isolated fixture staging', scope, revision: 1, requirementVersions: [...requiredStaticChecks], planRevision: 1, policyVersion: 'local-staging@1', verificationProfileDigest: protectedStaticProfileDigest(profile), verifierActorId: profile.verifierActorId, requiredText: profile.requiredText, navigationPath: profile.navigationPath }],
  previewOrigin: 'http://127.0.0.2:3004',
};
const schema = `coform_delivery_${randomUUID().replaceAll('-', '')}`;
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let cookie: string;
async function login(token = 'delivery-alex-token') {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  expect(response.status).toBe(200); cookie = response.headers.get('set-cookie')!.split(';')[0]!;
}
async function request(path: string, method = 'GET', body?: unknown, key = randomUUID()) {
  return app.request(`/api${path}`, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(path: string, body?: unknown, key = randomUUID(), token = deliveryToken) {
  return app.request(`/api/internal/delivery${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function expectJson<T>(response: Response, status = 200): Promise<T> {
  const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(status); return result as T;
}
async function acceptedRequirements() {
  const { document } = await expectJson<{ document: SharedDocument }>(await request('/engagements/eng-northstar/documents', 'POST', { title: 'Explicit delivery requirements', content: '<p>Approved campaign must expose local navigation. Additional prose still needs human review.</p>' }), 201);
  return expectJson<{ document: SharedDocument; artifact: ArtifactVersion }>(await request(`/documents/${document.id}/accept`, 'POST', { expectedRevision: 1 }));
}
async function newWork(sourceArtifactId?: string) {
  const work = (await expectJson<{ workItem: WorkItem }>(await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Delivery boundary fixture', objective: 'Verify the declared static checks and explicitly review the staged candidate.', assigneeId: 'human-alex' }), 201)).workItem;
  // Explicit fixture business policy differs from the configured protected delivery profile.
  const businessWork = { ...work, planRevision: 7, policyVersion: 'business-review@1' };
  await putEntity(database, 'work', businessWork);
  return (await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), businessWork,
    { ...(sourceArtifactId ? { sourceArtifactId } : {}), condition: 'Independent review confirms the campaign preview button reports its promised result.' })).workItem;
}
const buildInput = (work: WorkItem, requirementsArtifactId: string) => ({ expectedRevision: work.revision, repositoryId: 'fixture-repository', environmentId: 'fixture-staging', requirementsArtifactId, baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40) });
async function queuedBuild() {
  const accepted = await acceptedRequirements(); const work = await newWork(accepted.artifact.id);
  const input = buildInput(work, accepted.artifact.id); const key = randomUUID();
  const result = await expectJson<{ job: DeliveryJob; workItem: WorkItem }>(await request(`/work-items/${work.id}/delivery/build`, 'POST', input, key), 201);
  expect(await expectJson(await request(`/work-items/${work.id}/delivery/build`, 'POST', input, key), 201)).toEqual(result);
  return { ...result, accepted };
}
const fence = (job: DeliveryJob) => ({ workerId, fencingGeneration: job.fencingGeneration });
async function claim(job: DeliveryJob) {
  return (await expectJson<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/claim`, { workerId }))).job;
}
/** These are authenticated supervisor fixtures, not proof that a real Docker build ran. */
function verifiedFixture(job: DeliveryJob, large = false) {
  const source = manifest([{ path: 'build.mjs', body: '// Explicit API protocol fixture, not an executed build.' }]);
  const candidate = { id: randomUUID(), scope, repositoryId: job.repositoryId, baseCommit: job.baseCommit, candidateCommit: job.candidateCommit, sourceDigest: manifestDigest(source), files: source, snapshotRef: 'opaque-scoped-fixture-reference' };
  const files = [{ path: 'index.html', body: '<!doctype html><h1>Approved campaign</h1><a href="/details.html">Details</a>' }, { path: 'details.html', body: large ? 'x'.repeat(3_200_000) : '<!doctype html><p>Details</p>' }];
  const entries = manifest(files); const log = 'Authenticated fixture record; actual Docker is covered by the separate delivery smoke.';
  const output = { record: { id: randomUUID(), scope, candidateId: candidate.id, sourceDigest: candidate.sourceDigest, profileVersion: 'offline-node-build@1' as const, imageDigest: 'c'.repeat(64), artifactDigest: manifestDigest(entries), files: entries, exitCode: 0 as const, logDigest: digest(log) }, files, log };
  const verification = { id: randomUUID(), scope, buildId: output.record.id, candidateId: candidate.id, artifactDigest: output.record.artifactDigest, sourceDigest: candidate.sourceDigest, profileVersion: profile.version, profileDigest: protectedStaticProfileDigest(profile), verifier: { id: profile.verifierActorId, kind: 'service' as const }, checks: requiredStaticChecks.map((requirementVersion) => ({ requirementVersion, result: 'passed' as const })), logDigest: digest('Protected fixture verification') };
  return { ...fence(job), status: 'succeeded' as const, summary: 'Authenticated protocol fixture passed its declared checks.', candidate, output, verification };
}
async function completedBuild() {
  const result = await queuedBuild(); const job = await claim(result.job); const payload = verifiedFixture(job); const key = randomUUID();
  const completed = await expectJson<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/checkpoint`, payload, key));
  expect(await expectJson(await internal(`/jobs/${job.id}/checkpoint`, payload, key))).toEqual(completed);
  return completed.job;
}
async function authorizedRelease(build: DeliveryJob) {
  const response = await request(`/delivery/jobs/${build.id}/authorize-release`, 'POST', { expectedWorkRevision: build.resultWorkRevision, environmentId: build.environmentId, expectedEnvironmentRevision: build.environmentRevision, expectedPreviousReleaseId: null, reason: 'I reviewed the exact candidate, selected requirements, and limited protected checks and authorize this local staging release.' });
  return (await expectJson<{ job: DeliveryJob }>(response, 201)).job;
}
async function dispatchedRelease() {
  const build = await completedBuild(); let job = await claim(await authorizedRelease(build));
  expect((await internal(`/jobs/${job.id}/authority?workerId=${workerId}&fencingGeneration=${job.fencingGeneration}`)).status).toBe(200);
  expect((await internal(`/jobs/${job.id}/authority?workerId=${workerId}&fencingGeneration=${job.fencingGeneration}&effect=true`)).status).toBe(409);
  job = (await expectJson<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/dispatch`, fence(job)))).job;
  expect((await internal(`/jobs/${job.id}/authority?workerId=${workerId}&fencingGeneration=${job.fencingGeneration}&effect=true`)).status).toBe(200);
  return job;
}
function receipt(job: DeliveryJob) {
  return { operationId: job.operationId!, scope, environmentId: job.environmentId, environmentRevision: job.environmentRevision, artifactDigest: job.output!.record.artifactDigest, authorizationId: job.authorization!.id, previousReleaseId: job.expectedPreviousReleaseId ?? null, status: 'confirmed' as const, health: 'filesystem-integrity-passed' as const, observedAt: new Date().toISOString() };
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken: modelToken, deliveryServiceToken: deliveryToken, delivery: configuration, sessionTokens: { 'delivery-alex-token': 'human-alex', 'delivery-jordan-token': 'human-jordan', 'delivery-morgan-token': 'human-morgan' } });
  await login();
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('source-channel membership changes preserve a dispatched staging operation as uncertain and revoke its old grant', async () => {
  const released = await dispatchedRelease();
  const artifact = (await getEntity<ArtifactVersion>(database, 'artifact', released.requirementsArtifactId))!;
  const source = (await getEntity<SharedDocument>(database, 'document', artifact.documentId!))!;
  await putEntity(database, 'document', { ...source, workItemId: 'work-discovery' });
  await expectJson(await request('/channels/channel-discovery/members', 'PATCH', { expectedRevision: 1, memberIds: ['human-alex', 'agent-analyst'] }));
  expect(await getEntity(database, 'delivery-job', released.id)).toMatchObject({ status: 'uncertain', operationId: released.operationId, authorization: released.authorization, fencingGeneration: released.fencingGeneration + 1 });
  expect(await getEntity(database, 'delivery-grant', released.grantId)).toMatchObject({ revokedAt: expect.any(String), fencingGeneration: released.fencingGeneration + 1 });
  await expectJson(await request('/channels/channel-discovery/members', 'PATCH', { expectedRevision: 2, memberIds: ['human-alex', 'human-jordan', 'agent-analyst'] }));
  expect((await internal(`/jobs/${released.id}/checkpoint`, { ...fence(released), status: 'succeeded', summary: 'Old effect cannot assert a new delivery decision.', receipt: receipt(released) })).status).toBe(409);
  expect((await internal(`/jobs/${released.id}/dispatch`, fence(released))).status).toBe(409);
}, 20_000);

test('requires the isolated supervisor credential and prevents browser or model service self-certification', async () => {
  const { job } = await queuedBuild();
  expect((await internal('/jobs', undefined, randomUUID(), modelToken)).status).toBe(401);
  expect((await internal(`/jobs/${job.id}/claim`, { workerId }, randomUUID(), modelToken)).status).toBe(401);
  expect((await request(`/internal/delivery/jobs/${job.id}/claim`, 'POST', { workerId })).status).toBe(401);
  expect((await internal(`/jobs/${job.id}/checkpoint`, verifiedFixture(job), randomUUID(), modelToken)).status).toBe(401);
  expect(await listEntities(database, 'delivery-verification')).toHaveLength(0);
});

test('accepts operator identifiers only, rejects cross-client bindings and stale requests without durable jobs', async () => {
  const accepted = await acceptedRequirements(); const work = await newWork(accepted.artifact.id); const payload = buildInput(work, accepted.artifact.id);
  expect((await request(`/work-items/${work.id}/delivery/build`, 'POST', { ...payload, rootPath: '/etc' })).status).toBe(400);
  expect((await request(`/work-items/${work.id}/delivery/build`, 'POST', { ...payload, repositoryId: 'other-client-repository' })).status).toBe(403);
  expect((await request(`/work-items/${work.id}/delivery/build`, 'POST', { ...payload, expectedRevision: work.revision + 1 })).status).toBe(409);
  expect(await listEntities(database, 'delivery-job')).toHaveLength(0);
  const { job } = await expectJson<{ job: DeliveryJob }>(await request(`/work-items/${work.id}/delivery/build`, 'POST', payload), 201);
  await login('delivery-morgan-token');
  expect((await request(`/delivery/jobs/${job.id}`)).status).toBe(403);
  expect((await request('/engagements/eng-northstar/delivery')).status).toBe(403);
});

test('rejects a selected accepted draft that would make its own work input graph cyclic', async () => {
  const work = await newWork(); const accepted = await acceptedRequirements();
  await putEntity(database, 'document', { ...accepted.document, workItemId: work.id });
  const response = await request(`/work-items/${work.id}/delivery/build`, 'POST', buildInput(work, accepted.artifact.id));
  expect(response.status).toBe(403);
  expect(await listEntities(database, 'delivery-job')).toHaveLength(0);
  expect(await getEntity<WorkItem>(database, 'work', work.id)).toEqual(work);
});

test('rechecks source audience before heartbeat replay, job reads, listing, and result publication', async () => {
  const { job: queued, accepted } = await queuedBuild(); const job = await claim(queued); const key = randomUUID();
  expect((await internal(`/jobs/${job.id}/heartbeat`, fence(job), key)).status).toBe(200);
  await putEntity(database, 'artifact', { ...accepted.artifact, audience: ['human-jordan'] });
  expect((await internal(`/jobs/${job.id}/heartbeat`, fence(job), key)).status).toBe(403);
  expect((await internal(`/jobs/${job.id}/checkpoint`, verifiedFixture(job))).status).toBe(403);
  expect((await request(`/delivery/jobs/${job.id}`)).status).toBe(403);
  const snapshot = await expectJson<{ jobs: DeliveryJob[] }>(await request('/engagements/eng-northstar/delivery'));
  expect(snapshot.jobs).toHaveLength(0);
  expect((await internal('/jobs')).status).toBe(200);
  expect((await getEntity<DeliveryJob>(database, 'delivery-job', job.id))?.status).toBe('blocked');
  expect(await listEntities(database, 'delivery-verification')).toHaveLength(0);
});

test('fences the former build worker before ownership handoff', async () => {
  const { job: queued, workItem } = await queuedBuild(); const job = await claim(queued);
  expect((await request(`/work-items/${workItem.id}`, 'PATCH', { expectedRevision: workItem.revision, assigneeId: 'human-jordan', reason: 'A human takes over the implementation.' })).status).toBe(200);
  const stopped = (await getEntity<DeliveryJob>(database, 'delivery-job', job.id))!;
  expect(stopped.fencingGeneration).toBeGreaterThan(job.fencingGeneration);
  expect((await internal(`/jobs/${job.id}/checkpoint`, verifiedFixture(job))).status).toBe(409);
  expect(await listEntities(database, 'delivery-build')).toHaveLength(0);
});

test('validates actual output and protected profile bindings before persisting immutable verification', async () => {
  const { job: queued } = await queuedBuild(); const job = await claim(queued); const fixture = verifiedFixture(job);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fixture, output: { ...fixture.output, files: [...fixture.output.files, fixture.output.files[0]] } })).status).toBe(409);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fixture, verification: { ...fixture.verification, profileDigest: 'd'.repeat(64) } })).status).toBe(409);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fixture, verification: { ...fixture.verification, checks: [] } })).status).toBe(400);
  expect(await listEntities(database, 'delivery-build')).toHaveLength(0);
  expect((await internal(`/jobs/${job.id}/checkpoint`, verifiedFixture(job, true))).status).toBe(200);
  const work = (await getEntity<WorkItem>(database, 'work', job.workItemId))!;
  expect(work.status).toBe('verifying'); expect(work.customerAcceptance).toBe('pending');
  expect(await listEntities(database, 'delivery-candidate')).toHaveLength(1);
  expect(await listEntities(database, 'delivery-build')).toHaveLength(1);
  expect(await listEntities(database, 'delivery-verification')).toHaveLength(1);
  expect(await listEntities(database, 'evidence')).toHaveLength(3);
});

test('pins browser scenarios at admission and retains exact observed logs without granting customer acceptance', async () => {
  const browserProfile = issueTrackerProfile(profile.verifierActorId);
  const browserConfiguration: DeliveryConfiguration = { ...configuration, environments: [{ id: 'fixture-staging', name: 'Browser protocol fixture', scope, revision: 1, requirementVersions: browserRequirementVersions(browserProfile), planRevision: 1, policyVersion: 'issue-tracker@1', verificationProfileDigest: browserProfileDigest(browserProfile), verifierActorId: browserProfile.verifierActorId, browserProfile }] };
  const settings = { database, webOrigin: origin, serviceToken: modelToken, deliveryServiceToken: deliveryToken, delivery: browserConfiguration, sessionTokens: { 'delivery-alex-token': 'human-alex' } };
  await expect(createApp({ ...settings, delivery: { ...browserConfiguration, environments: browserConfiguration.environments.map(environment => ({ ...environment, requirementVersions: ['issue-lifecycle@1'] })) } })).rejects.toThrow('every scenario');
  await expect(createApp({ ...settings, delivery: { ...browserConfiguration, environments: browserConfiguration.environments.map(environment => ({ ...environment, verifierActorId: 'different-verifier' })) } })).rejects.toThrow('browser identity');
  app = await createApp(settings); await login();
  const { job: queued } = await queuedBuild(); const job = await claim(queued);
  expect(job.requirementVersions).toEqual(browserRequirementVersions(browserProfile)); expect(job.verificationProfileDigest).toBe(browserProfileDigest(browserProfile));
  const fixture = verifiedFixture(job);
  // Authenticated protocol record only. Real browser behavior is exercised separately in offline Docker.
  const protectedLog = 'Explicit API protocol fixture for retained browser observations; no browser ran in this test.';
  const verification = { ...fixture.verification, profileVersion: browserProfile.version, profileDigest: browserProfileDigest(browserProfile), checks: browserRequirementVersions(browserProfile).map(requirementVersion => ({ requirementVersion, result: 'passed' as const })), logDigest: digest(protectedLog), protectedLog };
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fixture, verification: { ...verification, profileVersion: profile.version } })).status).toBe(409);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fixture, verification: { ...verification, protectedLog: undefined } })).status).toBe(400);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fixture, verification: { ...verification, protectedLog: 'Changed observations' } })).status).toBe(409);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fixture, verification: { ...verification, checks: verification.checks.slice(0, -1) } })).status).toBe(409);
  expect(await listEntities(database, 'delivery-verification')).toHaveLength(0);
  const completed = await expectJson<{ job: DeliveryJob }>(await internal(`/jobs/${job.id}/checkpoint`, { ...fixture, verification }));
  expect(completed.job.verification?.protectedLog).toBe(protectedLog);
  const work = await getEntity<WorkItem>(database, 'work', job.workItemId); expect(work?.customerAcceptance).toBe('pending');
  const evidence = await listEntities<Evidence>(database, 'evidence'); expect(evidence).toHaveLength(5);
  expect(evidence.every(item => item.purpose === 'protected-delivery' && item.evaluatorVersion.startsWith('browser-application-verifier@1:') && item.summary.includes('Protected browser check'))).toBe(true);
});

test('preserves business conditions and policy while protected checks cannot establish customer acceptance', async () => {
  const build = await completedBuild();
  const work = (await getEntity<WorkItem>(database, 'work', build.workItemId))!;
  expect(work).toMatchObject({ planRevision: 7, policyVersion: 'business-review@1', customerAcceptance: 'pending' });
  expect(work.acceptanceRequirementVersions).toEqual(work.businessBinding!.requirements.map((entry) => entry.versionId));
  expect(build).toMatchObject({ businessBinding: work.businessBinding, planRevision: 1, policyVersion: 'local-staging@1', requirementVersions: [...requiredStaticChecks] });
  const protectedEvidence = await listEntities<Evidence>(database, 'evidence');
  expect(protectedEvidence.every((entry) => entry.purpose === 'protected-delivery')).toBe(true);
  const decision = { expectedRevision: work.revision, artifactVersionId: work.artifactVersionId, evidenceIds: build.evidenceIds, outcome: 'accepted', reason: 'Protected checks alone must not satisfy the business condition.' };
  const incompleteDecision = await request(`/work-items/${work.id}/decisions`, 'POST', decision);
  expect(incompleteDecision.status).toBe(403);
  expect(await incompleteDecision.json()).toMatchObject({ error: { code: 'INDEPENDENCE_REQUIRED' } });
  expect(await listEntities(database, 'decision')).toHaveLength(0);
  await login('delivery-jordan-token');
  const incomplete = await request(`/work-items/${work.id}/evidence`, 'POST', {
    artifactVersionId: work.artifactVersionId, requirementVersion: work.acceptanceRequirementVersions[0], environment: 'Explicit synthetic API review protocol',
    evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Unanchored repository builds must not gain complete contributor provenance by selecting conditions.',
  });
  expect(incomplete.status).toBe(409);
  expect(await incomplete.json()).toMatchObject({ error: { code: 'ATTRIBUTION_INCOMPLETE' } });
  expect((await getEntity<WorkItem>(database, 'work', work.id))?.customerAcceptance).toBe('pending');
});

test('explicit replacement selection fences an active build while retaining its original conditions and charged reservation', async () => {
  const { job: queued } = await queuedBuild(); const running = await claim(queued);
  const before = (await getEntity<WorkItem>(database, 'work', running.workItemId))!;
  const binding = before.businessBinding!;
  const { workItem } = await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), before, { condition: 'The replacement business version requires a different observed preview outcome.' });
  expect(workItem.revision).toBeGreaterThan(before.revision); expect(workItem.businessBinding).not.toEqual(binding);
  expect((await internal(`/jobs/${running.id}/checkpoint`, verifiedFixture(running))).status).toBe(409);
  const stopped = (await getEntity<DeliveryJob>(database, 'delivery-job', running.id))!;
  expect(stopped.businessBinding).toEqual(binding); expect(stopped.fencingGeneration).toBeGreaterThan(running.fencingGeneration);
  const reservation = (await getEntity<BudgetReservation>(database, 'budget-reservation', running.budgetReservationId!))!;
  expect(reservation.runtimeSeconds).toBe(120);
  expect(await listEntities(database, 'requirement-acceptance')).toHaveLength(2);
  expect(await listEntities(database, 'delivery-build')).toHaveLength(0);
});

test('binds human release authority to current work, environment revision, evidence, and durable dispatch', async () => {
  const build = await completedBuild();
  const payload = { expectedWorkRevision: build.resultWorkRevision, environmentId: build.environmentId, expectedEnvironmentRevision: 2, expectedPreviousReleaseId: null, reason: 'Review the exact candidate.' };
  expect((await request(`/delivery/jobs/${build.id}/authorize-release`, 'POST', payload)).status).toBe(409);
  expect((await request(`/delivery/jobs/${build.id}/authorize-release`, 'POST', { ...payload, expectedEnvironmentRevision: 1, expectedWorkRevision: 1 })).status).toBe(409);
  const release = await claim(await authorizedRelease(build));
  expect((await internal(`/jobs/${release.id}/checkpoint`, { ...fence(release), status: 'succeeded', summary: 'Cannot bypass durable dispatch.', receipt: receipt(release) })).status).toBe(409);
  expect(await listEntities(database, 'delivery-receipt')).toHaveLength(0);
  expect((await internal(`/jobs/${release.id}/dispatch`, fence(release))).status).toBe(200);
  expect((await internal(`/jobs/${release.id}/checkpoint`, { ...fence(release), status: 'succeeded', summary: 'Wrong actual bytes.', receipt: { ...receipt(release), artifactDigest: 'e'.repeat(64) } })).status).toBe(409);
  expect((await internal(`/jobs/${release.id}/checkpoint`, { ...fence(release), status: 'succeeded', summary: 'The exact staged result was confirmed.', receipt: receipt(release) })).status).toBe(200);
  expect((await getEntity<WorkItem>(database, 'work', release.workItemId))?.customerAcceptance).toBe('pending');
  expect(await listEntities(database, 'decision')).toHaveLength(0);
});

test('reconciles an uncertain external effect under a new lease without repeating promotion', async () => {
  const released = await dispatchedRelease();
  expect((await internal(`/jobs/${released.id}/checkpoint`, { ...fence(released), status: 'uncertain', summary: 'The supervisor lost the confirmation after the pointer effect.' })).status).toBe(200);
  const uncertain = (await getEntity<DeliveryJob>(database, 'delivery-job', released.id))!;
  expect((await request(`/delivery/jobs/${released.sourceBuildJobId}/authorize-release`, 'POST', { expectedWorkRevision: released.workRevision, environmentId: released.environmentId, expectedEnvironmentRevision: 1, expectedPreviousReleaseId: null, reason: 'Must not bypass the uncertain operation.' })).status).toBe(409);
  const queued = (await expectJson<{ job: DeliveryJob }>(await request(`/delivery/jobs/${released.id}/reconcile`, 'POST', { expectedRevision: uncertain.revision }), 201)).job;
  const reconciliation = await claim(queued);
  expect(reconciliation.operationId).toBe(released.operationId);
  expect((await internal(`/jobs/${reconciliation.id}/dispatch`, fence(reconciliation))).status).toBe(409);
  expect((await internal(`/jobs/${reconciliation.id}/checkpoint`, { ...fence(reconciliation), status: 'succeeded', summary: 'Actual pointer and file integrity confirmed the original operation.', reconciliation: 'confirmed', receipt: receipt(released) })).status).toBe(200);
  expect((await getEntity<DeliveryJob>(database, 'delivery-job', released.id))?.status).toBe('succeeded');
  expect(await listEntities(database, 'delivery-receipt')).toHaveLength(1);
});

test('records observed deployment truth after work changes without reusing a stale human acceptance decision', async () => {
  const released = await dispatchedRelease();
  const changed = await expectJson<{ workItem: WorkItem }>(await request(`/work-items/${released.workItemId}`, 'PATCH', { expectedRevision: released.workRevision, assigneeId: 'human-jordan', reason: 'Change responsibility while the external result is unknown.' }));
  const current = changed;
  current.workItem = { ...current.workItem, revision: current.workItem.revision + 1, inputArtifactIds: [] };
  await putEntity(database, 'work', current.workItem);
  const uncertain = (await getEntity<DeliveryJob>(database, 'delivery-job', released.id))!;
  expect(uncertain.status).toBe('uncertain');
  const queued = (await expectJson<{ job: DeliveryJob }>(await request(`/delivery/jobs/${released.id}/reconcile`, 'POST', { expectedRevision: uncertain.revision }), 201)).job;
  const job = await claim(queued);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'The prior operation happened; the changed work still needs current acceptance.', reconciliation: 'confirmed', receipt: receipt(released) })).status).toBe(200);
  expect(await listEntities(database, 'delivery-receipt')).toHaveLength(1);
  expect(await getEntity<WorkItem>(database, 'work', released.workItemId)).toEqual(current.workItem);
  expect(current.workItem.customerAcceptance).toBe('pending');
});

test.each(['revoked', 'guest'] as const)('preview tickets use a separate host and recheck a %s requester on every asset authorization', async changedRole => {
  const job = await dispatchedRelease();
  await expectJson(await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'Confirmed fixture release.', receipt: receipt(job) }));
  await login('delivery-jordan-token');
  const ticket = await expectJson<{ url: string; expiresAt: string }>(await request(`/delivery/jobs/${job.id}/preview`, 'POST', {}));
  const url = new URL(ticket.url); expect(url.hostname).toBe('127.0.0.2');
  const token = url.pathname.split('/').at(-1)!;
  const path = `/preview/authority?ticket=${token}&environmentId=${job.environmentId}&operationId=${job.operationId}`;
  expect(await expectJson(await internal(path))).toEqual({ environmentId: job.environmentId, operationId: job.operationId, artifactDigest: job.output!.record.artifactDigest });
  expect((await internal(`${path}forged`)).status).toBe(403);
  expect((await internal(path, undefined, randomUUID(), modelToken)).status).toBe(401);
  const membership = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
  await putEntity(database, 'membership', { ...membership, ...(changedRole === 'guest' ? { role: 'guest' as const } : { revokedAt: new Date().toISOString() }), revision: membership.revision + 1 });
  expect((await internal(path)).status).toBe(403);
  expect((await request(`/delivery/jobs/${job.id}/preview`, 'POST', {})).status).toBe(403);
});

test('rejects operator preview metadata that shares the application cookie hostname', async () => {
  await expect(createApp({ database, seedSample: false, webOrigin: origin, sessionTokens: {}, delivery: { ...configuration, previewOrigin: 'http://localhost:3004' } })).rejects.toThrow('separate hostname');
  await expect(createApp({ database, seedSample: false, webOrigin: origin, sessionTokens: {}, serviceToken: modelToken, deliveryServiceToken: modelToken })).rejects.toThrow('must be distinct');
});

test('an expired reconciliation attempt does not block a later conclusive inspection or new staging authorization', async () => {
  const released = await dispatchedRelease();
  await expectJson(await internal(`/jobs/${released.id}/checkpoint`, { ...fence(released), status: 'uncertain', summary: 'Inspect the dispatched operation after a lost response.' }));
  const uncertain = (await getEntity<DeliveryJob>(database, 'delivery-job', released.id))!;
  const first = await claim((await expectJson<{ job: DeliveryJob }>(await request(`/delivery/jobs/${released.id}/reconcile`, 'POST', { expectedRevision: uncertain.revision }), 201)).job);
  await putEntity(database, 'delivery-job', { ...first, leaseExpiresAt: new Date(Date.now() - 1_000).toISOString() });
  expect((await internal('/jobs')).status).toBe(200);
  expect((await getEntity<DeliveryJob>(database, 'delivery-job', first.id))?.status).toBe('uncertain');
  // Lease expiry does not prove Docker or filesystem execution stopped. This
  // fixture advances the two fixed execution deadlines before admitting a retry.
  for (const job of [released, first]) {
    const held = (await getEntity<BudgetReservation>(database, 'budget-reservation', job.budgetReservationId!))!;
    const shift = (value: string) => new Date(Date.parse(value) - 60_000).toISOString();
    await putEntity(database, 'budget-reservation', { ...held, createdAt: shift(held.createdAt), dispatchedAt: shift(held.dispatchedAt!), deadlineAt: shift(held.deadlineAt!) });
  }
  const second = await claim((await expectJson<{ job: DeliveryJob }>(await request(`/delivery/jobs/${released.id}/reconcile`, 'POST', { expectedRevision: uncertain.revision }), 201)).job);
  await expectJson(await internal(`/jobs/${second.id}/checkpoint`, { ...fence(second), status: 'succeeded', summary: 'The operation was not promoted; a new operation may be authorized.', reconciliation: 'not-promoted' }));
  const build = (await getEntity<DeliveryJob>(database, 'delivery-job', released.sourceBuildJobId!))!;
  expect((await authorizedRelease(build)).status).toBe('queued');
});

test('embedded build bytes and preview requests honor the produced artifact audience', async () => {
  const job = await dispatchedRelease();
  await expectJson(await internal(`/jobs/${job.id}/checkpoint`, { ...fence(job), status: 'succeeded', summary: 'Confirmed isolated release fixture.', receipt: receipt(job) }));
  const artifact = (await getEntity<ArtifactVersion>(database, 'artifact', job.artifactVersionId!))!;
  await putEntity(database, 'artifact', { ...artifact, audience: artifact.audience.filter((actorId) => actorId !== 'human-jordan') });
  await login('delivery-jordan-token');
  expect((await request(`/artifacts/${artifact.id}`)).status).toBe(403);
  expect((await request(`/delivery/jobs/${job.id}`)).status).toBe(403);
  expect((await request(`/delivery/jobs/${job.id}/preview`, 'POST', {})).status).toBe(403);
  expect((await expectJson<{ jobs: DeliveryJob[] }>(await request('/engagements/eng-northstar/delivery'))).jobs).toHaveLength(0);
});

test('keeps legacy previews and original-operation observation readable while denying fresh unbound release authority', async () => {
  const released = await dispatchedRelease();
  const originalReceipt = receipt(released);
  await expectJson(await internal(`/jobs/${released.id}/checkpoint`, { ...fence(released), status: 'succeeded', summary: 'Confirmed historical release protocol fixture.', receipt: originalReceipt }));
  const work = (await getEntity<WorkItem>(database, 'work', released.workItemId))!;
  const legacyWork = { ...work, acceptanceRequirementVersions: released.requirementVersions, planRevision: released.planRevision, policyVersion: released.policyVersion };
  delete legacyWork.businessBinding; await putEntity(database, 'work', legacyWork);
  // Explicit historical-row fixture. No accepted conditions or decisions are fabricated for the old operations.
  for (const id of [released.id, released.sourceBuildJobId!]) {
    const historical = (await getEntity<DeliveryJob>(database, 'delivery-job', id))!;
    delete historical.businessBinding;
    if (historical.authorization) { delete historical.authorization.businessBinding; delete historical.authorization.workItemId; delete historical.authorization.reviewedWorkRevision; }
    await putEntity(database, 'delivery-job', historical);
  }
  expect((await request(`/delivery/jobs/${released.id}`)).status).toBe(200);
  expect((await request(`/delivery/jobs/${released.id}/preview`, 'POST', {})).status).toBe(200);
  const denied = await request(`/delivery/jobs/${released.sourceBuildJobId}/authorize-release`, 'POST', {
    expectedWorkRevision: legacyWork.revision, environmentId: released.environmentId, expectedEnvironmentRevision: released.environmentRevision,
    expectedPreviousReleaseId: released.operationId, reason: 'This new release needs an explicitly selected condition, which this old work lacks.',
  });
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'BUSINESS_BINDING_REQUIRED' } });
  const historical = (await getEntity<DeliveryJob>(database, 'delivery-job', released.id))!;
  await putEntity(database, 'delivery-job', { ...historical, status: 'uncertain', revision: historical.revision + 1 });
  const observer = await claim((await expectJson<{ job: DeliveryJob }>(await request(`/delivery/jobs/${released.id}/reconcile`, 'POST', { expectedRevision: historical.revision + 1 }), 201)).job);
  expect(observer.businessBinding).toBeUndefined();
  expect((await internal(`/jobs/${observer.id}/dispatch`, fence(observer))).status).toBe(409);
  expect((await internal(`/jobs/${observer.id}/checkpoint`, { ...fence(observer), status: 'succeeded', summary: 'An observer cannot replace the original recorded observation time.', reconciliation: 'confirmed', receipt: { ...originalReceipt, observedAt: new Date(Date.parse(originalReceipt.observedAt) + 1).toISOString() } })).status).toBe(409);
  expect((await internal(`/jobs/${observer.id}/checkpoint`, { ...fence(observer), status: 'succeeded', summary: 'Observed exact legacy release without repeating promotion.', reconciliation: 'confirmed', receipt: originalReceipt })).status).toBe(200);
  expect((await getEntity<{ record: unknown }>(database, 'delivery-receipt', released.id))?.record).toEqual(originalReceipt);
  expect(await listEntities(database, 'decision')).toHaveLength(0);
});

test('does not queue a reviewed downstream build before its prerequisite has a customer-accepted outcome', async () => {
  const requirements = await acceptedRequirements();
  const predecessor = await newWork();
  const created = (await expectJson<{ workItem: WorkItem }>(await request('/engagements/eng-northstar/work-items', 'POST', {
    title: 'Reviewed downstream build', objective: 'Wait for the independently accepted prerequisite before building.', assigneeId: 'human-alex', inputArtifactIds: [requirements.artifact.id],
  }), 201)).workItem;
  const selected = (await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), created,
    { sourceArtifactId: requirements.artifact.id, condition: 'Independent human review confirms the exact declared campaign outcome.' })).workItem;
  const proposal = await expectJson<DependencyPlanDetail>(await request('/engagements/eng-northstar/dependency-plans', 'POST', {
    expectedAcceptedRevisionId: null, changes: [{ workItemId: selected.id, expectedWorkRevision: selected.revision, dependencyIds: [predecessor.id] }], reason: 'The build depends on a customer-accepted outcome from this prerequisite.',
  }), 201);
  await expectJson(await request(`/dependency-plans/${proposal.revision.id}/decisions`, 'POST', {
    expectedRevisionDigest: proposal.revision.digest, outcome: 'accepted', reason: 'Approve the ordering while the prerequisite remains incomplete.',
  }), 201);
  const work = (await getEntity<WorkItem>(database, 'work', selected.id))!;
  const budgetsBefore = await listEntities<Budget>(database, 'execution-budget');
  // A caller's claimed review cannot replace an actual accepted predecessor.
  const response = await request(`/work-items/${work.id}/delivery/build`, 'POST', { ...buildInput(work, requirements.artifact.id), expectedPrerequisiteBindingDigest: '0'.repeat(64) });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: 'DEPENDENCY_NOT_READY' } });
  expect(await listEntities(database, 'delivery-job')).toHaveLength(0);
  expect(await getEntity<WorkItem>(database, 'work', work.id)).toEqual(work);
  expect(await listEntities<Budget>(database, 'execution-budget')).toEqual(budgetsBefore);
}, 15_000);
