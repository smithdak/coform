import type { SubscriptionWorker } from '@coform/subscription-worker';
import { assertRunnerSubscription } from './subscription.js';
import { SubscriptionExecutionBindingSchema, subscriptionRuntimeName } from '@coform/contracts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { preparationSchema, SuggestionRuntimeResultSchema, DeliverableReviewRuntimeResultSchema, readReviewResult, type DeliverableReviewRuntime, type DeliverableReviewRuntimeResult, type PreparationResult, type PreparationRuntime, type DocumentSuggestionRuntime, type SuggestionRuntimeResult } from '@coform/runtime-api';
import { ActorRefSchema, ScopeSchema, DocumentProviderBindingSchema, DocumentTaskSchema, DocumentProfileSchema, PrerequisiteAcceptanceBindingRefSchema, samePrerequisiteBinding, disciplineMediaType, parseDisciplineDeliverable, type DocumentProviderConfiguration } from '@coform/contracts';
import { assertRunnerDocumentProvider } from './document-provider.js';
import type { RunJournal } from './journal.js';
import { reviewExecutionInput, reviewInvocationBinding, reviewJournalResult, readReviewJournalResult, assertReviewCurrent, type ReviewExecutionInput } from './review-binding.js';
import { suggestionExecutionInput, suggestionInvocationBinding, suggestionJournalResult, readSuggestionJournalResult, type SuggestionExecutionInput } from './suggestion-binding.js';

const runSchema = z.object({
  subscription: SubscriptionExecutionBindingSchema.optional(), documentProvider: DocumentProviderBindingSchema.optional(), scope: ScopeSchema.optional(), actor: ActorRefSchema.optional(),
  id: z.string(), status: z.string(), fencingGeneration: z.number().int().positive(),
  contextBundleId: z.string().optional(), contextBundleDigest: z.string().optional(),
  budgetReservationId: z.string().optional(), workerId: z.string().optional(), executionDeadlineAt: z.iso.datetime().optional(),
  attemptId: z.string().optional(), documentTask: DocumentTaskSchema.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
}).passthrough();
export const preparationStateSchema = z.object({
  run: runSchema, work: z.object({ id: z.string(), title: z.string(), objective: z.string(), documentProfile: DocumentProfileSchema.optional() }), bundle: z.unknown().optional(), target: z.unknown().optional(), review: z.unknown().optional(),
});
export type PreparationState = z.infer<typeof preparationStateSchema>;
export interface PreparationApi {
  current(id: string): Promise<PreparationState>;
  dispatch(id: string, body: { fencingGeneration: number; workerId: string }, key: string): Promise<{ run: z.infer<typeof runSchema> }>;
  checkpoint(id: string, body: unknown, key: string): Promise<void>;
}
export class PreparationApiError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'PreparationApiError'; }
}
export function createPreparationApi(config: { url: string; token: string }): PreparationApi {
  async function request(path: string, body?: unknown, key?: string): Promise<unknown> {
    const response = await fetch(`${config.url}/api/internal/runs/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const failure = z.object({ error: z.object({ code: z.string(), message: z.string() }) }).safeParse(await response.json().catch(() => ({})));
      throw new PreparationApiError(failure.success ? failure.data.error.code : 'AUTHORITY_REJECTED', failure.success ? failure.data.error.message : `Execution authority rejected (${response.status})`);
    }
    return response.json();
  }
  return {
    async current(id) { return preparationStateSchema.parse(await request(encodeURIComponent(id))); },
    async dispatch(id, body, key) { return z.object({ run: runSchema }).parse(await request(`${encodeURIComponent(id)}/dispatch`, body, key)); },
    async checkpoint(id, body, key) { await request(`${encodeURIComponent(id)}/checkpoint`, body, key); },
  };
}

/** Dispatch is issued once by the API. Local journals never grant a new invocation. */
export function createPreparationExecutor(config: {
  api: PreparationApi; journal: Pick<RunJournal, 'claim' | 'confirm'>; runtime?: PreparationRuntime; suggestionRuntime?: DocumentSuggestionRuntime; reviewRuntime?: DeliverableReviewRuntime;
  workerId: string; signal?: AbortSignal;
  documentProvider?: DocumentProviderConfiguration;
  subscriptionWorker?: SubscriptionWorker;
}) {
  const active = new Map<string, Promise<{ status: string }>>();
  async function perform(input: { id: string; fencingGeneration: number }): Promise<{ status: string }> {
    const runKey = `${input.id}:${input.fencingGeneration}`;
    const base = { fencingGeneration: input.fencingGeneration, workerId: config.workerId };
    const checkpoint = (status: 'blocked' | 'running', summary: string, key: string, executionStopped = false) => config.api.checkpoint(input.id, { ...base, status, summary, ...(executionStopped ? { executionStopped: true } : {}) }, `${key}:${runKey}`);
    const current = await config.api.current(input.id);
    const prerequisiteId = current.run.prerequisiteBinding?.id;
    const prerequisiteDigest = current.run.prerequisiteBinding?.digest;
    if (current.run.id !== input.id || current.run.fencingGeneration !== input.fencingGeneration) return { status: 'cancelled' };
    if (current.run.status !== 'running') return { status: current.run.status };
    // Another process may still be running. Its fixed deadline and API reconciler own cleanup.
    if (current.run.workerId && current.run.workerId !== config.workerId) return { status: 'blocked' };
    const isSuggestion = current.run.documentTask?.kind === 'suggest-document';
    const isReview = current.run.documentTask?.kind === 'review-deliverable';
    const assertProvider = (run: PreparationState['run']) => {
      if (run.subscription) {
        if (run.documentProvider) throw new Error('A subscription execution cannot use API-key provider authority.');
        assertRunnerSubscription(config.subscriptionWorker, run.subscription, run.scope, run.actor, isSuggestion ? 'suggestion' : 'document');
      } else assertRunnerDocumentProvider(config.documentProvider, run.documentProvider, run.scope, run.actor);
    };
    assertProvider(current.run);
    if (current.run.subscription ? !config.subscriptionWorker : isSuggestion ? !config.suggestionRuntime : isReview ? !config.reviewRuntime : !config.runtime) {
      await checkpoint('blocked', isSuggestion ? 'Model execution is not configured. Ask the administrator to check the selected document provider configuration and runner credential, then make a new authorized suggestion request.' : 'Model execution is not configured. Ask the administrator to check the selected document provider configuration and runner credential, then create an explicit retry.', 'blocked');
      return { status: 'blocked' };
    }
    const preparation = isSuggestion || isReview ? undefined : preparationSchema.safeParse({ title: current.work.title, objective: current.work.objective, contextBundle: current.bundle });
    let review: ReviewExecutionInput | undefined;
    if (isReview) {
      try { review = reviewExecutionInput(current); }
      catch {
        await checkpoint('blocked', 'The review assignment, candidate, conditions or execution context no longer agree. Make a fresh authorized review request.', 'review-context-failed');
        return { status: 'blocked' };
      }
    }
    let suggestion: SuggestionExecutionInput | undefined;
    if (isSuggestion) {
      try { suggestion = suggestionExecutionInput(current); }
      catch {
        await checkpoint('blocked', 'The captured selection or execution context is missing, inconsistent, or exceeds its allowance. Make a fresh authorized request.', 'suggestion-context-failed');
        return { status: 'blocked' };
      }
    }
    if (!isSuggestion && !isReview && (!preparation?.success || preparation.data.contextBundle.documentProfile !== current.work.documentProfile || preparation.data.contextBundle.runId !== input.id || preparation.data.contextBundle.workItemId !== current.work.id || preparation.data.contextBundle.id !== current.run.contextBundleId || preparation.data.contextBundle.digest !== current.run.contextBundleDigest || !samePrerequisiteBinding(preparation.data.contextBundle.prerequisiteBinding, current.run.prerequisiteBinding))) {
      await checkpoint('blocked', 'The recorded execution context is missing or inconsistent. Reconcile the accepted sources before explicitly retrying.', 'context-failed');
      return { status: 'blocked' };
    }
    config.signal?.throwIfAborted();
    const freshDispatch = !current.run.workerId;
    let dispatched = current.run;
    if (freshDispatch) {
      try { dispatched = (await config.api.dispatch(input.id, base, `dispatch:${runKey}:${config.workerId}`)).run; }
      catch (error) {
        if (!(error instanceof PreparationApiError) || error.code !== 'BUDGET_EXHAUSTED' && !(isSuggestion && error.code === 'STALE_ANCHOR')) throw error;
        await checkpoint('blocked', error.message.slice(0, 20_000), error.code === 'STALE_ANCHOR' ? 'selection-blocked' : 'budget-blocked');
        return { status: 'blocked' };
      }
    }
    if (dispatched.id !== input.id || dispatched.status !== 'running' || dispatched.fencingGeneration !== input.fencingGeneration || dispatched.workerId !== config.workerId || !dispatched.budgetReservationId || !dispatched.executionDeadlineAt) throw new Error('The dispatch did not provide this process a bounded execution reservation');
    if (dispatched.prerequisiteBinding?.id !== prerequisiteId || dispatched.prerequisiteBinding?.digest !== prerequisiteDigest) throw new Error('The dispatch changed the admitted prerequisite acceptance proof');
    assertProvider(dispatched);
    if (JSON.stringify(dispatched.subscription) !== JSON.stringify(current.run.subscription)) throw new Error('The dispatch changed its subscription consent.');
    if (JSON.stringify(dispatched.documentProvider) !== JSON.stringify(current.run.documentProvider)) throw new Error('The dispatch changed the admitted provider identity');
    const reviewBinding = review ? reviewInvocationBinding(review, dispatched, config.workerId) : undefined;
    const suggestionBinding = suggestion ? suggestionInvocationBinding(suggestion, dispatched, config.workerId) : undefined;
    const remainingMs = Math.min(120_000, Date.parse(dispatched.executionDeadlineAt) - Date.now());
    if (remainingMs <= 0) throw new Error('The fixed execution deadline expired before invocation');
    const receipt = await config.journal.claim(runKey);
    if (receipt === 'dispatched' || (receipt === 'new' && !freshDispatch)) {
      await checkpoint('blocked', 'A previous model invocation has an uncertain outcome. Reconcile provider usage before explicitly retrying.', 'uncertain');
      return { status: 'blocked' };
    }
    let result: { kind: 'prepare'; value: PreparationResult } | { kind: 'suggest'; value: SuggestionRuntimeResult } | { kind: 'review'; value: DeliverableReviewRuntimeResult };
    if (typeof receipt === 'object') {
      if (review && reviewBinding) {
        try { result = { kind: 'review', value: readReviewJournalResult(review, reviewBinding, receipt.result) }; }
        catch {
          await checkpoint('blocked', 'The retained review does not match its exact assignment, candidate, conditions or execution. Reconcile the retained result before retrying.', 'review-journal-failed');
          return { status: 'blocked' };
        }
      } else if (suggestionBinding) {
        try { result = { kind: 'suggest', value: readSuggestionJournalResult(suggestionBinding, receipt.result) }; }
        catch {
          await checkpoint('blocked', 'The saved suggestion does not match this execution, selection, or context. Reconcile the retained result before explicitly retrying.', 'suggestion-journal-failed');
          return { status: 'blocked' };
        }
      } else result = { kind: 'prepare', value: z.object({ title: z.string(), body: z.string(), mediaType: z.enum(['text/markdown', disciplineMediaType]).optional(), runtime: z.string(), usage: z.object({ inputTokens: z.number().optional(), outputTokens: z.number().optional(), costMinor: z.null() }) }).parse(receipt.result) };
    } else {
      const authority = new AbortController();
      const executionSignal = config.signal ? AbortSignal.any([authority.signal, config.signal]) : authority.signal;
      // Renewals only keep authority current. They cannot extend the fixed reservation deadline.
      const invocationMs = Math.max(0, Math.min(remainingMs, Date.parse(dispatched.executionDeadlineAt) - Date.now()));
      if (invocationMs <= 0) {
        await checkpoint('blocked', 'The fixed execution deadline expired before the provider invocation could begin.', 'deadline-before-invocation');
        return { status: 'blocked' };
      }
      const deadline = setTimeout(() => authority.abort(new Error('Execution runtime allowance expired')), invocationMs);
      let heartbeat = Promise.resolve();
      const timer = setInterval(() => {
        heartbeat = heartbeat.then(() => checkpoint('running', isReview ? 'Reviewing the exact candidate and selected conditions within the reserved allowance.' : isSuggestion ? 'Preparing a suggestion for the captured selection within its reserved allowance.' : 'Preparing the assigned document within its reserved allowance.', `heartbeat:${randomUUID()}`)).catch(() => { authority.abort(new Error('Execution authority renewal failed')); });
      }, 20_000);
      try {
        executionSignal.throwIfAborted();
        if (Date.now() >= Date.parse(dispatched.executionDeadlineAt)) throw new Error('The execution deadline expired before invocation');
        const subscriptionRuntimes = dispatched.subscription ? config.subscriptionWorker!.runtimes({ binding: dispatched.subscription, deadlineAt: dispatched.executionDeadlineAt, authorize: async () => {
          executionSignal.throwIfAborted();
          const latestState = await config.api.current(input.id);
          if (review && reviewBinding) assertReviewCurrent(latestState, review, reviewBinding, config.workerId);
          const latest = latestState.run;
          if (latest.id !== dispatched.id || latest.status !== 'running' || latest.workerId !== config.workerId || latest.fencingGeneration !== dispatched.fencingGeneration || latest.executionDeadlineAt !== dispatched.executionDeadlineAt || JSON.stringify(latest.subscription) !== JSON.stringify(dispatched.subscription)) throw new Error('The subscription execution authority changed.');
          assertProvider(latest);
          executionSignal.throwIfAborted();
        } }) : undefined;
        const reviewRuntime = dispatched.subscription ? subscriptionRuntimes?.review : config.reviewRuntime;
        const suggestionRuntime = subscriptionRuntimes?.suggestion ?? config.suggestionRuntime;
        const runtime = subscriptionRuntimes?.preparation ?? config.runtime;
        if (review && reviewBinding && reviewRuntime) {
          const value = DeliverableReviewRuntimeResultSchema.parse(await reviewRuntime.review(review.input, executionSignal));
          const { runtime: _runtime, usage: _usage, ...findings } = value;
          readReviewResult(review.input, findings);
          result = { kind: 'review', value };
          await config.journal.confirm(runKey, reviewJournalResult(reviewBinding, value));
        } else if (suggestion && suggestionBinding && suggestionRuntime) {
          const value = SuggestionRuntimeResultSchema.parse(await suggestionRuntime.suggest(suggestion.input, executionSignal));
          result = { kind: 'suggest', value };
          await config.journal.confirm(runKey, suggestionJournalResult(suggestionBinding, value));
        } else if (preparation?.success && runtime) {
          const value = await runtime.prepare(preparation.data, executionSignal);
          result = { kind: 'prepare', value };
          await config.journal.confirm(runKey, value);
        } else throw new Error('No matching document runtime is available.');
        executionSignal.throwIfAborted();
      } catch {
        clearInterval(timer); await heartbeat;
        // Awaiting the runtime proves this local invocation settled. It does not
        // prove remote provider cancellation or supply a monetary observation.
        await checkpoint('blocked', 'The provider invocation did not complete with publishable authority. Its charge may be unknown; review the execution before retrying.', 'provider-failed', true);
        return { status: 'blocked' };
      } finally { clearTimeout(deadline); clearInterval(timer); await heartbeat; }
    }
    config.signal?.throwIfAborted();
    if (dispatched.subscription && result.value.runtime !== subscriptionRuntimeName(dispatched.subscription.model)) throw new Error('The result came from a different subscription model.');
    if (dispatched.documentProvider && result.value.runtime !== `${dispatched.documentProvider.provider}:${dispatched.documentProvider.model}`) throw new Error('The provider result differs from its admitted model');
    if (result.kind === 'prepare' && preparation?.success) {
      try {
        const profile = preparation.data.contextBundle.documentProfile;
        if (profile) {
          if (result.value.mediaType !== disciplineMediaType) throw new Error('The discipline result has the wrong format.');
          parseDisciplineDeliverable(result.value.body, profile, preparation.data.contextBundle.sources);
        } else if (result.value.mediaType && result.value.mediaType !== 'text/markdown') throw new Error('Unexpected document format.');
      } catch {
        await checkpoint('blocked', 'The retained deliverable does not match its discipline profile or captured source versions. Independent review is still required after a fresh authorized attempt.', 'discipline-result-failed', true);
        return { status: 'blocked' };
      }
    }
    if (result.kind === 'review') {
      if (!review || !reviewBinding) throw new Error('The review result has no captured execution binding.');
      assertReviewCurrent(await config.api.current(input.id), review, reviewBinding, config.workerId);
      config.signal?.throwIfAborted();
      const { runtime, usage, ...findings } = result.value;
      const reviewed = readReviewResult(review.input, findings);
      await config.api.checkpoint(input.id, { ...base, status: 'verifying', summary: 'Agent review completed against the exact candidate and selected conditions. The application must validate its findings and review policy.',
        review: { assignmentDigest: reviewBinding.assignmentDigest, contextBundleDigest: reviewBinding.contextBundleDigest, result: reviewed }, runtime, usage }, `result:${runKey}`);
    } else if (result.kind === 'suggest') {
      if (!suggestionBinding || !suggestion) throw new Error('The suggestion result has no captured execution binding.');
      if (result.value.replacement === suggestion.target.anchor.expectedText) {
        await config.api.checkpoint(input.id, { ...base, status: 'blocked', executionStopped: true,
          summary: 'The agent returned the selected text unchanged. No proposal was created. Review the instruction and make a fresh request if a change is still needed.',
          runtime: result.value.runtime, usage: result.value.usage }, `no-change:${runKey}`);
        return { status: 'blocked' };
      }
      await config.api.checkpoint(input.id, { ...base, status: 'verifying', summary: 'Suggestion prepared. A human must review it before the draft changes.', suggestion: { replacement: result.value.replacement, reason: result.value.reason, targetDigest: suggestionBinding.targetDigest, contextBundleDigest: suggestionBinding.contextBundleDigest }, runtime: result.value.runtime, usage: result.value.usage }, `result:${runKey}`);
    } else await config.api.checkpoint(input.id, { ...base, status: 'verifying', summary: 'Draft prepared. Independent review and stakeholder acceptance are required.', artifact: { title: result.value.title, body: result.value.body, ...(result.value.mediaType ? { mediaType: result.value.mediaType } : {}) }, runtime: result.value.runtime, usage: result.value.usage }, `result:${runKey}`);
    return { status: 'verifying' };
  }
  return {
    get activeCount() { return active.size; },
    has(input: { id: string; fencingGeneration: number }) { return active.has(`${input.id}:${input.fencingGeneration}`); },
    execute(input: { id: string; fencingGeneration: number }): Promise<{ status: string }> {
      const key = `${input.id}:${input.fencingGeneration}`;
      const existing = active.get(key);
      if (existing) return existing;
      if (active.size >= 1) return Promise.reject(new Error('Runner execution capacity exhausted'));
      const pending = perform(input).finally(() => active.delete(key));
      active.set(key, pending);
      return pending;
    },
  };
}
