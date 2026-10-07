import { readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Scope } from '@coform/contracts';
import { DeploymentReceiptSchema, type BuildOutput, type Candidate, type DeploymentReceipt, type FileEntry, type ReleaseAuthorization, type StagingEnvironment, type VerificationRecord } from './contracts.js';
import { assertReleaseEligible } from './policy.js';
import { assertScope, atomicJson, digest, durableMkdir, manifest, manifestDigest, readBundle, requireCondition, scopeDigest, syncDirectory, writeBundle } from './shared.js';
import { assertNoUnactivatedRestore, assertRestoredStagingLocation, assertTargetNotRetired, readRestoreAuthority, stagingPhysicalLocation, stagingRestoreAuthorityPath, stagingRetirementPath } from './restore-authority.js';

export type EnvironmentLock = <T>(id: string, action: () => Promise<T>) => Promise<T>;
interface Operation {
  id: string; scope: Scope; environmentId: string; environmentRevision: number;
  fingerprint: string; artifactDigest: string; authorizationId: string; files: FileEntry[];
  previousReleaseId: string | null; status: 'dispatched' | 'confirmed' | 'not-promoted'; receipt?: DeploymentReceipt;
  location?: { rootPath: string; rootIdentity: string };
}
/** Stable across observation/status updates; binds the original private staging intent. */
export const stagingOperationFingerprint = (operation: Operation): string => digest(JSON.stringify([operation.id, operation.scope, operation.environmentId, operation.environmentRevision, operation.fingerprint, operation.artifactDigest, operation.authorizationId, operation.files, operation.previousReleaseId, operation.location ?? null]));
interface Pointer { operationId: string; artifactDigest: string }
async function optionalJson<T>(path: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as T; }
  catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined; throw error; }
}

/** Use the application's PostgreSQL transaction/advisory lock across processes. */
export function createFilesystemStaging(config: {
  environments: readonly StagingEnvironment[];
  withLock: EnvironmentLock;
  assertCurrentCandidate: (candidate: Candidate) => Promise<void>;
  signal?: AbortSignal;
  /** Trusted supervisor clock. Never use a request-supplied observation timestamp for authority. */
  clock?: () => Date;
  /** Fault injection for crash-window tests; never supplied by an API request. */
  afterPointerSwap?: () => Promise<void>;
}) {
  const clock = config.clock ?? (() => new Date());
  function environment(scope: Scope, id: string): StagingEnvironment {
    const target = config.environments.find((entry) => entry.id === id);
    requireCondition(target, 'UNKNOWN_ENVIRONMENT', 'This staging environment is not configured');
    assertScope(target.scope, scope); return target;
  }
  const root = (target: StagingEnvironment): string => join(target.rootPath, scopeDigest(target.scope), digest(target.id));
  async function activeTarget(target: StagingEnvironment) {
    await assertTargetNotRetired(stagingRetirementPath(target.rootPath));
    let authority;
    try { authority = await readRestoreAuthority(stagingRestoreAuthorityPath(target.rootPath)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    await assertNoUnactivatedRestore(target.rootPath, Boolean(authority));
    if (authority) requireCondition(authority.target.kind === 'staging' && authority.targetId === target.id && authority.scopeDigest === scopeDigest(target.scope) && authority.revision === target.revision && JSON.stringify(authority.target.location) === JSON.stringify(await stagingPhysicalLocation(target.rootPath)), 'STALE_CONFIGURATION', 'The restored staging binding no longer matches its operator authority');
  }
  async function originalTarget(target: StagingEnvironment, operation: Operation) {
    await assertRestoredStagingLocation({ rootPath: target.rootPath, ...(operation.location ? { original: operation.location } : {}), scopeDigest: scopeDigest(target.scope), environmentId: target.id, revision: target.revision, operationId: operation.id, intentFingerprint: stagingOperationFingerprint(operation) });
  }
  const confirm = async (target: StagingEnvironment, operation: Operation, now: string): Promise<DeploymentReceipt> => {
    await originalTarget(target, operation);
    await readBundle(join(root(target), 'releases', digest(operation.id), 'assets'), operation.files, config.signal);
    const receipt = DeploymentReceiptSchema.parse({
      operationId: operation.id, scope: operation.scope, environmentId: target.id, environmentRevision: operation.environmentRevision,
      artifactDigest: operation.artifactDigest, authorizationId: operation.authorizationId,
      previousReleaseId: operation.previousReleaseId, status: 'confirmed', health: 'filesystem-integrity-passed', observedAt: now,
    });
    await atomicJson(join(root(target), 'operations', `${digest(operation.id)}.json`), { ...operation, status: 'confirmed', receipt });
    return receipt;
  };
  return {
    async promote(input: {
      operationId: string; candidate: Candidate; output: BuildOutput; verification: VerificationRecord;
      authorization: ReleaseAuthorization; expectedPreviousReleaseId: string | null;
    }): Promise<DeploymentReceipt> {
      requireCondition(typeof input.operationId === 'string' && input.operationId.length > 0 && input.operationId.length <= 128, 'INVALID_OPERATION', 'A stable bounded operation identifier is required before promotion');
      const target = environment(input.candidate.scope, input.authorization.environmentId);
      return config.withLock(`${scopeDigest(target.scope)}:${target.id}`, async () => {
        await durableMkdir(target.rootPath); await activeTarget(target);
        const authorize = (): void => { config.signal?.throwIfAborted(); assertReleaseEligible({ candidate: input.candidate, build: input.output.record, verification: input.verification, authorization: input.authorization, environment: target, now: clock().toISOString() }); };
        authorize();
        await config.assertCurrentCandidate(input.candidate);
        const entries = manifest(input.output.files);
        requireCondition(manifestDigest(entries) === input.output.record.artifactDigest, 'INTEGRITY_FAILURE', 'The candidate bytes changed after verification');
        const path = root(target);
        await durableMkdir(join(path, 'operations'));
        await durableMkdir(join(path, 'releases'));
        const operationPath = join(path, 'operations', `${digest(input.operationId)}.json`);
        const noDispatch = await optionalJson<{ status: 'not-promoted' }>(join(path, 'reconciliations', `${digest(input.operationId)}.json`));
        requireCondition(!noDispatch, 'UNCERTAIN_OPERATION', 'This operation was reconciled without promotion; use a new human release authorization');
        const fingerprint = digest(JSON.stringify([input.authorization.id, input.output.record.artifactDigest, input.expectedPreviousReleaseId]));
        const prior = await optionalJson<Operation>(operationPath);
        if (prior) {
          await originalTarget(target, prior);
          requireCondition(prior.fingerprint === fingerprint, 'IDEMPOTENCY_CONFLICT', 'The release operation key was reused for different intent');
          requireCondition(prior.status === 'confirmed' && prior.receipt, 'UNCERTAIN_OPERATION', 'Reconcile the previous promotion; do not blindly repeat its external effect');
          return prior.receipt;
        }
        // One unresolved external effect blocks later promotions to the same target.
        const { readdir } = await import('node:fs/promises');
        for (const name of await readdir(join(path, 'operations'))) {
          config.signal?.throwIfAborted();
          if (!name.endsWith('.json')) continue;
          const previous = await optionalJson<Operation>(join(path, 'operations', name));
          requireCondition(previous?.status !== 'dispatched', 'UNCERTAIN_OPERATION', 'Resolve the target’s outstanding promotion before starting another');
        }
        const pointer = await optionalJson<Pointer>(join(path, 'current.json'));
        requireCondition((pointer?.operationId ?? null) === input.expectedPreviousReleaseId, 'STALE_TARGET', 'The environment changed since release authorization');
        const operation: Operation = {
          id: input.operationId, scope: target.scope, environmentId: target.id, environmentRevision: target.revision,
          fingerprint, artifactDigest: input.output.record.artifactDigest, authorizationId: input.authorization.id,
          files: entries, previousReleaseId: pointer?.operationId ?? null, status: 'dispatched',
          location: await stagingPhysicalLocation(target.rootPath),
        };
        await atomicJson(operationPath, operation);
        const staging = join(path, 'releases', `.pending-${randomUUID()}`);
        try {
          await writeBundle(join(staging, 'assets'), input.output.files, config.signal);
          await atomicJson(join(staging, 'release.json'), operation);
          await rename(staging, join(path, 'releases', digest(input.operationId)));
          await syncDirectory(join(path, 'releases'));
          await config.assertCurrentCandidate(input.candidate);
          authorize();
          await activeTarget(target);
          await atomicJson(join(path, 'current.json'), { operationId: input.operationId, artifactDigest: operation.artifactDigest });
          await config.afterPointerSwap?.();
          return confirm(target, operation, clock().toISOString());
        } finally { await rm(staging, { recursive: true, force: true }); }
      });
    },
    async reconcile(input: { scope: Scope; environmentId: string; operationId: string; expectedPreviousReleaseId?: string | null }): Promise<DeploymentReceipt | { status: 'not-promoted'; operationId: string }> {
      const target = environment(input.scope, input.environmentId);
      return config.withLock(`${scopeDigest(target.scope)}:${target.id}`, async () => {
        config.signal?.throwIfAborted();
        await activeTarget(target);
        const operationPath = join(root(target), 'operations', `${digest(input.operationId)}.json`);
        const reconciliationPath = join(root(target), 'reconciliations', `${digest(input.operationId)}.json`);
        const previousReconciliation = await optionalJson<{ scope: Scope; status: 'not-promoted'; operationId: string }>(reconciliationPath);
        if (previousReconciliation) { assertScope(input.scope, previousReconciliation.scope); return { status: 'not-promoted', operationId: previousReconciliation.operationId }; }
        const operation = await optionalJson<Operation>(operationPath);
        if (!operation) {
          requireCondition(input.expectedPreviousReleaseId !== undefined, 'UNKNOWN_OPERATION', 'No local operation exists; the durable control-plane intent must provide its expected previous release');
          const pointer = await optionalJson<Pointer>(join(root(target), 'current.json'));
          requireCondition((pointer?.operationId ?? null) === input.expectedPreviousReleaseId, 'UNCERTAIN_OPERATION', 'The target differs from the dispatched intent; inspect its actual state');
          await durableMkdir(join(root(target), 'reconciliations'));
          await atomicJson(reconciliationPath, { scope: input.scope, status: 'not-promoted', operationId: input.operationId, expectedPreviousReleaseId: input.expectedPreviousReleaseId, observedAt: clock().toISOString(), reason: 'No local operation exists and the actual release pointer matches the pre-dispatch state.' });
          return { status: 'not-promoted', operationId: input.operationId };
        }
        assertScope(input.scope, operation.scope);
        await originalTarget(target, operation);
        if (operation.status === 'confirmed' && operation.receipt) return operation.receipt;
        if (operation.status === 'not-promoted') return { status: 'not-promoted', operationId: operation.id };
        const pointer = await optionalJson<Pointer>(join(root(target), 'current.json'));
        if (pointer?.operationId === operation.id && pointer.artifactDigest === operation.artifactDigest) return confirm(target, operation, clock().toISOString());
        requireCondition((pointer?.operationId ?? null) === operation.previousReleaseId, 'UNCERTAIN_OPERATION', 'The target changed to an unrelated release; inspect its actual state');
        await atomicJson(operationPath, { ...operation, status: 'not-promoted' });
        return { status: 'not-promoted', operationId: operation.id };
      });
    },
    async readActive(input: { scope: Scope; environmentId: string }): Promise<{ receipt: DeploymentReceipt; files: BuildOutput['files'] } | undefined> {
      const target = environment(input.scope, input.environmentId);
      await activeTarget(target);
      const pointer = await optionalJson<Pointer>(join(root(target), 'current.json'));
      if (!pointer) return undefined;
      const operation = await optionalJson<Operation>(join(root(target), 'operations', `${digest(pointer.operationId)}.json`));
      requireCondition(operation?.status === 'confirmed' && operation.receipt, 'UNCERTAIN_OPERATION', 'The current promotion needs reconciliation');
      await originalTarget(target, operation);
      requireCondition(operation.artifactDigest === pointer.artifactDigest, 'INTEGRITY_FAILURE', 'The active release pointer is inconsistent');
      return { receipt: operation.receipt, files: await readBundle(join(root(target), 'releases', digest(operation.id), 'assets'), operation.files) };
    },
  };
}
