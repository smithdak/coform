// Injected coordination only; importing this module starts no services.
import {
  DispatcherBindingSchema, DispatcherIngestResponseSchema, DispatcherObserveResponseSchema,
  DispatcherPollResponseSchema, DispatcherStateResponseSchema, dispatcherBindingDigest,
  type DispatcherBinding, type DispatcherIngestResponse, type DispatcherObserveResponse,
  type DispatcherPollResponse, type DispatcherStateResponse,
} from '@coform/contracts';
import { assertDispatcherBinding, classifyDispatchWork, DispatcherInvariantError,
  type DispatchWorkClassification } from '@coform/domain';

export const DISPATCH_IO_TIMEOUT_MS = 10_000;
export const DISPATCH_CONCURRENCY = 4;
export interface DispatchOperation { signal: AbortSignal; deadline: number }
export type WorkflowAdmission = Extract<DispatchWorkClassification, { kind: 'start' }>;
export interface DispatcherApi {
  state(operation: DispatchOperation): Promise<DispatcherStateResponse>;
  ingest(expectedCursor: string, operation: DispatchOperation): Promise<DispatcherIngestResponse>;
  poll(operation: DispatchOperation): Promise<DispatcherPollResponse>;
  readWork(workItemId: string, operation: DispatchOperation): Promise<unknown | undefined>;
  observe(workItemId: string, expectedEventSequence: string, operation: DispatchOperation): Promise<DispatcherObserveResponse>;
  reconcile(operation: DispatchOperation): Promise<void>;
}
export interface DispatcherTemporal {
  start(admission: WorkflowAdmission, operation: DispatchOperation): Promise<'started' | 'already-started'>;
}
export interface DispatchFailure {
  phase: 'ingest' | 'poll' | 'work' | 'reconcile';
  error: string;
  workItemId?: string;
}

/** Deadline aborts real I/O; the race also bounds an incorrectly injected port. */
export async function boundedOperation<T>(signal: AbortSignal, action: (operation: DispatchOperation) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const deadline = Date.now() + DISPATCH_IO_TIMEOUT_MS;
  const combined = AbortSignal.any([signal, controller.signal]);
  const timer = setTimeout(() => controller.abort(new DOMException('Dispatcher operation deadline exceeded.', 'TimeoutError')), DISPATCH_IO_TIMEOUT_MS);
  let abort!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(combined.reason);
    combined.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([action({ signal: combined, deadline }), cancelled]); }
  finally { clearTimeout(timer); combined.removeEventListener('abort', abort); }
}

async function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, { once: true });
  });
}

export async function createDispatcher({ binding: input, api, temporal, onError = () => undefined }: {
  binding: DispatcherBinding;
  api: DispatcherApi;
  temporal: DispatcherTemporal;
  onError?: (failure: DispatchFailure) => void;
}) {
  const binding = DispatcherBindingSchema.parse(input);
  const digest = await dispatcherBindingDigest(binding);
  function identity(response: { consumerId: string; bindingDigest: string }) {
    if (response.consumerId !== binding.consumerId || response.bindingDigest !== digest) {
      throw new DispatcherInvariantError('DISPATCHER_BINDING_MISMATCH', 'Dispatcher response identity differs from this configured consumer.');
    }
  }
  async function current(signal: AbortSignal) {
    const result = DispatcherStateResponseSchema.parse(await boundedOperation(signal, (operation) => api.state(operation)));
    await assertDispatcherBinding(binding, result.consumer, digest);
    return result.consumer;
  }
  function report(phase: DispatchFailure['phase'], error: unknown, workItemId?: string) {
    // No response body, token, source content, or arbitrary Error.message enters logs.
    const failure: DispatchFailure = { phase, error: error instanceof Error ? error.name : 'UnknownError', ...(workItemId ? { workItemId } : {}) };
    try { onError(failure); } catch { /* A failed logger cannot abandon the batch. */ }
  }
  async function ingestOnce(signal: AbortSignal): Promise<void> {
    // No in-memory cursor. A lost committed response or CAS conflict is recovered
    // by the next fresh GET, preserving exact decimal text throughout.
    const consumer = await current(signal);
    const result = DispatcherIngestResponseSchema.parse(await boundedOperation(signal, (operation) => api.ingest(consumer.cursor, operation)));
    identity(result);
    if (result.previousCursor !== consumer.cursor) throw new DispatcherInvariantError('DISPATCHER_INTEGRITY', 'Ingestion response did not bind the requested cursor.');
  }
  async function pollOnce(signal: AbortSignal): Promise<void> {
    await current(signal);
    const result = DispatcherPollResponseSchema.parse(await boundedOperation(signal, (operation) => api.poll(operation)));
    identity(result);
    // API selection already persisted the fixed ten-second rotation for <=25
    // identities. No local nudge, lease, retry timestamp, or successful-start ACK.
    let next = 0;
    async function consume() {
      while (!signal.aborted) {
        const pending = result.pending[next++];
        if (!pending) return;
        try {
          const work = await boundedOperation(signal, (operation) => api.readWork(pending.workItemId, operation));
          const classification = classifyDispatchWork(pending, work);
          if (classification.kind === 'start') {
            await boundedOperation(signal, (operation) => temporal.start(classification, operation));
            // Start/conflict is not application admission. Never observe/remove
            // here: a later due poll sees actual current metadata independently.
            continue;
          }
          const observation = DispatcherObserveResponseSchema.parse(await boundedOperation(signal, (operation) => api.observe(pending.workItemId, pending.newestEventSequence, operation)));
          identity(observation);
          if (observation.workItemId !== pending.workItemId || observation.expectedEventSequence !== pending.newestEventSequence) {
            throw new DispatcherInvariantError('DISPATCHER_INTEGRITY', 'Observation response differs from its exact pending generation.');
          }
        } catch (error) {
          if (!signal.aborted) report('work', error, pending.workItemId);
        }
      }
    }
    // The pool changes only consideration throughput. Pending rotation and
    // all execution/budget authority remain in the API's existing transactions.
    await Promise.all(Array.from({ length: Math.min(DISPATCH_CONCURRENCY, result.pending.length) }, consume));
  }
  async function reconcileOnce(signal: AbortSignal): Promise<void> {
    await current(signal);
    await boundedOperation(signal, (operation) => api.reconcile(operation));
  }
  async function loop(phase: 'ingest' | 'poll' | 'reconcile', interval: number, action: (signal: AbortSignal) => Promise<void>, signal: AbortSignal) {
    while (!signal.aborted) {
      try { await action(signal); }
      catch (error) { if (!signal.aborted) report(phase, error); }
      await pause(interval, signal);
    }
  }
  return {
    ingestOnce, pollOnce, reconcileOnce,
    async run(signal: AbortSignal) {
      // Independent loops, not one try block or a shared completion barrier.
      await Promise.all([
        loop('ingest', 1_000, ingestOnce, signal),
        loop('poll', 1_000, pollOnce, signal),
        loop('reconcile', 10_000, reconcileOnce, signal),
      ]);
    },
  };
}
