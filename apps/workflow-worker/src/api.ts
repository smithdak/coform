// Fetch is injected; constructing this adapter makes no requests.
import { z } from 'zod';
import { WorkItemSchema } from '@coform/contracts';
import {
  DispatcherBindingSchema, DispatcherIngestRequestSchema, DispatcherIngestResponseSchema,
  DispatcherObserveRequestSchema, DispatcherObserveResponseSchema, DispatcherPollRequestSchema,
  DispatcherPollResponseSchema, DispatcherStateResponseSchema, dispatcherBindingDigest,
  type DispatcherBinding,
} from '@coform/contracts';
import type { DispatchOperation, DispatcherApi } from './coordinator.js';

export class DispatcherServiceError extends Error {
  constructor(readonly status: number, readonly code: string | undefined) {
    super(`Dispatcher service request failed (${status}).`); this.name = 'DispatcherServiceError';
  }
}
const ErrorSchema = z.object({ error: z.object({ code: z.string() }) });
const WorkResponseSchema = z.strictObject({ work: WorkItemSchema });

export async function createDispatcherApi({ url, token, binding: input, request = fetch }: {
  url: string; token: string; binding: DispatcherBinding; request?: typeof fetch;
}): Promise<DispatcherApi> {
  const base = new URL(url);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error('Dispatcher API requires a configured HTTP origin.');
  if (!token) throw new Error('Dispatcher API service credential is required.');
  const binding = DispatcherBindingSchema.parse(input), bindingDigest = await dispatcherBindingDigest(binding);
  const path = `/api/internal/dispatchers/${encodeURIComponent(binding.consumerId)}`;
  async function command(endpoint: string, operation: DispatchOperation, body?: unknown, idempotencyKey?: string): Promise<unknown> {
    operation.signal.throwIfAborted();
    const remaining = operation.deadline - Date.now();
    if (remaining <= 0) throw new DOMException('Dispatcher request deadline elapsed.', 'TimeoutError');
    const response = await request(`${base.origin}${endpoint}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.any([operation.signal, AbortSignal.timeout(remaining)]),
    });
    if (!response.ok) {
      const error = ErrorSchema.safeParse(await response.json().catch(() => undefined));
      throw new DispatcherServiceError(response.status, error.success ? error.data.error.code : undefined);
    }
    return response.json();
  }
  return {
    async state(operation) { return DispatcherStateResponseSchema.parse(await command(path, operation)); },
    async ingest(expectedCursor, operation) { return DispatcherIngestResponseSchema.parse(await command(`${path}/ingest`, operation, DispatcherIngestRequestSchema.parse({ bindingDigest, expectedCursor }))); },
    async poll(operation) { return DispatcherPollResponseSchema.parse(await command(`${path}/poll`, operation, DispatcherPollRequestSchema.parse({ bindingDigest }))); },
    async readWork(workItemId, operation) {
      try { return WorkResponseSchema.parse(await command(`/api/internal/work-items/${encodeURIComponent(workItemId)}`, operation)).work; }
      catch (error) {
        // Only the raw endpoint's explicit NOT_FOUND is absence. A proxy404,
        // denied source, malformed envelope or transport error retains intent.
        if (error instanceof DispatcherServiceError && error.status === 404 && error.code === 'NOT_FOUND') return undefined;
        throw error;
      }
    },
    async observe(workItemId, expectedEventSequence, operation) { return DispatcherObserveResponseSchema.parse(await command(`${path}/pending/${encodeURIComponent(workItemId)}/observe`, operation, DispatcherObserveRequestSchema.parse({ bindingDigest, expectedEventSequence }))); },
    async reconcile(operation) { await command('/api/internal/reconcile-runs', operation, {}, `reconcile:${crypto.randomUUID()}`); },
  };
}
