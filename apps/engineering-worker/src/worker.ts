import type { SubscriptionWorker } from '@coform/subscription-worker';
import { join } from 'node:path';
import { z } from 'zod';
import { EngineeringAdmissionRejectionSchema, EngineeringAttemptSchema, EngineeringBrokerActionSchema, EngineeringBrokerRequestSchema, EngineeringJobSchema, RepositoryCandidateReceiptSchema, ScopeSchema, type EngineeringAttempt, type EngineeringJob, type RepositoryCandidateReceipt } from '@coform/contracts';
import { EngineeringProviderSchema } from '@coform/contracts';
import { assertEngineeringEligibility } from '@coform/domain';
import { assertEngineeringBaseProof, createEngineeringCandidateStore, createLocalEnvironmentLock, digest, loadEngineeringRepositoryBase, scopeDigest, type CandidatePublicationIntent } from '@coform/delivery';
import { createEngineeringWorkspaceStore, runDeterministicEngineeringFixture, runProviderEngineering } from '@coform/runtime-engineering';
import { createEngineeringProviderRuntime, type EngineeringProviderRuntime } from '@coform/runtime-api';
import type { EngineeringApi } from './api.js';
import { EngineeringApiError } from './api.js';
import { EngineeringWorkerConfigSchema, type EngineeringWorkerConfig } from './config.js';
import { privateDirectory, readJournal, writeJournal } from './storage.js';

const JournalSchema = z.strictObject({ version: z.literal(1), jobId: z.string(), attemptId: z.string(), workerId: z.string(), scope: ScopeSchema,
  stage: z.enum(['admitting', 'admission-rejected', 'dispatched', 'checkpoint', 'publishing', 'candidate', 'settled', 'uncertain']),
  admission: EngineeringAdmissionRejectionSchema.optional(),
  attempt: EngineeringAttemptSchema.optional(), request: EngineeringBrokerRequestSchema.optional(), action: EngineeringBrokerActionSchema.optional(),
  candidateOperationId: z.string().optional(), receipt: RepositoryCandidateReceiptSchema.optional(), summary: z.string().optional(),
});
type Journal = z.infer<typeof JournalSchema>;
class AttemptAlreadyRecorded extends Error {}
class AdmissionUnavailable extends Error {}
export function createEngineeringWorker(rawConfig: EngineeringWorkerConfig, api: EngineeringApi, workerId: string, options: { clock?: () => Date; heartbeatMs?: number; providerApiKey?: string; providerRuntime?: EngineeringProviderRuntime; subscriptionWorker?: SubscriptionWorker } = {}) {
  const config = EngineeringWorkerConfigSchema.parse(structuredClone(rawConfig));
  const clock = options.clock ?? (() => new Date());
  const repositoryLock = (signal?: AbortSignal) => createLocalEnvironmentLock(join(config.candidateJournalRoot, '.repository-locks'), signal);
  let preferObservation = false;
  const lastObservationAttempt = new Map<string, number>();
  function repository(job: Pick<EngineeringJob, 'repositoryId' | 'scope'>) {
    const target = config.repositories.find((entry) => entry.id === job.repositoryId && scopeDigest(entry.scope) === scopeDigest(job.scope));
    if (!target) throw new Error('The scoped engineering repository is not registered on this supervisor');
    return target;
  }
  function compareAttempt(job: EngineeringJob, attempt: EngineeringAttempt) {
    const target = repository(job);
    const fixture = config.fixtures.find((entry) => entry.runtimeId === attempt.runtimeId && entry.repositoryId === target.id);
    const provider = config.providers?.find((entry) => entry.runtimeId === attempt.runtimeId && entry.repositoryId === target.id);
    const runtime = attempt.mode === 'fixture' ? fixture : attempt.mode === 'provider' ? provider : undefined;
    if (attempt.subscription && (attempt.actor.kind !== 'agent' || attempt.actor.id !== attempt.subscription.agentId || attempt.subscription.purpose !== 'engineering' || scopeDigest(attempt.subscription.scope) !== scopeDigest(attempt.scope))) throw new Error('The engineering subscription is bound to a different actor or scope.');
    if (JSON.stringify(attempt.subscription) !== JSON.stringify(job.subscription)) throw new Error('The engineering attempt changed its subscription consent.');
    if (attempt.workerId !== workerId || attempt.runId !== job.id || attempt.attemptId !== job.attemptId || attempt.fencingGeneration !== job.fencingGeneration || attempt.deadlineAt !== job.executionDeadlineAt || scopeDigest(attempt.scope) !== scopeDigest(job.scope)) throw new Error('The API returned a different engineering execution binding');
    if (!runtime || attempt.status !== 'dispatched' || attempt.runtimeRevision !== runtime.runtimeRevision || attempt.adapterVersion !== runtime.adapterVersion || attempt.repositoryRevision !== target.revision || (!attempt.baseAdoption && attempt.baseCommit !== target.baseCommit)) throw new Error('Only the exact configured engineering runtime and pinned repository base may execute');
    return { target, fixture, provider };
  }
  async function run(jobValue: EngineeringJob, parentSignal?: AbortSignal): Promise<EngineeringJob> {
    let job = EngineeringJobSchema.parse(jobValue);
    // Copy the admitted identity: an API response must not replace the proof,
    // including by mutating a previously returned object in place.
    const subscriptionIdentity = JSON.stringify(job.subscription);
    const prerequisiteId = job.prerequisiteBinding?.id;
    const prerequisiteDigest = job.prerequisiteBinding?.digest;
    const acceptJob = (value: EngineeringJob): EngineeringJob => {
      const current = EngineeringJobSchema.parse(value);
      if (JSON.stringify(current.subscription) !== subscriptionIdentity) throw new Error('The API changed the admitted subscription consent.');
      if (current.prerequisiteBinding?.id !== prerequisiteId || current.prerequisiteBinding?.digest !== prerequisiteDigest) {
        throw new Error('The API changed the admitted prerequisite acceptance proof');
      }
      return current;
    };
    const compareCurrentAttempt = (current: EngineeringJob, attempt: EngineeringAttempt) => compareAttempt(acceptJob(current), attempt);
    // A server-dispatched attempt is never permission to invoke a missing local session again.
    if (job.status !== 'queued' || job.workerId || job.executionDeadlineAt) throw new Error('Existing engineering attempts require observation; they cannot be executed again');
    const target = repository(job);
    const providerBinding = config.providers?.find((entry) => entry.repositoryId === target.id && entry.runtimeId === job.runtimeId);
    if (!providerBinding && !config.fixtures.some((fixture) => fixture.repositoryId === target.id && fixture.runtimeId === job.runtimeId)) throw new Error('No operator-configured engineering runtime matches this job');
    // Do not dispatch and consume an attempt when this supervisor has no provider credential.
    const subscriptionProvider = providerBinding && 'authentication' in providerBinding.provider ? providerBinding.provider : undefined;
    if (subscriptionProvider) {
      if (JSON.stringify(subscriptionProvider.connection) !== JSON.stringify(job.subscription?.connection)) throw new Error('The subscription account differs from its certified provider registration.');
      if (!options.subscriptionWorker || !job.subscription || job.subscription.purpose !== 'engineering' || job.subscription.model !== subscriptionProvider.model || scopeDigest(job.subscription.scope) !== scopeDigest(job.scope)) throw new Error('The engineering subscription is not configured for this exact admitted job.');
      options.subscriptionWorker.assertBinding(job.subscription);
    } else if (job.subscription) throw new Error('An API-key or fixture runtime cannot execute a subscription-bound job.');
    const providerRuntime = providerBinding && !('authentication' in providerBinding.provider) ? options.providerRuntime ?? createEngineeringProviderRuntime({ ...providerBinding.provider, apiKey: options.providerApiKey ?? '' }) : undefined;
    await privateDirectory(config.dataRoot);
    await privateDirectory(config.candidateJournalRoot);
    const journalRoot = join(config.dataRoot, 'attempts'); await privateDirectory(journalRoot);
    const path = join(journalRoot, `${digest(JSON.stringify([scopeDigest(job.scope), job.id, job.attemptId]))}.json`);
    const queuedJobDigest = digest(JSON.stringify(job));
    const matchesRejection = (value: unknown, expectedWorker = workerId) => {
      const parsed = EngineeringAdmissionRejectionSchema.safeParse(value);
      return parsed.success && parsed.data.jobId === job.id && parsed.data.attemptId === job.attemptId && parsed.data.workerId === expectedWorker && parsed.data.fencingGeneration === job.fencingGeneration && parsed.data.queuedJobDigest === queuedJobDigest;
    };
    return createLocalEnvironmentLock(join(config.dataRoot, 'attempt-locks'), parentSignal)(job.attemptId, async () => {
      const stored = await readJournal(path);
      const previous = stored === undefined ? undefined : JournalSchema.parse(stored);
      if (previous && (previous.stage !== 'admission-rejected' || previous.jobId !== job.id || previous.attemptId !== job.attemptId || scopeDigest(previous.scope) !== scopeDigest(job.scope) || !matchesRejection(previous.admission, previous.workerId) || previous.attempt || previous.request || previous.action || previous.candidateOperationId || previous.receipt)) throw new AttemptAlreadyRecorded('The durable attempt marker already exists; reconcile instead of repeating fixture execution');
      parentSignal?.throwIfAborted();
      let journal: Journal = { ...previous, version: 1, jobId: job.id, attemptId: job.attemptId, workerId, scope: job.scope, stage: 'admitting' };
      await writeJournal(path, journal);
      const controller = new AbortController();
      const cancel = () => controller.abort(parentSignal?.reason ?? new Error('Engineering supervisor stopped'));
      parentSignal?.addEventListener('abort', cancel, { once: true }); if (parentSignal?.aborted) cancel();
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined; let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
      let heartbeat: Promise<void> = Promise.resolve(); let heartbeatBusy = false;
      const stopHeartbeat = async () => { if (heartbeatTimer) clearInterval(heartbeatTimer); await heartbeat; };
      let dispatched = false;
      try {
        const reply = await api.dispatch(job); const attempt = EngineeringAttemptSchema.parse(reply.attempt);
        dispatched = true;
        job = acceptJob(reply.job);
        const { fixture, provider } = compareCurrentAttempt(job, attempt);
        const pinnedBase = JSON.stringify([attempt.baseCommit, attempt.baseAdoption, attempt.specId, attempt.specDigest]);
        const remaining = Date.parse(attempt.deadlineAt) - clock().getTime();
        if (remaining <= 0 || remaining > 120_000) throw new Error('The engineering execution deadline is absent, expired or exceeds this profile');
        const current = () => { controller.signal.throwIfAborted(); if (clock().getTime() >= Date.parse(attempt.deadlineAt)) throw new Error('The fixed engineering execution allowance expired'); };
        deadlineTimer = setTimeout(() => controller.abort(new Error('The fixed engineering execution allowance expired')), remaining);
        journal = { ...journal, stage: 'dispatched', attempt }; await writeJournal(path, journal);
        const authorize = async () => {
          current(); const snapshot = await api.authority(job); compareCurrentAttempt(job, snapshot.attempt);
          if (JSON.stringify([snapshot.attempt.baseCommit, snapshot.attempt.baseAdoption, snapshot.attempt.specId, snapshot.attempt.specDigest]) !== pinnedBase) throw new Error('The API changed the dispatched engineering base or specification');
          await assertEngineeringEligibility({ ...snapshot, now: clock().toISOString() });
          const proof = assertEngineeringBaseProof(target, attempt.baseCommit, attempt.baseAdoption, snapshot.baseProof ?? []);
          const journals = createEngineeringCandidateStore({ root: config.candidateJournalRoot, bindings: [target], publisher: { id: 'service-engineering', kind: 'service' },
            withRepositoryLock: repositoryLock(controller.signal), clock, signal: controller.signal, executionDeadlineAt: attempt.deadlineAt,
            authorize: async operation => {
              current();
              if (operation.kind !== 'reconcile' || !proof.some(entry => entry.receipt.operationId === operation.intent.operationId)) throw new Error('Base verification can only inspect its exact reviewed integration journals');
            },
            recordIntent: async () => { throw new Error('Base verification cannot dispatch a Git effect'); },
          });
          for (const entry of proof) { current(); await journals.assertIntegrationReceipt(entry.receipt); }
          if (JSON.stringify(snapshot.runtime.provider ? EngineeringProviderSchema.parse(snapshot.runtime.provider) : undefined) !== JSON.stringify(provider?.provider)) throw new Error('The operator provider configuration changed');
          current(); return snapshot;
        };
        const authority = await authorize();
        // This read must precede generation: an obsolete or externally changed
        // branch cannot consume a provider call before its first file tool.
        await repositoryLock(controller.signal)(`${scopeDigest(job.scope)}:${target.id}`, () => loadEngineeringRepositoryBase({ ...target, executionDeadlineAt: attempt.deadlineAt }, attempt.baseCommit, controller.signal));
        current();
        heartbeatTimer = setInterval(() => {
          if (heartbeatBusy || controller.signal.aborted) return;
          heartbeatBusy = true;
          heartbeat = api.heartbeat(job).then((fresh) => { compareCurrentAttempt(fresh, attempt); current(); }).catch((error: unknown) => { controller.abort(error); }).finally(() => { heartbeatBusy = false; });
        }, options.heartbeatMs ?? 10_000);
        const workspace = await createEngineeringWorkspaceStore({ root: join(config.dataRoot, 'workspaces'), withWorkspaceLock: createLocalEnvironmentLock(join(config.dataRoot, 'workspace-locks'), controller.signal), now: () => clock().toISOString(),
          loadAuthority: async () => authorize(),
          loadBase: async (binding, signal) => { current(); compareCurrentAttempt(job, binding); return repositoryLock(signal)(`${scopeDigest(job.scope)}:${target.id}`, () => loadEngineeringRepositoryBase({ ...target, executionDeadlineAt: attempt.deadlineAt }, binding.baseCommit, signal)); },
        });
        const activeProviderRuntime = subscriptionProvider ? options.subscriptionWorker!.runtimes({ binding: job.subscription!, deadlineAt: attempt.deadlineAt, maxSteps: subscriptionProvider.maxSteps, maxResponseBytes: subscriptionProvider.maxResponseBytes, authorize: async () => { await authorize(); } }).engineering : providerRuntime;
        const result = attempt.mode === 'provider' && provider && activeProviderRuntime
          ? await runProviderEngineering({ attempt, tools: workspace, signal: controller.signal, generate: (execute) => activeProviderRuntime.generate({ contextBundle: authority.contextBundle, allowedPaths: authority.spec.pathPolicy.allowedPaths, execute, authorize: async () => { await authorize(); } }, controller.signal) })
          : await runDeterministicEngineeringFixture({ attempt, tools: workspace, replacements: fixture!.replacements, signal: controller.signal });
        current();
        if (result.mode === 'provider' && provider) {
          job = acceptJob(await api.providerUsage(job, { provider: provider.provider, steps: result.output.steps, ...result.output.usage })); current();
        }
        journal = { ...journal, stage: 'checkpoint', request: result.request, action: result.action }; await writeJournal(path, journal);
        const exported = await workspace.exportCheckpoint(result.request, result.action, controller.signal); current();
        job = acceptJob(await api.checkpoint(job, { checkpoint: result.checkpoint, patchArtifact: result.patchArtifact, files: exported.files, complete: false })); current();
        // API checkpoint advancement must retain the original request/action when exporting its exact local receipt.
        const source = await workspace.exportCheckpoint(result.request, result.action, controller.signal); current();
        const prepared = await api.candidateIntent(job, result.checkpoint.digest); job = acceptJob(prepared.job);
        if (prepared.checkpoint.digest !== result.checkpoint.digest) throw new Error('The publication grant named a different immutable checkpoint');
        journal = { ...journal, stage: 'publishing', candidateOperationId: prepared.operationId }; await writeJournal(path, journal);
        let effectDispatched = false;
        const candidates = createEngineeringCandidateStore({ root: config.candidateJournalRoot, bindings: [target], publisher: { id: 'service-engineering', kind: 'service' }, withRepositoryLock: repositoryLock(controller.signal), clock, signal: controller.signal, executionDeadlineAt: attempt.deadlineAt,
          authorize: async (operation) => {
            current(); if (operation.kind !== 'publish' || operation.input.operationId !== prepared.operationId || operation.input.checkpoint.digest !== result.checkpoint.digest) throw new Error('This worker only holds its exact candidate publication grant');
            await api.candidateAuthority(job, prepared.operationId, effectDispatched); current();
          },
          recordIntent: async (intent) => {
            current(); if (intent.kind !== 'candidate-publication') throw new Error('Development integration is a separate authority');
            await api.candidateDispatch(job, intent); effectDispatched = true;
            await api.candidateAuthority(job, prepared.operationId, true); current();
          },
        });
        const receipt = await candidates.publish({ operationId: prepared.operationId, checkpoint: result.checkpoint, files: source.files, commit: { ...config.committer, authorName: `Coform ${attempt.mode} ${attempt.actor.id}`, authorEmail: `${digest(attempt.actor.id)}@${attempt.mode}.coform.invalid`, timestamp: result.checkpoint.createdAt, message: `Coform ${attempt.mode} engineering candidate\n\nAttempt: ${attempt.attemptId}\nCheckpoint: ${result.checkpoint.digest}` } }); current();
        journal = { ...journal, stage: 'candidate', receipt }; await writeJournal(path, journal);
        await stopHeartbeat(); current();
        // All broker/Git work has completed. This API receipt alone may free the execution slot.
        const completed = acceptJob(await api.candidate(job, receipt));
        journal = { ...journal, stage: 'settled' }; await writeJournal(path, journal); return completed;
      } catch (error) {
        controller.abort(error); await stopHeartbeat();
        const summary = error instanceof Error ? error.message : 'Engineering execution outcome requires reconciliation';
        if (!dispatched && error instanceof EngineeringApiError && error.status === 503 && error.code === 'ENGINEERING_ADMISSION_SOURCE_UNAVAILABLE' && matchesRejection(error.admission)) {
          journal = { ...journal, stage: 'admission-rejected', admission: error.admission!, summary }; await writeJournal(path, journal);
          throw new AdmissionUnavailable(summary);
        }
        journal = { ...journal, stage: 'uncertain', summary }; await writeJournal(path, journal);
        if (dispatched) {
          try { return acceptJob(await api.blocked(job, summary)); }
          catch { /* A rejected failure receipt cannot restore authority or release held execution time. */ }
        }
        throw error;
      } finally {
        if (deadlineTimer) clearTimeout(deadlineTimer); await stopHeartbeat(); parentSignal?.removeEventListener('abort', cancel);
      }
    });
  }
  const worker = {
    run,
    async runNext(signal?: AbortSignal) {
      signal?.throwIfAborted();
      const matches = (entry: EngineeringJob) => config.repositories.some((repository) => repository.id === entry.repositoryId && scopeDigest(repository.scope) === scopeDigest(entry.scope)) && [...config.fixtures, ...(config.providers ?? [])].some((runtime) => runtime.repositoryId === entry.repositoryId && runtime.runtimeId === entry.runtimeId);
      const observe = async (): Promise<EngineeringJob | undefined> => {
        for (const job of (await api.recoverable()).filter(matches)) {
          const now = clock().getTime();
          if (!job.candidateOperationId || job.candidateOutcome || !job.executionDeadlineAt || Date.parse(job.executionDeadlineAt) > now || now - (lastObservationAttempt.get(job.id) ?? 0) < 30_000) continue;
          lastObservationAttempt.set(job.id, now);
          try { const result = await worker.reconcile(job.id, job.candidateOperationId, signal); preferObservation = false; return result; }
          catch (error) { if (!(error instanceof EngineeringApiError) || !['RUN_ACTIVE', 'BUDGET_EXHAUSTED', 'CANDIDATE_PENDING', 'IMMUTABLE_VERSION', 'STALE_FENCE'].includes(error.code)) throw error; }
        }
        return undefined;
      };
      if (preferObservation) { const result = await observe(); if (result) return result; }
      for (const job of (await api.queued()).filter(matches)) {
        try { const result = await run(job, signal); preferObservation = true; return result; }
        catch (error) { if (!(error instanceof AttemptAlreadyRecorded) && !(error instanceof AdmissionUnavailable)) throw error; }
      }
      return observe();
    },
    async reconcile(jobId: string, operationId: string, signal?: AbortSignal): Promise<EngineeringJob> {
      signal?.throwIfAborted();
      await privateDirectory(config.candidateJournalRoot);
      const original = await api.claimObservation(jobId); const target = repository(original.job); const observation = original.observation;
      const remaining = Date.parse(observation.executionDeadlineAt) - clock().getTime();
      if (observation.workerId !== workerId || observation.jobId !== jobId || observation.operationId !== operationId || observation.status !== 'running' || remaining <= 0 || remaining > 30_000) throw new Error('The recovery claim returned a different or expired bounded observer');
      const controller = new AbortController(); const cancel = () => controller.abort(signal?.reason ?? new Error('Candidate observation stopped'));
      signal?.addEventListener('abort', cancel, { once: true }); if (signal?.aborted) cancel();
      const timer = setTimeout(() => controller.abort(new Error('The candidate observation allowance expired')), remaining);
      const current = () => { controller.signal.throwIfAborted(); if (clock().getTime() >= Date.parse(observation.executionDeadlineAt)) throw new Error('The candidate observation allowance expired'); };
      let originalIntent = original.intent;
      const store = createEngineeringCandidateStore({ root: config.candidateJournalRoot, bindings: [target], publisher: { id: 'service-engineering', kind: 'service' }, withRepositoryLock: repositoryLock(controller.signal), clock, signal: controller.signal, executionDeadlineAt: observation.executionDeadlineAt,
        authorize: async (operation) => {
          current();
          if (operation.kind !== 'reconcile') throw new Error('Recovery only observes the original Git operation');
          const fresh = await api.observation(observation); current();
          if (fresh.observation.id !== observation.id || fresh.observation.executionDeadlineAt !== observation.executionDeadlineAt || fresh.observation.workerId !== workerId || fresh.observation.fencingGeneration !== observation.fencingGeneration) throw new Error('Another observer owns this reconciliation');
          if (originalIntent && fresh.intent?.fingerprint !== originalIntent.fingerprint) throw new Error('The historical Git intent changed');
        }, recordIntent: async () => { throw new Error('Recovery cannot dispatch repository effects'); },
      });
      try {
        if (!originalIntent) {
          const local = await store.readIntent({ scope: original.job.scope, repositoryId: target.id, repositoryRevision: target.revision, operationId });
          if (!local || local.kind !== 'candidate-publication') throw new Error('No durable Git effect intent is available; no filesystem outcome can be inferred');
          current(); await api.restoreIntent(observation, local); originalIntent = local;
        }
        const result = await store.reconcile({ scope: original.job.scope, repositoryId: target.id, repositoryRevision: target.revision, operationId, originalIntent }); current();
        return api.observed(observation, result.status === 'confirmed' ? { status: 'confirmed', receipt: RepositoryCandidateReceiptSchema.parse(result.receipt) } : result);
      } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
    },
  };
  return worker;
}
