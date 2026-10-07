import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { getEntity, listEntities } from '../packages/persistence/src/index.js';
import type { BudgetReservation, Membership } from '../packages/contracts/src/index.js';
import { supportedBrowserImage, type DeliveryJob } from '../packages/delivery/src/index.js';
import type { DeliveryApi } from '../apps/delivery-worker/src/api.js';
import { createDeliveryEffectsFixture, effectsBuildImage } from './verify-delivery-effects-fixture.js';

const url = process.env['TEST_DATABASE_URL']; assert.ok(url, 'Set TEST_DATABASE_URL to a disposable local PostgreSQL database.');
const parsed = new URL(url); assert.ok(['postgres:', 'postgresql:'].includes(parsed.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) && !parsed.search && !parsed.hash);
const output = resolve(process.env['COFORM_DELIVERY_EFFECTS_REPORT'] ?? 'artifacts/release-delivery-effects-report.json');
const sources = ['scripts/verify-delivery-effects.ts', 'scripts/verify-delivery-effects-fixture.ts', 'apps/api/src/app.ts', 'apps/api/src/delivery.ts', 'apps/api/src/delivery-integration.ts', 'apps/api/src/engineering.ts', 'apps/api/src/budgets.ts', 'apps/engineering-worker/src/worker.ts', 'apps/engineering-worker/src/api.ts', 'apps/delivery-worker/src/worker.ts', 'apps/delivery-worker/src/api.ts', 'apps/delivery-worker/src/preview.ts', 'packages/delivery/src/engineering-candidates.ts', 'packages/delivery/src/engineering-git.ts', 'packages/delivery/src/staging.ts', 'packages/delivery/src/build.ts', 'packages/delivery/src/browser-verification.ts', 'packages/delivery/src/browser-driver.ts', 'packages/delivery/src/browser-profile.ts', 'packages/delivery/src/issue-tracker-profile.ts', 'examples/issue-tracker/build.mjs', 'examples/issue-tracker/src/client.js'];
const hashes = async () => Object.fromEntries(await Promise.all(sources.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
const sourceHashes = await hashes();
const base = await mkdtemp(join(tmpdir(), 'coform-delivery-effects-'));
// Pin Docker to the local daemon and an empty private configuration; never read the operator's registry credentials.
await mkdir(join(base, 'docker'), { mode: 0o700 }); await writeFile(join(base, 'docker/config.json'), '{}', { mode: 0o600 });
process.env['DOCKER_HOST'] = 'unix:///var/run/docker.sock'; process.env['DOCKER_CONFIG'] = join(base, 'docker'); delete process.env['DOCKER_CONTEXT'];
const execute = promisify(execFile);
const limits = { scenarios: 3, scenarioMs: 180_000, observerRuntimeSeconds: 30, paidProviderCalls: 0, externalDeployments: 0 };
type Fixture = Awaited<ReturnType<typeof createDeliveryEffectsFixture>>;
const outcomes: Array<Record<string, unknown>> = [];
const cleanupErrors: string[] = []; let failure: unknown; let imageIds: Record<string, string> = {};
function lostCheckpoint(fixture: Fixture, kind: 'integrate' | 'release') {
  let injected = false, dispatches = 0;
  const api: DeliveryApi = { ...fixture.originalApi,
    async dispatch(job, intent) { dispatches++; return fixture.originalApi.dispatch(job, intent); },
    async checkpoint(job, body) {
      if (!injected && job.kind === kind && body.status === 'succeeded') { injected = true; throw new Error('Injected checkpoint transport loss after the physical effect, before API settlement.'); }
      return fixture.originalApi.checkpoint(job, body);
    },
  };
  return { api, injected: () => injected, dispatches: () => dispatches };
}
function revokeBeforeEffect(fixture: Fixture, kind: 'integrate' | 'release') {
  let revoked = false, dispatches = 0;
  const api: DeliveryApi = { ...fixture.originalApi, async dispatch(job, intent) {
    const receipt = await fixture.originalApi.dispatch(job, intent); dispatches++;
    if (job.kind === kind && !revoked) { await fixture.handoff(); revoked = true; }
    return receipt;
  } };
  return { api, revoked: () => revoked, dispatches: () => dispatches };
}
async function current(fixture: Fixture, job: DeliveryJob) { const value = await getEntity<DeliveryJob>(fixture.database, 'delivery-job', job.id); assert.ok(value); return value; }
async function observe(fixture: Fixture, original: DeliveryJob, kind: 'integrate' | 'release', expected: 'confirmed' | 'not-integrated' | 'not-promoted') {
  const before = await fixture.evidence();
  const queued = await fixture.observer(original, kind); assert.equal(queued.operationId, original.operationId); assert.notEqual(queued.budgetReservationId, original.budgetReservationId);
  let dispatches = 0;
  const observed = await fixture.runWith({ ...fixture.originalApi, async dispatch(job, intent) { dispatches++; return fixture.originalApi.dispatch(job, intent); } });
  assert.equal(observed?.id, queued.id); assert.equal(observed.status, 'succeeded', observed.summary); assert.equal(observed.reconciliation, expected); assert.equal(dispatches, 0);
  const reservation = await getEntity<BudgetReservation>(fixture.database, 'budget-reservation', observed.budgetReservationId!); assert.ok(reservation); assert.equal(reservation.runtimeSeconds, limits.observerRuntimeSeconds); assert.equal(reservation.generationUnits, 0);
  const after = await fixture.evidence(); assert.equal(after.head, before.head); assert.deepEqual(after.pointer, before.pointer);
  return { originalOperationId: original.operationId, observerJobId: observed.id, originalReservationId: original.budgetReservationId, observerReservationId: observed.budgetReservationId, outcome: observed.reconciliation, physicalEffectDispatchedByObserver: dispatches, unchangedHead: after.head, unchangedPointer: after.pointer };
}
try {
  const disk = await statfs(base); assert.ok(disk.bavail * disk.bsize > 500_000_000, 'At least 500MB temporary space required.');
  for (const image of [effectsBuildImage, supportedBrowserImage]) {
    const inspected = (await execute('docker', ['image', 'inspect', '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', image], { timeout: 10_000 })).stdout.trim(); assert.match(inspected, /^sha256:[a-f0-9]{64} linux\/amd64$/); imageIds[image] = inspected;
  }
  const scenarios: Array<{ id: string; run(fixture: Fixture): Promise<Record<string, unknown>> }> = [
    { id: 'lost-integration-and-release-settlement', async run(fixture) {
      const integration = await fixture.integration(); const lostIntegration = lostCheckpoint(fixture, 'integrate');
      const uncertainIntegration = await fixture.runWith(lostIntegration.api); assert.equal(uncertainIntegration?.status, 'uncertain'); assert.ok(lostIntegration.injected()); assert.equal(lostIntegration.dispatches(), 1);
      assert.equal(await fixture.git('rev-parse', 'HEAD'), fixture.engineered.candidateCommit);
      const reflog = await fixture.git('reflog', 'show', '--format=%H', 'refs/heads/main');
      const observedIntegration = await observe(fixture, await current(fixture, integration), 'integrate', 'confirmed');
      assert.equal(await fixture.git('reflog', 'show', '--format=%H', 'refs/heads/main'), reflog);
      assert.equal((await current(fixture, integration)).status, 'succeeded');
      const release = await fixture.release(); const lostRelease = lostCheckpoint(fixture, 'release');
      const uncertainRelease = await fixture.runWith(lostRelease.api); assert.equal(uncertainRelease?.status, 'uncertain'); assert.ok(lostRelease.injected()); assert.equal(lostRelease.dispatches(), 1);
      const physical = await fixture.readActive(); assert.ok(physical); assert.equal(physical.receipt.operationId, release.operationId); assert.equal(physical.receipt.health, 'filesystem-integrity-passed');
      const observedRelease = await observe(fixture, await current(fixture, release), 'release', 'confirmed');
      assert.equal((await current(fixture, release)).status, 'succeeded'); assert.deepEqual((await fixture.readActive())?.files, fixture.build.output!.files);
      const ticket = await fixture.value<{ url: string }>(`/api/delivery/jobs/${release.id}/preview`, 'POST', {}, 200);
      assert.equal(new URL(ticket.url).origin, fixture.previewOrigin); assert.equal((await fetch(fixture.previewOrigin, { signal: AbortSignal.timeout(10_000) })).status, 403);
      const opened = await fetch(ticket.url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }); assert.equal(opened.status, 303); await opened.arrayBuffer(); const cookie = opened.headers.get('set-cookie')!.split(';')[0]!;
      const served: Array<{ path: string; digest: string }> = [];
      for (const file of fixture.build.output!.files) { const response = await fetch(`${fixture.previewOrigin}/${file.path}`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(10_000) }); assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store'); const body = await response.text(); assert.equal(body, file.body); served.push({ path: file.path, digest: createHash('sha256').update(body).digest('hex') }); }
      const membership = (await getEntity<Membership>(fixture.database, 'membership', 'membership-alex'))!;
      await fixture.value(`/api/memberships/${membership.id}`, 'DELETE', { expectedRevision: membership.revision }, 200);
      const denied = await fetch(`${fixture.previewOrigin}/client.js`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(10_000) }); assert.equal(denied.status, 403); await denied.arrayBuffer();
      assert.deepEqual((await fixture.readActive())?.files, physical.files);
      return { observedIntegration, observedRelease, served, previewDeniedAfterMembershipRevocation: true, customerAcceptanceUnchanged: true };
    } },
    { id: 'human-handoff-before-integration-effect', async run(fixture) {
      const integration = await fixture.integration(); const revoked = revokeBeforeEffect(fixture, 'integrate'); const before = await fixture.git('rev-parse', 'HEAD');
      await fixture.runWith(revoked.api); assert.ok(revoked.revoked()); assert.equal(revoked.dispatches(), 1); assert.equal(await fixture.git('rev-parse', 'HEAD'), before); assert.equal(await fixture.pointerState(), null);
      const observed = await observe(fixture, await current(fixture, integration), 'integrate', 'not-integrated');
      return { observed, authorityRevokedBy: 'Explicit public work handoff after durable integration dispatch and before real Git CAS.', unchangedHead: before };
    } },
    { id: 'human-handoff-before-staging-effect', async run(fixture) {
      await fixture.integration(); const integrated = await fixture.runWith(); assert.equal(integrated?.status, 'succeeded');
      const release = await fixture.release(); const revoked = revokeBeforeEffect(fixture, 'release'); await fixture.runWith(revoked.api);
      assert.ok(revoked.revoked()); assert.equal(revoked.dispatches(), 1); assert.equal(await fixture.pointerState(), null); assert.equal(await fixture.readActive(), undefined);
      const observed = await observe(fixture, await current(fixture, release), 'release', 'not-promoted');
      return { observed, authorityRevokedBy: 'Explicit public work handoff after durable release dispatch and before actual staging promotion.', noActiveRelease: true };
    } },
  ];
  for (const scenario of scenarios) {
    const begin = performance.now(); let fixture: Fixture | undefined;
    try {
      fixture = await createDeliveryEffectsFixture(join(base, scenario.id), url, scenario.id);
      const details = await scenario.run(fixture); const evidence = await fixture.evidence();
      assert.equal(evidence.work?.customerAcceptance, 'pending'); assert.equal((await listEntities(fixture.database, 'decision')).length, 0);
      assert.equal(evidence.integrationIntents.length, 1); assert.equal(evidence.deliveryJobs.filter(job => job.kind === 'build').length, 1);
      assert.ok(evidence.reservations.every(row => row.costMinor === 0 && row.moneyStatus === 'not-applicable'));
      assert.ok(performance.now() - begin <= limits.scenarioMs);
      outcomes.push({ id: scenario.id, passed: true, durationMs: Math.round(performance.now() - begin), details, evidence });
    } catch (error) { failure ??= error; outcomes.push({ id: scenario.id, passed: false, durationMs: Math.round(performance.now() - begin), error: error instanceof Error ? error.message : 'Unknown scenario error', ...(fixture ? { evidence: await fixture.evidence() } : {}) }); }
    finally { try { await fixture?.close(); } catch (error) { failure ??= error; cleanupErrors.push(error instanceof Error ? error.message : 'Unknown fixture cleanup error'); } }
    console.log(JSON.stringify({ scenario: scenario.id, passed: outcomes.at(-1)?.['passed'], durationMs: outcomes.at(-1)?.['durationMs'] }));
  }
  assert.equal(JSON.stringify(await hashes()), JSON.stringify(sourceHashes), 'Measured source files changed during the rehearsal.');
} catch (error) { failure ??= error; }
finally {
  try { await rm(base, { recursive: true, force: true }); } catch (error) { failure ??= error; cleanupErrors.push(error instanceof Error ? error.message : 'Unknown temporary cleanup error'); }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ schemaVersion: 1, recordedAt: new Date().toISOString(), passed: !failure && outcomes.length === limits.scenarios, limits, sourceHashes, images: imageIds, environment: { node: process.version, platform: process.platform, architecture: process.arch }, outcomes, cleanup: { passed: cleanupErrors.length === 0, errors: cleanupErrors }, ...(failure ? { error: failure instanceof Error ? failure.message : 'Unknown failure' } : {}), limitsOfEvidence: ['Disposable PostgreSQL schemas, synthetic local sessions, real loopback API, engineering file broker, Git candidates, delivery worker, offline Docker build, protected browser checks, real Git integration and private filesystem staging.', 'The deterministic fixture restores the repository-owned issue tracker implementation. It does not invoke or certify a coding provider. Its runtime conformance registration is explicitly synthetic fixture-protocol metadata.', 'Fault injection drops a successful checkpoint before API settlement after the physical effect. Other scenarios revoke execution authority by public human work handoff after dispatch and before that effect.', 'Fresh worker instances perform bounded observations under new API reservations. This is not a supervisor process SIGKILL, installed upgrade, live GitHub account, external deployment, or independent human/customer acceptance rehearsal.'] }, null, 2) + '\n');
}
console.log(JSON.stringify({ passed: !failure, report: output, ...(failure ? { error: failure instanceof Error ? failure.message : 'Unknown failure' } : {}) }));
if (failure) process.exitCode = 1;
