import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import {
  ArtifactVersionSchema, EngineeringAdmissionRejectionSchema, EngineeringBrokerRequestSchema, EngineeringConfigurationSchema, EngineeringJobSchema,
  RepositoryCandidateReceiptSchema, WorkspaceCheckpointSchema, BudgetReconciliationSchema,
  engineeringCheckpointPayload, engineeringManifestPayload,
  type ArtifactVersion, type Budget, type BudgetReservation, type EngineeringAttempt,
  type EngineeringConfiguration, type EngineeringJob, type EngineeringObservation, type Membership, type SharedDocument, type WorkItem,
} from '@coform/contracts';
import { assertEngineeringAttemptAuthority, engineeringDigest, engineeringFileManifest, type EngineeringEligibilityInput } from '@coform/domain';
import { engineeringFixture } from '../../../packages/domain/src/engineering-fixture.js';
import { CandidatePublicationIntentSchema, engineeringCandidateRefId } from '@coform/delivery';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { selectAcceptedRequirement } from './fixtures/requirements.js';
import { createApp } from '../src/app.js';
import { cedarScope, northstarScope as scope } from '../src/seed.js';
import { githubFixture, json as remoteJson, sourceBinding, sourceCommit } from './fixtures/github-source.js';

const origin = 'http://localhost:5173';
const serviceToken = 'engineering-api-fixture-service-token';
const workerId = 'engineering-test-supervisor';
const schema = `coform_engineering_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let cookie: string;
let configuration: EngineeringConfiguration;
type Authority = EngineeringEligibilityInput & { attempt: EngineeringAttempt };
async function json<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T;
}
async function login(token = 'engineering-alex-token') {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  await json(response); cookie = response.headers.get('set-cookie')!.split(';')[0]!;
}
const request = (path: string, body?: unknown, method = body ? 'POST' : 'GET', key = randomUUID()) => app.request(`/api${path}`, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body ? { body: JSON.stringify(body) } : {}) });
const internal = (path: string, body?: unknown, key = randomUUID(), token = serviceToken) => app.request(`/api/internal/engineering${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body ? { body: JSON.stringify(body) } : {}) });
const fence = (job: EngineeringJob) => ({ workerId, fencingGeneration: job.fencingGeneration });
const query = (job: EngineeringJob) => `workerId=${workerId}&fencingGeneration=${job.fencingGeneration}`;
async function requirements() {
  const created = await json<{ document: SharedDocument }>(await request('/engagements/eng-northstar/documents', { title: 'Synthetic engineering API requirements', content: '<p>Change the fixture heading. This protocol test does not run a model or Git.</p>' }), 201);
  return json<{ artifact: ArtifactVersion; document: SharedDocument }>(await request(`/documents/${created.document.id}/accept`, { expectedRevision: 1 }));
}
async function newWork(executionKind = 'engineering', extra = {}) {
  const work = (await json<{ workItem: WorkItem }>(await request('/engagements/eng-northstar/work-items', { title: 'Engineering API fixture', objective: 'Produce an attributed source change under explicit path authority.', assigneeId: 'agent-analyst', executionKind, ...extra }), 201)).workItem;
  return (await selectAcceptedRequirement((path, method, body) => request(path.slice(4), body, method), work)).workItem;
}
const admission = (work: WorkItem, artifact: ArtifactVersion) => ({ expectedRevision: work.revision, repositoryId: configuration.repositories[0]!.id, repositoryRevision: 1, baseCommit: 'a'.repeat(40), pathPolicyVersion: configuration.repositories[0]!.pathPolicy.version, runtimeId: configuration.runtimes[0]!.id, runtimeRevision: 1, requirementsArtifactId: artifact.id });
async function queued() {
  const accepted = await requirements(); const work = await newWork(); const input = admission(work, accepted.artifact); const key = randomUUID();
  const result = await json<{ job: EngineeringJob; workItem: WorkItem }>(await request(`/work-items/${work.id}/engineering`, input, 'POST', key), 201);
  expect(await json(await request(`/work-items/${work.id}/engineering`, input, 'POST', key), 201)).toEqual(result);
  return { ...result, accepted };
}
async function running() {
  const queuedJob = await queued();
  const result = await json<{ job: EngineeringJob; attempt: EngineeringAttempt; reservation: BudgetReservation }>(await internal(`/jobs/${queuedJob.job.id}/dispatch`, fence(queuedJob.job)));
  return { ...queuedJob, ...result };
}
async function authority(job: EngineeringJob) { return (await json<{ authority: Authority }>(await internal(`/jobs/${job.id}/authority?${query(job)}`))).authority; }
async function checkpointPayload(job: EngineeringJob, body = 'export const title = "Updated fixture";') {
  const loaded = await authority(job);
  const files = [{ path: 'src/client.js', kind: 'regular' as const, body }];
  const manifest = await engineeringFileManifest(files);
  const patchBody = JSON.stringify({ profile: 'synthetic-api-protocol', files });
  const patchArtifact = ArtifactVersionSchema.parse({ id: randomUUID(), scope, workItemId: job.workItemId, revision: job.workRevision, sourceRevision: job.workRevision, contextBundleId: loaded.spec.contextBundleId, digest: await engineeringDigest(patchBody), body: patchBody, mediaType: 'application/vnd.coform.engineering-patch+json', createdBy: loaded.attempt.actor, contributors: [loaded.spec.work.accountableOwner, loaded.attempt.actor], attributionComplete: true, createdAt: new Date().toISOString(), audience: loaded.spec.outputAudience, durable: true });
  const { id: _id, status: _status, checkpointId: _checkpointId, checkpointDigest: _checkpointDigest, ...binding } = loaded.attempt;
  let checkpoint = WorkspaceCheckpointSchema.parse({ id: randomUUID(), ...binding, previousDigest: loaded.attempt.checkpointDigest ?? null, files: manifest, sourceDigest: await engineeringDigest(engineeringManifestPayload(manifest)), patchArtifactId: patchArtifact.id, patchDigest: patchArtifact.digest, contributors: patchArtifact.contributors, audience: patchArtifact.audience, durable: true, createdBy: loaded.attempt.actor, createdAt: new Date().toISOString(), digest: '0'.repeat(64) });
  checkpoint = { ...checkpoint, digest: await engineeringDigest(engineeringCheckpointPayload(checkpoint)) };
  return { ...fence(job), checkpoint, patchArtifact, files, complete: false as const };
}
async function preparedCandidate() {
  const run = await running(); const payload = await checkpointPayload(run.job);
  let job = (await json<{ job: EngineeringJob }>(await internal(`/jobs/${run.job.id}/checkpoint`, payload))).job;
  const prepared = await json<{ job: EngineeringJob; operationId: string }>(await internal(`/jobs/${job.id}/candidate-intent`, { ...fence(job), checkpointDigest: payload.checkpoint.digest }));
  job = prepared.job;
  const initial = CandidatePublicationIntentSchema.parse({ kind: 'candidate-publication', operationId: prepared.operationId, scope, repositoryId: configuration.repositories[0]!.id, repositoryRevision: 1, location: { rootPath: '/tmp/synthetic-repository', rootIdentity: 'fixture-device:1', gitDirectory: '/tmp/synthetic-repository/.git', gitIdentity: 'fixture-device:2', configuredRef: 'refs/heads/main', integrationRef: 'refs/heads/main', effectLockPath: '/tmp/synthetic-repository/.git/coform-lock', effectLockIdentity: 'fixture-device:3' }, checkpoint: payload.checkpoint, commit: { authorName: 'Fixture Agent', authorEmail: 'fixture@invalid.local', committerName: 'Trusted Fixture Service', committerEmail: 'service@invalid.local', message: 'Synthetic protocol receipt, not actual Git execution', timestamp: new Date().toISOString() }, candidateCommit: 'b'.repeat(40), candidateRefId: engineeringCandidateRefId(payload.checkpoint), createdBy: { id: 'service-engineering', kind: 'service' }, fingerprint: '0'.repeat(64) });
  const { fingerprint: _fingerprint, ...manifest } = initial;
  const intent = { ...initial, fingerprint: await engineeringDigest(JSON.stringify(manifest)) };
  const { id: _id, previousDigest: _previous, patchArtifactId: _patchId, patchDigest: _patchDigest, durable: _durable, createdBy: _creator, createdAt: _created, digest: _digest, ...binding } = payload.checkpoint;
  const receipt = RepositoryCandidateReceiptSchema.parse({ id: randomUUID(), ...binding, operationId: intent.operationId, checkpointId: payload.checkpoint.id, checkpointDigest: payload.checkpoint.digest, candidateCommit: intent.candidateCommit, candidateRefId: intent.candidateRefId, status: 'confirmed', createdBy: intent.createdBy, observedAt: new Date().toISOString() });
  return { ...run, job, payload, intent, receipt };
}
async function dispatchCandidate(result: Awaited<ReturnType<typeof preparedCandidate>>) {
  return json(await internal(`/jobs/${result.job.id}/candidate-dispatch`, { ...fence(result.job), operationId: result.intent.operationId, intent: result.intent }));
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  const fixture = await engineeringFixture(); const observedAt = new Date(Date.now() - 60_000).toISOString();
  configuration = EngineeringConfigurationSchema.parse({ repositories: [{ ...fixture.repository, scope, name: 'Explicit protocol fixture repository' }, { ...fixture.repository, id: 'foreign-repository', scope: cedarScope, name: 'Another client repository' }], runtimes: [{ ...fixture.runtime, scope }], conformance: [{ record: { ...fixture.conformance, scope, observedAt, expiresAt: new Date(Date.now() + 3600_000).toISOString(), recordedBy: { id: 'human-alex', kind: 'human' } }, evidence: fixture.conformanceEvidence.map((artifact) => ({ ...artifact, scope, createdBy: { id: 'human-alex', kind: 'human' }, audience: ['human-alex'], createdAt: observedAt })) }] });
  app = await createApp({ database, webOrigin: origin, serviceToken: 'general-service-test-token', deliveryServiceToken: 'delivery-service-test-token', engineeringServiceToken: serviceToken, engineering: configuration, sessionTokens: { 'engineering-alex-token': 'human-alex', 'engineering-morgan-token': 'human-morgan' } });
  await login();
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('channel changes stop an indirect engineering source while keeping its original uncertain effect intent', async () => {
  const prepared = await preparedCandidate(); await dispatchCandidate(prepared);
  await putEntity(database, 'document', { ...prepared.accepted.document, workItemId: 'work-discovery' });
  const intent = await getEntity(database, 'engineering-candidate-intent', prepared.intent.operationId);
  expect(intent).toMatchObject({ intent: prepared.intent });
  const changed = await request('/channels/channel-discovery/members', { expectedRevision: 1, memberIds: ['human-alex', 'agent-analyst'] }, 'PATCH');
  await json(changed);
  expect(await getEntity(database, 'engineering-job', prepared.job.id)).toMatchObject({ status: 'blocked', fencingGeneration: prepared.job.fencingGeneration + 1 });
  expect(await getEntity(database, 'engineering-attempt', prepared.job.attemptId)).toMatchObject({ status: 'uncertain' });
  expect(await getEntity(database, 'work', prepared.workItem.id)).toMatchObject({ status: 'blocked' });
  expect(await getEntity(database, 'engineering-candidate-intent', prepared.intent.operationId)).toEqual(intent);
  await json(await request('/channels/channel-discovery/members', { expectedRevision: 2, memberIds: ['human-alex', 'human-jordan', 'agent-analyst'] }, 'PATCH'));
  expect((await internal(`/jobs/${prepared.job.id}/candidate-dispatch`, { ...fence(prepared.job), operationId: prepared.intent.operationId, intent: prepared.intent })).status).toBeGreaterThanOrEqual(400);
}, 20_000);

test('isolates the supervisor credential and categorically rejects native configuration', async () => {
  expect((await internal('/jobs', undefined, randomUUID(), 'general-service-test-token')).status).toBe(401);
  expect((await internal('/jobs', undefined, randomUUID(), 'delivery-service-test-token')).status).toBe(401);
  expect((await request('/internal/engineering/jobs')).status).toBe(401);
  await expect(createApp({ database, webOrigin: origin, sessionTokens: {}, seedSample: false, engineering: { ...configuration, runtimes: [{ ...configuration.runtimes[0]!, mode: 'native' }] } })).rejects.toThrow('Native execution is unavailable');
  await expect(createApp({ database, webOrigin: origin, sessionTokens: {}, seedSample: false, engineeringServiceToken: serviceToken, serviceToken })).rejects.toThrow('must be distinct');
});

test('keeps engineering work out of the document dispatcher and requires legacy document work to select conditions', async () => {
  let work = await newWork();
  work = (await json<{ workItem: WorkItem }>(await request(`/work-items/${work.id}`, { expectedRevision: work.revision, status: 'ready' }, 'PATCH'))).workItem;
  const post = (current: WorkItem) => app.request('/api/internal/runs', { method: 'POST', headers: { Authorization: 'Bearer general-service-test-token', 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ workItemId: current.id, expectedRevision: current.revision }) });
  expect((await post(work)).status).toBe(409);
  const legacy = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
  const ready = { ...legacy, status: 'ready' as const }; await putEntity(database, 'work', ready);
  expect(ready.executionKind).toBeUndefined(); expect((await post(ready)).status).toBe(409);
  const selected = (await selectAcceptedRequirement((path, method, body) => request(path.slice(4), body, method), ready)).workItem;
  const prepared = (await json<{ workItem: WorkItem }>(await request(`/work-items/${selected.id}`, { expectedRevision: selected.revision, status: 'ready' }, 'PATCH'))).workItem;
  expect((await post(prepared)).status).toBe(201);
});

test('reserves once, charges once at dispatch, and preserves the worker and absolute deadline', async () => {
  const { job: queuedJob } = await queued();
  let account = (await listEntities<Budget>(database, 'execution-budget', scope.engagementId))[0]!;
  expect(account).toMatchObject({ reservedRuntimeSeconds: 120, consumedRuntimeSeconds: 0, reservedGenerations: 1 });
  const first = await json<{ job: EngineeringJob; reservation: BudgetReservation }>(await internal(`/jobs/${queuedJob.id}/dispatch`, fence(queuedJob)));
  const second = await json<{ job: EngineeringJob }>(await internal(`/jobs/${queuedJob.id}/dispatch`, fence(queuedJob)));
  expect(second.job.executionDeadlineAt).toBe(first.job.executionDeadlineAt);
  expect((await internal(`/jobs/${queuedJob.id}/dispatch`, { ...fence(queuedJob), workerId: 'other-worker' })).status).toBe(409);
  const heartbeat = await json<{ job: EngineeringJob }>(await internal(`/jobs/${queuedJob.id}/heartbeat`, fence(queuedJob)));
  expect(heartbeat.job.executionDeadlineAt).toBe(first.job.executionDeadlineAt);
  account = (await listEntities<Budget>(database, 'execution-budget', scope.engagementId))[0]!;
  expect(account).toMatchObject({ reservedRuntimeSeconds: 0, consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 1 });
  expect(first.reservation.moneyStatus).toBe('not-applicable');
});

async function sourceQueued() {
  const remote = githubFixture(); let status = 200; let repositoryReads = 0; let failOnRepositoryRead = Infinity;
  const audience = (await listEntities<Membership>(database, 'membership', scope.engagementId)).filter(member => !member.revokedAt && member.role !== 'guest').map(member => member.actorId);
  app = await createApp({ database, webOrigin: origin, serviceToken: 'general-service-test-token', engineeringServiceToken: serviceToken, engineering: configuration, sessionTokens: { 'engineering-alex-token': 'human-alex' }, githubSources: { bindings: [{ ...sourceBinding, audience }] }, githubCredentials: () => 'synthetic-source-test-credential-no-account', githubFetch: async (url, options) => {
    if (String(url) === `https://api.github.com/repos/${sourceBinding.owner}/${sourceBinding.repository}` && ++repositoryReads >= failOnRepositoryRead) return remoteJson({}, 503);
    return status === 200 ? remote.fetch(url, options) : remoteJson({}, status);
  } });
  await login();
  const source = await json<{ artifact: ArtifactVersion }>(await request(`/engagements/${scope.engagementId}/sources/github`, { bindingId: sourceBinding.id, path: sourceBinding.paths[0], commit: sourceCommit }), 201);
  const accepted = await requirements(); const work = await newWork('engineering', { inputArtifactIds: [source.artifact.id] });
  const { job } = await json<{ job: EngineeringJob }>(await request(`/work-items/${work.id}/engineering`, admission(work, accepted.artifact)), 201);
  return { job, setStatus: (value: number) => { status = value; }, failAfterReads: (value: number) => { repositoryReads = 0; failOnRepositoryRead = value; }, reads: () => repositoryReads };
}

test('source outage omits the queued job without fencing or charging it, permits unrelated dispatch, and resumes only with current access', async () => {
  const source = await sourceQueued(); const later = await queued();
  const reservation = await getEntity<BudgetReservation>(database, 'budget-reservation', source.job.budgetReservationId);
  source.setStatus(503);
  const listed = await json<{ jobs: EngineeringJob[] }>(await internal('/jobs?status=queued'));
  expect(listed.jobs.map(job => job.id)).toEqual([later.job.id]);
  expect(await getEntity(database, 'engineering-job', source.job.id)).toEqual(source.job);
  expect(await getEntity(database, 'budget-reservation', source.job.budgetReservationId)).toEqual(reservation);
  const key = randomUUID();
  const rejected = await json<{ error: { code: string; admission: unknown } }>(await internal(`/jobs/${source.job.id}/dispatch`, fence(source.job), key), 503);
  expect(rejected.error.code).toBe('ENGINEERING_ADMISSION_SOURCE_UNAVAILABLE');
  expect(EngineeringAdmissionRejectionSchema.parse(rejected.error.admission)).toEqual({ version: 1, status: 'not-dispatched', jobId: source.job.id, attemptId: source.job.attemptId, workerId, fencingGeneration: source.job.fencingGeneration, queuedJobDigest: await engineeringDigest(JSON.stringify(EngineeringJobSchema.parse(source.job))), sourceCode: 'GITHUB_UNAVAILABLE' });
  const stale = await json<{ error: { admission?: unknown } }>(await internal(`/jobs/${source.job.id}/dispatch`, { ...fence(source.job), fencingGeneration: source.job.fencingGeneration + 1 }), 503);
  expect(stale.error.admission).toBeUndefined();
  source.setStatus(429);
  const limited = await json<{ error: { admission: unknown } }>(await internal(`/jobs/${source.job.id}/dispatch`, fence(source.job)), 503);
  expect(EngineeringAdmissionRejectionSchema.parse(limited.error.admission).sourceCode).toBe('GITHUB_RATE_LIMIT');
  source.setStatus(503);
  expect(await getEntity(database, 'engineering-attempt', source.job.attemptId)).toBeUndefined();
  expect((await json<{ job: EngineeringJob }>(await internal(`/jobs/${later.job.id}/dispatch`, fence(later.job)))).job.status).toBe('running');
  expect(await getEntity(database, 'budget-reservation', source.job.budgetReservationId)).toEqual(reservation);
  source.setStatus(200);
  expect((await json<{ jobs: EngineeringJob[] }>(await internal('/jobs?status=queued'))).jobs.map(job => job.id)).toEqual([source.job.id]);
  const dispatched = await json<{ job: EngineeringJob }>(await internal(`/jobs/${source.job.id}/dispatch`, fence(source.job), key));
  expect(dispatched.job.status).toBe('running'); expect(dispatched.job.attemptId).toBe(source.job.attemptId);
  // A cached dispatch response whose authority is now unavailable can never
  // masquerade as proof of no dispatch, even under the same idempotency key.
  source.setStatus(503);
  const replay = await json<{ error: { code: string; admission?: unknown } }>(await internal(`/jobs/${source.job.id}/dispatch`, fence(source.job), key), 503);
  expect(replay.error.code).toBe('GITHUB_UNAVAILABLE'); expect(replay.error.admission).toBeUndefined();
  expect(await getEntity(database, 'engineering-job', source.job.id)).toEqual(dispatched.job);
}, 20_000);

test('a final source-publication outage rolls back dispatch before issuing proof of an unused reservation', async () => {
  const source = await sourceQueued();
  const reservation = await getEntity(database, 'budget-reservation', source.job.budgetReservationId);
  // Owner and agent checks succeed. The fresh publication check fails after
  // the command action, so its attempt, budget dispatch, and receipt roll back.
  source.failAfterReads(3);
  const rejected = await json<{ error: { code: string; admission: unknown } }>(await internal(`/jobs/${source.job.id}/dispatch`, fence(source.job)), 503);
  expect(source.reads()).toBe(3); expect(rejected.error.code).toBe('ENGINEERING_ADMISSION_SOURCE_UNAVAILABLE');
  expect(EngineeringAdmissionRejectionSchema.parse(rejected.error.admission).queuedJobDigest).toBe(await engineeringDigest(JSON.stringify(EngineeringJobSchema.parse(source.job))));
  expect(await getEntity(database, 'engineering-job', source.job.id)).toEqual(source.job);
  expect(await getEntity(database, 'engineering-attempt', source.job.attemptId)).toBeUndefined();
  expect(await getEntity(database, 'budget-reservation', source.job.budgetReservationId)).toEqual(reservation);
  source.failAfterReads(Infinity);
  expect((await json<{ job: EngineeringJob }>(await internal(`/jobs/${source.job.id}/dispatch`, fence(source.job)))).job.status).toBe('running');
});

test('revoked source access remains terminal and never produces a retryable dispatch rejection', async () => {
  const source = await sourceQueued(); source.setStatus(404);
  const rejection = await json<{ error: { code: string; admission?: unknown } }>(await internal(`/jobs/${source.job.id}/dispatch`, fence(source.job)), 403);
  expect(rejection.error.code).toBe('GITHUB_ACCESS_UNAVAILABLE'); expect(rejection.error.admission).toBeUndefined();
  expect((await json<{ jobs: EngineeringJob[] }>(await internal('/jobs?status=queued'))).jobs).toEqual([]);
  expect((await getEntity<EngineeringJob>(database, 'engineering-job', source.job.id))?.status).toBe('blocked');
  source.setStatus(200);
  expect((await json<{ jobs: EngineeringJob[] }>(await internal('/jobs?status=queued'))).jobs).toEqual([]);
});

test('serves the exact recorded engineering condition context under current original source access', async () => {
  const { job } = await queued();
  const result = await request(`/engineering/jobs/${job.id}/context`);
  const { spec, contextBundle } = await json<{ spec: EngineeringEligibilityInput['spec']; contextBundle: EngineeringEligibilityInput['contextBundle'] }>(result);
  expect(spec.work.businessBinding).toEqual(job.businessBinding);
  for (const selected of spec.work.businessBinding!.requirements) expect(contextBundle.sources.find((entry) => entry.id === selected.artifactVersionId)?.body).toContain('requested business outcome');
  const condition = (await getEntity<ArtifactVersion>(database, 'artifact', spec.work.businessBinding!.requirements[0]!.artifactVersionId))!;
  const source = JSON.parse(condition.body) as { source: { artifactVersionId: string } };
  const artifact = (await getEntity<ArtifactVersion>(database, 'artifact', source.source.artifactVersionId))!;
  await putEntity(database, 'artifact', { ...artifact, audience: artifact.audience.filter((actor) => actor !== 'human-alex') });
  expect((await request(`/engineering/jobs/${job.id}/context`)).status).toBe(403);
});

test('rejects stale, cross-client, unaccepted, and cyclic sources before creating an attempt', async () => {
  const accepted = await requirements(); const work = await newWork(); const input = admission(work, accepted.artifact);
  expect((await request(`/work-items/${work.id}/engineering`, { ...input, repositoryId: 'foreign-repository' })).status).toBe(403);
  expect((await request(`/work-items/${work.id}/engineering`, { ...input, baseCommit: 'c'.repeat(40) })).status).toBe(409);
  expect((await request(`/work-items/${work.id}/engineering`, { ...input, hostPath: '/etc' })).status).toBe(400);
  const unaccepted = { ...accepted.artifact, id: randomUUID() }; await putEntity(database, 'artifact', unaccepted, true);
  expect((await request(`/work-items/${work.id}/engineering`, { ...input, requirementsArtifactId: unaccepted.id })).status).toBe(409);
  await putEntity(database, 'document', { ...accepted.document, workItemId: work.id });
  expect((await request(`/work-items/${work.id}/engineering`, input)).status).toBe(403);
  expect(await listEntities(database, 'engineering-job')).toHaveLength(0);
  expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
});

test('rechecks source audience before authority, checkpoint, queued-job reads, and cached heartbeat', async () => {
  const run = await running(); const payload = await checkpointPayload(run.job); const key = randomUUID();
  await json(await internal(`/jobs/${run.job.id}/heartbeat`, fence(run.job), key));
  await putEntity(database, 'artifact', { ...run.accepted.artifact, audience: ['human-jordan'] });
  expect((await internal(`/jobs/${run.job.id}/heartbeat`, fence(run.job), key)).status).toBe(403);
  expect((await internal(`/jobs/${run.job.id}/checkpoint`, payload)).status).toBe(403);
  expect((await internal(`/jobs/${run.job.id}/authority?${query(run.job)}`)).status).toBe(403);
  expect((await request(`/engineering/jobs/${run.job.id}`)).status).toBe(403);
  expect((await json<{ jobs: EngineeringJob[] }>(await request('/engagements/eng-northstar/engineering'))).jobs).toHaveLength(0);
  await json(await internal('/jobs'));
  expect((await getEntity<EngineeringJob>(database, 'engineering-job', run.job.id))?.status).toBe('blocked');
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', run.job.budgetReservationId))?.status).toBe('uncertain');
});

test('broker requests bind current file action digest, path policy, and real reservation ownership', async () => {
  const { job } = await running(); const loaded = await authority(job);
  const { id: _id, status: _status, ...binding } = loaded.attempt;
  const action = { operation: 'repository.readFiles' as const, paths: ['src/client.js'] };
  const brokerRequest = EngineeringBrokerRequestSchema.parse({ id: randomUUID(), ...binding, operation: action.operation, expectedCheckpointDigest: null, bodyDigest: await engineeringDigest(JSON.stringify(action)) });
  expect((await internal(`/jobs/${job.id}/authority`, { request: brokerRequest, action })).status).toBe(200);
  expect((await internal(`/jobs/${job.id}/authority`, { request: brokerRequest, action: { ...action, paths: ['secret.env'] } })).status).toBe(409);
  expect((await internal(`/jobs/${job.id}/authority`, { request: { ...brokerRequest, budgetReservationId: 'forged' }, action })).status).toBe(409);
});

test('checks immutable patch attribution and anchors while keeping intermediate execution active', async () => {
  const { job } = await running(); const payload = await checkpointPayload(job); const key = randomUUID();
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...payload, complete: true })).status).toBe(400);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...payload, patchArtifact: { ...payload.patchArtifact, body: 'forged' } })).status).toBe(409);
  const result = await json<{ job: EngineeringJob }>(await internal(`/jobs/${job.id}/checkpoint`, payload, key));
  expect(await json(await internal(`/jobs/${job.id}/checkpoint`, payload, key))).toEqual(result);
  expect(result.job.status).toBe('running');
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', job.budgetReservationId))?.status).toBe('dispatched');
  expect((await internal(`/jobs/${job.id}/checkpoint`, payload)).status).toBe(409);
  const next = await checkpointPayload(result.job, 'export const title = "Second checkpoint";');
  expect((await internal(`/jobs/${job.id}/checkpoint`, next)).status).toBe(200);
});

test('requires full durable Git intent before candidate effect and validates its exact receipt', async () => {
  const run = await preparedCandidate(); const { job, receipt, intent, payload } = run;
  expect((await internal(`/jobs/${job.id}/candidate-authority?${query(job)}&operationId=${intent.operationId}`)).status).toBe(200);
  expect((await internal(`/jobs/${job.id}/candidate-authority?${query(job)}&operationId=${intent.operationId}&effect=true`)).status).toBe(409);
  expect((await internal(`/jobs/${job.id}/candidate`, { ...fence(job), receipt })).status).toBe(409);
  expect((await internal(`/jobs/${job.id}/checkpoint`, { ...payload, checkpoint: { ...payload.checkpoint, id: randomUUID() } })).status).toBe(409);
  await dispatchCandidate(run);
  expect((await internal(`/jobs/${job.id}/candidate-authority?${query(job)}&operationId=${intent.operationId}&effect=true`)).status).toBe(200);
  expect((await internal(`/jobs/${job.id}/candidate`, { ...fence(job), receipt: { ...receipt, candidateCommit: 'd'.repeat(40) } })).status).toBe(409);
  const key = randomUUID(); const result = await json<{ job: EngineeringJob }>(await internal(`/jobs/${job.id}/candidate`, { ...fence(job), receipt }, key));
  expect(await json(await internal(`/jobs/${job.id}/candidate`, { ...fence(job), receipt }, key))).toEqual(result);
  expect(result.job).toMatchObject({ status: 'verifying', candidateReceiptId: receipt.id, candidateCommit: receipt.candidateCommit });
  const work = (await getEntity<WorkItem>(database, 'work', job.workItemId))!;
  expect(work).toMatchObject({ status: 'verifying', customerAcceptance: 'pending', artifactVersionId: payload.patchArtifact.id });
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', job.budgetReservationId))?.status).toBe('reconciled');
  expect(await listEntities(database, 'decision')).toHaveLength(0);
  expect(JSON.stringify(await json(await request(`/engineering/jobs/${job.id}`)))).not.toContain('/tmp/');
  await login('engineering-morgan-token');
  expect((await request(`/engineering/candidates/${receipt.id}`)).status).toBe(403);
});

test('holds a fenced worker slot and prevents a new attempt until candidate observation resolves uncertainty', async () => {
  const run = await preparedCandidate(); await dispatchCandidate(run);
  await json(await internal(`/jobs/${run.job.id}/blocked`, { ...fence(run.job), summary: 'Synthetic lost publication response; inspect the original target.' }));
  let work = (await getEntity<WorkItem>(database, 'work', run.job.workItemId))!;
  expect((await request(`/work-items/${work.id}/engineering`, admission(work, run.accepted.artifact))).status).toBe(409);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', run.job.budgetReservationId))?.status).toBe('uncertain');
  expect((await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId })).status).toBe(409);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 125_000);
  const { observation } = await json<{ observation: EngineeringObservation }>(await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId }));
  const observer = { workerId, fencingGeneration: observation.fencingGeneration };
  const observed = await json<{ intent: unknown }>(await internal(`/jobs/${run.job.id}/candidate-reconciliation?operationId=${run.intent.operationId}&workerId=${workerId}&fencingGeneration=${observation.fencingGeneration}`));
  expect(observed.intent).toEqual(run.intent);
  await json(await internal(`/jobs/${run.job.id}/candidate-reconciliation`, { ...observer, operationId: run.intent.operationId, result: 'not-published' }));
  work = (await getEntity<WorkItem>(database, 'work', run.job.workItemId))!;
  expect((await request(`/work-items/${work.id}/engineering`, admission(work, run.accepted.artifact))).status).toBe(201);
});

test('records recovered candidate truth without repeating publication after lease expiry', async () => {
  const run = await preparedCandidate(); await dispatchCandidate(run);
  await putEntity(database, 'engineering-job', { ...run.job, leaseExpiresAt: new Date(Date.now() - 1000).toISOString() });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 125_000);
  const { observation } = await json<{ observation: EngineeringObservation }>(await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId }));
  const observer = { workerId, fencingGeneration: observation.fencingGeneration };
  await json(await internal(`/jobs/${run.job.id}/candidate-reconciliation?operationId=${run.intent.operationId}&workerId=${workerId}&fencingGeneration=${observation.fencingGeneration}`));
  expect((await internal(`/jobs/${run.job.id}/candidate-authority?${query(run.job)}&operationId=${run.intent.operationId}&effect=true`)).status).toBe(409);
  await json(await internal(`/jobs/${run.job.id}/candidate-reconciliation`, { ...observer, operationId: run.intent.operationId, result: 'confirmed', receipt: run.receipt }));
  expect((await getEntity<EngineeringJob>(database, 'engineering-job', run.job.id))?.candidateOutcome).toBe('confirmed');
  expect((await getEntity<WorkItem>(database, 'work', run.job.workItemId))?.customerAcceptance).toBe('pending');
  expect(await listEntities(database, 'engineering-candidate')).toHaveLength(1);
});

test('fences engineering on handoff and rejects prior worker replay', async () => {
  const run = await running();
  await json(await request(`/work-items/${run.job.workItemId}`, { expectedRevision: run.job.workRevision, assigneeId: 'human-alex', reason: 'Human takeover of the engineering work.' }, 'PATCH'));
  const changed = (await getEntity<EngineeringJob>(database, 'engineering-job', run.job.id))!;
  expect(changed.fencingGeneration).toBeGreaterThan(run.job.fencingGeneration);
  expect((await internal(`/jobs/${run.job.id}/heartbeat`, fence(run.job))).status).toBe(409);
  const membership = (await getEntity<Membership>(database, 'membership', 'membership-alex'))!;
  await putEntity(database, 'membership', { ...membership, revokedAt: new Date().toISOString() });
  expect((await request(`/engineering/jobs/${run.job.id}`)).status).toBe(403);
});

test('candidate observation has a separate bounded reservation and cannot reuse another observer worker', async () => {
  const run = await preparedCandidate(); await dispatchCandidate(run);
  await json(await internal(`/jobs/${run.job.id}/blocked`, { ...fence(run.job), summary: 'Unknown candidate response.' }));
  expect((await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId })).status).toBe(409);
  expect((await json<{ jobs: EngineeringJob[] }>(await internal('/jobs?status=blocked'))).jobs).toHaveLength(0);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', run.job.budgetReservationId))?.status).toBe('uncertain');
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 125_000);
  expect((await json<{ jobs: EngineeringJob[] }>(await internal('/jobs?status=blocked'))).jobs.map((job) => job.id)).toEqual([run.job.id]);
  const key = randomUUID();
  const result = await json<{ observation: EngineeringObservation }>(await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId }, key));
  expect(await json(await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId }, key))).toEqual(result);
  const held = (await getEntity<BudgetReservation>(database, 'budget-reservation', result.observation.budgetReservationId))!;
  expect(held).toMatchObject({ executionKind: 'engineering-reconcile', runtimeSeconds: 30, generationUnits: 0, workerId, status: 'dispatched' });
  expect(held.id).not.toBe(run.job.budgetReservationId);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', run.job.budgetReservationId))?.status).toBe('reconciled');
  expect((await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId: 'new-worker' })).status).toBe(409);
  expect((await internal(`/jobs/${run.job.id}/candidate-reconciliation?operationId=${run.intent.operationId}&workerId=new-worker&fencingGeneration=${result.observation.fencingGeneration}`)).status).toBe(409);
  vi.setSystemTime(Date.now() + 35_000);
  const next = await json<{ observation: EngineeringObservation }>(await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId: 'new-worker' }));
  expect(next.observation.fencingGeneration).toBeGreaterThan(result.observation.fencingGeneration);
  expect(next.observation.budgetReservationId).not.toBe(held.id);
  expect((await listEntities<Budget>(database, 'execution-budget', scope.engagementId))[0]).toMatchObject({ consumedRuntimeSeconds: 180, consumedGenerations: 1 });
});

test('an authorized observer can restore the original private intent without restoring publication authority', async () => {
  const run = await preparedCandidate();
  await json(await internal(`/jobs/${run.job.id}/blocked`, { ...fence(run.job), summary: 'Local durable intent exists but its API dispatch response was lost.' }));
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 125_000);
  const result = await json<{ observation: EngineeringObservation; intent: unknown }>(await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId }));
  expect(result.intent).toBeNull();
  const observer = { workerId, fencingGeneration: result.observation.fencingGeneration, operationId: run.intent.operationId };
  expect((await internal(`/jobs/${run.job.id}/candidate-reconciliation/intent`, { ...observer, intent: { ...run.intent, fingerprint: 'f'.repeat(64) } })).status).toBe(409);
  await json(await internal(`/jobs/${run.job.id}/candidate-reconciliation/intent`, { ...observer, intent: run.intent }));
  expect((await internal(`/jobs/${run.job.id}/candidate-authority?${query(run.job)}&operationId=${run.intent.operationId}&effect=true`)).status).toBe(409);
  const key = randomUUID(); const completed = await json(await internal(`/jobs/${run.job.id}/candidate-reconciliation`, { ...observer, result: 'confirmed', receipt: run.receipt }, key));
  expect(await json(await internal(`/jobs/${run.job.id}/candidate-reconciliation`, { ...observer, result: 'confirmed', receipt: run.receipt }, key))).toEqual(completed);
});

test('original candidate observation remains available to its requester after the executing agent loses membership', async () => {
  const run = await preparedCandidate(); await dispatchCandidate(run);
  await json(await internal(`/jobs/${run.job.id}/blocked`, { ...fence(run.job), summary: 'Unknown original publication result; only observation may recover it.' }));
  const agentMembership = (await listEntities<Membership>(database, 'membership', scope.engagementId)).find((member) => member.actorId === 'agent-analyst')!;
  await putEntity(database, 'membership', { ...agentMembership, revokedAt: new Date().toISOString() });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 125_000);
  const { observation } = await json<{ observation: EngineeringObservation }>(await internal(`/jobs/${run.job.id}/candidate-reconciliation/claim`, { workerId }));
  await json(await internal(`/jobs/${run.job.id}/candidate-reconciliation`, { workerId, fencingGeneration: observation.fencingGeneration, operationId: run.intent.operationId, result: 'confirmed', receipt: run.receipt }));
  expect((await getEntity<EngineeringJob>(database, 'engineering-job', run.job.id))?.candidateOutcome).toBe('confirmed');
  expect((await internal(`/jobs/${run.job.id}/candidate-authority?${query(run.job)}&operationId=${run.intent.operationId}&effect=true`)).status).toBe(409);
  expect((await getEntity<WorkItem>(database, 'work', run.job.workItemId))?.customerAcceptance).toBe('pending');
});

// These synthetic authority records establish admission/accounting behavior, not live provider certification.
async function configureProvider() {
  const provider = { provider: 'openai' as const, model: 'synthetic-protocol-model', maxSteps: 4, maxOutputTokens: 1024, reservationMinor: 50 };
  configuration.runtimes[0] = { ...configuration.runtimes[0]!, mode: 'provider', provider };
  const entry = configuration.conformance[0]!;
  entry.record = { ...entry.record, mode: 'provider', evidenceKind: 'provider-account', provider };
  for (const artifact of entry.evidence) {
    artifact.body = JSON.stringify({ ...JSON.parse(artifact.body), mode: 'provider', evidenceKind: 'provider-account', executionSource: 'actual-provider-session', sessionRef: 'synthetic-protocol-not-live', provider });
    artifact.digest = await engineeringDigest(artifact.body);
  }
  app = await createApp({ database, webOrigin: origin, engineeringServiceToken: serviceToken, engineering: configuration, sessionTokens: { 'engineering-alex-token': 'human-alex' } });
  await login(); return provider;
}
async function fundProvider(limitMinor = 100) {
  const budget = (await listEntities<Budget>(database, 'execution-budget', scope.engagementId))[0]!;
  await json(await request(`/engagements/${scope.engagementId}/budget/policy`, { expectedRevision: budget.revision, limitMinor, runtimeLimitSeconds: budget.runtimeLimitSeconds, generationLimit: budget.generationLimit, concurrencyLimit: budget.concurrencyLimit }, 'PUT'));
}
test('provider admission requires a monetary limit, preserves configured reservation, and rejects browser overrides', async () => {
  const provider = await configureProvider(); const accepted = await requirements(); const work = await newWork();
  const input = admission(work, accepted.artifact);
  expect((await request(`/work-items/${work.id}/engineering`, input)).status).toBe(409);
  expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
  await fundProvider();
  expect((await request(`/work-items/${work.id}/engineering`, { ...input, providerReservationMinor: 1 })).status).toBe(400);
  const { job } = await json<{ job: EngineeringJob }>(await request(`/work-items/${work.id}/engineering`, input), 201);
  expect(job).toMatchObject({ mode: 'provider', provider });
  const reservation = (await getEntity<BudgetReservation>(database, 'budget-reservation', job.budgetReservationId))!;
  expect(reservation).toMatchObject({ costMinor: 50, moneyStatus: 'reserved' });
  const dispatched = await json<{ job: EngineeringJob; attempt: EngineeringAttempt }>(await internal(`/jobs/${job.id}/dispatch`, fence(job)));
  expect(dispatched.attempt.mode).toBe('provider');
  const usage = { provider, steps: 3, inputTokens: 123, outputTokens: 45, costMinor: null };
  const reported = await json<{ job: EngineeringJob }>(await internal(`/jobs/${job.id}/provider-usage`, { ...fence(job), usage }));
  expect(reported.job.providerUsage).toEqual(usage);
  expect((await internal(`/jobs/${job.id}/provider-usage`, { ...fence(job), usage: { ...usage, costMinor: 0 } })).status).toBe(400);
  expect((await internal(`/jobs/${job.id}/provider-usage`, { ...fence(job), usage: { ...usage, outputTokens: 46 } })).status).toBe(409);
  await json(await internal(`/jobs/${job.id}/blocked`, { ...fence(job), summary: 'Synthetic provider response was interrupted; actual cost is unknown.' }));
  expect(await getEntity(database, 'budget-reservation', job.budgetReservationId)).toMatchObject({ moneyStatus: 'unknown', status: 'uncertain', costMinor: 50 });
  const report = await json<{ provider: { attempts: number; inputTokens: number; outputTokens: number; unknownChargeAttempts: number } }>(await request('/engagements/eng-northstar/report'));
  expect(report.provider).toMatchObject({ attempts: 1, inputTokens: 123, outputTokens: 45, unknownChargeAttempts: 1 });
  const charges = BudgetReconciliationSchema.parse(await json(await request('/engagements/eng-northstar/budget/reconciliation')));
  expect(charges.rows).toHaveLength(1); expect(charges.rows[0]).toMatchObject({ reservationId: job.budgetReservationId, executionId: job.id, executionKind: 'engineering', canRecord: false, status: 'uncertain' });
  const budget = (await listEntities<Budget>(database, 'execution-budget', scope.engagementId))[0]!;
  expect(budget).toMatchObject({ reservedMinor: 50, unknownUsage: true });
  const other = await newWork();
  expect((await request(`/work-items/${other.id}/engineering`, admission(other, accepted.artifact))).status).toBe(409);
});
test('a successful provider candidate retains unknown money until a separate provider receipt settles it', async () => {
  await configureProvider(); await fundProvider();
  const run = await preparedCandidate(); await dispatchCandidate(run);
  await json(await internal(`/jobs/${run.job.id}/candidate`, { ...fence(run.job), receipt: run.receipt }));
  expect(await getEntity(database, 'budget-reservation', run.job.budgetReservationId)).toMatchObject({ moneyStatus: 'unknown', status: 'reconciled', costMinor: 50 });
  expect((await listEntities<Budget>(database, 'execution-budget', scope.engagementId))[0]).toMatchObject({ reservedMinor: 50, unknownUsage: true, activeReservations: 0 });
  const charges = BudgetReconciliationSchema.parse(await json(await request('/engagements/eng-northstar/budget/reconciliation')));
  expect(charges.rows[0]).toMatchObject({ reservationId: run.job.budgetReservationId, canRecord: true });
  await json(await request('/engagements/eng-northstar/budget/provider-receipts', { expectedRevision: charges.budgetRevision, reservationId: run.job.budgetReservationId, observedMinor: 15, receiptRef: 'synthetic-engineering-final-charge' }));
  expect(await getEntity(database, 'budget-reservation', run.job.budgetReservationId)).toMatchObject({ moneyStatus: 'reported', observedMinor: 15 });
});
test('fixture reports cannot authorize provider execution even with money configured', async () => {
  const provider = await configureProvider(); await fundProvider();
  const artifact = configuration.conformance[0]!.evidence[0]!;
  artifact.body = JSON.stringify({ ...JSON.parse(artifact.body), mode: 'fixture', evidenceKind: 'fixture-protocol', executionSource: 'deterministic-fixture', sessionRef: undefined, provider: undefined });
  artifact.digest = await engineeringDigest(artifact.body);
  app = await createApp({ database, webOrigin: origin, engineeringServiceToken: serviceToken, engineering: configuration, sessionTokens: { 'engineering-alex-token': 'human-alex' } }); await login();
  const accepted = await requirements(); const work = await newWork();
  expect((await request(`/work-items/${work.id}/engineering`, admission(work, accepted.artifact))).status).toBe(403);
  expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
  expect(provider.reservationMinor).toBe(50);
});

test('subscription engineering binds its real protocol authority to owner consent and leaves monetary usage unmeasured', async () => {
  const connection = { id: 'synthetic-subscription', ownerId: 'human-alex', revision: 1, digest: 'a'.repeat(64) };
  const provider = { provider: 'openai' as const, authentication: 'chatgpt-plan' as const, model: 'synthetic-subscription-model', connection, maxSteps: 4, maxResponseBytes: 100_000 };
  configuration.runtimes[0] = { ...configuration.runtimes[0]!, mode: 'provider', provider };
  const entry = configuration.conformance[0]!;
  entry.record = { ...entry.record, mode: 'provider', evidenceKind: 'provider-account', provider };
  for (const artifact of entry.evidence) {
    artifact.body = JSON.stringify({ ...JSON.parse(artifact.body), mode: 'provider', evidenceKind: 'provider-account', executionSource: 'actual-provider-session', sessionRef: 'synthetic-subscription-protocol-not-live', provider });
    artifact.digest = await engineeringDigest(artifact.body);
  }
  let available = true;
  app = await createApp({ database, webOrigin: origin, engineeringServiceToken: serviceToken, engineering: configuration, sessionTokens: { 'engineering-alex-token': 'human-alex' }, subscriptionObserver: async () => ({ connection, status: available ? 'ready' : 'reauthorization-required', planUsageEnabled: available }) });
  await login();
  const accepted = await requirements(); const work = await newWork(); const input = admission(work, accepted.artifact); const key = randomUUID();
  expect((await request(`/work-items/${work.id}/engineering`, input, 'POST', key)).status).toBe(403);
  expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
  await json(await request('/engagements/eng-northstar/subscription-connections', { connection, label: 'Synthetic protocol account', models: [{ id: provider.model, label: 'Synthetic model' }], expectedRevision: 0 }), 201);
  await json(await request('/engagements/eng-northstar/subscription-consents', { connection, agentId: 'agent-analyst', purpose: 'engineering', model: provider.model, limits: { runtimeSeconds: 60, attempts: 3, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString(), enabled: true, expectedRevision: 0 }), 201);
  const { job } = await json<{ job: EngineeringJob }>(await request(`/work-items/${work.id}/engineering`, input, 'POST', key), 201);
  const dispatched = await json<{ attempt: EngineeringAttempt; reservation: BudgetReservation }>(await internal(`/jobs/${job.id}/dispatch`, fence(job)));
  expect(dispatched.attempt.subscription).toEqual(job.subscription);
  expect(dispatched.reservation).toMatchObject({ moneyStatus: 'not-applicable', observedMinor: null, runtimeSeconds: 60, subscription: job.subscription });
  const loaded = await authority(job);
  const { id: _id, status: _status, checkpointId: _checkpointId, checkpointDigest: _checkpointDigest, ...binding } = loaded.attempt;
  const action = { operation: 'repository.readFiles' as const, paths: ['src/client.js'] };
  const brokerRequest = EngineeringBrokerRequestSchema.parse({ id: randomUUID(), ...binding, operation: action.operation, expectedCheckpointDigest: null, bodyDigest: await engineeringDigest(JSON.stringify(action)) });
  await json(await internal(`/jobs/${job.id}/authority`, { request: brokerRequest, action }));
  const reordered = Object.fromEntries(Object.entries(loaded.reservation.subscription!).reverse());
  await expect(assertEngineeringAttemptAuthority({ ...loaded, reservation: { ...loaded.reservation, subscription: reordered as NonNullable<typeof loaded.reservation.subscription> }, request: brokerRequest, action })).resolves.toBeUndefined();
  const changed = { ...loaded.attempt.subscription!, consentDigest: 'b'.repeat(64) };
  await expect(assertEngineeringAttemptAuthority({ ...loaded, attempt: { ...loaded.attempt, subscription: changed }, request: { ...brokerRequest, subscription: changed }, action })).rejects.toThrow('exact admitted subscription');
  await json(await internal(`/jobs/${job.id}/provider-usage`, { ...fence(job), usage: { provider, steps: 1, inputTokens: 11, outputTokens: 7, costMinor: null } }));
  const report = await json<{ provider: unknown }>(await request('/engagements/eng-northstar/report'));
  expect(report.provider).toMatchObject({ subscriptionAttempts: 1, inputTokens: 11, outputTokens: 7, observedMinor: null });
  available = false;
  expect((await request(`/work-items/${work.id}/engineering`, input, 'POST', key)).status).toBe(403);
  expect((await internal(`/jobs/${job.id}/authority`, { request: brokerRequest, action })).status).toBe(403);
  expect((await getEntity<WorkItem>(database, 'work', job.workItemId))!.customerAcceptance).toBe('pending');
});
