import { join } from 'node:path';
import { businessBindingPayload } from '@coform/contracts';
import {
  assertScope, createDockerNodeBuilder, createEngineeringCandidateStore, createFilesystemStaging, createLocalRepositoryStore, createProtectedStaticVerifier, createProtectedBrowserVerifier,
  DeliveryError, IntegrationConflictError, DevelopmentIntegrationReceiptSchema, requireCondition, type Candidate, type DeliveryJob,
} from '@coform/delivery';
import { DeliveryApiError, type DeliveryApi } from './api.js';
import type { DeliveryWorkerConfig } from './config.js';
import { createLocalEnvironmentLock } from './lock.js';

export function createDeliveryWorker(config: DeliveryWorkerConfig, api: DeliveryApi) {
  const repositoryBindings = config.repositories.map(({ effectLockPath, ...repository }) => ({ ...repository, ...(effectLockPath ? { effectLockPath } : {}) }));
  const repositories = createLocalRepositoryStore(join(config.dataRoot, 'snapshots'), repositoryBindings);
  const withLock = createLocalEnvironmentLock(join(config.dataRoot, 'locks'));
  const reader = createFilesystemStaging({ environments: config.environments, withLock, assertCurrentCandidate: repositories.assertCurrent });
  let active = false;
  function target(job: DeliveryJob) {
    const repository = config.repositories.find((entry) => entry.id === job.repositoryId);
    const environment = config.environments.find((entry) => entry.id === job.environmentId);
    requireCondition(repository && environment, 'BINDING_NOT_CONFIGURED', 'The job requires an operator-configured repository and staging target');
    assertScope(job.scope, repository.scope); assertScope(job.scope, environment.scope);
    requireCondition(repository.revision === job.repositoryRevision && environment.revision === job.environmentRevision, 'STALE_BINDING', 'The configured repository or staging environment revision changed');
    requireCondition(environment.verificationProfileDigest === job.verificationProfileDigest && environment.planRevision === job.planRevision && environment.policyVersion === job.policyVersion && [...environment.requirementVersions].sort().join('\0') === [...job.requirementVersions].sort().join('\0'), 'STALE_BINDING', 'The installed protected verifier, requirement versions, plan, or policy differ from the authorized job');
    return environment;
  }
  return {
    async readActive(environmentId: string) {
      const environment = config.environments.find((entry) => entry.id === environmentId);
      requireCondition(environment, 'UNKNOWN_ENVIRONMENT', 'The environment is not configured');
      return reader.readActive({ scope: environment.scope, environmentId });
    },
    async runNext(signal?: AbortSignal): Promise<DeliveryJob | undefined> {
      requireCondition(!active, 'CAPACITY_EXHAUSTED', 'The supervisor handles one delivery job at a time');
      if (signal?.aborted) return undefined;
      active = true;
      try {
        const queued = (await api.queued()).filter((job) => config.repositories.some((entry) => entry.id === job.repositoryId) && config.environments.some((entry) => entry.id === job.environmentId));
        let claimed: DeliveryJob | undefined;
        for (const candidate of queued) {
          try { claimed = await api.claim(candidate); break; }
          catch (error) {
            if (!(error instanceof DeliveryApiError) || !['BUDGET_EXHAUSTED', 'JOB_CLAIMED', 'STALE_FENCE', 'INTEGRATION_WAITING', 'GITHUB_CREDENTIAL_UNAVAILABLE', 'GITHUB_DEADLINE', 'GITHUB_RATE_LIMIT', 'GITHUB_UNAVAILABLE', 'SOURCE_CAPACITY', 'SOURCE_READ_DEADLINE'].includes(error.code)) throw error;
            // An exhausted account must not monopolize polling ahead of another eligible engagement.
          }
        }
        if (!claimed) return undefined;
        let job = claimed;
        const abort = new AbortController();
        const executionSignal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
        const reservationId = job.budgetReservationId;
        const executionDeadlineAt = job.executionDeadlineAt;
        const businessBinding = job.businessBinding ? businessBindingPayload(job.businessBinding) : undefined;
        const prerequisiteBindingId = job.prerequisiteBinding?.id;
        const prerequisiteBindingDigest = job.prerequisiteBinding?.digest;
        const workItemId = job.workItemId;
        const workRevision = job.workRevision;
        const kind = job.kind;
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
        const acceptAuthority = (current: DeliveryJob): void => {
          requireCondition(current.id === job.id && current.fencingGeneration === job.fencingGeneration && current.workerId === config.workerId, 'STALE_FENCE', 'The delivery lease was replaced');
          requireCondition(current.budgetReservationId === reservationId && current.executionDeadlineAt === executionDeadlineAt, 'BUDGET_EXHAUSTED', 'A renewal cannot replace or extend the execution reservation');
          requireCondition(current.workItemId === workItemId && current.workRevision === workRevision && current.kind === kind &&
            (current.businessBinding ? businessBindingPayload(current.businessBinding) : undefined) === businessBinding,
          'STALE_BUSINESS_BINDING', 'A renewal cannot replace the admitted work revision or accepted business conditions');
          requireCondition(current.prerequisiteBinding?.id === prerequisiteBindingId && current.prerequisiteBinding?.digest === prerequisiteBindingDigest,
            'STALE_PREREQUISITES', 'A renewal cannot replace the admitted prerequisite acceptance proof');
          target(current);
          job = current;
        };
        let heartbeat = Promise.resolve();
        const timer = setInterval(() => {
          heartbeat = heartbeat.then(async () => { acceptAuthority(await api.heartbeat(job)); }).catch(() => abort.abort(new Error('Delivery authority heartbeat failed')));
        }, 5_000);
        let releaseDispatched = false;
        try {
          requireCondition(reservationId && executionDeadlineAt && Number.isFinite(Date.parse(executionDeadlineAt)) && Date.parse(executionDeadlineAt) > Date.now(), 'BUDGET_EXHAUSTED', 'This job requires an unexpired execution reservation before work can start');
          requireCondition(job.kind === 'reconcile' || businessBinding, 'BUSINESS_BINDING_REQUIRED', 'Select accepted business conditions before admitting a new delivery execution');
          deadlineTimer = setTimeout(() => abort.abort(new DeliveryError('EXECUTION_DEADLINE', 'The fixed execution allowance expired')), Date.parse(executionDeadlineAt) - Date.now());
          const environment = target(job);
          const authority = async (effect = false): Promise<void> => {
            executionSignal.throwIfAborted();
            acceptAuthority(await api.authority(job, effect));
            executionSignal.throwIfAborted();
          };
          await authority();
          if (job.kind === 'build') {
            const candidateRepositories = job.engineeringCandidate ? createLocalRepositoryStore(join(config.dataRoot, 'snapshots'), repositoryBindings.map((binding) => ({ ...binding, executionDeadlineAt })), {
              validateCandidateReceipt: async (receipt) => {
                await authority();
                requireCondition(JSON.stringify(receipt) === JSON.stringify(job.engineeringCandidate), 'INTEGRITY_FAILURE', 'The candidate receipt differs from the currently authorized engineering source');
              },
            }) : repositories;
            const snapshot = await candidateRepositories.snapshot({ scope: job.scope, repositoryId: job.repositoryId, baseCommit: job.baseCommit, candidateCommit: job.candidateCommit,
              ...(job.engineeringCandidate ? { candidateReceipt: job.engineeringCandidate } : {}) }, executionSignal);
            await authority();
            const builder = createDockerNodeBuilder({ root: join(config.dataRoot, 'builds'), image: config.buildImage, timeoutMs: config.buildTimeoutMs, executionDeadlineAt });
            const output = await builder.build(snapshot, executionSignal);
            await authority();
            if (job.engineeringCandidate) await candidateRepositories.assertCandidateCurrent(snapshot.candidate, job.engineeringCandidate, executionSignal);
            const verification = environment.profile.version === 'browser-application-verifier@1'
              ? await createProtectedBrowserVerifier(environment.profile, { root: join(config.dataRoot, 'browser-verification'), executionDeadlineAt }).verify(snapshot.candidate, output, executionSignal)
              : await createProtectedStaticVerifier(environment.profile).verify(snapshot.candidate, output, executionSignal);
            await authority();
            if (job.engineeringCandidate) await candidateRepositories.assertCandidateCurrent(snapshot.candidate, job.engineeringCandidate, executionSignal);
            return await api.checkpoint(job, { status: 'succeeded', phase: 'verified', summary: environment.profile.version === 'browser-application-verifier@1' ? 'Committed application source built offline. The configured protected desktop and mobile scenarios, including automated accessibility and overflow checks, passed in isolated Chromium. Human integration and release authorization remain required.' : 'Committed repository source built in the offline Node container. Independent HTTP content and navigation checks passed; human release authorization is required.', candidate: snapshot.candidate, output, verification });
          }
          if (job.kind === 'integrate' || job.sourceIntegrationJobId) {
            requireCondition(config.engineeringJournalRoot, 'BINDING_NOT_CONFIGURED', 'Development integration requires the original shared candidate journal');
            const repository = config.repositories.find((binding) => binding.id === job.repositoryId)!;
            requireCondition(repository.effectLockPath, 'BINDING_NOT_CONFIGURED', 'Development integration requires the original independent Git effect lock');
            const integrationStore = createEngineeringCandidateStore({ root: config.engineeringJournalRoot,
              bindings: [{ ...repository, effectLockPath: repository.effectLockPath, integrationPolicy: {
                verificationProfileDigest: environment.verificationProfileDigest, requirementVersions: environment.requirementVersions,
                planRevision: environment.planRevision, policyVersion: environment.policyVersion,
              } }], publisher: { id: 'service-delivery', kind: 'service' }, executionDeadlineAt, signal: executionSignal,
              withRepositoryLock: createLocalEnvironmentLock(join(config.engineeringJournalRoot, '.repository-locks'), executionSignal),
              authorize: async (operation) => {
                requireCondition(operation.kind !== 'publish', 'AUTHORITY_REQUIRED', 'The delivery supervisor cannot originate engineering source');
                await authority(operation.kind === 'integrate' && releaseDispatched);
                if (operation.kind === 'candidate-read') requireCondition(JSON.stringify(operation.receipt) === JSON.stringify(job.engineeringCandidate), 'INTEGRITY_FAILURE', 'Candidate authority changed');
                if (operation.kind === 'integrate') requireCondition(JSON.stringify(operation.input.authorization) === JSON.stringify(job.integrationAuthorization), 'INTEGRITY_FAILURE', 'Development integration authority changed');
                if (operation.kind === 'reconcile') {
                  requireCondition(job.kind === 'reconcile' && operation.intent.kind === 'development-integration', 'AUTHORITY_REQUIRED', 'Only the authorized observer may inspect a historical integration');
                  await api.recordIntegrationObservation(job, operation.intent);
                }
              },
              recordIntent: async (intent) => {
                requireCondition(job.kind === 'integrate' && intent.kind === 'development-integration', 'AUTHORITY_REQUIRED', 'Only this integration job can dispatch its recorded effect');
                releaseDispatched = true;
                acceptAuthority(await api.dispatch(job, intent));
              },
            });
            if (job.kind === 'reconcile') {
              const originalIntent = await api.integrationIntent(job);
              const result = await integrationStore.reconcile({ scope: job.scope, repositoryId: job.repositoryId, repositoryRevision: job.repositoryRevision,
                operationId: job.operationId!, ...(originalIntent ? { originalIntent } : {}) });
              await authority();
              return await api.checkpoint(job, result.status === 'confirmed'
                ? { status: 'succeeded', phase: 'integrated', summary: 'The original Git integration was confirmed without repeating its effect.', integrationReceipt: DevelopmentIntegrationReceiptSchema.parse(result.receipt), reconciliation: 'confirmed' }
                : { status: 'succeeded', phase: 'not-integrated', summary: 'The original Git operation did not advance the registered branch. A new human decision is required.', reconciliation: 'not-integrated' });
            }
            requireCondition(job.operationId && job.engineeringCandidate && job.candidate && job.output && job.verification && job.integrationAuthorization,
              'MISSING_INTEGRATION_INPUT', 'Development integration requires exact source, independent verification, and human authority');
            const receipt = await integrationStore.integrate({ operationId: job.operationId, candidateReceipt: job.engineeringCandidate, candidate: job.candidate,
              output: job.output, verification: job.verification, authorization: job.integrationAuthorization });
            await authority();
            return await api.checkpoint(job, { status: 'succeeded', phase: 'integrated', summary: 'The verified candidate is the confirmed registered development branch. Staging and customer acceptance remain separate decisions.', integrationReceipt: receipt });
          }
          const executionLock = createLocalEnvironmentLock(join(config.dataRoot, 'locks'), executionSignal);
          const staging = createFilesystemStaging({ environments: config.environments, signal: executionSignal, withLock: (id, action) => executionLock(id, async () => { await authority(); return action(); }), assertCurrentCandidate: async (candidate: Candidate) => { await repositories.assertCurrent(candidate, executionSignal); await authority(true); } });
          requireCondition(job.operationId, 'MISSING_OPERATION', 'The durable release operation identifier is missing');
          if (job.kind === 'reconcile') {
            const receipt = await staging.reconcile({ scope: job.scope, environmentId: job.environmentId, operationId: job.operationId, ...(job.expectedPreviousReleaseId === undefined ? {} : { expectedPreviousReleaseId: job.expectedPreviousReleaseId }) });
            await authority();
            return await api.checkpoint(job, receipt.status === 'confirmed' ? { status: 'succeeded', summary: 'The previous operation was observed as the confirmed active filesystem release; promotion was not repeated.', receipt, reconciliation: 'confirmed' } : { status: 'succeeded', summary: 'The previous operation did not replace the active filesystem pointer. A new human authorization is required for another promotion.', reconciliation: 'not-promoted' });
          }
          requireCondition(job.candidate && job.output && job.verification && job.authorization && job.expectedPreviousReleaseId !== undefined, 'MISSING_RELEASE_INPUT', 'The release requires immutable build, evidence, and human authorization records');
          releaseDispatched = true;
          acceptAuthority(await api.dispatch(job));
          const receipt = await staging.promote({ operationId: job.operationId!, candidate: job.candidate!, output: job.output!, verification: job.verification!, authorization: job.authorization!, expectedPreviousReleaseId: job.expectedPreviousReleaseId! });
          await authority();
          return await api.checkpoint(job, { status: 'succeeded', phase: 'released', summary: 'The explicitly authorized bytes are the confirmed active filesystem staging release.', receipt });
        } catch (error) {
          const failureCode = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'DELIVERY_INTERRUPTED';
          const summary = error instanceof DeliveryError || error instanceof DeliveryApiError ? error.message.slice(0, 10_000) : releaseDispatched ? 'The external operation outcome is uncertain. Reconcile this operation before authorizing another effect.' : 'The isolated delivery execution was interrupted. Resolve the supervisor diagnostic before requesting another execution.';
          console.error(JSON.stringify({ event: 'delivery.operation.failed', jobId: job.id, code: failureCode, diagnostic: error instanceof Error ? error.message : 'Unknown interruption' }));
          // A dispatched promotion is reconciled explicitly; no retry repeats its side effect.
          return await api.checkpoint(job, { status: releaseDispatched ? 'uncertain' : 'blocked', summary, failureCode, ...(!releaseDispatched && error instanceof IntegrationConflictError ? { phase: 'integration-conflict', integrationConflict: error.conflict } : {}) }).catch(() => undefined);
        } finally { clearTimeout(deadlineTimer); clearInterval(timer); await heartbeat; }
      } finally { active = false; }
    },
  };
}
