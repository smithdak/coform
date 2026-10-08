import type { SubscriptionWorker } from '@coform/subscription-worker';
import { assertRunnerSubscription } from './subscription.js';
import { subscriptionRuntimeName } from '@coform/contracts';
import { ParticipationJobSchema, ParticipationResultSchema, type DocumentProviderConfiguration, type ParticipationJob, type ParticipationResult } from '@coform/contracts';
import type { ParticipationRuntime } from '@coform/runtime-api';
import { z } from 'zod';
import type { RunJournal } from './journal.js';
import { assertRunnerDocumentProvider } from './document-provider.js';

export interface ParticipationApi {
  poll(workerId: string, signal?: AbortSignal): Promise<{ id: string }[]>;
  current(id: string): Promise<ParticipationJob>;
  dispatch(id: string, workerId: string): Promise<ParticipationJob>;
  authorize(id: string, workerId: string): Promise<void>;
  publish(id: string, workerId: string, contextDigest: string, result: ParticipationResult): Promise<void>;
  stopped(id: string, workerId: string, reason: 'unconfigured' | 'uncertain' | 'provider-failed'): Promise<void>;
}
export function createParticipationApi(config: { url: string; token: string }): ParticipationApi {
  async function request(path: string, body?: unknown, key?: string, signal?: AbortSignal) {
    const response = await fetch(`${config.url}/api/internal/participation/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Shared response authority rejected (${response.status})`);
    return response.json() as Promise<unknown>;
  }
  const job = (value: unknown) => z.object({ job: ParticipationJobSchema }).parse(value).job;
  return {
    async poll(workerId, signal) { return z.object({ jobs: z.array(z.object({ id: z.string() })).max(25) }).parse(await request('poll', { workerId }, undefined, signal)).jobs; },
    async current(id) { return job(await request(encodeURIComponent(id))); },
    async dispatch(id, workerId) { return job(await request(`${encodeURIComponent(id)}/dispatch`, { workerId }, `shared-dispatch:${id}:${workerId}`)); },
    async authorize(id, workerId) { await request(`${encodeURIComponent(id)}/authority`, { workerId }); },
    async publish(id, workerId, contextDigest, result) { await request(`${encodeURIComponent(id)}/result`, { workerId, contextDigest, result }, `shared-result:${id}:${workerId}`); },
    async stopped(id, workerId, reason) { await request(`${encodeURIComponent(id)}/stopped`, { workerId, reason }, `shared-stopped:${id}:${workerId}:${reason}`); },
  };
}
const journalResult = z.strictObject({ kind: z.literal('shared-response-v1'), jobId: z.string(), attemptId: z.string(), contextDigest: z.string(), workerId: z.string(), policyId: z.string(), policyRevision: z.number().int().positive(), result: ParticipationResultSchema });
function binding(job: ParticipationJob) { return { kind: 'shared-response-v1' as const, jobId: job.id, attemptId: job.attemptId!, contextDigest: job.contextDigest, workerId: job.workerId!, policyId: job.policyId, policyRevision: job.policyRevision }; }

/** Durable API dispatch is the invocation authority. Journals only retain results; they cannot grant a repeated call. */
export function createParticipationExecutor(config: { api: ParticipationApi; journal: Pick<RunJournal, 'claim' | 'confirm'>; runtime?: ParticipationRuntime; workerId: string; signal?: AbortSignal; heartbeatMs?: number; documentProvider?: DocumentProviderConfiguration; subscriptionWorker?: SubscriptionWorker }) {
  const active = new Map<string, Promise<void>>();
  async function perform(id: string) {
    config.signal?.throwIfAborted();
    const current = ParticipationJobSchema.parse(await config.api.current(id));
    if (current.id !== id) throw new Error('Shared response identity mismatch');
    if (!['queued', 'running'].includes(current.status)) return;
    if (current.workerId && current.workerId !== config.workerId) return;
    const assertProvider = (job: ParticipationJob) => {
      if (job.subscription) {
        if (job.documentProvider) throw new Error('A shared subscription execution cannot use API-key provider authority.');
        assertRunnerSubscription(config.subscriptionWorker, job.subscription, job.scope, { kind: 'agent', id: job.agentId }, 'participation');
      } else assertRunnerDocumentProvider(config.documentProvider, job.documentProvider, job.scope, { kind: 'agent', id: job.agentId });
    };
    assertProvider(current);
    if (current.subscription ? !config.subscriptionWorker : !config.runtime) { if (!current.workerId) await config.api.stopped(id, config.workerId, 'unconfigured'); return; }
    const fresh = current.status === 'queued' && !current.workerId;
    // A rejected or lost dispatch response cannot be interpreted as permission to invoke.
    const dispatched = ParticipationJobSchema.parse(fresh ? await config.api.dispatch(id, config.workerId) : current);
    assertProvider(dispatched);
    if (JSON.stringify(dispatched.subscription) !== JSON.stringify(current.subscription)) throw new Error('The shared dispatch changed subscription consent.');
    if (JSON.stringify(dispatched.documentProvider) !== JSON.stringify(current.documentProvider)) throw new Error('The shared dispatch changed its provider identity');
    if (dispatched.id !== id || dispatched.status !== 'running' || dispatched.workerId !== config.workerId || !dispatched.attemptId || !dispatched.budgetReservationId || !dispatched.executionDeadlineAt || dispatched.contextDigest !== current.contextDigest || dispatched.policyId !== current.policyId || dispatched.policyRevision !== current.policyRevision) throw new Error('Shared response dispatch changed its execution binding');
    const remaining = Math.min(60_000, Date.parse(dispatched.executionDeadlineAt) - Date.now());
    if (remaining <= 0) throw new Error('Shared response deadline expired');
    const key = `shared:${id}:${dispatched.attemptId}`;
    const receipt = await config.journal.claim(key);
    if (receipt === 'dispatched' || receipt === 'new' && !fresh) { await config.api.stopped(id, config.workerId, 'uncertain'); return; }
    let result: ParticipationResult;
    if (typeof receipt === 'object') {
      const stored = journalResult.parse(receipt.result);
      const { result: saved, ...retainedBinding } = stored;
      if (JSON.stringify(retainedBinding) !== JSON.stringify(binding(dispatched))) throw new Error('Shared response journal belongs to another execution binding');
      result = saved;
    } else {
      const authority = new AbortController();
      const signal = config.signal ? AbortSignal.any([config.signal, authority.signal]) : authority.signal;
      const deadline = setTimeout(() => authority.abort(new Error('Shared response runtime allowance expired')), remaining);
      let heartbeat = Promise.resolve();
      const timer = setInterval(() => { heartbeat = heartbeat.then(() => config.api.authorize(id, config.workerId)).catch(() => { authority.abort(new Error('Shared response authority was revoked')); }); }, config.heartbeatMs ?? 5000);
      try {
        await config.api.authorize(id, config.workerId); signal.throwIfAborted();
        if (Date.now() >= Date.parse(dispatched.executionDeadlineAt)) throw new Error('Shared response deadline expired before invocation');
        const runtime = dispatched.subscription ? config.subscriptionWorker!.runtimes({ binding: dispatched.subscription, deadlineAt: dispatched.executionDeadlineAt, authorize: async () => {
          signal.throwIfAborted();
          await config.api.authorize(id, config.workerId);
          signal.throwIfAborted();
        } }).participation : config.runtime!;
        result = ParticipationResultSchema.parse(await runtime.respond({ context: dispatched.context, contextDigest: dispatched.contextDigest }, signal));
        signal.throwIfAborted();
        await config.journal.confirm(key, { ...binding(dispatched), result });
      } catch {
        clearInterval(timer); await heartbeat;
        await config.api.stopped(id, config.workerId, 'provider-failed'); return;
      } finally { clearTimeout(deadline); clearInterval(timer); await heartbeat; }
    }
    config.signal?.throwIfAborted();
    if (dispatched.subscription && result.runtime !== subscriptionRuntimeName(dispatched.subscription.model)) throw new Error('The shared response came from a different subscription model.');
    if (dispatched.documentProvider && result.runtime !== `${dispatched.documentProvider.provider}:${dispatched.documentProvider.model}`) throw new Error('The shared response came from a different model');
    await config.api.authorize(id, config.workerId);
    await config.api.publish(id, config.workerId, dispatched.contextDigest, result);
  }
  return {
    get activeCount() { return active.size; },
    execute(id: string): Promise<void> {
      const prior = active.get(id); if (prior) return prior;
      if (active.size) return Promise.reject(new Error('Shared response runner is at capacity'));
      const pending = perform(id).finally(() => active.delete(id)); active.set(id, pending); return pending;
    },
  };
}

export async function runParticipationLoop(config: { api: ParticipationApi; executor: ReturnType<typeof createParticipationExecutor>; workerId: string; signal: AbortSignal; available: () => boolean; onError: (error: unknown) => void; pollMs?: number }) {
  while (!config.signal.aborted) {
    try {
      if (config.available()) for (const job of await config.api.poll(config.workerId, config.signal)) {
        if (config.signal.aborted || !config.available()) break;
        try { await config.executor.execute(job.id); } catch (error) { if (!config.signal.aborted) config.onError(error); }
      }
    } catch (error) { if (!config.signal.aborted) config.onError(error); }
    if (config.signal.aborted) break;
    await new Promise<void>(resolve => { const finish = () => { clearTimeout(timer); config.signal.removeEventListener('abort', finish); resolve(); }; const timer = setTimeout(finish, config.pollMs ?? 2000); config.signal.addEventListener('abort', finish, { once: true }); });
  }
}
