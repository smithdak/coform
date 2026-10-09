import { createHash } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { ContextManifestSchema, DocumentRunSchema, SubscriptionExecutionBindingSchema, subscriptionRuntimeName } from '@coform/contracts';
import { reviewSchema, type DeliverableReviewRuntime, type DeliverableReviewRuntimeResult } from '@coform/runtime-api';
import type { SubscriptionWorker } from '@coform/subscription-worker';
import { createPreparationExecutor, type PreparationApi, type PreparationState } from './execution.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const result: DeliverableReviewRuntimeResult = { checks: [{ requirementVersion: 'condition', result: 'inconclusive', summary: 'The synthetic candidate has no observed test result.' }], summary: 'Synthetic reviewer; no actual provider was called.', runtime: 'synthetic', usage: { costMinor: null } };
function fixture(duration = 120_000) {
  const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
  const actor = { id: 'review-agent', kind: 'agent' as const }; const createdAt = new Date().toISOString();
  const sources = [{ kind: 'artifact' as const, id: 'candidate', revision: 3, mediaType: 'text/plain', body: 'A proposed implementation.' }, { kind: 'artifact' as const, id: 'condition-artifact', revision: 1, mediaType: 'text/plain', body: 'The implementation passes the named test.' }].map(source => ({ ...source, digest: hash(source.body) }));
  const manifest = ContextManifestSchema.parse({ id: 'context', scope, runId: 'run', workItemId: 'review-work', workRevision: 2, actor, issuedBy: { id: 'human', kind: 'human' }, objective: 'Review the exact candidate.', sources, omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt });
  const bundle = { ...manifest, digest: hash(JSON.stringify(manifest)) };
  const review = reviewSchema.parse({ assignment: { id: 'assignment', digest: hash('assignment') }, target: { workItemId: 'target-work', workRevision: 4, policyDigest: hash('policy') }, title: 'Review: Delivery', objective: manifest.objective, contextBundle: bundle,
    artifact: { id: sources[0]!.id, revision: sources[0]!.revision, digest: sources[0]!.digest, body: sources[0]!.body, mediaType: sources[0]!.mediaType }, conditions: [{ id: 'condition', digest: sources[1]!.digest, acceptanceId: 'acceptance', title: 'Named test', body: sources[1]!.body }] });
  const run = DocumentRunSchema.parse({ id: 'run', scope, workItemId: 'review-work', workRevision: 2, actor, fencingGeneration: 1, grantId: 'review-grant', status: 'running', summary: 'Started', createdAt, updatedAt: createdAt, leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(), documentTask: { kind: 'review-deliverable', targetId: review.assignment.id, targetDigest: review.assignment.digest }, contextBundleId: bundle.id, contextBundleDigest: bundle.digest, budgetReservationId: 'reservation', attemptId: 'attempt' });
  const state: PreparationState = { run, work: { id: 'review-work', title: review.title, objective: bundle.objective }, bundle, review };
  const checkpoint = vi.fn<PreparationApi['checkpoint']>(async (_id, raw) => { const body = raw as { status: string }; if (body.status !== 'running') state.run.status = body.status; });
  const dispatch = vi.fn<PreparationApi['dispatch']>(async (_id, body) => {
    if (state.run.workerId) throw new Error('Already dispatched');
    state.run = { ...state.run, workerId: body.workerId, executionDeadlineAt: new Date(Date.now() + duration).toISOString() };
    return { run: structuredClone(state.run) };
  });
  const api: PreparationApi = { current: async () => structuredClone(state), dispatch, checkpoint };
  let stored: unknown; let claimed = false;
  const journal = { claim: vi.fn(async (): Promise<'new' | 'dispatched' | { result: unknown }> => { if (stored) return { result: structuredClone(stored) }; if (claimed) return 'dispatched'; claimed = true; return 'new'; }), confirm: vi.fn(async (_id: string, value: unknown) => { stored = structuredClone(value); }) };
  const reviewRuntime: DeliverableReviewRuntime = { review: vi.fn(async () => structuredClone(result)) };
  return { state, review, bundle, api, dispatch, checkpoint, journal, reviewRuntime, input: { id: 'run', fencingGeneration: 1 }, setStored: (value: unknown) => { stored = value; } };
}
afterEach(() => vi.useRealTimers());

test('a review dispatches its own attempt and publishes only exact review findings', async () => {
  const f = fixture(); const prepare = vi.fn(async () => { throw new Error('Unexpected document generation'); });
  expect(await createPreparationExecutor({ ...f, runtime: { prepare }, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'verifying' });
  expect(f.reviewRuntime.review).toHaveBeenCalledTimes(1); expect(prepare).not.toHaveBeenCalled();
  expect(vi.mocked(f.reviewRuntime.review).mock.calls[0]?.[0]).toEqual(f.review);
  expect(f.journal.confirm.mock.calls[0]?.[1]).toMatchObject({ operation: 'deliverable.review', runId: 'run', attemptId: 'attempt', workerId: 'worker', assignmentDigest: f.review.assignment.digest, contextBundleDigest: f.bundle.digest, result });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'verifying', review: { assignmentDigest: f.review.assignment.digest, contextBundleDigest: f.bundle.digest, result: { checks: result.checks, summary: result.summary } }, usage: { costMinor: null } });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('artifact'); expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('suggestion');
});

test('an unconfigured review cannot fall through to document preparation or obtain a reservation', async () => {
  const f = fixture(); const prepare = vi.fn(async () => { throw new Error('Unexpected provider'); });
  expect(await createPreparationExecutor({ api: f.api, journal: f.journal, runtime: { prepare }, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled();
});

test.each(['assignment', 'candidate', 'context', 'actor'] as const)('changed %s before dispatch cannot invoke a review', async change => {
  const f = fixture();
  if (change === 'assignment') f.review.assignment.digest = hash('other assignment');
  if (change === 'candidate') f.review.artifact.body = 'Other candidate';
  if (change === 'context') f.state.bundle = { ...f.bundle, digest: hash('other context') };
  if (change === 'actor') f.state.run.actor = { id: 'other-agent', kind: 'agent' };
  expect(await createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.reviewRuntime.review).not.toHaveBeenCalled();
});

test('changed dispatch assignment is refused before claiming a journal', async () => {
  const f = fixture(); const dispatch = f.api.dispatch;
  f.api.dispatch = async (...args) => { const response = await dispatch(...args); response.run.documentTask = { kind: 'review-deliverable', targetId: 'another-assignment', targetDigest: f.review.assignment.digest }; return response; };
  await expect(createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).rejects.toThrow('dispatch changed');
  expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.reviewRuntime.review).not.toHaveBeenCalled();
});

test('lost publication retries only the bound retained result and never another provider invocation', async () => {
  const f = fixture(); f.checkpoint.mockRejectedValueOnce(new Error('Lost publication response'));
  await expect(createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).rejects.toThrow('Lost publication');
  const originalDeadline = f.state.run.executionDeadlineAt;
  expect(await createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'verifying' });
  expect(f.reviewRuntime.review).toHaveBeenCalledTimes(1); expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.state.run.executionDeadlineAt).toBe(originalDeadline);
});

test.each(['assignmentDigest', 'inputDigest', 'workerId', 'executionDeadlineAt'] as const)('a retained review with changed %s cannot be published or regenerated', async field => {
  const f = fixture(); f.checkpoint.mockRejectedValueOnce(new Error('Lost response'));
  await expect(createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).rejects.toThrow('Lost response');
  const saved = f.journal.confirm.mock.calls[0]![1] as Record<string, unknown>;
  f.setStored({ ...saved, [field]: field === 'executionDeadlineAt' ? new Date(Date.now() + 500_000).toISOString() : 'other-binding' });
  expect(await createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.reviewRuntime.review).toHaveBeenCalledTimes(1);
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('review');
});

test('a previously dispatched uncertain review retains the original attempt and never replays', async () => {
  const f = fixture(); f.journal.claim.mockResolvedValue('dispatched');
  expect(await createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.reviewRuntime.review).not.toHaveBeenCalled(); expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('executionStopped');
});

test('current policy changes after generation refuse publication while retaining the bound result', async () => {
  const f = fixture(); f.reviewRuntime.review = vi.fn(async () => { f.review.target.policyDigest = hash('changed policy'); return structuredClone(result); });
  await expect(createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).rejects.toThrow('current review');
  expect(f.reviewRuntime.review).toHaveBeenCalledTimes(1); expect(f.journal.confirm).toHaveBeenCalledTimes(1); expect(f.checkpoint).not.toHaveBeenCalled();
});

test('fixed deadline aborts review and reports no fabricated usage or result', async () => {
  vi.useFakeTimers(); const f = fixture(1000);
  f.reviewRuntime.review = vi.fn(async (_input, signal) => new Promise<DeliverableReviewRuntimeResult>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const pending = createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input); await vi.advanceTimersByTimeAsync(1001);
  expect(await pending).toEqual({ status: 'blocked' }); expect(f.journal.confirm).not.toHaveBeenCalled();
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ executionStopped: true, status: 'blocked' });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('usage'); expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('review');
});

test('subscription review uses document consent and refuses account drift without a paid fallback', async () => {
  const f = fixture(); const run = DocumentRunSchema.parse(f.state.run);
  const binding = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection: { id: 'connection', ownerId: 'owner', revision: 1, digest: hash('connection') }, consentId: 'consent', consentRevision: 1, consentDigest: hash('consent'), scope: run.scope, agentId: run.actor.id, purpose: 'document', model: 'selected-subscription', limits: { runtimeSeconds: 120, attempts: 2, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  f.state.run.subscription = binding;
  const review = vi.fn(async () => ({ ...result, runtime: subscriptionRuntimeName(binding.model) }));
  const denied = async () => { throw new Error('Unexpected runtime'); };
  const subscriptionWorker: SubscriptionWorker = { assertBinding: vi.fn(), observe: vi.fn(), runtimes: input => ({ review: { review: async () => { await input.authorize(); return review(); } }, preparation: { prepare: denied }, suggestion: { suggest: denied }, participation: { respond: denied }, engineering: { generate: denied } }) };
  expect(await createPreparationExecutor({ ...f, subscriptionWorker, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'verifying' });
  expect(review).toHaveBeenCalledTimes(1); expect(f.reviewRuntime.review).not.toHaveBeenCalled();
  const other = fixture(); other.state.run.subscription = structuredClone(binding);
  // Use the second run's mutable state for the authority change.
  subscriptionWorker.runtimes = input => ({ review: { review: async () => { other.state.run.subscription!.connection.revision++; await input.authorize(); return review(); } }, preparation: { prepare: denied }, suggestion: { suggest: denied }, participation: { respond: denied }, engineering: { generate: denied } });
  expect(await createPreparationExecutor({ ...other, subscriptionWorker, workerId: 'worker' }).execute(other.input)).toEqual({ status: 'blocked' });
  expect(review).toHaveBeenCalledTimes(1); expect(other.reviewRuntime.review).not.toHaveBeenCalled(); expect(other.journal.confirm).not.toHaveBeenCalled();
});
