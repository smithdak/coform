import assert from 'node:assert/strict';
import { z } from 'zod';
import { createRequire } from 'node:module';
import { setTimeout as pause } from 'node:timers/promises';
import { ContextBundleSchema, disciplineTemplate } from '../packages/contracts/src/index.js';
import { createPreparationRuntime } from '../packages/runtime-api/src/index.js';

const require = createRequire(new URL('../packages/runtime-api/package.json', import.meta.url));
const { MockLanguageModelV3 } = require('ai/test') as typeof import('../packages/runtime-api/node_modules/ai/dist/test/index.js');
export type SchedulingProviderEvent = { type: 'provider-started' | 'provider-returned'; runId: string; workItemId: string; at: string; delayMs: number };
/** Real installed SDK request/structured-output path; the model transport is synthetic and has no network. */
export function schedulingProvider(options: { uncertainWorkIds: string[]; emit(event: SchedulingProviderEvent): void; waitForOverlap?(event: SchedulingProviderEvent, signal?: AbortSignal): Promise<void> }) {
  const model = new MockLanguageModelV3({ async doGenerate(raw: unknown) {
    const input = z.object({ maxOutputTokens: z.number(), tools: z.array(z.unknown()).optional(), abortSignal: z.instanceof(AbortSignal).optional(), prompt: z.array(z.object({ role: z.string(), content: z.unknown() })) }).parse(raw);
    assert.equal(input.maxOutputTokens, 4096); assert.equal(input.tools?.length ?? 0, 0);
    const message = input.prompt.findLast(value => value.role === 'user'); assert.ok(message);
    const parts = z.array(z.object({ type: z.string(), text: z.string().optional() })).parse(message.content);
    const part = parts.find(value => value.type === 'text'); assert.ok(part?.type === 'text');
    const request = JSON.parse(z.string().parse(part.text)) as { title: string; contextBundle: unknown };
    const bundle = ContextBundleSchema.parse(request.contextBundle); assert.ok(bundle.documentProfile);
    const delayMs = options.uncertainWorkIds.includes(bundle.workItemId) ? 30_000 : 80 + Number.parseInt(bundle.workItemId.replaceAll('-', '').slice(-2), 16) % 3 * 80;
    const started: SchedulingProviderEvent = { type: 'provider-started', runId: bundle.runId, workItemId: bundle.workItemId, at: new Date().toISOString(), delayMs };
    options.emit(started);
    await options.waitForOverlap?.(started, input.abortSignal);
    await pause(delayMs, undefined, input.abortSignal ? { signal: input.abortSignal } : {});
    const output = disciplineTemplate(bundle.documentProfile, request.title);
    for (const section of output.sections) section.claims = [{ kind: 'unknown', text: 'This synthetic scheduling rehearsal exercises bounded document delivery. A stakeholder must resolve the remaining substantive questions.', citations: [] }];
    options.emit({ type: 'provider-returned', runId: bundle.runId, workItemId: bundle.workItemId, at: new Date().toISOString(), delayMs });
    return { content: [{ type: 'text', text: JSON.stringify(output) }], finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 60, text: 60, reasoning: undefined } }, warnings: [] };
  } });
  return createPreparationRuntime({ apiKey: 'synthetic-scheduling-no-live-key', model: 'synthetic-scheduling-v1' }, { model });
}
