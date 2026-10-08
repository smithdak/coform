import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ArtifactVersion, BudgetReservation, EngineeringJob, SharedDocument, SubscriptionConnectionRegistration, SubscriptionConsent, WorkItem } from '../../packages/contracts/src/index.js';
import { getEntity, listEntities, type Database } from '../../packages/persistence/src/index.js';
import { selectAcceptedRequirement } from '../../apps/api/tests/fixtures/requirements.js';
import { activationDigest, type ActivationSnapshot } from '../recovery/activation-state.js';
import { activatedService } from '../recovery/activation-service.js';
import { EngineeringWorkerConfigSchema } from '../../apps/engineering-worker/src/config.js';
import type { SubscriptionInstallationRecoveryContext } from './subscription-installation.js';
import type { prepareSubscriptionEngineeringRecoverySource } from './subscription-engineering-recovery-source.js';
import type { prepareSyntheticRecoveryEngineeringCertificate } from './subscription-engineering-recovery-certificate.js';

const execute = promisify(execFile), sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
/** Real installed HTTP/broker/Git. Human commands and only model inference are
 * explicit synthetic fixture inputs; immutable history is read, never edited. */
export async function verifyRestoredSubscriptionEngineering(input: {
  installation: SubscriptionInstallationRecoveryContext; database: Database; sourceSnapshot: ActivationSnapshot;
  apiOrigin: string; cookie: string; staged: string;
  source: Awaited<ReturnType<typeof prepareSubscriptionEngineeringRecoverySource>>;
  certificate: Awaited<ReturnType<typeof prepareSyntheticRecoveryEngineeringCertificate>>;
}) {
  const { installation, database, source, certificate } = input, scope = installation.team.scope;
  const endpoint = `/api/engagements/${scope.engagementId}`;
  const request = (path: string, method = 'GET', body?: unknown) => fetch(input.apiOrigin + path, { method, redirect: 'error',
    headers: { Cookie: input.cookie, Origin: installation.origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    signal: AbortSignal.any([installation.signal, AbortSignal.timeout(5000)]), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  async function json<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await request(path, method, body); assert.ok(response.ok, `Restored engineering command ${method} ${path} returned ${response.status}`);
    const bytes = await response.text(); assert.ok(Buffer.byteLength(bytes) <= 4_000_000); return JSON.parse(bytes) as T;
  }
  const history = input.sourceSnapshot.entities.filter(value => ['subscription-admission', 'subscription-consent-version'].includes(value.kind));
  for (const original of history) assert.equal(activationDigest(await getEntity(database, original.kind, original.id)), activationDigest(original.body));
  assert.equal((await listEntities(database, 'subscription-admission')).length, 4);
  assert.equal((await listEntities(database, 'engineering-job')).length, 0);
  const consents = await listEntities<SubscriptionConsent>(database, 'subscription-consent', scope.engagementId);
  assert.equal(consents.length, 2); assert.ok(consents.every(value => !value.enabled));
  const oldReservation = installation.source.interrupted.reservation;
  async function assertOldAccounting() {
    const held = (await getEntity<BudgetReservation>(database, 'budget-reservation', oldReservation.id))!;
    assert.ok(held); assert.equal(held.deadlineAt, oldReservation.deadlineAt); assert.equal(held.attemptId, oldReservation.attemptId);
    assert.equal(held.observedMinor, null); assert.equal(held.observedRuntimeSeconds, null); assert.deepEqual(held.subscription, oldReservation.subscription);
  }
  await assertOldAccounting();
  const selected = await activatedService(input.staged, 'engineering');
  assert.equal(selected.environment.COFORM_ENGINEERING_OPENAI_API_KEY, undefined);
  assert.equal(selected.environment.OPENAI_API_KEY, undefined);
  assert.notEqual(selected.environment.COFORM_ENGINEERING_SERVICE_TOKEN, source.token);
  const worker = EngineeringWorkerConfigSchema.parse(JSON.parse(await readFile(selected.environment.COFORM_ENGINEERING_CONFIG!, 'utf8')));
  assert.equal(worker.providers?.length, 1); assert.deepEqual(worker.providers[0]!.provider, certificate.certificate.provider);
  const repository = worker.repositories.find(value => value.id === source.repositoryId)!; assert.ok(repository);
  assert.notEqual(repository.rootPath, source.repository); assert.equal(repository.baseCommit, source.baseCommit);
  const git = async (...args: string[]) => (await execute('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', repository.rootPath, ...args], {
    timeout: 10_000, maxBuffer: 2_000_000, env: { PATH: process.env['PATH'], LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' },
  })).stdout;
  assert.equal((await git('rev-parse', 'HEAD')).trim(), source.baseCommit);
  assert.equal(await readFile(join(repository.rootPath, 'src/client.js'), 'utf8'), source.initial);
  const oldService = await fetch(input.apiOrigin + '/api/internal/engineering/jobs?status=queued', { headers: { authorization: `Bearer ${source.token}` }, signal: AbortSignal.any([installation.signal, AbortSignal.timeout(5000)]), redirect: 'error' });
  assert.equal(oldService.status, 401); await oldService.arrayBuffer();
  installation.progress('prove-recovered-engineering-needs-fresh-human-consent');
  const document = (await json<{ document: SharedDocument }>(endpoint + '/documents', 'POST', { title: 'Recovered protected issue tracker source', content: '<p>Implement issue creation, editing, completion and filtering. Independent build review and delivery acceptance remain required.</p>' })).document;
  const requirements = (await json<{ artifact: ArtifactVersion }>(`/api/documents/${document.id}/accept`, 'POST', { expectedRevision: document.revision })).artifact;
  let work = (await json<{ workItem: WorkItem }>(endpoint + '/work-items', 'POST', { title: 'New work after subscription engineering recovery', objective: 'Implement the reviewed application through the protected file broker; independent verification and human acceptance are pending.', executionKind: 'engineering', assigneeId: installation.team.agent.id, inputArtifactIds: [requirements.id] })).workItem;
  work = (await selectAcceptedRequirement(request, work, { sourceArtifactId: requirements.id, condition: 'The issue tracker supports issue creation, editing, completion and filtering; verify independently before acceptance.' })).workItem;
  const admission = { expectedRevision: work.revision, repositoryId: source.repositoryId, repositoryRevision: 1, baseCommit: source.baseCommit, pathPolicyVersion: source.pathPolicy.version, runtimeId: certificate.plan.request.runtimeId, runtimeRevision: 1, requirementsArtifactId: requirements.id };
  for (const runtimeId of [source.runtimeId, admission.runtimeId]) {
    const response = await request(`/api/work-items/${work.id}/engineering`, 'POST', { ...admission, runtimeId });
    assert.ok(response.status >= 400 && response.status < 500, 'Old runtime or missing fresh consent must refuse admission'); await response.arrayBuffer();
    assert.equal((await listEntities(database, 'engineering-job')).length, 0); assert.equal((await listEntities(database, 'subscription-admission')).length, 4);
  }
  const registration = (await listEntities<SubscriptionConnectionRegistration>(database, 'subscription-connection', scope.engagementId)).find(value => value.connection.ownerId === installation.team.owner.id && value.connection.id === certificate.certificate.provider.connection.id)!;
  assert.ok(registration);
  await json(endpoint + '/subscription-connections', 'POST', { connection: certificate.certificate.provider.connection, label: 'Fresh synthetic recovered engineering account', models: [{ id: source.model, label: 'Synthetic model' }], expectedRevision: registration.revision });
  const consent = (await json<{ consent: SubscriptionConsent }>(endpoint + '/subscription-consents', 'POST', { connection: certificate.certificate.provider.connection, agentId: installation.team.agent.id, purpose: 'engineering', model: source.model,
    limits: { runtimeSeconds: 60, attempts: 1, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString(), enabled: true, expectedRevision: 0 })).consent;
  await source.host.stop();
  const profile = join(installation.base, 'synthetic-recovered-engineering-inference.json');
  await writeFile(profile, JSON.stringify({ version: 1, apiOrigin: input.apiOrigin, model: source.model, initialDigest: sha(source.initial), content: source.content }), { mode: 0o600, flag: 'wx' });
  const syntheticProcess = await source.host.restored(input.staged, profile);
  installation.progress('execute-synthetic-recovered-engineering-through-real-broker');
  const queued = (await json<{ job: EngineeringJob }>(`/api/work-items/${work.id}/engineering`, 'POST', admission)).job;
  const until = Math.min(installation.deadline, Date.now() + 65_000); let completed: EngineeringJob | undefined;
  while (Date.now() < until) {
    installation.signal.throwIfAborted(); const job = (await getEntity<EngineeringJob>(database, 'engineering-job', queued.id))!;
    assert.ok(!['blocked', 'cancelled', 'failed'].includes(job.status), 'Recovered engineering stopped before producing its candidate');
    if (job.status === 'verifying') { completed = job; break; }
    await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(completed?.candidateCommit && completed.candidateReceiptId, 'Recovered engineering did not complete in its fixed deadline');
  assert.deepEqual(completed.subscription, queued.subscription); assert.deepEqual(completed.subscription?.connection, certificate.certificate.provider.connection);
  assert.equal(completed.providerUsage?.inputTokens, 33); assert.equal(completed.providerUsage?.outputTokens, 21); assert.equal(completed.providerUsage?.costMinor, null);
  assert.equal(await git('show', `${completed.candidateCommit}:src/client.js`), source.content);
  assert.equal(sha(await git('show', `${completed.candidateCommit}:build.mjs`)), source.builderDigest);
  assert.equal((await git('rev-parse', 'HEAD')).trim(), source.baseCommit); assert.equal(await readFile(join(repository.rootPath, 'src/client.js'), 'utf8'), source.initial);
  assert.equal((await source.git('rev-parse', 'HEAD')), source.baseCommit); assert.equal(await readFile(join(source.repository, 'src/client.js'), 'utf8'), source.initial);
  const reservation = (await getEntity<BudgetReservation>(database, 'budget-reservation', completed.budgetReservationId))!;
  assert.deepEqual(reservation.subscription, completed.subscription); assert.equal(reservation.moneyStatus, 'not-applicable'); assert.equal(reservation.observedMinor, null);
  assert.equal((await getEntity<WorkItem>(database, 'work', work.id))!.customerAcceptance, 'pending');
  const calls = syntheticProcess.output().split('\n').flatMap(line => { try { const value = JSON.parse(line); return value.event === 'subscription.engineering.fixture.response' ? [value] : []; } catch { return []; } });
  assert.deepEqual(calls.map(value => ({ sequence: value.sequence, responseId: value.responseId })), [1, 2, 3].map(sequence => ({ sequence, responseId: `resp_synthetic_recovery_engineering_${sequence}` })));
  assert.equal((await listEntities(database, 'subscription-admission')).length, 5);
  for (const original of history) assert.equal(activationDigest(await getEntity(database, original.kind, original.id)), activationDigest(original.body));
  await assertOldAccounting();
  return { workId: work.id, jobId: completed.id, candidateCommit: completed.candidateCommit, candidateReceiptId: completed.candidateReceiptId,
    previousRuntimeDenied: true, missingConsentDenied: true, sourceServiceTokenDenied: true, freshConsentRevision: consent.revision, sourceAndRestoredBaseUnchanged: true, protectedBuilderDigest: source.builderDigest,
    sourceBytesDigest: sha(source.content), retainedHistoryRows: history.length, oldReservationId: oldReservation.id, originalDeadlineAt: oldReservation.deadlineAt,
    observedTokens: { input: 33, output: 21 }, costMinor: null, planAllowance: 'unreported', providerCalls: 3, realProviderCalls: 0, historicalAdmissions: 4, finalAdmissions: 5,
    syntheticProcess: syntheticProcess.identity, customerAcceptance: 'pending', buildVerification: 'not-performed-by-this-rehearsal', delivery: 'not-performed-by-this-rehearsal' };
}
