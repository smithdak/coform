import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
import { ContextBundleSchema, disciplineTemplate, type SubscriptionConnectionRef } from '../../packages/contracts/src/index.js';
import { createSubscriptionRuntimes } from '../../packages/runtime-subscription/src/index.js';
import { assertSubscriptionWorkerBinding, SubscriptionWorkerConfigurationSchema, type SubscriptionWorker, type SubscriptionWorkerConfiguration } from '../../packages/subscription-worker/src/index.js';
import { subscriptionSchedulingProfile as profile } from './subscription-scheduling-profile.js';

export type SubscriptionSchedulingEvent = { type: 'provider-started' | 'provider-returned'; runId: string; workItemId: string; at: string; delayMs: number; connection: SubscriptionConnectionRef };

/** Production subscription runtime/worker binding; only account observation, credential and HTTP transport are synthetic. No fetch escapes this adapter. */
export function subscriptionSchedulingWorker(options: {
  declaration: SubscriptionWorkerConfiguration;
  interruptedWorkId: string;
  emit(event: SubscriptionSchedulingEvent): void;
  waitForOverlap?(event: SubscriptionSchedulingEvent, signal: AbortSignal): Promise<void>;
}): SubscriptionWorker {
  const declaration = SubscriptionWorkerConfigurationSchema.parse(options.declaration);
  return {
    assertBinding(binding) { assertSubscriptionWorkerBinding(declaration, binding); },
    async observe(connection) {
      assert.ok(declaration.connections.some(row => JSON.stringify(row.connection) === JSON.stringify(connection)));
      return { connection, status: 'ready', planUsageEnabled: true };
    },
    runtimes(input) {
      assertSubscriptionWorkerBinding(declaration, input.binding);
      const connection = structuredClone(input.binding.connection);
      const authorize = async () => { assertSubscriptionWorkerBinding(declaration, input.binding); await input.authorize(); };
      return createSubscriptionRuntimes({
        model: input.binding.model, expectedConnection: connection, deadlineAt: input.deadlineAt, authorize,
        credential: async signal => { signal.throwIfAborted(); await authorize(); return { accessToken: 'synthetic-scheduling-no-live-account', connection }; },
      }, { fetch: async (url, init) => {
        assert.equal(init?.redirect, 'manual'); assert.ok(init.signal); const signal = init.signal;
        assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer synthetic-scheduling-no-live-account');
        if (String(url) === 'https://api.openai.com/v1/models') {
          assert.equal(init.method, 'GET'); return Response.json({ models: [{ slug: input.binding.model, display_name: 'Synthetic subscription scheduler', visibility: 'list' }] });
        }
        assert.equal(String(url), 'https://api.openai.com/v1/responses', 'Every other provider/network destination is refused');
        assert.equal(init.method, 'POST');
        const body = z.object({ model: z.literal(input.binding.model), store: z.literal(false), stream: z.literal(true), instructions: z.string(), input: z.array(z.object({ role: z.literal('user'), content: z.string() })).length(1) }).passthrough().parse(JSON.parse(String(init.body)));
        for (const key of ['max_output_tokens', 'max_tokens', 'tools', 'previous_response_id']) assert.equal(body[key], undefined);
        const request = z.object({ title: z.string(), contextBundle: ContextBundleSchema }).parse(JSON.parse(body.input[0]!.content));
        const bundle = request.contextBundle; assert.ok(bundle.documentProfile);
        assert.deepEqual(bundle.scope, input.binding.scope);
        const delayMs = bundle.workItemId === options.interruptedWorkId ? profile.interruptedDelayMs : 80 + Number.parseInt(bundle.workItemId.replaceAll('-', '').slice(-2), 16) % 3 * 80;
        const event: SubscriptionSchedulingEvent = { type: 'provider-started', runId: bundle.runId, workItemId: bundle.workItemId, at: new Date().toISOString(), delayMs, connection };
        options.emit(event); await options.waitForOverlap?.(event, signal); await pause(delayMs, undefined, { signal });
        const document = disciplineTemplate(bundle.documentProfile, request.title);
        for (const section of document.sections) section.claims = [{ kind: 'unknown', text: 'Synthetic scheduling output; substantive human requirements remain unresolved.', citations: [] }];
        options.emit({ ...event, type: 'provider-returned', at: new Date().toISOString() });
        return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { id: `resp_${bundle.runId.replaceAll('-', '')}`, model: input.binding.model, status: 'completed', output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(document) }] }], usage: { input_tokens: 100, output_tokens: 60 } } })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
      } });
    },
  };
}
