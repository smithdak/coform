import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { createDatabase, listEntities, type Database } from '../packages/persistence/src/index.js';
import type { BudgetProjection, BudgetReservation, DispatcherBinding, WorkItem } from '../packages/contracts/src/index.js';
import { createApp } from '../apps/api/src/app.js';
import type { createDispatcherTemporal } from '../apps/workflow-worker/src/temporal.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';

// Resolve the already-installed worker SDK without adding an independent SDK version.
const workerRequire = createRequire(new URL('../apps/workflow-worker/package.json', import.meta.url));
type TemporalClient = Parameters<typeof createDispatcherTemporal>[0]['client'];
type TemporalConnection = Parameters<typeof createDispatcherTemporal>[0]['connection'];
const { Client, Connection } = workerRequire('@temporalio/client') as {
  Client: new (options: { connection: TemporalConnection; namespace: string }) => TemporalClient;
  Connection: { connect(options: { address: string; connectTimeout: string }): Promise<TemporalConnection> };
};
type Duration = NonNullable<Parameters<TemporalConnection['workflowService']['registerNamespace']>[0]['workflowExecutionRetentionPeriod']>;
const Long = createRequire(workerRequire.resolve('@temporalio/client'))('long') as {
  fromNumber(value: number): NonNullable<Duration['seconds']>; ZERO: NonNullable<Duration['seconds']>;
};
const verifierFile = fileURLToPath(import.meta.url);
const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const verifierPath = relative(repositoryRoot, verifierFile).replaceAll('\\', '/');
process.chdir(repositoryRoot);
const startedAt = Date.now();
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
process.loadEnvFile('.env');
const password = process.env['POSTGRES_PASSWORD'];
assert.ok(password || process.env['TEST_DATABASE_URL'], 'An existing local PostgreSQL installation is required.');
const databaseUrl = process.env['TEST_DATABASE_URL'] ?? `postgres://coform:${encodeURIComponent(password!)}@127.0.0.1:5432/coform`;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname), 'Use a loopback PostgreSQL instance for this isolated acceptance check.');
const temporalAddress = process.env['TEMPORAL_ADDRESS'] ?? '127.0.0.1:7233';
assert.match(temporalAddress, /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/, 'Use an existing loopback Temporal instance.');
const suffix = randomUUID().replaceAll('-', '');
const schema = `coform_dispatcher_resume_${suffix}`;
const namespace = `coform-dispatcher-resume-${suffix}`;
const dispatcherBinding: DispatcherBinding = {
  schemaVersion: 1,
  consumerId: `dispatcher-resume-${suffix}`,
  installationId: `dispatcher-resume-${suffix}`,
  logicalTemporalTargetId: 'existing-loopback-temporal-budget-fixture',
  namespace,
  taskQueue: 'coform-delivery-v1',
  workflowType: 'prepareDeliverable',
  workflowIdentityVersion: 'prepare-v1',
  profileVersion: 'document-ready-v1',
};
const serviceToken = randomUUID();
const humanToken = randomUUID();
const temporary = await mkdtemp(join(tmpdir(), 'coform-dispatcher-resume-'));
const children: Array<{ process: ChildProcess; label: string; log: string; expectedStop: boolean; forcedKill: boolean }> = [];
let database: Database | undefined;
let server: ReturnType<typeof serve> | undefined;
let connection: Awaited<ReturnType<typeof Connection.connect>> | undefined;
let namespaceCreated = false;
let report: Record<string, unknown> | undefined;
let failure: unknown;
const cleanupErrors: string[] = [];
const cleanup: Record<string, boolean> = {};
const evidencePath = 'artifacts/dispatcher-budget-restart-verification.json';
const failurePath = 'artifacts/dispatcher-budget-restart-failure.log';
const admissions: Array<{ status: number; code?: string }> = [];
function child(path: string, env: NodeJS.ProcessEnv, label: string) {
  const value = { process: spawn(process.execPath, ['--import', 'tsx', path], { cwd: repositoryRoot, stdio: ['ignore', 'pipe', 'pipe'], env }), label, log: '', expectedStop: false, forcedKill: false };
  for (const stream of [value.process.stdout, value.process.stderr]) stream!.on('data', (chunk: Buffer) => { value.log = (value.log + chunk.toString()).slice(-12_000); });
  children.push(value); return value;
}
function assertChildren() {
  for (const entry of children) if (!entry.expectedStop) {
    assert.equal(entry.process.exitCode, null, `${entry.label} stopped unexpectedly`);
    assert.equal(entry.process.signalCode, null, `${entry.label} was unexpectedly signaled`);
  }
}
async function until<T>(label: string, read: () => Promise<T | undefined>, seconds = 90): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    assertChildren();
    const result = await read(); if (result !== undefined) return result;
    await sleep(250);
  }
  throw new Error(`${label} did not complete within ${seconds}s`);
}
async function freePort() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const address = probe.address(); assert.ok(address && typeof address === 'object');
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return address.port;
}
async function stop(process: ChildProcess) {
  const entry = children.find((value) => value.process === process);
  if (entry) entry.expectedStop = true;
  if (process.exitCode !== null || process.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => process.once('exit', () => resolve()));
  process.kill('SIGTERM');
  await Promise.race([stopped, sleep(12_000, undefined, { ref: false })]);
  if (process.exitCode === null && process.signalCode === null) { if (entry) entry.forcedKill = true; process.kill('SIGKILL'); await stopped; }
}
try {
  connection = await Connection.connect({ address: temporalAddress, connectTimeout: '10s' });
  await connection.workflowService.registerNamespace({ namespace, description: 'Isolated Coform budget-admission resumption acceptance fixture; no providers.', workflowExecutionRetentionPeriod: { seconds: Long.fromNumber(86400) } });
  namespaceCreated = true;
  database = await createDatabase({ url: databaseUrl, schema });
  const origin = 'http://127.0.0.1';
  async function startApi(port = 0) {
    assert.ok(database);
    const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [humanToken]: 'human-alex' }, providersConfigured: false, executionLimits: { concurrencyLimit: 0, runtimeLimitSeconds: 600, generationLimit: 5 }, dispatcherBindings: [dispatcherBinding] });
    server = serve({ hostname: '127.0.0.1', port, fetch: async (request) => {
      const response = await app.fetch(request);
      if (new URL(request.url).pathname === '/api/internal/runs' && request.method === 'POST') {
        const body = await response.clone().json() as { error?: { code?: string } };
        admissions.push({ status: response.status, ...(body.error?.code ? { code: body.error.code } : {}) });
      }
      return response;
    } });
    await until('isolated API listener', async () => server!.address() || undefined, 10);
    const address = server.address(); assert.ok(address && typeof address === 'object');
    return address.port;
  }
  async function stopApi() {
    if (!server) return;
    const old = server; server = undefined;
    if ('closeAllConnections' in old) old.closeAllConnections();
    await new Promise<void>((resolve, reject) => old.close((error) => error ? reject(error) : resolve()));
  }
  const apiPort = await startApi();
  const base = `http://127.0.0.1:${apiPort}`;
  async function durableState() {
    assert.ok(database);
    const response = await fetch(`${base}/api/internal/dispatchers/${dispatcherBinding.consumerId}`, { headers: { Authorization: `Bearer ${serviceToken}` }, signal: AbortSignal.timeout(10_000) });
    assert.equal(response.status, 200);
    const state = await response.json() as { consumer: { binding: DispatcherBinding; bindingDigest: string; cursor: string; createdAt: string; updatedAt: string } };
    const pending = await database.query<{ consumerId: string; workItemId: string; scope: unknown; newestEventSequence: string; nextEligibleAt: Date; lastConsideredAt: Date | null }>(`SELECT consumer_id AS "consumerId", work_item_id AS "workItemId", scope, newest_event_sequence::text AS "newestEventSequence", next_eligible_at AS "nextEligibleAt", last_considered_at AS "lastConsideredAt" FROM dispatcher_pending_work WHERE consumer_id=$1 ORDER BY work_item_id`, [dispatcherBinding.consumerId]);
    // Normalize timestamps identically across separate PG pools.
    return JSON.parse(JSON.stringify({ ...state, pending })) as typeof state & { pending: Array<{ consumerId: string; workItemId: string; scope: unknown; newestEventSequence: string; nextEligibleAt: string; lastConsideredAt: string | null }> };
  }
  const runnerPort = await freePort();
  // Deliberately pass no inherited provider credentials or unrelated installation secrets.
  const environment: NodeJS.ProcessEnv = { PATH: process.env['PATH'], LANG: process.env['LANG'] ?? 'C.UTF-8', COFORM_SERVICE_TOKEN: serviceToken, COFORM_API_URL: base, COFORM_RUNNER_URL: `http://127.0.0.1:${runnerPort}`, COFORM_RUNNER_PORT: String(runnerPort), COFORM_RUNNER_HOST: '127.0.0.1', COFORM_RUNNER_DATA_DIR: join(temporary, 'runner'), TEMPORAL_ADDRESS: temporalAddress, TEMPORAL_NAMESPACE: namespace, COFORM_DISPATCHER_BINDINGS: JSON.stringify([dispatcherBinding]), COFORM_DISPATCHER_CONSUMER_ID: dispatcherBinding.consumerId };
  child('apps/runner/src/server.ts', environment, 'isolated unconfigured runner');
  await until('isolated runner listener', async () => { try { return (await fetch(`${environment['COFORM_RUNNER_URL']}/health`, { signal: AbortSignal.timeout(1000) })).ok || undefined; } catch { return undefined; } }, 15);
  const ready = await fetch(`${environment['COFORM_RUNNER_URL']}/ready`); assert.equal(ready.status, 503);
  assert.equal((await ready.json() as { status: string }).status, 'blocked');
  const worker = child('apps/workflow-worker/src/server.ts', environment, 'isolated Temporal worker');
  await until('isolated Temporal worker', async () => worker.log.includes('workflow-worker.ready') || undefined, 30);
  const client = new Client({ connection, namespace });
  const login = await fetch(`${base}/api/auth/session`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: humanToken }) });
  assert.equal(login.status, 200); const cookie = login.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
  async function publicResponse(path: string, method = 'GET', body?: unknown): Promise<Response> {
    assert.ok(path.startsWith('/api/'), 'Fixture commands must use an explicit public API path.');
    return fetch(`${base}${path}`, { method, headers: { Cookie: cookie!, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
  }
  async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await publicResponse(`/api${path}`, method, body);
    assert.ok(response.ok, `${path} returned ${response.status}`); return response.json() as Promise<T>;
  }
  const { workItem } = await request<{ workItem: WorkItem }>('/engagements/eng-northstar/work-items', 'POST', { title: 'Isolated budget-resumption acceptance fixture', objective: 'After one ready event, failed budget admission resumes only after an authorized policy change. No provider execution is configured.', assigneeId: 'agent-analyst' });
  const selected = await selectAcceptedRequirement(publicResponse, workItem, {
    title: 'Budget-resumption fixture business condition',
    condition: 'The eventual document clearly states the requested outcome and can be independently reviewed against this accepted condition.',
  });
  const originalArtifactIds = (await listEntities<{ id: string }>(database, 'artifact')).map((artifact) => artifact.id).sort();
  const { workItem: readyWork } = await request<{ workItem: WorkItem }>(`/work-items/${workItem.id}`, 'PATCH', { expectedRevision: selected.workItem.revision, status: 'ready' });
  const workflowId = `prepare:${workItem.id}:${readyWork.revision}`;
  console.log(JSON.stringify({ event: 'budget-resumption.waiting-for-admission-failure', namespace, workflowId }));
  const failed = await until('Temporal failed budget admission', async () => {
    try { const description = await client.workflow.getHandle(workflowId).describe(); return description.status.name === 'FAILED' ? description : undefined; }
    catch (error) { if (error instanceof Error && error.name === 'WorkflowNotFoundError') return undefined; throw error; }
  });
  assert.equal((await listEntities(database, 'run')).length, 0, 'Admission failure must not allocate an API execution');
  assert.ok(admissions.length >= 5 && admissions.every((entry) => entry.status === 409 && entry.code === 'BUDGET_EXHAUSTED'), 'Actual HTTP requests must prove exhausted-budget denial throughout activity retries');
  const failedHistory = await client.workflow.getHandle(workflowId, failed.runId).fetchHistory();
  const failureAttempts = (failedHistory.events ?? []).flatMap((event) => event.activityTaskStartedEventAttributes ? [event.activityTaskStartedEventAttributes.attempt] : []);
  assert.ok(failureAttempts.includes(5), 'Actual Temporal history must exhaust five activity attempts');
  await stop(worker.process);
  assert.equal(worker.forcedKill, false, 'The production worker must settle its dispatcher and activity poller on SIGTERM.');
  const beforeRestart = await durableState();
  assert.equal(beforeRestart.pending.length, 1);
  assert.equal(beforeRestart.pending[0]!.workItemId, workItem.id);
  assert.equal(typeof beforeRestart.consumer.cursor, 'string');
  assert.notEqual(beforeRestart.consumer.cursor, '0');
  const readySequence = await database.query<{ sequence: string }>("SELECT sequence::text AS sequence FROM outbox WHERE body->>'type'='work.ready' AND body->>'aggregateId'=$1", [workItem.id]);
  assert.equal(readySequence.length, 1);
  assert.equal(beforeRestart.pending[0]!.newestEventSequence, readySequence[0]!.sequence);
  assert.ok(BigInt(beforeRestart.consumer.cursor) >= BigInt(readySequence[0]!.sequence));
  const workspaceBefore = await request<{ workItems: WorkItem[] }>('/engagements/eng-northstar');
  assert.equal(workspaceBefore.workItems.find((entry) => entry.id === workItem.id)?.revision, readyWork.revision);
  assert.equal(workspaceBefore.workItems.find((entry) => entry.id === workItem.id)?.status, 'ready');
  console.log(JSON.stringify({ event: 'dispatcher-restart.worker-stopped', namespace, workflowId, cursor: beforeRestart.consumer.cursor, pendingSequence: beforeRestart.pending[0]!.newestEventSequence }));
  await stopApi();
  await database.close(); database = undefined;
  database = await createDatabase({ url: databaseUrl, schema });
  assert.equal(await startApi(apiPort), apiPort);
  const afterApiRestart = await durableState();
  assert.deepEqual(afterApiRestart, beforeRestart, 'API/database reopening must preserve cursor, binding and complete pending row, including persisted retry dates.');
  const restartedWorker = child('apps/workflow-worker/src/server.ts', environment, 'restarted isolated Temporal worker');
  await until('restarted production Temporal worker', async () => restartedWorker.log.includes('workflow-worker.ready') || undefined, 30);
  const afterWorkerRestart = await durableState();
  assert.deepEqual(afterWorkerRestart.consumer, beforeRestart.consumer, 'The restarted consumer must use the original stored cursor and binding.');
  assert.equal(afterWorkerRestart.pending.length, 1);
  assert.equal(afterWorkerRestart.pending[0]!.workItemId, workItem.id);
  assert.equal(afterWorkerRestart.pending[0]!.newestEventSequence, beforeRestart.pending[0]!.newestEventSequence);
  console.log(JSON.stringify({ event: 'dispatcher-restart.same-progress-reopened', namespace, workflowId, cursor: afterWorkerRestart.consumer.cursor }));
  const before = await request<BudgetProjection>('/engagements/eng-northstar/budget');
  await request('/engagements/eng-northstar/budget/policy', 'PUT', { expectedRevision: before.budget.revision, limitMinor: before.budget.limitMinor, runtimeLimitSeconds: before.budget.runtimeLimitSeconds, generationLimit: before.budget.generationLimit, concurrencyLimit: 1 });
  console.log(JSON.stringify({ event: 'budget-resumption.policy-capacity-increased', namespace, workflowId, failedTemporalRunId: failed.runId }));
  const completed = await until('same workflow identity resuming after capacity change', async () => {
    const description = await client.workflow.getHandle(workflowId).describe();
    return description.status.name === 'COMPLETED' && description.runId !== failed.runId ? description : undefined;
  });
  const runs = await listEntities<{ id: string; workItemId: string; status: string; summary: string; budgetReservationId: string }>(database, 'run');
  assert.equal(runs.length, 1); assert.equal(runs[0]!.workItemId, workItem.id); assert.equal(runs[0]!.status, 'blocked'); assert.match(runs[0]!.summary, /not configured/);
  const reservations = await listEntities<BudgetReservation>(database, 'budget-reservation');
  assert.equal(reservations.length, 1); assert.equal(reservations[0]!.status, 'released'); assert.equal(reservations[0]!.dispatchedAt, undefined); assert.equal(reservations[0]!.observedMinor, null);
  const after = await request<BudgetProjection>('/engagements/eng-northstar/budget');
  assert.equal(after.budget.consumedRuntimeSeconds, 0); assert.equal(after.budget.consumedGenerations, 0); assert.equal(after.budget.activeReservations, 0); assert.equal(after.budget.reservedMinor, 0);
  assert.deepEqual((await listEntities<{ id: string }>(database, 'artifact')).map((artifact) => artifact.id).sort(), originalArtifactIds, 'The fixture source/condition artifacts must remain unchanged with no generated execution artifact');
  const readyEvents = await database.query<{ count: string }>("SELECT count(*)::text AS count FROM outbox WHERE body->>'type' = 'work.ready' AND body->>'aggregateId' = $1", [workItem.id]);
  assert.equal(readyEvents[0]!.count, '1', 'Resumption cannot rely on a second ready event');
  const completedHistory = await client.workflow.getHandle(workflowId, completed.runId).fetchHistory();
  assert.ok(completedHistory.events?.some((event: { workflowExecutionCompletedEventAttributes?: unknown }) => event.workflowExecutionCompletedEventAttributes));
  const pendingAfterAdmission = await until('next-poll authoritative pending cleanup', async () => { const state = await durableState(); return state.pending.length === 0 ? state : undefined; }, 30);
  report = { dispatcher: { binding: dispatcherBinding, beforeRestart, afterApiRestart, afterWorkerRestart, afterAdmission: pendingAfterAdmission }, runtimeChargeDelta: after.budget.consumedRuntimeSeconds - before.budget.consumedRuntimeSeconds, generationChargeDelta: after.budget.consumedGenerations - before.budget.consumedGenerations, verifiedAt: new Date().toISOString(), status: 'passed', namespace, databaseSchema: schema, workflowId, failedTemporalRunId: failed.runId, completedTemporalRunId: completed.runId, apiRunId: runs[0]!.id, providerDispatched: false, failedAdmissionRequests: admissions.filter((entry) => entry.code === 'BUDGET_EXHAUSTED').length, successfulAdmissionRequests: admissions.filter((entry) => entry.status === 201).length, checks: ['Isolated PostgreSQL schema, Temporal namespace, API, runner and worker', 'Runner received no provider credentials and readiness stayed blocked', 'One work.ready event', 'Production worker stopped after failed admission; API and database pool reopened on the same isolated schema', 'Cursor, immutable binding and complete pending row preserved across API restart', 'Restarted production worker resumed the same persisted consumer without another Ready event', 'Next due poll removed pending work only after actual non-runnable admission', 'Actual HTTP budget denial through five failed Temporal activity attempts', 'Human revision-bound capacity increase only', 'Same workflow ID restarted after FAILED with a different Temporal run ID', 'Exactly one API execution and one released undispatched reservation', 'No charged runtime, consumed attempts, monetary observation, or generated artifact'] };
} catch (error) {
  failure = error;
} finally {
  async function clean(name: string, action: () => Promise<void>) {
    try { await action(); cleanup[name] = true; }
    catch (error) { cleanup[name] = false; cleanupErrors.push(`${name}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`); }
  }
  await clean('isolatedProcessesStopped', async () => { for (const entry of [...children].reverse()) await stop(entry.process); assert.ok(children.every((entry) => entry.process.exitCode !== null || entry.process.signalCode !== null)); });
  await clean('apiListenerStopped', async () => { if (server) { if ('closeAllConnections' in server) server.closeAllConnections(); await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve())); } });
  await clean('databaseSchemaDropped', async () => { if (database) { await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); } else { const opened = await createDatabase({ url: databaseUrl, schema }); try { await opened.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await opened.close(); } } });
  await clean('temporalNamespaceDeletionRequested', async () => { if (namespaceCreated && connection) await connection.operatorService.deleteNamespace({ namespace, namespaceDeleteDelay: { seconds: Long.ZERO } }); });
  await clean('temporalConnectionClosed', async () => { if (connection) await connection.close(); });
  await clean('temporaryDirectoryRemoved', async () => { await rm(temporary, { recursive: true, force: true }); });
}
const sourceFiles = ['apps/workflow-worker/src/server.ts', 'apps/workflow-worker/src/coordinator.ts', 'apps/workflow-worker/src/api.ts', 'apps/workflow-worker/src/temporal.ts', 'apps/workflow-worker/src/lifecycle.ts', 'apps/api/src/dispatcher.ts', 'packages/persistence/src/dispatcher.ts', 'packages/workflows/src/index.ts'];
const sourceDigests = Object.fromEntries(await Promise.all(sourceFiles.map(async (path) => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
await mkdir('artifacts', { recursive: true });
function sanitized(value: string) {
  for (const secret of [serviceToken, humanToken, password, databaseUrl]) if (secret) value = value.replaceAll(secret, '[redacted]');
  return value;
}
const processCleanup = children.map((entry) => ({ label: entry.label, pid: entry.process.pid, exitCode: entry.process.exitCode, signalCode: entry.process.signalCode, forcedKill: entry.forcedKill }));
if (failure || cleanupErrors.length || !report) {
  const errors = [failure instanceof Error ? failure.stack ?? failure.message : String(failure), ...cleanupErrors];
  await writeFile(failurePath, sanitized(`${errors.join('\n\n')}\n\nAdmissions: ${JSON.stringify(admissions)}\n\n${children.map((entry) => `${entry.label}\n${entry.log}`).join('\n\n')}`));
  report = { status: 'failed', verifiedAt: new Date().toISOString(), namespace, databaseSchema: schema, error: sanitized(failure instanceof Error ? failure.message : String(failure)), failureLog: failurePath };
}
report = { ...report, sourceCommit, sourceDigests, verifierPath, verifierDigest: createHash('sha256').update(await readFile(verifierFile)).digest('hex'), durationSeconds: (Date.now() - startedAt) / 1000, cleanup, processCleanup };
await writeFile(evidencePath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (report['status'] !== 'passed') throw new Error(`Dispatcher restart verification failed; inspect ${failurePath}.`);
