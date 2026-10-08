import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { createSubscriptionAuth, RegistrationRecoveryMetadataSchema, restoreSubscriptionRegistrationMetadata, SubscriptionRestoreReceiptSchema, SubscriptionRetirementReceiptSchema, type RegistrationRecoveryMetadata } from '../../packages/subscription-auth/src/index.js';
import { readPrivate } from '../../packages/subscription-auth/src/store.js';
import { createInstallationGuard } from '../../packages/installation/src/index.js';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { syncDirectory } from '../../packages/delivery/src/shared.js';
import { canonical, captureSourceInventory, RecoveryConfigurationSchema, RecoveryInventoryEntrySchema, validateBindings, verifyArchive, type RecoveryConfiguration } from './archive.js';
import { ApplicationEvidenceSchema, inspectRecoveryApplication } from './activation-application.js';
import { openActivationDatabase } from './activation-database.js';
import { restoredPath, verifyPristineRestore } from './activation-inventory.js';
import { activationDigest, ActivationSnapshotSchema, captureActivationSnapshot, type ActivationLimits, type ActivationSnapshot } from './activation-state.js';
import { withRecoveryLocks } from './authorize-targets.js';
import { assertNoOpenSourceFiles, postgresAdapter } from './postgres.js';
import { inspectSubscriptionRecoverySource, selectedSubscriptionConnections, type SubscriptionRetirementInspection } from './subscription.js';
import { parseInventoryEnvironment, readInventoryFile } from './inventory-common.js';

const absolute = z.string().max(4096).refine(value => isAbsolute(value) && resolve(value) === value && value !== '/');
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const inside = (parent: string, child: string) => parent === child || child.startsWith(parent + '/');
const equal = (left: unknown, right: unknown) => activationDigest(left) === activationDigest(right);
export const SubscriptionRecoveryRequestSchema = z.strictObject({
  version: z.literal(1), archive: absolute, checksum: hash, staged: absolute, directory: absolute, targetCredentialDirectory: absolute,
  sourceApplicationDirectory: absolute, sourceWebDistDirectory: absolute,
  postgresContainer: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/).optional(),
  timeoutMs: z.number().int().min(1000).max(3_600_000), maxDatabaseEntries: z.number().int().min(1).max(100_000), maxDatabaseBytes: z.number().int().min(1000).max(8_000_000),
});
export type SubscriptionRecoveryRequest = z.infer<typeof SubscriptionRecoveryRequestSchema>;
export const SubscriptionRecoveryPlanSchema = z.strictObject({
  version: z.literal(1), profile: z.literal('source-available-registration-only@1'), operationId: z.uuid(), createdAt: z.iso.datetime(), request: SubscriptionRecoveryRequestSchema,
  sourceConfiguration: RecoveryConfigurationSchema, sourceApplication: ApplicationEvidenceSchema,
  sourceInventory: z.array(RecoveryInventoryEntrySchema).max(1_000_000), sourceInventoryDigest: hash,
  pristine: z.strictObject({ stagedIdentity: z.string(), inventoryDigest: hash }),
  metadata: RegistrationRecoveryMetadataSchema, sourceSnapshotDigest: hash,
  effect: z.literal('permanently-redact-source-credentials; restore-disconnected-registration'),
  execution: z.literal('unavailable-until-fresh-owner-sign-in-and-separately-reviewed-activation'),
});
export type SubscriptionRecoveryPlan = z.infer<typeof SubscriptionRecoveryPlanSchema>;
type OperationOptions = { password: string; quiesced: boolean; signal?: AbortSignal; inspectProcesses?: typeof assertNoOpenSourceFiles };
type InspectionOptions = { password: string; limits: ActivationLimits; inspectProcesses?: typeof assertNoOpenSourceFiles };
export type SubscriptionRecoveryDependencies = {
  inspectApplication?: typeof inspectRecoveryApplication;
  snapshot?: (configuration: RecoveryConfiguration, password: string, limits: ActivationLimits) => Promise<ActivationSnapshot>;
  quiescence?: (configuration: RecoveryConfiguration, options: InspectionOptions, retirement?: SubscriptionRetirementInspection) => Promise<void>;
};
function bounded(limits: ActivationLimits) { limits.signal?.throwIfAborted(); if (Date.now() >= limits.deadline) throw new Error('Subscription recovery deadline expired'); }
function authSignal(limits: ActivationLimits): AbortSignal { bounded(limits); const timeout = AbortSignal.timeout(Math.max(1, Math.floor(limits.deadline - Date.now()))); return limits.signal ? AbortSignal.any([limits.signal, timeout]) : timeout; }
function limitsFor(request: SubscriptionRecoveryRequest, signal?: AbortSignal): ActivationLimits { return { maxEntities: request.maxDatabaseEntries, maxBytes: request.maxDatabaseBytes, deadline: Date.now() + request.timeoutMs, ...(signal ? { signal } : {}) }; }
async function privateDirectory(path: string) { await canonical(path, true); const stat = await lstat(path); if (stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error('Subscription recovery records require a private operator directory'); }
async function absent(path: string) { try { await lstat(path); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; throw error; } }
async function snapshot(configuration: RecoveryConfiguration, password: string, limits: ActivationLimits, dependencies: SubscriptionRecoveryDependencies) {
  if (dependencies.snapshot) return ActivationSnapshotSchema.parse(await dependencies.snapshot(configuration, password, limits));
  const url = new URL(`postgres://127.0.0.1:${configuration.database.port}`); url.username = configuration.database.user; url.password = password; url.pathname = configuration.database.name;
  const db = openActivationDatabase({ url: url.href, role: 'source', limits });
  try { return await captureActivationSnapshot(db, limits); } finally { await db.close(); }
}
function retirementSelection(plan: SubscriptionRecoveryPlan, allowPending = false): SubscriptionRetirementInspection { return { operationId: plan.operationId, destinationDirectory: plan.request.targetCredentialDirectory, metadataDigest: plan.metadata.digest, ...(allowPending ? { allowPending: true as const } : {}) }; }
async function quiescence(plan: SubscriptionRecoveryPlan, options: InspectionOptions, dependencies: SubscriptionRecoveryDependencies, retirement?: SubscriptionRetirementInspection) {
  if (dependencies.quiescence) return dependencies.quiescence(plan.sourceConfiguration, options, retirement);
  const adapter = postgresAdapter({ configuration: plan.sourceConfiguration, password: options.password, limits: options.limits, ...(plan.request.postgresContainer ? { container: plan.request.postgresContainer } : {}), ...(retirement ? { subscriptionRetirement: retirement } : {}) }, {
    inspectProcesses: (roots, limits) => (options.inspectProcesses ?? assertNoOpenSourceFiles)([...roots, plan.sourceApplication.directory], limits),
  });
  await adapter.checkQuiescence(plan.sourceConfiguration);
  const targetRoots = plan.sourceConfiguration.roots.map(root => restoredPath(plan.sourceConfiguration, plan.request.staged, root.path));
  await (options.inspectProcesses ?? assertNoOpenSourceFiles)([...targetRoots, plan.request.targetCredentialDirectory], options.limits);
}
async function record<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
  await recoverInterruptedRecoveryPublication(path); const bytes = await readPrivateRecoveryRecord(path); if (!bytes) return undefined;
  try { return schema.parse(JSON.parse(bytes.toString('utf8'))); } catch { throw new Error('Subscription recovery record is invalid; private contents are withheld'); }
}
async function classifiedRecords(directory: string) {
  const allowed = ['subscription-recovery.lock', 'SUBSCRIPTION-RECOVERY-PLAN.json', 'SUBSCRIPTION-RETIRED.json', 'SUBSCRIPTION-RESTORED.json'];
  if ((await readdir(directory)).some(name => !allowed.includes(name))) throw new Error('Subscription recovery review directory contains unrelated or interrupted records');
}
async function retainedPhases(plan: SubscriptionRecoveryPlan, limits: ActivationLimits) {
  const retirement = await record(join(plan.request.directory, 'SUBSCRIPTION-RETIRED.json'), SubscriptionRetirementReceiptSchema);
  const restoration = await record(join(plan.request.directory, 'SUBSCRIPTION-RESTORED.json'), SubscriptionRestoreReceiptSchema);
  await classifiedRecords(plan.request.directory);
  if (retirement) {
    const actual = await createSubscriptionAuth({ directory: plan.metadata.source.directory }).inspectRecoveryRetirement({ signal: authSignal(limits) });
    if (retirement.operationId !== plan.operationId || retirement.metadataDigest !== plan.metadata.digest || retirement.destinationDirectory !== plan.request.targetCredentialDirectory || !equal(retirement.source, plan.metadata.source) || !equal(actual, retirement)) throw new Error('Retained subscription phase differs from the exact completed source retirement');
  }
  if (restoration) {
    if (!retirement || restoration.operationId !== plan.operationId || restoration.metadataDigest !== plan.metadata.digest || restoration.destination.directory !== plan.request.targetCredentialDirectory || !equal(restoration.source, plan.metadata.source)) throw new Error('Retained subscription restoration differs from its exact predecessor');
    const origin = SubscriptionRestoreReceiptSchema.parse(JSON.parse(await readPrivate(join(plan.request.targetCredentialDirectory, 'recovery-origin.json'))));
    if (!equal(restoration, origin)) throw new Error('Retained subscription restoration origin changed');
  }
}
export async function readSubscriptionRecoveryPlan(input: { directory: string; acceptedPlanDigest: string }): Promise<{ plan: SubscriptionRecoveryPlan; planDigest: string }> {
  absolute.parse(input.directory); hash.parse(input.acceptedPlanDigest); await privateDirectory(input.directory);
  const plan = await record(join(input.directory, 'SUBSCRIPTION-RECOVERY-PLAN.json'), SubscriptionRecoveryPlanSchema);
  if (!plan || plan.request.directory !== input.directory || activationDigest(plan) !== input.acceptedPlanDigest) throw new Error('Subscription recovery acceptance differs from its immutable plan');
  return { plan, planDigest: input.acceptedPlanDigest };
}
function assertPaths(request: SubscriptionRecoveryRequest, configuration: RecoveryConfiguration) {
  if (!configuration.subscription || !configuration.lifecycle) throw new Error('Subscription recovery requires explicit metadata and original lifecycle authority');
  const protectedRoots = [request.archive, request.staged, request.sourceApplicationDirectory, request.sourceWebDistDirectory, configuration.lifecycle.binding.controlDirectory, configuration.subscription.credentialDirectory, ...configuration.roots.map(root => root.path)];
  for (const target of [request.directory, request.targetCredentialDirectory]) if (protectedRoots.some(root => inside(root, target) || inside(target, root))) throw new Error('Subscription recovery targets overlap protected source, archive, application or staged data');
  if (inside(request.directory, request.targetCredentialDirectory) || inside(request.targetCredentialDirectory, request.directory)) throw new Error('Credential storage must stay outside review records');
}
function assertMetadataProgression(archived: RegistrationRecoveryMetadata, current: RegistrationRecoveryMetadata) {
  if (!equal(archived.source, current.source)) throw new Error('Current subscription source is not the exact archived physical host');
  for (const old of archived.registrations) {
    const now = current.registrations.find(value => value.connection.ownerId === old.connection.ownerId && value.connection.id === old.connection.id);
    if (!now || now.connection.revision < old.connection.revision || now.connection.revision === old.connection.revision && now.connection.digest !== old.connection.digest || now.bindingNonce !== old.bindingNonce || old.clientId && now.clientId !== old.clientId || old.identity && !equal(old.identity, now.identity)) throw new Error('Current subscription registration cannot replace archived account provenance');
  }
}
async function currentMetadata(configuration: RecoveryConfiguration, limits: ActivationLimits, retirement?: SubscriptionRetirementInspection) {
  const env = await Promise.all(configuration.configuration.environment.map(async path => parseInventoryEnvironment(await readInventoryFile(path, limits))));
  const selected = selectedSubscriptionConnections(env);
  if (!selected || !configuration.subscription || selected.credentialDirectory !== configuration.subscription.credentialDirectory) throw new Error('Selected subscription authority differs from its explicit metadata');
  return inspectSubscriptionRecoverySource({ source: configuration.subscription, roots: configuration.roots, connections: selected.connections, ...(retirement ? { retirement } : {}) }, limits);
}
async function assertPlanSource(plan: SubscriptionRecoveryPlan, options: InspectionOptions, dependencies: SubscriptionRecoveryDependencies, retirement?: SubscriptionRetirementInspection) {
  const { limits } = options; bounded(limits); assertPaths(plan.request, plan.sourceConfiguration);
  const binding = plan.sourceConfiguration.lifecycle!.binding;
  await createInstallationGuard(binding).assertActive();
  const archive = await verifyArchive(plan.request.archive, plan.request.checksum, limits);
  if (!equal(archive.configuration, plan.sourceConfiguration) || archive.sourceRevision !== plan.sourceApplication.revision) throw new Error('Subscription recovery archive or source release differs from its plan');
  await validateBindings(plan.sourceConfiguration, limits, retirement ? { subscriptionRetirement: retirement } : {});
  if (!equal(await currentMetadata(plan.sourceConfiguration, limits, retirement), plan.metadata)) throw new Error('Source subscription authority changed after review');
  if (activationDigest(await captureSourceInventory(plan.sourceConfiguration, limits)) !== plan.sourceInventoryDigest) throw new Error('Source files changed after subscription recovery review');
  const application = await (dependencies.inspectApplication ?? inspectRecoveryApplication)({ directory: plan.request.sourceApplicationDirectory, webDistDirectory: plan.request.sourceWebDistDirectory, limits });
  if (!equal(application, plan.sourceApplication)) throw new Error('Subscription recovery source application changed');
  if (!equal(await verifyPristineRestore({ archive: plan.request.archive, manifestSha256: plan.request.checksum, staged: plan.request.staged, limits }), plan.pristine)) throw new Error('Staged subscription recovery bytes changed');
  await quiescence(plan, options, dependencies, retirement);
  const sourceSnapshot = await snapshot(plan.sourceConfiguration, options.password, limits, dependencies);
  if (activationDigest(sourceSnapshot) !== plan.sourceSnapshotDigest) throw new Error('Current authority or accounting changed after subscription recovery review');
  bounded(limits); return sourceSnapshot;
}

/** Preparation publishes only a private immutable proposal. No source credential,
 * installation generation, PostgreSQL row or service is changed. */
export async function prepareSubscriptionRecovery(raw: SubscriptionRecoveryRequest, options: OperationOptions, dependencies: SubscriptionRecoveryDependencies = {}) {
  if (!options.quiesced) throw new Error('Subscription recovery preparation requires stopped-writer attestation');
  const request = SubscriptionRecoveryRequestSchema.parse(raw), limits = limitsFor(request, options.signal); bounded(limits);
  const manifest = await verifyArchive(request.archive, request.checksum, limits), configuration = manifest.configuration;
  assertPaths(request, configuration); await privateDirectory(dirname(request.directory)); await privateDirectory(dirname(request.targetCredentialDirectory));
  if (!await absent(request.targetCredentialDirectory)) throw new Error('Subscription target credential directory must be new');
  if (await absent(request.directory)) { await mkdir(request.directory, { mode: 0o700 }); await syncDirectory(dirname(request.directory)); }
  await privateDirectory(request.directory);
  return withRecoveryLocks([join(request.directory, 'subscription-recovery.lock')], async held => {
    const prior = await record(join(request.directory, 'SUBSCRIPTION-RECOVERY-PLAN.json'), SubscriptionRecoveryPlanSchema);
    if (prior) { if (!equal(prior.request, request)) throw new Error('Subscription recovery retry differs from its reviewed request'); return { plan: prior, planDigest: activationDigest(prior) }; }
    await classifiedRecords(request.directory);
    if ((await readdir(request.directory)).some(name => name !== 'subscription-recovery.lock')) throw new Error('A new subscription proposal cannot adopt retained phase records');
    await createInstallationGuard(configuration.lifecycle!.binding).assertActive(); await validateBindings(configuration, limits);
    const metadata = await currentMetadata(configuration, limits);
    const archivedPath = restoredPath(configuration, request.staged, configuration.subscription!.metadataFile);
    const archived = RegistrationRecoveryMetadataSchema.parse(JSON.parse(await readPrivate(archivedPath))); assertMetadataProgression(archived, metadata);
    const pristine = await verifyPristineRestore({ archive: request.archive, manifestSha256: request.checksum, staged: request.staged, limits });
    const sourceApplication = await (dependencies.inspectApplication ?? inspectRecoveryApplication)({ directory: request.sourceApplicationDirectory, webDistDirectory: request.sourceWebDistDirectory, limits });
    if (sourceApplication.revision !== manifest.sourceRevision) throw new Error('Subscription recovery requires the exact archived source release');
    const sourceInventory = await captureSourceInventory(configuration, limits);
    const sourceSnapshot = await snapshot(configuration, options.password, limits, dependencies);
    const plan = SubscriptionRecoveryPlanSchema.parse({ version: 1, profile: 'source-available-registration-only@1', operationId: randomUUID(), createdAt: new Date().toISOString(), request, sourceConfiguration: configuration, sourceApplication, sourceInventory, sourceInventoryDigest: activationDigest(sourceInventory), pristine, metadata, sourceSnapshotDigest: activationDigest(sourceSnapshot), effect: 'permanently-redact-source-credentials; restore-disconnected-registration', execution: 'unavailable-until-fresh-owner-sign-in-and-separately-reviewed-activation' });
    await assertPlanSource(plan, { ...options, limits }, dependencies);
    if (Buffer.byteLength(JSON.stringify(plan)) > 15_000_000) throw new Error('Subscription recovery plan exceeds its private publication bound');
    held(); await writeImmutableRecoveryRecord(join(request.directory, 'SUBSCRIPTION-RECOVERY-PLAN.json'), plan);
    return { plan, planDigest: activationDigest(plan) };
  }, limits);
}

/** Exact acceptance authorizes source credential retirement, not installation
 * activation. Retry never adopts a different account, target or operation. */
export async function applySubscriptionRecovery(input: { directory: string; acceptedPlanDigest: string; quiesced: boolean }, options: Omit<OperationOptions, 'quiesced'> & { afterPhase?: (phase: 'retired' | 'restored') => Promise<void> }, dependencies: SubscriptionRecoveryDependencies = {}) {
  if (!input.quiesced) throw new Error('Subscription recovery apply requires stopped-writer attestation');
  const { plan, planDigest } = await readSubscriptionRecoveryPlan(input), limits = limitsFor(plan.request, options.signal);
  return withRecoveryLocks([join(plan.request.directory, 'subscription-recovery.lock')], async held => {
    await retainedPhases(plan, limits);
    const directory = plan.sourceConfiguration.subscription!.credentialDirectory;
    const marker = !await absent(join(directory, 'retirement-intent.json')) || !await absent(join(directory, 'retired.json'));
    const inspection = marker ? retirementSelection(plan, true) : undefined;
    await assertPlanSource(plan, { ...options, limits }, dependencies, inspection);
    // Repeat the full stopped-writer proof immediately before the first effect.
    await quiescence(plan, { ...options, limits }, dependencies, inspection); held(); bounded(limits);
    const auth = createSubscriptionAuth({ directory, assertActive: () => createInstallationGuard(plan.sourceConfiguration.lifecycle!.binding).assertActive() });
    const retirement = await auth.retireForRecovery({ metadata: plan.metadata, acceptedMetadataDigest: plan.metadata.digest, operationId: plan.operationId, destinationDirectory: plan.request.targetCredentialDirectory, signal: authSignal(limits) });
    held(); await writeImmutableRecoveryRecord(join(plan.request.directory, 'SUBSCRIPTION-RETIRED.json'), retirement); await options.afterPhase?.('retired');
    await assertPlanSource(plan, { ...options, limits }, dependencies, retirementSelection(plan)); held();
    const restoration = await restoreSubscriptionRegistrationMetadata({ metadata: plan.metadata, acceptedMetadataDigest: plan.metadata.digest, retirement, acceptedRetirementDigest: retirement.digest, directory: plan.request.targetCredentialDirectory, operationId: plan.operationId, signal: authSignal(limits) });
    held(); bounded(limits); await writeImmutableRecoveryRecord(join(plan.request.directory, 'SUBSCRIPTION-RESTORED.json'), restoration); await options.afterPhase?.('restored');
    return { status: 'disconnected' as const, planDigest, retirement, restoration, requiresOwnerSignIn: true as const };
  }, limits);
}

export type SubscriptionRecoveryContext = { plan: SubscriptionRecoveryPlan; planDigest: string; contextDigest: string; retirement: z.infer<typeof SubscriptionRetirementReceiptSchema>; restoration: z.infer<typeof SubscriptionRestoreReceiptSchema>; sourceSnapshot: ActivationSnapshot };
/** Account sign-in may advance target authority. The exact initial restoration
 * lineage remains immutable; callers separately pin the actually observed ref. */
export async function inspectSubscriptionRecoveryContext(input: { directory: string; acceptedPlanDigest: string }, options: InspectionOptions, dependencies: SubscriptionRecoveryDependencies = {}): Promise<SubscriptionRecoveryContext> {
  bounded(options.limits); const { plan, planDigest } = await readSubscriptionRecoveryPlan(input);
  const retirement = await record(join(plan.request.directory, 'SUBSCRIPTION-RETIRED.json'), SubscriptionRetirementReceiptSchema), restoration = await record(join(plan.request.directory, 'SUBSCRIPTION-RESTORED.json'), SubscriptionRestoreReceiptSchema);
  if (!retirement || !restoration || retirement.operationId !== plan.operationId || retirement.metadataDigest !== plan.metadata.digest || retirement.destinationDirectory !== plan.request.targetCredentialDirectory || restoration.operationId !== plan.operationId || restoration.metadataDigest !== plan.metadata.digest || !equal(retirement.source, plan.metadata.source) || !equal(restoration.source, plan.metadata.source) || restoration.destination.directory !== plan.request.targetCredentialDirectory) throw new Error('Subscription recovery lacks exact completed retirement and restoration receipts');
  const sourceSnapshot = await assertPlanSource(plan, options, dependencies, retirementSelection(plan));
  const actualRetirement = await createSubscriptionAuth({ directory: plan.sourceConfiguration.subscription!.credentialDirectory }).inspectRecoveryRetirement({ signal: authSignal(options.limits) });
  if (!equal(actualRetirement, retirement)) throw new Error('Source auth retirement differs from its retained receipt');
  const origin = SubscriptionRestoreReceiptSchema.parse(JSON.parse(await readPrivate(join(plan.request.targetCredentialDirectory, 'recovery-origin.json'))));
  if (!equal(origin, restoration)) throw new Error('Target subscription restoration origin changed');
  const current = await createSubscriptionAuth({ directory: plan.request.targetCredentialDirectory }).captureRecoveryMetadata({ signal: authSignal(options.limits) });
  if (!equal(current.source, restoration.destination) || current.registrations.length !== restoration.registrations.length) throw new Error('Target subscription physical host or registration set changed');
  for (const original of restoration.registrations) {
    const entry = current.registrations.find(value => value.connection.ownerId === original.connection.ownerId && value.connection.id === original.connection.id);
    if (!entry || entry.bindingNonce !== original.bindingNonce || entry.connection.revision < original.connection.revision || entry.connection.revision === original.connection.revision && entry.connection.digest !== original.connection.digest || original.clientId && entry.clientId !== original.clientId || original.identity && !equal(original.identity, entry.identity)) throw new Error('Target subscription registration lost its restored account lineage');
  }
  bounded(options.limits);
  return { plan, planDigest, contextDigest: activationDigest({ planDigest, retirementDigest: retirement.digest, restorationDigest: restoration.digest }), retirement, restoration, sourceSnapshot };
}
