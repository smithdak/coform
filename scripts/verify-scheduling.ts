import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, totalmem, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { createApp } from '../apps/api/src/app.js';
import { northstarScope } from '../apps/api/src/seed.js';
import { acceptRequirement } from '../apps/api/tests/fixtures/requirements.js';
import { githubFixture, sourceBinding, sourceCommit } from '../apps/api/tests/fixtures/github-source.js';
import { createDatabase, getEntity, listEntities, putEntity, appendEvent } from '../packages/persistence/src/index.js';
import { createDispatcherApi } from '../apps/workflow-worker/src/api.js';
import { createDispatcher } from '../apps/workflow-worker/src/coordinator.js';
import { createSchedulingTemporal, schedulingActivity, schedulingTemporalImage } from './verify-scheduling-temporal.js';
import { createSchedulingOverlap, completedSelectedOverlap, schedulingOverlapMaxMs, schedulingRunnerReadinessMs, type OverlapCandidate } from './verify-scheduling-overlap.js';
import { delegationUsage } from '../packages/domain/src/delegation.js';
import type { ArtifactVersion, Budget, BudgetReservation, Channel, DelegationDetail, DelegationProposal, DocumentRun, Membership, Scope, WorkItem, DispatcherBinding } from '../packages/contracts/src/index.js';
import type { DeliveryActivities, PreparedRun } from '../packages/workflows/src/index.js';

// This profile never reads .env, installed records or provider account configuration.
const rawUrl = process.env['TEST_DATABASE_URL']; assert.ok(rawUrl, 'Set TEST_DATABASE_URL to a disposable local PostgreSQL database.');
const url = new URL(rawUrl); assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.search && !url.hash);
const profile = { engagements: 4, approvedMandates: 8, childrenPerMandate: 4, childTasks: 32, initiallyEligibleChildren: 24, recoveredSourceChildren: 4, dispatcherReplicas: 2, runnerProcesses: 2, runnerCapacity: 1, temporalWorkers: 1, temporalActivitySlotsPerWorker: 2, providerDelayMs: [80, 160, 240], providerReservationMinor: 50, syntheticBillMinor: 3, parentConcurrency: 1, globalConcurrencyPerEngagement: 2, unknownScopeConcurrency: 1, overlapCoordination: 'The first observed actual provider entrant from each of two predeclared healthy engagement cohorts waits for both entries; later same-engagement entrants continue immediately. All calls then use their original synthetic delay.' };
// Declare limits before measurement. A failed limit remains failed in the report.
const limits = { totalMeasuredMs: 180_000, initialConsiderationMaxMs: 15_000, eligibleCompletionMaxMs: 120_000, sourceRecoveryMaxMs: 60_000, providerInvocationsPerRun: 1, unexpectedErrors: 0, runnerReadinessMaxMs: schedulingRunnerReadinessMs, overlapCoordinationAllowanceMs: 10_000, overlapInterruptedRunnerRestarts: 2, overlapRendezvousMaxMs: schedulingOverlapMaxMs };
const measuredSources = ['scripts/verify-scheduling-overlap.ts', 'scripts/verify-scheduling-overlap.test.ts', 'scripts/verify-scheduling.ts', 'scripts/verify-scheduling-provider.ts', 'scripts/verify-scheduling-runner.ts', 'scripts/verify-scheduling-temporal.ts', 'apps/api/src/app.ts', 'apps/api/src/budgets.ts', 'apps/api/src/delegation.ts', 'apps/api/src/dispatcher.ts', 'apps/api/src/source-ingestion.ts', 'apps/api/src/github-source.ts', 'apps/workflow-worker/src/coordinator.ts', 'apps/workflow-worker/src/api.ts', 'apps/workflow-worker/src/temporal.ts', 'apps/runner/src/execution.ts', 'apps/runner/src/journal.ts', 'packages/workflows/src/index.ts', 'packages/persistence/src/dispatcher.ts', 'packages/domain/src/budget.ts', 'packages/domain/src/delegation.ts', 'packages/runtime-api/src/index.ts'];
const fingerprint = async () => Object.fromEntries(await Promise.all(measuredSources.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
const sourceHashes = await fingerprint();
const output = resolve(process.env['COFORM_SCHEDULING_REPORT'] ?? 'artifacts/release-scheduling-report.json');
const base = await mkdtemp(join(tmpdir(), 'coform-scheduling-'));
const schema = `coform_scheduling_${randomUUID().replaceAll('-', '')}`;
const database = await createDatabase({ url: rawUrl, schema });
const syntheticToken = randomUUID(), serviceToken = randomUUID(); const webOrigin = 'http://127.0.0.1';
const scopeFor = (label: string): Scope => ({ ...northstarScope, engagementId: `schedule-${label}-${randomUUID()}` });
const scopes = { healthyA: scopeFor('healthy-a'), healthyB: scopeFor('healthy-b'), source: scopeFor('source'), unknown: scopeFor('unknown') };
const healthyScopes = new Set([scopes.healthyA.engagementId, scopes.healthyB.engagementId]);
const binding: DispatcherBinding = { schemaVersion: 1, consumerId: `schedule-${randomUUID()}`, installationId: randomUUID(), logicalTemporalTargetId: randomUUID(), namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
const github = githubFixture(); let sourceOnline = true;
const githubBinding = { ...sourceBinding, scope: scopes.source, audience: ['human-alex', 'agent-analyst'] };
let server: ReturnType<typeof serve> | undefined, origin = '', cookie = '';
let temporal: Awaited<ReturnType<typeof createSchedulingTemporal>> | undefined;
const shutdown = new AbortController();
const lifetime = setTimeout(() => shutdown.abort(new Error('The rehearsal exceeded its five-minute setup/execution lifetime.')), 300_000);
const interrupted = () => shutdown.abort(new Error('The rehearsal was interrupted.'));
process.once('SIGINT', interrupted); process.once('SIGTERM', interrupted);
const loops: Promise<void>[] = [];
const providerEvents: Array<{ type: string; runId: string; workItemId: string; at: string; delayMs?: number; runner: number }> = [];
const operations: Array<{ name: string; status: number; code?: string; ms: number }> = [];
const consideration: Array<{ workItemId: string; sequence: string; atMs: number; consideredAt: string }> = [];
const workflows: Array<{ workflowId: string; workItemId: string; result: string; atMs: number }> = [];
const dispatcherFailures: unknown[] = [], faults: Array<{ type: string; runId: string; atMs: number; oldWorkerId?: string; newWorkerId?: string }> = [];
const retries: Array<{ workItemId: string; revision: number; reason: string }> = [];
const runners: Array<{ child: ChildProcess; port: number; workerId: string; directory: string; generation: number }> = [];
const runnerGenerations: Array<{ index: number; generation: number; processId: number; workerId: string; port: number }> = [];
let schemaOid: string | undefined;
const faultHandled = new Set<string>(); const asynchronous = new Set<Promise<void>>(); const asynchronousErrors: string[] = [];
const children: WorkItem[] = [], mandates: DelegationDetail[] = []; const readyAt = new Map<string, number>(), completedAt = new Map<string, number>();
let overlapCandidates: OverlapCandidate[] = [];
let overlap: ReturnType<typeof createSchedulingOverlap> | undefined;
let uncertainWorkId = '', lostResultWorkId = '', started = 0, restoredAt = 0, observedUnknownAt = 0, restoredWallTime = 0;
let result: Record<string, unknown> = {}, failed: unknown;
class RequestFailure extends Error { constructor(readonly status: number, readonly code: string) { super(`Synthetic rehearsal request refused: ${status}/${code}`); } }
async function request(path: string, method = 'GET', body?: unknown, internal = false, key: string = randomUUID(), signal?: AbortSignal): Promise<Response> {
  const begin = performance.now();
  const response = await fetch(`${origin}${path}`, { method, headers: { ...(internal ? { Authorization: `Bearer ${serviceToken}` } : { Cookie: cookie, Origin: webOrigin }), 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.any([shutdown.signal, ...(signal ? [signal] : []), AbortSignal.timeout(10_000)]) });
  const bytes = await response.text();
  const data = JSON.parse(bytes) as { error?: { code?: string } };
  if (started) operations.push({ name: path.includes('/internal/runs') ? method === 'GET' ? 'read-run' : path.endsWith('/dispatch') ? 'dispatch' : path.endsWith('/checkpoint') ? 'checkpoint' : 'admission' : path.includes('provider-receipts') ? 'provider-receipt' : 'public-control', status: response.status, ...(data.error?.code ? { code: data.error.code } : {}), ms: performance.now() - begin });
  return new Response(bytes, { status: response.status });
}
async function value<T>(path: string, method = 'GET', body?: unknown, internal = false, key?: string, signal?: AbortSignal): Promise<T> {
  const response = await request(path, method, body, internal, key, signal); const data = await response.json() as { error?: { code?: string } };
  if (!response.ok) throw new RequestFailure(response.status, data.error?.code ?? 'UNKNOWN'); return data as T;
}
function track(action: Promise<void>) { asynchronous.add(action); action.catch(error => asynchronousErrors.push(error instanceof Error ? error.message : 'Unknown fixture fault')).finally(() => asynchronous.delete(action)); }
async function stopRunner(index: number) {
  const runner = runners[index]; if (!runner || runner.child.exitCode !== null || runner.child.signalCode) return;
  const exited = new Promise<void>(resolveExit => runner.child.once('exit', () => resolveExit())); runner.child.kill('SIGKILL');
  await Promise.race([exited, pause(5000).then(() => { throw new Error('The owned runner did not stop within five seconds.'); })]);
}
async function launchRunner(index: number, port = 0): Promise<void> {
  const directory = runners[index]?.directory ?? join(base, `runner-${index}`); await mkdir(directory, { mode: 0o700, recursive: true });
  const generation = (runners[index]?.generation ?? 0) + 1; const config = join(base, `runner-${index}-${generation}.json`);
  await writeFile(config, JSON.stringify({ api: origin, token: serviceToken, journal: directory, port, uncertainWorkIds: children.filter(work => work.scope.engagementId === scopes.unknown.engagementId).map(work => work.id), lostResultWorkId, injectLostResult: !faultHandled.has('checkpoint-committed-response-withheld'), overlapWorkIds: overlapCandidates.map(row => row.workItemId), overlapDeadlineMs: limits.overlapRendezvousMaxMs }), { mode: 0o600 });
  const child = fork(new URL('./verify-scheduling-runner.ts', import.meta.url), [config], { execArgv: ['--import', 'tsx'], env: { PATH: process.env['PATH'], LANG: 'C' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let diagnostics = ''; child.stderr?.on('data', (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString()).slice(-4000); });
  await new Promise<void>((resolveReady, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Runner readiness deadline: ${diagnostics}`)); }, limits.runnerReadinessMaxMs);
    child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', code => { clearTimeout(timer); reject(new Error(`Runner exited before readiness (${code}): ${diagnostics}`)); });
    child.on('message', (input: unknown) => {
      const event = input as { type: string; port?: number; workerId?: string; runId?: string; workItemId?: string; at?: string; delayMs?: number };
      if (event.type === 'runner-ready') { clearTimeout(timer); runners[index] = { child, directory, port: event.port!, workerId: event.workerId!, generation }; runnerGenerations.push({ index, generation, processId: child.pid!, workerId: event.workerId!, port: event.port! }); resolveReady(); return; }
      if (event.runId && event.workItemId && event.at) providerEvents.push({ type: event.type, runId: event.runId, workItemId: event.workItemId, at: event.at, ...(event.delayMs === undefined ? {} : { delayMs: event.delayMs }), runner: index });
      if (event.type === 'provider-started' && event.runId && event.workItemId && event.at) overlap?.enter({ runId: event.runId, workItemId: event.workItemId, at: event.at, runner: index }, message => {
        child.send(message, error => { if (error) overlap?.fail('The selected provider process lost its overlap IPC connection.'); });
      });
      if (event.type === 'scheduling-overlap-failed' && overlapCandidates.some(row => row.workItemId === event.workItemId)
        && providerEvents.some(row => row.type === 'provider-started' && row.workItemId === event.workItemId && row.runId === event.runId && row.runner === index)) overlap?.fail('A candidate provider invocation refused or aborted its bounded overlap wait.');
      if (event.type === 'duplicate-dispatch-confirmed') faults.push({ type: event.type, runId: event.runId!, atMs: performance.now() - started });
      const uncertain = event.type === 'provider-started' && children.some(work => work.id === event.workItemId && work.scope.engagementId === scopes.unknown.engagementId);
      const lost = event.type === 'checkpoint-committed-response-withheld';
      const kind = uncertain ? 'provider-interrupted' : event.type;
      if ((uncertain || lost) && !faultHandled.has(kind)) {
        if (uncertain) uncertainWorkId = event.workItemId!;
        faultHandled.add(kind); track((async () => {
          const original = runners[index]!; await stopRunner(index); await launchRunner(index, original.port);
          const run = await getEntity<DocumentRun>(database, 'run', event.runId!); assert.ok(run);
          const replay = await fetch(`http://127.0.0.1:${original.port}/execute`, { method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ run: { id: run.id, fencingGeneration: run.fencingGeneration } }), signal: AbortSignal.timeout(10_000) });
          assert.equal(replay.status, 200); assert.equal((await replay.json() as { status: string }).status, uncertain ? 'blocked' : 'verifying');
          if (uncertain) {
            const work = await getEntity<WorkItem>(database, 'work', run.workItemId); assert.ok(work);
            await value(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'blocked', reason: 'Synthetic operator stops an interrupted invocation; preserve its unknown provider charge.' });
          }
          faults.push({ type: kind, runId: run.id, atMs: performance.now() - started, oldWorkerId: original.workerId, newWorkerId: runners[index]!.workerId });
        })());
      }
    });
  });
}
async function settleKnownReceipts() {
  const reservations = await listEntities<BudgetReservation>(database, 'budget-reservation');
  for (const held of reservations.filter(row => row.moneyStatus === 'unknown' && row.status === 'reconciled' && (healthyScopes.has(row.scope.engagementId) || restoredAt && row.scope.engagementId === scopes.source.engagementId))) {
    const projection = await value<{ budget: Budget }>(`/api/engagements/${held.scope.engagementId}/budget`);
    try { await value(`/api/engagements/${held.scope.engagementId}/budget/provider-receipts`, 'POST', { expectedRevision: projection.budget.revision, reservationId: held.id, observedMinor: profile.syntheticBillMinor, receiptRef: `synthetic-scheduling:${held.id}` }); }
    catch (error) { if (!(error instanceof RequestFailure) || error.status !== 409) throw error; }
  }
}
try {
  const [schemaIdentity] = await database.query<{ oid: string }>('SELECT oid::text AS oid FROM pg_namespace WHERE nspname=$1', [schema]);
  assert.ok(schemaIdentity); schemaOid = schemaIdentity.oid;
  const app = await createApp({ database, webOrigin, sessionTokens: { [syntheticToken]: 'human-alex' }, serviceToken, providersConfigured: true, dispatcherBindings: [binding], executionLimits: { limitMinor: 1000, providerReservationMinor: 50, runtimeLimitSeconds: 2400, generationLimit: 20, concurrencyLimit: 2 }, githubSources: { bindings: [githubBinding] }, githubCredentials: () => 'synthetic-scheduling-no-account', githubFetch: async (url, options) => sourceOnline ? github.fetch(url, options) : new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } }) });
  const template = (await getEntity<{ id: string; scope: Scope; name: string }>(database, 'engagement', northstarScope.engagementId))!;
  const memberships = await listEntities<Membership>(database, 'membership', northstarScope.engagementId); const templateChannels = await listEntities<Channel>(database, 'channel', northstarScope.engagementId);
  await database.transaction(async sql => {
    for (const [label, scope] of Object.entries(scopes)) {
      await putEntity(sql, 'engagement', { ...template, id: scope.engagementId, scope, name: `Synthetic scheduling ${label}` }, true);
      const channels = templateChannels.map(channel => ({ ...channel, id: `schedule-${label}-${channel.id}`, scope }));
      for (const channel of channels) await putEntity(sql, 'channel', channel, true);
      for (const membership of memberships.filter(row => ['human-alex', 'agent-analyst'].includes(row.actorId))) await putEntity(sql, 'membership', { ...membership, id: `schedule-${label}-${membership.id}`, scope, channelIds: channels.map(channel => channel.id) }, true);
    }
  });
  await new Promise<void>((resolveReady, reject) => { server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolveReady()); server.once('error', reject); });
  const address = server!.address(); assert.ok(address && typeof address !== 'string'); origin = `http://127.0.0.1:${address.port}`;
  const login = await fetch(`${origin}/api/auth/session`, { method: 'POST', headers: { Origin: webOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: syntheticToken }) }); assert.equal(login.status, 200); cookie = login.headers.get('set-cookie')!.split(';')[0]!; await login.arrayBuffer();
  const imported = await value<{ artifact: ArtifactVersion }>(`/api/engagements/${scopes.source.engagementId}/sources/github`, 'POST', { bindingId: githubBinding.id, commit: sourceCommit, path: githubBinding.paths[0] });
  for (const [label, scope] of Object.entries(scopes)) {
    const budget = await value<{ budget: Budget }>(`/api/engagements/${scope.engagementId}/budget`);
    await value(`/api/engagements/${scope.engagementId}/budget/policy`, 'PUT', { expectedRevision: budget.budget.revision, limitMinor: 1000, runtimeLimitSeconds: 2400, generationLimit: 20, concurrencyLimit: label === 'unknown' ? 1 : 2 });
    const condition = await acceptRequirement((path, method, body) => request(path, method, body), scope.engagementId);
    const count = label.startsWith('healthy') ? 3 : 1;
    for (let index = 0; index < count; index++) {
      let parent = (await value<{ workItem: WorkItem }>(`/api/engagements/${scope.engagementId}/work-items`, 'POST', { title: `Synthetic ${label} parent ${index + 1}`, assigneeId: 'agent-analyst', ...(label === 'source' ? { inputArtifactIds: [imported.artifact.id] } : {}) })).workItem;
      parent = (await value<{ workItem: WorkItem }>(`/api/work-items/${parent.id}/requirements`, 'POST', { expectedRevision: parent.revision, requirements: [condition.requirementRef] })).workItem;
      const proposed = await value<{ delegation: { proposal: DelegationProposal } }>(`/api/work-items/${parent.id}/delegations`, 'POST', { expectedParentRevision: parent.revision, children: Array.from({ length: 4 }, (_, child) => ({ title: `Synthetic ${label} specialist ${index + 1}.${child + 1}`, objective: 'Prepare a bounded synthetic discovery brief to measure scheduling and durable accounting, not provider quality.', assigneeId: 'agent-analyst', documentProfile: 'discovery@1' })), limits: { costMinor: 200, runtimeSeconds: 480, generations: 4, concurrency: 1 }, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString(), reason: 'Synthetic human proposes the exact scheduling workload.' });
      const accepted = (await value<{ delegation: DelegationDetail }>(`/api/delegations/${proposed.delegation.proposal.id}/decision`, 'POST', { expectedDigest: proposed.delegation.proposal.digest, outcome: 'accepted', reason: 'Synthetic human reviews these child terms and aggregate limits. Starts remain explicit.' })).delegation; mandates.push(accepted);
      for (const node of accepted.proposal.children) { const work = await getEntity<WorkItem>(database, 'work', node.workItemId); assert.ok(work); children.push(work); }
    }
  }
  uncertainWorkId = children.find(work => work.scope.engagementId === scopes.unknown.engagementId)!.id;
  lostResultWorkId = children.find(work => work.scope.engagementId === scopes.healthyA.engagementId)!.id;
  overlapCandidates = children.filter(work => healthyScopes.has(work.scope.engagementId)).map(work => { assert.ok(work.delegationBinding); return { workItemId: work.id, engagementId: work.scope.engagementId, parentAllocationId: work.delegationBinding.allocationId }; });
  assert.equal(overlapCandidates.length, profile.initiallyEligibleChildren);
  overlap = createSchedulingOverlap({ candidates: overlapCandidates, deadlineMs: limits.overlapRendezvousMaxMs, onFailure(message) { asynchronousErrors.push(message); shutdown.abort(new Error(message)); } });
  await Promise.all([launchRunner(0), launchRunner(1)]);
  const availableRunners = new Set([0, 1]);
  const activities: DeliveryActivities = {
    prepareRun: input => schedulingActivity(signal => value<PreparedRun>('/api/internal/runs', 'POST', input, true, `run:${input.workItemId}:${input.expectedRevision}`, signal)),
    executeRun: input => schedulingActivity(async signal => {
      while (!availableRunners.size) await pause(25, undefined, { signal });
      const index = availableRunners.values().next().value!; availableRunners.delete(index);
      try {
      const response = await fetch(`http://127.0.0.1:${runners[index]!.port}/execute`, { method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.any([signal, AbortSignal.timeout(130_000)]) });
      if (!response.ok) throw new RequestFailure(response.status, 'RUNNER_REQUEST'); return await response.json() as { status: 'verifying' | 'blocked' | 'cancelled' };
      } finally { availableRunners.add(index); }
    }),
  };
  temporal = await createSchedulingTemporal({ directory: base, binding, activities });
  // Put an unavailable source first so favorable ordering cannot hide cross-scope blocking.
  const ordered = [...children.filter(work => work.scope.engagementId === scopes.source.engagementId), ...children.filter(work => work.scope.engagementId === scopes.unknown.engagementId), ...children.filter(work => healthyScopes.has(work.scope.engagementId))];
  for (const work of ordered) { const ready = (await value<{ workItem: WorkItem }>(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'ready' })).workItem; Object.assign(work, ready); }
  sourceOnline = false;
  // Duplicate and obsolete event payloads cannot supply authority; current API metadata owns admission.
  for (const work of children.slice(0, 3)) await appendEvent(database, { type: 'work.ready', scope: work.scope, aggregateId: work.id, payload: { workItem: { ...work, revision: 1, status: 'ready' } } });
  const originalApi = await createDispatcherApi({ url: origin, token: serviceToken, binding, request: async (input, options) => {
    const begin = performance.now(); const response = await fetch(input, options); const data = await response.clone().json() as { error?: { code?: string } };
    if (started) operations.push({ name: 'dispatcher-' + new URL(String(input)).pathname.split('/').at(-1)!, status: response.status, ...(data.error?.code ? { code: data.error.code } : {}), ms: performance.now() - begin });
    return response;
  } });
  const api = { ...originalApi, async poll(operation: Parameters<typeof originalApi.poll>[0]) { const response = await originalApi.poll(operation); for (const pending of response.pending) consideration.push({ workItemId: pending.workItemId, sequence: pending.newestEventSequence, atMs: performance.now() - started, consideredAt: pending.lastConsideredAt! }); return response; } };
  const startPort = { async start(admission: Parameters<NonNullable<typeof temporal>['dispatcher']['start']>[0], operation: Parameters<NonNullable<typeof temporal>['dispatcher']['start']>[1]) { const response = await temporal!.dispatcher.start(admission, operation); workflows.push({ workflowId: admission.workflowId, workItemId: admission.request.workItemId, result: response, atMs: performance.now() - started }); return response; } };
  const makeDispatcher = () => createDispatcher({ binding, api, temporal: startPort, onError: failure => dispatcherFailures.push(failure) });
  const first = await makeDispatcher(); const second = await makeDispatcher();
  for (let page = 0; page < 20; page++) { const operation = { signal: shutdown.signal, deadline: Date.now() + 10_000 }; const state = await api.state(operation); const response = await api.ingest(state.consumer.cursor, operation); if (response.scanned === 0) break; assert.notEqual(page, 19, 'Fixture outbox exceeded its bound.'); }
  const outOfOrderObservations: Array<{ workItemId: string; result: unknown }> = [];
  for (const work of children.slice(0, 3)) {
    const [old] = await database.query<{ newest_event_sequence: string }>('SELECT newest_event_sequence::text FROM dispatcher_pending_work WHERE consumer_id=$1 AND work_item_id=$2', [binding.consumerId, work.id]); assert.ok(old);
    await appendEvent(database, { type: 'work.ready', scope: work.scope, aggregateId: work.id, payload: { workItem: { ...work, revision: 1, status: 'cancelled' } } });
    const operation = { signal: shutdown.signal, deadline: Date.now() + 10_000 }; const state = await api.state(operation); await api.ingest(state.consumer.cursor, operation);
    const observed = await api.observe(work.id, old.newest_event_sequence, operation);
    assert.equal(observed.disposition, 'superseded'); outOfOrderObservations.push({ workItemId: work.id, result: observed });
  }
  const initialOrder = (await database.query<{ work_item_id: string }>('SELECT work_item_id FROM dispatcher_pending_work WHERE consumer_id=$1 ORDER BY next_eligible_at,last_considered_at NULLS FIRST,work_item_id', [binding.consumerId])).map(row => row.work_item_id); assert.equal(initialOrder.length, 32);
  started = performance.now(); for (const work of children) readyAt.set(work.id, started);
  await first.pollOnce(shutdown.signal);
  loops.push(first.run(shutdown.signal), second.run(shutdown.signal));
  while (performance.now() - started < limits.totalMeasuredMs) {
    if (asynchronousErrors.length) throw new Error(asynchronousErrors.join('; '));
    shutdown.signal.throwIfAborted();
    await settleKnownReceipts();
    const work = await listEntities<WorkItem>(database, 'work'); const reservations = await listEntities<BudgetReservation>(database, 'budget-reservation');
    for (const candidate of work.filter(row => children.some(child => child.id === row.id))) {
      if (candidate.status === 'verifying' && !completedAt.has(candidate.id)) completedAt.set(candidate.id, performance.now());
      // A definite unused dispatch refusal requires an explicit human retry. Record it separately from scheduler progress.
      if (candidate.status === 'blocked' && (healthyScopes.has(candidate.scope.engagementId) || restoredAt && candidate.scope.engagementId === scopes.source.engagementId)) {
        const latest = reservations.filter(row => row.workItemId === candidate.id).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        if (latest?.status === 'released') { await value(`/api/work-items/${candidate.id}`, 'PATCH', { expectedRevision: candidate.revision, status: 'ready' }); retries.push({ workItemId: candidate.id, revision: candidate.revision, reason: 'Explicit synthetic human retry after proven unused reservation release.' }); }
      }
    }
    if (!observedUnknownAt && reservations.some(row => row.scope.engagementId === scopes.unknown.engagementId && row.moneyStatus === 'unknown')) observedUnknownAt = performance.now();
    const healthy = children.filter(row => healthyScopes.has(row.scope.engagementId));
    if (!restoredAt && healthy.every(row => completedAt.has(row.id)) && observedUnknownAt && faults.some(row => row.type === 'checkpoint-committed-response-withheld')) { restoredAt = performance.now(); restoredWallTime = Date.now(); sourceOnline = true; }
    const source = children.filter(row => row.scope.engagementId === scopes.source.engagementId);
    if (restoredAt && source.every(row => completedAt.has(row.id)) && asynchronous.size === 0) break;
    await pause(100, undefined, { signal: shutdown.signal });
  }
  await settleKnownReceipts();
  shutdown.abort(); await Promise.all(loops); await Promise.all(asynchronous);
  const allRuns = await listEntities<DocumentRun>(database, 'run'); const reservations = await listEntities<BudgetReservation>(database, 'budget-reservation');
  const budgetEntries = (await listEntities<{ budget: Budget; reservation?: BudgetReservation }>(database, 'budget-ledger-entry')).filter(row => Object.values(scopes).some(scope => scope.engagementId === row.budget.scope.engagementId)).sort((a, b) => a.budget.scope.engagementId.localeCompare(b.budget.scope.engagementId) || a.budget.revision - b.budget.revision);
  const allocationHistory: Array<{ allocationId: string; budgetRevision: number; usage: ReturnType<typeof delegationUsage> }> = [];
  const latestReservations = new Map<string, BudgetReservation>();
  for (const entry of budgetEntries) {
    if (!entry.reservation) continue; latestReservations.set(entry.reservation.id, entry.reservation);
    const allocationId = entry.reservation.parentAllocationId; if (!allocationId) continue;
    allocationHistory.push({ allocationId, budgetRevision: entry.budget.revision, usage: delegationUsage([...latestReservations.values()].filter(row => row.parentAllocationId === allocationId)) });
  }
  let peakHealthyProviderInvocations = 0; const activeHealthyProviders = new Set<string>();
  for (const event of providerEvents.toSorted((a, b) => a.at.localeCompare(b.at))) {
    if (!healthyScopes.has(children.find(work => work.id === event.workItemId)?.scope.engagementId ?? '')) continue;
    if (event.type === 'provider-started') activeHealthyProviders.add(event.runId);
    if (event.type === 'provider-returned') activeHealthyProviders.delete(event.runId);
    peakHealthyProviderInvocations = Math.max(peakHealthyProviderInvocations, activeHealthyProviders.size);
  }
  const budgets = await listEntities<Budget>(database, 'execution-budget'); const scopedBudgets = budgets.filter(row => Object.values(scopes).some(scope => scope.engagementId === row.scope.engagementId));
  const calls = providerEvents.filter(event => event.type === 'provider-started'); const invocations = Object.fromEntries(allRuns.map(run => [run.id, calls.filter(event => event.runId === run.id).length]));
  const firstByWork = new Map<string, typeof consideration[number]>();
  for (const row of consideration) if (!firstByWork.has(row.workItemId)) firstByWork.set(row.workItemId, row);
  const firstConsidered = [...firstByWork.values()];
  const actualFirstOrder = [...new Set(consideration.map(row => row.workItemId))];
  const completions = children.filter(work => work.scope.engagementId !== scopes.unknown.engagementId).map(work => ({ workItemId: work.id, engagementId: work.scope.engagementId, ms: completedAt.has(work.id) ? Math.round(completedAt.get(work.id)! - (work.scope.engagementId === scopes.source.engagementId ? restoredAt : readyAt.get(work.id)!)) : null }));
  const histories = await Promise.all([...new Set(workflows.filter(row => row.result === 'started').map(row => row.workflowId))].map(id => temporal!.history(id)));
  const allocations = mandates.map(detail => { const rows = reservations.filter(row => row.parentAllocationId === detail.allocation!.id); const usage = delegationUsage(rows); return { id: detail.allocation!.id, limits: detail.allocation!.limits, usage, attempts: rows.length }; });
  const unknown = scopedBudgets.find(row => row.scope.engagementId === scopes.unknown.engagementId)!;
  const unexpectedResponses = operations.filter(row => !(row.status >= 200 && row.status < 300)
    && !(row.name === 'admission' && row.status === 409 && row.code === 'BUDGET_EXHAUSTED')
    && !(row.name === 'admission' && row.status === 503 && row.code === 'GITHUB_UNAVAILABLE')
    && !(row.name === 'dispatcher-ingest' && row.status === 409 && row.code === 'DISPATCHER_CURSOR_CONFLICT')
    && !(row.name === 'provider-receipt' && row.status === 409 && row.code === 'REVISION_CONFLICT'));
  const measuredDurationMs = Math.round(performance.now() - started);
  const checks = {
    initialOrderPreserved: JSON.stringify(actualFirstOrder) === JSON.stringify(initialOrder),
    everyChildConsidered: actualFirstOrder.length === 32,
    initialConsiderationBounded: firstConsidered.every(row => row.atMs <= limits.initialConsiderationMaxMs),
    everyEligibleChildCompleted: completions.every(row => row.ms !== null),
    eligibleCompletionBounded: completions.filter(row => healthyScopes.has(row.engagementId)).every(row => row.ms !== null && row.ms <= limits.eligibleCompletionMaxMs),
    sourceRecoveryBounded: completions.filter(row => row.engagementId === scopes.source.engagementId).every(row => row.ms !== null && row.ms <= limits.sourceRecoveryMaxMs),
    unrelatedProgressDuringOutage: Boolean(restoredAt) && children.filter(row => healthyScopes.has(row.scope.engagementId)).every(row => completedAt.get(row.id)! <= restoredAt),
    sourceCallsWaitedForRecovery: calls.filter(row => children.find(work => work.id === row.workItemId)?.scope.engagementId === scopes.source.engagementId).every(row => Date.parse(row.at) >= restoredWallTime),
    noDuplicateInvocation: Object.values(invocations).every(count => count <= 1),
    interruptedInvocationRetained: faults.some(row => row.type === 'provider-interrupted') && calls.filter(row => row.workItemId === uncertainWorkId).length === 1 && unknown.unknownUsage && unknown.reservedMinor === 50,
    committedResultResumed: faults.some(row => row.type === 'checkpoint-committed-response-withheld') && calls.filter(row => row.workItemId === lostResultWorkId).length === 1 && completedAt.has(lostResultWorkId),
    duplicateDispatchIdempotent: faults.some(row => row.type === 'duplicate-dispatch-confirmed'),
    globalCapsHeld: budgetEntries.every(row => row.budget.activeReservations <= row.budget.concurrencyLimit && row.budget.consumedRuntimeSeconds + row.budget.reservedRuntimeSeconds <= row.budget.runtimeLimitSeconds && row.budget.observedMinor + row.budget.reservedMinor <= row.budget.limitMinor && row.budget.consumedGenerations + row.budget.reservedGenerations <= row.budget.generationLimit),
    parentCapsHeld: allocationHistory.every(row => { const limits = allocations.find(allocation => allocation.id === row.allocationId)!.limits; return row.usage.costMinor <= limits.costMinor && row.usage.runtimeSeconds <= limits.runtimeSeconds && row.usage.generations <= limits.generations && row.usage.concurrency <= limits.concurrency; }),
    simultaneousHealthyInvocations: peakHealthyProviderInvocations === profile.runnerProcesses,
    selectedCompletedInvocationsOverlap: overlap.snapshot().releasedAt !== null && overlap.snapshot().failure === null && completedSelectedOverlap(overlap.snapshot().selected, providerEvents),
    supersededObservationsRetainedCurrentIntent: outOfOrderObservations.length === 3,
    noUnexpectedResponses: unexpectedResponses.length === limits.unexpectedErrors,
    totalDurationBounded: measuredDurationMs <= limits.totalMeasuredMs,
    everyEligibleChildInvokedOnce: children.filter(work => work.scope.engagementId !== scopes.unknown.engagementId).every(work => calls.filter(event => event.workItemId === work.id).length === 1),
    unknownMoneyBlockedFurtherInvocation: calls.filter(event => children.find(work => work.id === event.workItemId)?.scope.engagementId === scopes.unknown.engagementId).length === 1,
    sourcesUnchanged: JSON.stringify(sourceHashes) === JSON.stringify(await fingerprint()),
  };
  result = { checks, passed: Object.values(checks).every(Boolean), durationMs: measuredDurationMs, unexpectedResponses, completions, consideration, workflows, histories, providerEvents, invocationCounts: invocations, operations, faults, explicitOperatorRetries: retries, dispatcherFailures, allocations, allocationHistory, accountingTransitions: budgetEntries, peakHealthyProviderInvocations, outOfOrderObservations, budgets: scopedBudgets, reservations, initialOrder, peakGlobalReservations: Object.fromEntries(Object.values(scopes).map(scope => [scope.engagementId, Math.max(0, ...budgetEntries.filter(row => row.budget.scope.engagementId === scope.engagementId).map(row => row.budget.activeReservations))])), githubProtocolRequests: github.requests.length };
} catch (error) { failed = error; result = { ...result, passed: false, error: error instanceof Error ? error.message : 'Unknown rehearsal failure', durationMs: started ? Math.round(performance.now() - started) : null, providerEvents, operations, faults, dispatcherFailures, asynchronousErrors }; }
finally {
  overlap?.close();
  clearTimeout(lifetime); process.removeListener('SIGINT', interrupted); process.removeListener('SIGTERM', interrupted);
  shutdown.abort(); await Promise.allSettled(loops); await Promise.allSettled(asynchronous);
  const cleanupErrors: Array<{ phase: string; error: string }> = [];
  async function clean(phase: string, action: () => Promise<unknown>) {
    try { await action(); } catch (error) { failed ??= error; cleanupErrors.push({ phase, error: error instanceof Error ? error.message : 'Unknown cleanup error' }); }
  }
  for (let index = 0; index < runners.length; index++) await clean(`runner-${index}`, () => stopRunner(index));
  await clean('temporal', async () => temporal?.close());
  if (server) await clean('api', async () => { const closed = new Promise<void>((done, reject) => server!.close(error => error ? reject(error) : done())); if ('closeAllConnections' in server!) server!.closeAllConnections(); await closed; });
  let postgresVersion: string | undefined;
  await clean('database-version', async () => { const [version] = await database.query<{ version: string }>('SELECT version()'); postgresVersion = version?.version; });
  await clean('schema', async () => database.transaction(async sql => { await sql.query("SET LOCAL lock_timeout='5s'"); await sql.query("SET LOCAL statement_timeout='10s'"); await sql.query(`DROP SCHEMA "${schema}" CASCADE`); }));
  await clean('database', () => database.close());
  await clean('temporary-files', () => rm(base, { recursive: true, force: true }));
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ schemaVersion: 1, recordedAt: new Date().toISOString(), profile, limits, sourceHashes, temporalImage: schedulingTemporalImage, syntheticProvider: true, providerAccountUsed: false, sdkVersions: { ai: JSON.parse(await readFile('packages/runtime-api/node_modules/ai/package.json', 'utf8')).version as string, temporalWorker: JSON.parse(await readFile('apps/workflow-worker/node_modules/@temporalio/worker/package.json', 'utf8')).version as string }, ...result, overlapRendezvous: overlap?.snapshot() ?? null, workloadIdentities: children.map(work => ({ workItemId: work.id, engagementId: work.scope.engagementId, parentAllocationId: work.delegationBinding?.allocationId ?? null })), ownedResources: { schema, schemaOid: schemaOid ?? null, temporaryDirectory: base, apiOrigin: origin, temporalContainerId: temporal?.containerId ?? null, runnerGenerations }, cleanup: { passed: cleanupErrors.length === 0, errors: cleanupErrors }, ...(failed ? { passed: false } : {}), environment: { node: process.version, platform: process.platform, architecture: process.arch, availableParallelism: availableParallelism(), cpu: cpus()[0]?.model, memoryBytes: totalmem(), postgres: postgresVersion }, limitsOfEvidence: ['Disposable synthetic team/scoped PostgreSQL records, actual loopback API, coordinator, Temporal workflows and single-slot runner processes.', 'Installed document SDK uses injected model transport with deterministic latency and output. No provider account, internet GitHub, identity tenant, installed workspace, or real provider bill was used.', 'Billing receipts are explicit synthetic three-minor-unit observations; interrupted charges remain unknown with holds. Monetary/runtime allowance is not measured provider cost or elapsed runtime.', 'The first observed actual provider entrant from each of two predeclared healthy engagement cohorts has an explicit bounded IPC rendezvous before its original delay. Later same-engagement entries continue immediately; selection never uses results or changes routing. This coordinated profile proves overlap under simultaneous demand, not spontaneous overlap of the former uncoordinated short-delay profile.', 'Orders measure durable consideration, not global FIFO execution/completion or a production SLA. Excludes production network, live model variance, and external webhooks.'] }, null, 2) + '\n');
}
console.log(JSON.stringify({ passed: result['passed'] === true && !failed, report: output, checks: result['checks'], error: result['error'] }));
if (failed || result['passed'] !== true) process.exitCode = 1;
