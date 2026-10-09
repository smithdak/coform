import type { SubscriptionWorker } from '@coform/subscription-worker';
import { SubscriptionExecutionBindingSchema, subscriptionRuntimeName } from '@coform/contracts';
import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { DocumentProviderConfigurationSchema, ParticipationJobSchema, type ParticipationJob } from '@coform/contracts';
import { createParticipationExecutor, type ParticipationApi } from './participation.js';
const result = { body: 'Compare keyboard navigation and discoverability.', runtime: 'openai:synthetic', usage: { costMinor: null } };
function fixture() {
  const context = { agent: { id: 'agent', name: 'Designer', role: 'Evaluate interaction tradeoffs' }, channelName: 'design', messages: [{ id: 'message', revision: 1, authorName: 'Owner', body: 'Compare navigation choices' }], omittedMessages: 0 };
  let job = ParticipationJobSchema.parse({ id: 'job', scope: { organizationId: 'o', workspaceId: 'w', clientId: 'c', clientSpaceId: 's', engagementId: 'e' }, channelId: 'channel', threadId: 'message', agentId: 'agent', requestedBy: { kind: 'human', id: 'owner' }, policyId: 'policy', policyRevision: 1, source: { kind: 'mention', messageId: 'message', messageRevision: 1 }, context, contextDigest: createHash('sha256').update(JSON.stringify(context)).digest('hex'), status: 'queued', summary: 'Waiting', fencingGeneration: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const dispatch = vi.fn(async (_id: string, workerId: string) => { if (job.workerId) throw new Error('Already dispatched'); job = { ...job, workerId, budgetReservationId: 'reservation', attemptId: 'attempt', executionDeadlineAt: new Date(Date.now() + 60_000).toISOString(), status: 'running' }; return structuredClone(job); });
  const publish = vi.fn(async () => { job = { ...job, status: 'replied' }; });
  const authorize = vi.fn(async () => { if (job.status !== 'running') throw new Error('Cancelled'); });
  const stopped = vi.fn(async () => { job = { ...job, status: 'blocked' }; });
  const api: ParticipationApi = { poll: async () => [{ id: job.id }], current: async () => structuredClone(job), dispatch, publish, authorize, stopped };
  let receipt: 'new' | 'dispatched' | { result: unknown } = 'new';
  const journal = { claim: vi.fn(async () => { const value = receipt; if (receipt === 'new') receipt = 'dispatched'; return value; }), confirm: vi.fn(async (_key: string, value: unknown) => { receipt = { result: structuredClone(value) }; }) };
  const runtime = { respond: vi.fn(async () => structuredClone(result)) };
  return { api, journal, runtime, workerId: 'worker', dispatch, publish, authorize, stopped, setJob: (changes: Partial<ParticipationJob>) => { job = { ...job, ...changes }; }, getJob: () => job, setReceipt: (value: typeof receipt) => { receipt = value; } };
}
test('scoped shared response refuses changed model and legacy attempt before dispatch or local journal', async () => {
  for (const legacy of [false, true]) {
    const f = fixture(), scope = f.getJob().scope;
    const configuration = DocumentProviderConfigurationSchema.parse({ version: 1, id: 'document-provider', revision: 1, enabled: true, provider: 'openai', model: 'synthetic', reservationMinor: 50, currency: 'USD', bindings: [{ scope, agentIds: ['agent'] }] });
    if (!legacy) f.setJob({ documentProvider: { configurationId: configuration.id, configurationRevision: configuration.revision, configurationDigest: createHash('sha256').update(JSON.stringify(configuration)).digest('hex'), provider: 'openai', model: 'synthetic', reservationMinor: 50, currency: 'USD', scope, agentId: 'agent' } });
    configuration.model = 'different';
    await expect(createParticipationExecutor({ ...f, documentProvider: configuration }).execute('job')).rejects.toThrow(/provider|declaration/);
    expect(f.dispatch).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.runtime.respond).not.toHaveBeenCalled();
  }
});
test('durably dispatches once, obtains current authority, journals the bounded answer, and publishes', async () => {
  const f = fixture(); const executor = createParticipationExecutor(f);
  await Promise.all([executor.execute('job'), executor.execute('job')]);
  expect(f.runtime.respond).toHaveBeenCalledTimes(1); expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.journal.confirm).toHaveBeenCalledTimes(1); expect(f.publish).toHaveBeenCalledTimes(1); expect(f.getJob().status).toBe('replied');
});
test('missing provider blocks without dispatch, reservation, journal, or model invocation', async () => {
  const f = fixture(); await createParticipationExecutor({ api: f.api, journal: f.journal, workerId: f.workerId }).execute('job');
  expect(f.stopped).toHaveBeenCalledWith('job', 'worker', 'unconfigured'); expect(f.dispatch).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled();
});
test('lost durable dispatch response cannot invoke the provider and a missing journal cannot authorize repeating it', async () => {
  const f = fixture(); const dispatch = f.api.dispatch;
  f.api.dispatch = async (...args) => { await dispatch(...args); throw new Error('Response lost'); };
  const executor = createParticipationExecutor(f); await expect(executor.execute('job')).rejects.toThrow('Response lost');
  await executor.execute('job'); expect(f.runtime.respond).not.toHaveBeenCalled(); expect(f.stopped).toHaveBeenCalledWith('job', 'worker', 'uncertain');
});
test('a retained answer survives publication transport retry without another model invocation', async () => {
  const f = fixture(); f.publish.mockRejectedValueOnce(new Error('Publication unavailable')); const executor = createParticipationExecutor(f);
  await expect(executor.execute('job')).rejects.toThrow('Publication unavailable'); await executor.execute('job');
  expect(f.runtime.respond).toHaveBeenCalledTimes(1); expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.publish).toHaveBeenCalledTimes(2);
});
test('restarted processes cannot reclaim an earlier worker dispatch', async () => {
  const f = fixture(); await f.dispatch('job', 'earlier-worker'); await createParticipationExecutor(f).execute('job');
  expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.runtime.respond).not.toHaveBeenCalled(); expect(f.publish).not.toHaveBeenCalled();
});
test('revocation before invocation blocks provider access; in-flight revocation aborts and suppresses publication', async () => {
  const f = fixture(); f.authorize.mockRejectedValueOnce(new Error('Policy disabled')); await createParticipationExecutor(f).execute('job');
  expect(f.runtime.respond).not.toHaveBeenCalled(); expect(f.publish).not.toHaveBeenCalled(); expect(f.stopped).toHaveBeenCalledWith('job', 'worker', 'provider-failed');
  const live = fixture(); live.runtime.respond.mockImplementation(async (_input?: unknown, signal?: AbortSignal) => { await new Promise<void>((_resolve, reject) => { signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }); live.setJob({ status: 'cancelled' }); }); return result; });
  await createParticipationExecutor({ ...live, heartbeatMs: 5 }).execute('job'); expect(live.publish).not.toHaveBeenCalled(); expect(live.stopped).toHaveBeenCalledWith('job', 'worker', 'provider-failed');
});
test('changed dispatch binding or retained result cannot be used for another response', async () => {
  const f = fixture(); const dispatch = f.api.dispatch; f.api.dispatch = async (...args) => ({ ...await dispatch(...args), contextDigest: 'b'.repeat(64) });
  await expect(createParticipationExecutor(f).execute('job')).rejects.toThrow('binding'); expect(f.runtime.respond).not.toHaveBeenCalled();
  const other = fixture(); await other.dispatch('job', 'worker'); other.setReceipt({ result: { kind: 'shared-response-v1', jobId: 'other-job', attemptId: 'attempt', contextDigest: other.getJob().contextDigest, workerId: 'worker', policyId: 'policy', policyRevision: 1, result } });
  await expect(createParticipationExecutor(other).execute('job')).rejects.toThrow('binding'); expect(other.publish).not.toHaveBeenCalled(); expect(other.runtime.respond).not.toHaveBeenCalled();
});

test('a shared subscription response uses scoped consent and keeps paid runtime unused', async () => {
  const f = fixture();
  const subscription = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection: { id: 'connection', ownerId: 'owner', revision: 1, digest: 'a'.repeat(64) }, consentId: 'consent', consentRevision: 1, consentDigest: 'b'.repeat(64), scope: f.getJob().scope, agentId: 'agent', purpose: 'participation', model: 'synthetic', limits: { runtimeSeconds: 60, attempts: 2, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  f.setJob({ subscription });
  const respond = vi.fn(async () => ({ ...result, runtime: subscriptionRuntimeName(subscription.model) }));
  const subscriptionWorker: SubscriptionWorker = { assertBinding: vi.fn(), observe: vi.fn(), runtimes: input => ({ participation: { respond: async () => { await input.authorize(); return respond(); } }, preparation: { prepare: async () => { throw new Error('Unexpected preparation'); } }, suggestion: { suggest: async () => { throw new Error('Unexpected suggestion'); } }, engineering: { generate: async () => { throw new Error('Unexpected engineering'); } }, review: { review: async () => { throw new Error('Unexpected review'); } } }) };
  await createParticipationExecutor({ ...f, subscriptionWorker }).execute('job');
  expect(respond).toHaveBeenCalledTimes(1); expect(f.runtime.respond).not.toHaveBeenCalled(); expect(f.publish).toHaveBeenCalledTimes(1);
  expect(f.publish.mock.calls[0]).toBeDefined(); expect(f.getJob().status).toBe('replied');
});
