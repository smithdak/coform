// Actual isolated PostgreSQL/API/Temporal admission proof. Public human commands
// create the accepted sources and suggestion request; the only fixture-only
// authority change removes one source-channel membership under its engagement
// lock. Children receive no provider credentials. Both exact failed workflow
// histories and retained pending intent are checked before recording cleanup.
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
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '../packages/persistence/src/index.js';
import type { ArtifactVersion, BudgetProjection, Channel, DispatcherBinding, Evidence, Membership, MessageRevision, WorkItem } from '../packages/contracts/src/index.js';
import { createApp } from '../apps/api/src/app.js';
import type { createDispatcherTemporal } from '../apps/workflow-worker/src/temporal.js';
import { createDocumentSuggestionFixture } from '../apps/api/tests/fixtures/document-suggestions.js';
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
const schema = `coform_dispatcher_authority_${suffix}`;
const namespace = `coform-dispatcher-authority-${suffix}`;
const dispatcherBinding: DispatcherBinding = {
  schemaVersion: 1,
  consumerId: `dispatcher-authority-${suffix}`,
  installationId: `dispatcher-authority-${suffix}`,
  logicalTemporalTargetId: 'existing-loopback-temporal-authority-fixture',
  namespace,
  taskQueue: 'coform-delivery-v1',
  workflowType: 'prepareDeliverable',
  workflowIdentityVersion: 'prepare-v1',
  profileVersion: 'document-ready-v1',
};
const serviceToken = randomUUID();
const humanToken = randomUUID();
const jordanToken = randomUUID();
const temporary = await mkdtemp(join(tmpdir(), 'coform-dispatcher-authority-'));
const children: Array<{ process: ChildProcess; label: string; log: string; expectedStop: boolean; forcedKill: boolean }> = [];
let database: Database | undefined;
let server: ReturnType<typeof serve> | undefined;
let connection: Awaited<ReturnType<typeof Connection.connect>> | undefined;
let namespaceCreated = false;
let report: Record<string, unknown> | undefined;
let failure: unknown;
const cleanupErrors: string[] = [];
const cleanup: Record<string, boolean> = {};
const evidencePath = 'artifacts/dispatcher-authority-verification.json';
const failurePath = 'artifacts/dispatcher-authority-failure.log';
const admissions: Array<{ workItemId: string; expectedRevision: number; status: number; code?: string }> = [];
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
  await connection.workflowService.registerNamespace({ namespace, description: 'Isolated Coform queued current-source/target admission denial proof; no providers.', workflowExecutionRetentionPeriod: { seconds: Long.fromNumber(86400) } });
  namespaceCreated = true;
  database = await createDatabase({ url: databaseUrl, schema });
  const origin = 'http://127.0.0.1';
  const app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { [humanToken]: 'human-alex', [jordanToken]: 'human-jordan' }, providersConfigured: false, executionLimits: { concurrencyLimit: 2, runtimeLimitSeconds: 600, generationLimit: 5 }, dispatcherBindings: [dispatcherBinding] });
  server = serve({ hostname: '127.0.0.1', port: 0, fetch: async (request) => {
    const isAdmission = new URL(request.url).pathname === '/api/internal/runs' && request.method === 'POST';
    const input = isAdmission ? await request.clone().json() as { workItemId: string; expectedRevision: number } : undefined;
    const response = await app.fetch(request);
    if (input) {
      const body = await response.clone().json() as { error?: { code?: string } };
      admissions.push({ ...input, status: response.status, ...(body.error?.code ? { code: body.error.code } : {}) });
    }
    return response;
  } });
  await until('isolated API listener', async () => server!.address() || undefined, 10);
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const apiBase = `http://127.0.0.1:${address.port}`;
  async function login(token: string) {
    const response = await fetch(`${apiBase}/api/auth/session`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
    assert.equal(response.status, 200); const cookie = response.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie); return cookie;
  }
  const alexCookie = await login(humanToken), jordanCookie = await login(jordanToken);
  function publicActor(cookie: string) {
    return (path: string, method = 'GET', body?: unknown): Promise<Response> => {
      assert.ok(path.startsWith('/api/'));
      return fetch(`${apiBase}${path}`, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
    };
  }
  const alex = publicActor(alexCookie), jordan = publicActor(jordanCookie);
  async function internal(path: string, method = 'GET', body?: unknown): Promise<Response> {
    assert.ok(path.startsWith('/api/internal/'));
    return fetch(`${apiBase}${path}`, { method, headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
  }
  async function json<T>(pending: Promise<Response>, status = 200): Promise<T> {
    const response = await pending; const body = await response.json() as unknown;
    assert.equal(response.status, status, 'Fixture public/service response status differed from the declared contract.'); return body as T;
  }
  async function durableState() {
    assert.ok(database);
    const state = await json<{ consumer: { binding: DispatcherBinding; bindingDigest: string; cursor: string } }>(internal(`/api/internal/dispatchers/${dispatcherBinding.consumerId}`));
    const pending = await database.query<{ consumerId: string; workItemId: string; scope: unknown; newestEventSequence: string }>(`SELECT consumer_id AS "consumerId",work_item_id AS "workItemId",scope,newest_event_sequence::text AS "newestEventSequence" FROM dispatcher_pending_work WHERE consumer_id=$1 ORDER BY work_item_id`, [dispatcherBinding.consumerId]);
    return { ...state, pending };
  }
  // All source definitions and acceptance records below use public human commands.
  // This is a synthetic human-authored fixture source, never fabricated agent output.
  const { message } = await json<{ message: MessageRevision }>(alex('/api/channels/channel-discovery/messages', 'POST', { body: 'Human fixture source: the document must identify an accountable reviewer.' }), 201);
  const { workItem: sourceCreated } = await json<{ workItem: WorkItem }>(alex('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Human-authored accepted source fixture', objective: 'Record a small explicitly reviewed requirement for the queued document.', assigneeId: 'human-alex', sourceMessageId: message.id, sourceMessageRevision: message.revision }), 201);
  const sourceCondition = await selectAcceptedRequirement(alex, sourceCreated, { condition: 'The human-authored source names an accountable reviewer.' });
  const source = await json<{ artifact: ArtifactVersion; workItem: WorkItem }>(alex('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: sourceCreated.id, expectedRevision: sourceCondition.workItem.revision, body: 'The accountable reviewer is Jordan. This source was written manually by the isolated human fixture.', mediaType: 'text/plain' }), 201);
  const sourceReview = await json<{ evidence: Evidence }>(jordan(`/api/work-items/${sourceCreated.id}/evidence`, 'POST', { artifactVersionId: source.artifact.id, requirementVersion: sourceCondition.version.id, environment: 'Isolated human fixture review', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'The source explicitly names Jordan as accountable reviewer.' }), 201);
  const acceptedSource = await json<{ workItem: WorkItem }>(jordan(`/api/work-items/${sourceCreated.id}/decisions`, 'POST', { expectedRevision: source.workItem.revision, artifactVersionId: source.artifact.id, evidenceIds: [sourceReview.evidence.id], outcome: 'accepted', reason: 'An independent human accepts this exact manually authored fixture source.' }), 201);
  assert.equal(acceptedSource.workItem.customerAcceptance, 'accepted');
  const { workItem: queuedCreated } = await json<{ workItem: WorkItem }>(alex('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Queued document with subsequently revoked source', objective: 'Prepare a document from the selected accepted source only while its agent retains current source authority.', assigneeId: 'agent-analyst', inputArtifactIds: [source.artifact.id] }), 201);
  const queuedCondition = await selectAcceptedRequirement(alex, queuedCreated, { condition: 'The document must name the accountable reviewer from its explicitly selected accepted source.' });
  const { workItem: sourceReady } = await json<{ workItem: WorkItem }>(alex(`/api/work-items/${queuedCreated.id}`, 'PATCH', { expectedRevision: queuedCondition.workItem.revision, status: 'ready' }));
  assert.equal(sourceReady.origin, undefined, 'The target itself remains free of the revoked source channel origin.');
  const suggestion = await createDocumentSuggestionFixture({ human: alex, internal, sessionToken: alexCookie.slice(alexCookie.indexOf('=') + 1), instruction: 'Suggest a clearer version of the selected sentence; retain exact accepted conditions.' });
  // Stage committed pending rows before changing current source or target authority.
  for (;;) {
    const state = await durableState();
    const page = await json<{ scanned: number; previousCursor: string; cursor: string }>(internal(`/api/internal/dispatchers/${dispatcherBinding.consumerId}/ingest`, 'POST', { bindingDigest: state.consumer.bindingDigest, expectedCursor: state.consumer.cursor }));
    assert.equal(page.previousCursor, state.consumer.cursor); if (page.scanned === 0) break;
  }
  const staged = await durableState();
  assert.deepEqual(staged.pending.map((row) => row.workItemId).sort(), [sourceReady.id, suggestion.workItem.id].sort());
  assert.equal(children.length, 0, 'No worker or runner may start before pending intent is staged and authority changes.');
  const membershipBefore = await getEntity<Membership>(database, 'membership', 'membership-atlas'); assert.ok(membershipBefore);
  const sourceChannel = await getEntity<Channel>(database, 'channel', message.channelId); assert.ok(sourceChannel);
  assert.ok(membershipBefore.channelIds.includes(sourceChannel.id)); assert.ok(sourceChannel.memberIds.includes('agent-analyst'));
  // The sole fixture-only authority mutation: no public membership editor exists.
  // Preserve engagement membership, role and other channels; revoke source-channel access only.
  await database.transaction(async (sql) => {
    await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [sourceReady.scope.engagementId]);
    const current = await getEntity<Membership>(sql, 'membership', membershipBefore.id, true); assert.ok(current);
    await putEntity(sql, 'membership', { ...current, revision: current.revision + 1, channelIds: current.channelIds.filter((id) => id !== sourceChannel.id) });
  });
  const membershipAfter = await getEntity<Membership>(database, 'membership', membershipBefore.id); assert.ok(membershipAfter);
  assert.equal(membershipAfter.role, 'agent'); assert.equal(membershipAfter.revokedAt, undefined);
  assert.deepEqual(membershipAfter.scope, membershipBefore.scope); assert.ok(!membershipAfter.channelIds.includes(sourceChannel.id));
  // These public handoffs legitimately change the current work revision before
  // its first workflow start. They do not replace the original captured target.
  const humanHandoff = await json<{ workItem: WorkItem }>(alex(`/api/work-items/${suggestion.workItem.id}`, 'PATCH', { expectedRevision: suggestion.workItem.revision, assigneeId: 'human-alex', reason: 'A human temporarily takes the queued work before reconsidering its saved target.' }));
  const agentHandoff = await json<{ workItem: WorkItem }>(alex(`/api/work-items/${suggestion.workItem.id}`, 'PATCH', { expectedRevision: humanHandoff.workItem.revision, assigneeId: 'agent-analyst', reason: 'Return ownership; a new saved suggestion request is still required for the changed revision.' }));
  assert.equal(agentHandoff.workItem.status, 'ready'); assert.equal(agentHandoff.workItem.revision, suggestion.workItem.revision + 2);
  assert.deepEqual(agentHandoff.workItem.documentTask, suggestion.workItem.documentTask);
  const cases = [
    { kind: 'revoked-accepted-source', work: sourceReady, workflowId: `prepare:${sourceReady.id}:${sourceReady.revision}`, expectedStatus: 403, expectedCode: 'ACCESS_DENIED' },
    { kind: 'stale-suggestion-work-binding', work: agentHandoff.workItem, workflowId: `prepare:${agentHandoff.workItem.id}:${agentHandoff.workItem.revision}`, expectedStatus: 409, expectedCode: 'STALE_SUGGESTION_TARGET' },
  ];
  async function baselineEntities() {
    assert.ok(database);
    return Object.fromEntries(await Promise.all(['artifact', 'document', 'document-proposal', 'document-suggestion-target', 'evidence', 'decision'].map(async (kind) => [kind, (await listEntities<{ id: string }>(database!, kind)).map((row) => row.id).sort()])));
  }
  async function readyEventRows() {
    assert.ok(database);
    return database.query<{ workItemId: string; count: string; latestSequence: string }>(`SELECT aggregate_id AS "workItemId",count(*)::text AS count,max(sequence)::text AS "latestSequence" FROM outbox WHERE event_type='work.ready' AND aggregate_id IN ($1,$2) GROUP BY aggregate_id ORDER BY aggregate_id`, cases.map((entry) => entry.work.id));
  }
  const readyEventsBeforeWorker = await readyEventRows();
  assert.equal(readyEventsBeforeWorker.length, 2);
  assert.equal(readyEventsBeforeWorker.find((entry) => entry.workItemId === sourceReady.id)?.count, '1');
  assert.equal(readyEventsBeforeWorker.find((entry) => entry.workItemId === suggestion.workItem.id)?.count, '3', 'The original suggestion request and each explicit public handoff publish legitimate Ready events.');
  const expectedPending = staged.pending.map((row) => ({ ...row, newestEventSequence: readyEventsBeforeWorker.find((event) => event.workItemId === row.workItemId)!.latestSequence }));
  assert.equal(expectedPending.find((row) => row.workItemId === sourceReady.id)?.newestEventSequence, staged.pending.find((row) => row.workItemId === sourceReady.id)?.newestEventSequence);
  assert.deepEqual(sourceReady.inputArtifactIds, [source.artifact.id]);
  const originalEntities = await baselineEntities();
  const budgetBefore = await json<BudgetProjection>(alex('/api/engagements/eng-northstar/budget'));
  assert.equal(budgetBefore.availableConcurrency, 2); assert.equal(budgetBefore.availableGenerations, 5);
  console.log(JSON.stringify({ event: 'dispatcher-authority.queued-before-revocation', namespace, cursor: staged.consumer.cursor, cases: cases.map((entry) => ({ kind: entry.kind, workItemId: entry.work.id, workRevision: entry.work.revision, workflowId: entry.workflowId, expectedCode: entry.expectedCode })) }));
  const runnerPort = await freePort();
  const environment: NodeJS.ProcessEnv = { PATH: process.env['PATH'], LANG: process.env['LANG'] ?? 'C.UTF-8', COFORM_SERVICE_TOKEN: serviceToken, COFORM_API_URL: apiBase, COFORM_RUNNER_URL: `http://127.0.0.1:${runnerPort}`, COFORM_RUNNER_PORT: String(runnerPort), COFORM_RUNNER_HOST: '127.0.0.1', COFORM_RUNNER_DATA_DIR: join(temporary, 'runner'), TEMPORAL_ADDRESS: temporalAddress, TEMPORAL_NAMESPACE: namespace, COFORM_DISPATCHER_BINDINGS: JSON.stringify([dispatcherBinding]), COFORM_DISPATCHER_CONSUMER_ID: dispatcherBinding.consumerId };
  child('apps/runner/src/server.ts', environment, 'isolated unconfigured runner');
  await until('isolated runner listener', async () => { try { return (await fetch(`${environment['COFORM_RUNNER_URL']}/health`, { signal: AbortSignal.timeout(1000) })).ok || undefined; } catch { return undefined; } }, 15);
  assert.equal((await fetch(`${environment['COFORM_RUNNER_URL']}/ready`)).status, 503);
  const worker = child('apps/workflow-worker/src/server.ts', environment, 'isolated production Temporal worker');
  await until('production Temporal worker', async () => worker.log.includes('workflow-worker.ready') || undefined, 30);
  const client = new Client({ connection, namespace });
  const initialRuns = await Promise.all(cases.map(async (entry) => {
    const first = await until(`first actual workflow ${entry.kind}`, async () => {
      try { return await client.workflow.getHandle(entry.workflowId).describe(); }
      catch (error) { if (error instanceof Error && error.name === 'WorkflowNotFoundError') return undefined; throw error; }
    });
    return { ...entry, temporalRunId: first.runId };
  }));
  const histories = await Promise.all(initialRuns.map(async (entry) => {
    const failed = await until(`actual denied admission ${entry.kind}`, async () => { const description = await client.workflow.getHandle(entry.workflowId, entry.temporalRunId).describe(); return description.status.name === 'FAILED' ? description : undefined; });
    const history = await client.workflow.getHandle(entry.workflowId, failed.runId).fetchHistory();
    const attempts = (history.events ?? []).flatMap((event) => event.activityTaskStartedEventAttributes ? [event.activityTaskStartedEventAttributes.attempt] : []);
    assert.ok(attempts.includes(5), 'Actual workflow history must exhaust five failed activity attempts.');
    return { kind: entry.kind, workflowId: entry.workflowId, temporalRunId: failed.runId, status: failed.status.name, activityAttempts: attempts };
  }));
  await stop(worker.process); assert.equal(worker.forcedKill, false);
  for (const entry of cases) {
    const actual = admissions.filter((row) => row.workItemId === entry.work.id);
    assert.ok(actual.length >= 5);
    assert.ok(actual.every((row) => row.expectedRevision === entry.work.revision && row.status === entry.expectedStatus && row.code === entry.expectedCode), `Expected exact current ${entry.expectedCode} denial for ${entry.kind}.`);
    assert.deepEqual(await getEntity<WorkItem>(database, 'work', entry.work.id), entry.work, 'Failed admission must not mutate Ready work or captured task.');
  }
  const observedWorkflowIds = new Set<string>();
  for await (const entry of client.workflow.list()) observedWorkflowIds.add(entry.workflowId);
  assert.deepEqual([...observedWorkflowIds].sort(), cases.map((entry) => entry.workflowId).sort(), 'Only the two stable current-revision workflow identities may exist in the isolated namespace.');
  const finalState = await durableState(); assert.deepEqual([...finalState.pending], expectedPending, 'Denied work retains exact intent at the latest legitimate public Ready generation.');
  const readyEvents = await readyEventRows();
  assert.deepEqual(readyEvents, readyEventsBeforeWorker, 'Admission retries must not invent another Ready event after public fixture setup.');
  for (const kind of ['run', 'budget-reservation', 'grant', 'context-bundle', 'document-suggestion-execution']) assert.equal((await listEntities(database, kind)).length, 0, `${kind} must not exist after failed current-authority admission`);
  assert.deepEqual(await baselineEntities(), originalEntities, 'Only public fixture sources/acceptance records exist; no output is created.');
  const budgetAfter = await json<BudgetProjection>(alex('/api/engagements/eng-northstar/budget'));
  for (const key of ['reservedMinor', 'observedMinor', 'reservedRuntimeSeconds', 'consumedRuntimeSeconds', 'reservedGenerations', 'consumedGenerations', 'activeReservations'] as const) { assert.equal(budgetAfter.budget[key], budgetBefore.budget[key]); assert.equal(budgetAfter.budget[key], 0); }
  assert.equal(budgetAfter.unknownMoneyReservations, 0);
  report = { status: 'passed', verifiedAt: new Date().toISOString(), namespace, databaseSchema: schema, binding: dispatcherBinding, staged, expectedPending, finalState, histories, admissions, readyEventsBeforeWorker, readyEvents, source: { workItemId: acceptedSource.workItem.id, artifactVersionId: source.artifact.id, artifactDigest: source.artifact.digest, channelId: sourceChannel.id, sourceMessageId: message.id, sourceMessageRevision: message.revision, selectedRequirementVersionId: queuedCondition.version.id }, fixtureOnlyMembershipMutation: { kind: 'remove-source-channel-from-agent-membership-under-engagement-lock', membershipId: membershipBefore.id, actorId: membershipBefore.actorId, beforeRevision: membershipBefore.revision, afterRevision: membershipAfter.revision, removedChannelId: sourceChannel.id, engagementMembershipRetained: true }, staleSuggestion: { targetId: suggestion.target.id, targetDigest: suggestion.target.digest, capturedWorkRevision: suggestion.target.workRevision, currentWorkRevision: agentHandoff.workItem.revision, publicHandoffs: 2, readyEventsFromPublicCommands: 3, originalReadyEventPreserved: true, note: 'Two explicit public handoffs legitimately advance the work revision before its first workflow start, publishing two legitimate new Ready events after the original request. The dispatcher uses only prepare:<workId>:<currentRevision>; it does not fabricate a retry identity or replace the stale captured target.' }, budgetBefore, budgetAfter, providerDispatched: false, createdExecutions: 0, createdReservations: 0, generatedOutputs: 0, checks: ['Durable ingestion before current source/target changes and before starting the production worker', 'Only fixture mutation revokes source-channel membership under the engagement lock; target and engagement membership remain current', 'Actual production Temporal activities return exact ACCESS_DENIED for retained source and STALE_SUGGESTION_TARGET for the old captured work binding', 'Each actual failed Temporal history exhausts five activity attempts', 'Only stable current-revision workflow IDs and no new Ready events after the explicit public request/handoffs', 'No run, grant, reservation, context bundle, proposal or generated output', 'Both exact pending intents remain at their latest legitimate public Ready generations for later authoritative consideration', 'No provider credentials, invocation or budget charges'] };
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
const sourceFiles = ['apps/workflow-worker/src/server.ts', 'apps/workflow-worker/src/coordinator.ts', 'apps/workflow-worker/src/api.ts', 'apps/workflow-worker/src/temporal.ts', 'apps/workflow-worker/src/lifecycle.ts', 'apps/api/src/dispatcher.ts', 'packages/persistence/src/dispatcher.ts', 'packages/workflows/src/index.ts', 'apps/api/src/document-suggestions.ts', 'packages/domain/src/document-suggestions.ts'];
const sourceDigests = Object.fromEntries(await Promise.all(sourceFiles.map(async (path) => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
await mkdir('artifacts', { recursive: true });
function sanitized(value: string) {
  for (const secret of [serviceToken, humanToken, jordanToken, password, databaseUrl]) if (secret) value = value.replaceAll(secret, '[redacted]');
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
if (report['status'] !== 'passed') throw new Error(`Dispatcher authority verification failed; inspect ${failurePath}.`);
