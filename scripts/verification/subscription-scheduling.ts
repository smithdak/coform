import assert from 'node:assert/strict';
import { execFile, fork, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, totalmem, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import { createRequire } from 'node:module';
import { serve } from '@hono/node-server';
import { createApp } from '../../apps/api/src/app.js';
import { northstarScope } from '../../apps/api/src/seed.js';
import { acceptRequirement } from '../../apps/api/tests/fixtures/requirements.js';
import { createDatabase, getEntity, listEntities, putEntity, appendEvent, type Database } from '../../packages/persistence/src/index.js';
import { createDispatcherApi } from '../../apps/workflow-worker/src/api.js';
import { createDispatcher } from '../../apps/workflow-worker/src/coordinator.js';
import { createSchedulingTemporal, schedulingActivity, schedulingTemporalImage } from '../verify-scheduling-temporal.js';
import { createSchedulingOverlap, completedSelectedOverlap, schedulingOverlapMaxMs, schedulingRunnerReadinessMs, type OverlapCandidate } from '../verify-scheduling-overlap.js';
import { delegationUsage } from '../../packages/domain/src/delegation.js';
import type { Actor, Budget, BudgetReservation, Channel, DelegationDetail, DelegationProposal, DocumentRun, Membership, Scope, WorkItem, DispatcherBinding, SubscriptionConnectionRef, SubscriptionConsent } from '../../packages/contracts/src/index.js';
import { subscriptionSchedulingProfile as profile, subscriptionSchedulingLimits as limits } from './subscription-scheduling-profile.js';
import { SubscriptionWorkerConfigurationSchema, type SubscriptionWorkerConfiguration } from '../../packages/subscription-worker/src/index.js';
import type { DeliveryActivities, PreparedRun } from '../../packages/workflows/src/index.js';

// This profile never reads .env, installed records or provider account configuration.
const rawUrl = process.env['TEST_DATABASE_URL']; assert.ok(rawUrl, 'Set TEST_DATABASE_URL to a disposable local PostgreSQL database.');
const url = new URL(rawUrl); assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.search && !url.hash);
assert.equal(process.env['COFORM_SUBSCRIPTION_SCHEDULING'], '1', 'Explicitly select this synthetic subscription workload.');
const fingerprint = async () => {
  const paths: string[] = [];
  async function visit(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git'].includes(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path); else if (entry.isFile() && (path.endsWith('.ts') || entry.name === 'package.json' || /^tsconfig.*\.json$/.test(entry.name))) paths.push(path);
    }
  }
  for (const directory of ['apps', 'packages', 'scripts']) await visit(directory);
  paths.push('package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'tsconfig.base.json'); paths.sort();
  return Object.fromEntries(await Promise.all(paths.map(async path => [path, createHash('sha256').update(await readFile(path).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT' && path === '.npmrc') return Buffer.from('absent optional .npmrc'); throw error; })).digest('hex')])));
};
const sourceHashes = await fingerprint();
const preflightOnly = process.env['COFORM_SUBSCRIPTION_SCHEDULING_PREFLIGHT'] === '1';
const output = resolve(process.env['COFORM_SUBSCRIPTION_SCHEDULING_REPORT'] ?? (preflightOnly ? 'artifacts/subscription-scheduling-preflight-report.json' : 'artifacts/subscription-scheduling-report.json'));
const base = join(tmpdir(), `coform-scheduling-subscription-${randomUUID()}`); let baseCreated = false;
const schema = `subscription_scheduling_${randomUUID().replaceAll('-', '')}`;
let database: Database | undefined;
const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
let admin: ReturnType<typeof postgres> | undefined;
const execute = promisify(execFile);
let temporalName: string | undefined;
const syntheticToken = randomUUID(), serviceToken = randomUUID(); const webOrigin = 'http://127.0.0.1';
const scopeFor = (label: string): Scope => ({ ...northstarScope, engagementId: `schedule-${label}-${randomUUID()}` });
const scopes = { healthyA: scopeFor('healthy-a'), healthyB: scopeFor('healthy-b'), sharedA: scopeFor('shared-a'), unknown: scopeFor('unknown') };
const healthyScopes = new Set([scopes.healthyA.engagementId, scopes.healthyB.engagementId]);
const binding: DispatcherBinding = { schemaVersion: 1, consumerId: `schedule-${randomUUID()}`, installationId: randomUUID(), logicalTemporalTargetId: randomUUID(), namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
const owners = { a: 'human-alex', b: `subscription-owner-${randomUUID()}` };
const connections: Record<'a' | 'b', SubscriptionConnectionRef> = {
  a: { id: `account-a-${randomUUID()}`, ownerId: owners.a, revision: 1, digest: createHash('sha256').update(randomUUID()).digest('hex') },
  b: { id: `account-b-${randomUUID()}`, ownerId: owners.b, revision: 1, digest: createHash('sha256').update(randomUUID()).digest('hex') },
};
assert.notEqual(connections.a.ownerId, connections.b.ownerId); assert.notEqual(connections.a.id, connections.b.id); assert.notEqual(connections.a.digest, connections.b.digest);
const connectionFor = (scope: Scope) => scope.engagementId === scopes.healthyA.engagementId || scope.engagementId === scopes.sharedA.engagementId ? connections.a : connections.b;
const declaration: SubscriptionWorkerConfiguration = SubscriptionWorkerConfigurationSchema.parse({ version: 1, connections: Object.values(connections).map(connection => ({ connection, bindings: Object.values(scopes).filter(scope => connectionFor(scope).ownerId === connection.ownerId).map(scope => ({ scope, agentIds: ['agent-analyst'], purposes: ['document'], models: ['synthetic-subscription-scheduling'] })) })) });
const secondToken = randomUUID(); const consents: SubscriptionConsent[] = [];
let server: ReturnType<typeof serve> | undefined, origin = '', cookie = '', secondCookie = '';
let temporal: Awaited<ReturnType<typeof createSchedulingTemporal>> | undefined;
const shutdown = new AbortController();
const lifetime = setTimeout(() => shutdown.abort(new Error('The rehearsal exceeded its five-minute setup/execution lifetime.')), limits.setupAndExecutionMs);
const interrupted = () => shutdown.abort(new Error('The rehearsal was interrupted.'));
process.once('SIGINT', interrupted); process.once('SIGTERM', interrupted);
const loops: Promise<void>[] = [];
const providerEvents: Array<{ type: string; runId: string; workItemId: string; at: string; delayMs?: number; connection?: SubscriptionConnectionRef; runner: number }> = [];
const operations: Array<{ name: string; status: number; code?: string; ms: number }> = [];
const consideration: Array<{ workItemId: string; sequence: string; atMs: number; consideredAt: string }> = [];
const workflows: Array<{ workflowId: string; workItemId: string; result: string; atMs: number }> = [];
const dispatcherFailures: unknown[] = [], faults: Array<{ type: string; runId: string; atMs: number; oldWorkerId?: string; newWorkerId?: string }> = [];
const retries: Array<{ workItemId: string; revision: number; reason: string }> = [];
const ownedChildren: ChildProcess[] = [];
const runners: Array<{ child: ChildProcess; port: number; workerId: string; directory: string; generation: number }> = [];
const runnerGenerations: Array<{ index: number; generation: number; processId: number; processStartTicks: string; bootId: string; workerId: string; port: number }> = [];
let schemaOid: string | undefined;
const faultHandled = new Set<string>(); const asynchronous = new Set<Promise<void>>(); const asynchronousErrors: string[] = [];
const children: WorkItem[] = [], mandates: DelegationDetail[] = []; const readyAt = new Map<string, number>(), completedAt = new Map<string, number>();
let overlapCandidates: OverlapCandidate[] = [];
let overlap: ReturnType<typeof createSchedulingOverlap> | undefined;
let uncertainWorkId = '', lostResultWorkId = '', probeA = '', probeB = '', started = 0, probesQueuedAt = 0, originalDeadline = '';
const phases: Array<{ phase: string; at: string; atMs: number }> = [];
const initialChildren: WorkItem[] = []; let unknownReservation: BudgetReservation | undefined;
let originalAttempt: { run: ReturnType<typeof runIdentity>; reservation: ReturnType<typeof reservationIdentity> } | undefined;
function runIdentity(run: DocumentRun) { return { id: run.id, workItemId: run.workItemId, budgetReservationId: run.budgetReservationId, attemptId: run.attemptId, fencingGeneration: run.fencingGeneration, workerId: run.workerId, executionDeadlineAt: run.executionDeadlineAt, subscription: run.subscription, contextBundleId: run.contextBundleId, contextBundleDigest: run.contextBundleDigest }; }
function reservationIdentity(held: BudgetReservation) { return { id: held.id, budgetId: held.budgetId, scope: held.scope, workItemId: held.workItemId, executionId: held.executionId, executionKind: held.executionKind, attemptId: held.attemptId, fencingGeneration: held.fencingGeneration, workerId: held.workerId, parentAllocationId: held.parentAllocationId, costMinor: held.costMinor, runtimeSeconds: held.runtimeSeconds, generationUnits: held.generationUnits, createdAt: held.createdAt, dispatchedAt: held.dispatchedAt, deadlineAt: held.deadlineAt, subscription: held.subscription }; }
const sampledAccountReservations: Array<{ at: string; ownerId: string; active: number }> = [];
function phase(name: string) { phases.push({ phase: name, at: new Date().toISOString(), atMs: performance.now() - started }); }
let result: Record<string, unknown> = {}, failed: unknown, preserveBase = false;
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
  await writeFile(config, JSON.stringify({ api: origin, token: serviceToken, journal: directory, port, declaration, interruptedWorkId: uncertainWorkId, lostResultWorkId, injectLostResult: !faultHandled.has('checkpoint-committed-response-withheld'), overlapWorkIds: overlapCandidates.map(row => row.workItemId), overlapDeadlineMs: limits.overlapRendezvousMaxMs }), { mode: 0o600 });
  const child = fork(new URL('./subscription-scheduling-runner.ts', import.meta.url), [config], { execArgv: ['--import', 'tsx'], env: { PATH: process.env['PATH'], LANG: 'C' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  ownedChildren.push(child);
  // Keep listener installation in this same JS turn; even a fast child must not
  // publish readiness or exit across an await before its handlers exist.
  let bootId = '', processStartTicks = '';
  let diagnostics = ''; child.stderr?.on('data', (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString()).slice(-4000); });
  const readiness = new Promise<void>((resolveReady, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Runner readiness deadline: ${diagnostics}`)); }, limits.runnerReadinessMaxMs);
    child.once('error', error => { clearTimeout(timer); reject(error); }); child.once('exit', code => { clearTimeout(timer); reject(new Error(`Runner exited before readiness (${code}): ${diagnostics}`)); });
    child.on('message', (input: unknown) => {
      const event = input as { type: string; port?: number; workerId?: string; runId?: string; workItemId?: string; at?: string; delayMs?: number; connection?: SubscriptionConnectionRef };
      if (event.type === 'runner-ready') { clearTimeout(timer); runners[index] = { child, directory, port: event.port!, workerId: event.workerId!, generation }; runnerGenerations.push({ index, generation, processId: child.pid!, processStartTicks, bootId, workerId: event.workerId!, port: event.port! }); resolveReady(); return; }
      if (event.runId && event.workItemId && event.at) providerEvents.push({ type: event.type, runId: event.runId, workItemId: event.workItemId, at: event.at, ...(event.delayMs === undefined ? {} : { delayMs: event.delayMs }), ...(event.connection ? { connection: event.connection } : {}), runner: index });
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
          if (uncertain) {
            const before = await getEntity<DocumentRun>(database!, 'run', event.runId!); assert.ok(before?.executionDeadlineAt && before.attemptId && before.workerId && before.budgetReservationId);
            unknownReservation = await getEntity<BudgetReservation>(database!, 'budget-reservation', before.budgetReservationId); assert.ok(unknownReservation?.dispatchedAt);
            assert.equal(before.id, unknownReservation.executionId); assert.equal(before.attemptId, unknownReservation.attemptId); assert.equal(before.executionDeadlineAt, unknownReservation.deadlineAt);
            assert.equal(unknownReservation.runtimeSeconds, profile.interruptedRuntimeSeconds); originalDeadline = before.executionDeadlineAt; originalAttempt = { run: runIdentity(before), reservation: reservationIdentity(unknownReservation) };
          }
          const original = runners[index]!; await stopRunner(index); await launchRunner(index, original.port);
          const run = await getEntity<DocumentRun>(database!, 'run', event.runId!); assert.ok(run);
          const replay = await fetch(`http://127.0.0.1:${original.port}/execute`, { method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ run: { id: run.id, fencingGeneration: run.fencingGeneration } }), signal: AbortSignal.timeout(10_000) });
          assert.equal(replay.status, 200); assert.equal((await replay.json() as { status: string }).status, uncertain ? 'blocked' : 'verifying');
          if (uncertain) {
            assert.ok(originalAttempt && unknownReservation);
            const afterReplay = await getEntity<DocumentRun>(database!, 'run', run.id); assert.ok(afterReplay);
            const afterHeld = await getEntity<BudgetReservation>(database!, 'budget-reservation', unknownReservation.id); assert.ok(afterHeld);
            assert.deepEqual(runIdentity(afterReplay), originalAttempt.run); assert.deepEqual(reservationIdentity(afterHeld), originalAttempt.reservation);
            assert.equal(afterHeld.observedMinor, null); assert.equal(afterHeld.moneyStatus, 'not-applicable');
            const work = await getEntity<WorkItem>(database!, 'work', run.workItemId); assert.ok(work);
            await value(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'blocked', reason: 'Synthetic operator stops an interrupted subscription invocation; preserve its original deadline and unmeasured usage.' });
          }
          faults.push({ type: kind, runId: run.id, atMs: performance.now() - started, oldWorkerId: original.workerId, newWorkerId: runners[index]!.workerId });
        })());
      }
    });
  });
  void readiness.catch(() => {});
  bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const stat = readFileSync(`/proc/${child.pid!}/stat`, 'utf8'); processStartTicks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]!; assert.match(processStartTicks, /^\d+$/);
  await readiness;
}
try {
  await mkdir(base, { mode: 0o700 }); baseCreated = true;
  admin = postgres(rawUrl, { max: 1, connect_timeout: 5, onnotice: () => {}, connection: { statement_timeout: 10_000, lock_timeout: 5000 } });
  await admin.unsafe(`CREATE SCHEMA "${schema}"`);
  const schemaIdentity = await admin.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_namespace WHERE nspname=$1', [schema]); assert.equal(schemaIdentity.length, 1); schemaOid = schemaIdentity[0]!.oid;
  database = await createDatabase({ url: rawUrl, schema });
  const app = await createApp({ database, webOrigin, sessionTokens: { [syntheticToken]: owners.a, [secondToken]: owners.b }, serviceToken, dispatcherBindings: [binding], subscriptionObserver: async connection => { assert.ok(Object.values(connections).some(row => JSON.stringify(row) === JSON.stringify(connection))); return { connection, status: 'ready', planUsageEnabled: true }; }, executionLimits: { limitMinor: 0, runtimeLimitSeconds: profile.engagementRuntimeSeconds, generationLimit: profile.engagementGenerations, concurrencyLimit: profile.engagementConcurrency } });
  const template = (await getEntity<{ id: string; scope: Scope; name: string }>(database, 'engagement', northstarScope.engagementId))!;
  const memberships = await listEntities<Membership>(database, 'membership', northstarScope.engagementId); const templateChannels = await listEntities<Channel>(database, 'channel', northstarScope.engagementId);
  const owner = await getEntity<Actor>(database, 'actor', owners.a); assert.ok(owner);
  await putEntity(database, 'actor', { ...owner, id: owners.b, name: 'Synthetic independent subscription owner B' }, true);
  await database.transaction(async sql => {
    for (const [label, scope] of Object.entries(scopes)) {
      await putEntity(sql, 'engagement', { ...template, id: scope.engagementId, scope, name: `Synthetic scheduling ${label}` }, true);
      const channels = templateChannels.map(channel => ({ ...channel, id: `schedule-${label}-${channel.id}`, scope, memberIds: [...new Set([...channel.memberIds, owners.b])] }));
      for (const channel of channels) await putEntity(sql, 'channel', channel, true);
      const administrator = memberships.find(row => row.actorId === owners.a); assert.ok(administrator);
      await putEntity(sql, 'membership', { ...administrator, id: `schedule-${label}-${owners.b}`, actorId: owners.b, scope, channelIds: channels.map(channel => channel.id) }, true);
      for (const membership of memberships.filter(row => ['human-alex', 'agent-analyst'].includes(row.actorId))) await putEntity(sql, 'membership', { ...membership, id: `schedule-${label}-${membership.id}`, scope, channelIds: channels.map(channel => channel.id) }, true);
    }
  });
  await new Promise<void>((resolveReady, reject) => { server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolveReady()); server.once('error', reject); });
  const address = server!.address(); assert.ok(address && typeof address !== 'string'); origin = `http://127.0.0.1:${address.port}`;
  const login = await fetch(`${origin}/api/auth/session`, { method: 'POST', headers: { Origin: webOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: syntheticToken }) }); assert.equal(login.status, 200); cookie = login.headers.get('set-cookie')!.split(';')[0]!; await login.arrayBuffer();
  const secondLogin = await fetch(`${origin}/api/auth/session`, { method: 'POST', headers: { Origin: webOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: secondToken }) }); assert.equal(secondLogin.status, 200); secondCookie = secondLogin.headers.get('set-cookie')!.split(';')[0]!; await secondLogin.arrayBuffer();
  for (const [label, scope] of Object.entries(scopes)) {
    const budget = await value<{ budget: Budget }>(`/api/engagements/${scope.engagementId}/budget`);
    await value(`/api/engagements/${scope.engagementId}/budget/policy`, 'PUT', { expectedRevision: budget.budget.revision, limitMinor: 0, runtimeLimitSeconds: profile.engagementRuntimeSeconds, generationLimit: profile.engagementGenerations, concurrencyLimit: label === 'unknown' ? 1 : profile.engagementConcurrency });
    const operatorCookie = cookie; cookie = connectionFor(scope).ownerId === owners.a ? cookie : secondCookie;
    await value(`/api/engagements/${scope.engagementId}/subscription-connections`, 'POST', { connection: connectionFor(scope), label: 'Synthetic scheduling account', models: [{ id: 'synthetic-subscription-scheduling', label: 'Synthetic scheduling model' }], expectedRevision: 0 });
    consents.push((await value<{ consent: SubscriptionConsent }>(`/api/engagements/${scope.engagementId}/subscription-consents`, 'POST', { connection: connectionFor(scope), agentId: 'agent-analyst', purpose: 'document', model: 'synthetic-subscription-scheduling', limits: { runtimeSeconds: label === 'unknown' ? profile.interruptedRuntimeSeconds : profile.runtimeSeconds, attempts: profile.consentAttemptsPerEngagement, concurrency: profile.accountConcurrency }, expiresAt: new Date(Date.now() + 3600_000).toISOString(), enabled: true, expectedRevision: 0 })).consent);
    cookie = operatorCookie;
    const condition = await acceptRequirement((path, method, body) => request(path, method, body), scope.engagementId);
    const count = label.startsWith('healthy') ? 3 : 1;
    for (let index = 0; index < count; index++) {
      let parent = (await value<{ workItem: WorkItem }>(`/api/engagements/${scope.engagementId}/work-items`, 'POST', { title: `Synthetic ${label} parent ${index + 1}`, assigneeId: 'agent-analyst' })).workItem;
      parent = (await value<{ workItem: WorkItem }>(`/api/work-items/${parent.id}/requirements`, 'POST', { expectedRevision: parent.revision, requirements: [condition.requirementRef] })).workItem;
      const proposed = await value<{ delegation: { proposal: DelegationProposal } }>(`/api/work-items/${parent.id}/delegations`, 'POST', { expectedParentRevision: parent.revision, children: Array.from({ length: 4 }, (_, child) => ({ title: `Synthetic ${label} specialist ${index + 1}.${child + 1}`, objective: 'Prepare a bounded synthetic discovery brief to measure scheduling and durable accounting, not provider quality.', assigneeId: 'agent-analyst', documentProfile: 'discovery@1' })), limits: { costMinor: 0, runtimeSeconds: profile.parentRuntimeSeconds, generations: profile.parentGenerations, concurrency: profile.parentConcurrency }, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString(), reason: 'Synthetic human proposes the exact scheduling workload.' });
      const accepted = (await value<{ delegation: DelegationDetail }>(`/api/delegations/${proposed.delegation.proposal.id}/decision`, 'POST', { expectedDigest: proposed.delegation.proposal.digest, outcome: 'accepted', reason: 'Synthetic human reviews these child terms and aggregate limits. Starts remain explicit.' })).delegation; mandates.push(accepted);
      for (const node of accepted.proposal.children) { const work = await getEntity<WorkItem>(database!, 'work', node.workItemId); assert.ok(work); children.push(work); }
    }
  }
  uncertainWorkId = children.find(work => work.scope.engagementId === scopes.unknown.engagementId)!.id;
  probeA = children.findLast(work => work.scope.engagementId === scopes.sharedA.engagementId)!.id;
  probeB = children.findLast(work => work.scope.engagementId === scopes.healthyB.engagementId)!.id;
  initialChildren.push(...children.filter(work => work.scope.engagementId !== scopes.unknown.engagementId && work.id !== probeA && work.id !== probeB));
  assert.equal(initialChildren.length, profile.initialChildren);
  lostResultWorkId = children.find(work => work.scope.engagementId === scopes.healthyA.engagementId)!.id;
  overlapCandidates = initialChildren.filter(work => healthyScopes.has(work.scope.engagementId)).map(work => { assert.ok(work.delegationBinding); return { workItemId: work.id, engagementId: work.scope.engagementId, parentAllocationId: work.delegationBinding.allocationId }; });
  assert.equal(overlapCandidates.length, 23);
  if (preflightOnly) {
    const checks = { children: children.length === profile.childTasks, mandates: mandates.length === profile.approvedMandates, initialChildren: initialChildren.length === profile.initialChildren, distinctOwners: new Set(Object.values(connections).map(row => row.ownerId)).size === 2, sharedAccountExact: JSON.stringify(connectionFor(scopes.healthyA)) === JSON.stringify(connectionFor(scopes.sharedA)), immutableConsents: consents.length === profile.engagements && consents.every(row => row.enabled && row.limits.concurrency === 1), noAdmissions: (await listEntities(database, 'subscription-admission')).length === 0, sourcesUnchanged: JSON.stringify(sourceHashes) === JSON.stringify(await fingerprint()) };
    result = { passed: Object.values(checks).every(Boolean), checks, consents, connections };
  } else {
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
  try { temporal = await createSchedulingTemporal({ directory: base, binding, activities }); temporalName = (await execute('docker', ['--host', 'unix:///var/run/docker.sock', 'container', 'inspect', temporal.containerId, '--format', '{{.Name}}'], { timeout: 5000, maxBuffer: 1000, env: { PATH: process.env['PATH'], LANG: 'C' } })).stdout.trim(); assert.match(temporalName, /^\/coform-scheduling-[a-f0-9-]{36}$/); }
  catch (error) { if (error instanceof AggregateError) preserveBase = true; throw error; }
  // The shared-account engagement queues first, exposing actual account contention.
  const ordered = [...initialChildren.filter(work => work.scope.engagementId === scopes.sharedA.engagementId), ...initialChildren.filter(work => healthyScopes.has(work.scope.engagementId))];
  async function ready(work: WorkItem) { const current = (await value<{ workItem: WorkItem }>(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'ready' })).workItem; Object.assign(work, current); readyAt.set(work.id, performance.now()); }
  for (const work of ordered) await ready(work);
  // Duplicate and obsolete event payloads cannot supply authority; current API metadata owns admission.
  for (const work of initialChildren.slice(0, 3)) await appendEvent(database, { type: 'work.ready', scope: work.scope, aggregateId: work.id, payload: { workItem: { ...work, revision: 1, status: 'ready' } } });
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
  for (const work of initialChildren.slice(0, 3)) {
    const [old] = await database.query<{ newest_event_sequence: string }>('SELECT newest_event_sequence::text FROM dispatcher_pending_work WHERE consumer_id=$1 AND work_item_id=$2', [binding.consumerId, work.id]); assert.ok(old);
    await appendEvent(database, { type: 'work.ready', scope: work.scope, aggregateId: work.id, payload: { workItem: { ...work, revision: 1, status: 'cancelled' } } });
    const operation = { signal: shutdown.signal, deadline: Date.now() + 10_000 }; const state = await api.state(operation); await api.ingest(state.consumer.cursor, operation);
    const observed = await api.observe(work.id, old.newest_event_sequence, operation);
    assert.equal(observed.disposition, 'superseded'); outOfOrderObservations.push({ workItemId: work.id, result: observed });
  }
  const initialOrder = (await database.query<{ work_item_id: string }>('SELECT work_item_id FROM dispatcher_pending_work WHERE consumer_id=$1 ORDER BY next_eligible_at,last_considered_at NULLS FIRST,work_item_id', [binding.consumerId])).map(row => row.work_item_id); assert.equal(initialOrder.length, profile.initialChildren);
  started = performance.now(); for (const work of initialChildren) readyAt.set(work.id, started); phase('ordinary-queued');
  await first.pollOnce(shutdown.signal);
  loops.push(first.run(shutdown.signal), second.run(shutdown.signal));
  while (performance.now() - started < limits.totalMeasuredMs) {
    if (asynchronousErrors.length) throw new Error(asynchronousErrors.join('; '));
    shutdown.signal.throwIfAborted();
    const work = await listEntities<WorkItem>(database, 'work'); const reservations: BudgetReservation[] = await listEntities<BudgetReservation>(database!, 'budget-reservation');
    for (const connection of Object.values(connections)) sampledAccountReservations.push({ at: new Date().toISOString(), ownerId: connection.ownerId, active: reservations.filter(row => row.subscription?.connection.ownerId === connection.ownerId && row.subscription.connection.id === connection.id && ['reserved', 'dispatched', 'uncertain'].includes(row.status)).length });
    for (const candidate of work.filter(row => children.some(child => child.id === row.id))) {
      if (candidate.status === 'verifying' && !completedAt.has(candidate.id)) completedAt.set(candidate.id, performance.now());
      if (candidate.status === 'blocked' && candidate.id !== uncertainWorkId && readyAt.has(candidate.id)) {
        const latest = reservations.filter(row => row.workItemId === candidate.id).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        if (latest?.status === 'released') { await value(`/api/work-items/${candidate.id}`, 'PATCH', { expectedRevision: candidate.revision, status: 'ready' }); retries.push({ workItemId: candidate.id, revision: candidate.revision, reason: 'Explicit synthetic human retry after proven unused reservation release; the lifetime consent admission remains counted.' }); }
      }
    }
    if (!readyAt.has(uncertainWorkId) && initialChildren.every(row => completedAt.has(row.id)) && asynchronous.size === 0) { phase('ordinary-completed'); await ready(children.find(row => row.id === uncertainWorkId)!); phase('interrupted-child-queued'); }
    if (!probesQueuedAt && faults.some(row => row.type === 'provider-interrupted') && originalDeadline && asynchronous.size === 0) {
      assert.ok(Date.now() < Date.parse(originalDeadline), 'Fixture restart must finish before the original interrupted deadline.');
      const held: BudgetReservation | undefined = reservations.find(row => row.id === unknownReservation?.id); assert.ok(held && ['dispatched', 'uncertain'].includes(held.status));
      assert.equal(held.deadlineAt, originalDeadline); assert.equal(held.observedMinor, null);
      await ready(children.find(row => row.id === probeA)!); await ready(children.find(row => row.id === probeB)!); probesQueuedAt = performance.now(); phase('probes-queued-with-original-hold');
    }
    if (probesQueuedAt && completedAt.has(probeA) && completedAt.has(probeB) && asynchronous.size === 0) break;
    await pause(100, undefined, { signal: shutdown.signal });
  }
  const reports = await Promise.all(Object.values(scopes).map(scope => value<{ provider: { subscriptionAttempts: number; inputTokens: number | null; outputTokens: number | null; inputReportedAttempts: number; outputReportedAttempts: number; observedMinor: number | null; reportedChargeAttempts: number } }>(`/api/engagements/${scope.engagementId}/report`)));
  shutdown.abort(); await Promise.all(loops); await Promise.all(asynchronous);
  const allRuns = await listEntities<DocumentRun>(database, 'run'); const reservations = await listEntities<BudgetReservation>(database!, 'budget-reservation');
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
  const completions = children.filter(work => work.scope.engagementId !== scopes.unknown.engagementId).map(work => ({ workItemId: work.id, engagementId: work.scope.engagementId, ms: completedAt.has(work.id) ? Math.round(completedAt.get(work.id)! - readyAt.get(work.id)!) : null }));
  const histories = await Promise.all([...new Set(workflows.filter(row => row.result === 'started').map(row => row.workflowId))].map(id => temporal!.history(id)));
  const allocations = mandates.map(detail => { const rows = reservations.filter(row => row.parentAllocationId === detail.allocation!.id); const usage = delegationUsage(rows); return { id: detail.allocation!.id, limits: detail.allocation!.limits, usage, attempts: rows.length }; });
  const interrupted = reservations.find(row => row.workItemId === uncertainWorkId && row.dispatchedAt); assert.ok(interrupted);
  const admissions = await listEntities<{ id: string; binding: { consentId: string; connection: SubscriptionConnectionRef } }>(database, 'subscription-admission');
  const unexpectedResponses = operations.filter(row => !(row.status >= 200 && row.status < 300)
    && !(row.name === 'admission' && row.status === 409 && row.code === 'BUDGET_EXHAUSTED')
    && !(row.name === 'dispatcher-ingest' && row.status === 409 && row.code === 'DISPATCHER_CURSOR_CONFLICT'));
  const startedProbeA = calls.find(row => row.workItemId === probeA), startedProbeB = calls.find(row => row.workItemId === probeB);
  const returnedProbeA = providerEvents.find(row => row.type === 'provider-returned' && row.workItemId === probeA);
  const invocationIntervals = calls.map(call => ({ ...call, returnedAt: providerEvents.find(row => row.type === 'provider-returned' && row.runId === call.runId)?.at ?? null }));
  const serialAccounts = invocationIntervals.every((first, i) => invocationIntervals.every((second, j) => i === j || first.connection?.ownerId !== second.connection?.ownerId || first.connection?.id !== second.connection?.id || (first.returnedAt ? Date.parse(first.returnedAt) : Date.parse(originalDeadline)) <= Date.parse(second.at) || (second.returnedAt ? Date.parse(second.returnedAt) : Date.parse(originalDeadline)) <= Date.parse(first.at)));
  assert.ok(originalAttempt); assert.deepEqual(reservationIdentity(interrupted), originalAttempt.reservation);
  const interruptedReport = reports[Object.values(scopes).findIndex(scope => scope.engagementId === scopes.unknown.engagementId)]!.provider;
  const measuredDurationMs = Math.round(performance.now() - started);
  const checks = {
    initialOrderPreserved: JSON.stringify(actualFirstOrder.slice(0, profile.initialChildren)) === JSON.stringify(initialOrder),
    everyQueuedChildConsidered: actualFirstOrder.length === profile.initialChildren + profile.laterChildren,
    initialConsiderationBounded: firstConsidered.filter(row => initialChildren.some(work => work.id === row.workItemId)).every(row => row.atMs <= limits.initialConsiderationMaxMs),
    everyEligibleChildCompleted: completions.length === profile.expectedCompletedChildren && completions.every(row => row.ms !== null),
    initialCompletionBounded: completions.filter(row => initialChildren.some(work => work.id === row.workItemId)).every(row => row.ms !== null && row.ms <= limits.initialCompletionMaxMs),
    probeCompletionBounded: completions.filter(row => [probeA, probeB].includes(row.workItemId)).every(row => row.ms !== null && row.ms <= limits.probeCompletionMaxMs),
    independentAccountProgressDuringHold: Boolean(returnedProbeA && Date.parse(returnedProbeA.at) < Date.parse(originalDeadline)),
    sharedAccountWaitedForOriginalDeadline: Boolean(startedProbeB && Date.parse(startedProbeB.at) >= Date.parse(originalDeadline) && startedProbeA),
    noDuplicateInvocation: calls.length === profile.expectedInvocations && Object.values(invocations).every(count => count <= limits.invocationsPerRun),
    interruptedInvocationRetained: faults.some(row => row.type === 'provider-interrupted') && calls.filter(row => row.workItemId === uncertainWorkId).length === 1 && interrupted.deadlineAt === originalDeadline && interrupted.observedMinor === null && interrupted.moneyStatus === 'not-applicable',
    committedResultResumed: faults.some(row => row.type === 'checkpoint-committed-response-withheld') && calls.filter(row => row.workItemId === lostResultWorkId).length === 1 && completedAt.has(lostResultWorkId),
    duplicateDispatchIdempotent: faults.some(row => row.type === 'duplicate-dispatch-confirmed'),
    engagementCapsHeld: budgetEntries.every(row => row.budget.activeReservations <= row.budget.concurrencyLimit && row.budget.consumedRuntimeSeconds + row.budget.reservedRuntimeSeconds <= row.budget.runtimeLimitSeconds && row.budget.consumedGenerations + row.budget.reservedGenerations <= row.budget.generationLimit),
    exactParentAllocationLinkage: allocations.length === profile.approvedMandates && new Set(reservations.map(row => row.parentAllocationId)).size === profile.approvedMandates && new Set(allocationHistory.map(row => row.allocationId)).size === profile.approvedMandates && reservations.every(row => row.parentAllocationId !== undefined && row.parentAllocationId === children.find(work => work.id === row.workItemId)?.delegationBinding?.allocationId),
    interruptedUsageRemainsMissing: interruptedReport.inputTokens === null && interruptedReport.outputTokens === null && interruptedReport.inputReportedAttempts === 0 && interruptedReport.outputReportedAttempts === 0,
    parentCapsHeld: allocationHistory.every(row => { const cap = allocations.find(allocation => allocation.id === row.allocationId)!.limits; return row.usage.costMinor === 0 && row.usage.runtimeSeconds <= cap.runtimeSeconds && row.usage.generations <= cap.generations && row.usage.concurrency <= cap.concurrency; }),
    accountReservationSamplesWithinCap: sampledAccountReservations.every(row => row.active <= profile.accountConcurrency),
    accountInvocationsSerialized: serialAccounts,
    consentAttemptCapsHeld: consents.every(consent => admissions.filter(row => row.binding.consentId === consent.id).length <= consent.limits.attempts),
    exactOwnerConnectionBindings: allRuns.every(run => isDeepStrictEqual(run.subscription?.connection, connectionFor(run.scope))) && calls.every(call => isDeepStrictEqual(call.connection, connectionFor(children.find(work => work.id === call.workItemId)!.scope))),
    simultaneousIndependentInvocations: peakHealthyProviderInvocations === profile.runnerProcesses && overlap.snapshot().releasedAt !== null && overlap.snapshot().failure === null && completedSelectedOverlap(overlap.snapshot().selected, providerEvents),
    supersededObservationsRetainedCurrentIntent: outOfOrderObservations.length === 3,
    noUnexpectedResponses: unexpectedResponses.length === limits.unexpectedResponses,
    totalDurationBounded: measuredDurationMs <= limits.totalMeasuredMs,
    everyEligibleChildInvokedOnce: children.filter(work => work.scope.engagementId !== scopes.unknown.engagementId).every(work => calls.filter(event => event.workItemId === work.id).length === 1),
    unstartedSiblingsRemainUninvoked: children.filter(work => work.scope.engagementId === scopes.unknown.engagementId && work.id !== uncertainWorkId).length === profile.deliberatelyUnstartedChildren && calls.filter(event => children.find(work => work.id === event.workItemId)?.scope.engagementId === scopes.unknown.engagementId).length === 1 && children.filter(work => work.scope.engagementId === scopes.unknown.engagementId && work.id !== uncertainWorkId).every(work => !readyAt.has(work.id) && !allRuns.some(run => run.workItemId === work.id)),
    moneyRemainsUnmeasured: reservations.every(row => row.subscription && row.costMinor === 0 && row.observedMinor === null && row.moneyStatus === 'not-applicable') && reports.every(row => row.provider.observedMinor === null && row.provider.reportedChargeAttempts === 0),
    observedTokensAndAttemptsReported: reports.reduce((sum, row) => sum + (row.provider.inputTokens ?? 0), 0) === profile.expectedCompletedChildren * 100 && reports.reduce((sum, row) => sum + (row.provider.outputTokens ?? 0), 0) === profile.expectedCompletedChildren * 60 && reports.reduce((sum, row) => sum + row.provider.subscriptionAttempts, 0) === profile.expectedInvocations,
    sourcesUnchanged: JSON.stringify(sourceHashes) === JSON.stringify(await fingerprint()),
  };
  result = { checks, passed: Object.values(checks).every(Boolean), durationMs: measuredDurationMs, unexpectedResponses, completions, consideration, workflows, histories, providerEvents, invocationIntervals, invocationCounts: invocations, operations, faults, explicitOperatorRetries: retries, dispatcherFailures, allocations, allocationHistory, accountingTransitions: budgetEntries, sampledAccountReservations, reports, admissions, consents, connections, phases, probeA, probeB, originalDeadline, originalAttempt, unknownReservation, interruptedReservation: interrupted, peakHealthyProviderInvocations, outOfOrderObservations, budgets: scopedBudgets, reservations, initialOrder };

  }
} catch (error) { failed = error; result = { ...result, passed: false, error: error instanceof Error ? error.message : 'Unknown rehearsal failure', durationMs: started ? Math.round(performance.now() - started) : null, providerEvents, operations, faults, dispatcherFailures, asynchronousErrors, phases, probeA, probeB, originalDeadline, originalAttempt, unknownReservation, sampledAccountReservations }; }
finally {
  overlap?.close();
  clearTimeout(lifetime); process.removeListener('SIGINT', interrupted); process.removeListener('SIGTERM', interrupted);
  shutdown.abort(); await Promise.allSettled(loops); await Promise.allSettled(asynchronous);
  const cleanupErrors: Array<{ phase: string; error: string }> = [];
  async function clean(phase: string, action: () => Promise<unknown>) {
    try { await action(); } catch (error) { failed ??= error; cleanupErrors.push({ phase, error: error instanceof Error ? error.message : 'Unknown cleanup error' }); }
  }
  for (let index = 0; index < runners.length; index++) await clean(`runner-${index}`, () => stopRunner(index));
  for (const child of ownedChildren) await clean('owned-child', async () => { if (child.exitCode !== null || child.signalCode) return; const exited = new Promise<void>(done => child.once('exit', () => done())); child.kill('SIGKILL'); await Promise.race([exited, pause(5000).then(() => { throw new Error('Owned startup child did not stop'); })]); });
  await clean('temporal', async () => temporal?.close());
  if (server) await clean('api', async () => { const closed = new Promise<void>((done, reject) => server!.close(error => error ? reject(error) : done())); if ('closeAllConnections' in server!) server!.closeAllConnections(); await closed; });
  let postgresVersion: string | undefined;
  if (admin) await clean('database-version', async () => { const rows = await admin!.unsafe<{ version: string }[]>('SELECT version()'); postgresVersion = rows[0]?.version; });
  if (database) await clean('database', () => database!.close());
  if (admin) await clean('schema', async () => {
    const rows = await admin!.unsafe<{ oid: string }[]>('SELECT oid::text AS oid FROM pg_namespace WHERE nspname=$1', [schema]);
    if (rows.length) { assert.ok(schemaOid, 'Partial creation lacks a retained schema identity; retain fixture for inspection'); assert.equal(rows[0]!.oid, schemaOid, 'Refuse cleanup of a replaced schema'); await admin!.unsafe(`DROP SCHEMA "${schema}" CASCADE`); }
    assert.equal((await admin!.unsafe('SELECT oid FROM pg_namespace WHERE nspname=$1', [schema])).length, 0);
  });
  if (admin) await clean('maintenance-client', () => admin!.end({ timeout: 1 }));
  if (!cleanupErrors.length && !preserveBase && baseCreated) await clean('temporary-files', () => rm(base, { recursive: true, force: true }));
  let sourceHashesAfter: Record<string, string> | undefined;
  await clean('source-fingerprint', async () => { sourceHashesAfter = await fingerprint(); assert.deepEqual(sourceHashesAfter, sourceHashes, 'Measured source/configuration closure changed during this run'); });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ schemaVersion: 1, mode: preflightOnly ? 'configuration-preflight-only-no-dispatch' : 'measured-subscription-workload', recordedAt: new Date().toISOString(), profile, limits, sourceHashes, sourceHashesAfter: sourceHashesAfter ?? null, temporalImage: schedulingTemporalImage, syntheticProvider: true, providerAccountUsed: false, sdkVersions: { temporalWorker: JSON.parse(await readFile('apps/workflow-worker/node_modules/@temporalio/worker/package.json', 'utf8')).version as string }, ...result, overlapRendezvous: overlap?.snapshot() ?? null, workloadIdentities: children.map(work => ({ workItemId: work.id, engagementId: work.scope.engagementId, parentAllocationId: work.delegationBinding?.allocationId ?? null })), ownedResources: { schema, schemaOid: schemaOid ?? null, temporaryDirectory: base, apiOrigin: origin, temporalContainerId: temporal?.containerId ?? null, temporalContainerName: temporalName ?? null, temporalAddress: temporal?.address ?? null, runnerGenerations }, cleanup: { passed: cleanupErrors.length === 0 && !preserveBase, retainedPrivateDirectory: cleanupErrors.length > 0 || preserveBase ? base : null, errors: cleanupErrors }, ...(failed ? { passed: false } : {}), environment: { node: process.version, platform: process.platform, architecture: process.arch, availableParallelism: availableParallelism(), cpu: cpus()[0]?.model, memoryBytes: totalmem(), postgres: postgresVersion }, limitsOfEvidence: ['Disposable synthetic team/account refs and PostgreSQL schema, actual loopback API, coordinator, Temporal workflows and single-slot runner processes.', 'Production subscription Responses/catalog parser, binding checks, current API authorization and executor journals run; only account observation, credentials and transport are injected. No OAuth/login, private credential store, OS-level egress isolation, real provider request, account plan quota or real human acceptance is inferred.', 'Cost observations stay null; zero internal reservation is only not-applicable API money. Token counts are explicit synthetic response fields.', 'First actual primary-engagement calls have a bounded overlap rendezvous; this proves demand overlap, not spontaneous scheduling or a provider SLA.', 'Account reservation occupancy is sampled; full per-engagement/parent ledger transitions and exact completed provider intervals are retained separately.', 'Three interruption siblings are deliberately never started. The late probe waits on the unchanged original interrupted reservation deadline; no blanket paid or deployment capacity certification.'] }, null, 2) + '\n');
}
console.log(JSON.stringify({ passed: result['passed'] === true && !failed, report: output, checks: result['checks'], error: result['error'] }));
if (failed || result['passed'] !== true) process.exitCode = 1;
