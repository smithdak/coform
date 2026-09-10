import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ArtifactVersion, BudgetProjection, SharedDocument, WorkItem } from '../packages/contracts/src/index.js';
import type { DeliveryJob, EnvironmentRegistration } from '../packages/delivery/src/index.js';

const base = process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001';
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(base).hostname), 'This synthetic acceptance script requires the configured local API');
const origin = process.env['COFORM_TEST_ORIGIN'] ?? new URL(base).origin;
const fixture = JSON.parse(await readFile('data/delivery/fixture.json', 'utf8')) as {
  description: string; scope: { engagementId: string }; repositoryId: string; environmentId: string;
  baseCommit: string; candidateCommit: string; requirementsContent: string;
  profile: { verifierActorId: string; requiredText: string[]; navigationPath: string };
};
assert.ok(fixture.description.startsWith('Synthetic client source'), 'Only the installation-created synthetic fixture may be promoted by this smoke test');
const access = JSON.parse(await readFile('data/local-access.json', 'utf8')) as { tokens: { alex: string } };
const login = await fetch(`${base}/api/auth/session`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: access.tokens.alex }), signal: AbortSignal.timeout(15_000) });
assert.equal(login.status, 200, 'The synthetic human session must authenticate');
const cookie = login.headers.get('set-cookie')?.split(';')[0];
assert.ok(cookie);
async function request<T>(path: string, method = 'GET', body?: unknown, key = randomUUID()): Promise<T> {
  const response = await fetch(`${base}${path}`, { method, headers: { Cookie: cookie!, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000) });
  const result: unknown = await response.json();
  assert.ok(response.ok, `${path} returned ${response.status}: ${JSON.stringify(result)}`);
  return result as T;
}
async function completedJob(id: string): Promise<DeliveryJob> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const { job } = await request<{ job: DeliveryJob }>(`/api/delivery/jobs/${id}`);
    if (job.status === 'succeeded') return job;
    assert.ok(!['blocked', 'uncertain', 'cancelled'].includes(job.status), `Delivery job ${job.id}: ${job.failureCode ?? job.status}: ${job.summary}`);
    await sleep(1_000);
  }
  throw new Error(`Delivery job ${id} did not finish within two minutes; confirm the host supervisor is running`);
}

const label = `Local delivery verification ${randomUUID().slice(0, 8)}`;
const budgetBefore = await request<BudgetProjection>(`/api/engagements/${fixture.scope.engagementId}/budget`);
const { document } = await request<{ document: SharedDocument }>(`/api/engagements/${fixture.scope.engagementId}/documents`, 'POST', { title: `${label} requirements`, content: fixture.requirementsContent });
const { artifact: requirements } = await request<{ artifact: ArtifactVersion }>(`/api/documents/${document.id}/accept`, 'POST', { expectedRevision: document.revision });
const { workItem } = await request<{ workItem: WorkItem }>(`/api/engagements/${fixture.scope.engagementId}/work-items`, 'POST', { title: label, objective: 'Verify the configured synthetic local Git candidate through the real isolated Node build, independent protected checks, explicit test-session release authorization, and private staging preview. No model or external client publication is requested.', assigneeId: 'human-alex', inputArtifactIds: [requirements.id] });
const buildCommand = { expectedRevision: workItem.revision, repositoryId: fixture.repositoryId, environmentId: fixture.environmentId, requirementsArtifactId: requirements.id, baseCommit: fixture.baseCommit, candidateCommit: fixture.candidateCommit };
const buildKey = randomUUID();
const { job: queuedBuild } = await request<{ job: DeliveryJob }>(`/api/work-items/${workItem.id}/delivery/build`, 'POST', buildCommand, buildKey);
const duplicateBuild = await request<{ job: DeliveryJob }>(`/api/work-items/${workItem.id}/delivery/build`, 'POST', buildCommand, buildKey);
assert.equal(duplicateBuild.job.id, queuedBuild.id, 'An idempotent human command must not create duplicate builds');
console.log(JSON.stringify({ event: 'delivery.verification.build-requested', workItemId: workItem.id, jobId: queuedBuild.id }));
const build = await completedJob(queuedBuild.id);
assert.ok(build.candidate && build.output && build.verification && build.artifactVersionId && build.evidenceIds?.length && build.resultWorkRevision);
assert.equal(build.candidate.candidateCommit, fixture.candidateCommit);
assert.equal(build.candidate.baseCommit, fixture.baseCommit);
assert.equal(build.verification.verifier.kind, 'service');
assert.equal(build.verification.verifier.id, fixture.profile.verifierActorId);
assert.equal(build.verification.artifactDigest, build.output.record.artifactDigest);
for (const required of fixture.profile.requiredText) assert.ok(build.output.files.find((file) => file.path === 'index.html')?.body.includes(required));

type DeliverySnapshot = { jobs: DeliveryJob[]; environments: EnvironmentRegistration[]; activeReleases: Array<{ environmentId: string; releaseId: string }> };
const delivery = await request<DeliverySnapshot>(`/api/engagements/${fixture.scope.engagementId}/delivery`);
assert.equal(delivery.jobs.filter((job) => job.workItemId === workItem.id && job.kind === 'build').length, 1);
const environment = delivery.environments.find((entry) => entry.id === fixture.environmentId);
assert.ok(environment);
const previous = delivery.activeReleases.find((entry) => entry.environmentId === environment.id)?.releaseId ?? null;
const releaseCommand = { expectedWorkRevision: build.resultWorkRevision, environmentId: environment.id, expectedEnvironmentRevision: environment.revision, expectedPreviousReleaseId: previous, reason: 'Synthetic local acceptance test: authorize only this exact verified Git candidate and immutable artifact into the installation-created private staging fixture. This is not client acceptance or an external deployment.' };
const releaseKey = randomUUID();
const { job: queuedRelease } = await request<{ job: DeliveryJob }>(`/api/delivery/jobs/${build.id}/authorize-release`, 'POST', releaseCommand, releaseKey);
assert.equal((await request<{ job: DeliveryJob }>(`/api/delivery/jobs/${build.id}/authorize-release`, 'POST', releaseCommand, releaseKey)).job.id, queuedRelease.id);
console.log(JSON.stringify({ event: 'delivery.verification.release-requested', jobId: queuedRelease.id }));
const release = await completedJob(queuedRelease.id);
assert.ok(release.receipt && release.authorization);
assert.ok(build.budgetReservationId && build.executionDeadlineAt && release.budgetReservationId && release.executionDeadlineAt, 'Both execution stages must retain their fixed reservation binding');
assert.notEqual(build.budgetReservationId, release.budgetReservationId);
assert.equal(release.receipt.operationId, release.id);
assert.equal(release.receipt.authorizationId, release.authorization.id);
assert.equal(release.receipt.previousReleaseId, previous);
assert.equal(release.receipt.artifactDigest, build.output.record.artifactDigest);

const preview = await request<{ url: string; expiresAt: string }>(`/api/delivery/jobs/${release.id}/preview`, 'POST', {});
const previewOrigin = new URL(preview.url).origin;
assert.equal(new URL(preview.url).hostname, '127.0.0.2');
assert.notEqual(new URL(base).hostname, new URL(preview.url).hostname);
assert.equal((await fetch(previewOrigin)).status, 403, 'The preview requires its own short-lived scope ticket');
const opened = await fetch(preview.url, { redirect: 'manual' });
assert.equal(opened.status, 303);
const previewCookie = opened.headers.get('set-cookie')?.split(';')[0];
assert.ok(previewCookie);
assert.ok(opened.headers.get('set-cookie')?.includes('HttpOnly'));
for (const file of build.output.files) {
  const served: Response = await fetch(`${previewOrigin}/${file.path}`, { headers: { Cookie: previewCookie } });
  assert.equal(served.status, 200, `The confirmed release must serve ${file.path}`);
  assert.equal(served.headers.get('cache-control'), 'no-store');
  assert.equal(createHash('sha256').update(await served.text()).digest('hex'), createHash('sha256').update(file.body).digest('hex'), `Served ${file.path} must match the immutable verified bytes`);
}
const snapshot = await request<{ workItems: WorkItem[]; runs: Array<{ workItemId: string }> }>(`/api/engagements/${fixture.scope.engagementId}`);
assert.equal(snapshot.workItems.find((work) => work.id === workItem.id)?.status, 'verifying', 'Staging authorization must leave customer review open');
assert.equal(snapshot.workItems.find((work) => work.id === workItem.id)?.customerAcceptance, 'pending', 'A staging release is not customer acceptance');
assert.equal(snapshot.runs.filter((run) => run.workItemId === workItem.id).length, 0, 'The delivery path must not invoke a model run');
const budgetAfter = await request<BudgetProjection>(`/api/engagements/${fixture.scope.engagementId}/budget`);
assert.equal(budgetAfter.budget.consumedRuntimeSeconds - budgetBefore.budget.consumedRuntimeSeconds, 150, 'Charge one 120-second build allowance and one 30-second release allowance');
assert.equal(budgetAfter.budget.consumedGenerations - budgetBefore.budget.consumedGenerations, 1, 'The build consumes one attempt; release and command replays cannot consume another');
assert.equal(budgetAfter.budget.activeReservations, budgetBefore.budget.activeReservations, 'Both completed stages release their execution slots');
assert.equal(budgetAfter.unknownMoneyReservations, budgetBefore.unknownMoneyReservations, 'Local delivery cannot invent or clear a model provider charge');
const evidence = {
  verifiedAt: new Date().toISOString(), status: 'passed', syntheticFixture: true, externalDeployment: false,
  workItemId: workItem.id, requirementsArtifactId: requirements.id, requirementsDigest: requirements.digest,
  buildJobId: build.id, releaseJobId: release.id, baseCommit: build.candidate.baseCommit, candidateCommit: build.candidate.candidateCommit,
  sourceDigest: build.candidate.sourceDigest, artifactDigest: build.output.record.artifactDigest,
  verifierProfileDigest: build.verification.profileDigest, evidenceIds: build.evidenceIds,
  authorizationId: release.authorization.id, operationId: release.receipt.operationId, previewOrigin,
  budget: { id: budgetAfter.budget.id, buildReservationId: build.budgetReservationId, releaseReservationId: release.budgetReservationId, chargedRuntimeSeconds: 150, consumedAttempts: 1, activeReservations: budgetAfter.budget.activeReservations, historicalUsage: budgetAfter.budget.historicalUsage },
  checks: ['New synthetic work and accepted requirements', 'Idempotent build request', 'Actual Git candidate built inside offline Docker', 'Independent protected HTTP checks', 'Explicit synthetic human-session staging authorization', 'Idempotent release request', 'Durable dispatch and exact filesystem receipt', 'Unauthenticated preview denied', 'Separate cookie host and HttpOnly preview ticket', 'Every served asset matches its immutable digest', 'Work remains verifying with customer acceptance pending', 'No model run', 'Durable runtime and attempt charged once; completed slots released'],
};
await mkdir('artifacts', { recursive: true });
await writeFile('artifacts/delivery-verification.json', `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
