import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { syncDirectory } from '@coform/delivery';
import { guardAsyncMethods, installationFromEnvironment } from '@coform/installation';
import { setTimeout as sleep } from 'node:timers/promises';
import { DeliveryWorkerConfigSchema } from './config.js';
import { createDeliveryApi } from './api.js';
import { createDeliveryWorker } from './worker.js';
import { createPreviewServer } from './preview.js';

const installation = await installationFromEnvironment(process.env);
const path = process.env['COFORM_DELIVERY_CONFIG'];
const token = process.env['COFORM_DELIVERY_SERVICE_TOKEN'];
if (!path || !token) throw new Error('COFORM_DELIVERY_CONFIG and the dedicated COFORM_DELIVERY_SERVICE_TOKEN are required');
const config = DeliveryWorkerConfigSchema.parse(JSON.parse(await readFile(path, 'utf8')));
await mkdir(config.dataRoot, { recursive: true, mode: 0o700 });
await syncDirectory(dirname(config.dataRoot));
const apiUrl = process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001';
if (new URL(apiUrl).hostname === config.preview.host) throw new Error('The preview and control plane must use separate cookie hosts');
const api = guardAsyncMethods(installation, createDeliveryApi({ apiUrl, token, workerId: config.workerId }));
const worker = createDeliveryWorker(config, api);
const preview = createPreviewServer({ ...config.preview, authorize: api.previewAuthority, readActive: async (environmentId) => { await installation?.assertActive(); return worker.readActive(environmentId); } });
const shutdown = new AbortController();
installation?.monitor(() => { shutdown.abort(installation.signal.reason); preview.close(); });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { shutdown.abort(); preview.close(); });
await new Promise<void>((resolve, reject) => { preview.once('error', reject); preview.listen(config.preview.port, config.preview.host, resolve); });
console.log(JSON.stringify({ event: 'delivery.supervisor.ready', workerId: config.workerId, previewOrigin: `http://${config.preview.host}:${config.preview.port}` }));
while (!shutdown.signal.aborted) {
  try {
    await installation?.assertActive();
    const job = await worker.runNext(shutdown.signal);
    if (job) console.log(JSON.stringify({ event: 'delivery.job.checkpoint', jobId: job.id, status: job.status }));
  } catch (error) { console.error(JSON.stringify({ event: 'delivery.supervisor.retry', message: error instanceof Error ? error.message : 'Delivery API is unavailable' })); }
  await sleep(1_000, undefined, { signal: shutdown.signal }).catch(() => undefined);
}
