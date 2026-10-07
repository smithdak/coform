import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { prepareRestoredTemporalNamespace } from './activation-temporal.js';
import { startRecoveryTemporalContainer, stopRecoveryTemporalContainer } from './activation-temporal-container.js';
import { LOCAL_RECOVERY_DOCKER } from './docker-transport.js';

const require = createRequire(new URL('../../apps/workflow-worker/package.json', import.meta.url));
const { Connection, Client } = require('@temporalio/client') as typeof import('../../apps/workflow-worker/node_modules/@temporalio/client');
const execute = promisify(execFile);
const image = 'temporalio/temporal:1.6.1@sha256:0936c35553b2d8d13c368e44f2628d4d12d4d53d45046f0673c4726499e9a3c0';
const docker = (...args: string[]) => execute('docker', [...LOCAL_RECOVERY_DOCKER, ...args], { timeout: 30_000, maxBuffer: 1_000_000 });
const limits = () => ({ maxBytes: 1_000_000, maxEntities: 1000, deadline: Date.now() + 20_000 });

test('Temporal starts for an operator numeric UID absent from the image account database', { skip: process.env['COFORM_TEMPORAL_RECOVERY_TEST'] !== '1', timeout: 45_000 }, async () => {
  const name = `coform-recovery-user-${randomUUID()}`;
  let connection: Awaited<ReturnType<typeof Connection.connect>> | undefined;
  try {
    await docker('run', '--detach', '--pull', 'never', '--name', name, '--user', '61234:61234', '--env', 'USER=coform-recovery', '--memory', '512m', '--cpus', '1', '--publish', '127.0.0.1::7233', image, '--disable-config-file', '--disable-config-env', 'server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/tmp/recovery-user.db', '--headless');
    const passwd = (await docker('exec', name, 'cat', '/etc/passwd')).stdout;
    assert.ok(!passwd.split('\n').some(line => line.split(':')[2] === '61234'));
    const address = (await docker('port', name, '7233/tcp')).stdout.trim(); assert.match(address, /^127\.0\.0\.1:\d+$/);
    connection = await Connection.connect({ address, connectTimeout: 20_000 });
    assert.equal((await connection.workflowService.describeNamespace({ namespace: 'default' })).namespaceInfo?.name, 'default');
  } finally { await connection?.close(); await docker('rm', '--force', name).catch(() => {}); }
});

test('actual stopped Temporal SQLite copy retains old histories and requires an unused owned recovery namespace', { skip: process.env['COFORM_TEMPORAL_RECOVERY_TEST'] !== '1', timeout: 120_000 }, async () => {
  const base = await mkdtemp(join(tmpdir(), 'coform-temporal-recovery-'));
  const source = join(base, 'source'), restored = join(base, 'restored');
  await mkdir(source, { mode: 0o700 });
  const names: string[] = []; const connections: Awaited<ReturnType<typeof Connection.connect>>[] = [];
  async function start(path: string): Promise<{ address: string; connection: Awaited<ReturnType<typeof Connection.connect>> }> {
    const name = `coform-recovery-temporal-${randomUUID()}`; names.push(name);
    await docker('run', '--detach', '--pull', 'never', '--name', name, '--user', `${process.getuid!()}:${process.getgid!()}`, '--env', 'USER=coform-recovery', '--memory', '512m', '--cpus', '1', '--publish', '127.0.0.1::7233', '--mount', `type=bind,src=${path},dst=/recovery`, image, '--disable-config-file', '--disable-config-env', 'server', 'start-dev', '--ip', '0.0.0.0', '--db-filename', '/recovery/temporal.db', '--headless');
    const address = (await docker('port', name, '7233/tcp')).stdout.trim(); assert.match(address, /^127\.0\.0\.1:\d+$/);
    const deadline = Date.now() + 20_000;
    while (true) {
      try { const connection = await Connection.connect({ address, connectTimeout: 1000 }); connections.push(connection); return { address, connection }; }
      catch (error) { if (Date.now() > deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
    }
  }
  try {
    const original = await start(source);
    const sourceClient = new Client({ connection: original.connection, namespace: 'default' });
    const workflow = await sourceClient.workflow.start('prepareDeliverable', { taskQueue: 'coform-delivery-v1', workflowId: 'original-uncertain-execution', args: [{ workItemId: 'work-before-backup', expectedRevision: 1 }] });
    const sourceRun = (await workflow.describe()).runId;
    await original.connection.close(); connections.splice(connections.indexOf(original.connection), 1);
    await docker('stop', '--time', '10', names[0]!);
    await cp(source, restored, { recursive: true, errorOnExist: true, force: false });
    const generationId = randomUUID();
    const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const address = reservation.address(); assert.ok(address && typeof address !== 'string');
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    const directory = await lstat(restored);
    const containerBinding = { name: `coform-recovery-${generationId}`, generationId, operationId: randomUUID(), planDigest: 'a'.repeat(64), address: `127.0.0.1:${address.port}`, directory: restored, directoryIdentity: `${directory.dev}:${directory.ino}` };
    names.push(containerBinding.name);
    const container = await startRecoveryTemporalContainer(containerBinding, limits());
    assert.ok(JSON.parse((await docker('inspect', '--format', '{{json .Config.Env}}', containerBinding.name)).stdout).includes('USER=coform-recovery'));
    assert.equal((await startRecoveryTemporalContainer(containerBinding, limits())).containerId, container.containerId);
    await assert.rejects(startRecoveryTemporalContainer({ ...containerBinding, planDigest: 'c'.repeat(64) }, limits()), /differs from its reviewed/);
    await assert.rejects(startRecoveryTemporalContainer({ ...containerBinding, directoryIdentity: '0:0' }, limits()), /identity or private ownership/);
    const replacement = { address: containerBinding.address, connection: await Connection.connect({ address: containerBinding.address, connectTimeout: 15_000 }) }; connections.push(replacement.connection);
    const retained = new Client({ connection: replacement.connection, namespace: 'default' }).workflow.getHandle('original-uncertain-execution', sourceRun);
    assert.equal((await retained.describe()).runId, sourceRun);
    const history = await retained.fetchHistory();
    assert.equal(history.events?.filter((event: { activityTaskScheduledEventAttributes?: unknown }) => event.activityTaskScheduledEventAttributes).length, 0, 'No worker executes restored history');
    const binding = { address: replacement.address, previousNamespace: 'default', namespace: `coform-recovery-${generationId}`, generationId, operationId: containerBinding.operationId, planDigest: containerBinding.planDigest };
    await assert.rejects(prepareRestoredTemporalNamespace(binding, limits(), { inspectOnly: true }));
    const prepared = await prepareRestoredTemporalNamespace(binding, limits());
    const namespaceConfiguration = await replacement.connection.workflowService.describeNamespace({ namespace: binding.namespace });
    assert.equal(namespaceConfiguration.config?.workflowExecutionRetentionTtl?.seconds?.toString(), '86400', 'The protobuf duration preserves the full one-day retention');
    assert.deepEqual(await prepareRestoredTemporalNamespace(binding, limits(), { inspectOnly: true }), prepared);
    await assert.rejects(prepareRestoredTemporalNamespace({ ...binding, planDigest: 'b'.repeat(64) }, limits()), /immutable recovery plan/);
    await assert.rejects(prepareRestoredTemporalNamespace({ ...binding, address: 'temporal.example.test:7233' }, limits()));
    await assert.rejects(prepareRestoredTemporalNamespace(binding, { ...limits(), deadline: 0 }), /deadline/);
    await assert.rejects(prepareRestoredTemporalNamespace(binding, { ...limits(), signal: AbortSignal.abort() }));
    const next = new Client({ connection: replacement.connection, namespace: binding.namespace });
    await next.workflow.start('prepareDeliverable', { taskQueue: 'coform-delivery-v1', workflowId: 'unexpected-before-activation', args: [] });
    // Visibility indexing is asynchronous. Wait within the same bounded rehearsal.
    const deadline = Date.now() + 10_000;
    while ((await replacement.connection.workflowService.countWorkflowExecutions({ namespace: binding.namespace })).count?.toString() === '0' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    await assert.rejects(prepareRestoredTemporalNamespace(binding, limits()), /already contains execution/);
    assert.equal((await retained.describe()).runId, sourceRun, 'No old workflow is reset or rewritten');
    await replacement.connection.close(); connections.splice(connections.indexOf(replacement.connection), 1);
    await stopRecoveryTemporalContainer(containerBinding, limits());
    assert.equal((await docker('inspect', '--format', '{{.State.Status}}', containerBinding.name)).stdout.trim(), 'exited');
    assert.equal((await startRecoveryTemporalContainer(containerBinding, limits())).containerId, container.containerId, 'A stopped owned server resumes the same physical binding');
  } catch (error) {
    // These are disposable synthetic fixtures. Preserve bounded server evidence
    // before cleanup so a failed readiness check is actionable in CI.
    for (const name of names) {
      const state = await docker('inspect', '--format', '{{json .State}}', name).catch(() => undefined);
      const logs = await docker('logs', '--tail', '40', name).catch(() => undefined);
      console.error(`Temporal recovery fixture ${name}: ${state?.stdout.trim() ?? 'not created'}\n${logs?.stdout ?? ''}${logs?.stderr ?? ''}`);
    }
    throw error;
  } finally {
    for (const connection of connections) await connection.close();
    for (const name of names) await docker('rm', '--force', name).catch(() => {});
    await rm(base, { recursive: true, force: true });
  }
});
