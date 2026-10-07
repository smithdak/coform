import { readUpgradeRecord, writeUpgradeRecord as writeReceipt } from './upgrade-record.js';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { captureArchive, captureSourceInventory, RecoveryInventoryEntrySchema, verifyArchive } from '../recovery/archive.js';
import { inspectRecoveryApplication } from '../recovery/activation-application.js';
import { openActivationDatabase } from '../recovery/activation-database.js';
import { withRecoveryLocks } from '../recovery/authorize-targets.js';
import { postgresAdapter, type assertNoOpenSourceFiles } from '../recovery/postgres.js';
import { capturePostgresSchemaFingerprint, PostgresSchemaFingerprintSchema } from '../recovery/postgres-schema.js';
import { assertStockPostgresAuthority } from '../recovery/postgres-authority.js';
import { bounded, digest, privateDirectory, readRegular, type Limits } from './common.js';
import { verifyBuiltRelease } from './image.js';
import { assertUpgradeInstallationActive, UpgradePlanSchema, upgradeAuthorityDigest, upgradeDatabaseUrl, upgradeInspection, type UpgradePlan } from './upgrade-plan.js';
import { assertUpgradeStateUnchanged, captureUpgradeDatabaseState, UpgradeDatabaseStateSchema, type UpgradeStateLimits } from './upgrade-state.js';
import { upgradeEntityContent } from './upgrade-compatibility.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const checkpointPayload = z.strictObject({
  version: z.literal(1), operationId: z.uuid(), planDigest: hash,
  archive: z.string(), archiveDigest: hash, archiveId: z.uuid(),
  database: UpgradeDatabaseStateSchema, schema: PostgresSchemaFingerprintSchema, entityContentDigest: hash, inventory: z.array(RecoveryInventoryEntrySchema),
  sourceAuthorityDigest: hash, state: z.literal('all-writers-stopped; candidate-never-started'),
});
export const UpgradeCheckpointSchema = checkpointPayload.extend({ digest: hash }).superRefine((value, context) => { const { digest: expected, ...payload } = value; if (digest(payload) !== expected) context.addIssue({ code: 'custom', message: 'Upgrade checkpoint digest mismatch' }); });
export type UpgradeCheckpoint = z.infer<typeof UpgradeCheckpointSchema>;
export type UpgradeOperationOptions = { limits: UpgradeStateLimits; environment?: NodeJS.ProcessEnv; postgresContainer?: string; inspectProcesses?: typeof assertNoOpenSourceFiles };

export async function readUpgradePlan(directory: string, limits: Limits): Promise<UpgradePlan> {
  await privateDirectory(directory);
  const plan = UpgradePlanSchema.parse(JSON.parse((await readUpgradeRecord(join(directory, 'UPGRADE-PLAN.json'), 30_000_000, limits)).toString()));
  if (plan.request.directory !== directory) throw new Error('Upgrade plan cannot move to a different evidence directory');
  return plan;
}
export async function upgradeFileExists(path: string) {
  try { await lstat(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
export function upgradeSourceAdapter(plan: UpgradePlan, options: UpgradeOperationOptions) {
  const url = new URL(upgradeDatabaseUrl(plan.request, plan.sourceConfiguration, options.environment ?? process.env));
  return postgresAdapter({ configuration: plan.sourceConfiguration, password: decodeURIComponent(url.password), ...(options.postgresContainer ? { container: options.postgresContainer } : {}), limits: options.limits }, options.inspectProcesses ? { inspectProcesses: options.inspectProcesses } : {});
}
export async function captureUpgradeSchema(plan: UpgradePlan, options: UpgradeOperationOptions) {
  const password = decodeURIComponent(new URL(upgradeDatabaseUrl(plan.request, plan.sourceConfiguration, options.environment ?? process.env)).password);
  return capturePostgresSchemaFingerprint({ configuration: plan.sourceConfiguration, password, operationId: plan.operationId, ...(options.postgresContainer ? { container: options.postgresContainer } : {}), limits: options.limits });
}
export async function captureUpgradeSourceDatabase(plan: UpgradePlan, options: UpgradeOperationOptions) {
  const database = openActivationDatabase({ url: upgradeDatabaseUrl(plan.request, plan.sourceConfiguration, options.environment ?? process.env), role: 'source', limits: { ...options.limits, maxEntities: options.limits.maxRows } });
  try {
    await database.transaction(async sql => { await sql.query('SET TRANSACTION READ ONLY'); await assertStockPostgresAuthority(sql, plan.sourceConfiguration.database.user); });
    const snapshot = await captureUpgradeDatabaseState(database, options.limits);
    const { versions, ...identity } = plan.sourceDatabase;
    if (digest(snapshot.database) !== digest(identity) || digest(snapshot.versions) !== digest(versions)) throw new Error('Upgrade checkpoint selected a different database or schema history');
    return snapshot;
  } finally { await database.close(); }
}
export async function captureUpgradeEntityContent(plan: UpgradePlan, options: UpgradeOperationOptions) {
  const database = openActivationDatabase({ url: upgradeDatabaseUrl(plan.request, plan.sourceConfiguration, options.environment ?? process.env), role: 'source', limits: { ...options.limits, maxEntities: options.limits.maxRows } });
  try { return await upgradeEntityContent(database, options.limits); } finally { await database.close(); }
}
export async function assertUpgradeOriginalAuthority(plan: UpgradePlan, options: UpgradeOperationOptions): Promise<void> {
  await assertUpgradeInstallationActive(plan.sourceConfiguration);
  if (upgradeAuthorityDigest(await upgradeInspection(plan.sourceConfiguration, options.limits)) !== plan.sourceAuthorityDigest) throw new Error('Original installed authority differs from the reviewed upgrade plan');
  if (plan.sourceHostApplication) {
    const current = await inspectRecoveryApplication({ directory: plan.sourceHostApplication.directory, webDistDirectory: plan.request.sourceWebDistDirectory!, limits: { ...options.limits, maxEntities: options.limits.maxRows } });
    if (digest(current) !== digest(plan.sourceHostApplication)) throw new Error('Original host release changed after upgrade review');
  }
}

/** Creates the pre-start archive itself under stopped-source checks, binding its
 * actual dump to complete before/after DB snapshots. The CLI has no process
 * visibility override; the optional injected inspector is only for fixtures. */
export async function checkpointUpgrade(input: { directory: string; acceptedPlanDigest: string; quiesced: boolean }, options: UpgradeOperationOptions): Promise<UpgradeCheckpoint> {
  const plan = await readUpgradePlan(input.directory, options.limits);
  if (!input.quiesced || input.acceptedPlanDigest !== plan.digest) throw new Error('Stopped-source confirmation and exact upgrade plan acceptance are required');
  return withRecoveryLocks([join(input.directory, 'upgrade.lock')], async held => {
    if (await upgradeFileExists(join(input.directory, 'CANDIDATE-STARTED.json'))) throw new Error('Candidate startup crossed the upgrade rollback boundary; a new checkpoint cannot replace the original');
    if (await upgradeFileExists(join(input.directory, 'CHECKPOINT.json'))) throw new Error('Upgrade checkpoint already exists; use its immutable receipt');
    await assertUpgradeOriginalAuthority(plan, options);
    if (digest(await verifyBuiltRelease(plan.request.currentPackage, options.limits)) !== digest(plan.current.image) || digest(await verifyBuiltRelease(plan.request.candidatePackage, options.limits)) !== digest(plan.candidate.image)) throw new Error('Reviewed release image evidence changed');
    const adapter = upgradeSourceAdapter(plan, options); await adapter.checkQuiescence(plan.sourceConfiguration);
    const before = await captureUpgradeSourceDatabase(plan, options);
    const schema = await captureUpgradeSchema(plan, options);
    const entityContentDigest = await captureUpgradeEntityContent(plan, options);
    const inventory = await captureSourceInventory(plan.sourceConfiguration, options.limits);
    const archive = join(input.directory, 'original-release-archive');
    // A crash after archive creation but before CHECKPOINT publication requires a
    // new review directory. Never adopt an unreceipted dump or nonempty target.
    held(); bounded(options.limits);
    const captured = await captureArchive({ configuration: plan.sourceConfiguration, destination: archive, sourceRevision: plan.current.manifest.revision, quiesced: true, adapter, limits: options.limits });
    const verified = await verifyArchive(archive, captured.manifestSha256, options.limits);
    if (digest(verified.entries.filter(entry => entry.path.startsWith('roots/'))) !== digest(inventory)) throw new Error('Original operational files changed while capturing the upgrade archive');
    const after = await captureUpgradeSourceDatabase(plan, options); assertUpgradeStateUnchanged(before, after);
    if (digest(await captureUpgradeSchema(plan, options)) !== digest(schema)) throw new Error('Database schema changed during the original upgrade archive capture');
    await adapter.checkQuiescence(plan.sourceConfiguration); await assertUpgradeOriginalAuthority(plan, options);
    if (digest(await captureSourceInventory(plan.sourceConfiguration, options.limits)) !== digest(inventory)) throw new Error('Original files changed after upgrade archive capture');
    const payload = checkpointPayload.parse({ version: 1, operationId: plan.operationId, planDigest: plan.digest, archive, archiveDigest: captured.manifestSha256, archiveId: captured.archiveId, database: before, schema, entityContentDigest, inventory, sourceAuthorityDigest: plan.sourceAuthorityDigest, state: 'all-writers-stopped; candidate-never-started' });
    const checkpoint = UpgradeCheckpointSchema.parse({ ...payload, digest: digest(payload) }); held(); bounded(options.limits);
    await writeReceipt(join(input.directory, 'CHECKPOINT.json'), checkpoint); return checkpoint;
  }, options.limits);
}

export async function readUpgradeCheckpoint(plan: UpgradePlan, limits: Limits): Promise<UpgradeCheckpoint> {
  const checkpoint = UpgradeCheckpointSchema.parse(JSON.parse((await readUpgradeRecord(join(plan.request.directory, 'CHECKPOINT.json'), 30_000_000, limits)).toString()));
  if (checkpoint.operationId !== plan.operationId || checkpoint.planDigest !== plan.digest || checkpoint.sourceAuthorityDigest !== plan.sourceAuthorityDigest || checkpoint.archive !== join(plan.request.directory, 'original-release-archive')) throw new Error('Upgrade checkpoint belongs to another plan or archive');
  const archive = await verifyArchive(checkpoint.archive, checkpoint.archiveDigest, limits);
  if (archive.archiveId !== checkpoint.archiveId || archive.sourceRevision !== plan.current.manifest.revision || digest(archive.configuration) !== digest(plan.sourceConfiguration) || digest(archive.entries.filter(entry => entry.path.startsWith('roots/'))) !== digest(checkpoint.inventory)) throw new Error('Upgrade checkpoint archive does not bind the original release and full operational inventory');
  return checkpoint;
}

/** No waivers: every captured byte, authority record and logical DB value must
 * remain unchanged. Original service containers/configuration must be retained.
 * This proves eligibility for the existing original-release activation path;
 * it never authorizes restarting an old image against candidate-mutated data. */
export async function proveUpgradeSourceUnchanged(plan: UpgradePlan, checkpoint: UpgradeCheckpoint, options: UpgradeOperationOptions): Promise<void> {
  await assertUpgradeOriginalAuthority(plan, options);
  const adapter = upgradeSourceAdapter(plan, options); await adapter.checkQuiescence(plan.sourceConfiguration);
  assertUpgradeStateUnchanged(checkpoint.database, await captureUpgradeSourceDatabase(plan, options));
  if (digest(checkpoint.schema) !== digest(await captureUpgradeSchema(plan, options))) throw new Error('Database schema changed after the upgrade checkpoint; original-release restore bridge is refused');
  if (digest(checkpoint.inventory) !== digest(await captureSourceInventory(plan.sourceConfiguration, options.limits))) throw new Error('Candidate changed captured operational files; original-release restore bridge is refused');
  await adapter.checkQuiescence(plan.sourceConfiguration);
}
