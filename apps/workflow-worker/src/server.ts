import { Connection, Client } from '@temporalio/client';
import { guardAsyncMethods, installationFromEnvironment } from '@coform/installation';
import { NativeConnection, Worker } from '@temporalio/worker';
import { cancellationSignal, heartbeat } from '@temporalio/activity';
import { createRequire } from 'node:module';
import { assertDispatcherBinding } from '@coform/domain';
import type { DeliveryActivities, PreparedRun } from '@coform/workflows';
import { boundedOperation, createDispatcher } from './coordinator.js';
import { createDispatcherApi } from './api.js';
import { createDispatcherTemporal } from './temporal.js';
import { configuredDispatcher, DOCUMENT_TASK_QUEUE } from './config.js';
import { runDispatcherWorker } from './lifecycle.js';

const installation = await installationFromEnvironment(process.env);
const api = process.env['COFORM_API_URL'] ?? 'http://127.0.0.1:3001';
const runner = process.env['COFORM_RUNNER_URL'] ?? 'http://127.0.0.1:3003';
const token = process.env['COFORM_SERVICE_TOKEN'];
if (!token) throw new Error('COFORM_SERVICE_TOKEN is required. Run pnpm setup:local.');
const address = process.env['TEMPORAL_ADDRESS'] ?? '127.0.0.1:7233';
const binding = configuredDispatcher(process.env);
const namespace = binding.namespace;
const taskQueue = DOCUMENT_TASK_QUEUE;

class ServiceRequestError extends Error {
  constructor(readonly status: number, path: string) { super(`Service request failed (${status}) at ${path.split('?')[0]}`); this.name = 'ServiceRequestError'; }
}

async function command<T>(base: string, path: string, value?: unknown, idempotencyKey?: string, cancellation?: AbortSignal, timeoutMs = 9 * 60_000): Promise<T> {
  await installation?.assertActive();
  const response = await fetch(`${base}${path}`, {
    method: value === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    signal: cancellation
      ? AbortSignal.any([cancellation, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new ServiceRequestError(response.status, path);
  return response.json() as Promise<T>;
}

async function withHeartbeat<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  heartbeat();
  const timer = setInterval(() => heartbeat(), 5000);
  // Heartbeats let Temporal deliver cancellation, but do not throw it. Abort the
  // activity's pending HTTP request when its execution is cancelled or shut down.
  try { return await action(cancellationSignal()); }
  finally { clearInterval(timer); }
}
const activities: DeliveryActivities = {
  prepareRun: (input) => withHeartbeat((signal) => command<PreparedRun>(api, '/api/internal/runs', input, `run:${input.workItemId}:${input.expectedRevision}`, signal)),
  executeRun: (input) => withHeartbeat((signal) => command(runner, '/execute', input, `execute:${input.run.id}:${input.run.fencingGeneration}`, signal)),
};

const abort = new AbortController();
const stopInstallationMonitor = installation?.monitor(() => { abort.abort(installation.signal.reason); });
const requestShutdown = () => abort.abort();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, requestShutdown);
let connection: Connection | undefined;
let nativeConnection: NativeConnection | undefined;
try {
  const dispatcherApi = guardAsyncMethods(installation, await createDispatcherApi({ url: api, token, binding }));
  const stored = await boundedOperation(abort.signal, (operation) => dispatcherApi.state(operation));
  await assertDispatcherBinding(binding, stored.consumer);
  abort.signal.throwIfAborted();
  connection = await Connection.connect({ address, connectTimeout: '10s' });
  abort.signal.throwIfAborted();
  nativeConnection = await NativeConnection.connect({ address });
  abort.signal.throwIfAborted();
  const client = new Client({ connection, namespace });
  const require = createRequire(import.meta.url);
  const dispatcher = await createDispatcher({
    binding, api: dispatcherApi,
    temporal: createDispatcherTemporal({ binding, client, connection }),
    onError(failure) { console.error(JSON.stringify({ event: 'dispatcher.retry', ...failure })); },
  });
  abort.signal.throwIfAborted();
  const worker = await Worker.create({ connection: nativeConnection, namespace, taskQueue, workflowsPath: require.resolve('@coform/workflows'), activities });
  console.log(JSON.stringify({ event: 'workflow-worker.ready', taskQueue, namespace, consumerId: binding.consumerId }));
  await runDispatcherWorker({ worker, dispatcher, abort });
} finally {
  abort.abort();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, requestShutdown);
  try { if (nativeConnection) await nativeConnection.close(); }
  finally { if (connection) await connection.close(); }
  // Retirement's forced-exit deadline must outlive potentially stuck native
  // cleanup and any remaining handles. Only ordinary shutdown cancels monitoring.
  if (!installation?.signal.aborted) stopInstallationMonitor?.();
}
