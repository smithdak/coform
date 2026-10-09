import type { SubscriptionWorker } from '@coform/subscription-worker';
import { SubscriptionExecutionBindingSchema, subscriptionRuntimeName } from '@coform/contracts';
import { createHash } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { DocumentProviderConfigurationSchema, disciplineMediaType, disciplineTemplate, ContextBundleSchema, ContextManifestSchema, type PrerequisiteAcceptanceBindingRef } from '@coform/contracts';
import type { PreparationResult, PreparationRuntime } from '@coform/runtime-api';
import { createPreparationExecutor, PreparationApiError, type PreparationApi, type PreparationState } from './execution.js';

const result: PreparationResult = { title: 'Synthetic draft', body: 'Explicit protocol fixture; no model was called.', runtime: 'fixture', usage: { costMinor: null } };
function fixture(duration = 120_000, prerequisiteBinding?: PrerequisiteAcceptanceBindingRef) {
  const manifest = ContextManifestSchema.parse({ id: 'context-1', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, runId: 'run-1', workItemId: 'work-1', workRevision: 2, actor: { id: 'agent', kind: 'agent' }, issuedBy: { id: 'human', kind: 'human' }, objective: 'Prepare acceptance examples', sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: '2026-09-09T13:00:00.000Z', ...(prerequisiteBinding ? { prerequisiteBinding } : {}) });
  const digest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  const state: PreparationState = { run: { id: 'run-1', status: 'running', fencingGeneration: 1, contextBundleId: manifest.id, contextBundleDigest: digest, budgetReservationId: 'reservation-1' }, work: { id: 'work-1', title: 'Draft', objective: manifest.objective }, bundle: { ...manifest, digest } };
  if (prerequisiteBinding) state.run.prerequisiteBinding = { ...prerequisiteBinding };
  const checkpoint = vi.fn<PreparationApi['checkpoint']>(async (_id, raw) => {
    const body = raw as { status: string };
    if (body.status !== 'running') state.run.status = body.status;
  });
  const dispatch = vi.fn<PreparationApi['dispatch']>(async (_id, body) => {
    if (state.run.workerId) throw new Error('This attempt was already dispatched');
    state.run = { ...state.run, workerId: body.workerId, executionDeadlineAt: new Date(Date.now() + duration).toISOString() };
    return { run: structuredClone(state.run) };
  });
  const api: PreparationApi = { current: async () => structuredClone(state), dispatch, checkpoint };
  const journal = { claim: vi.fn(async (): Promise<'new' | 'dispatched' | { result: unknown }> => 'new'), confirm: vi.fn(async () => undefined) };
  const runtime: PreparationRuntime = { prepare: vi.fn(async () => result) };
  const input = { id: 'run-1', fencingGeneration: 1 };
  return { state, api, dispatch, checkpoint, journal, runtime, input };
}
afterEach(() => vi.useRealTimers());

function scopedFixture() {
  const f = fixture(), bundle = ContextBundleSchema.parse(f.state.bundle);
  const configuration = DocumentProviderConfigurationSchema.parse({ version: 1, id: 'document-provider', revision: 1, enabled: true, provider: 'openai', model: 'synthetic', reservationMinor: 50, currency: 'USD', bindings: [{ scope: bundle.scope, agentIds: ['agent'] }] });
  f.state.run.scope = bundle.scope; f.state.run.actor = bundle.actor;
  f.state.run.documentProvider = { configurationId: configuration.id, configurationRevision: configuration.revision, configurationDigest: createHash('sha256').update(JSON.stringify(configuration)).digest('hex'), provider: configuration.provider, model: configuration.model, reservationMinor: configuration.reservationMinor, currency: configuration.currency, scope: bundle.scope, agentId: 'agent' };
  return { ...f, documentProvider: configuration };
}
test.each(['model', 'legacy-attempt', 'legacy-runner'] as const)('scoped preparation refuses %s before dispatch, journal or model', async change => {
  const f = scopedFixture();
  if (change === 'model') f.documentProvider.model = 'different';
  if (change === 'legacy-attempt') delete f.state.run.documentProvider;
  const { documentProvider, ...rest } = f;
  await expect(createPreparationExecutor({ ...rest, workerId: 'worker-1', ...(change === 'legacy-runner' ? {} : { documentProvider }) }).execute(f.input)).rejects.toThrow(/provider|declaration/);
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.runtime.prepare).not.toHaveBeenCalled();
});
test('changed provider binding in dispatch is refused before local invocation', async () => {
  const f = scopedFixture(), dispatch = f.api.dispatch;
  f.api.dispatch = async (...args) => { const reply = await dispatch(...args); reply.run.documentProvider!.reservationMinor++; return reply; };
  await expect(createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).rejects.toThrow(/provider|reservation|declaration/);
  expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.runtime.prepare).not.toHaveBeenCalled();
});

test('missing provider blocks before dispatch and leaves provider usage unreported', async () => {
  const f = fixture();
  const execution = createPreparationExecutor({ api: f.api, journal: f.journal, workerId: 'worker-1' });
  expect(await execution.execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled();
  expect(f.checkpoint.mock.calls[0]?.[1]).not.toHaveProperty('usage');
});

test('a missing explicit provider allowance becomes a precise pre-dispatch blocker', async () => {
  const f = fixture();
  f.dispatch.mockRejectedValue(new PreparationApiError('BUDGET_EXHAUSTED', 'Configure an explicit provider allowance before dispatch.'));
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'blocked', summary: 'Configure an explicit provider allowance before dispatch.' });
  expect(f.runtime.prepare).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled();
});

test('competing processes cannot turn one durable attempt into two model invocations', async () => {
  const f = fixture();
  const first = createPreparationExecutor({ ...f, workerId: 'worker-1' });
  const second = createPreparationExecutor({ ...f, workerId: 'worker-2' });
  const outcomes = await Promise.allSettled([first.execute(f.input), second.execute(f.input)]);
  expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
  expect(f.runtime.prepare).toHaveBeenCalledTimes(1);
  expect(f.journal.confirm).toHaveBeenCalledTimes(1);
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'verifying', usage: { costMinor: null } });
});

test('a process restart and a lost local journal do not authorize a repeated dispatched attempt', async () => {
  const f = fixture();
  await f.dispatch(f.input.id, { ...f.input, workerId: 'worker-1' }, 'original');
  const restarted = createPreparationExecutor({ ...f, workerId: 'worker-2' });
  expect(await restarted.execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.checkpoint).not.toHaveBeenCalled();
  const missingJournal = createPreparationExecutor({ ...f, workerId: 'worker-1' });
  expect(await missingJournal.execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.runtime.prepare).not.toHaveBeenCalled();
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

test('heartbeats cannot extend the fixed execution deadline', async () => {
  vi.useFakeTimers();
  const f = fixture(45_000);
  f.runtime.prepare = vi.fn(async (_input, signal) => new Promise<PreparationResult>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const pending = createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(f.checkpoint.mock.calls.filter((call) => (call[1] as { status: string }).status === 'running')).toHaveLength(2);
  expect(f.journal.confirm).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5_001);
  expect(await pending).toEqual({ status: 'blocked' });
  expect(f.runtime.prepare).toHaveBeenCalledTimes(1);
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'blocked' });
  expect(f.checkpoint.mock.calls.some((call) => (call[1] as { status: string }).status === 'verifying')).toBe(false);
});

test('a slow journal crossing the fixed deadline cannot start the provider', async () => {
  vi.useFakeTimers();
  const f = fixture(1_000);
  f.journal.claim.mockImplementation(async () => { await new Promise((resolve) => setTimeout(resolve, 1_001)); return 'new'; });
  const pending = createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input);
  await vi.advanceTimersByTimeAsync(1_002);
  expect(await pending).toEqual({ status: 'blocked' });
  expect(f.runtime.prepare).not.toHaveBeenCalled();
  expect(f.journal.confirm).not.toHaveBeenCalled();
});

test('authority loss aborts the in-flight provider and cannot publish its result', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.checkpoint.mockImplementation(async (_id, raw) => { if ((raw as { status: string }).status === 'running') throw new Error('Authority revoked'); });
  f.runtime.prepare = vi.fn(async (_input, signal) => new Promise<PreparationResult>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const pending = createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input);
  await vi.advanceTimersByTimeAsync(20_001);
  expect(await pending).toEqual({ status: 'blocked' });
  expect(f.journal.confirm).not.toHaveBeenCalled();
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'blocked' });
});

test('a transport failure after durable dispatch never starts a provider invocation', async () => {
  const f = fixture();
  const dispatch = f.api.dispatch;
  f.api.dispatch = async (...args) => { await dispatch(...args); throw new Error('Lost dispatch response'); };
  const executor = createPreparationExecutor({ ...f, workerId: 'worker-1' });
  await expect(executor.execute(f.input)).rejects.toThrow('Lost dispatch response');
  expect(await executor.execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.runtime.prepare).not.toHaveBeenCalled();
});

test.each(['replaced', 'digest-changed', 'removed', 'added'] as const)('ordinary dispatch rejects a %s prerequisite proof before journal or provider invocation', async (change) => {
  const proof = { id: 'accepted-prerequisites', digest: 'a'.repeat(64) };
  const f = fixture(120_000, change === 'added' ? undefined : proof);
  const dispatch = f.api.dispatch;
  f.api.dispatch = async (...args) => {
    const reply = await dispatch(...args);
    if (change === 'removed') delete reply.run.prerequisiteBinding;
    else reply.run.prerequisiteBinding = { id: change === 'replaced' ? 'another-receipt' : proof.id, digest: change === 'digest-changed' ? 'b'.repeat(64) : proof.digest };
    return reply;
  };
  await expect(createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).rejects.toThrow('prerequisite acceptance proof');
  expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.runtime.prepare).not.toHaveBeenCalled(); expect(f.checkpoint).not.toHaveBeenCalled();
});

test('ordinary preparation cannot use a context with a different prerequisite receipt', async () => {
  const f = fixture(120_000, { id: 'accepted-prerequisites', digest: 'a'.repeat(64) });
  f.state.run.prerequisiteBinding = { id: 'different-receipt', digest: 'b'.repeat(64) };
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.runtime.prepare).not.toHaveBeenCalled();
});

test('same-process retries publish a durable result without new dispatch or model work', async () => {
  const f = fixture();
  await f.dispatch(f.input.id, { ...f.input, workerId: 'worker-1' }, 'original');
  f.journal.claim.mockResolvedValue({ result });
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'verifying' });
  expect(f.runtime.prepare).not.toHaveBeenCalled(); expect(f.dispatch).toHaveBeenCalledTimes(1);
});

function disciplineFixture() {
  const f = fixture(); const { digest: _digest, ...contents } = ContextBundleSchema.parse(f.state.bundle);
  const manifest = ContextManifestSchema.parse({ ...contents, documentProfile: 'architecture@1' });
  const digest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  f.state.bundle = { ...manifest, digest }; f.state.run.contextBundleDigest = digest; f.state.work.documentProfile = 'architecture@1';
  const draft = disciplineTemplate('architecture@1', 'Reviewed architecture proposal');
  for (const section of draft.sections) section.claims[0]!.text = 'Evidence is missing; confirm this point before acting on it.';
  const output: PreparationResult = { ...result, body: JSON.stringify(draft), mediaType: disciplineMediaType };
  f.runtime.prepare = vi.fn(async () => output);
  return { ...f, output };
}
test('a substituted work profile blocks before provider dispatch even with an intact bundle digest', async () => {
  const f = disciplineFixture(); f.state.work.documentProfile = 'strategy@1';
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.runtime.prepare).not.toHaveBeenCalled();
});
test('a complete retained discipline result is replayed without repeating its provider and preserves its format', async () => {
  const f = disciplineFixture(); await f.dispatch(f.input.id, { ...f.input, workerId: 'worker-1' }, 'original');
  f.journal.claim.mockResolvedValue({ result: f.output });
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'verifying' });
  expect(f.runtime.prepare).not.toHaveBeenCalled(); expect(f.journal.confirm).not.toHaveBeenCalled();
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'verifying', artifact: { body: f.output.body, mediaType: disciplineMediaType }, usage: { costMinor: null } });
});
test('a retained discipline result with unsupported source citations remains blocked without automatic reinvocation', async () => {
  const f = disciplineFixture(); await f.dispatch(f.input.id, { ...f.input, workerId: 'worker-1' }, 'original');
  const changed = JSON.parse(f.output.body); changed.sections[0].claims[0] = { kind: 'observation', text: 'Unsupported claim', citations: [{ kind: 'artifact', id: 'private-unsupplied', revision: 1, digest: 'f'.repeat(64) }] };
  f.journal.claim.mockResolvedValue({ result: { ...f.output, body: JSON.stringify(changed) } });
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.runtime.prepare).not.toHaveBeenCalled(); expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'blocked', executionStopped: true });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('usage');
});

function subscriptionFixture() {
  const f = fixture(), context = ContextBundleSchema.parse(f.state.bundle);
  const subscription = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection: { id: 'connection', ownerId: 'owner', revision: 1, digest: 'a'.repeat(64) }, consentId: 'consent', consentRevision: 1, consentDigest: 'b'.repeat(64), scope: context.scope, agentId: context.actor.id, purpose: 'document', model: 'synthetic-subscription', limits: { runtimeSeconds: 120, attempts: 2, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  f.state.run = { ...f.state.run, scope: context.scope, actor: context.actor, subscription };
  const prepare = vi.fn(async () => ({ ...result, runtime: subscriptionRuntimeName(subscription.model) }));
  const runtimes = vi.fn<SubscriptionWorker['runtimes']>(input => ({ preparation: { prepare: async () => { await input.authorize(); return prepare(); } }, suggestion: { suggest: async () => { throw new Error('Unexpected suggestion'); } }, participation: { respond: async () => { throw new Error('Unexpected participation'); } }, engineering: { generate: async () => { throw new Error('Unexpected engineering'); } }, review: { review: async () => { throw new Error('Unexpected review'); } } }));
  const subscriptionWorker: SubscriptionWorker = { assertBinding: vi.fn(), observe: vi.fn(), runtimes };
  return { ...f, subscription, subscriptionWorker, subscriptionPrepare: prepare, runtimes };
}
test('subscription preparation uses its scoped connection and reaches independent review without an API key', async () => {
  const f = subscriptionFixture();
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'verifying' });
  expect(f.subscriptionPrepare).toHaveBeenCalledTimes(1); expect(f.runtime.prepare).not.toHaveBeenCalled();
  expect(f.runtimes.mock.calls[0]?.[0]).toMatchObject({ binding: f.subscription, deadlineAt: f.state.run.executionDeadlineAt });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'verifying', runtime: subscriptionRuntimeName(f.subscription.model), usage: { costMinor: null } });
});
test('subscription selection never falls back to an available paid runtime', async () => {
  const f = subscriptionFixture();
  await expect(createPreparationExecutor({ api: f.api, journal: f.journal, runtime: f.runtime, workerId: 'worker-1' }).execute(f.input)).rejects.toThrow('subscription');
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.runtime.prepare).not.toHaveBeenCalled();
});
test('a changed subscription consent in dispatch is rejected before invocation', async () => {
  const f = subscriptionFixture(), dispatch = f.api.dispatch;
  f.api.dispatch = async (...args) => { const reply = await dispatch(...args); reply.run.subscription!.consentRevision++; return reply; };
  await expect(createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).rejects.toThrow('subscription consent');
  expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.runtimes).not.toHaveBeenCalled();
});
test('subscription authority changing during credential preparation prevents invocation and publication', async () => {
  const f = subscriptionFixture(), original = f.subscriptionWorker.runtimes;
  f.subscriptionWorker.runtimes = input => { f.state.run.subscription!.connection.revision++; return original(input); };
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.subscriptionPrepare).not.toHaveBeenCalled(); expect(f.runtime.prepare).not.toHaveBeenCalled(); expect(f.journal.confirm).not.toHaveBeenCalled();
});
test('subscription recovery does not replay a previously dispatched request', async () => {
  const f = subscriptionFixture(); f.journal.claim.mockResolvedValue('dispatched');
  expect(await createPreparationExecutor({ ...f, workerId: 'worker-1' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.runtimes).not.toHaveBeenCalled(); expect(f.subscriptionPrepare).not.toHaveBeenCalled(); expect(f.runtime.prepare).not.toHaveBeenCalled();
});
