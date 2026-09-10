import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  ArtifactVersionSchema, EngineeringBrokerRequestSchema, EngineeringConfigurationSchema,
  RepositoryCandidateReceiptSchema, WorkspaceCheckpointSchema,
  engineeringCheckpointPayload, engineeringManifestPayload,
  type ArtifactVersion, type Budget, type BudgetReservation, type EngineeringAttempt,
  type EngineeringConfiguration, type EngineeringJob, type Membership, type SharedDocument, type WorkItem,
} from '@coform/contracts';
import { engineeringDigest, engineeringFileManifest, type EngineeringEligibilityInput } from '@coform/domain';
import { engineeringFixture } from '../../../../packages/domain/src/engineering-fixture.js';
import { CandidatePublicationIntentSchema, engineeringCandidateRefId, type DeliveryConfiguration } from '@coform/delivery';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../../src/app.js';
import { selectAcceptedRequirement } from './requirements.js';
import { cedarScope, northstarScope as scope } from '../../src/seed.js';


/** Authenticated service protocol fixture only; it does not execute Git, Docker, or a provider. */
export async function createEngineeringApiFixture(database: Database, options: { delivery?: DeliveryConfiguration } = {}) {
const origin = 'http://localhost:5173';
const serviceToken = 'engineering-api-fixture-service-token';
const workerId = 'engineering-test-supervisor';
let app: Awaited<ReturnType<typeof createApp>>; let cookie: string;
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
type PreparedAdmission = { workItem: WorkItem; accepted: Awaited<ReturnType<typeof requirements>>; expectedPrerequisiteBindingDigest: string };
async function queued(prepared?: PreparedAdmission) {
  const accepted = prepared?.accepted ?? await requirements(); const work = prepared?.workItem ?? await newWork();
  const input = { ...admission(work, accepted.artifact), ...(prepared ? { expectedPrerequisiteBindingDigest: prepared.expectedPrerequisiteBindingDigest } : {}) }; const key = randomUUID();
  const result = await json<{ job: EngineeringJob; workItem: WorkItem }>(await request(`/work-items/${work.id}/engineering`, input, 'POST', key), 201);
  expect(await json(await request(`/work-items/${work.id}/engineering`, input, 'POST', key), 201)).toEqual(result);
  return { ...result, accepted };
}
async function running(prepared?: PreparedAdmission) {
  const queuedJob = await queued(prepared);
  const result = await json<{ job: EngineeringJob; attempt: EngineeringAttempt; reservation: BudgetReservation }>(await internal(`/jobs/${queuedJob.job.id}/dispatch`, fence(queuedJob.job)));
  return { ...queuedJob, ...result };
}
async function authority(job: EngineeringJob) { return (await json<{ authority: Authority }>(await internal(`/jobs/${job.id}/authority?${query(job)}`))).authority; }
async function checkpointPayload(job: EngineeringJob, body = 'export const title = "Updated fixture";') {
  const loaded = await authority(job);
  const files = [{ path: 'src/client.js', kind: 'regular' as const, body }];
  const manifest = await engineeringFileManifest(files);
  const patchBody = JSON.stringify({ profile: 'synthetic-api-protocol', files });
  const patchArtifact = ArtifactVersionSchema.parse({ id: randomUUID(), scope, workItemId: job.workItemId, revision: job.workRevision, sourceRevision: job.workRevision, contextBundleId: loaded.spec.contextBundleId, ...(loaded.spec.work.prerequisiteBinding ? { prerequisiteBinding: loaded.spec.work.prerequisiteBinding } : {}), digest: await engineeringDigest(patchBody), body: patchBody, mediaType: 'application/vnd.coform.engineering-patch+json', createdBy: loaded.attempt.actor, contributors: [loaded.spec.work.accountableOwner, loaded.attempt.actor], attributionComplete: true, createdAt: new Date().toISOString(), audience: loaded.spec.outputAudience, durable: true });
  const { id: _id, status: _status, checkpointId: _checkpointId, checkpointDigest: _checkpointDigest, ...binding } = loaded.attempt;
  let checkpoint = WorkspaceCheckpointSchema.parse({ id: randomUUID(), ...binding, previousDigest: loaded.attempt.checkpointDigest ?? null, files: manifest, sourceDigest: await engineeringDigest(engineeringManifestPayload(manifest)), patchArtifactId: patchArtifact.id, patchDigest: patchArtifact.digest, contributors: patchArtifact.contributors, audience: patchArtifact.audience, durable: true, createdBy: loaded.attempt.actor, createdAt: new Date().toISOString(), digest: '0'.repeat(64) });
  checkpoint = { ...checkpoint, digest: await engineeringDigest(engineeringCheckpointPayload(checkpoint)) };
  return { ...fence(job), checkpoint, patchArtifact, files, complete: false as const };
}
async function preparedCandidate(admittedSelection?: PreparedAdmission) {
  const run = await running(admittedSelection); const payload = await checkpointPayload(run.job);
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
  const fixture = await engineeringFixture(); const observedAt = new Date(Date.now() - 60_000).toISOString();
  configuration = EngineeringConfigurationSchema.parse({ repositories: [{ ...fixture.repository, scope, name: 'Explicit protocol fixture repository' }, { ...fixture.repository, id: 'foreign-repository', scope: cedarScope, name: 'Another client repository' }], runtimes: [{ ...fixture.runtime, scope }], conformance: [{ record: { ...fixture.conformance, scope, observedAt, expiresAt: new Date(Date.now() + 3600_000).toISOString(), recordedBy: { id: 'human-alex', kind: 'human' } }, evidence: fixture.conformanceEvidence.map((artifact) => ({ ...artifact, scope, createdBy: { id: 'human-alex', kind: 'human' }, audience: ['human-alex'], createdAt: observedAt })) }] });
  app = await createApp({ database, webOrigin: origin, serviceToken: 'general-service-test-token', deliveryServiceToken: 'delivery-service-test-token', engineeringServiceToken: serviceToken, engineering: configuration, ...(options.delivery ? { delivery: options.delivery } : {}), sessionTokens: { 'engineering-alex-token': 'human-alex', 'engineering-jordan-token': 'human-jordan', 'engineering-morgan-token': 'human-morgan' } });
  await login();
  return { app, configuration, login, request, internal, json, requirements, newWork, admission, queued, running, authority, checkpointPayload, preparedCandidate, dispatchCandidate, fence, query };
}
