import { subscriptionWorkerEnvironment } from '@coform/subscription-worker';
import { randomUUID } from 'node:crypto';
import { guardAsyncMethods, installationFromEnvironment } from '@coform/installation';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { EngineeringWorkerConfigSchema } from './config.js';
import { createEngineeringApi } from './api.js';
import { createEngineeringWorker } from './worker.js';
import { privateDirectory } from './storage.js';

const installation = await installationFromEnvironment(process.env);
const configPath = process.env['COFORM_ENGINEERING_CONFIG'];
const token = process.env['COFORM_ENGINEERING_SERVICE_TOKEN'];
if (!configPath || !token) throw new Error('COFORM_ENGINEERING_CONFIG and a dedicated COFORM_ENGINEERING_SERVICE_TOKEN are required');
if (token === process.env['COFORM_SERVICE_TOKEN'] || token === process.env['COFORM_DELIVERY_SERVICE_TOKEN']) throw new Error('Engineering authority must use a separate credential');
const config = EngineeringWorkerConfigSchema.parse(JSON.parse(await readFile(configPath, 'utf8')));
await privateDirectory(config.dataRoot);
await privateDirectory(config.candidateJournalRoot);
const workerId = `${config.installationId.slice(0, 80)}:${randomUUID()}`;
const api = guardAsyncMethods(installation, createEngineeringApi({ apiUrl: process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001', token, workerId }));
const providerApiKey = process.env['COFORM_ENGINEERING_OPENAI_API_KEY'];
const subscriptionWorker = subscriptionWorkerEnvironment(process.env, async () => { await installation?.assertActive(); });
if (config.providers?.some(entry => !('authentication' in entry.provider)) && !providerApiKey?.trim()) throw new Error('Configured engineering providers require COFORM_ENGINEERING_OPENAI_API_KEY');
const worker = createEngineeringWorker(config, api, workerId, { ...(providerApiKey ? { providerApiKey } : {}), ...(subscriptionWorker ? { subscriptionWorker } : {}) });
const shutdown = new AbortController();
installation?.monitor(() => { shutdown.abort(installation.signal.reason); });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => shutdown.abort(new Error('Engineering supervisor is stopping')));
console.log(JSON.stringify({ event: 'engineering.supervisor.ready', workerId, modes: [...new Set([...(config.fixtures.length ? ['fixture'] : []), ...(config.providers?.length ? ['provider'] : [])])] }));
while (!shutdown.signal.aborted) {
  try { await installation?.assertActive(); const job = await worker.runNext(shutdown.signal); if (job) console.log(JSON.stringify({ event: 'engineering.job.checkpoint', jobId: job.id, status: job.status })); }
  catch (error) { console.error(JSON.stringify({ event: 'engineering.supervisor.retry', message: error instanceof Error ? error.message : 'Engineering API is unavailable' })); }
  await sleep(1_000, undefined, { signal: shutdown.signal }).catch(() => undefined);
}
