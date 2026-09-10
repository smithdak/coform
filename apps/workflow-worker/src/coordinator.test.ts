import { setTimeout as realSleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatcherBindingDigest, type DispatcherBinding, type PendingDispatch } from '@coform/contracts';
import { WorkItemSchema, type WorkItem } from '@coform/contracts';
import { createDispatcher, type DispatcherApi, type DispatcherTemporal, type DispatchFailure } from './coordinator.js';

export const binding: DispatcherBinding = { schemaVersion: 1, consumerId: 'document-dispatcher', installationId: 'isolated-draft', logicalTemporalTargetId: 'isolated-logical-target', namespace: 'draft-namespace', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
const time = '2026-09-09T22:00:00.000Z';
export const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
export function pending(id = 'work', sequence = '9007199254740993'): PendingDispatch {
  return { consumerId: binding.consumerId, workItemId: id, scope, newestEventSequence: sequence, lastConsideredAt: time, nextEligibleAt: '2026-09-09T22:00:10.000Z' };
}
export function work(id = 'work', updates: Partial<WorkItem> = {}): WorkItem {
  return WorkItemSchema.parse({ id, revision: 3, scope, title: 'Draft test work', objective: 'Only synthetic metadata, no provider invocation.', status: 'ready', customerAcceptance: 'pending', accountableOwner: { id: 'human', kind: 'human' }, assignee: { id: 'agent', kind: 'agent' }, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: 'policy-v1', createdAt: time, updatedAt: time, ...updates });
}
async function fixture(rows = [pending()]) {
  const digest = await dispatcherBindingDigest(binding);
  const consumer = { binding, bindingDigest: digest, cursor: '9007199254740993', createdAt: time, updatedAt: time };
  const api = {
    state: vi.fn<DispatcherApi['state']>(async () => ({ consumer: { ...consumer } })),
    ingest: vi.fn<DispatcherApi['ingest']>(async (expectedCursor) => ({ consumerId: binding.consumerId, bindingDigest: digest, previousCursor: expectedCursor, cursor: expectedCursor, scanned: 0, readyEvents: 0 })),
    poll: vi.fn<DispatcherApi['poll']>(async () => ({ consumerId: binding.consumerId, bindingDigest: digest, pending: rows })),
    readWork: vi.fn<DispatcherApi['readWork']>(async (id) => work(id)),
    observe: vi.fn<DispatcherApi['observe']>(async (workItemId, expectedEventSequence) => ({ consumerId: binding.consumerId, bindingDigest: digest, workItemId, expectedEventSequence, disposition: 'removed' })),
    reconcile: vi.fn<DispatcherApi['reconcile']>(async () => undefined),
  };
  const temporal = { start: vi.fn<DispatcherTemporal['start']>(async () => 'started') };
  const failures: DispatchFailure[] = [];
  const create = () => createDispatcher({ binding, api, temporal, onError: (error) => failures.push(error) });
  return { api, temporal, failures, consumer, digest, create, coordinator: await create(), signal: new AbortController().signal };
}
afterEach(() => vi.useRealTimers());
// WebCrypto digests use a real native task even while timer deadlines are fake.
async function until(predicate: () => boolean) {
  for (let index = 0; index < 100 && !predicate(); index++) await realSleep(1);
  expect(predicate()).toBe(true);
}

describe('durable dispatcher coordinator with injected ports only', () => {
  it('recovers a lost committed ingest response by rereading the exact durable bigint cursor after restart', async () => {
    const f = await fixture();
    f.api.ingest.mockImplementationOnce(async () => { f.consumer.cursor = '9007199254741001'; throw new Error('Synthetic committed response loss'); });
    await expect(f.coordinator.ingestOnce(f.signal)).rejects.toThrow('response loss');
    const restarted = await f.create(); await restarted.ingestOnce(f.signal);
    expect(f.api.ingest.mock.calls.map(([cursor]) => cursor)).toEqual(['9007199254740993', '9007199254741001']);
    expect(f.api.poll).not.toHaveBeenCalled(); expect(f.api.observe).not.toHaveBeenCalled();
  });

  it('retains pending after successful and ambiguous starts, then cleans only on a later authoritative non-runnable poll', async () => {
    const f = await fixture();
    await f.coordinator.pollOnce(f.signal);
    expect(f.api.observe).not.toHaveBeenCalled();
    f.temporal.start.mockRejectedValueOnce(new Error('Synthetic ambiguous start response'));
    await (await f.create()).pollOnce(f.signal);
    f.temporal.start.mockResolvedValueOnce('already-started');
    await (await f.create()).pollOnce(f.signal);
    expect(f.temporal.start.mock.calls.map(([admission]) => admission)).toEqual(Array.from({ length: 3 }, () => ({ kind: 'start', workflowId: 'prepare:work:3', request: { workItemId: 'work', expectedRevision: 3 }, reusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY', conflictPolicy: 'FAIL' })));
    expect(f.api.observe).not.toHaveBeenCalled(); expect(f.failures).toHaveLength(1);
    f.api.readWork.mockResolvedValue(work('work', { status: 'running', revision: 4 }));
    await f.coordinator.pollOnce(f.signal);
    expect(f.api.observe.mock.calls[0]?.slice(0, 2)).toEqual(['work', '9007199254740993']);
    expect(f.temporal.start).toHaveBeenCalledTimes(3);
  });

  it('retains identity, scope, parse and transport failures without abandoning a later valid work item', async () => {
    const dimensions = Object.keys(scope) as (keyof typeof scope)[];
    const ids = ['wrong-id', ...dimensions, 'malformed', 'denied', 'valid'];
    const f = await fixture(ids.map((id) => pending(id)));
    f.api.readWork.mockImplementation(async (id) => {
      if (id === 'wrong-id') return work('another-work');
      if (dimensions.includes(id as keyof typeof scope)) return work(id, { scope: { ...scope, [id]: 'another-scope' } });
      if (id === 'malformed') return { ...work(id), documentTask: { kind: 'unknown-mode' } };
      if (id === 'denied') throw new Error('Synthetic current-source denial');
      return work(id);
    });
    await f.coordinator.pollOnce(f.signal);
    expect(f.api.observe).not.toHaveBeenCalled();
    expect(f.temporal.start).toHaveBeenCalledTimes(1);
    expect(f.temporal.start.mock.calls[0]?.[0].workflowId).toBe('prepare:valid:3');
    expect(f.failures.map((failure) => failure.workItemId)).toEqual(ids.slice(0, -1));
    expect(JSON.stringify(f.failures)).not.toContain('Synthetic current-source denial');
  });

  it('requests exact-generation server observation for actual absence and preserves a superseding generation response', async () => {
    const f = await fixture(); f.api.readWork.mockResolvedValue(undefined);
    f.api.observe.mockImplementation(async (workItemId, expectedEventSequence) => ({ consumerId: binding.consumerId, bindingDigest: f.digest, workItemId, expectedEventSequence, disposition: 'superseded', currentEventSequence: '9007199254740995' }));
    await f.coordinator.pollOnce(f.signal);
    expect(f.api.observe.mock.calls[0]?.slice(0, 2)).toEqual(['work', '9007199254740993']);
    expect(f.temporal.start).not.toHaveBeenCalled(); expect(f.failures).toEqual([]);
  });

  it('denies configured target drift before ingesting or polling any work', async () => {
    const f = await fixture(); f.consumer.binding = { ...binding, namespace: 'foreign-target' };
    await expect(f.coordinator.ingestOnce(f.signal)).rejects.toThrow('identity must match');
    await expect(f.coordinator.pollOnce(f.signal)).rejects.toThrow('identity must match');
    expect(f.api.ingest).not.toHaveBeenCalled(); expect(f.api.poll).not.toHaveBeenCalled(); expect(f.api.readWork).not.toHaveBeenCalled();
  });

  it('rejects wrong response identity and batches beyond the server profile before reading work', async () => {
    const f = await fixture();
    f.api.poll.mockResolvedValueOnce({ consumerId: 'wrong-consumer', bindingDigest: f.digest, pending: [] });
    await expect(f.coordinator.pollOnce(f.signal)).rejects.toThrow('configured consumer');
    f.api.poll.mockResolvedValueOnce({ consumerId: binding.consumerId, bindingDigest: f.digest, pending: Array.from({ length: 26 }, (_, index) => pending(`work-${index}`)) });
    await expect(f.coordinator.pollOnce(f.signal)).rejects.toThrow();
    expect(f.api.readWork).not.toHaveBeenCalled(); expect(f.temporal.start).not.toHaveBeenCalled();
  });

  it('keeps ingestion and polling moving while reconciliation is held and cancels all phases promptly', async () => {
    vi.useFakeTimers(); const f = await fixture([]);
    let reconcileSignal: AbortSignal | undefined;
    f.api.reconcile.mockImplementation((operation) => { reconcileSignal = operation.signal; return new Promise(() => undefined); });
    const abort = new AbortController(); const running = f.coordinator.run(abort.signal);
    try {
      await until(() => f.api.ingest.mock.calls.length === 1 && f.api.poll.mock.calls.length === 1 && !!reconcileSignal);
      await vi.advanceTimersByTimeAsync(2_500);
      await until(() => f.api.ingest.mock.calls.length >= 2 && f.api.poll.mock.calls.length >= 2);
      expect(f.api.reconcile).toHaveBeenCalledTimes(1);
    } finally { abort.abort(); await running; }
    expect(reconcileSignal?.aborted).toBe(true); expect(f.failures).toEqual([]);
  });

  it('bounds one hung work read without losing the rest of the persisted poll batch', async () => {
    vi.useFakeTimers(); const f = await fixture([pending('hung'), pending('later')]);
    let hungSignal: AbortSignal | undefined;
    f.api.readWork.mockImplementation(async (id, operation) => {
      if (id === 'hung') { hungSignal = operation.signal; return new Promise(() => undefined); }
      return work(id);
    });
    const polling = f.coordinator.pollOnce(f.signal);
    await until(() => !!hungSignal);
    await vi.advanceTimersByTimeAsync(10_001); await polling;
    expect(hungSignal?.aborted).toBe(true); expect(f.api.observe).not.toHaveBeenCalled();
    expect(f.temporal.start.mock.calls[0]?.[0].workflowId).toBe('prepare:later:3');
    expect(f.failures).toEqual([{ phase: 'work', error: 'TimeoutError', workItemId: 'hung' }]);
  });

  it('lets healthy work pass a held or failed item with four slots and leaves unstarted pending identities untouched on abort', async () => {
    const rows = Array.from({ length: 10 }, (_, index) => pending(`work-${index}`));
    const f = await fixture(rows);
    const reads = new Map<string, { resolve: (value: WorkItem) => void; reject: (error: Error) => void }>();
    let active = 0, peak = 0;
    f.api.readWork.mockImplementation(async (id, operation) => {
      active++; peak = Math.max(peak, active);
      let cancel!: () => void;
      try {
        return await new Promise<WorkItem>((resolve, reject) => {
          reads.set(id, { resolve, reject });
          cancel = () => reject(operation.signal.reason);
          operation.signal.addEventListener('abort', cancel, { once: true });
        });
      } finally { active--; operation.signal.removeEventListener('abort', cancel); }
    });
    f.temporal.start.mockImplementation(async () => {
      active++; peak = Math.max(peak, active);
      await Promise.resolve(); active--; return 'started';
    });
    const abort = new AbortController(); const polling = f.coordinator.pollOnce(abort.signal);
    try {
      await until(() => reads.size === 4);
      expect(active).toBe(4); expect(f.temporal.start).not.toHaveBeenCalled();
      reads.get('work-1')!.resolve(work('work-1'));
      await until(() => reads.has('work-4'));
      expect(f.temporal.start.mock.calls[0]?.[0].workflowId).toBe('prepare:work-1:3');
      expect(reads.has('work-0')).toBe(true); // first work is still held
      reads.get('work-2')!.reject(new Error('Synthetic denied current work'));
      await until(() => reads.has('work-5'));
      expect(active).toBe(4); expect(peak).toBe(4);
    } finally { abort.abort(); await polling; }
    expect(active).toBe(0);
    expect([...reads.keys()]).toEqual(['work-0', 'work-1', 'work-2', 'work-3', 'work-4', 'work-5']);
    expect(f.api.observe).not.toHaveBeenCalled();
    expect(f.temporal.start).toHaveBeenCalledTimes(1);
    expect(f.failures).toEqual([{ phase: 'work', error: 'Error', workItemId: 'work-2' }]);
    expect(rows).toHaveLength(10); // No dequeue/ACK/removal port was invoked.
  });
});
