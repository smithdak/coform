import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BudgetReservationSchema } from '../../packages/contracts/src/index.js';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { createSubscriptionAuth } from '../../packages/subscription-auth/src/index.js';
import { openActivationDatabase } from '../recovery/activation-database.js';
import { activationDigest, captureActivationSnapshot } from '../recovery/activation-state.js';
import { stageRestore, verifyArchive } from '../recovery/archive.js';
import { applyDisposal } from '../recovery/disposal.js';
import { prepareDisposal } from '../recovery/disposal-plan.js';
import { inspectComposeContainer } from '../recovery/inventory-compose.js';
import { validateRecoveryInspection, writeComposeInventory } from '../recovery/inventory.js';
import { rehearsePostgresRestore } from '../recovery/postgres.js';
import type { SubscriptionInstallationSettledContext } from './subscription-installation.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const history = ['subscription-connection', 'subscription-consent', 'subscription-consent-version', 'subscription-admission', 'budget-reservation', 'budget-ledger-entry', 'execution-budget', 'decision', 'artifact'];

/** An explicit disposable settled-source profile. It never clears an uncertain
 * journal or invents provider settlement to make deletion admissible. */
export async function decommissionInstalledSubscription(input: SubscriptionInstallationSettledContext) {
  const began = Date.now(), phases: { name: string; elapsedMs: number }[] = [];
  const progress = (name: string) => { phases.push({ name, elapsedMs: Date.now() - began }); input.progress(name); };
  const limits = () => ({ deadline: Math.min(input.deadline, Date.now() + 120_000), signal: input.signal });
  const snapshotLimits = () => ({ ...limits(), maxEntities: 10_000, maxBytes: 20_000_000 });
  const password = decodeURIComponent(new URL(input.sourceDatabaseUrl).password);
  const auth = createSubscriptionAuth({ directory: input.source.credentialDirectory });
  const selected = { ownerId: input.source.connection.ownerId, connectionId: input.source.connection.id };
  const physical = await lstat(input.source.credentialDirectory);
  const inspectProcesses = async () => {}; // Foreign /proc visibility only; real selected-container and PG checks remain.
  progress('stop-settled-subscription-source');
  await input.stopSource();
  const inventory = await writeComposeInventory(input.source.selection, 'refresh', {}, limits());
  const config = inventory.configuration; assert.ok(config.subscription && config.lifecycle);
  assert.equal(config.configuration.engineering.length, 0); assert.equal(config.configuration.delivery.length, 0);
  await validateRecoveryInspection(config, limits(), { requireStopped: true });
  const pg = await inspectComposeContainer(input.source.selection.containers.postgres, limits());
  assert.equal(pg.State.Status, 'running');
  const pgStartedAt = (JSON.parse(await input.docker(['inspect', '--format', '{{json .State}}', pg.Id])) as { StartedAt: string }).StartedAt;
  const source = openActivationDatabase({ url: input.sourceDatabaseUrl, role: 'source', limits: snapshotLimits() });
  const snapshot = await captureActivationSnapshot(source, snapshotLimits()).finally(() => source.close());
  assert.equal(snapshot.entities.filter(value => value.kind === 'subscription-admission').length, 2);
  assert.equal(snapshot.entities.filter(value => value.kind === 'subscription-consent-version').length, 2);
  assert.ok(snapshot.entities.some(value => value.kind === 'decision' && value.body['outcome'] === 'accepted'));
  const reservations = snapshot.entities.filter(value => value.kind === 'budget-reservation').map(value => BudgetReservationSchema.parse(value.body));
  assert.equal(reservations.length, 2);
  for (const value of reservations) { assert.ok(value.subscription); assert.equal(value.status, 'reconciled'); assert.equal(value.moneyStatus, 'not-applicable'); assert.equal(value.observedMinor, null); }
  const retainedHistory = snapshot.entities.filter(value => history.includes(value.kind));
  progress('prepare-reviewed-subscription-decommission');
  const request = { version: 1 as const, configuration: config, directory: join(input.base, 'subscription-disposal-retention'), sourceRevision: input.manifest.revision,
    postgresContainer: pg.Id, retention: { reason: 'Synthetic operator retires this completed disposable subscription installation while retaining its audit archive.', custodian: 'Synthetic fixture custodian', reviewAfter: new Date(Date.now() + 365 * 86400_000).toISOString(), holds: 'none-confirmed-by-operator' as const, archiveDisposition: 'retain-until-separately-reviewed' as const },
    maxDatabaseBytes: 20_000_000, maxDatabaseEntries: 10_000, timeoutMs: 120_000 };
  const options = () => ({ password, quiesced: true, inspectProcesses, signal: AbortSignal.any([input.signal, AbortSignal.timeout(Math.max(1, Math.min(120_000, input.deadline - Date.now())))]) });
  const prepared = await prepareDisposal(request, options()), plan = prepared.plan;
  assert.equal(plan.containers.length, 5);
  assert.deepEqual(plan.containers.map(value => value.id).sort(), ['api', 'runner', 'realtime', 'workflow', 'temporal'].map(role => input.source.selection.containers[role as 'api' | 'runner' | 'realtime' | 'workflow' | 'temporal']).sort());
  assert.ok(!plan.containers.some(value => value.id === pg.Id)); assert.equal(plan.subscription?.metadata.registrations.length, 1);
  assert.deepEqual(plan.subscription!.metadata.registrations[0]!.connection, input.source.connection);
  assert.ok(!plan.targets.some(target => target.path === input.source.credentialDirectory));
  const command = { directory: request.directory, acceptedPlanDigest: prepared.digest, quiesced: true };
  await assert.rejects(applyDisposal({ ...command, acceptedPlanDigest: '0'.repeat(64) }, options()), /accept|digest|plan/i);
  await createInstallationGuard(config.lifecycle.binding).assertActive(); assert.equal((await auth.observe(selected)).status, 'ready');
  progress('retire-installed-subscription-before-removal');
  await assert.rejects(applyDisposal(command, { ...options(), afterPhase: async phase => { if (phase === 'subscription-retired') throw new Error('synthetic interruption after credential retirement'); } }), /synthetic interruption after credential retirement/);
  const retirement = await auth.inspectDecommissionRetirement(); assert.ok(retirement);
  assert.equal(retirement.planDigest, prepared.digest); assert.equal(retirement.remoteRevocation, 'not-requested');
  await assert.rejects(auth.accessToken({ expectedConnection: input.source.connection }), /SUBSCRIPTION_STORE_RETIRED/);
  await assert.rejects(createInstallationGuard(config.lifecycle.binding).assertActive(), /unavailable/);
  for (const target of plan.containers) assert.ok(['created', 'exited'].includes((await inspectComposeContainer(target.id, limits())).State.Status));
  progress('resume-reviewed-operational-removal');
  const completed = await applyDisposal(command, options());
  assert.deepEqual(await applyDisposal(command, options()), completed);
  assert.equal(completed.subscriptionRetirementDigest, retirement.digest);
  assert.equal((await auth.inspectDecommissionRetirement())?.digest, retirement.digest);
  const stillPhysical = await lstat(input.source.credentialDirectory); assert.equal(stillPhysical.dev, physical.dev); assert.equal(stillPhysical.ino, physical.ino);
  await assert.rejects(lstat(config.subscription.metadataFile), { code: 'ENOENT' });
  for (const target of plan.targets.filter(value => value.disposition === 'remove-operational-copy')) {
    await assert.rejects(lstat(target.path), { code: 'ENOENT' }); await assert.rejects(lstat(target.quarantine), { code: 'ENOENT' });
  }
  for (const target of plan.containers) assert.equal((await input.docker(['container', 'ls', '--all', '--no-trunc', '--filter', `id=${target.id}`, '--format', '{{.ID}}'])).trim(), '');
  const retainedPg = await inspectComposeContainer(pg.Id, limits()); assert.equal(retainedPg.State.Status, 'running');
  assert.equal((JSON.parse(await input.docker(['inspect', '--format', '{{json .State}}', pg.Id])) as { StartedAt: string }).StartedAt, pgStartedAt);
  progress('verify-retained-subscription-disposal-archive');
  const manifest = await verifyArchive(plan.archive, plan.archiveDigest, limits());
  assert.ok(manifest.configuration.subscription);
  assert.ok(!manifest.entries.some(value => /connection-[a-f0-9]+\.json$|retirement-intent\.json$|retired\.json$/.test(value.path)));
  await stageRestore({ archive: plan.archive, destination: join(input.base, 'retained-disposal-inspection'), manifestSha256: plan.archiveDigest });
  const adminUrl = new URL(input.sourceDatabaseUrl); adminUrl.pathname = 'postgres';
  const admin = postgres(adminUrl.href, { max: 1, connect_timeout: 5, onnotice: () => {}, connection: { statement_timeout: 10_000 } });
  const auditName = `coform_restore_${randomUUID().replaceAll('-', '')}`; let auditOid: string | undefined;
  try {
    assert.equal((await admin.unsafe('SELECT oid FROM pg_database WHERE datname IN ($1,$2)', [plan.database.name, plan.quarantinedDatabase])).length, 0);
    await admin.unsafe(`CREATE DATABASE "${auditName}"`);
    auditOid = (await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [auditName]))[0]?.oid; assert.ok(auditOid);
    await rehearsePostgresRestore({ configuration: config, archiveDump: join(plan.archive, 'postgres.dump'), targetDatabase: auditName, password, container: pg.Id });
    const auditUrl = new URL(input.sourceDatabaseUrl); auditUrl.pathname = auditName;
    const restored = openActivationDatabase({ url: auditUrl.href, role: 'source', limits: snapshotLimits() });
    const observed = await captureActivationSnapshot(restored, snapshotLimits()).finally(() => restored.close());
    assert.deepEqual(observed.entities.filter(value => history.includes(value.kind)), retainedHistory);
    assert.equal((await auth.inspectDecommissionRetirement())?.digest, retirement.digest);
    assert.ok(manifest.entries.some(entry => entry.path === 'postgres.dump' && entry.type === 'file' && entry.size! > 0));
    progress('retained-disposal-history-and-permanent-fence-verified');
  } finally {
    try {
      const rows = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_database WHERE datname=$1', [auditName]);
      if (rows.length) { assert.ok(auditOid); assert.equal(rows[0]!.oid, auditOid); await admin.unsafe(`DROP DATABASE "${auditName}"`); }
      assert.equal((await admin.unsafe('SELECT oid FROM pg_database WHERE datname=$1', [auditName])).length, 0);
    } catch (error) { input.retainForInspection('decommission-audit-database-cleanup-unconfirmed'); throw error; }
    finally { await admin.end({ timeout: 1 }); }
  }
  return { profile: 'installed-settled-runner-subscription-decommission@1', phases, planDigest: prepared.digest, archiveDigest: plan.archiveDigest, finalReceiptDigest: activationDigest(completed),
    retiredCredentialDigest: retirement.digest, exactServiceContainersRemoved: plan.containers.map(value => value.id), postgresContainerRetained: pg.Id, sourceDatabase: plan.database,
    auditDatabase: { name: auditName, oid: auditOid, removed: true }, retainedArchiveVerifiedStagedAndRestored: true, retainedHistoryDigest: activationDigest(retainedHistory), admissionsRetained: 2,
    noUnfinishedInvocationCreatedOrCleared: true, permanentCredentialRedaction: true, sameCredentialRootRetained: true, lifecycleRetiredBeforeRemoval: true, interruptedRetirementResumed: true, finalRetryAfterMetadataRemoval: true,
    limits: ['Completed synthetic reply/document only; unresolved jobs, holds and journals remain unsupported for deletion.', 'Actual five writer containers removed; exact PostgreSQL server retained while its selected database is removed.', 'Archive, lifecycle authority and credential tombstones survive production removal, then the disposable fixture harness cleans its own resources.', 'Only foreign /proc visibility is injected; synthetic identity/provider and operator acceptance do not establish live account or external operator acceptance.'] };
}
