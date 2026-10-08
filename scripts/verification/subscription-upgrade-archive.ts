import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { SqlConnection } from '../../packages/persistence/src/index.js';
import { openActivationDatabase } from '../recovery/activation-database.js';
import { activationDigest, captureActivationSnapshot, type ActivationLimits, type ActivationSnapshot } from '../recovery/activation-state.js';
import type { RecoveryConfiguration } from '../recovery/archive.js';
import type { assertNoOpenSourceFiles } from '../recovery/postgres.js';
import { checkpointUpgrade, proveUpgradeSourceUnchanged, type UpgradeOperationOptions } from '../release/upgrade-checkpoint.js';
import { certifyOriginalReleaseRestore, inspectUpgradeCandidate, startUpgradeCandidate, stopUpgradeCandidate, UpgradeCandidateIntentSchema } from '../release/upgrade-candidate.js';
import { prepareUpgradePlan } from '../release/upgrade-plan.js';
import { verifyReleasePackage } from '../release/package.js';
import { removeRecordedFixtureContainer } from './owned-container-cleanup.js';
import type { SubscriptionInstallationRecoveryContext } from './subscription-installation.js';

export type SubscriptionUpgradeArchiveContext = {
  installation: SubscriptionInstallationRecoveryContext; configuration: RecoveryConfiguration; sourceSnapshot: ActivationSnapshot;
  webDirectory: string; password: string; limits: () => ActivationLimits; inspectProcesses: typeof assertNoOpenSourceFiles;
  retainForInspection: (reason: string) => void;
};

/** An optional upgrade interruption variant, feeding the same ordinary recovery
 * prelude. No guard is bypassed: unsupported subscription upgrade must refuse
 * until its production integration and complete restore rehearsal are ready. */
export async function subscriptionUpgradeArchive(context: SubscriptionUpgradeArchiveContext, candidatePackage: string) {
  const { installation } = context;
  assert.ok(context.configuration.subscription);
  const began = Date.now(), phases: { name: string; elapsedMs: number }[] = [];
  const progress = (name: string) => { phases.push({ name, elapsedMs: Date.now() - began }); installation.progress(name); };
  const directory = join(installation.base, 'subscription-interrupted-upgrade');
  const server = createServer();
  await new Promise<void>((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const address = server.address(); assert.ok(address && typeof address !== 'string'); const port = address.port;
  await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  const candidate = await verifyReleasePackage(candidatePackage, context.limits());
  const options = (): UpgradeOperationOptions => ({ limits: { ...context.limits(), maxRows: 100_000, maxBytes: 100_000_000 }, environment: { COFORM_SUBSCRIPTION_UPGRADE_DATABASE: installation.sourceDatabaseUrl }, postgresContainer: installation.source.selection.containers.postgres, inspectProcesses: context.inspectProcesses });
  progress('plan-subscription-upgrade');
  const plan = await prepareUpgradePlan({ version: 1, directory, currentPackage: installation.packageDirectory, candidatePackage,
    recoveryConfiguration: join(installation.source.selection.directory, 'recovery.json'), sourceWebDistDirectory: context.webDirectory, candidateApiPort: port, databaseUrlEnvironment: 'COFORM_SUBSCRIPTION_UPGRADE_DATABASE',
    compatibility: { currentRevision: installation.manifest.revision, candidateRevision: candidate.revision, reviewer: 'Synthetic independent recovery fixture', rationale: 'Exact schema4 pair; the candidate must preserve subscription history, fixed accounting and physical credentials before an explicit source-available fresh-sign-in recovery.', decision: 'reviewed-forward-only', entities: 'preserve-authority-accounting-and-recorded-operations', configuration: 'preserve-service-authority-and-physical-bindings' },
  }, options().limits, options().environment);
  assert.equal(activationDigest(plan.sourceConfiguration), activationDigest(context.configuration));
  progress('checkpoint-subscription-upgrade');
  const checkpoint = await checkpointUpgrade({ directory, acceptedPlanDigest: plan.digest, quiesced: true }, options());
  await assert.rejects(startUpgradeCandidate({ directory, acceptedCheckpointDigest: '0'.repeat(64) }, options()), /acceptance/i);
  let blocker: ReturnType<typeof openActivationDatabase> | undefined, result: Record<string, unknown> | undefined, failed: unknown;
  let blockerSql: SqlConnection | undefined, releaseBlocker: (() => void) | undefined, blockingTransaction: Promise<void> | undefined;
  let recordedId: string | undefined;
  const cleanupLimits = () => ({ deadline: Date.now() + 60_000, maxBytes: 100_000_000 });
  const recorded = async () => {
    if (recordedId) return recordedId;
    try { const receipt = JSON.parse(await readFile(join(directory, 'CANDIDATE-CREATED.json'), 'utf8')) as { containerId?: string }; assert.match(receipt.containerId ?? '', /^[a-f0-9]{64}$/); return receipt.containerId; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  };
  try {
    progress('interrupt-subscription-upgrade');
    const started = await startUpgradeCandidate({ directory, acceptedCheckpointDigest: checkpoint.digest }, { ...options(), afterCandidateCreated: async () => {
      // Existing migration lock supplies a causal interruption after actual
      // startup, before any application initialization can change source rows.
      blocker = openActivationDatabase({ url: installation.sourceDatabaseUrl, role: 'source', limits: context.limits() });
      const released = new Promise<void>(done => { releaseBlocker = done; });
      await new Promise<void>((ready, reject) => {
        // Keep the connection reserved across Docker inspection/start. A pool
        // idle timeout must not silently release the causal interruption lock.
        blockingTransaction = blocker!.transaction(async sql => {
          await sql.query('SELECT pg_advisory_xact_lock(782813)');
          blockerSql = sql; ready(); await released;
        });
        void blockingTransaction.catch(reject);
      });
    } });
    recordedId = started.containerId;
    assert.equal((await recorded()), recordedId);
    const intent = UpgradeCandidateIntentSchema.parse(JSON.parse(await readFile(join(directory, 'CANDIDATE-STARTED.json'), 'utf8')));
    assert.ok(Object.keys(intent.environment).every(key => !key.startsWith('COFORM_SUBSCRIPTION_')));
    const credentials = context.configuration.subscription!.credentialDirectory;
    assert.ok(intent.mounts.every(mount => mount.source !== credentials && !mount.source.startsWith(credentials + '/') && !credentials.startsWith(mount.source + '/')));
    assert.equal((await inspectUpgradeCandidate(directory, context.limits())).state, 'running');
    const until = Math.min(installation.deadline, Date.now() + 30_000); let observedWaiter = false;
    while (Date.now() < until) {
      installation.signal.throwIfAborted();
      const waiting = await blockerSql!.query<{ waiting: boolean }>("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=0 AND objid=782813 AND NOT granted) AS waiting");
      if (waiting[0]?.waiting) { observedWaiter = true; break; }
      await delay(100, undefined, { signal: installation.signal });
    }
    assert.equal(observedWaiter, true, 'The exact maintenance candidate must reach the blocked migration before interruption');
    const stopped = await stopUpgradeCandidate(directory, context.limits()); assert.equal(stopped.containerId, recordedId);
    releaseBlocker!(); await blockingTransaction; await blocker!.close(); blocker = undefined;
    await assert.rejects(startUpgradeCandidate({ directory, acceptedCheckpointDigest: checkpoint.digest }, options()), /instead of replaying/);
    progress('prove-subscription-original-release-restore');
    const proof = await certifyOriginalReleaseRestore(directory, options());
    assert.equal(proof.candidateId, recordedId); assert.equal(proof.originalImageId, installation.receipt.imageId);
    assert.equal(proof.attemptedImageId, plan.candidate.image.imageId); assert.notEqual(proof.originalImageId, proof.attemptedImageId);
    assert.equal(proof.archive, checkpoint.archive); assert.equal(proof.archiveDigest, checkpoint.archiveDigest);
    const source = openActivationDatabase({ url: installation.sourceDatabaseUrl, role: 'source', limits: context.limits() });
    try { assert.equal(activationDigest(await captureActivationSnapshot(source, context.limits())), activationDigest(context.sourceSnapshot)); } finally { await source.close(); }
    progress('subscription-original-release-restore-proved');
    result = { planDigest: plan.digest, checkpointDigest: checkpoint.digest, originalImageId: proof.originalImageId, candidateImageId: proof.attemptedImageId, candidateId: recordedId, phases, candidateCredentialAuthorityExcluded: true, migrationWaitObserved: true, candidateStopped: true, startReplayRefused: true, originalRestoreProof: proof, sourceSnapshotUnchanged: true,
      limitation: 'Actual Docker maintenance startup and PostgreSQL advisory-lock interruption; subscription transport and operator decisions remain synthetic. This archive alone does not certify restored services or successful promotion.' };
  } catch (error) { failed = error; }
  finally {
    const cleanupErrors: unknown[] = [];
    releaseBlocker?.();
    try { await blockingTransaction; } catch (error) { cleanupErrors.push(error); }
    try { await blocker?.close(); } catch (error) { cleanupErrors.push(error); }
    try {
      await removeRecordedFixtureContainer({ name: `coform-upgrade-${plan.operationId}`, recordedId: recorded,
        docker: async (...args) => ({ stdout: await installation.docker(args, true), stderr: '' }),
        validate: async id => { assert.equal((await inspectUpgradeCandidate(directory, cleanupLimits())).containerId, id); },
      });
    } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length) { context.retainForInspection('subscription-upgrade-resource-cleanup-unconfirmed'); throw new AggregateError([...(failed ? [failed] : []), ...cleanupErrors], 'Upgrade fixture resource cleanup is unconfirmed; retain the private base for exact inspection'); }
  }
  if (failed) throw failed;
  assert.ok(result);
  return { archive: checkpoint.archive, checksum: checkpoint.archiveDigest, evidence: { ...result, candidateCleanupConfirmed: true },
    assertRetiredSourceGate: async () => {
      // The candidate has already been removed. Exercise the bridge's original
      // authority gate directly so missing Docker state cannot mask retirement.
      await assert.rejects(proveUpgradeSourceUnchanged(plan, checkpoint, options()), /SUBSCRIPTION_STORE_RETIRED|subscription.*retir|retir.*subscription/i);
    },
  };
}
