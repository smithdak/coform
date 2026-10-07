import { expect, test, vi } from 'vitest';
import { MockLanguageModelV3 } from 'ai/test';
import { ContextManifestSchema } from '@coform/contracts';
import { createEngineeringProviderRuntime } from './engineering.js';

const config = { provider: 'openai' as const, model: 'explicit-test-model', maxSteps: 4, maxOutputTokens: 512, reservationMinor: 50, apiKey: 'injected-test-only' };
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 20, text: 20, reasoning: undefined } };
const text = () => ({ content: [{ type: 'text' as const, text: 'Implemented the requested change; independent checks remain pending.' }], finishReason: { unified: 'stop' as const, raw: undefined }, usage, warnings: [] });
const call = (toolName: string, input: unknown, id = 'call-1') => ({ content: [{ type: 'tool-call' as const, toolCallId: id, toolName, input: JSON.stringify(input) }], finishReason: { unified: 'tool-calls' as const, raw: undefined }, usage, warnings: [] });
function input() {
  const manifest = ContextManifestSchema.parse({ id: 'context', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, runId: 'run', workItemId: 'work', workRevision: 1, actor: { id: 'agent', kind: 'agent' }, issuedBy: { id: 'human', kind: 'human' }, objective: 'Implement accepted requirements', sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: '2026-09-09T13:00:00.000Z' });
  return { contextBundle: { ...manifest, digest: 'a'.repeat(64) }, allowedPaths: ['src/client.js'], authorize: vi.fn(async () => {}), execute: vi.fn(async (_action: unknown): Promise<unknown> => ({ digest: 'b'.repeat(64) })) };
}
test('runs real SDK tool sequencing through only file tools and reports tokens without inventing price', async () => {
  const model = new MockLanguageModelV3({ doGenerate: [call('readFiles', { paths: ['src/client.js'] }), call('applyChanges', { edits: [{ path: 'src/client.js', expectedDigest: 'b'.repeat(64), content: 'changed' }] }, 'call-2'), text()] });
  const request = input();
  const result = await createEngineeringProviderRuntime(config, { model }).generate(request, new AbortController().signal);
  expect(result).toMatchObject({ steps: 3, usage: { inputTokens: 30, outputTokens: 60, costMinor: null } });
  expect(request.execute.mock.calls.map(([action]) => action)).toEqual([{ operation: 'repository.readFiles', paths: ['src/client.js'] }, { operation: 'workspace.applyChanges', edits: [{ path: 'src/client.js', expectedDigest: 'b'.repeat(64), content: 'changed' }] }]);
  expect(request.authorize).toHaveBeenCalledTimes(5);
  expect(model.doGenerateCalls[0]!.tools?.map((tool) => tool.name)).toEqual(['readFiles', 'applyChanges']);
  expect(model.doGenerateCalls.every((step) => step.maxOutputTokens === 512)).toBe(true);
});
test('revocation before a subsequent provider request stops the loop and denies file effects', async () => {
  const model = new MockLanguageModelV3({ doGenerate: [call('readFiles', { paths: ['src/client.js'] }), text()] });
  const request = input(); request.authorize.mockRejectedValueOnce(new Error('Membership revoked'));
  await expect(createEngineeringProviderRuntime(config, { model }).generate(request, new AbortController().signal)).rejects.toThrow('Membership revoked');
  expect(model.doGenerateCalls).toHaveLength(0); expect(request.execute).not.toHaveBeenCalled();
});
test('tool denial is fatal even when SDK represents it as a tool error', async () => {
  const model = new MockLanguageModelV3({ doGenerate: [call('readFiles', { paths: ['operator/secrets'] }), text()] });
  const request = input();
  await expect(createEngineeringProviderRuntime(config, { model }).generate(request, new AbortController().signal)).rejects.toThrow('approved file policy');
  expect(model.doGenerateCalls).toHaveLength(1); expect(request.execute).not.toHaveBeenCalled();
});
test('truncated tool loops and pre-cancelled execution cannot return a completed change', async () => {
  const model = new MockLanguageModelV3({ doGenerate: call('readFiles', { paths: ['src/client.js'] }) });
  await expect(createEngineeringProviderRuntime({ ...config, maxSteps: 1 }, { model }).generate(input(), new AbortController().signal)).rejects.toThrow('did not finish');
  const cancelled = new AbortController(); cancelled.abort(new Error('Cancelled'));
  await expect(createEngineeringProviderRuntime(config, { model }).generate(input(), cancelled.signal)).rejects.toThrow('Cancelled');
  expect(model.doGenerateCalls).toHaveLength(1);
});
test('large tool output cannot cause a further unbounded provider request', async () => {
  const model = new MockLanguageModelV3({ doGenerate: [call('readFiles', { paths: ['src/client.js'] }), text()] });
  const request = input(); request.execute.mockResolvedValue({ content: 'x'.repeat(500_001) });
  await expect(createEngineeringProviderRuntime(config, { model }).generate(request, new AbortController().signal)).rejects.toThrow('context allowance');
  expect(model.doGenerateCalls).toHaveLength(1);
});
