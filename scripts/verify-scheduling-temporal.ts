import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { mkdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { DeliveryActivities } from '../packages/workflows/src/index.js';
import { createDispatcherTemporal } from '../apps/workflow-worker/src/temporal.js';
import type { DispatcherBinding } from '../packages/contracts/src/index.js';

const require = createRequire(new URL('../apps/workflow-worker/package.json', import.meta.url));
const { Connection, Client } = require('@temporalio/client') as typeof import('../apps/workflow-worker/node_modules/@temporalio/client');
const { NativeConnection, Worker, Runtime, DefaultLogger, bundleWorkflowCode } = require('@temporalio/worker') as typeof import('../apps/workflow-worker/node_modules/@temporalio/worker');
const { heartbeat, cancellationSignal } = require('@temporalio/activity') as typeof import('../apps/workflow-worker/node_modules/@temporalio/activity');
export const schedulingTemporalImage = 'temporalio/temporal:1.6.1@sha256:0936c35553b2d8d13c368e44f2628d4d12d4d53d45046f0673c4726499e9a3c0';
const execute = promisify(execFile);
const docker = (...args: string[]) => execute('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { env: { PATH: process.env['PATH'], LANG: 'C' }, timeout: 30_000, maxBuffer: 1_000_000 });
export async function schedulingActivity<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  heartbeat(); const timer = setInterval(() => heartbeat(), 5000);
  try { return await action(cancellationSignal()); } finally { clearInterval(timer); }
}
/** A fresh owned server and real production workflow definition; no installed Temporal state or configuration is read. */
export async function createSchedulingTemporal(options: { directory: string; binding: DispatcherBinding; activities?: DeliveryActivities }) {
  assert.ok(options.directory.startsWith('/tmp/coform-scheduling-'));
  const disk = await statfs(options.directory); assert.ok(disk.bavail * disk.bsize > 500_000_000, 'At least 500MB free temporary space is required.');
  const directory = join(options.directory, 'temporal'); await mkdir(directory, { mode: 0o700 });
  const name = `coform-scheduling-${randomUUID()}`;
  let containerId: string | undefined;
  let connection: Awaited<ReturnType<typeof Connection.connect>> | undefined;
  let native: Awaited<ReturnType<typeof NativeConnection.connect>> | undefined;
  let runtimeInstalled = false;
  const workers: Awaited<ReturnType<typeof Worker.create>>[] = []; const running: Promise<void>[] = [];
  async function bound<T>(action: Promise<T>, milliseconds = 8000): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([action, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Owned Temporal operation exceeded its cleanup/read bound.')), milliseconds); })]); }
    finally { clearTimeout(timer); }
  }
  async function close() {
    const errors: unknown[] = [];
    try {
      for (const worker of workers) if (worker.getState() === 'RUNNING') worker.shutdown();
      const settled = await bound(Promise.allSettled(running));
      for (const item of settled) if (item.status === 'rejected') errors.push(item.reason);
    } catch (error) { errors.push(error); }
    for (const action of [() => native?.close(), () => connection?.close(), () => runtimeInstalled ? Runtime.instance().shutdown() : undefined]) {
      try { await bound(Promise.resolve(action())); } catch (error) { errors.push(error); }
    }
    // The unpredictable UUID name belongs exclusively to this invocation, including a lost docker-run response.
    try { await docker('rm', '--force', containerId ?? name); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Owned Temporal cleanup failed.');
  }
  try {
    containerId = (await docker('run', '--detach', '--pull', 'never', '--name', name, '--user', `${process.getuid!()}:${process.getgid!()}`, '--env', 'USER=coform-recovery', '--memory', '512m', '--cpus', '1', '--publish', '127.0.0.1::7233', '--mount', `type=bind,src=${directory},dst=/recovery`, schedulingTemporalImage, '--disable-config-file', '--disable-config-env', 'server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/recovery/temporal.db', '--headless')).stdout.trim();
    assert.match(containerId, /^[a-f0-9]{64}$/);
    const address = (await docker('port', containerId, '7233/tcp')).stdout.trim(); assert.match(address, /^127\.0\.0\.1:\d+$/);
    const deadline = Date.now() + 20_000;
    while (!connection) { try { connection = await Connection.connect({ address, connectTimeout: 1000 }); } catch (error) { if (Date.now() >= deadline) throw error; await pause(200); } }
    const client = new Client({ connection, namespace: options.binding.namespace });
    // Omitting activities owns only the server; a real production worker process
    // may then exercise crash/restart behavior without another in-process poller.
    if (options.activities) {
      Runtime.install({ logger: new DefaultLogger('ERROR') });
      runtimeInstalled = true;
      native = await NativeConnection.connect({ address });
      const workflowBundle = await bundleWorkflowCode({ workflowsPath: require.resolve('@coform/workflows'), logger: new DefaultLogger('ERROR') });
      const activities = options.activities;
      const worker = await Worker.create({ connection: native, namespace: options.binding.namespace, taskQueue: options.binding.taskQueue, workflowBundle, activities: { ...activities }, maxConcurrentActivityTaskExecutions: 2, maxConcurrentWorkflowTaskExecutions: 2, shutdownGraceTime: '1s', shutdownForceTime: '5s' });
      workers.push(worker); const run = worker.run(); run.catch(() => {}); running.push(run);
    }
    return { dispatcher: createDispatcherTemporal({ binding: options.binding, client, connection }), close, address, containerId,
      async history(workflowId: string) {
        const handle = client.workflow.getHandle(workflowId); const description = await bound(handle.describe()); const history = await bound(handle.fetchHistory());
        return { workflowId, runId: description.runId, status: description.status.name, events: history.events?.length ?? 0, scheduledActivities: history.events?.filter(event => event.activityTaskScheduledEventAttributes).length ?? 0, activityFailures: history.events?.filter(event => event.activityTaskFailedEventAttributes).length ?? 0 };
      },
    };
  } catch (error) { try { await close(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Temporal setup and cleanup failed.'); } throw error; }
}
