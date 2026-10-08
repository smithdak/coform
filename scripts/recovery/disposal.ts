import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { assertRetiredGeneration, createInstallationGuard, retireGeneration } from '../../packages/installation/src/index.js';
import { readPrivateRecoveryRecord, recoverInterruptedRecoveryPublication, writeImmutableRecoveryRecord } from '../../packages/delivery/src/restore-authority.js';
import { canonical, captureSourceInventory, validateBindings, verifyArchive } from './archive.js';
import { activationDigest, type ActivationLimits } from './activation-state.js';
import { withRecoveryLocks } from './authorize-targets.js';
import { assertNoOpenSourceFiles, postgresAdapter } from './postgres.js';
import { assertDisposalRoot, removeDisposalRoot, type DisposalFilePhase } from './disposal-files.js';
import { disposalDatabaseAction, inspectDisposalContainer, removeDisposalContainer } from './disposal-host.js';
import { captureDisposalDatabase, disposalLimits, physicalIdentity, readDisposalPlan, type DisposalOptions, type DisposalPlan } from './disposal-plan.js';
import { assertDisposalSubscriptionRelation, assertDisposalSubscriptionCurrent, inspectDisposalSubscriptionRetirement, retireDisposalSubscription } from './disposal-subscription.js';
import { classifyDisposalStorage, disposalBounded, disposalEnsure, inside } from './disposal-state.js';

export type DisposalPhase = 'retired' | 'subscription-intent' | 'subscription-redacted-record' | 'subscription-retired' | 'effect-tombstones' | 'database-quarantine-intent' | 'database-quarantined' | 'container-removed' | DisposalFilePhase | 'database-removed' | 'completed';
const DisposalReceiptSchema = z.strictObject({ version: z.literal(1), operationId: z.string().uuid(), planDigest: z.string().regex(/^[a-f0-9]{64}$/), status: z.literal('operational-copies-removed'), completedAt: z.iso.datetime(), archiveDigest: z.string().regex(/^[a-f0-9]{64}$/), subscriptionRetirementDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(), retainedCredentialDirectory: z.string().max(4096).optional(), retainedTargets: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)).max(100), limits: z.literal('not-secure-erasure-not-retained-or-remote-copy-deletion') });
export type DisposalReceipt = z.infer<typeof DisposalReceiptSchema>;

function validatePlanRelations(plan: DisposalPlan) {
  const config = plan.request.configuration;
  assertDisposalSubscriptionRelation(plan, plan.targets.map(target => target.quarantine));
  disposalEnsure(config.lifecycle && plan.archive === join(plan.request.directory, 'retained-archive') && plan.quarantinedDatabase === `coform_dispose_${plan.operationId.replaceAll('-', '')}` && plan.database.name === config.database.name, 'Immutable disposal locations do not match the original request');
  disposalEnsure(activationDigest(plan.sourceInventory) === plan.sourceInventoryDigest && new Set(plan.sourceInventory.map(entry => entry.path)).size === plan.sourceInventory.length, 'Immutable source inventory no longer matches its digest');
  const inventoryPaths = new Set(plan.sourceInventory.map(entry => entry.path));
  disposalEnsure(plan.entryIdentities.length === plan.sourceInventory.length && new Set(plan.entryIdentities.map(entry => entry.path)).size === plan.entryIdentities.length && plan.entryIdentities.every(entry => inventoryPaths.has(entry.path)), 'Incomplete physical source identity inventory');
  disposalEnsure(plan.targets.length === config.roots.length && new Set(plan.targets.map(target => target.id)).size === plan.targets.length && plan.targets.every(target => config.roots.some(root => root.id === target.id && root.path === target.path) && target.quarantine === join(dirname(target.path), `.coform-dispose-${plan.operationId}-${target.id}`)), 'Removal targets no longer match the complete original configuration');
  disposalEnsure(!plan.targets.some(target => inside(target.path, plan.request.directory) || inside(plan.request.directory, target.path) || inside(target.path, config.lifecycle!.binding.controlDirectory) || inside(config.lifecycle!.binding.controlDirectory, target.path)), 'Retention or permanent lifecycle authority overlaps a removal target');
  disposalEnsure(plan.effects.every(effect => plan.targets.some(target => target.disposition === 'retain-delivered-target-or-effect-authority' && inside(target.path, effect.fencePath))), 'Permanent effect tombstones must remain outside every removal target');
}

/** Destructive operator action, requiring the exact digest of a completed review
 * plan. Tests use only disposable databases, containers and private directories. */
export async function applyDisposal(input: { directory: string; acceptedPlanDigest: string; quiesced: boolean }, options: Omit<DisposalOptions, 'quiesced'> & { afterPhase?: (phase: DisposalPhase, id?: string) => Promise<void> }): Promise<DisposalReceipt> {
  disposalEnsure(input.quiesced && /^[a-f0-9]{64}$/.test(input.acceptedPlanDigest), 'Apply requires stopped-writer attestation and the exact accepted plan digest');
  const loaded = await readDisposalPlan(input.directory), { plan, digest } = loaded; validatePlanRelations(plan);
  disposalEnsure(digest === input.acceptedPlanDigest, 'Explicit disposal acceptance differs from the immutable plan');
  const limits = disposalLimits(plan.request, options.signal), config = plan.request.configuration, binding = config.lifecycle!.binding;
  const checkpoint = { operationId: plan.operationId, ...(plan.request.postgresContainer ? { postgresContainer: plan.request.postgresContainer } : {}) };
  const lifecycle = { version: 1 as const, operationId: plan.operationId, evidenceDigest: digest };
  const marker = { version: 1, operationId: plan.operationId, planDigest: digest };
  const path = (phase: string) => join(plan.request.directory, `${phase}.json`);
  async function recorded(phase: string): Promise<boolean> { await recoverInterruptedRecoveryPublication(path(phase)); const bytes = await readPrivateRecoveryRecord(path(phase)); if (!bytes) return false; disposalEnsure(bytes.toString('utf8') === JSON.stringify(marker) + '\n', 'Decommission phase belongs to another accepted plan'); return true; }
  const record = (phase: string) => writeImmutableRecoveryRecord(path(phase), marker);
  const archive = async () => { const manifest = await verifyArchive(plan.archive, plan.archiveDigest, limits); disposalEnsure(manifest.archiveId === plan.archiveId && activationDigest(manifest.configuration) === activationDigest(config), 'Retained archive does not match the reviewed installation'); };
  async function writers(allowRemoved: boolean): Promise<void> {
    for (const target of plan.containers) { const status = await inspectDisposalContainer(target, limits); disposalEnsure(status === 'present' || allowRemoved && await recorded(`container-${target.id}-removal-intent`), 'An unrecorded container disappeared before disposal'); }
    await (options.inspectProcesses ?? assertNoOpenSourceFiles)([...plan.targets.flatMap(target => [target.path, target.quarantine]), ...(plan.subscription ? [plan.subscription.metadata.source.directory] : [])], limits);
  }
  return withRecoveryLocks([join(plan.request.directory, 'disposal.lock')], async held => {
    await archive();
    const finishedPath = path('DISPOSAL-COMPLETED'); await recoverInterruptedRecoveryPublication(finishedPath); const finished = await readPrivateRecoveryRecord(finishedPath);
    if (finished) {
      const parsed = DisposalReceiptSchema.safeParse(JSON.parse(finished.toString('utf8'))); disposalEnsure(parsed.success, 'Invalid final decommission receipt'); const receipt = parsed.data;
      disposalEnsure(receipt.operationId === plan.operationId && receipt.planDigest === digest && receipt.archiveDigest === plan.archiveDigest && activationDigest(receipt.retainedTargets) === activationDigest(plan.targets.filter(target => target.disposition === 'retain-delivered-target-or-effect-authority').map(target => target.id)), 'Final disposal receipt differs from the accepted plan');
      await assertRetiredGeneration(binding, lifecycle);
      if (plan.subscription) {
        await writers(true);
        const retirement = await inspectDisposalSubscriptionRetirement(plan, digest, limits);
        disposalEnsure(retirement && retirement.digest === receipt.subscriptionRetirementDigest && receipt.retainedCredentialDirectory === plan.subscription.metadata.source.directory, 'Completed disposal lost its permanent credential redaction proof');
      } else disposalEnsure(!receipt.subscriptionRetirementDigest && !receipt.retainedCredentialDirectory, 'Unexpected credential retirement receipt');
      for (const effect of plan.effects) { const bytes = await readPrivateRecoveryRecord(effect.fencePath); disposalEnsure(bytes?.toString('utf8') === JSON.stringify(effect.fence) + '\n', 'A permanent effect tombstone was removed or changed'); }
      return receipt;
    }
    let retired = false;
    try { await assertRetiredGeneration(binding, lifecycle); retired = true; } catch {
      // A conflicting retirement cannot be treated as a retry of this operation.
      await createInstallationGuard(binding).assertActive();
    }
    if (!retired) {
      await validateBindings(config, limits); await assertDisposalSubscriptionCurrent(plan, limits); await writers(false);
      const adapter = postgresAdapter({ configuration: config, password: options.password, limits, ...(plan.request.postgresContainer ? { container: plan.request.postgresContainer } : {}) }, options.inspectProcesses ? { inspectProcesses: options.inspectProcesses } : {});
      await adapter.checkQuiescence(config);
      const current = await captureDisposalDatabase(config, options.password, limits, checkpoint);
      disposalEnsure(current.digest === plan.databaseSnapshotDigest && activationDigest(current.snapshot.database) === activationDigest(plan.database), 'Source database authority, accounting or physical identity changed after review');
      const inventory = await captureSourceInventory(config, limits); disposalEnsure(activationDigest(inventory) === plan.sourceInventoryDigest, 'Source files changed after the decommission review');
      const classification = await classifyDisposalStorage({ configuration: config, inventory, snapshot: current.snapshot, archiveDigest: plan.archiveDigest, retiredAt: plan.createdAt, limits });
      disposalEnsure(classification.journalDigest === plan.journalDigest && activationDigest(classification.effects) === activationDigest(plan.effects) && activationDigest(classification.retainedRoots) === activationDigest(plan.targets.filter(target => target.disposition === 'retain-delivered-target-or-effect-authority').map(target => target.id).sort()), 'Retained effects or journal classification changed after review');
      for (const target of plan.targets) { await canonical(dirname(target.path), true); disposalEnsure(physicalIdentity(await lstat(dirname(target.path))) === target.parentIdentity && physicalIdentity(await lstat(target.path)) === target.identity, 'A source root or parent was replaced after review'); await assertDisposalRoot(plan, target, target.path, limits, false); }
      await adapter.checkQuiescence(config); await record('OPERATOR-ACCEPTED'); held();
      await withRecoveryLocks(plan.effects.map(effect => effect.lockPath), async effectHeld => {
        await createInstallationGuard(binding).assertActive(); disposalBounded(limits); held(); effectHeld();
        // Permanent generation fencing precedes all container, database and file removal.
        await retireGeneration(binding, lifecycle);
        await options.afterPhase?.('retired');
        if (!plan.subscription) for (const effect of plan.effects) { effectHeld(); await writeImmutableRecoveryRecord(effect.fencePath, effect.fence); }
      }, limits);
    }
    await assertRetiredGeneration(binding, lifecycle); disposalEnsure(await recorded('OPERATOR-ACCEPTED'), 'Retired installation lacks this exact operator acceptance');
    // Auth retirement is irreversible local redaction. Recheck the complete
    // untouched operational source on every retry until that proof exists,
    // including a crash after lifecycle retirement but before auth intent.
    let subscriptionRetirementDigest: string | undefined;
    if (plan.subscription) {
      await writers(true);
      let retirement = await inspectDisposalSubscriptionRetirement(plan, digest, limits);
      if (!retirement) {
        const current = await captureDisposalDatabase(config, options.password, limits, checkpoint);
        disposalEnsure(current.digest === plan.databaseSnapshotDigest, 'Source database changed before credential retirement');
        disposalEnsure(activationDigest(await captureSourceInventory(config, limits)) === plan.sourceInventoryDigest, 'Source files changed before credential retirement');
        for (const target of plan.targets) {
          disposalEnsure(physicalIdentity(await lstat(dirname(target.path))) === target.parentIdentity && physicalIdentity(await lstat(target.path)) === target.identity, 'Source roots changed before credential retirement');
          await assertDisposalRoot(plan, target, target.path, limits, false);
        }
        await writers(true); held();
        retirement = await retireDisposalSubscription(plan, digest, limits, {
          afterIntent: async () => { await options.afterPhase?.('subscription-intent'); },
          afterRedaction: async index => { await options.afterPhase?.('subscription-redacted-record', String(index)); },
        });
      }
      disposalEnsure(retirement, 'Subscription credential retirement is incomplete');
      subscriptionRetirementDigest = retirement.digest;
      await record('SUBSCRIPTION-RETIRED'); await options.afterPhase?.('subscription-retired');
    }
    // Interrupted tombstone publication resumes only this immutable operation.
    if (!await recorded('EFFECTS-RETIRED')) {
      await withRecoveryLocks(plan.effects.map(effect => effect.lockPath), async effectHeld => { for (const effect of plan.effects) { effectHeld(); await writeImmutableRecoveryRecord(effect.fencePath, effect.fence); } }, limits);
      await record('EFFECTS-RETIRED');
    }
    for (const effect of plan.effects) { const bytes = await readPrivateRecoveryRecord(effect.fencePath); disposalEnsure(bytes?.toString('utf8') === JSON.stringify(effect.fence) + '\n', 'A permanent effect tombstone was removed or changed'); }
    await options.afterPhase?.('effect-tombstones');
    await writers(true); held();
    const databaseState = await disposalDatabaseAction(plan, options.password, limits, 'inspect');
    // A durable intent cannot certify database bytes while its original name
    // still accepts connections. Recheck every retry until physical quarantine.
    if (databaseState === 'original') {
      const current = await captureDisposalDatabase(config, options.password, limits, checkpoint); disposalEnsure(current.digest === plan.databaseSnapshotDigest, 'Source database changed during permanent retirement; reconcile before removal');
    }
    if (!await recorded('DATABASE-QUARANTINE-INTENT')) {
      disposalEnsure(databaseState === 'original', 'The original database disappeared without this plan’s quarantine intent');
      await record('DATABASE-QUARANTINE-INTENT');
    }
    await options.afterPhase?.('database-quarantine-intent');
    disposalEnsure(databaseState !== 'absent' || await recorded('DATABASE-REMOVAL-INTENT'), 'Database disappeared before its reviewed removal');
    await disposalDatabaseAction(plan, options.password, limits, 'quarantine'); await record('DATABASE-QUARANTINED'); await options.afterPhase?.('database-quarantined');
    for (const target of plan.containers) {
      held(); await record(`container-${target.id}-removal-intent`); await removeDisposalContainer(target, limits); await record(`container-${target.id}-removed`); await options.afterPhase?.('container-removed', target.id);
    }
    await writers(true);
    // Configuration is removed last; every phase still carries immutable private
    // source bindings in the separately retained plan and archive.
    const targets = plan.targets.filter(target => target.disposition === 'remove-operational-copy').sort((a, b) => Number(config.roots.find(root => root.id === a.id)!.components.includes('configuration')) - Number(config.roots.find(root => root.id === b.id)!.components.includes('configuration')) || a.id.localeCompare(b.id));
    for (const target of targets) { held(); await removeDisposalRoot(plan, target, limits, options.afterPhase); }
    await writers(true); held(); await record('DATABASE-REMOVAL-INTENT');
    await disposalDatabaseAction(plan, options.password, limits, 'remove'); await record('DATABASE-REMOVED'); await options.afterPhase?.('database-removed');
    await archive(); await assertRetiredGeneration(binding, lifecycle);
    if (plan.subscription) disposalEnsure((await inspectDisposalSubscriptionRetirement(plan, digest, limits))?.digest === subscriptionRetirementDigest, 'Credential retirement changed before completion');
    held();
    const receipt: DisposalReceipt = { version: 1, operationId: plan.operationId, planDigest: digest, status: 'operational-copies-removed', completedAt: new Date().toISOString(), archiveDigest: plan.archiveDigest, ...(subscriptionRetirementDigest ? { subscriptionRetirementDigest, retainedCredentialDirectory: plan.subscription!.metadata.source.directory } : {}), retainedTargets: plan.targets.filter(target => target.disposition === 'retain-delivered-target-or-effect-authority').map(target => target.id), limits: 'not-secure-erasure-not-retained-or-remote-copy-deletion' };
    await writeImmutableRecoveryRecord(finishedPath, receipt); await options.afterPhase?.('completed'); return receipt;
  }, limits);
}
