import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { digest } from '../../packages/delivery/src/shared.js';
import { OidcConfigurationSchema } from '../../apps/api/src/auth.js';
import { MembershipSchema } from '../../packages/contracts/src/index.js';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { createInstallationGuard, InstallationBindingSchema } from '../../packages/installation/src/index.js';
import { captureSourceInventory, RecoveryConfigurationSchema, RecoveryInventoryEntrySchema, validateBindings, verifyArchive, type RecoveryConfiguration } from './archive.js';
import { ApplicationEvidenceSchema, inspectRecoveryApplication } from './activation-application.js';
import { CompiledRecoveryConfigurationSchema, compileRecoveryConfiguration, readRecoveryDispatcher, readRecoveryServiceEnvironment, RecoveryConfigurationInputSchema } from './activation-configuration.js';
import { SubscriptionWorkerConfigurationSchema } from '../../packages/subscription-worker/src/index.js';
import { inspectSubscriptionRecoveryContext } from './subscription-recovery.js';
import { assertSubscriptionActivationCurrent, prepareSubscriptionActivation, SubscriptionActivationEvidenceSchema } from './subscription-activation.js';
import { openActivationDatabase } from './activation-database.js';
import { replacementDispatcher } from './activation-dispatcher.js';
import { restoredPath, verifyPristineRestore } from './activation-inventory.js';
import { activationDigest, ActivationSnapshotSchema, captureActivationSnapshot, DatabaseActivationPlanSchema, planDatabaseActivation, type ActivationLimits } from './activation-state.js';
import { authorizeOfflineTargets, withRecoveryLocks } from './authorize-targets.js';
import { postgresAdapter, rehearsePostgresRestore, assertNoOpenSourceFiles } from './postgres.js';

const absolute = z.string().refine(value => isAbsolute(value) && resolve(value) === value && value !== '/');
const checksum = z.string().regex(/^[a-f0-9]{64}$/);
export const InstallationActivationRequestSchema = z.strictObject({
  version: z.literal(1), archive: absolute, checksum, staged: absolute,
  targetDatabase: z.string().regex(/^coform_restore_[a-z0-9_]{8,48}$/), postgresContainer: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/).optional(),
  applicationDirectory: absolute, webDistDirectory: absolute, sourceApplicationDirectory: absolute, sourceWebDistDirectory: absolute,
  temporalAddress: RecoveryConfigurationInputSchema.shape.temporalAddress,
  endpoints: RecoveryConfigurationInputSchema.shape.endpoints, environmentFiles: RecoveryConfigurationInputSchema.shape.environmentFiles,
  subscription: z.strictObject({ recovery: z.strictObject({ directory: absolute, acceptedPlanDigest: checksum }), runnerPreparedDirectory: absolute, engineeringCertificate: z.strictObject({ directory: absolute, acceptedCertificateDigest: checksum }).optional() }).optional(),
  timeoutMs: z.number().int().min(1000).max(3_600_000), maxDatabaseEntries: z.number().int().positive().max(100_000), maxDatabaseBytes: z.number().int().positive().max(8_000_000),
});
export type InstallationActivationRequest = z.infer<typeof InstallationActivationRequestSchema>;
export const InstallationActivationPlanSchema = z.strictObject({
  version: z.literal(1), operationId: z.string().uuid(), createdAt: z.iso.datetime(), request: InstallationActivationRequestSchema,
  sourceConfiguration: RecoveryConfigurationSchema, previous: InstallationBindingSchema, replacement: InstallationBindingSchema, bindingFile: absolute,
  sourceInventory: z.array(RecoveryInventoryEntrySchema), sourceInventoryDigest: checksum,
  pristine: z.strictObject({ stagedIdentity: z.string(), inventoryDigest: checksum }),
  database: DatabaseActivationPlanSchema, replacementDatabaseUrl: z.string(),
  application: ApplicationEvidenceSchema, sourceApplication: ApplicationEvidenceSchema, configuration: CompiledRecoveryConfigurationSchema,
  previousDispatcher: RecoveryConfigurationInputSchema.shape.dispatcher,
  temporalDirectory: absolute, temporalDirectoryIdentity: z.string(),
  subscription: SubscriptionActivationEvidenceSchema.optional(),
});
export type InstallationActivationPlan = z.infer<typeof InstallationActivationPlanSchema>;
const DatabaseRestorationSchema = z.strictObject({ version: z.literal(1), archiveDigest: checksum, snapshot: ActivationSnapshotSchema });

export function activationLimits(request: InstallationActivationRequest, signal?: AbortSignal): ActivationLimits {
  return { maxEntities: request.maxDatabaseEntries, maxBytes: request.maxDatabaseBytes, deadline: Date.now() + request.timeoutMs, ...(signal ? { signal } : {}) };
}
export function activationDatabaseUrl(configuration: RecoveryConfiguration, password: string, database = configuration.database.name): string {
  const url = new URL(`postgres://127.0.0.1:${configuration.database.port}`); url.username = configuration.database.user; url.password = password; url.pathname = database; return url.href;
}
export async function readActivationPlan(staged: string): Promise<InstallationActivationPlan | undefined> {
  const path = join(staged, 'ACTIVATION-PLAN.json'); await recoverInterruptedRecoveryPublication(path);
  const bytes = await readPrivateRecoveryRecord(path); return bytes ? InstallationActivationPlanSchema.parse(JSON.parse(bytes.toString('utf8'))) : undefined;
}

/** Prepares new replacement state and a private reviewable decision. It never
 * retires the source, publishes replacement credentials, or activates services. */
async function prepareInstallationActivationUnlocked(input: InstallationActivationRequest, options: { password: string; signal?: AbortSignal; inspectProcesses?: typeof assertNoOpenSourceFiles; afterDatabaseRestore?: () => Promise<void> }, limits: ActivationLimits): Promise<{ plan: InstallationActivationPlan; planDigest: string }> {
  const request = InstallationActivationRequestSchema.parse(input);
  const prior = await readActivationPlan(request.staged);
  if (prior) {
    if (activationDigest(prior.request) !== activationDigest(request)) throw new Error('This quarantine already belongs to another immutable activation request');
    await preflightActivationTargets(prior, options, limits);
    return { plan: prior, planDigest: activationDigest(prior) };
  }
  const manifest = await verifyArchive(request.archive, request.checksum, limits);
  const sourceConfiguration = manifest.configuration;
  if (Boolean(sourceConfiguration.subscription) !== Boolean(request.subscription)) throw new Error('Subscription restoration requires the separately reviewed fresh-sign-in configuration protocol');
  const context = request.subscription ? await inspectSubscriptionRecoveryContext(request.subscription.recovery, { password: options.password, limits, ...(options.inspectProcesses ? { inspectProcesses: options.inspectProcesses } : {}) }) : undefined;
  if (context && (context.plan.request.archive !== request.archive || context.plan.request.checksum !== request.checksum || context.plan.request.staged !== request.staged || context.plan.request.sourceApplicationDirectory !== request.sourceApplicationDirectory || context.plan.request.sourceWebDistDirectory !== request.sourceWebDistDirectory || activationDigest(context.plan.sourceConfiguration) !== activationDigest(sourceConfiguration))) throw new Error('Subscription prelude belongs to another archive, quarantine or source authority');
  const subscriptionRetirement = context ? { operationId: context.plan.operationId, destinationDirectory: context.plan.request.targetCredentialDirectory, metadataDigest: context.plan.metadata.digest } : undefined;
  const previous = sourceConfiguration.lifecycle?.binding;
  const temporalRoot = sourceConfiguration.roots.find(root => root.components.length === 1 && root.components[0] === 'temporal');
  if (!temporalRoot || restoredPath(sourceConfiguration, request.staged, sourceConfiguration.temporal.directory) !== restoredPath(sourceConfiguration, request.staged, temporalRoot.path)) throw new Error('Activation requires Temporal in its own exact declared directory root');
  if (!previous || request.targetDatabase === sourceConfiguration.database.name) throw new Error('Activation requires the original external installation authority and a distinct replacement database');
  await createInstallationGuard(previous).assertActive(); await validateBindings(sourceConfiguration, limits, subscriptionRetirement ? { subscriptionRetirement } : {});
  const pristine = await verifyPristineRestore({ archive: request.archive, manifestSha256: request.checksum, staged: request.staged, limits });
  const adapter = postgresAdapter({ configuration: sourceConfiguration, password: options.password, limits, ...(request.postgresContainer ? { container: request.postgresContainer } : {}), ...(subscriptionRetirement ? { subscriptionRetirement } : {}) }, { inspectProcesses: (roots, bounds) => (options.inspectProcesses ?? assertNoOpenSourceFiles)([...roots, request.sourceApplicationDirectory], bounds) });
  await adapter.checkQuiescence(sourceConfiguration);
  await (options.inspectProcesses ?? assertNoOpenSourceFiles)([...sourceConfiguration.roots.map(root => restoredPath(sourceConfiguration, request.staged, root.path)), ...(context ? [context.plan.request.targetCredentialDirectory] : [])], limits);
  const sourceInventory = await captureSourceInventory(sourceConfiguration, limits);
  const sourceInventoryDigest = activationDigest(sourceInventory);
  const source = openActivationDatabase({ url: activationDatabaseUrl(sourceConfiguration, options.password), role: 'source', limits });
  let sourceSnapshot;
  try { sourceSnapshot = await captureActivationSnapshot(source, limits); } finally { await source.close(); }
  if (context && activationDigest(sourceSnapshot) !== context.plan.sourceSnapshotDigest) throw new Error('Current source authority or accounting differs from the accepted subscription prelude');
  const sourceRunner = context ? await readRecoveryServiceEnvironment(sourceConfiguration, request.environmentFiles.runner, limits) : undefined;
  const sourceEngineering = context && request.environmentFiles.engineering ? await readRecoveryServiceEnvironment(sourceConfiguration, request.environmentFiles.engineering, limits) : undefined;
  const subscription = context ? await prepareSubscriptionActivation(context, { runnerPreparedDirectory: request.subscription!.runnerPreparedDirectory, sourceRunner: SubscriptionWorkerConfigurationSchema.parse(JSON.parse(sourceRunner!['COFORM_SUBSCRIPTION_CONFIG'] ?? 'null')), ...(sourceEngineering?.['COFORM_SUBSCRIPTION_CONFIG'] ? { sourceEngineering: SubscriptionWorkerConfigurationSchema.parse(JSON.parse(sourceEngineering['COFORM_SUBSCRIPTION_CONFIG'])) } : {}), ...(request.subscription!.engineeringCertificate ? { engineeringCertificate: request.subscription!.engineeringCertificate, password: options.password } : {}), ...(options.inspectProcesses ? { inspectProcesses: options.inspectProcesses } : {}), limits }) : undefined;
  const replacementDatabaseUrl = activationDatabaseUrl(sourceConfiguration, options.password, request.targetDatabase);
  const restorePath = join(request.staged, 'DATABASE-RESTORED.json'); await recoverInterruptedRecoveryPublication(restorePath);
  const previousRestore = await readPrivateRecoveryRecord(restorePath);
  if (!previousRestore) { await rehearsePostgresRestore({ configuration: sourceConfiguration, archiveDump: join(request.archive, 'postgres.dump'), targetDatabase: request.targetDatabase, password: options.password, limits, ...(request.postgresContainer ? { container: request.postgresContainer } : {}) }); await options.afterDatabaseRestore?.(); }
  const target = openActivationDatabase({ url: replacementDatabaseUrl, role: 'replacement', limits });
  let restored;
  try { await assertExclusiveReplacement(target); restored = await captureActivationSnapshot(target, limits); } finally { await target.close(); }
  const restoration = { version: 1 as const, archiveDigest: request.checksum, snapshot: restored };
  if (previousRestore && activationDigest(DatabaseRestorationSchema.parse(JSON.parse(previousRestore.toString('utf8')))) !== activationDigest(restoration)) throw new Error('The previously prepared replacement database changed before review');
  await writeImmutableRecoveryRecord(restorePath, restoration);
  const operationId = randomUUID(), createdAt = new Date().toISOString(), generationId = randomUUID();
  const replacement = InstallationBindingSchema.parse({ ...previous, generationId });
  const bindingFile = join(previous.controlDirectory, `recovery-${generationId}.binding.json`);
  const previousDispatcher = await readRecoveryDispatcher(sourceConfiguration, request.environmentFiles.workflow, limits);
  const configuration = await compileRecoveryConfiguration({ sourceConfiguration, staged: request.staged, binding: replacement, bindingFile, webDistDirectory: request.webDistDirectory, replacementDatabaseUrl, temporalAddress: request.temporalAddress, dispatcher: replacementDispatcher(previousDispatcher, generationId), endpoints: request.endpoints, environmentFiles: request.environmentFiles, ...(subscription ? { subscription } : {}) }, limits);
  const database = planDatabaseActivation({ source: sourceSnapshot, restored, operationId, createdAt, archiveDigest: request.checksum });
  const apiEnvironment = configuration.services.find(service => service.name === 'api')!.environment;
  const oidc = OidcConfigurationSchema.parse(JSON.parse(apiEnvironment['COFORM_OIDC_CONFIG']!));
  for (const scope of database.restoredScopeDigests) {
    const administrator = database.currentSecurity.filter(value => value.kind === 'membership').map(value => MembershipSchema.parse(value.body)).some(member => activationDigest(member.scope) === scope && member.role === 'admin' && !member.revokedAt && database.currentIdentities.some(identity => identity.actorId === member.actorId && identity.issuer === oidc.issuer));
    if (!administrator) throw new Error('A restored engagement has no current administrator for the configured OIDC issuer');
  }
  const application = await inspectRecoveryApplication({ directory: request.applicationDirectory, webDistDirectory: request.webDistDirectory, limits });
  const sourceApplication = request.sourceApplicationDirectory === request.applicationDirectory && request.sourceWebDistDirectory === request.webDistDirectory ? application : await inspectRecoveryApplication({ directory: request.sourceApplicationDirectory, webDistDirectory: request.sourceWebDistDirectory, limits });
  if (application.revision !== manifest.sourceRevision || sourceApplication.revision !== manifest.sourceRevision) throw new Error('Recovery requires the exact archived application release; upgrade it after verified recovery');
  const temporalDirectory = restoredPath(sourceConfiguration, request.staged, sourceConfiguration.temporal.directory);
  const temporal = await lstat(temporalDirectory);
  const plan = InstallationActivationPlanSchema.parse({ version: 1, operationId, createdAt, request, sourceConfiguration, previous, replacement, bindingFile, sourceInventory, sourceInventoryDigest, pristine, database, replacementDatabaseUrl, application, sourceApplication, configuration, previousDispatcher, temporalDirectory, temporalDirectoryIdentity: `${temporal.dev}:${temporal.ino}`, ...(subscription ? { subscription } : {}) });
  if (Buffer.byteLength(JSON.stringify(plan)) > 15_000_000) throw new Error('Activation review plan exceeds its private publication bound');
  await adapter.checkQuiescence(sourceConfiguration);
  if (activationDigest(await captureSourceInventory(sourceConfiguration, limits)) !== sourceInventoryDigest) throw new Error('Current source files changed during preparation');
  const finalSource = openActivationDatabase({ url: activationDatabaseUrl(sourceConfiguration, options.password), role: 'source', limits });
  try { if (activationDigest(await captureActivationSnapshot(finalSource, limits)) !== database.sourceSnapshotDigest) throw new Error('Current source authority or accounting changed during preparation'); } finally { await finalSource.close(); }
  await createInstallationGuard(previous).assertActive(); limits.signal?.throwIfAborted();
  if (subscription) await assertSubscriptionActivationCurrent(subscription, limits);
  if (Date.now() >= limits.deadline) throw new Error('Activation preparation deadline expired');
  await writeImmutableRecoveryRecord(join(request.staged, 'ACTIVATION-PLAN.json'), plan);
  await preflightActivationTargets(plan, options, limits);
  return { plan, planDigest: activationDigest(plan) };
}

export async function prepareInstallationActivation(input: InstallationActivationRequest, options: { password: string; quiesced: boolean; signal?: AbortSignal; inspectProcesses?: typeof assertNoOpenSourceFiles; afterDatabaseRestore?: () => Promise<void> }): Promise<{ plan: InstallationActivationPlan; planDigest: string }> {
  if (!options.quiesced) throw new Error('Activation preparation requires stopped-writer attestation');
  const request = InstallationActivationRequestSchema.parse(input), limits = activationLimits(request, options.signal);
  return withRecoveryLocks([join(request.staged, '.installation-activation.lock')], async assertHeld => {
    const result = await prepareInstallationActivationUnlocked(request, options, limits); assertHeld(); return result;
  }, limits);
}

/** Validate every Git/staging physical identity and original intent before an
 * operator can retire the installation. The preview writes only its private plan. */
export async function preflightActivationTargets(plan: InstallationActivationPlan, options: { password: string; inspectProcesses?: typeof assertNoOpenSourceFiles }, limits: ActivationLimits): Promise<void> {
  const planDigest = activationDigest(plan);
  if (Boolean(plan.sourceConfiguration.subscription) !== Boolean(plan.subscription)) throw new Error('Activation lost its reviewed subscription authority');
  if (plan.subscription) await assertSubscriptionActivationCurrent(plan.subscription, limits);
  if (!plan.sourceConfiguration.configuration.engineering.length && !plan.sourceConfiguration.configuration.delivery.length) return;
  const adapter = postgresAdapter({ configuration: plan.sourceConfiguration, password: options.password, limits, ...(plan.request.postgresContainer ? { container: plan.request.postgresContainer } : {}), ...(plan.subscription ? { subscriptionRetirement: { operationId: plan.subscription.retirement.operationId, metadataDigest: plan.subscription.retirement.metadataDigest, destinationDirectory: plan.subscription.restoration.destination.directory } } : {}) }, options.inspectProcesses ? { inspectProcesses: options.inspectProcesses } : {});
  await authorizeOfflineTargets({ archive: plan.request.archive, manifestSha256: plan.request.checksum, staged: plan.request.staged, quiesced: true, prepareOnly: true, limits, sourceReview: { version: 1, operationId: plan.operationId, activationPlanDigest: planDigest, archiveDigest: plan.request.checksum, binding: plan.previous, inventory: plan.sourceInventory, inventoryDigest: digest(JSON.stringify(plan.sourceInventory)) }, checkQuiescence: configuration => adapter.checkQuiescence(configuration) });
}

export async function assertExclusiveReplacement(database: ReturnType<typeof openActivationDatabase>): Promise<void> {
  const rows = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'");
  if (rows[0]?.count !== 0) throw new Error('Replacement database has another connected client; keep all replacement services stopped');
}
