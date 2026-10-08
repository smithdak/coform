import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { BudgetReservation, EngineeringJob, Scope, WorkItem } from '../../packages/contracts/src/index.js';
import { getEntity, listEntities, type Database } from '../../packages/persistence/src/index.js';
import { browserProfileDigest, browserRequirementVersions, issueTrackerProfile, type DeliveryConfiguration, type DeliveryJob } from '../../packages/delivery/src/index.js';
import { createDeliveryApi, type DeliveryApi } from '../../apps/delivery-worker/src/api.js';
import { DeliveryWorkerConfigSchema } from '../../apps/delivery-worker/src/config.js';
import { createDeliveryWorker } from '../../apps/delivery-worker/src/worker.js';
import { createPreviewServer } from '../../apps/delivery-worker/src/preview.js';

export const subscriptionBuildImage = 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e';
type Request = (path: string, method?: string, body?: unknown) => Promise<Response>;

/** Optional actual offline build/browser/Git/staging continuation of the same
 * subscription candidate. Human-role commands remain explicitly synthetic. */
export async function prepareSubscriptionEngineeringDelivery(input: { base: string; scope: Scope; repositoryId: string; repositoryPath: string; baseCommit: string }) {
  const { base, scope, repositoryId, repositoryPath, baseCommit } = input;
  const token = randomUUID(), environmentId = `subscription-staging-${randomUUID()}`;
  const profile = issueTrackerProfile(`service-subscription-verifier-${randomUUID()}`);
  const policy = { revision: 1, requirementVersions: browserRequirementVersions(profile), planRevision: 1, policyVersion: 'subscription-staging@1', verificationProfileDigest: browserProfileDigest(profile) };
  let api: DeliveryApi, worker: ReturnType<typeof createDeliveryWorker>;
  const preview = createPreviewServer({ host: '127.0.0.2', port: 0, authorize: value => api.previewAuthority(value), readActive: id => worker.readActive(id) });
  try { await new Promise<void>((done, reject) => { preview.once('error', reject); preview.listen(0, '127.0.0.2', done); }); }
  catch (error) { preview.close(); throw error; }
  const address = preview.address(); assert.ok(address && typeof address !== 'string'); const port = address.port, previewOrigin = `http://127.0.0.2:${port}`;
  const configuration: DeliveryConfiguration = {
    repositories: [{ id: repositoryId, name: 'Disposable subscription application', scope, revision: 1, baseCommit }],
    environments: [{ id: environmentId, name: 'Disposable private staging', scope, ...policy, verifierActorId: profile.verifierActorId, browserProfile: profile }], previewOrigin,
  };
  async function close() {
    const closed = new Promise<void>((done, reject) => preview.close(error => error ? reject(error) : done()));
    preview.closeAllConnections(); await closed;
  }
  async function verify(context: { origin: string; request: Request; database: Database; candidate: EngineeringJob; requirementsArtifactId: string; signal: AbortSignal; git: (...args: string[]) => Promise<string>; initialScript: string; interruptedReservation: BudgetReservation }) {
    const { request, database, candidate, signal, git } = context;
    assert.ok(candidate.candidateCommit && candidate.candidateReceiptId);
    const config = DeliveryWorkerConfigSchema.parse({ version: 1, workerId: `subscription-delivery-${randomUUID()}`, dataRoot: join(base, 'delivery-worker'), engineeringJournalRoot: join(base, 'journal'), buildImage: subscriptionBuildImage, buildTimeoutMs: 30_000,
      repositories: [{ id: repositoryId, scope, rootPath: repositoryPath, ref: 'refs/heads/main', revision: 1, effectLockPath: join(base, 'effect.lock') }],
      environments: [{ id: environmentId, scope, rootPath: join(base, 'staging'), ...policy, profile }], preview: { host: '127.0.0.2', port } });
    api = createDeliveryApi({ apiUrl: context.origin, token, workerId: config.workerId }); worker = createDeliveryWorker(config, api);
    async function value<T>(path: string, body: unknown, expected = 201) { const response = await request(path, 'POST', body), result: unknown = await response.json(); assert.equal(response.status, expected, JSON.stringify(result)); return result as T; }
    const work = async () => { const current = await getEntity<WorkItem>(database, 'work', candidate.workItemId); assert.ok(current); return current; };
    const buildPath = `/api/work-items/${candidate.workItemId}/delivery/build`;
    const buildCommand = { expectedRevision: (await work()).revision, repositoryId, environmentId, requirementsArtifactId: context.requirementsArtifactId, baseCommit, candidateCommit: candidate.candidateCommit, candidateReceiptId: candidate.candidateReceiptId };
    assert.ok(context.interruptedReservation.deadlineAt);
    const remaining = Date.parse(context.interruptedReservation.deadlineAt) - Date.now(); assert.ok(remaining > 0 && remaining <= 60_000);
    const held = await request(buildPath, 'POST', buildCommand); assert.equal(held.status, 409);
    assert.equal((await held.json() as { error: { code: string } }).error.code, 'BUDGET_EXHAUSTED');
    assert.equal((await listEntities(database, 'delivery-job', scope.engagementId)).length, 0);
    assert.deepEqual(await getEntity(database, 'budget-reservation', context.interruptedReservation.id), context.interruptedReservation);
    await delay(remaining + 100, undefined, { signal });
    const queued = (await value<{ job: DeliveryJob }>(buildPath, buildCommand)).job;
    const expired = (await getEntity<BudgetReservation>(database, 'budget-reservation', context.interruptedReservation.id))!;
    assert.equal(expired.status, 'reconciled'); assert.equal(expired.deadlineAt, context.interruptedReservation.deadlineAt);
    assert.equal(expired.observedMinor, null); assert.deepEqual(expired.subscription, context.interruptedReservation.subscription);
    const build = await worker.runNext(signal); assert.ok(build); assert.equal(build.id, queued.id); assert.equal(build.status, 'succeeded', build.summary);
    assert.ok(build.output && build.verification && build.candidate && build.artifactVersionId && build.evidenceIds?.length);
    assert.equal(build.engineeringCandidate?.id, candidate.candidateReceiptId); assert.equal(build.candidate.candidateCommit, candidate.candidateCommit);
    assert.equal(build.candidate.sourceDigest, build.engineeringCandidate.sourceDigest);
    assert.equal(build.verification.verifier.id, profile.verifierActorId); assert.notEqual(build.verification.verifier.id, build.engineeringCandidate.createdBy.id);
    assert.equal(build.verification.artifactDigest, build.output.record.artifactDigest);
    assert.deepEqual(build.verification.checks.map(check => check.requirementVersion), policy.requirementVersions);
    assert.ok(build.verification.checks.every(check => check.result === 'passed'));
    assert.equal(await git('rev-parse', 'HEAD'), baseCommit); assert.equal((await work()).customerAcceptance, 'pending');
    const premature = await request(`/api/work-items/${candidate.workItemId}/decisions`, 'POST', { expectedRevision: (await work()).revision, artifactVersionId: build.artifactVersionId, evidenceIds: build.evidenceIds, outcome: 'accepted', reason: 'Synthetic negative check: service verification alone cannot establish business acceptance.' });
    assert.equal(premature.status, 409); await premature.arrayBuffer(); assert.equal((await work()).customerAcceptance, 'pending');
    const integrationRequest = (await value<{ job: DeliveryJob }>(`/api/delivery/jobs/${build.id}/authorize-integration`, { expectedWorkRevision: (await work()).revision, reason: 'Synthetic owner reviews protected browser checks and authorizes only this disposable Git integration.' })).job;
    const integration = await worker.runNext(signal); assert.ok(integration); assert.equal(integration.id, integrationRequest.id); assert.equal(integration.status, 'succeeded', integration.summary);
    assert.ok(integration.integrationReceipt && integration.integrationAuthorization);
    assert.equal(integration.integrationReceipt.candidateReceiptId, candidate.candidateReceiptId); assert.equal(integration.integrationReceipt.baseCommit, baseCommit); assert.equal(integration.integrationReceipt.candidateCommit, candidate.candidateCommit);
    assert.equal(await git('rev-parse', 'HEAD'), candidate.candidateCommit);
    assert.equal(await readFile(join(repositoryPath, 'src/client.js'), 'utf8'), context.initialScript, 'Integration preserves the operator working tree');
    const releaseRequest = (await value<{ job: DeliveryJob }>(`/api/delivery/jobs/${build.id}/authorize-release`, { expectedWorkRevision: (await work()).revision, environmentId, expectedEnvironmentRevision: 1, expectedPreviousReleaseId: null, reason: 'Synthetic owner separately authorizes the verified integrated artifact for disposable private staging; customer acceptance remains pending.' })).job;
    const release = await worker.runNext(signal); assert.ok(release); assert.equal(release.id, releaseRequest.id); assert.equal(release.status, 'succeeded', release.summary);
    assert.ok(release.receipt && release.authorization); assert.notEqual(release.authorization.id, integration.integrationAuthorization.id);
    assert.equal(release.receipt.artifactDigest, build.output.record.artifactDigest); assert.equal(release.receipt.previousReleaseId, null);
    const ticket = await value<{ url: string }>(`/api/delivery/jobs/${release.id}/preview`, {}, 200);
    assert.equal(new URL(ticket.url).origin, previewOrigin);
    const bounded = () => AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const anonymous = await fetch(previewOrigin, { signal: bounded() }); assert.equal(anonymous.status, 403); await anonymous.arrayBuffer();
    const opened = await fetch(ticket.url, { redirect: 'manual', signal: bounded() }); assert.equal(opened.status, 303); await opened.arrayBuffer();
    const cookie = opened.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie); assert.ok(opened.headers.get('set-cookie')?.includes('HttpOnly'));
    for (const file of build.output.files) {
      const response: Response = await fetch(`${previewOrigin}/${file.path}`, { headers: { Cookie: cookie }, signal: bounded() });
      assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(await response.text(), file.body);
    }
    assert.equal((await work()).customerAcceptance, 'pending');
    return { interruptedHoldBlockedBuild: true, originalDeadlinePreserved: expired.deadlineAt, unknownUsageRetained: true, buildJobId: build.id, candidateReceiptId: candidate.candidateReceiptId, artifactDigest: build.output.record.artifactDigest, verifierId: build.verification.verifier.id, verification: build.verification, protectedEvidenceAcceptanceRefused: true,
      integrationJobId: integration.id, integrationReceipt: integration.integrationReceipt, releaseJobId: release.id, releaseReceipt: release.receipt, distinctSyntheticHumanAuthorizations: true, preview: { port, anonymousRefused: true, exactAssetCount: build.output.files.length }, customerAcceptance: 'pending', installedDeployment: false };
  }
  return { configuration, token, verify, close };
}
