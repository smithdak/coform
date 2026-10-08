import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { ContextManifestSchema, disciplineMediaType, documentProfiles } from '@coform/contracts';
import { createSubscriptionRuntimes, listSubscriptionModels, type SubscriptionRuntimeConfiguration } from './index.js';

const connection = { id: 'connection', ownerId: 'owner', revision: 1, digest: 'a'.repeat(64) };
const model = 'selected-subscription-model';
const signal = () => new AbortController().signal;
function config(): SubscriptionRuntimeConfiguration {
  return { model, expectedConnection: connection, credential: vi.fn(async () => ({ accessToken: 'synthetic-token-not-an-account', connection })),
    authorize: vi.fn(async () => {}), deadlineAt: new Date(Date.now() + 120_000).toISOString(), maxSteps: 6, onResponse: vi.fn(async () => {}) };
}
function bundle(profile?: 'discovery@1') {
  const manifest = ContextManifestSchema.parse({ id: 'context', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, runId: 'run', workItemId: 'work', workRevision: 1, actor: { id: 'agent', kind: 'agent' }, issuedBy: { id: 'owner', kind: 'human' }, objective: 'Implement accepted requirements', sources: [], omissions: [], retrieval: { version: 'explicit-sources-v1', maxCharacters: 60_000 }, createdAt: '2026-10-08T00:00:00.000Z', ...(profile ? { documentProfile: profile } : {}) });
  return { ...manifest, digest: createHash('sha256').update(JSON.stringify(manifest)).digest('hex') };
}
const message = (text: string) => ({ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });
const call = (name: string, args: unknown, id = 'call_1') => ({ type: 'function_call', id: `fc_${id}`, call_id: id, namespace: 'coform', name, arguments: JSON.stringify(args), status: 'completed' });
const completed = (output: unknown[], id = 'resp_test', observed: { input_tokens?: number; output_tokens?: number } | null = { input_tokens: 10, output_tokens: 20 }) => ({ type: 'response.completed', response: { id, model, status: 'completed', output, usage: observed } });
function stream(events: unknown[], fragmented = false) {
  const body = events.map(event => `event: ${String((event as { type: string }).type)}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join('');
  const bytes = new TextEncoder().encode(body);
  return new Response(new ReadableStream<Uint8Array>({ start(controller) {
    if (fragmented) for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7)); else controller.enqueue(bytes);
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}
function transport(responses: Array<Response | (() => Response)>) {
  const requests: { url: string; init: RequestInit; body?: Record<string, unknown> }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init = {}) => {
    requests.push({ url: String(url), init, ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    if (String(url).endsWith('/models')) return Response.json({ models: [{ slug: model, display_name: 'Selected account model', visibility: 'list' }, { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hide' }] });
    const response = responses.shift(); if (!response) throw new Error('Unexpected extra inference'); return typeof response === 'function' ? response() : response;
  });
  return { fetch, requests, inference: () => requests.filter(request => request.url.endsWith('/responses')) };
}
function engineeringInput() { return { contextBundle: bundle(), allowedPaths: ['src/client.js'], authorize: vi.fn(async () => {}), execute: vi.fn(async (_action: unknown): Promise<unknown> => ({ digest: 'b'.repeat(64), body: 'existing source' })) }; }

test('streams a completed document only using the selected account catalog and allowed request fields', async () => {
  const api = transport([stream([{ type: 'response.output_text.delta', delta: 'untrusted partial' }, completed([message('Reviewable draft')])], true)]);
  const options = config(); const input = bundle();
  const result = await createSubscriptionRuntimes(options, api).preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal());
  expect(result).toMatchObject({ body: 'Reviewable draft', runtime: `openai-chatgpt-plan:${model}`, usage: { inputTokens: 10, outputTokens: 20, costMinor: null } });
  expect(api.requests.map(request => [request.url, request.init.method])).toEqual([['https://api.openai.com/v1/models', 'GET'], ['https://api.openai.com/v1/responses', 'POST']]);
  expect(api.inference()[0]!.body).toMatchObject({ model, stream: true, store: false, input: [{ role: 'user' }] });
  expect(Object.keys(api.inference()[0]!.body!).sort()).toEqual(['include', 'input', 'instructions', 'model', 'store', 'stream']);
  expect(api.requests.every(request => request.init.redirect === 'manual')).toBe(true);
  expect(options.onResponse).toHaveBeenLastCalledWith({ requestIndex: 1, responseId: 'resp_test', status: 'completed', inputTokens: 10, outputTokens: 20, costMinor: null });
});

test('engineering uses only namespaced broker calls and carries encrypted reasoning within this attempt', async () => {
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque-current-attempt-only' };
  const api = transport([
    stream([completed([reasoning, call('readFiles', { paths: ['src/client.js'] })], 'resp_read')]),
    stream([completed([call('applyChanges', { edits: [{ path: 'src/client.js', expectedDigest: 'b'.repeat(64), content: 'updated' }] }, 'call_2')], 'resp_edit')]),
    stream([completed([message('Implemented; verification remains pending.')], 'resp_final')]),
  ]);
  const input = engineeringInput();
  const result = await createSubscriptionRuntimes(config(), api).engineering.generate(input, signal());
  expect(result).toMatchObject({ steps: 3, usage: { inputTokens: 30, outputTokens: 60, costMinor: null } });
  expect(input.execute.mock.calls.map(([action]) => action)).toEqual([{ operation: 'repository.readFiles', paths: ['src/client.js'] }, { operation: 'workspace.applyChanges', edits: [{ path: 'src/client.js', expectedDigest: 'b'.repeat(64), content: 'updated' }] }]);
  expect(api.inference()[0]!.body!['tools']).toMatchObject([{ type: 'namespace', name: 'coform', tools: [{ type: 'function', name: 'readFiles' }, { type: 'function', name: 'applyChanges' }] }]);
  expect(api.inference()[1]!.body!['input']).toContainEqual(reasoning);
  expect(api.inference()[1]!.body!['input']).toContainEqual({ type: 'function_call_output', call_id: 'call_1', output: JSON.stringify({ digest: 'b'.repeat(64), body: 'existing source' }) });
  for (const request of api.inference()) expect(Object.keys(request.body!).sort()).toEqual(['include', 'input', 'instructions', 'model', 'store', 'stream', 'tools']);
});

test.each(['response.failed', 'response.incomplete'])('partial tool deltas followed by %s cannot execute a tool', async type => {
  const api = transport([stream([{ type: 'response.output_item.added', item: call('applyChanges', { edits: [] }) }, { type, response: { id: 'resp_failure', model, error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'private provider diagnostic' } } }])]);
  const input = engineeringInput();
  await expect(createSubscriptionRuntimes(config(), api).engineering.generate(input, signal())).rejects.toThrow(type === 'response.failed' ? 'subscription_sharing_usage_limit_exceeded' : 'RESPONSE_INCOMPLETE');
  expect(input.execute).not.toHaveBeenCalled(); expect(api.inference()).toHaveLength(1);
});

test('EOF without completed, or a failure after completed, never publishes partial output', async () => {
  for (const events of [[{ type: 'response.output_text.delta', delta: 'partial' }], [completed([message('seemingly complete')]), { type: 'error', code: 'subscription_sharing_usage_unavailable' }]]) {
    const api = transport([stream(events)]); const input = bundle();
    await expect(createSubscriptionRuntimes(config(), api).preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal())).rejects.toThrow();
    expect(api.inference()).toHaveLength(1);
  }
});

test('redirect, authentication failure, usage limit, and transport errors never retry or fall back', async () => {
  for (const status of [302, 401, 403, 429, 500]) {
    const api = transport([new Response('secret token or provider body', { status, headers: { Location: 'https://other.invalid/' } })]); const input = bundle();
    const error = await createSubscriptionRuntimes(config(), api).preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal()).catch(error => error as Error);
    expect(String(error)).not.toContain('secret token'); expect(String(error)).not.toContain('provider body'); expect(api.inference()).toHaveLength(1);
  }
});

test('current catalog denial prevents inference, and model choices retain provider order', async () => {
  const api = transport([]); expect(await listSubscriptionModels(config(), signal(), api)).toEqual([{ id: model, label: 'Selected account model' }]);
  const input = bundle(); await expect(createSubscriptionRuntimes({ ...config(), model: 'not-in-this-account' }, api).preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal())).rejects.toThrow('MODEL_UNAVAILABLE');
  expect(api.inference()).toHaveLength(0);
});

test('credential rotation cannot silently switch the admitted account or authority', async () => {
  const api = transport([]); const input = bundle(); const options = config();
  options.credential = async () => ({ accessToken: 'synthetic-other-account', connection: { ...connection, revision: 2 } });
  await expect(createSubscriptionRuntimes(options, api).preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal())).rejects.toThrow('CONNECTION_CHANGED');
  expect(api.requests).toHaveLength(0);
});

test('current authority revocation after completed inference denies broker effects and another request', async () => {
  const options = config();
  const api = transport([() => { options.authorize = async () => { throw new Error('revoked'); }; return stream([completed([call('applyChanges', { edits: [{ path: 'src/client.js', expectedDigest: 'b'.repeat(64), content: 'modified' }] })])]); }]);
  // Callback closure models a changing database authority, not mutable factory configuration.
  const authorize = vi.fn(async () => options.authorize()); const input = engineeringInput();
  await expect(createSubscriptionRuntimes({ ...options, authorize }, api).engineering.generate(input, signal())).rejects.toThrow();
  expect(input.execute).not.toHaveBeenCalled(); expect(api.inference()).toHaveLength(1);
});

test.each([
  call('readFiles', { paths: ['operator/secrets'] }),
  { ...call('readFiles', { paths: ['src/client.js'] }), namespace: 'other' },
  { ...call('readFiles', { paths: ['src/client.js'] }), name: 'shell' },
])('unapproved path, namespace, or tool is refused before a broker action', async item => {
  const api = transport([stream([completed([item])])]); const input = engineeringInput();
  await expect(createSubscriptionRuntimes(config(), api).engineering.generate(input, signal())).rejects.toThrow(); expect(input.execute).not.toHaveBeenCalled();
});

test('the step cap does not execute an unfinished final-step tool call', async () => {
  const api = transport([stream([completed([call('readFiles', { paths: ['src/client.js'] })])])]); const input = engineeringInput();
  await expect(createSubscriptionRuntimes({ ...config(), maxSteps: 1 }, api).engineering.generate(input, signal())).rejects.toThrow('STEP_LIMIT');
  expect(input.execute).not.toHaveBeenCalled(); expect(api.inference()).toHaveLength(1);
});

test('response byte bounds and oversized tool results abort without a further inference', async () => {
  const api = transport([stream([completed([message('x'.repeat(1500))])])]); const input = bundle();
  await expect(createSubscriptionRuntimes({ ...config(), maxResponseBytes: 1024 }, api).preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal())).rejects.toThrow('RESPONSE_BYTE_LIMIT');
  const other = transport([stream([completed([call('readFiles', { paths: ['src/client.js'] })])])]); const engineering = engineeringInput(); engineering.execute.mockResolvedValue({ body: 'x'.repeat(500_001) });
  await expect(createSubscriptionRuntimes(config(), other).engineering.generate(engineering, signal())).rejects.toThrow('TOOL_RESULT_LIMIT'); expect(other.inference()).toHaveLength(1);
});

test('unknown token observations remain absent rather than becoming zero', async () => {
  const api = transport([stream([completed([call('readFiles', { paths: ['src/client.js'] })], 'resp_1', null)]), stream([completed([message('Done')], 'resp_2')])]);
  const result = await createSubscriptionRuntimes(config(), api).engineering.generate(engineeringInput(), signal());
  expect(result.usage).toEqual({ costMinor: null });
});

test('an admitted factory cannot issue a second user invocation after success or failure', async () => {
  const api = transport([stream([completed([message('Draft')])])]); const runtime = createSubscriptionRuntimes(config(), api); const input = bundle();
  await runtime.preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal());
  await expect(runtime.preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal())).rejects.toThrow('ATTEMPT_ALREADY_USED');
  expect(api.inference()).toHaveLength(1);
});

test('structured discipline output is validated against its exact profile and citations', async () => {
  const body = { schemaVersion: 1, profile: 'discovery@1', title: 'Discovery', sections: documentProfiles['discovery@1'].sections.map(section => ({ id: section.id, claims: [{ kind: 'unknown', text: 'Current evidence does not establish this.', citations: [] }] })) };
  const input = bundle('discovery@1'); const api = transport([stream([completed([message(JSON.stringify(body))])])]);
  const result = await createSubscriptionRuntimes(config(), api).preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal());
  expect(result.mediaType).toBe(disciplineMediaType); expect(JSON.parse(result.body)).toEqual(body);
  expect(api.inference()[0]!.body!['text']).toMatchObject({ format: { type: 'json_schema', strict: true } });
});

test('participation has no tools and accepts only the exact hashed shared context', async () => {
  const context = { agent: { id: 'agent', name: 'Analyst', role: 'Research' }, channelName: 'General', messages: [{ id: 'message', revision: 1, authorName: 'Owner', body: 'Explain this task.' }], omittedMessages: 0 };
  const contextDigest = createHash('sha256').update(JSON.stringify(context)).digest('hex');
  const api = transport([stream([completed([message('Here is the proposed approach.')])])]);
  const result = await createSubscriptionRuntimes(config(), api).participation.respond({ context, contextDigest }, signal());
  expect(result.body).toBe('Here is the proposed approach.'); expect(api.inference()[0]!.body).not.toHaveProperty('tools');
  const other = transport([]); await expect(createSubscriptionRuntimes(config(), other).participation.respond({ context, contextDigest: '0'.repeat(64) }, signal())).rejects.toThrow('CONTEXT_CHANGED'); expect(other.requests).toHaveLength(0);
});

test('a structured suggestion proposes exact replacement text without editing or granting authority', async () => {
  const context = bundle(); const input = { objective: context.objective, contextBundle: context, selectedText: 'Verbose original text', instruction: 'Make this concise.' };
  const api = transport([stream([completed([message(JSON.stringify({ replacement: 'Concise text', reason: 'Removes redundant wording.' }))])])]);
  expect(await createSubscriptionRuntimes(config(), api).suggestion.suggest(input, signal())).toMatchObject({ replacement: 'Concise text', reason: 'Removes redundant wording.', runtime: `openai-chatgpt-plan:${model}`, usage: { costMinor: null } });
  expect(api.inference()[0]!.body).not.toHaveProperty('tools');
  expect(api.inference()[0]!.body!['text']).toMatchObject({ format: { type: 'json_schema', name: 'document_suggestion', strict: true } });
  const invalid = transport([stream([completed([message(JSON.stringify({ replacement: 'other', reason: 'Change', documentId: 'not-authorized' }))])])]);
  await expect(createSubscriptionRuntimes(config(), invalid).suggestion.suggest(input, signal())).rejects.toThrow();
});

test('pre-cancellation and expiry prevent any credential, catalog, or inference request', async () => {
  const controller = new AbortController(); controller.abort(); const api = transport([]); const options = config(); const context = bundle();
  await expect(createSubscriptionRuntimes(options, api).preparation.prepare({ title: 'Task', objective: context.objective, contextBundle: context }, controller.signal)).rejects.toThrow();
  await expect(createSubscriptionRuntimes({ ...options, deadlineAt: new Date(Date.now() - 1).toISOString() }, api).preparation.prepare({ title: 'Task', objective: context.objective, contextBundle: context }, signal())).rejects.toThrow('DEADLINE_EXPIRED');
  expect(options.credential).not.toHaveBeenCalled(); expect(api.requests).toHaveLength(0);
});

test('the fixed invocation deadline aborts model-catalog lookup before its separate ten-second ceiling', async () => {
  let aborted = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); }, { once: true });
  }));
  const options = { ...config(), deadlineAt: new Date(Date.now() + 30).toISOString() }; const context = bundle();
  await expect(createSubscriptionRuntimes(options, { fetch }).preparation.prepare({ title: 'Task', objective: context.objective, contextBundle: context }, signal())).rejects.toThrow();
  expect(aborted).toBe(true); expect(fetch).toHaveBeenCalledTimes(1);
});

test('a cancelled partial SSE response retains unknown usage and never publishes or retries', async () => {
  const controller = new AbortController(); const options = config(); let cancelled = false;
  const api = transport([() => new Response(new ReadableStream<Uint8Array>({ start(stream) {
    stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_interrupted', model } })}\n\n`));
    setTimeout(() => { controller.abort(); stream.error(new Error('aborted private diagnostics')); }, 5);
  }, cancel() { cancelled = true; } }), { headers: { 'Content-Type': 'text/event-stream' } })]);
  const input = engineeringInput();
  await expect(createSubscriptionRuntimes(options, api).engineering.generate(input, controller.signal)).rejects.toThrow('EXECUTION_INTERRUPTED');
  expect(options.onResponse).toHaveBeenLastCalledWith({ requestIndex: 1, responseId: 'resp_interrupted', status: 'unknown', costMinor: null });
  expect(input.execute).not.toHaveBeenCalled(); expect(api.inference()).toHaveLength(1);
  // The stream errored before teardown; its cancel hook is not a remote-stop proof.
  expect(cancelled).toBe(false);
});

test('changed response IDs and actual model identities are refused without returning content', async () => {
  for (const events of [
    [{ type: 'response.created', response: { id: 'resp_first', model } }, completed([message('wrong response')], 'resp_other')],
    [{ ...completed([message('wrong model')]), response: { ...completed([]).response, model: 'other-model' } }],
  ]) {
    const api = transport([stream(events)]); const input = bundle();
    await expect(createSubscriptionRuntimes(config(), api).preparation.prepare({ title: 'Task', objective: input.objective, contextBundle: input }, signal())).rejects.toThrow();
    expect(api.inference()).toHaveLength(1);
  }
});

test('tool JSON schema has required exact edit digest including null and no open object keys', async () => {
  const api = transport([stream([completed([message('No patch')])])]);
  await createSubscriptionRuntimes(config(), api).engineering.generate(engineeringInput(), signal());
  const tools = api.inference()[0]!.body!['tools'] as Array<{ tools: Array<{ parameters: { required: string[]; properties: { edits: { items: { required: string[]; additionalProperties: boolean; properties: { expectedDigest: unknown } } } } } }> }>;
  const edits = tools[0]!.tools[1]!.parameters;
  expect(edits.required).toEqual(['edits']);
  expect(edits.properties.edits.items.required).toEqual(['path', 'expectedDigest', 'content']);
  expect(edits.properties.edits.items.additionalProperties).toBe(false);
  expect(edits.properties.edits.items.properties.expectedDigest).toMatchObject({ anyOf: [expect.any(Object), { type: 'null' }] });
});
