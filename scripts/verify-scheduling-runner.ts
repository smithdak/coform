import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { createPreparationApi, createPreparationExecutor } from '../apps/runner/src/execution.js';
import { RunJournal } from '../apps/runner/src/journal.js';
import { schedulingProvider } from './verify-scheduling-provider.js';

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { Hono } = require('hono') as typeof import('../apps/api/node_modules/hono');

const path = process.argv[2]; assert.ok(path && path.startsWith('/tmp/coform-scheduling-'));
const config = z.strictObject({ api: z.url(), token: z.string(), journal: z.string(), port: z.number().int(), uncertainWorkIds: z.array(z.string()), lostResultWorkId: z.string(), injectLostResult: z.boolean() }).parse(JSON.parse(await readFile(path, 'utf8')));
assert.equal(new URL(config.api).hostname, '127.0.0.1'); assert.ok(config.journal.startsWith('/tmp/coform-scheduling-'));
const shutdown = new AbortController(); const workerId = randomUUID();
const emit = (event: unknown) => process.send?.(event);
const original = createPreparationApi({ url: config.api, token: config.token });
const workForRun = new Map<string, string>(); let withheld = false;
const api = { ...original, async current(id: string) { const state = await original.current(id); workForRun.set(id, state.work.id); return state; }, async dispatch(id: string, body: { fencingGeneration: number; workerId: string }, key: string) {
  const receipt = await original.dispatch(id, body, key);
  if (workForRun.get(id) === config.lostResultWorkId) {
    const duplicates = await Promise.all([original.dispatch(id, body, key), original.dispatch(id, body, key)]);
    assert.deepEqual(duplicates, [receipt, receipt]); emit({ type: 'duplicate-dispatch-confirmed', runId: id, at: new Date().toISOString() });
  }
  return receipt;
}, async checkpoint(id: string, body: unknown, key: string) {
  await original.checkpoint(id, body, key);
  if (config.injectLostResult && !withheld && workForRun.get(id) === config.lostResultWorkId && (body as { status: string }).status === 'verifying') {
    withheld = true; emit({ type: 'checkpoint-committed-response-withheld', runId: id, workItemId: config.lostResultWorkId, workerId, at: new Date().toISOString() });
    await pause(30_000, undefined, { signal: shutdown.signal });
  }
} };
const runtime = schedulingProvider({ uncertainWorkIds: config.uncertainWorkIds, emit });
const executor = createPreparationExecutor({ api, journal: new RunJournal(config.journal), runtime, workerId, signal: shutdown.signal });
const app = new Hono();
app.get('/health', context => context.json({ status: 'healthy', workerId }));
app.post('/execute', async context => {
  if (context.req.header('authorization') !== `Bearer ${config.token}`) return context.json({ error: 'Unauthorized' }, 401);
  const input = z.object({ run: z.object({ id: z.string(), fencingGeneration: z.number().int().positive() }) }).parse(await context.req.json());
  if (!executor.has(input.run) && executor.activeCount >= 1) return context.json({ error: 'The runner is at its configured single-execution capacity.' }, 429);
  return context.json(await executor.execute(input.run));
});
app.onError((_error, context) => context.json({ error: 'Synthetic runner request interrupted; retained authority owns recovery.' }, 503));
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: config.port }, address => emit({ type: 'runner-ready', port: address.port, workerId }));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { shutdown.abort(); server.close(); if ('closeAllConnections' in server) server.closeAllConnections(); });
