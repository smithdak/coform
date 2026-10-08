import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { captureArchive, stageRestore, verifyArchive } from '../recovery/archive.js';
import { openActivationDatabase } from '../recovery/activation-database.js';
import { activationDigest, captureActivationSnapshot } from '../recovery/activation-state.js';
import { writeComposeInventory } from '../recovery/inventory.js';
import { postgresAdapter } from '../recovery/postgres.js';
import { applySubscriptionRecovery, inspectSubscriptionRecoveryContext, prepareSubscriptionRecovery } from '../recovery/subscription-recovery.js';
import { imagePath } from '../release/filesystem.js';
import { digest } from '../release/common.js';
import { prepareSubscriptionWorker } from '../subscription-setup/prepare.js';
import { syntheticSubscriptionAuth } from './subscription-fixture-auth.js';
import { subscriptionUpgradeArchive } from './subscription-upgrade-archive.js';
import type { SubscriptionInstallationRecoveryContext } from './subscription-installation.js';

const hash = (body: Buffer | string) => createHash('sha256').update(body).digest('hex');

/** Actual stopped Compose/PG/archive/application evidence. Only foreign /proc
 * visibility is injected; no container, database or credential gate is mocked. */
export async function captureInstalledSubscriptionRecovery(input: SubscriptionInstallationRecoveryContext, variant: { upgradeCandidatePackage?: string } = {}) {
  const limits = () => ({ deadline: Math.min(input.deadline, Date.now() + 120_000), signal: input.signal, maxEntities: 10_000, maxBytes: 8_000_000 });
  // SQL snapshot/plan payloads remain capped at 8 MB. Filesystem archive bytes
  // use configuration.limits.maxBytes (100 MB in this fixture), not SQL limits.
  const inspectionLimits = () => ({ deadline: Math.min(input.deadline, Date.now() + 120_000), signal: input.signal });
  const password = decodeURIComponent(new URL(input.sourceDatabaseUrl).password);
  const inspectProcesses = async () => {}; // This host cannot inspect unrelated users' /proc descriptors.
  input.progress('stop-and-refresh-subscription-source');
  await input.stopSource();
  const inspection = await writeComposeInventory(input.source.selection, 'refresh', {}, inspectionLimits());
  assert.equal(inspection.configuration.limits.maxBytes, 100_000_000);
  assert.equal(inspection.configuration.subscription?.credentialDirectory, input.source.credentialDirectory);
  const sourceDatabase = openActivationDatabase({ url: input.sourceDatabaseUrl, role: 'source', limits: limits() });
  const sourceSnapshot = await captureActivationSnapshot(sourceDatabase, limits()).finally(() => sourceDatabase.close());
  const held = sourceSnapshot.entities.find(value => value.kind === 'budget-reservation' && value.id === input.source.interrupted.reservation.id);
  assert.deepEqual(held?.body, input.source.interrupted.reservation);
  assert.equal(held!.body['status'], 'dispatched'); assert.equal(held!.body['observedMinor'], null);
  const admissions = sourceSnapshot.entities.filter(value => value.kind === 'subscription-admission');
  assert.equal(admissions.length, 4);
  assert.ok(admissions.some(value => value.id === input.source.interrupted.job.id));
  const webDirectory = join(input.base, 'subscription-original-web'); await mkdir(webDirectory, { mode: 0o700 });
  const web = await imagePath(input.source.selection.containers.api, '/app/apps/web/dist', limits(), { content: true, maximum: 110_000_000 });
  assert.ok(web);
  const files = web.entries.filter(entry => !entry.directory).map(entry => { assert.ok(entry.path.startsWith('dist/')); return { path: entry.path.slice(5), bytes: entry.bytes.length, sha256: hash(entry.bytes) }; }).sort((a, b) => a.path.localeCompare(b.path));
  assert.equal(digest(files), input.receipt.verification.webDigest);
  for (const entry of web.entries) if (!entry.directory) { const path = join(webDirectory, entry.path.slice(5)); await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, entry.bytes, { mode: 0o600 }); }
  const upgrade = variant.upgradeCandidatePackage ? await subscriptionUpgradeArchive({ installation: input, configuration: inspection.configuration, sourceSnapshot, webDirectory, password, limits, inspectProcesses, retainForInspection: input.retainForInspection }, variant.upgradeCandidatePackage) : undefined;
  input.progress('capture-and-stage-subscription-archive');
  const archive = upgrade?.archive ?? join(input.base, 'subscription-archive'), staged = join(input.base, 'subscription-staged');
  const captured = upgrade ? { manifestSha256: upgrade.checksum } : await captureArchive({ configuration: inspection.configuration, destination: archive, sourceRevision: input.manifest.revision, quiesced: true, limits: inspectionLimits(),
    adapter: postgresAdapter({ configuration: inspection.configuration, password, container: input.source.selection.containers.postgres, limits: inspectionLimits() }, { inspectProcesses }) });
  const manifest = await verifyArchive(archive, captured.manifestSha256, inspectionLimits());
  assert.ok(manifest.configuration.subscription);
  assert.ok(!manifest.configuration.roots.some(root => root.path === input.source.credentialDirectory || input.source.credentialDirectory.startsWith(root.path + '/') || root.path.startsWith(input.source.credentialDirectory + '/')));
  // Structural exclusion is primary. These known synthetic credential markers
  // additionally prove that this concrete archive does not carry auth records.
  for (const entry of manifest.entries.filter(value => value.type === 'file')) {
    const body = await readFile(join(archive, entry.path));
    assert.equal(body.includes('synthetic-refresh-never-an-account-credential'), false);
    assert.equal(body.includes('"accessToken"'), false);
  }
  await stageRestore({ archive, destination: staged, manifestSha256: captured.manifestSha256 });
  input.progress('review-source-subscription-retirement');
  const request = { version: 1 as const, archive, checksum: captured.manifestSha256, staged, directory: join(input.base, 'subscription-recovery-review'), targetCredentialDirectory: join(input.base, 'restored-subscription-credentials'),
    sourceApplicationDirectory: input.source.selection.sourceCheckoutDirectory, sourceWebDistDirectory: webDirectory, postgresContainer: input.source.selection.containers.postgres, timeoutMs: 120_000, maxDatabaseEntries: 10_000, maxDatabaseBytes: 8_000_000 };
  const options = { password, quiesced: true, signal: input.signal, inspectProcesses };
  const prepared = await prepareSubscriptionRecovery(request, options);
  assert.equal(prepared.plan.sourceSnapshotDigest, activationDigest(sourceSnapshot));
  const sourceAuth = createSubscriptionAuth({ directory: input.source.credentialDirectory });
  const selection = { ownerId: input.source.connection.ownerId, connectionId: input.source.connection.id };
  assert.equal((await sourceAuth.observe(selection)).status, 'ready');
  input.progress('retire-source-and-restore-disconnected-registration');
  const applied = await applySubscriptionRecovery({ directory: request.directory, acceptedPlanDigest: prepared.planDigest, quiesced: true }, options);
  assert.equal(applied.status, 'disconnected'); assert.equal(applied.requiresOwnerSignIn, true);
  await assert.rejects(sourceAuth.observe(selection), /SUBSCRIPTION_STORE_RETIRED/);
  await assert.rejects(sourceAuth.accessToken({ expectedConnection: input.source.connection, signal: input.signal }), /SUBSCRIPTION_STORE_RETIRED/);
  await upgrade?.assertRetiredSourceGate();
  const targetAuth = createSubscriptionAuth({ directory: request.targetCredentialDirectory });
  const disconnected = await targetAuth.observe(selection); assert.equal(disconnected.status, 'disconnected');
  assert.notEqual(disconnected.connection.digest, input.source.connection.digest);
  assert.ok(disconnected.connection.revision > input.source.connection.revision);
  await assert.rejects(targetAuth.accessToken({ expectedConnection: input.source.connection, signal: input.signal }), /SUBSCRIPTION_AUTHORITY_CHANGED/);
  await assert.rejects(targetAuth.accessToken({ expectedConnection: disconnected.connection, signal: input.signal }), /SUBSCRIPTION_REAUTHORIZATION_REQUIRED/);
  await createInstallationGuard(inspection.configuration.lifecycle!.binding).assertActive();
  const context = await inspectSubscriptionRecoveryContext({ directory: request.directory, acceptedPlanDigest: prepared.planDigest }, { password, limits: limits(), inspectProcesses });
  assert.equal(context.plan.sourceSnapshotDigest, activationDigest(sourceSnapshot));
  return { input, limits, inspectionLimits, password, inspectProcesses, inspection, sourceSnapshot, archive, staged, webDirectory, request, prepared, applied, context, disconnected,
    evidence: { archiveId: manifest.archiveId, archiveDigest: captured.manifestSha256, archiveFiles: manifest.entries.filter(entry => entry.type === 'file').length, ...(upgrade ? { interruptedUpgrade: { ...upgrade.evidence, originalBridgeAuthorityRefusedAfterRetirement: true } } : {}), sourceSnapshotDigest: activationDigest(sourceSnapshot), immutableAdmissions: admissions.length,
      interruptedReservationId: input.source.interrupted.reservation.id, interruptedOriginalDeadline: input.source.interrupted.reservation.deadlineAt, interruptedOutcome: 'dispatched-without-completion',
      credentialBytesExcluded: true, sourceCredentialsRetired: true, targetDisconnected: true, freshPhysicalHostAndAuthority: true, preludePlanDigest: prepared.planDigest, contextDigest: context.contextDigest,
      sourceInstallationStillActive: true, processInspection: 'foreign-/proc-only injection; actual stopped container IDs and exclusive PostgreSQL clients enforced' } };
}

/** Fresh synthetic authorization is a new effect, after completed retirement
 * and disconnected restoration. It never grants product execution consent. */
export async function prepareRestoredSubscriptionSelection(captured: Awaited<ReturnType<typeof captureInstalledSubscriptionRecovery>>) {
  const { input, request } = captured;
  input.progress('fresh-synthetic-sign-in-for-restored-owner');
  const selection = { ownerId: input.source.connection.ownerId, connectionId: input.source.connection.id };
  const synthetic = syntheticSubscriptionAuth(request.targetCredentialDirectory, selection);
  const ready = await synthetic.connect(); assert.equal(ready.status, 'ready');
  assert.ok(ready.connection.revision > captured.disconnected.connection.revision);
  assert.notEqual(ready.connection.digest, captured.disconnected.connection.digest);
  for (const old of [input.source.connection, captured.disconnected.connection]) await assert.rejects(synthetic.auth.accessToken({ expectedConnection: old, signal: input.signal }), /SUBSCRIPTION_AUTHORITY_CHANGED/);
  const selectionFile = join(input.base, 'restored-subscription-selection.json'), preparedDirectory = join(input.base, 'restored-subscription-prepared');
  await writeFile(selectionFile, JSON.stringify({ version: 1, ownerId: input.team.owner.id, scope: input.team.scope, agentIds: [input.team.agent.id] }), { mode: 0o600 });
  await prepareSubscriptionWorker({ auth: synthetic.auth, directory: request.targetCredentialDirectory, connectionId: ready.connection.id, selectionFile, model: 'synthetic-installation-model', purposes: ['document', 'participation'], output: preparedDirectory }, async () => [{ id: 'synthetic-installation-model', label: 'Synthetic installation model' }]);
  const context = await inspectSubscriptionRecoveryContext({ directory: request.directory, acceptedPlanDigest: captured.prepared.planDigest }, { password: captured.password, limits: captured.limits(), inspectProcesses: captured.inspectProcesses });
  assert.equal(context.contextDigest, captured.context.contextDigest);
  assert.equal(context.plan.sourceSnapshotDigest, captured.prepared.plan.sourceSnapshotDigest);
  return { ready, preparedDirectory, synthetic, context,
    evidence: { freshSyntheticExchanges: synthetic.counts().syntheticExchanges, realAccountCalls: 0, oldSourceAndDisconnectedRefsRejected: true, productConsentGranted: false, contextDigestUnchanged: true } };
}
