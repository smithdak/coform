import { writeUpgradeRecord as writeReceipt } from './upgrade-record.js';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { RecoveryConfigurationSchema, type RecoveryConfiguration } from '../recovery/archive.js';
import { openActivationDatabase } from '../recovery/activation-database.js';
import { ApplicationEvidenceSchema, inspectRecoveryApplication } from '../recovery/activation-application.js';
import { installationFromEnvironment } from '../../packages/installation/src/index.js';
import { assertStockPostgresAuthority } from '../recovery/postgres-authority.js';
import { RecoveryInspectionManifestSchema, validateRecoveryInspection, type RecoveryInspectionManifest } from '../recovery/inventory.js';
import { bounded, digest, privateDirectory, readRegular, type Limits } from './common.js';
import { ReleaseImageReceiptSchema, verifyBuiltRelease } from './image.js';
import { ReleaseManifestSchema, verifyReleasePackage, type ReleaseManifest } from './package.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/), revision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const absolute = z.string().max(4096).refine(value => value.startsWith('/') && !/[\x00-\x1f\x7f\\]/.test(value) && !value.split('/').slice(1).some(part => !part || part === '.' || part === '..'));
export const UpgradeRequestSchema = z.strictObject({
  version: z.literal(1), directory: absolute, currentPackage: absolute, candidatePackage: absolute, recoveryConfiguration: absolute,
  candidateApiPort: z.number().int().min(1024).max(65535),
  sourceWebDistDirectory: absolute.optional(), databaseUrlEnvironment: z.string().regex(/^[A-Z][A-Z0-9_]+$/),
  compatibility: z.strictObject({
    currentRevision: revision, candidateRevision: revision, reviewer: z.string().min(1).max(200), rationale: z.string().min(20).max(4000),
    decision: z.literal('reviewed-forward-only'),
    entities: z.literal('preserve-authority-accounting-and-recorded-operations'),
    configuration: z.literal('preserve-service-authority-and-physical-bindings'),
  }),
});
export type UpgradeRequest = z.infer<typeof UpgradeRequestSchema>;
const databaseIdentity = z.strictObject({ systemIdentifier: z.string().regex(/^\d+$/), oid: z.string().regex(/^\d+$/), name: z.string(), serverVersion: z.string().regex(/^18\d{4}$/), versions: z.tuple([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) });
const planPayload = z.strictObject({
  version: z.literal(1), operationId: z.uuid(), createdAt: z.iso.datetime(), request: UpgradeRequestSchema,
  current: z.strictObject({ manifest: ReleaseManifestSchema, image: ReleaseImageReceiptSchema }),
  candidate: z.strictObject({ manifest: ReleaseManifestSchema, image: ReleaseImageReceiptSchema }),
  sourceConfiguration: RecoveryConfigurationSchema, sourceAuthorityDigest: hash, sourceDatabase: databaseIdentity,
  migrationFiles: z.array(z.strictObject({ path: z.string(), sha256: hash })).length(4),
  sourceHostApplication: ApplicationEvidenceSchema.optional(),
  rollbackBoundary: z.literal('first-candidate-start'),
  restoreBridge: z.literal('before-reopening-only; complete-unchanged-state-proof-required'),
  status: z.literal('proposed; no-installed-action-authorized'),
});
export const UpgradePlanSchema = planPayload.extend({ digest: hash }).superRefine((value, context) => { const { digest: expected, ...payload } = value; if (digest(payload) !== expected) context.addIssue({ code: 'custom', message: 'Upgrade review plan digest mismatch' }); });
export type UpgradePlan = z.infer<typeof UpgradePlanSchema>;

/** Stop/start changes observation timestamps and Docker State, but cannot alter
 * the reviewed executable, credentials, topology or effective service settings. */
export function upgradeAuthorityDigest(manifest: RecoveryInspectionManifest): string {
  const subscription = manifest.snapshots.find(file => file.path === join(manifest.selection.directory, 'subscription-registration.json'));
  return digest({ configurationDigest: manifest.configurationDigest, selection: manifest.selection, containers: manifest.containers, hosts: manifest.hosts, sourceFiles: manifest.sourceFiles, environments: manifest.snapshots.filter(file => file.path.endsWith('.env')), ...(subscription ? { subscription } : {}) });
}
/** Review receipts and candidate environment files may contain private service
 * settings. Keep every output outside excluded rotating credential storage too. */
export function assertUpgradeReviewDirectory(request: Pick<UpgradeRequest, 'directory' | 'currentPackage' | 'candidatePackage'>, source: RecoveryConfiguration): void {
  if (!source.lifecycle) throw new Error('Upgrade requires original installation lifecycle authority');
  const protectedPaths = [request.currentPackage, request.candidatePackage, ...source.roots.map(root => root.path), source.lifecycle.binding.controlDirectory, ...(source.subscription ? [source.subscription.credentialDirectory] : [])];
  if (protectedPaths.some(path => request.directory === path || request.directory.startsWith(path + '/') || path.startsWith(request.directory + '/'))) throw new Error('Upgrade review evidence must be outside release, captured data, subscription credentials and installation control roots');
}
export function unchangedSchemaFourMigrations(current: ReleaseManifest, candidate: ReleaseManifest) {
  const select = (manifest: ReleaseManifest) => manifest.sourceFiles.filter(file => file.path.startsWith('packages/persistence/migrations/')).map(file => ({ path: file.path, sha256: file.sha256 })).sort((a, b) => a.path.localeCompare(b.path));
  const before = select(current), after = select(candidate);
  if (before.length !== 4 || before.some((file, index) => !new RegExp(`/000${index + 1}_[a-z_]+\\.sql$`).test(file.path)) || digest(before) !== digest(after)) throw new Error('Initial application upgrade supports the reviewed schema4-to-schema4 pair only; changed or additional migrations require a separate compatibility implementation');
  return before;
}
export async function upgradeInspection(configuration: RecoveryConfiguration, limits: Limits): Promise<RecoveryInspectionManifest> {
  if (!configuration.inspection || !configuration.lifecycle) throw new Error('Upgrade requires the current effective installation inventory and original lifecycle binding');
  const inspection = async () => RecoveryInspectionManifestSchema.parse(JSON.parse((await readRegular(configuration.inspection!.manifestFile, 10_000_000, limits)).toString()));
  const before = await inspection();
  // Promotion replaces the four original Compose services. Optional hosts need
  // a separately reviewed checkout/configuration replacement before admission.
  if (configuration.subscription && before.hosts.length) throw new Error('Subscription upgrade currently supports the original Compose runner profile without optional host supervisors');
  await validateRecoveryInspection(configuration, limits);
  const current = await inspection();
  if (digest(current) !== digest(before)) throw new Error('Effective installation inventory changed during upgrade inspection');
  return current;
}
export async function assertUpgradeInstallationActive(configuration: RecoveryConfiguration): Promise<void> {
  if (!configuration.lifecycle) throw new Error('Upgrade requires original installation lifecycle authority');
  const guard = await installationFromEnvironment({ COFORM_INSTALLATION_PROFILE: 'private-team', COFORM_INSTALLATION_BINDING: configuration.lifecycle.bindingFile, COFORM_INSTALLATION_CONTROL_DIRECTORY: configuration.lifecycle.binding.controlDirectory });
  if (!guard || digest(guard.binding) !== digest(configuration.lifecycle.binding)) throw new Error('Upgrade installation binding differs from its reviewed original generation');
  await guard.assertActive();
}
export function upgradeDatabaseUrl(request: UpgradeRequest, configuration: RecoveryConfiguration, environment: NodeJS.ProcessEnv): string {
  const value = environment[request.databaseUrlEnvironment]; if (!value) throw new Error('The explicit private upgrade database URL environment value is missing');
  let url: URL; try { url = new URL(value); } catch { throw new Error('Invalid private upgrade database binding'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== configuration.database.host || Number(url.port || 5432) !== configuration.database.port || decodeURIComponent(url.pathname.slice(1)) !== configuration.database.name || decodeURIComponent(url.username) !== configuration.database.user || !url.password || url.search || url.hash) throw new Error('Upgrade database URL does not select the inspected original database');
  return value;
}

/** Read-only proposal before stopping writers. A later stopped-source checkpoint
 * and complete verified archive are separate gates; this file authorizes neither
 * process replacement nor data mutation. All retained evidence stays private. */
export async function prepareUpgradePlan(input: unknown, limits: Limits, environment: NodeJS.ProcessEnv = process.env): Promise<UpgradePlan> {
  const request = UpgradeRequestSchema.parse(input); bounded(limits); await privateDirectory(dirname(request.directory));
  const sourceConfiguration = RecoveryConfigurationSchema.parse(JSON.parse((await readRegular(request.recoveryConfiguration, 5_000_000, limits)).toString()));
  assertUpgradeReviewDirectory(request, sourceConfiguration);
  const source = await upgradeInspection(sourceConfiguration, limits); await assertUpgradeInstallationActive(sourceConfiguration);
  const currentManifest = await verifyReleasePackage(request.currentPackage, limits), currentImage = await verifyBuiltRelease(request.currentPackage, limits);
  const candidateManifest = await verifyReleasePackage(request.candidatePackage, limits), candidateImage = await verifyBuiltRelease(request.candidatePackage, limits);
  if (request.compatibility.currentRevision !== currentManifest.revision || request.compatibility.candidateRevision !== candidateManifest.revision || source.selection.sourceRevision !== currentManifest.revision || currentImage.imageId === candidateImage.imageId) throw new Error('Upgrade compatibility review must name the exact distinct current and candidate release pair');
  for (const component of ['api', 'runner', 'realtime', 'workflow']) {
    const file = join(source.selection.directory, `container-${component}.json`);
    const container = z.object({ Image: z.literal(currentImage.imageId) }).safeParse(JSON.parse((await readRegular(file, 10_000_000, limits)).toString()));
    if (!container.success) throw new Error('Current installed core images do not match their independently verified release receipt');
  }
  const migrationFiles = unchangedSchemaFourMigrations(currentManifest, candidateManifest);
  if (!candidateManifest.sourceFiles.some(file => file.path === 'apps/api/src/maintenance.ts')) throw new Error('Candidate release does not contain the explicit API maintenance protocol');
  let sourceHostApplication;
  if (source.hosts.length) {
    if (!request.sourceWebDistDirectory || source.hosts.some(host => host.selection.checkoutDirectory !== source.selection.sourceCheckoutDirectory)) throw new Error('Host worker upgrades require the exact shared reviewed source checkout and web build');
    sourceHostApplication = await inspectRecoveryApplication({ directory: source.selection.sourceCheckoutDirectory, webDistDirectory: request.sourceWebDistDirectory, limits: { ...limits, maxEntities: 100_000, maxBytes: 100_000_000 } });
    if (sourceHostApplication.revision !== currentManifest.revision) throw new Error('Host workers differ from the current reviewed image release');
  }
  const database = openActivationDatabase({ url: upgradeDatabaseUrl(request, sourceConfiguration, environment), role: 'source', limits: { ...limits, maxEntities: 100_000, maxBytes: 100_000_000 } });
  let sourceDatabase;
  try {
    await database.transaction(async sql => { await sql.query('SET TRANSACTION READ ONLY'); await assertStockPostgresAuthority(sql, sourceConfiguration.database.user); });
    const identity = (await database.query(`SELECT (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier", (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid, current_database() AS name, current_setting('server_version_num') AS "serverVersion"`))[0];
    const versions = (await database.query<{ version: number }>('SELECT version FROM public.schema_migrations ORDER BY version')).map(row => row.version);
    sourceDatabase = databaseIdentity.parse({ ...identity, versions });
  } finally { await database.close(); }
  if (upgradeAuthorityDigest(await upgradeInspection(sourceConfiguration, limits)) !== upgradeAuthorityDigest(source)) throw new Error('Source authority changed while preparing the upgrade review');
  const payload = planPayload.parse({ version: 1, operationId: randomUUID(), createdAt: new Date().toISOString(), request,
    current: { manifest: currentManifest, image: currentImage }, candidate: { manifest: candidateManifest, image: candidateImage }, sourceConfiguration, sourceAuthorityDigest: upgradeAuthorityDigest(source), sourceDatabase, migrationFiles,
    ...(sourceHostApplication ? { sourceHostApplication } : {}), rollbackBoundary: 'first-candidate-start', restoreBridge: 'before-reopening-only; complete-unchanged-state-proof-required', status: 'proposed; no-installed-action-authorized' });
  const plan = UpgradePlanSchema.parse({ ...payload, digest: digest(payload) }); bounded(limits);
  await mkdir(request.directory, { mode: 0o700 }); await writeReceipt(join(request.directory, 'UPGRADE-PLAN.json'), plan); return plan;
}
