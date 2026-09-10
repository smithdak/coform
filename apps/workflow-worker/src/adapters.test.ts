import { describe, expect, it, vi } from 'vitest';
import { WorkflowExecutionAlreadyStartedError, WorkflowIdConflictPolicy, WorkflowIdReusePolicy, type Client, type Connection } from '@temporalio/client';
import { createDispatcherApi, DispatcherServiceError } from './api.js';
import { createDispatcherTemporal } from './temporal.js';
import { boundedOperation, type DispatchOperation, type WorkflowAdmission } from './coordinator.js';
import type { DispatcherBinding } from '@coform/contracts';

const binding: DispatcherBinding = { schemaVersion: 1, consumerId: 'consumer/encoded', installationId: 'isolated-draft', logicalTemporalTargetId: 'logical-target', namespace: 'draft-namespace', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
const operation = (): DispatchOperation => ({ signal: new AbortController().signal, deadline: Date.now() + 10_000 });
const admission: WorkflowAdmission = { kind: 'start', workflowId: 'prepare:work:3', request: { workItemId: 'work', expectedRevision: 3 }, reusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY', conflictPolicy: 'FAIL' };

describe('dispatcher adapters with fake transport only', () => {
  it('classifies only explicit raw NOT_FOUND as missing and rejects unauthorized, proxy and malformed replies', async () => {
    const request = vi.fn<typeof fetch>();
    const api = await createDispatcherApi({ url: 'http://127.0.0.1:1', token: 'explicit-synthetic-fixture-credential', binding, request });
    request.mockResolvedValueOnce(Response.json({ error: { code: 'NOT_FOUND', message: 'No work' } }, { status: 404 }));
    expect(await api.readWork('work/encoded', operation())).toBeUndefined();
    expect(request.mock.calls[0]?.[0]).toBe('http://127.0.0.1:1/api/internal/work-items/work%2Fencoded');
    for (const response of [new Response('proxy missing', { status: 404 }), Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 }), Response.json({ work: { id: 'incomplete' } })]) {
      request.mockResolvedValueOnce(response); await expect(api.readWork('work', operation())).rejects.toThrow();
    }
    expect(request.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
  });

  it('sends exact cursor/generation text to the service and never accepts caller cursor destinations or retry timestamps', async () => {
    const request = vi.fn<typeof fetch>(async () => new Response('service unavailable', { status: 503 }));
    const api = await createDispatcherApi({ url: 'http://127.0.0.1:1', token: 'explicit-synthetic-fixture-credential', binding, request });
    await expect(api.ingest('9007199254740993', operation())).rejects.toBeInstanceOf(DispatcherServiceError);
    await expect(api.observe('work/encoded', '9007199254740995', operation())).rejects.toBeInstanceOf(DispatcherServiceError);
    expect(request.mock.calls[0]?.[0]).toBe('http://127.0.0.1:1/api/internal/dispatchers/consumer%2Fencoded/ingest');
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ bindingDigest: expect.stringMatching(/^[a-f0-9]{64}$/), expectedCursor: '9007199254740993' });
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({ bindingDigest: expect.any(String), expectedEventSequence: '9007199254740995' });
    const before = request.mock.calls.length;
    await expect(api.ingest('09007199254740993', operation())).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(before);
  });

  it('propagates cancellation to the actual fetch signal and does not begin an already expired operation', async () => {
    let observedSignal: AbortSignal | null | undefined;
    const request = vi.fn<typeof fetch>(async (_url, init) => { observedSignal = init?.signal; return new Promise(() => undefined); });
    const api = await createDispatcherApi({ url: 'http://127.0.0.1:1', token: 'explicit-synthetic-fixture-credential', binding, request });
    const abort = new AbortController();
    const outcome = boundedOperation(abort.signal, (context) => api.state(context)).catch((error: unknown) => error);
    abort.abort(); expect(await outcome).toBeInstanceOf(DOMException); expect(observedSignal?.aborted).toBe(true);
    await expect(api.state({ ...operation(), deadline: Date.now() - 1 })).rejects.toThrow('deadline elapsed');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('uses the installed SDK deadline and cancellation contexts, stable identity and typed conflict only', async () => {
    const start = vi.fn(async () => ({}));
    const deadlines: (Date | number)[] = [], signals: AbortSignal[] = [];
    const connection = {
      async withDeadline<T>(deadline: Date | number, fn: () => Promise<T>) { deadlines.push(deadline); return fn(); },
      async withAbortSignal<T>(signal: AbortSignal, fn: () => Promise<T>) { signals.push(signal); return fn(); },
    } as unknown as Connection;
    const client = { options: { namespace: binding.namespace }, connection, workflow: { start } } as unknown as Client;
    const temporal = createDispatcherTemporal({ binding, client, connection });
    const context = operation(); expect(await temporal.start(admission, context)).toBe('started');
    expect(deadlines).toEqual([context.deadline]); expect(signals).toEqual([context.signal]);
    expect(start).toHaveBeenCalledWith('prepareDeliverable', { taskQueue: 'coform-delivery-v1', workflowId: 'prepare:work:3', args: [{ workItemId: 'work', expectedRevision: 3 }], workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY, workflowIdConflictPolicy: WorkflowIdConflictPolicy.FAIL });
    start.mockRejectedValueOnce(new WorkflowExecutionAlreadyStartedError('typed duplicate', 'prepare:work:3', 'prepareDeliverable'));
    expect(await temporal.start(admission, operation())).toBe('already-started');
    start.mockRejectedValueOnce(Object.assign(new Error('same name is not SDK proof'), { name: 'WorkflowExecutionAlreadyStartedError' }));
    await expect(temporal.start(admission, operation())).rejects.toThrow('not SDK proof');
    expect(() => createDispatcherTemporal({ binding: { ...binding, namespace: 'another-target' }, client, connection })).toThrow('configured namespace');
  });
});
