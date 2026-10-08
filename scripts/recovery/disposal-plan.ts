import { randomUUID } from 'node:crypto';
import { lstat, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication, RetiredTargetSchema, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { syncDirectory } from '../../packages/delivery/src/shared.js';
import { canonical, captureArchive, captureSourceInventory, RecoveryConfigurationSchema, RecoveryInventoryEntrySchema, validateBindings, verifyArchive, type RecoveryConfiguration } from './archive.js';
import { openActivationDatabase } from './activation-database.js';
import { activationDatabaseUrl } from './activation-plan.js';
import { activationDigest, ActivationSnapshotSchema, captureActivationTransactionSnapshot, type ActivationLimits, type ActivationSnapshot } from './activation-state.js';
import { assertNoOpenSourceFiles, postgresAdapter } from './postgres.js';
import { assertClassifiedDisposalTables, classifyDisposalSnapshot, classifyDisposalStorage, disposalBounded, disposalEnsure, inside } from './disposal-state.js';
import { withRecoveryLocks } from './authorize-targets.js';
import { inspectComposeContainer, composeContainerDigest } from './inventory-compose.js';
import { captureUpgradeTransactionState } from '../release/upgrade-state.js';
import { capturePostgresSchemaFingerprint } from './postgres-schema.js';
import { assertStockPostgresAuthority } from './postgres-authority.js';
import { DisposalSubscriptionSchema, assertDisposalSubscriptionLayout, captureDisposalSubscription } from './disposal-subscription.js';

const absolute = z.string().max(4096).refine(value => isAbsolute(value) && resolve(value) === value && value !== '/');
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const fileIdentity = z.string().regex(/^\d+:\d+:\d+(?:\.\d+)?$/);
export const DisposalRequestSchema = z.strictObject({
  version: z.literal(1), configuration: RecoveryConfigurationSchema, directory: absolute,
  sourceRevision: z.string().regex(/^[a-f0-9]{40,64}$/), postgresContainer: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/).optional(),
  retention: z.strictObject({ reason: z.string().trim().min(10).max(2000), custodian: z.string().trim().min(1).max(200), reviewAfter: z.iso.datetime(), holds: z.literal('none-confirmed-by-operator'), archiveDisposition: z.literal('retain-until-separately-reviewed') }),
  maxDatabaseBytes: z.number().int().min(10_000).max(200_000_000), maxDatabaseEntries: z.number().int().min(100).max(100_000), timeoutMs: z.number().int().min(1000).max(3_600_000),
});
export type DisposalRequest = z.infer<typeof DisposalRequestSchema>;
export const DisposalTargetSchema = z.strictObject({ id: z.string(), path: absolute, identity: fileIdentity, parentIdentity: fileIdentity, type: z.enum(['file', 'directory']), disposition: z.enum(['remove-operational-copy', 'retain-delivered-target-or-effect-authority']), quarantine: absolute });
export const DisposalPlanSchema = z.strictObject({
  version: z.literal(1), profile: z.literal('coform-operational-decommission@1'), operationId: z.string().uuid(), createdAt: z.iso.datetime(), operatorUid: z.number().int().nonnegative(),
  request: DisposalRequestSchema, subscription: DisposalSubscriptionSchema.optional(), archive: absolute, archiveDigest: hash, archiveId: z.string().uuid(),
  database: ActivationSnapshotSchema.shape.database, databaseSnapshotDigest: hash, quarantinedDatabase: z.string().regex(/^coform_dispose_[a-f0-9]{32}$/),
  sourceInventory: z.array(RecoveryInventoryEntrySchema).max(1_000_000), sourceInventoryDigest: hash,
  entryIdentities: z.array(z.strictObject({ path: RecoveryInventoryEntrySchema.shape.path, identity: fileIdentity })).max(1_000_000),
  containers: z.array(z.strictObject({ name: z.string(), id: hash, digest: hash })).max(100),
  targets: z.array(DisposalTargetSchema).min(1).max(100), effects: z.array(z.strictObject({ lockPath: absolute, fencePath: absolute, fence: RetiredTargetSchema })).max(200), journalDigest: hash,
  retentionEvidence: z.strictObject({ entities: z.number().int().nonnegative(), accountingDigest: hash, approvalDigest: hash }),
  removal: z.literal('operational-copies-only'), retained: z.literal('archive-lifecycle-authority-delivered-targets-and-effect-tombstones'),
});
export type DisposalPlan = z.infer<typeof DisposalPlanSchema>;
export type DisposalOptions = { password: string; quiesced: boolean; signal?: AbortSignal; inspectProcesses?: typeof assertNoOpenSourceFiles };
export const disposalLimits = (request: DisposalRequest, signal?: AbortSignal): ActivationLimits => ({ maxEntities: request.maxDatabaseEntries, maxBytes: request.maxDatabaseBytes, deadline: Date.now() + request.timeoutMs, ...(signal ? { signal } : {}) });
export async function privateDisposalDirectory(path: string) { await canonical(path, true); const info = await lstat(path); disposalEnsure(info.uid === process.getuid?.() && (info.mode & 0o077) === 0, 'Decommission records and parents must remain private to this operator'); return info; }
export const physicalIdentity = (info: { dev: number; ino: number; birthtimeMs: number }) => { disposalEnsure(Number.isFinite(info.birthtimeMs) && info.birthtimeMs > 0, 'Decommissioning requires filesystem creation-time identity to distinguish reused inodes'); return `${info.dev}:${info.ino}:${info.birthtimeMs}`; };

/** Complete logical PostgreSQL 18/schema-4 state and execution classification
 * share one read-only snapshot. Stopped-writer proof remains a caller obligation
 * because PostgreSQL sequence state is not transactional MVCC data. */
export async function captureDisposalDatabase(configuration: RecoveryConfiguration, password: string, limits: ActivationLimits, identity: { operationId: string; postgresContainer?: string }): Promise<{ snapshot: ActivationSnapshot; digest: string }> {
  const database = openActivationDatabase({ url: activationDatabaseUrl(configuration, password), role: 'source', limits });
  const state = await (async () => { try { return await database.transaction(async sql => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY'); await sql.query("SET LOCAL statement_timeout='10s'"); await sql.query("SET LOCAL lock_timeout='2s'"); await sql.query("SET LOCAL TIME ZONE 'UTC'");
    // Same transaction and connection for classification and snapshot, without migrations.
    await assertClassifiedDisposalTables({ ...database, query: sql.query.bind(sql) });
    await assertStockPostgresAuthority(sql, configuration.database.user);
    const snapshot = await captureActivationTransactionSnapshot(sql, limits);
    const complete = await captureUpgradeTransactionState(sql, { ...limits, maxRows: limits.maxEntities });
    classifyDisposalSnapshot(snapshot);
    disposalEnsure(configuration.subscription || !snapshot.entities.some(entity => entity.kind.startsWith('subscription-')), 'Subscription history requires complete credential-retirement inventory');
    disposalBounded(limits);
    return { snapshot, digest: activationDigest({ snapshot, completeStateDigest: complete.digest }) };
  }); } finally { await database.close(); } })();
  // Full trusted pg_dump DDL complements the same-transaction row/catalog
  // checkpoint. Both observations require the surrounding stopped-writer proof.
  const schema = await capturePostgresSchemaFingerprint({ configuration, password, operationId: identity.operationId, ...(identity.postgresContainer ? { container: identity.postgresContainer } : {}), limits, maxBytes: Math.min(limits.maxBytes, 100_000_000) });
  disposalBounded(limits); return { snapshot: state.snapshot, digest: activationDigest({ logicalStateDigest: state.digest, schema }) };
}

export async function readDisposalPlan(directory: string): Promise<{ plan: DisposalPlan; digest: string }> {
  await privateDisposalDirectory(directory); const path = join(directory, 'DISPOSAL-PLAN.json');
  await recoverInterruptedRecoveryPublication(path); const record = await readPrivateRecoveryRecord(path);
  disposalEnsure(record, 'No completed immutable decommission plan is available'); let parsed: unknown;
  try { parsed = JSON.parse(record.toString('utf8')); } catch { throw new Error('Invalid immutable decommission plan'); }
  const result = DisposalPlanSchema.safeParse(parsed); disposalEnsure(result.success, 'Unsupported immutable decommission plan');
  const plan = result.data;
  disposalEnsure(plan.request.directory === directory && plan.operatorUid === process.getuid?.(), 'Decommission plan belongs to another directory or operator');
  return { plan, digest: activationDigest(plan) };
}

/** Preparation writes only a new private archive and review records. Source
 * services, lifecycle records, database and captured files remain unchanged. */
export async function prepareDisposal(raw: DisposalRequest, options: DisposalOptions): Promise<{ plan: DisposalPlan; digest: string }> {
  const parsed = DisposalRequestSchema.safeParse(raw); disposalEnsure(parsed.success, 'Unsupported private decommission request'); const request = parsed.data, config = request.configuration, limits = disposalLimits(request, options.signal);
  disposalEnsure(options.quiesced, 'Decommission preparation requires explicit stopped-writer attestation');
  disposalEnsure(config.lifecycle && config.lifecycle.binding.controlDirectory !== request.directory, 'Decommissioning requires the external installation lifecycle authority');
  disposalEnsure(!config.roots.some(root => inside(root.path, request.directory) || inside(request.directory, root.path)) && !inside(request.directory, config.lifecycle.binding.controlDirectory) && !inside(config.lifecycle.binding.controlDirectory, request.directory), 'Retention directory must be separate from every source root and lifecycle authority');
  assertDisposalSubscriptionLayout(config, request.directory);
  await privateDisposalDirectory(dirname(request.directory));
  try { await mkdir(request.directory, { mode: 0o700 }); await syncDirectory(dirname(request.directory)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  await privateDisposalDirectory(request.directory);
  return withRecoveryLocks([join(request.directory, 'disposal.lock')], async held => {
    const existing = await readPrivateRecoveryRecord(join(request.directory, 'DISPOSAL-PLAN.json'));
    if (existing) { const retained = await readDisposalPlan(request.directory); disposalEnsure(activationDigest(retained.plan.request) === activationDigest(request), 'Retry must use the original immutable retention choices'); await verifyArchive(retained.plan.archive, retained.plan.archiveDigest, limits); return retained; }
    const pending = await readPrivateRecoveryRecord(join(request.directory, 'PREPARATION-STARTED.json'));
    disposalEnsure(!pending, 'Interrupted preparation requires a new private retention directory; preserve the incomplete archive for operator inspection');
    disposalEnsure(Date.parse(request.retention.reviewAfter) > Date.now(), 'Specify an explicit future retention review date');
    const operationId = randomUUID(), createdAt = new Date().toISOString();
    await createInstallationGuard(config.lifecycle!.binding).assertActive(); await validateBindings(config, limits);
    const adapter = postgresAdapter({ configuration: config, password: options.password, limits, ...(request.postgresContainer ? { container: request.postgresContainer } : {}) }, options.inspectProcesses ? { inspectProcesses: options.inspectProcesses } : {});
    await adapter.checkQuiescence(config);
    const subscription = await captureDisposalSubscription(config, request.directory, limits);
    const checkpoint = { operationId, ...(request.postgresContainer ? { postgresContainer: request.postgresContainer } : {}) };
    const before = await captureDisposalDatabase(config, options.password, limits, checkpoint), inventory = await captureSourceInventory(config, limits);
    disposalEnsure(!['postgres', 'template0', 'template1'].includes(before.snapshot.database.name), 'System PostgreSQL databases cannot be decommissioned');
    const containers: DisposalPlan['containers'] = [];
    const postgresContainerId = request.postgresContainer ? (await inspectComposeContainer(request.postgresContainer, limits)).Id : undefined;
    for (const name of config.stoppedContainers) { const observed = await inspectComposeContainer(name, limits); disposalEnsure(observed.Id !== postgresContainerId, 'The shared PostgreSQL server container can never be a disposal target'); disposalEnsure(['created', 'exited', 'dead'].includes(observed.State.Status), 'Every captured service container must be stopped'); containers.push({ name: observed.Name.slice(1), id: observed.Id, digest: composeContainerDigest(observed) }); }
    const initial = await classifyDisposalStorage({ configuration: config, inventory, snapshot: before.snapshot, archiveDigest: '0'.repeat(64), retiredAt: createdAt, limits });
    held(); await writeImmutableRecoveryRecord(join(request.directory, 'PREPARATION-STARTED.json'), { version: 1, operationId, requestDigest: activationDigest(request), createdAt });
    const archive = join(request.directory, 'retained-archive');
    const captured = await captureArchive({ configuration: config, destination: archive, sourceRevision: request.sourceRevision, quiesced: true, adapter, limits });
    const manifest = await verifyArchive(archive, captured.manifestSha256, limits);
    disposalEnsure(activationDigest(manifest.entries.filter(entry => entry.path !== 'postgres.dump')) === activationDigest(inventory), 'Retained archive does not match the complete reviewed source inventory');
    const after = await captureDisposalDatabase(config, options.password, limits, checkpoint);
    disposalEnsure(before.digest === after.digest, 'Database authority or provenance changed while preparing the retained archive');
    disposalEnsure(activationDigest(await captureSourceInventory(config, limits)) === activationDigest(inventory), 'Source files changed while preparing the retention plan');
    const classified = await classifyDisposalStorage({ configuration: config, inventory, snapshot: after.snapshot, archiveDigest: captured.manifestSha256, retiredAt: createdAt, limits });
    disposalEnsure(initial.journalDigest === classified.journalDigest && activationDigest(initial.retainedRoots) === activationDigest(classified.retainedRoots), 'Journal classification changed during preparation');
    const targets: DisposalPlan['targets'] = [];
    for (const root of config.roots) {
      await canonical(root.path); const info = await lstat(root.path), parent = await lstat(dirname(root.path));
      targets.push({ id: root.id, path: root.path, identity: physicalIdentity(info), parentIdentity: physicalIdentity(parent), type: info.isDirectory() ? 'directory' : 'file', disposition: classified.retainedRoots.includes(root.id) ? 'retain-delivered-target-or-effect-authority' : 'remove-operational-copy', quarantine: join(dirname(root.path), `.coform-dispose-${operationId}-${root.id}`) });
    }
    const entryIdentities = [];
    for (const entry of inventory) { disposalBounded(limits); const root = config.roots.find(root => inside(`roots/${root.id}`, entry.path))!; const path = join(root.path, entry.path.slice(`roots/${root.id}`.length)); entryIdentities.push({ path: entry.path, identity: physicalIdentity(await lstat(path)) }); }
    const plan = DisposalPlanSchema.parse({ version: 1, profile: 'coform-operational-decommission@1', operationId, createdAt, operatorUid: process.getuid!(), request, ...(subscription ? { subscription } : {}), archive, archiveDigest: captured.manifestSha256, archiveId: captured.archiveId, database: after.snapshot.database, databaseSnapshotDigest: after.digest, quarantinedDatabase: `coform_dispose_${operationId.replaceAll('-', '')}`, sourceInventory: inventory, sourceInventoryDigest: activationDigest(inventory), entryIdentities, containers, targets, effects: classified.effects, journalDigest: classified.journalDigest, retentionEvidence: classifyDisposalSnapshot(after.snapshot), removal: 'operational-copies-only', retained: 'archive-lifecycle-authority-delivered-targets-and-effect-tombstones' });
    assertDisposalSubscriptionLayout(config, request.directory, targets.map(target => target.quarantine));
    disposalEnsure(activationDigest((await captureDisposalSubscription(config, request.directory, limits)) ?? null) === activationDigest(subscription ?? null), 'Subscription authority changed while preparing retained archive');
    disposalEnsure(Buffer.byteLength(JSON.stringify(plan)) <= 15_000_000, 'Decommission review plan exceeds its private publication bound');
    await adapter.checkQuiescence(config); await createInstallationGuard(config.lifecycle!.binding).assertActive(); disposalBounded(limits); held();
    await writeImmutableRecoveryRecord(join(request.directory, 'DISPOSAL-PLAN.json'), plan);
    return { plan, digest: activationDigest(plan) };
  }, limits);
}
