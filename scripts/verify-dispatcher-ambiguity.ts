// Actual PostgreSQL/Temporal recovery proof. Run with Node 24 and tsx after
// local PostgreSQL and Temporal are healthy. All writes use a unique temporary
// schema/namespace; children receive no provider credentials. The probe helper
// is terminated at two deliberate boundaries. Success evidence is written only
// after all assertions and cleanup complete.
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
import { createDatabase, getEntity, listEntities, type Database } from '../packages/persistence/src/index.js';
import type { BudgetProjection, BudgetReservation, ContextBundle, DependencyPlanDetail, DispatcherBinding, DispatcherStateResponse, DocumentRun, WorkItem, WorkReadiness } from '../packages/contracts/src/index.js';
import { createApp } from '../apps/api/src/app.js';
import type { createDispatcherTemporal } from '../apps/workflow-worker/src/temporal.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const verifierFile = fileURLToPath(import.meta.url);
const verifierPath = relative(root, verifierFile).replaceAll('\\', '/');
const probePath = fileURLToPath(new URL('./fixtures/dispatcher-probe.ts', import.meta.url));
process.chdir(root);
const require = createRequire(`${root}/apps/workflow-worker/package.json`);
// Load the worker's installed SDK, retaining its actual adapter types without
// depending on a package-manager-specific symlink or versioned store path.
type TemporalClient = Parameters<typeof createDispatcherTemporal>[0]['client'];
type TemporalConnection = Parameters<typeof createDispatcherTemporal>[0]['connection'];
const { Client, Connection } = require('@temporalio/client') as {
  Client: new (options: { connection: TemporalConnection; namespace: string }) => TemporalClient;
  Connection: { connect(options: { address: string; connectTimeout: string }): Promise<TemporalConnection> };
};
type Duration = NonNullable<Parameters<TemporalConnection['workflowService']['registerNamespace']>[0]['workflowExecutionRetentionPeriod']>;
const Long = createRequire(require.resolve('@temporalio/client'))('long') as {
  fromNumber(value: number): NonNullable<Duration['seconds']>; ZERO: NonNullable<Duration['seconds']>;
};
process.loadEnvFile('.env');
const password = process.env['POSTGRES_PASSWORD'];
assert.ok(password || process.env['TEST_DATABASE_URL']);
const databaseUrl = process.env['TEST_DATABASE_URL'] ?? `postgres://coform:${encodeURIComponent(password!)}@127.0.0.1:5432/coform`;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname));
const temporalAddress = process.env['TEMPORAL_ADDRESS'] ?? '127.0.0.1:7233';
assert.match(temporalAddress, /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/);
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const startedAt = Date.now(); const suffix = randomUUID().replaceAll('-', '');
const schema = `coform_dispatch_ambiguity_${suffix}`;
const namespace = `coform-dispatch-ambiguity-${suffix}`;
const binding: DispatcherBinding = { schemaVersion: 1, consumerId: `ambiguity-${suffix}`, installationId: `ambiguity-${suffix}`, logicalTemporalTargetId: 'isolated-loopback-temporal-ambiguity-fixture', namespace, taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
const serviceToken = randomUUID(); const humanToken = randomUUID(); const origin = 'http://127.0.0.1';
const temporary = await mkdtemp(join(tmpdir(), 'coform-dispatch-ambiguity-state-'));
type Child = { process: ChildProcess; label: string; log: string; expectedStop: boolean; messages: Array<Record<string, unknown>> };
const children: Child[] = [];
const admissions: Array<{ status: number }> = [];
const observations: Array<{ status: number; disposition?: string; workStatus?: string }> = [];
let providerDispatchRequests = 0;
let database: Database | undefined; let server: ReturnType<typeof serve> | undefined;
let connection: Awaited<ReturnType<typeof Connection.connect>> | undefined;
let namespaceCreated = false; let report: Record<string, unknown> | undefined; let failure: unknown;
let apiBase = ''; let cookie = ''; let workItemId: string | undefined;
const cleanupErrors: string[] = [];

function child(path: string, environment: NodeJS.ProcessEnv, label: string, ipc = false): Child {
  const entry: Child = { process: spawn(process.execPath, ['--import', 'tsx', path], { cwd: root, stdio: ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'], env: environment }), label, log: '', expectedStop: false, messages: [] };
  for (const stream of [entry.process.stdout, entry.process.stderr]) stream!.on('data', (chunk: Buffer) => { entry.log = (entry.log + chunk.toString()).slice(-16_000); });
  entry.process.on('message', (value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>; entry.messages.push(record);
      // This child completes normally once the real SDK conflict is observed.
      if (record['event'] === 'consideration-complete') entry.expectedStop = true;
    }
  });
  children.push(entry); return entry;
}
function healthyChildren() {
  for (const entry of children) if (!entry.expectedStop) {
    assert.equal(entry.process.exitCode, null, `${entry.label} exited unexpectedly`);
    assert.equal(entry.process.signalCode, null, `${entry.label} was signaled unexpectedly`);
    assert.ok(!entry.messages.some((value) => ['child-failed', 'unexpected-dispatch-error'].includes(String(value['event']))), `${entry.label} reported failure`);
  }
}
async function until<T>(label: string, read: () => Promise<T | undefined>, seconds = 60): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    healthyChildren(); const value = await read(); if (value !== undefined) return value;
    await sleep(150);
  }
  throw new Error(`${label} did not finish in its bounded wait`);
}
async function kill(entry: Child) {
  entry.expectedStop = true;
  assert.equal(entry.process.exitCode, null); assert.equal(entry.process.signalCode, null);
  const ended = new Promise<void>((resolve) => entry.process.once('exit', () => resolve()));
  assert.equal(entry.process.kill('SIGKILL'), true); await ended;
  assert.equal(entry.process.signalCode, 'SIGKILL');
}
async function stop(entry: Child) {
  entry.expectedStop = true;
  if (entry.process.exitCode !== null || entry.process.signalCode !== null) return;
  const ended = new Promise<void>((resolve) => entry.process.once('exit', () => resolve()));
  entry.process.kill('SIGTERM');
  await Promise.race([ended, sleep(12_000, undefined, { ref: false })]);
  if (entry.process.exitCode === null && entry.process.signalCode === null) { entry.process.kill('SIGKILL'); await ended; }
}
async function freePort() {
  const probe = createServer(); await new Promise<void>((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const address = probe.address(); assert.ok(address && typeof address === 'object');
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve())); return address.port;
}
async function stopApi() {
  if (!server) return;
  const old = server; server = undefined;
  if ('closeAllConnections' in old) old.closeAllConnections();
  await new Promise<void>((resolve, reject) => old.close((error) => error ? reject(error) : resolve()));
}
async function startApi(port = 0) {
  assert.ok(database);
  const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [humanToken]: 'human-alex' }, providersConfigured: false, executionLimits: { concurrencyLimit: 1, runtimeLimitSeconds: 600, generationLimit: 5 }, dispatcherBindings: [binding] });
  server = serve({ hostname: '127.0.0.1', port, fetch: async (request) => {
    const path = new URL(request.url).pathname;
    const observing = request.method === 'POST' && path.endsWith('/observe') && path.includes('/dispatchers/');
    const workStatus = observing && workItemId ? (await getEntity<WorkItem>(database!, 'work', workItemId))?.status : undefined;
    const response = await app.fetch(request);
    if (path === '/api/internal/runs' && request.method === 'POST') admissions.push({ status: response.status });
    if (/^\/api\/internal\/runs\/[^/]+\/dispatch$/.test(path) && request.method === 'POST') providerDispatchRequests += 1;
    if (observing) {
      const result = await response.clone().json() as { disposition?: string };
      observations.push({ status: response.status, ...(result.disposition ? { disposition: result.disposition } : {}), ...(workStatus ? { workStatus } : {}) });
    }
    return response;
  } });
  await until('API listener', async () => server!.address() || undefined, 10);
  const address = server.address(); assert.ok(address && typeof address === 'object');
  apiBase = `http://127.0.0.1:${address.port}`; return address.port;
}
async function publicResponse(path: string, method = 'GET', body?: unknown) {
  return fetch(`${apiBase}${path}`, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
}
async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await publicResponse(path, method, body); assert.ok(response.ok, `${path} returned ${response.status}`); return response.json() as Promise<T>;
}
async function durableState() {
  assert.ok(database);
  const response = await fetch(`${apiBase}/api/internal/dispatchers/${binding.consumerId}`, { headers: { Authorization: `Bearer ${serviceToken}` }, signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200); const state = await response.json() as DispatcherStateResponse;
  const pending = await database.query<{ workItemId: string; scope: WorkItem['scope']; generation: string; nextEligibleAt: Date; lastConsideredAt: Date | null }>('SELECT work_item_id AS "workItemId",scope,newest_event_sequence::text AS generation,next_eligible_at AS "nextEligibleAt",last_considered_at AS "lastConsideredAt" FROM dispatcher_pending_work WHERE consumer_id=$1 ORDER BY work_item_id', [binding.consumerId]);
  return { ...state, pending: pending.map((value) => ({ ...value, nextEligibleAt: new Date(value.nextEligibleAt).toISOString(), lastConsideredAt: value.lastConsideredAt ? new Date(value.lastConsideredAt).toISOString() : null })) };
}
async function message(entry: Child, event: string) {
  return until(`${entry.label} ${event}`, async () => entry.messages.find((value) => value['event'] === event), 30);
}

try {
  connection = await Connection.connect({ address: temporalAddress, connectTimeout: '10s' });
  await connection.workflowService.registerNamespace({ namespace, description: 'Isolated dispatcher accepted-start ambiguity proof; no provider calls.', workflowExecutionRetentionPeriod: { seconds: Long.fromNumber(86400) } });
  namespaceCreated = true; const namespaceRegisteredAt = Date.now();
  database = await createDatabase({ url: databaseUrl, schema });
  const apiPort = await startApi(); const runnerPort = await freePort();
  const environment: NodeJS.ProcessEnv = { PATH: process.env['PATH'], LANG: process.env['LANG'] ?? 'C.UTF-8', COFORM_SERVICE_TOKEN: serviceToken, COFORM_API_URL: apiBase, COFORM_RUNNER_URL: `http://127.0.0.1:${runnerPort}`, COFORM_RUNNER_PORT: String(runnerPort), COFORM_RUNNER_HOST: '127.0.0.1', COFORM_RUNNER_DATA_DIR: join(temporary, 'runner'), TEMPORAL_ADDRESS: temporalAddress, TEMPORAL_NAMESPACE: namespace, COFORM_DISPATCHER_BINDINGS: JSON.stringify([binding]), COFORM_DISPATCHER_CONSUMER_ID: binding.consumerId };
  assert.equal(environment['OPENAI_API_KEY'], undefined); assert.equal(environment['OPENAI_MODEL'], undefined);
  const client = new Client({ connection, namespace });
  const login = await publicResponse('/api/auth/session', 'POST', { token: humanToken }); assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const created = await request<{ workItem: WorkItem }>('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Isolated dispatcher accepted-start ambiguity', objective: 'Preserve one explicit Ready intent through lost processes and a lost accepted Temporal start response.', assigneeId: 'agent-analyst' });
  workItemId = created.workItem.id;
  const selected = await selectAcceptedRequirement(publicResponse, created.workItem, { title: 'Explicit ambiguity-fixture business condition', condition: 'A later deliverable must be independently reviewed against this exact accepted condition; this fixture calls no model.' });
  const plans = await request<{ acceptedRevisionId: string | null }>('/api/engagements/eng-northstar/dependency-plans');
  const proposed = await request<DependencyPlanDetail>('/api/engagements/eng-northstar/dependency-plans', 'POST', {
    expectedAcceptedRevisionId: plans.acceptedRevisionId,
    changes: [{ workItemId, expectedWorkRevision: selected.workItem.revision, dependencyIds: [] }],
    reason: 'Review the explicit empty ordering plan before testing durable dispatch transport.',
  });
  const reviewed = await request<DependencyPlanDetail>(`/api/dependency-plans/${proposed.revision.id}/decisions`, 'POST', {
    expectedRevisionDigest: proposed.revision.digest, outcome: 'accepted', reason: 'Accept this exact empty plan without treating the deliverable as accepted.',
  });
  assert.equal(reviewed.decision?.outcome, 'accepted');
  const plannedWork = (await getEntity<WorkItem>(database, 'work', workItemId))!;
  const readiness = await request<WorkReadiness>(`/api/work-items/${workItemId}/readiness`);
  assert.equal(readiness.status, 'ready'); assert.equal(readiness.requiresBinding, true); assert.equal(readiness.prerequisites.length, 0); assert.ok(readiness.selectionDigest);
  const artifactIds = (await listEntities<{ id: string }>(database, 'artifact')).map((value) => value.id).sort();
  const documentIds = (await listEntities<{ id: string }>(database, 'document')).map((value) => value.id).sort();
  const budgetBefore = await request<BudgetProjection>('/api/engagements/eng-northstar/budget');
  const { workItem: readyWork } = await request<{ workItem: WorkItem }>(`/api/work-items/${workItemId}`, 'PATCH', { expectedRevision: plannedWork.revision, status: 'ready', expectedPrerequisiteBindingDigest: readiness.selectionDigest });
  const prerequisiteBinding = readyWork.prerequisiteBinding; assert.ok(prerequisiteBinding);
  const workflowId = `prepare:${workItemId}:${readyWork.revision}`;
  const readyEvents = await database.query<{ sequence: string }>("SELECT sequence::text FROM outbox WHERE event_type='work.ready' AND aggregate_id=$1", [workItemId]); assert.equal(readyEvents.length, 1);

  const ingester = child(probePath, { ...environment, COFORM_AMBIGUITY_MODE: 'ingest-only' }, 'ingest-before-schedule', true);
  await message(ingester, 'ingestion-committed');
  const ingested = await durableState(); assert.equal(ingested.consumer.cursor, readyEvents[0]!.sequence); assert.equal(ingested.pending.length, 1);
  assert.equal(ingested.pending[0]!.lastConsideredAt, null); assert.deepEqual(ingested.pending[0]!.scope, readyWork.scope);
  await kill(ingester);
  assert.equal((await listEntities(database, 'run')).length, 0);
  await stopApi(); await database.close(); database = await createDatabase({ url: databaseUrl, schema }); await startApi(apiPort);
  assert.deepEqual(await durableState(), ingested, 'Reopen preserves exact cursor, binding and pending metadata');
  // Let the newly registered namespace reach Temporal's namespace cache before
  // the first real start. No activity worker exists during either start phase.
  await sleep(Math.max(0, namespaceRegisteredAt + 12_000 - Date.now()));

  const starter = child(probePath, { ...environment, COFORM_AMBIGUITY_MODE: 'drop-start-response' }, 'accepted-start-lost-response', true);
  const accepted = await message(starter, 'temporal-start-observed');
  assert.equal(accepted['result'], 'started'); assert.equal(accepted['workflowId'], workflowId);
  const temporalRunId = String(accepted['temporalRunId']); assert.ok(temporalRunId);
  await kill(starter);
  const uncertain = await durableState(); assert.equal(uncertain.pending.length, 1); assert.equal(uncertain.pending[0]!.generation, readyEvents[0]!.sequence);
  assert.equal(uncertain.consumer.cursor, ingested.consumer.cursor); assert.ok(uncertain.pending[0]!.lastConsideredAt);
  assert.equal((await listEntities(database, 'run')).length, 0);
  const description = await client.workflow.getHandle(workflowId).describe(); assert.equal(description.runId, temporalRunId); assert.equal(description.status.name, 'RUNNING');
  const unprocessed = await client.workflow.getHandle(workflowId, temporalRunId).fetchHistory();
  assert.equal(unprocessed.events?.filter((event) => event.workflowExecutionStartedEventAttributes).length, 1);
  assert.ok(!unprocessed.events?.some((event) => event.activityTaskScheduledEventAttributes || event.workflowTaskCompletedEventAttributes), 'No native activity worker has yet processed the accepted workflow');

  await sleep(Math.max(0, Date.parse(uncertain.pending[0]!.nextEligibleAt) - Date.now() + 100));
  const deduplicator = child(probePath, { ...environment, COFORM_AMBIGUITY_MODE: 'observe-start-conflict' }, 'same-ID-conflict', true);
  const conflict = await message(deduplicator, 'temporal-start-observed');
  assert.equal(conflict['result'], 'already-started'); assert.equal(conflict['workflowId'], workflowId); assert.equal(conflict['temporalRunId'], temporalRunId);
  await message(deduplicator, 'consideration-complete'); deduplicator.expectedStop = true; await stop(deduplicator);
  const retained = await durableState(); assert.equal(retained.pending.length, 1); assert.equal(retained.pending[0]!.generation, readyEvents[0]!.sequence);
  assert.equal((await listEntities(database, 'run')).length, 0); assert.equal(observations.length, 0, 'Start/conflict does not acknowledge or remove pending work');

  const runner = child(`${root}/apps/runner/src/server.ts`, environment, 'production-unconfigured-runner');
  await until('runner health', async () => { try { return (await fetch(`${environment['COFORM_RUNNER_URL']}/health`, { signal: AbortSignal.timeout(1000) })).ok || undefined; } catch { return undefined; } }, 20);
  assert.equal((await fetch(`${environment['COFORM_RUNNER_URL']}/ready`)).status, 503);
  const worker = child(`${root}/apps/workflow-worker/src/server.ts`, environment, 'production-workflow-worker');
  await until('production worker readiness', async () => worker.log.includes('workflow-worker.ready') || undefined, 30);
  const completed = await until('original workflow completion', async () => {
    const value = await client.workflow.getHandle(workflowId).describe(); return value.status.name === 'COMPLETED' ? value : undefined;
  });
  assert.equal(completed.runId, temporalRunId);
  await until('fresh non-ready observation cleanup', async () => (await durableState()).pending.length === 0 || undefined, 30);
  const runs = await listEntities<DocumentRun>(database, 'run');
  assert.equal(runs.length, 1); assert.equal(runs[0]!.workItemId, workItemId); assert.equal(runs[0]!.status, 'blocked'); assert.match(runs[0]!.summary, /not configured/);
  assert.deepEqual(runs[0]!.prerequisiteBinding, prerequisiteBinding);
  assert.ok(runs[0]!.contextBundleId);
  const context = await getEntity<ContextBundle>(database, 'context-bundle', runs[0]!.contextBundleId);
  assert.ok(context); assert.equal(context.digest, runs[0]!.contextBundleDigest); assert.deepEqual(context.prerequisiteBinding, prerequisiteBinding);
  const reservations = await listEntities<BudgetReservation>(database, 'budget-reservation');
  assert.equal(reservations.length, 1); assert.equal(reservations[0]!.status, 'released'); assert.equal(reservations[0]!.dispatchedAt, undefined);
  assert.equal(providerDispatchRequests, 0); assert.deepEqual(admissions, [{ status: 201 }]);
  assert.ok(observations.some((value) => value.status === 200 && value.disposition === 'removed' && value.workStatus === 'blocked'));
  const budgetAfter = await request<BudgetProjection>('/api/engagements/eng-northstar/budget');
  for (const field of ['consumedRuntimeSeconds', 'consumedGenerations', 'observedMinor', 'reservedMinor', 'activeReservations'] as const) assert.equal(budgetAfter.budget[field], budgetBefore.budget[field]);
  assert.deepEqual((await listEntities<{ id: string }>(database, 'artifact')).map((value) => value.id).sort(), artifactIds);
  assert.deepEqual((await listEntities<{ id: string }>(database, 'document')).map((value) => value.id).sort(), documentIds);
  const history = await client.workflow.getHandle(workflowId, temporalRunId).fetchHistory();
  assert.equal(history.events?.filter((event) => event.workflowExecutionStartedEventAttributes).length, 1);
  assert.equal(history.events?.filter((event) => event.activityTaskScheduledEventAttributes?.activityType?.name === 'prepareRun').length, 1);
  assert.equal(history.events?.filter((event) => event.activityTaskScheduledEventAttributes?.activityType?.name === 'executeRun').length, 1);
  report = { status: 'passed', verifiedAt: new Date().toISOString(), sourceCommit, namespace, databaseSchema: schema, consumerId: binding.consumerId, bindingDigest: retained.consumer.bindingDigest, workItemId, readyWorkRevision: readyWork.revision, dependencyPlanRevisionId: reviewed.revision.id, dependencyPlanDecisionId: reviewed.decision!.id, prerequisiteBinding, contextBundleId: context.id, contextBundleDigest: context.digest, readyEventSequence: readyEvents[0]!.sequence, workflowId, temporalRunId, apiRunId: runs[0]!.id, budgetReservationId: reservations[0]!.id, providerDispatched: false, chargedRuntimeSeconds: 0, chargedGenerations: 0, monetaryObservationDelta: 0, twoActualSigkills: [ingester.process.signalCode, starter.process.signalCode], acceptedStartResult: accepted['result'], restartedStartResult: conflict['result'], observations, checks: ['Public human work, independently accepted business source/condition, reviewed empty plan and one Ready command', 'Exact prerequisite receipt captured at Ready is retained by the eventual run and immutable context', 'SIGKILL after durable ingest and before any scheduling', 'Actual API/PostgreSQL reopen retains exact cursor and full-scope pending generation', 'Real Temporal SDK accepts stable start; injected response is withheld and child SIGKILLed', 'No activity worker before retry; no API run or charge exists', 'Next persisted due poll gets SDK AlreadyStarted for the same workflow and Temporal run ID', 'Production worker/runner completes that original history with one API admission and missing-provider blocker', 'Pending removed only by later fresh non-ready API observation', 'Undispatched reservation released, zero invocation/runtime/generation/money charge, no generated artifact'], durationMs: Date.now() - startedAt };
  // Keep the variables referenced in case startup failed before cleanup.
  assert.ok(runner.process.pid && worker.process.pid);
} catch (error) { failure = error; }
finally {
  for (const entry of [...children].reverse()) try { await stop(entry); } catch { cleanupErrors.push(`child:${entry.label}`); }
  try { await stopApi(); } catch { cleanupErrors.push('api'); }
  if (database) {
    try { await database.query(`DROP SCHEMA "${schema}" CASCADE`); } catch { cleanupErrors.push('database-schema'); }
    try { await database.close(); } catch { cleanupErrors.push('database-connection'); }
  }
  if (namespaceCreated && connection) try { await connection.operatorService.deleteNamespace({ namespace, namespaceDeleteDelay: { seconds: Long.ZERO } }); } catch { cleanupErrors.push('namespace'); }
  if (connection) try { await connection.close(); } catch { cleanupErrors.push('temporal-connection'); }
  try { await rm(temporary, { recursive: true, force: true }); } catch { cleanupErrors.push('temporary-state'); }
}
const sourceFiles = [
  'apps/workflow-worker/src/server.ts', 'apps/workflow-worker/src/coordinator.ts',
  'apps/workflow-worker/src/api.ts', 'apps/workflow-worker/src/temporal.ts',
  'apps/workflow-worker/src/config.ts', 'apps/workflow-worker/src/lifecycle.ts',
  'apps/api/src/app.ts', 'apps/api/src/dispatcher.ts',
  'apps/runner/src/server.ts', 'apps/runner/src/execution.ts',
  'packages/persistence/src/dispatcher.ts', 'packages/persistence/migrations/0003_dispatcher.sql',
  'packages/contracts/src/dispatcher.ts', 'packages/domain/src/dispatcher.ts',
  'packages/workflows/src/index.ts',
];
const sourceDigests = Object.fromEntries(await Promise.all(sourceFiles.map(async (path) => [path, createHash('sha256').update(await readFile(join(root, path))).digest('hex')])));
const provenance = {
  sourceCommit, sourceDigests, verifierPath,
  verifierDigest: createHash('sha256').update(await readFile(verifierFile)).digest('hex'),
  helperDigests: { [relative(root, probePath).replaceAll('\\', '/')]: createHash('sha256').update(await readFile(probePath)).digest('hex') },
};
await mkdir(`${root}/artifacts`, { recursive: true });
if (failure || cleanupErrors.length || !report) {
  await writeFile(`${root}/artifacts/dispatcher-ambiguity-failure.log`, JSON.stringify({ failedAt: new Date().toISOString(), ...provenance, namespace, databaseSchema: schema, error: failure instanceof Error ? { name: failure.name, message: failure.message } : 'Incomplete verification', cleanupErrors, children: children.map((value) => ({ label: value.label, exitCode: value.process.exitCode, signal: value.process.signalCode, messages: value.messages })) }, null, 2) + '\n');
  throw new Error(`Dispatcher ambiguity verification failed; sanitized failure artifact retained (${cleanupErrors.length} cleanup errors).`);
}
report['cleanup'] = { isolatedChildrenStopped: true, isolatedSchemaDropped: true, namespaceDeletionRequested: true, temporaryStateRemoved: true };
report = { ...report, ...provenance };
await writeFile(`${root}/artifacts/dispatcher-ambiguity-verification.json`, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
