import { z } from 'zod';
import { SubscriptionConnectionRefSchema, SubscriptionModelSchema } from '@coform/contracts';
import { fail, SubscriptionRuntimeError, type SubscriptionAccountAccess, type SubscriptionResponseObservation, type SubscriptionRuntimeConfiguration, type SubscriptionTransportDependencies } from './types.js';

const endpoint = 'https://api.openai.com/v1';
const connectionSchema = SubscriptionConnectionRefSchema;
const responseId = z.string().regex(/^resp_[A-Za-z0-9_-]{1,200}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const usageSchema = z.object({ input_tokens: count.optional(), output_tokens: count.optional() });
const responseSchema = z.object({ id: responseId, model: z.string().min(1).max(200), status: z.literal('completed'), output: z.array(z.record(z.string(), z.unknown())).max(64), usage: usageSchema.nullish() });
export type SubscriptionResponse = z.infer<typeof responseSchema>;
export type ResponseInput = Record<string, unknown>;
export interface SubscriptionRequest { input: ResponseInput[]; instructions: string; tools?: unknown[]; text?: unknown }

function safeConnection(access: SubscriptionAccountAccess) { return connectionSchema.parse(structuredClone(access.expectedConnection)); }
async function bearer(access: SubscriptionAccountAccess, signal: AbortSignal, now: () => number) {
  const expected = safeConnection(access);
  signal.throwIfAborted();
  await access.authorize(); signal.throwIfAborted();
  let value;
  try { value = await access.credential(signal); } catch { return fail('CONNECTION_UNAVAILABLE'); }
  signal.throwIfAborted();
  const actual = connectionSchema.safeParse(value.connection);
  if (!actual.success || JSON.stringify(actual.data) !== JSON.stringify(expected)) return fail('CONNECTION_CHANGED');
  if (typeof value.accessToken !== 'string' || !value.accessToken || /\s/.test(value.accessToken) || value.accessToken.length > 32_768) return fail('CONNECTION_UNAVAILABLE');
  if (value.expiresAt !== undefined && (!Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= now())) return fail('CONNECTION_EXPIRED');
  // A refresh can take time. Recheck the original execution immediately before fetch.
  await access.authorize(); signal.throwIfAborted();
  return value.accessToken;
}
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const errorCodes = new Set(['subscription_sharing_usage_limit_exceeded', 'subscription_sharing_usage_unavailable', 'invalid_token', 'insufficient_scope', 'model_not_found']);
function failureCode(value: unknown): string { const code = object(value)['code']; return typeof code === 'string' && errorCodes.has(code) ? code : 'RESPONSE_FAILED'; }

/** No retry, configurable URL, provider fallback, storage, or secret-bearing diagnostic output. */
export function createSubscriptionTransport(raw: SubscriptionRuntimeConfiguration, dependencies: SubscriptionTransportDependencies = {}) {
  const expectedConnection = safeConnection(raw);
  const config = { ...raw, expectedConnection };
  const now = dependencies.now ?? Date.now, fetch = dependencies.fetch ?? globalThis.fetch;
  const deadline = Date.parse(config.deadlineAt);
  const model = SubscriptionModelSchema.parse(config.model);
  const maxResponseBytes = z.number().int().min(1024).max(5_000_000).parse(config.maxResponseBytes ?? 1_000_000);
  if (!Number.isFinite(deadline) || deadline - now() > 120_000) fail('INVALID_DEADLINE');
  let requests = 0;
  function current(signal: AbortSignal) { signal.throwIfAborted(); if (!Number.isFinite(deadline) || now() >= deadline) fail('DEADLINE_EXPIRED'); }
  async function request(input: SubscriptionRequest, parentSignal: AbortSignal): Promise<SubscriptionResponse> {
    current(parentSignal);
    if (++requests > 12) return fail('STEP_LIMIT');
    const requestIndex = requests;
    const body = JSON.stringify({ model, input: input.input, instructions: input.instructions, store: false, stream: true, include: ['reasoning.encrypted_content'],
      ...(input.tools ? { tools: input.tools } : {}), ...(input.text ? { text: input.text } : {}) });
    if (Buffer.byteLength(body) > 500_000) return fail('CONTEXT_LIMIT');
    const controller = new AbortController();
    const signal = AbortSignal.any([parentSignal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - now()));
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let id: string | undefined, terminal = false, completed: SubscriptionResponse | undefined;
    const observe = async (status: SubscriptionResponseObservation['status'], usage?: SubscriptionResponse['usage']) => {
      await config.onResponse?.({ requestIndex, ...(id ? { responseId: id } : {}), status,
        ...(usage?.input_tokens === undefined ? {} : { inputTokens: usage.input_tokens }),
        ...(usage?.output_tokens === undefined ? {} : { outputTokens: usage.output_tokens }), costMinor: null });
    };
    try {
      const token = await bearer(config, signal, now); current(signal);
      const response = await fetch(`${endpoint}/responses`, { method: 'POST', redirect: 'manual', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body, signal });
      current(signal);
      if (!response.ok) {
        await response.body?.cancel();
        return fail(response.status === 401 ? 'CONNECTION_EXPIRED' : response.status === 403 ? 'CONNECTION_DENIED' : response.status === 429 ? 'SUBSCRIPTION_LIMIT' : response.status >= 300 && response.status < 400 ? 'REDIRECT_DENIED' : 'HTTP_REJECTED');
      }
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream') || !response.body) { await response.body?.cancel(); return fail('INVALID_STREAM'); }
      reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let bytes = 0, buffer = '', records = 0;
      async function event(frame: string) {
        if (++records > 20_000) return fail('EVENT_LIMIT');
        const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
        if (!data || data === '[DONE]') return;
        let value: Record<string, unknown>;
        try { value = object(JSON.parse(data)); } catch { return fail('INVALID_STREAM'); }
        const type = value['type'];
        if (typeof type !== 'string') return fail('INVALID_STREAM');
        const candidate = object(value['response']);
        if (candidate['id'] !== undefined) {
          const parsed = responseId.safeParse(candidate['id']);
          if (!parsed.success || id && parsed.data !== id) return fail('RESPONSE_ID_CHANGED');
          if (!id) { id = parsed.data; await observe('started'); }
        }
        if (candidate['model'] !== undefined && candidate['model'] !== model) return fail('MODEL_CHANGED');
        if (type === 'response.failed' || type === 'response.incomplete' || type === 'error') {
          terminal = true;
          await observe(type === 'response.incomplete' ? 'incomplete' : 'failed', usageSchema.safeParse(candidate['usage']).success ? usageSchema.parse(candidate['usage']) : undefined);
          return fail(type === 'response.incomplete' ? 'RESPONSE_INCOMPLETE' : failureCode(candidate['error'] ?? value));
        }
        if (type === 'response.completed') {
          if (completed) return fail('DUPLICATE_COMPLETION');
          const result = responseSchema.safeParse(candidate);
          if (!result.success || result.data.model !== model) return fail('INVALID_COMPLETION');
          completed = result.data;
        }
      }
      while (true) {
        current(signal);
        const next = await reader.read();
        current(signal);
        if (next.done) { buffer += decoder.decode(); break; }
        bytes += next.value.byteLength;
        if (bytes > maxResponseBytes) return fail('RESPONSE_BYTE_LIMIT');
        buffer += decoder.decode(next.value, { stream: true });
        // Normalize only complete CRLF pairs; a CR can be split across chunks.
        buffer = buffer.replace(/\r\n/g, '\n');
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) { const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2); await event(frame); current(signal); }
      }
      if (buffer.trim()) await event(buffer);
      if (!completed) return fail('STREAM_INTERRUPTED');
      await config.authorize(); current(signal);
      await observe('completed', completed.usage); terminal = true;
      return completed;
    } catch (error) {
      if (!terminal) { try { await observe('unknown'); } catch { /* The caller's durable dispatch still prevents replay. */ } }
      if (error instanceof SubscriptionRuntimeError) throw error;
      return fail(signal.aborted ? 'EXECUTION_INTERRUPTED' : 'TRANSPORT_UNAVAILABLE');
    } finally {
      controller.abort(); clearTimeout(timer);
      try { await reader?.cancel(); } catch { /* A closed HTTP stream is not provider-side cancellation proof. */ }
      reader?.releaseLock();
    }
  }
  return { request, current, authorize: () => config.authorize(), model, deadlineAt: config.deadlineAt };
}

/** Account-specific choices, in provider order; no static model guesses or paid catalog. */
export async function listSubscriptionModels(access: SubscriptionAccountAccess, parentSignal: AbortSignal, dependencies: SubscriptionTransportDependencies = {}) {
  const config = { ...access, expectedConnection: safeConnection(access) };
  const controller = new AbortController(), signal = AbortSignal.any([parentSignal, controller.signal]);
  const timer = setTimeout(() => controller.abort(), 10_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const token = await bearer(config, signal, dependencies.now ?? Date.now);
    const response = await (dependencies.fetch ?? globalThis.fetch)(`${endpoint}/models`, { method: 'GET', redirect: 'manual', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal });
    if (!response.ok || !response.body) { await response.body?.cancel(); return fail('CATALOG_UNAVAILABLE'); }
    reader = response.body.getReader(); let bytes = 0; const chunks: Uint8Array[] = [];
    while (true) { signal.throwIfAborted(); const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.byteLength; if (bytes > 1_000_000) return fail('CATALOG_LIMIT'); chunks.push(chunk.value); }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    const models = z.object({ models: z.array(z.object({ slug: SubscriptionModelSchema, display_name: z.string().min(1).max(200), visibility: z.string().max(50) })).max(500) }).parse(body).models;
    const visible = models.filter(model => model.visibility === 'list').map(model => ({ id: model.slug, label: model.display_name }));
    if (new Set(visible.map(model => model.id)).size !== visible.length) return fail('CATALOG_CONFLICT');
    await config.authorize(); signal.throwIfAborted();
    return visible;
  } catch (error) { if (error instanceof SubscriptionRuntimeError) throw error; return fail('CATALOG_UNAVAILABLE'); }
  finally { controller.abort(); clearTimeout(timer); try { await reader?.cancel(); } catch { /* no retained stream */ } reader?.releaseLock(); }
}
