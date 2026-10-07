import { randomUUID, timingSafeEqual } from 'node:crypto';
import { guardAsyncMethods, installationFromEnvironment } from '@coform/installation';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { z } from 'zod';
import { createPreparationRuntime, createDocumentSuggestionRuntime, createParticipationRuntime } from '@coform/runtime-api';
import { RunJournal } from './journal.js';
import { createPreparationApi, createPreparationExecutor } from './execution.js';
import { createParticipationApi, createParticipationExecutor, runParticipationLoop } from './participation.js';

const installation = await installationFromEnvironment(process.env);
const token = process.env['COFORM_SERVICE_TOKEN'];
if (!token) throw new Error('COFORM_SERVICE_TOKEN is required');
const api = process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001';
const key = process.env['OPENAI_API_KEY'];
const model = process.env['OPENAI_MODEL'];
const runtime = key && model ? guardAsyncMethods(installation, createPreparationRuntime({ apiKey: key, model })) : undefined;
const suggestionRuntime = key && model ? guardAsyncMethods(installation, createDocumentSuggestionRuntime({ apiKey: key, model })) : undefined;
const participationRuntime = key && model ? guardAsyncMethods(installation, createParticipationRuntime({ apiKey: key, model })) : undefined;
const journal = new RunJournal(process.env['COFORM_RUNNER_DATA_DIR'] ?? '../../data/runner');
const app = new Hono();
const inputSchema = z.object({ run: z.object({ id: z.string().min(1).max(200), fencingGeneration: z.number().int().positive() }), work: z.object({ id: z.string(), title: z.string(), objective: z.string() }) });
const shutdown = new AbortController();
const workerId = randomUUID();
const executor = createPreparationExecutor({ api: guardAsyncMethods(installation, createPreparationApi({ url: api, token })), journal, ...(runtime ? { runtime } : {}), ...(suggestionRuntime ? { suggestionRuntime } : {}), workerId, signal: shutdown.signal });
const participationApi = guardAsyncMethods(installation, createParticipationApi({ url: api, token }));
const participation = createParticipationExecutor({ api: participationApi, journal, ...(participationRuntime ? { runtime: participationRuntime } : {}), workerId, signal: shutdown.signal });

app.get('/health', (c) => c.json({ status: 'healthy' }));
app.get('/ready', (c) => c.json({ status: runtime && suggestionRuntime ? 'configured' : 'blocked', capabilities: ['prepare-document', 'suggest-document', 'shared-response'], model: model ?? null, reason: runtime && suggestionRuntime ? null : 'Set OPENAI_API_KEY and OPENAI_MODEL to enable document preparation, suggestions, and opted-in shared responses.' }, runtime && suggestionRuntime ? 200 : 503));
app.use('/execute', async (c, next) => {
  await installation?.assertActive();
  const supplied = Buffer.from(c.req.header('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return c.json({ error: 'Unauthorized' }, 401);
  if (Number(c.req.header('content-length') ?? 0) > 100_000) return c.json({ error: 'Request too large' }, 413);
  await next();
});
app.post('/execute', async (c) => {
  const input = inputSchema.parse(await c.req.json());
  if (!executor.has(input.run) && executor.activeCount + participation.activeCount >= 1) return c.json({ error: 'The runner is at its configured single-execution capacity.' }, 429);
  return c.json(await executor.execute(input.run));
});
app.onError((error, c) => c.json({ error: error instanceof z.ZodError ? 'Invalid execution request' : 'Execution interrupted; the workflow will reconcile its durable state.' }, error instanceof z.ZodError ? 400 : 503));
const server = serve({ fetch: app.fetch, port: Number(process.env['COFORM_RUNNER_PORT'] ?? 3003), hostname: process.env['COFORM_RUNNER_HOST'] ?? '127.0.0.1' });
installation?.monitor(() => { shutdown.abort(installation.signal.reason); server.close(); });
console.log(JSON.stringify({ event: 'runner.listening', modelConfigured: Boolean(runtime) }));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { shutdown.abort(new Error('Runner is shutting down')); server.close(); });
void runParticipationLoop({ api: participationApi, executor: participation, workerId, signal: shutdown.signal, available: () => executor.activeCount + participation.activeCount === 0, onError: error => console.error(JSON.stringify({ event: 'shared-response.retry', message: error instanceof Error ? error.message : 'Worker request failed' })) }).catch(error => { console.error(error); shutdown.abort(error); server.close(); process.exitCode = 1; });
