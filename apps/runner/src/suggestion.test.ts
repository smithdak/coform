import { createHash } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { ContextManifestSchema, DocumentRunSchema, DocumentSuggestionTargetSchema, documentSuggestionTargetPayload, type PrerequisiteAcceptanceBindingRef } from '@coform/contracts';
import type { DocumentSuggestionRuntime, SuggestionRuntimeResult } from '@coform/runtime-api';
import { createPreparationExecutor, PreparationApiError, type PreparationApi, type PreparationState } from './execution.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const result: SuggestionRuntimeResult = { replacement: 'Clearer wording', reason: 'Explicitly synthetic suggestion; no model was called.', runtime: 'synthetic', usage: { costMinor: null, inputTokens: 100, outputTokens: 20 } };
function fixture(duration = 120_000, prerequisiteBinding?: PrerequisiteAcceptanceBindingRef) {
  const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
  const actor = { id: 'agent', kind: 'agent' as const };
  const requestedBy = { id: 'human', kind: 'human' as const };
  const createdAt = new Date().toISOString();
  const businessBinding = { schemaVersion: 1 as const, requirements: [{ requirementId: 'requirement', versionId: 'condition', artifactVersionId: 'condition-artifact', digest: hash('condition'), acceptanceId: 'acceptance' }], planRevision: 1, policyVersion: 'private-v1' };
  const targetBody = { id: 'target', scope, documentId: 'document', workItemId: 'work', workRevision: 2, requestedBy, assignee: actor, instruction: 'Make the selected text more precise.', baseRevision: 3, baseStateDigest: hash('state'), baseUpdateDigest: hash('update'), baseContentDigest: hash('content'), anchor: { profile: 'yjs-span-v1' as const, start: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 2 }, assoc: 0 as const }, end: { type: { client: 1, clock: 1 }, item: { client: 1, clock: 5 }, assoc: -1 as const }, expectedText: 'text', textType: { client: 1, clock: 1 }, textDigest: hash('text'), identityDigest: hash('identities'), marks: {}, ancestors: [{ id: { client: 1, clock: 0 }, nodeName: 'paragraph' as const, attributes: {} }] }, sourceBinding: {}, businessBinding, createdAt };
  const targetWithProof = { ...targetBody, ...(prerequisiteBinding ? { prerequisiteBinding } : {}) };
  const target = DocumentSuggestionTargetSchema.parse({ ...targetWithProof, digest: hash(documentSuggestionTargetPayload(targetWithProof)) });
  const manifest = ContextManifestSchema.parse({ id: 'context', scope, runId: 'run', workItemId: 'work', workRevision: 2, actor, issuedBy: requestedBy, objective: 'Clarify the accepted conditions.', sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt, ...(prerequisiteBinding ? { prerequisiteBinding } : {}) });
  const bundle = { ...manifest, digest: hash(JSON.stringify(manifest)) };
  const run = DocumentRunSchema.parse({ id: 'run', scope, workItemId: 'work', workRevision: 2, actor, fencingGeneration: 1, grantId: 'grant', status: 'running', summary: 'Started', createdAt, updatedAt: createdAt, leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(), documentTask: { kind: 'suggest-document', targetId: target.id, targetDigest: target.digest }, contextBundleId: bundle.id, contextBundleDigest: bundle.digest, budgetReservationId: 'reservation', attemptId: 'attempt', businessBinding });
  if (prerequisiteBinding) run.prerequisiteBinding = { ...prerequisiteBinding };
  const state: PreparationState = { run, work: { id: 'work', title: 'Document task', objective: bundle.objective }, bundle, target };
  const checkpoint = vi.fn<PreparationApi['checkpoint']>(async (_id, raw) => { const body = raw as { status: string }; if (body.status !== 'running') state.run.status = body.status; });
  const dispatch = vi.fn<PreparationApi['dispatch']>(async (_id, body) => {
    if (state.run.workerId) throw new Error('Already dispatched');
    state.run = { ...state.run, workerId: body.workerId, executionDeadlineAt: new Date(Date.now() + duration).toISOString() };
    return { run: structuredClone(state.run) };
  });
  const api: PreparationApi = { current: async () => structuredClone(state), dispatch, checkpoint };
  let stored: unknown; let claimed = false;
  const journal = {
    claim: vi.fn(async (): Promise<'new' | 'dispatched' | { result: unknown }> => { if (stored) return { result: structuredClone(stored) }; if (claimed) return 'dispatched'; claimed = true; return 'new'; }),
    confirm: vi.fn(async (_id: string, value: unknown) => { stored = structuredClone(value); }),
  };
  const suggestionRuntime: DocumentSuggestionRuntime = { suggest: vi.fn(async () => structuredClone(result)) };
  const input = { id: 'run', fencingGeneration: 1 };
  return { state, target, bundle, api, dispatch, checkpoint, journal, suggestionRuntime, input, setStored: (value: unknown) => { stored = value; } };
}
afterEach(() => vi.useRealTimers());

test('a suggestion uses its exact captured input and publishes only a bound proposal result', async () => {
  const f = fixture();
  const prepare = vi.fn(async () => { throw new Error('Ordinary preparation must not run'); });
  expect(await createPreparationExecutor({ ...f, runtime: { prepare }, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'verifying' });
  expect(prepare).not.toHaveBeenCalled(); expect(f.suggestionRuntime.suggest).toHaveBeenCalledTimes(1);
  expect(vi.mocked(f.suggestionRuntime.suggest).mock.calls[0]?.[0]).toEqual({ objective: f.bundle.objective, contextBundle: f.bundle, selectedText: f.target.anchor.expectedText, instruction: f.target.instruction });
  expect(f.journal.confirm.mock.calls[0]?.[1]).toMatchObject({ operation: 'document.propose', runId: 'run', attemptId: 'attempt', workerId: 'worker', targetDigest: f.target.digest, contextBundleDigest: f.bundle.digest, result });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'verifying', suggestion: { replacement: result.replacement, reason: result.reason, targetDigest: f.target.digest, contextBundleDigest: f.bundle.digest }, usage: { costMinor: null } });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('artifact');
});

test('an unconfigured suggestion runtime cannot fall through to ordinary preparation or charge dispatch', async () => {
  const f = fixture(); const prepare = vi.fn(async () => { throw new Error('Unexpected provider'); });
  const executor = createPreparationExecutor({ api: f.api, journal: f.journal, runtime: { prepare }, workerId: 'worker' });
  expect(await executor.execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled();
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('usage');
});

test('a replaced immutable target is blocked before obtaining provider authority', async () => {
  const f = fixture(); f.state.target = { ...f.target, instruction: 'Replace a different instruction without its digest' };
  expect(await createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.suggestionRuntime.suggest).not.toHaveBeenCalled();
});

test('a known stale selection rejection records a pre-dispatch blocker without invoking or claiming a journal', async () => {
  const f = fixture(); f.dispatch.mockRejectedValue(new PreparationApiError('STALE_ANCHOR', 'The selected character identities changed. Select a new span.'));
  expect(await createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.suggestionRuntime.suggest).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled();
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'blocked', summary: 'The selected character identities changed. Select a new span.' });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('usage');
});

test('a changed dispatch target cannot claim a journal or start the provider', async () => {
  const f = fixture(); const original = f.api.dispatch;
  f.api.dispatch = async (...args) => { const response = await original(...args); response.run.documentTask = { kind: 'suggest-document', targetId: 'other', targetDigest: f.target.digest }; return response; };
  await expect(createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).rejects.toThrow('dispatch changed');
  expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.suggestionRuntime.suggest).not.toHaveBeenCalled();
});

test.each(['replaced', 'digest-changed', 'removed', 'added'] as const)('suggestion dispatch rejects a %s prerequisite proof before journal or invocation', async (change) => {
  const proof = { id: 'accepted-prerequisites', digest: hash('acceptance proof') };
  const f = fixture(120_000, change === 'added' ? undefined : proof); const dispatch = f.api.dispatch;
  f.api.dispatch = async (...args) => {
    const reply = await dispatch(...args);
    if (change === 'removed') delete reply.run.prerequisiteBinding;
    else reply.run.prerequisiteBinding = { id: change === 'replaced' ? 'another-receipt' : proof.id, digest: change === 'digest-changed' ? hash('changed proof') : proof.digest };
    return reply;
  };
  await expect(createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).rejects.toThrow('prerequisite acceptance proof');
  expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.suggestionRuntime.suggest).not.toHaveBeenCalled(); expect(f.checkpoint).not.toHaveBeenCalled();
});

test.each(['run', 'context'] as const)('a suggestion with mismatched %s prerequisite provenance is blocked before dispatch', async (location) => {
  const proof = { id: 'accepted-prerequisites', digest: hash('acceptance proof') };
  const f = fixture(120_000, proof);
  if (location === 'run') f.state.run.prerequisiteBinding = { ...proof, id: 'another-receipt' };
  else {
    const { digest: _digest, ...body } = f.bundle;
    const manifest = ContextManifestSchema.parse({ ...body, prerequisiteBinding: { ...proof, id: 'another-receipt' } });
    f.state.bundle = { ...manifest, digest: hash(JSON.stringify(manifest)) };
    f.state.run.contextBundleDigest = hash(JSON.stringify(manifest));
  }
  expect(await createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.dispatch).not.toHaveBeenCalled(); expect(f.journal.claim).not.toHaveBeenCalled(); expect(f.suggestionRuntime.suggest).not.toHaveBeenCalled();
});

test('a planned suggestion journal retains its receipt and cannot replay under a changed receipt', async () => {
  const proof = { id: 'accepted-prerequisites', digest: hash('acceptance proof') };
  const f = fixture(120_000, proof);
  f.checkpoint.mockImplementation(async (_id, raw) => { if ((raw as { status: string }).status === 'verifying') throw new Error('Lost result response'); });
  const executor = createPreparationExecutor({ ...f, workerId: 'worker' });
  await expect(executor.execute(f.input)).rejects.toThrow('Lost result response');
  const saved = f.journal.confirm.mock.calls[0]![1] as Record<string, unknown>;
  expect(saved['prerequisiteBinding']).toEqual(proof);
  f.setStored({ ...saved, prerequisiteBinding: { ...proof, id: 'another-receipt' } });
  expect(await executor.execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.suggestionRuntime.suggest).toHaveBeenCalledTimes(1); expect(f.dispatch).toHaveBeenCalledTimes(1);
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('executionStopped');
});

test('a lost checkpoint response replays the durable bound result without invoking again', async () => {
  const f = fixture(); let first = true;
  f.checkpoint.mockImplementation(async (_id, raw) => { const status = (raw as { status: string }).status; if (status === 'verifying' && first) { first = false; throw new Error('Lost result response'); } f.state.run.status = status; });
  const executor = createPreparationExecutor({ ...f, workerId: 'worker' });
  await expect(executor.execute(f.input)).rejects.toThrow('Lost result response');
  expect(await executor.execute(f.input)).toEqual({ status: 'verifying' });
  expect(f.suggestionRuntime.suggest).toHaveBeenCalledTimes(1); expect(f.dispatch).toHaveBeenCalledTimes(1);
  expect(f.journal.confirm).toHaveBeenCalledTimes(1);
});

test.each(['runId', 'attemptId', 'workerId', 'targetDigest', 'contextBundleDigest', 'budgetReservationId', 'operation'])('a saved result with different %s never grants another invocation', async (field) => {
  const f = fixture();
  f.checkpoint.mockImplementation(async (_id, raw) => { if ((raw as { status: string }).status === 'verifying') throw new Error('Transport failure'); });
  const executor = createPreparationExecutor({ ...f, workerId: 'worker' });
  await expect(executor.execute(f.input)).rejects.toThrow('Transport failure');
  const saved = f.journal.confirm.mock.calls[0]![1] as Record<string, unknown>;
  f.setStored({ ...saved, [field]: 'different' });
  expect(await executor.execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.suggestionRuntime.suggest).toHaveBeenCalledTimes(1); expect(f.dispatch).toHaveBeenCalledTimes(1);
});

test('a missing journal after dispatch never repeats suggestion work', async () => {
  const f = fixture(); await f.dispatch('run', { fencingGeneration: 1, workerId: 'worker' }, 'dispatch');
  expect(await createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.suggestionRuntime.suggest).not.toHaveBeenCalled(); expect(f.journal.confirm).not.toHaveBeenCalled();
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('executionStopped');
});

test('an unchanged result survives response loss as an explicit stopped outcome without another invocation', async () => {
  const f = fixture(); f.suggestionRuntime.suggest = vi.fn(async () => ({ ...result, replacement: f.target.anchor.expectedText }));
  let first = true;
  f.checkpoint.mockImplementation(async (_id, raw) => { if (first) { first = false; throw new Error('Lost no-change checkpoint'); } f.state.run.status = (raw as { status: string }).status; });
  const executor = createPreparationExecutor({ ...f, workerId: 'worker' });
  await expect(executor.execute(f.input)).rejects.toThrow('Lost no-change checkpoint');
  expect(await executor.execute(f.input)).toEqual({ status: 'blocked' });
  expect(f.suggestionRuntime.suggest).toHaveBeenCalledTimes(1); expect(f.dispatch).toHaveBeenCalledTimes(1); expect(f.journal.confirm).toHaveBeenCalledTimes(1);
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'blocked', executionStopped: true, runtime: result.runtime, usage: { costMinor: null } });
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('suggestion');
});

test('a fixed deadline aborts suggestion generation without publishing or inventing known cost', async () => {
  vi.useFakeTimers(); const f = fixture(1000);
  f.suggestionRuntime.suggest = vi.fn(async (_input, signal) => new Promise<SuggestionRuntimeResult>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const pending = createPreparationExecutor({ ...f, workerId: 'worker' }).execute(f.input);
  await vi.advanceTimersByTimeAsync(1001);
  expect(await pending).toEqual({ status: 'blocked' }); expect(f.suggestionRuntime.suggest).toHaveBeenCalledTimes(1);
  expect(f.journal.confirm).not.toHaveBeenCalled();
  expect(f.checkpoint.mock.calls.some(([, raw]) => (raw as { status: string }).status === 'verifying')).toBe(false);
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).not.toHaveProperty('usage');
  expect(f.checkpoint.mock.calls.at(-1)?.[1]).toHaveProperty('executionStopped', true);
});
