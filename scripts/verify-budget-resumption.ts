import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { createDatabase, listEntities, type Database } from '../packages/persistence/src/index.js';
import type { BudgetProjection, BudgetReservation, DispatcherBinding, WorkItem } from '../packages/contracts/src/index.js';
import { createApp } from '../apps/api/src/app.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';

// Resolve the already-installed worker SDK without adding an independent SDK version.
const workerRequire = createRequire(new URL('../apps/workflow-worker/package.json', import.meta.url));
const { Client, Connection } = workerRequire('@temporalio/client') as typeof import('../apps/workflow-worker/node_modules/@temporalio/client/lib/index.js');
process.loadEnvFile('.env');
const password = process.env['POSTGRES_PASSWORD'];
assert.ok(password || process.env['TEST_DATABASE_URL'], 'An existing local PostgreSQL installation is required.');
const databaseUrl = process.env['TEST_DATABASE_URL'] ?? `postgres://coform:${encodeURIComponent(password!)}@127.0.0.1:5432/coform`;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname), 'Use a loopback PostgreSQL instance for this isolated acceptance check.');
const temporalAddress = process.env['TEMPORAL_ADDRESS'] ?? '127.0.0.1:7233';
assert.match(temporalAddress, /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/, 'Use an existing loopback Temporal instance.');
const suffix = randomUUID().replaceAll('-', '');
const schema = `coform_budget_resume_${suffix}`;
const namespace = `coform-budget-resume-${suffix}`;
const dispatcherBinding: DispatcherBinding = {
  schemaVersion: 1,
  consumerId: `budget-resume-${suffix}`,
  installationId: `budget-resume-${suffix}`,
  logicalTemporalTargetId: 'existing-loopback-temporal-budget-fixture',
  namespace,
  taskQueue: 'coform-delivery-v1',
  workflowType: 'prepareDeliverable',
  workflowIdentityVersion: 'prepare-v1',
  profileVersion: 'document-ready-v1',
};
const serviceToken = randomUUID();
const humanToken = randomUUID();
const temporary = await mkdtemp(join(tmpdir(), 'coform-budget-resume-'));
const children: Array<{ process: ChildProcess; label: string; log: string }> = [];
let database: Database | undefined;
let server: ReturnType<typeof serve> | undefined;
let connection: Awaited<ReturnType<typeof Connection.connect>> | undefined;
let namespaceCreated = false;
let report: Record<string, unknown> | undefined;
const admissions: Array<{ status: number; code?: string }> = [];
function child(path: string, env: NodeJS.ProcessEnv, label: string) {
  const value = { process: spawn(process.execPath, ['--import', 'tsx', path], { cwd: resolve('.'), stdio: ['ignore', 'pipe', 'pipe'], env }), label, log: '' };
  for (const stream of [value.process.stdout, value.process.stderr]) stream!.on('data', (chunk: Buffer) => { value.log = (value.log + chunk.toString()).slice(-12_000); });
  children.push(value); return value;
}
function assertChildren() {
  for (const entry of children) assert.equal(entry.process.exitCode, null, `${entry.label} stopped unexpectedly: ${entry.log}`);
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
  if (process.exitCode !== null || process.signalCode !== null) return;
  const stopped = new Promise<void>((resolve) => process.once('exit', () => resolve()));
  process.kill('SIGTERM');
  await Promise.race([stopped, sleep(12_000, undefined, { ref: false })]);
  if (process.exitCode === null && process.signalCode === null) { process.kill('SIGKILL'); await stopped; }
}
try {
  connection = await Connection.connect({ address: temporalAddress });
  await connection.workflowService.registerNamespace({ namespace, description: 'Isolated Coform budget-admission resumption acceptance fixture; no providers.', workflowExecutionRetentionPeriod: { seconds: 86400 } });
  namespaceCreated = true;
  database = await createDatabase({ url: databaseUrl, schema });
  const origin = 'http://127.0.0.1';
  const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [humanToken]: 'human-alex' }, providersConfigured: false, executionLimits: { concurrencyLimit: 0, runtimeLimitSeconds: 600, generationLimit: 5 }, dispatcherBindings: [dispatcherBinding] });
  server = serve({ hostname: '127.0.0.1', port: 0, fetch: async (request) => {
    const response = await app.fetch(request);
    if (new URL(request.url).pathname === '/api/internal/runs' && request.method === 'POST') {
      const body = await response.clone().json() as { error?: { code?: string } };
      admissions.push({ status: response.status, ...(body.error?.code ? { code: body.error.code } : {}) });
    }
    return response;
  } });
  await until('isolated API listener', async () => server!.address() || undefined, 10);
  const apiAddress = server.address(); assert.ok(apiAddress && typeof apiAddress === 'object');
  const base = `http://127.0.0.1:${apiAddress.port}`;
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
  const failureAttempts = (failedHistory.events ?? []).flatMap((event: { activityTaskStartedEventAttributes?: { attempt?: number } }) => event.activityTaskStartedEventAttributes ? [event.activityTaskStartedEventAttributes.attempt] : []);
  assert.ok(failureAttempts.includes(5), 'Actual Temporal history must exhaust five activity attempts');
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
  report = { verifiedAt: new Date().toISOString(), status: 'passed', namespace, databaseSchema: schema, workflowId, failedTemporalRunId: failed.runId, completedTemporalRunId: completed.runId, apiRunId: runs[0]!.id, providerDispatched: false, failedAdmissionRequests: admissions.filter((entry) => entry.code === 'BUDGET_EXHAUSTED').length, successfulAdmissionRequests: admissions.filter((entry) => entry.status === 201).length, checks: ['Isolated PostgreSQL schema, Temporal namespace, API, runner and worker', 'Runner received no provider credentials and readiness stayed blocked', 'One work.ready event', 'Actual HTTP budget denial through five failed Temporal activity attempts', 'Human revision-bound capacity increase only', 'Same workflow ID restarted after FAILED with a different Temporal run ID', 'Exactly one API execution and one released undispatched reservation', 'No charged runtime, consumed attempts, monetary observation, or generated artifact'] };
} finally {
  for (const entry of [...children].reverse()) await stop(entry.process);
  if (server) { if ('closeAllConnections' in server) server.closeAllConnections(); await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve())); }
  if (database) { await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); }
  if (namespaceCreated && connection) await connection.operatorService.deleteNamespace({ namespace, namespaceDeleteDelay: { seconds: 0 } });
  if (connection) await connection.close();
  await rm(temporary, { recursive: true, force: true });
}
assert.ok(report);
report['cleanup'] = { isolatedProcessesStopped: true, databaseSchemaDropped: true, temporaryDirectoryRemoved: true, temporalNamespaceDeletionRequested: true };
await mkdir('artifacts', { recursive: true });
await writeFile('artifacts/budget-resumption-verification.json', `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
