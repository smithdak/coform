import { lstat, mkdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { digest, syncDirectory } from '../../packages/delivery/src/shared.js';
import { activateGeneration, assertRetiredGeneration, createInstallationGuard, prepareGeneration, retireGeneration, writeInstallationBinding } from '../../packages/installation/src/index.js';
import { canonical, captureActivationFileInventory, captureSourceInventory, verifyArchive, type RecoveryConfiguration } from './archive.js';
import { inspectRecoveryApplication } from './activation-application.js';
import { openActivationDatabase } from './activation-database.js';
import { prepareRecoveryDispatcher } from './activation-dispatcher.js';
import { restoredPath, verifyPristineRestore } from './activation-inventory.js';
import { activationDatabaseUrl, activationLimits, assertExclusiveReplacement, preflightActivationTargets, readActivationPlan, type InstallationActivationPlan } from './activation-plan.js';
import { activationDigest, applyDatabaseActivation, captureActivationSnapshot, type ActivationLimits } from './activation-state.js';
import { prepareRestoredTemporalNamespace } from './activation-temporal.js';
import { inspectRecoveryTemporalContainer, startRecoveryTemporalContainer, stopRecoveryTemporalContainer, type RecoveryTemporalContainer } from './activation-temporal-container.js';
import { authorizeOfflineTargets, inspectCommittedTargets, withRecoveryLocks, type SourceProgressionReview } from './authorize-targets.js';
import { postgresAdapter, assertNoOpenSourceFiles } from './postgres.js';
import { assertSubscriptionActivationCurrent } from './subscription-activation.js';

const checksum = z.string().regex(/^[a-f0-9]{64}$/);
const TargetsReceiptSchema = z.strictObject({ version: z.literal(1), planDigest: checksum, targets: z.number().int().nonnegative(), planFingerprint: checksum.nullable(), stableInventoryDigest: checksum });
export const VerifiedReceiptSchema = z.strictObject({ version: z.literal(1), operationId: z.string().uuid(), planDigest: checksum, databaseStateDigest: checksum, configurationDigest: checksum, targetReceiptDigest: checksum, temporal: z.strictObject({ containerId: z.string(), imageId: z.string(), directoryIdentity: z.string(), address: z.string(), planDigest: checksum, namespaceId: z.string(), namespace: z.string(), workflows: z.literal(0), schedules: z.literal(0) }) });
export type ActivationEvidence = z.infer<typeof VerifiedReceiptSchema>;
const within = (root: string, path: string) => path === root || path.startsWith(root + '/');
function bounded(limits: ActivationLimits) { limits.signal?.throwIfAborted(); if (Date.now() >= limits.deadline) throw new Error('Installation activation deadline expired'); }
async function record(path: string): Promise<unknown | undefined> {
  await recoverInterruptedRecoveryPublication(path); const bytes = await readPrivateRecoveryRecord(path); return bytes ? JSON.parse(bytes.toString('utf8')) as unknown : undefined;
}
function sourceReview(plan: InstallationActivationPlan, planDigest: string): SourceProgressionReview {
  return { version: 1, operationId: plan.operationId, activationPlanDigest: planDigest, archiveDigest: plan.request.checksum, binding: plan.previous, inventory: plan.sourceInventory, inventoryDigest: digest(JSON.stringify(plan.sourceInventory)) };
}
function targetConfiguration(plan: InstallationActivationPlan): RecoveryConfiguration {
  const { inspection: _sourceInspection, ...source } = plan.sourceConfiguration;
  return { ...source, ...(source.subscription ? { subscription: { ...source.subscription, credentialDirectory: plan.subscription!.restoration.destination.directory, metadataFile: restoredPath(plan.sourceConfiguration, plan.request.staged, source.subscription.metadataFile) } } : {}), mounts: [], roots: plan.sourceConfiguration.roots.map(root => ({ ...root, path: restoredPath(plan.sourceConfiguration, plan.request.staged, root.path) })), temporal: { ...plan.sourceConfiguration.temporal, directory: plan.temporalDirectory }, configuration: Object.fromEntries(Object.entries(plan.sourceConfiguration.configuration).map(([key, paths]) => [key, paths.map(path => restoredPath(plan.sourceConfiguration, plan.request.staged, path))])) as RecoveryConfiguration['configuration'] };
}
export function temporalContainerBinding(plan: InstallationActivationPlan, planDigest: string): RecoveryTemporalContainer {
  return { name: `coform-recovery-${plan.replacement.generationId}`, directory: plan.temporalDirectory, directoryIdentity: plan.temporalDirectoryIdentity, address: plan.request.temporalAddress, generationId: plan.replacement.generationId, operationId: plan.operationId, planDigest };
}
async function assertExactApplication(plan: InstallationActivationPlan, limits: ActivationLimits) {
  for (const application of [plan.application, plan.sourceApplication]) if (activationDigest(await inspectRecoveryApplication({ directory: application.directory, webDistDirectory: application.webDistDirectory, limits })) !== activationDigest(application)) throw new Error('Reviewed source or replacement application release or web build changed');
}
async function assertSourceFiles(plan: InstallationActivationPlan, limits: ActivationLimits, allowed: string[] = []) {
  const actual = await captureSourceInventory(plan.sourceConfiguration, limits), expectedPaths = new Set(plan.sourceInventory.map(entry => entry.path));
  const permitted = new Set(allowed.map(path => {
    const root = plan.sourceConfiguration.roots.find(root => within(root.path, path)); if (!root) throw new Error('Source retirement marker is outside the reviewed roots');
    return join('roots', root.id, relative(root.path, path));
  }));
  const retained = actual.filter(entry => expectedPaths.has(entry.path) || !permitted.has(entry.path));
  if (activationDigest(retained) !== plan.sourceInventoryDigest) throw new Error('Current source files changed after operator review');
}
async function sourceSnapshot(plan: InstallationActivationPlan, password: string, limits: ActivationLimits) {
  const source = openActivationDatabase({ url: activationDatabaseUrl(plan.sourceConfiguration, password), role: 'source', limits });
  try { if (activationDigest(await captureActivationSnapshot(source, limits)) !== plan.database.sourceSnapshotDigest) throw new Error('Current source authority or accounting changed after review'); } finally { await source.close(); }
}
async function publishConfiguration(plan: InstallationActivationPlan, limits: ActivationLimits) {
  const directory = join(plan.request.staged, 'activation-configuration');
  try { await mkdir(directory, { mode: 0o700 }); await syncDirectory(plan.request.staged); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  await canonical(directory, true); const info = await lstat(directory);
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw new Error('Replacement credentials require a private operator directory');
  for (const file of plan.configuration.files) {
    bounded(limits); if (!/^[a-z]+\.(environment|configuration)\.json$/.test(file.relativePath)) throw new Error('Invalid replacement configuration publication path');
    await writeImmutableRecoveryRecord(join(directory, file.relativePath), JSON.parse(file.content));
  }
}

/** Exact review acceptance authorizes the irreversible source retirement. All
 * services remain stopped until the final generation activation record exists. */
export async function applyInstallationActivation(input: { staged: string; acceptedPlanDigest: string; quiesced: boolean }, options: { password: string; signal?: AbortSignal; inspectProcesses?: typeof assertNoOpenSourceFiles; afterPhase?: (phase: 'retired' | 'targets' | 'database' | 'dispatcher' | 'temporal' | 'verified' | 'active') => Promise<void> }): Promise<{ status: 'active'; planDigest: string; operationId: string; bindingFile: string; evidenceDigest: string }> {
  if (!input.quiesced || !checksum.safeParse(input.acceptedPlanDigest).success) throw new Error('Activation requires exact plan acceptance and stopped-writer attestation');
  const plan = await readActivationPlan(input.staged);
  if (!plan || plan.request.staged !== input.staged || activationDigest(plan) !== input.acceptedPlanDigest) throw new Error('Operator acceptance differs from the immutable private activation plan');
  const planDigest = input.acceptedPlanDigest, limits = activationLimits(plan.request, options.signal);
  return withRecoveryLocks([join(input.staged, '.installation-activation.lock')], async assertHeld => {
    const receipt = { version: 1 as const, operationId: plan.operationId, evidenceDigest: planDigest }, review = sourceReview(plan, planDigest);
    const binding = temporalContainerBinding(plan, planDigest);
    const verifiedPath = join(input.staged, 'ACTIVATION-VERIFIED.json');
    let temporalTouched = false, activated = false;
    const result = (evidence: ActivationEvidence) => ({ status: 'active' as const, planDigest, operationId: plan.operationId, bindingFile: plan.bindingFile, evidenceDigest: activationDigest(evidence) });
    const assertActiveReceipt = async (evidence: ActivationEvidence) => {
      const active = await record(join(plan.replacement.controlDirectory, 'generations', plan.replacement.generationId, 'active.json'));
      if (active === undefined) return false;
      if (activationDigest(active) !== activationDigest({ version: 1, operationId: plan.operationId, evidenceDigest: activationDigest(evidence) })) throw new Error('Replacement generation has a different activation authority');
      await assertRetiredGeneration(plan.previous, receipt); await createInstallationGuard(plan.replacement).assertActive(); return true;
    };
    try {
      const priorEvidence = await record(verifiedPath);
      if (priorEvidence !== undefined) {
        const evidence = VerifiedReceiptSchema.parse(priorEvidence);
        if (evidence.planDigest !== planDigest || evidence.operationId !== plan.operationId || evidence.configurationDigest !== plan.configuration.digest) throw new Error('Final verification belongs to another recovery plan');
        if (await assertActiveReceipt(evidence)) return result(evidence);
      }
      if (await record(join(plan.replacement.controlDirectory, 'generations', plan.replacement.generationId, 'active.json')).catch(error => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }) !== undefined) throw new Error('An active replacement without exact final verification cannot be adopted');
      await verifyArchive(plan.request.archive, plan.request.checksum, limits); await canonical(input.staged, true);
      const stagedInfo = await lstat(input.staged);
      if (`${stagedInfo.dev}:${stagedInfo.ino}` !== plan.pristine.stagedIdentity || stagedInfo.uid !== process.getuid?.() || (stagedInfo.mode & 0o077) !== 0) throw new Error('Reviewed quarantine directory changed');
      await assertExactApplication(plan, limits);
      if (Boolean(plan.sourceConfiguration.subscription) !== Boolean(plan.subscription)) throw new Error('Activation lost its exact subscription recovery authority');
      if (plan.subscription) await assertSubscriptionActivationCurrent(plan.subscription, limits);
      const adapter = postgresAdapter({ configuration: plan.sourceConfiguration, password: options.password, limits, ...(plan.request.postgresContainer ? { container: plan.request.postgresContainer } : {}), ...(plan.subscription ? { subscriptionRetirement: { operationId: plan.subscription.retirement.operationId, metadataDigest: plan.subscription.retirement.metadataDigest, destinationDirectory: plan.subscription.restoration.destination.directory } } : {}) }, { inspectProcesses: (roots, bounds) => (options.inspectProcesses ?? assertNoOpenSourceFiles)([...roots, plan.sourceApplication.directory], bounds) });
      await adapter.checkQuiescence(plan.sourceConfiguration);
      await (options.inspectProcesses ?? assertNoOpenSourceFiles)([...targetConfiguration(plan).roots.filter(root => !root.components.includes('temporal')).map(root => root.path), ...(plan.subscription ? [plan.subscription.restoration.destination.directory] : [])], limits);
      await sourceSnapshot(plan, options.password, limits);
      const retired = await record(join(plan.previous.controlDirectory, 'generations', plan.previous.generationId, 'retired.json'));
      if (retired === undefined) {
        await createInstallationGuard(plan.previous).assertActive(); await assertSourceFiles(plan, limits);
        if (activationDigest(await verifyPristineRestore({ archive: plan.request.archive, manifestSha256: plan.request.checksum, staged: input.staged, limits })) !== activationDigest(plan.pristine)) throw new Error('Reviewed pristine restore changed');
        await preflightActivationTargets(plan, options, limits);
        assertHeld(); await retireGeneration(plan.previous, receipt); await options.afterPhase?.('retired');
      }
      await assertRetiredGeneration(plan.previous, receipt); assertHeld();
      if (activationDigest(await prepareGeneration(plan.previous, plan.replacement.generationId)) !== activationDigest(plan.replacement)) throw new Error('Prepared successor differs from the accepted plan');
      await createInstallationGuard(plan.replacement).assertStartupAllowed(); await writeInstallationBinding(plan.bindingFile, plan.replacement);
      const targetsPath = join(input.staged, 'ACTIVATION-TARGETS.json');
      const priorTargets = await record(targetsPath);
      let targets: z.infer<typeof TargetsReceiptSchema>;
      const hasEffects = plan.sourceConfiguration.configuration.engineering.length + plan.sourceConfiguration.configuration.delivery.length > 0;
      if (priorTargets === undefined) {
        let authorized: { targets: number; planFingerprint: string } | undefined;
        if (hasEffects) authorized = await authorizeOfflineTargets({ archive: plan.request.archive, manifestSha256: plan.request.checksum, staged: input.staged, quiesced: true, sourceReview: review, limits, checkQuiescence: config => adapter.checkQuiescence(config) });
        else {
          await assertSourceFiles(plan, limits);
          if (activationDigest(await verifyPristineRestore({ archive: plan.request.archive, manifestSha256: plan.request.checksum, staged: input.staged, limits })) !== activationDigest(plan.pristine)) throw new Error('Restored bytes changed before effect isolation');
        }
        targets = TargetsReceiptSchema.parse({ version: 1, planDigest, targets: authorized?.targets ?? 0, planFingerprint: authorized?.planFingerprint ?? null, stableInventoryDigest: activationDigest(await captureActivationFileInventory(targetConfiguration(plan), limits)) });
        assertHeld(); await writeImmutableRecoveryRecord(targetsPath, targets); await options.afterPhase?.('targets');
      } else targets = TargetsReceiptSchema.parse(priorTargets);
      if (targets.planDigest !== planDigest) throw new Error('Physical-target phase belongs to another plan');
      const committed = hasEffects ? await inspectCommittedTargets(input.staged, review, limits) : undefined;
      if (hasEffects && (!committed || committed.planFingerprint !== targets.planFingerprint || committed.targets !== targets.targets) || !hasEffects && (targets.targets !== 0 || targets.planFingerprint !== null)) throw new Error('Physical-target cutover verification differs');
      await assertSourceFiles(plan, limits, committed?.sourceAdditions);
      const verifyStableFiles = async () => { if (activationDigest(await captureActivationFileInventory(targetConfiguration(plan), limits)) !== targets.stableInventoryDigest) throw new Error('Restored non-Temporal files changed after effect isolation'); };
      await verifyStableFiles(); await publishConfiguration(plan, limits);
      const source = openActivationDatabase({ url: activationDatabaseUrl(plan.sourceConfiguration, options.password), role: 'source', limits });
      const target = openActivationDatabase({ url: plan.replacementDatabaseUrl, role: 'replacement', limits });
      let databaseStateDigest: string;
      try {
        await assertExclusiveReplacement(target);
        await applyDatabaseActivation({ database: target, sourceDatabase: source, plan: plan.database, acceptedPlanDigest: activationDigest(plan.database), limits }); await options.afterPhase?.('database');
        const dispatcher = await prepareRecoveryDispatcher({ database: target, databasePlan: plan.database, previousBinding: plan.previousDispatcher, generationId: plan.replacement.generationId, limits });
        databaseStateDigest = dispatcher.postStateDigest; await options.afterPhase?.('dispatcher');
      } finally { await target.close(); await source.close(); }
      assertHeld();
      const existingContainer = await inspectRecoveryTemporalContainer(binding, limits);
      if (!existingContainer || existingContainer.status !== 'running') await (options.inspectProcesses ?? assertNoOpenSourceFiles)([plan.temporalDirectory], limits);
      if (!existingContainer || existingContainer.status === 'created') {
        const manifest = await verifyArchive(plan.request.archive, plan.request.checksum, limits);
        const temporalRoot = plan.sourceConfiguration.roots.find(root => root.components.length === 1 && root.components[0] === 'temporal')!;
        const prefix = `roots/${temporalRoot.id}`;
        const bytes = (entry: { path: string; type: string; size: number; sha256: string | null; mode: number }) => ({ path: entry.path, type: entry.type, size: entry.size, sha256: entry.sha256, executable: Boolean(entry.mode & 0o111) });
        const expected = manifest.entries.filter(entry => within(prefix, entry.path)).map(bytes);
        const actual = (await captureSourceInventory(targetConfiguration(plan), limits)).filter(entry => within(prefix, entry.path)).map(bytes);
        if (activationDigest(actual) !== activationDigest(expected)) throw new Error('Restored Temporal bytes changed before its first owned startup');
      }
      temporalTouched = true;
      const container = await startRecoveryTemporalContainer(binding, limits);
      const namespace = await prepareRestoredTemporalNamespace({ address: binding.address, previousNamespace: plan.sourceConfiguration.temporal.namespace, namespace: plan.configuration.dispatcher.namespace, generationId: binding.generationId, operationId: binding.operationId, planDigest }, limits);
      await options.afterPhase?.('temporal');
      await adapter.checkQuiescence(plan.sourceConfiguration); await assertSourceFiles(plan, limits, committed?.sourceAdditions); await sourceSnapshot(plan, options.password, limits);
      await verifyStableFiles(); await assertExactApplication(plan, limits); await publishConfiguration(plan, limits);
      const finalTarget = openActivationDatabase({ url: plan.replacementDatabaseUrl, role: 'replacement', limits });
      try { await assertExclusiveReplacement(finalTarget); if (activationDigest(await captureActivationSnapshot(finalTarget, limits)) !== databaseStateDigest) throw new Error('Replacement authority changed before activation'); } finally { await finalTarget.close(); }
      await assertRetiredGeneration(plan.previous, receipt); await createInstallationGuard(plan.replacement).assertStartupAllowed(); assertHeld();
      if (plan.subscription) await assertSubscriptionActivationCurrent(plan.subscription, limits);
      const evidence = VerifiedReceiptSchema.parse({ version: 1, operationId: plan.operationId, planDigest, databaseStateDigest, configurationDigest: plan.configuration.digest, targetReceiptDigest: activationDigest(targets), temporal: { ...container, ...namespace } });
      await writeImmutableRecoveryRecord(verifiedPath, evidence); await options.afterPhase?.('verified'); assertHeld();
      await activateGeneration(plan.replacement, { version: 1, operationId: plan.operationId, evidenceDigest: activationDigest(evidence) }); activated = true;
      await options.afterPhase?.('active'); return result(evidence);
    } catch (error) {
      if (temporalTouched && !activated) {
        // A fresh bounded cleanup scope must still run when the caller cancelled.
        try { await stopRecoveryTemporalContainer(binding, { maxBytes: limits.maxBytes, maxEntities: limits.maxEntities, deadline: Date.now() + 15_000 }); } catch { throw new Error('Activation failed and owned Temporal shutdown could not be verified; keep every application service stopped and resume the same private plan'); }
      }
      throw error;
    }
  }, limits);
}
