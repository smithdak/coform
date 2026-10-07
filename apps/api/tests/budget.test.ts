import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { BudgetProjectionSchema, BudgetReconciliationSchema, type ArtifactVersion, type BudgetProjection, type BudgetReservation, type ContextBundle, type WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { protectedStaticProfileDigest, requiredStaticChecks, type DeliveryConfiguration, type DeliveryJob } from '@coform/delivery';
import { createApp, type AppOptions } from '../src/app.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';
import { githubFixture, sourceBinding, sourceCommit } from './fixtures/github-source.js';
import { northstarScope as scope } from '../src/seed.js';

const origin = 'http://localhost:5173';
const serviceToken = 'budget-synthetic-runner-token';
const deliveryToken = 'budget-synthetic-supervisor-token';
const workerId = 'budget-test-worker';
const profile = { version: 'static-campaign-verifier@1' as const, verifierActorId: 'budget-test-verifier', requiredText: ['Budget fixture'], navigationPath: '/details.html' };
const delivery: DeliveryConfiguration = {
  repositories: [{ id: 'budget-repository', scope, name: 'Budget fixture', revision: 1 }],
  environments: [{ id: 'budget-environment', scope, name: 'Budget fixture', revision: 1, planRevision: 1, policyVersion: 'budget-fixture@1', requirementVersions: [...requiredStaticChecks], verificationProfileDigest: protectedStaticProfileDigest(profile), verifierActorId: profile.verifierActorId, requiredText: profile.requiredText, navigationPath: profile.navigationPath }],
};
const tokens = { 'budget-alex-token': 'human-alex', 'budget-jordan-token': 'human-jordan', 'budget-morgan-token': 'human-morgan' };
const schema = `coform_budget_${randomUUID().replaceAll('-', '')}`;
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let cookie: string;
type Run = { id: string; scope: typeof scope; fencingGeneration: number; budgetReservationId: string; attemptId: string; workerId?: string; executionDeadlineAt?: string; status: string; leaseExpiresAt: string; grantId: string };
async function setup(options: Partial<AppOptions> = {}) {
  app = await createApp({ database, webOrigin: origin, serviceToken, deliveryServiceToken: deliveryToken, delivery, sessionTokens: tokens, providersConfigured: true, executionLimits: { runtimeLimitSeconds: 600, generationLimit: 5, concurrencyLimit: 2, limitMinor: 500, providerReservationMinor: 50 }, ...options });
  await login();
}
async function login(token = 'budget-alex-token') {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  expect(response.status).toBe(200); cookie = response.headers.get('set-cookie')!.split(';')[0]!;
}
async function request(path: string, method = 'GET', body?: unknown, key = randomUUID()) {
  return app.request(`/api${path}`, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(path: string, body?: unknown, key = randomUUID()) {
  return app.request(`/api/internal${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${path.startsWith('/delivery') ? deliveryToken : serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function json<T>(response: Response, status = 200): Promise<T> {
  const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(status); return result as T;
}
const projection = async () => BudgetProjectionSchema.parse(await json(await request('/engagements/eng-northstar/budget')));
async function policy(changes: Partial<Pick<BudgetProjection['budget'], 'limitMinor' | 'runtimeLimitSeconds' | 'generationLimit' | 'concurrencyLimit'>>) {
  const { budget } = await projection();
  return json<BudgetProjection>(await request('/engagements/eng-northstar/budget/policy', 'PUT', { expectedRevision: budget.revision, limitMinor: budget.limitMinor, runtimeLimitSeconds: budget.runtimeLimitSeconds, generationLimit: budget.generationLimit, concurrencyLimit: budget.concurrencyLimit, ...changes }));
}
async function work(ready = true) {
  let value = (await json<{ workItem: WorkItem }>(await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Durable budget fixture', assigneeId: ready ? 'agent-analyst' : 'human-alex' }), 201)).workItem;
  value = (await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), value)).workItem;
  if (ready) value = (await json<{ workItem: WorkItem }>(await request(`/work-items/${value.id}`, 'PATCH', { expectedRevision: value.revision, status: 'ready' }))).workItem;
  return value;
}
async function start(value?: WorkItem, key = randomUUID()) {
  const current = value ?? await work();
  return json<{ run: Run; work: WorkItem }>(await internal('/runs', { workItemId: current.id, expectedRevision: current.revision }, key), 201);
}
async function dispatch(run: Run, key = randomUUID(), owner = workerId) {
  return json<{ run: Run; reservation: BudgetReservation }>(await internal(`/runs/${run.id}/dispatch`, { fencingGeneration: run.fencingGeneration, workerId: owner }, key));
}
const heartbeat = (run: Run) => ({ fencingGeneration: run.fencingGeneration, workerId, status: 'running', summary: 'Synthetic worker authority check; no provider invoked by this test.' });
const blocked = (run: Run, costMinor: number | null = null) => ({ ...heartbeat(run), status: 'blocked', executionStopped: true, summary: 'Synthetic terminal execution fixture; local execution is stopped and no live provider was called.', usage: { costMinor } });
async function requirements() {
  return (await json<{ artifact: ArtifactVersion }>(await request('/documents/document-brief/accept', 'POST', { expectedRevision: 1 }))).artifact.id;
}
const buildBody = (value: WorkItem, artifactId: string) => ({ expectedRevision: value.revision, repositoryId: 'budget-repository', environmentId: 'budget-environment', requirementsArtifactId: artifactId, baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40) });
async function expireReservation(id: string) {
  const held = (await getEntity<BudgetReservation>(database, 'budget-reservation', id))!;
  const earlier = (value: string) => new Date(Date.parse(value) - 180_000).toISOString();
  await putEntity(database, 'budget-reservation', { ...held, createdAt: earlier(held.createdAt), dispatchedAt: earlier(held.dispatchedAt!), deadlineAt: earlier(held.deadlineAt!) });
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => { await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY'); await setup(); });
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('reserves once on command replay and projects only authorized engagement aggregates', async () => {
  const current = await work(); const key = randomUUID(); const first = await start(current, key);
  expect(await start(current, key)).toEqual(first);
  const view = await projection();
  expect(view.budget).toMatchObject({ activeReservations: 1, reservedRuntimeSeconds: 120, consumedRuntimeSeconds: 0, reservedGenerations: 1, consumedGenerations: 0 });
  expect(JSON.stringify(view)).not.toContain(first.run.id);
  expect(JSON.stringify(view)).not.toContain(first.run.budgetReservationId);
  expect(await listEntities(database, 'budget-reservation', scope.engagementId)).toHaveLength(1);
  await login('budget-morgan-token');
  expect((await request('/engagements/eng-northstar/budget')).status).toBe(403);
  await login('budget-jordan-token');
  expect((await request('/engagements/eng-northstar/budget/policy', 'PUT', { expectedRevision: view.budget.revision, limitMinor: 500, runtimeLimitSeconds: 600, generationLimit: 5, concurrencyLimit: 2 })).status).toBe(403);
});

test('atomically shares the last execution slot between document and local build admissions', async () => {
  await policy({ concurrencyLimit: 1 });
  const [documentWork, buildWork, artifactId] = await Promise.all([work(), work(false), requirements()]);
  const replies = await Promise.all([internal('/runs', { workItemId: documentWork.id, expectedRevision: documentWork.revision }), request(`/work-items/${buildWork.id}/delivery/build`, 'POST', buildBody(buildWork, artifactId))]);
  expect(replies.map((value) => value.status).sort()).toEqual([201, 409]);
  expect((await projection()).budget).toMatchObject({ activeReservations: 1, reservedRuntimeSeconds: 120, reservedGenerations: 1, consumedGenerations: 0 });
  expect(await listEntities(database, 'budget-reservation', scope.engagementId)).toHaveLength(1);
});

test('charges dispatch once, preserves its fixed deadline on heartbeat, and requires the owning worker', async () => {
  const { run } = await start(); const key = randomUUID(); const first = await dispatch(run, key);
  expect(await dispatch(run, key)).toEqual(first);
  expect(first.run.executionDeadlineAt).toBe(first.reservation.deadlineAt);
  expect(Date.parse(first.reservation.deadlineAt!) - Date.parse(first.reservation.dispatchedAt!)).toBe(120_000);
  expect((await internal(`/runs/${run.id}/dispatch`, { fencingGeneration: run.fencingGeneration, workerId: 'other-process' })).status).toBe(409);
  expect((await internal(`/runs/${run.id}/checkpoint`, { ...heartbeat(run), workerId: 'other-process' })).status).toBe(409);
  const renewed = await json<{ run: Run }>(await internal(`/runs/${run.id}/checkpoint`, heartbeat(run)));
  expect(renewed.run.executionDeadlineAt).toBe(first.run.executionDeadlineAt);
  expect((await projection()).budget).toMatchObject({ activeReservations: 1, reservedRuntimeSeconds: 0, consumedRuntimeSeconds: 120, reservedGenerations: 0, consumedGenerations: 1 });
  expect((await listEntities<{ type: string }>(database, 'budget-ledger-entry', scope.engagementId)).filter((entry) => entry.type === 'dispatched')).toHaveLength(1);
});

test('terminal unknown provider usage frees the stopped slot but retains charged allowance and monetary hold', async () => {
  const { run } = await start(); await dispatch(run); const key = randomUUID();
  const result = await json(await internal(`/runs/${run.id}/checkpoint`, blocked(run), key));
  expect(await json(await internal(`/runs/${run.id}/checkpoint`, blocked(run), key))).toEqual(result);
  expect((await projection()).budget).toMatchObject({ activeReservations: 0, consumedRuntimeSeconds: 120, consumedGenerations: 1, reservedMinor: 50, observedMinor: 0, unknownUsage: true });
  const next = await work();
  expect((await internal('/runs', { workItemId: next.id, expectedRevision: next.revision })).status).toBe(409);
  const local = await work(false);
  expect((await request(`/work-items/${local.id}/delivery/build`, 'POST', buildBody(local, await requirements()))).status).toBe(201);
  const localHeld = (await listEntities<BudgetReservation>(database, 'budget-reservation')).find((held) => held.executionKind === 'delivery-build')!;
  expect(localHeld).toMatchObject({ moneyStatus: 'not-applicable', observedMinor: null, costMinor: 0 });
});

test('blocks fresh dispatch when sibling usage becomes unknown after both reservations were admitted', async () => {
  const first = await start(); const second = await start();
  await dispatch(first.run);
  await json(await internal(`/runs/${first.run.id}/checkpoint`, blocked(first.run)));
  const denied = await internal(`/runs/${second.run.id}/dispatch`, { fencingGeneration: second.run.fencingGeneration, workerId });
  expect(await json(denied, 409)).toMatchObject({ error: { code: 'BUDGET_EXHAUSTED' } });
  await json(await internal(`/runs/${second.run.id}/checkpoint`, blocked(second.run)));
  expect((await projection()).budget).toMatchObject({ activeReservations: 0, consumedRuntimeSeconds: 120, consumedGenerations: 1, reservedMinor: 50, unknownUsage: true });
});

test('missing provider preflight releases undispatched allowance without inventing ownership or provider cost', async () => {
  await setup({ providersConfigured: false });
  const { run } = await start();
  expect((await internal(`/runs/${run.id}/dispatch`, { fencingGeneration: run.fencingGeneration, workerId })).status).toBe(409);
  await json(await internal(`/runs/${run.id}/checkpoint`, blocked(run)));
  const result = await json<{ run: Run; reservation: BudgetReservation }>(await internal(`/runs/${run.id}`));
  expect(result.run.workerId).toBeUndefined(); expect(result.run.executionDeadlineAt).toBeUndefined();
  expect(result.reservation).toMatchObject({ status: 'released', observedMinor: null, moneyStatus: 'not-applicable' });
  expect((await projection()).budget).toMatchObject({ activeReservations: 0, consumedRuntimeSeconds: 0, consumedGenerations: 0, reservedMinor: 0, observedMinor: 0, unknownUsage: false });
});

test('handoff releases an undispatched reservation but holds dispatched capacity until its bounded lifetime', async () => {
  const undispatched = await start();
  await json(await request(`/work-items/${undispatched.work.id}`, 'PATCH', { expectedRevision: undispatched.work.revision, assigneeId: 'human-jordan', reason: 'Human takes over before invocation.' }));
  expect((await projection()).budget.activeReservations).toBe(0);
  const running = await start(); await dispatch(running.run);
  await json(await request(`/work-items/${running.work.id}`, 'PATCH', { expectedRevision: running.work.revision, assigneeId: 'human-jordan', reason: 'Revoke old runner authority.' }));
  expect((await projection()).budget).toMatchObject({ activeReservations: 1, consumedRuntimeSeconds: 120, consumedGenerations: 1, unknownUsage: true });
  expect((await internal(`/runs/${running.run.id}/checkpoint`, blocked(running.run))).status).toBe(409);
  await expireReservation(running.run.budgetReservationId);
  await json(await internal('/reconcile-runs', {}));
  expect((await projection()).budget).toMatchObject({ activeReservations: 0, consumedRuntimeSeconds: 120, consumedGenerations: 1, reservedMinor: 50, unknownUsage: true });
});

test('a failed local build retains its slot until deadline and never refunds dispatched allowance', async () => {
  const current = await work(false);
  const queued = await json<{ job: DeliveryJob }>(await request(`/work-items/${current.id}/delivery/build`, 'POST', buildBody(current, await requirements())), 201);
  const { job } = await json<{ job: DeliveryJob }>(await internal(`/delivery/jobs/${queued.job.id}/claim`, { workerId }));
  const failure = { workerId, fencingGeneration: job.fencingGeneration, status: 'blocked', summary: 'Synthetic abort cannot prove the Docker daemon stopped its child.' };
  const key = randomUUID(); const result = await json(await internal(`/delivery/jobs/${job.id}/checkpoint`, failure, key));
  expect(await json(await internal(`/delivery/jobs/${job.id}/checkpoint`, failure, key))).toEqual(result);
  expect((await projection()).budget).toMatchObject({ activeReservations: 1, consumedRuntimeSeconds: 120, consumedGenerations: 1, unknownUsage: false });
  await expireReservation(job.budgetReservationId!); await json(await internal('/delivery/jobs'));
  expect((await projection()).budget).toMatchObject({ activeReservations: 0, consumedRuntimeSeconds: 120, consumedGenerations: 1, observedMinor: 0 });
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', job.budgetReservationId!))?.observedMinor).toBeNull();
});

test('revision-bound policy changes preserve consumed attempts and cannot lower limits through existing usage', async () => {
  await policy({ generationLimit: 1, runtimeLimitSeconds: 240 });
  const { run } = await start(); await dispatch(run); await json(await internal(`/runs/${run.id}/checkpoint`, blocked(run, 25)));
  const next = await work(); expect((await internal('/runs', { workItemId: next.id, expectedRevision: next.revision })).status).toBe(409);
  const prior = await projection(); const payload = { expectedRevision: prior.budget.revision, limitMinor: 500, runtimeLimitSeconds: 240, generationLimit: 2, concurrencyLimit: 2 };
  await json(await request('/engagements/eng-northstar/budget/policy', 'PUT', payload));
  expect((await request('/engagements/eng-northstar/budget/policy', 'PUT', payload)).status).toBe(409);
  const changed = await projection();
  expect(changed.budget).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, observedMinor: 25 });
  expect((await request('/engagements/eng-northstar/budget/policy', 'PUT', { ...payload, expectedRevision: changed.budget.revision, runtimeLimitSeconds: 119 })).status).toBe(409);
  expect((await internal('/runs', { workItemId: next.id, expectedRevision: next.revision })).status).toBe(201);
  await setup({ executionLimits: { runtimeLimitSeconds: 9999, generationLimit: 99, limitMinor: 9999, providerReservationMinor: 50 } });
  expect((await projection()).budget).toMatchObject({ runtimeLimitSeconds: 240, generationLimit: 2, consumedRuntimeSeconds: 120, consumedGenerations: 1 });
});

test('provider receipts allocate once, preserve other unknown holds, and retain real reported overage', async () => {
  const first = await start(); const second = await start();
  await dispatch(first.run); await dispatch(second.run);
  await json(await internal(`/runs/${first.run.id}/checkpoint`, blocked(first.run)));
  await json(await internal(`/runs/${second.run.id}/checkpoint`, blocked(second.run)));
  const initial = await projection();
  const payload = { expectedRevision: initial.budget.revision, reservationId: first.run.budgetReservationId, observedMinor: 600, receiptRef: 'provider-receipt:fixture:one' };
  const key = randomUUID(); const result = await json<BudgetProjection>(await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', payload, key));
  expect(await json(await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', payload, key))).toEqual(result);
  expect(result.budget).toMatchObject({ observedMinor: 600, limitMinor: 500, reservedMinor: 50, unknownUsage: true });
  expect((await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', { ...payload, expectedRevision: result.budget.revision, reservationId: second.run.budgetReservationId })).status).toBe(409);
  const final = await json<BudgetProjection>(await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', { ...payload, expectedRevision: result.budget.revision, reservationId: second.run.budgetReservationId, observedMinor: 20, receiptRef: 'provider-receipt:fixture:two' }));
  expect(final.budget).toMatchObject({ observedMinor: 620, reservedMinor: 0, unknownUsage: false });
  const next = await work(); expect((await internal('/runs', { workItemId: next.id, expectedRevision: next.revision })).status).toBe(409);
});

test('reconciliation lists authorized stopped holds and immutable receipts, with explicit unconfirmed execution', async () => {
  const stopped = await start(); const uncertain = await start();
  await dispatch(stopped.run); await dispatch(uncertain.run);
  await json(await internal(`/runs/${stopped.run.id}/checkpoint`, blocked(stopped.run)));
  const held = (await getEntity<BudgetReservation>(database, 'budget-reservation', uncertain.run.budgetReservationId))!;
  await putEntity(database, 'budget-reservation', { ...held, status: 'uncertain', moneyStatus: 'unknown' });
  const response = await request('/engagements/eng-northstar/budget/reconciliation');
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const view = BudgetReconciliationSchema.parse(await json(response));
  expect(view.total).toBe(2); expect(view.rows.find(row => row.reservationId === stopped.run.budgetReservationId)).toMatchObject({ canRecord: true, heldMinor: 50, observedMinor: null });
  expect(view.rows.find(row => row.reservationId === held.id)).toMatchObject({ canRecord: false, status: 'uncertain' });
  const payload = { expectedRevision: view.budgetRevision, reservationId: stopped.run.budgetReservationId, observedMinor: 0, receiptRef: 'provider-confirmed-zero-fixture' };
  expect((await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', { ...payload, reservationId: held.id })).status).toBe(409);
  await json(await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', payload));
  const history = BudgetReconciliationSchema.parse(await json(await request('/engagements/eng-northstar/budget/reconciliation?state=reported')));
  expect(history.rows).toHaveLength(1); expect(history.rows[0]).toMatchObject({ observedMinor: 0, heldMinor: 0, canRecord: false, receipt: { receiptRef: payload.receiptRef, recordedBy: 'human-alex', observedMinor: 0 } });
  expect((await projection()).budget).toMatchObject({ unknownUsage: true, reservedMinor: 50, consumedRuntimeSeconds: 240, consumedGenerations: 2 });
  await login('budget-jordan-token'); expect((await request('/engagements/eng-northstar/budget/reconciliation')).status).toBe(403);
  expect((await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', payload)).status).toBe(403);
  await login('budget-morgan-token'); expect((await request('/engagements/eng-northstar/budget/reconciliation')).status).toBe(403);
});

test('receipt reads and cached command replay retain original source authorization after current work changes', async () => {
  const first = await start(); await dispatch(first.run);
  await json(await internal(`/runs/${first.run.id}/checkpoint`, blocked(first.run)));
  const bundle = (await listEntities<ContextBundle>(database, 'context-bundle')).find(entry => entry.runId === first.run.id)!;
  const sourceId = bundle.sources.find(entry => entry.kind === 'artifact')!.id;
  const view = await projection(); const key = randomUUID();
  const payload = { expectedRevision: view.budget.revision, reservationId: first.run.budgetReservationId, observedMinor: 20, receiptRef: 'source-bound-fixture-charge' };
  await json(await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', payload, key));
  const current = (await getEntity<WorkItem>(database, 'work', first.work.id))!;
  await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), current);
  const source = (await getEntity<ArtifactVersion>(database, 'artifact', sourceId))!;
  await putEntity(database, 'artifact', { ...source, audience: source.audience.filter(id => id !== 'human-alex') });
  const workspace = await json<{ workItems: WorkItem[] }>(await request('/engagements/eng-northstar'));
  expect(workspace.workItems.some(work => work.id === current.id)).toBe(true);
  const history = BudgetReconciliationSchema.parse(await json(await request('/engagements/eng-northstar/budget/reconciliation?state=reported')));
  expect(history.total).toBe(0); expect(JSON.stringify(history)).not.toContain(first.run.id);
  expect((await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', payload, key)).status).toBe(403);
  expect((await listEntities(database, 'budget-provider-receipt')).length).toBe(1);
});

test('receipt authority rejects private harness, inaccessible and mismatched attempts without releasing a hold', async () => {
  const { run } = await start(); await dispatch(run); await json(await internal(`/runs/${run.id}/checkpoint`, blocked(run)));
  const original = (await getEntity<BudgetReservation>(database, 'budget-reservation', run.budgetReservationId))!;
  await putEntity(database, 'budget-reservation', { ...original, id: 'private-accounting-attempt', executionId: 'private-session', executionKind: 'harness' });
  const { budget } = await projection();
  const payload = { expectedRevision: budget.revision, observedMinor: 10, receiptRef: 'private-must-not-settle' };
  expect((await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', { ...payload, reservationId: 'private-accounting-attempt' })).status).toBe(403);
  expect((await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', { ...payload, reservationId: 'absent-attempt' })).status).toBe(404);
  const view = BudgetReconciliationSchema.parse(await json(await request('/engagements/eng-northstar/budget/reconciliation')));
  expect(view.total).toBe(1); expect(JSON.stringify(view)).not.toContain('private');
  await putEntity(database, 'budget-reservation', { ...original, attemptId: 'substituted-attempt' });
  expect((await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', { ...payload, reservationId: original.id })).status).toBe(503);
  expect((await listEntities(database, 'budget-provider-receipt')).length).toBe(0);
  expect((await projection()).budget).toMatchObject({ reservedMinor: 50, unknownUsage: true });
});

test('receipt projection distinguishes a GitHub outage from revoked original source authority after input replacement', async () => {
  const remote = githubFixture(); let sourceStatus = 200; let waitUntil = 0; let waitedForExpiry = false;
  await setup({ githubSources: { bindings: [{ ...sourceBinding, audience: ['human-alex', 'human-jordan', 'agent-analyst'] }] }, githubCredentials: () => 'synthetic-receipt-source-credential', githubFetch: async (url, input) => {
    if (waitUntil) { waitedForExpiry = true; await new Promise(resolve => setTimeout(resolve, Math.max(0, waitUntil - Date.now()))); }
    return sourceStatus === 200 ? remote.fetch(url, input) : Response.json({}, { status: sourceStatus });
  } });
  const { artifact } = await json<{ artifact: ArtifactVersion }>(await request('/engagements/eng-northstar/sources/github', 'POST', { bindingId: sourceBinding.id, path: sourceBinding.paths[0], commit: sourceCommit }), 201);
  let current = (await json<{ workItem: WorkItem }>(await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Imported source accounting', assigneeId: 'agent-analyst', inputArtifactIds: [artifact.id] }), 201)).workItem;
  current = (await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), current)).workItem;
  current = (await json<{ workItem: WorkItem }>(await request(`/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'ready' }))).workItem;
  const { run } = await start(current); await dispatch(run); await json(await internal(`/runs/${run.id}/checkpoint`, blocked(run)));
  const retained = (await getEntity<WorkItem>(database, 'work', current.id))!; await putEntity(database, 'work', { ...retained, inputArtifactIds: [] });
  const view = BudgetReconciliationSchema.parse(await json(await request('/engagements/eng-northstar/budget/reconciliation'))); expect(view.rows).toHaveLength(1);
  sourceStatus = 503;
  expect(await json(await request('/engagements/eng-northstar/budget/reconciliation'), 503)).toMatchObject({ error: { code: 'GITHUB_UNAVAILABLE' } });
  sourceStatus = 403;
  const hidden = BudgetReconciliationSchema.parse(await json(await request('/engagements/eng-northstar/budget/reconciliation'))); expect(hidden.total).toBe(0); expect(JSON.stringify(hidden)).not.toContain(run.id);
  expect((await request('/engagements/eng-northstar/budget/provider-receipts', 'POST', { expectedRevision: view.budgetRevision, reservationId: run.budgetReservationId, observedMinor: 10, receiptRef: 'revoked-github-source' })).status).toBe(403);
  expect((await projection()).budget).toMatchObject({ reservedMinor: 50, unknownUsage: true });
  sourceStatus = 200;
  const expiry = await database.query<{ expires_ms: string }>("UPDATE sessions SET expires_at=clock_timestamp()+interval '2 seconds' RETURNING (extract(epoch FROM expires_at)*1000)::text AS expires_ms");
  waitUntil = Number(expiry[0]!.expires_ms) + 50;
  const expired = await request('/engagements/eng-northstar/budget/reconciliation');
  expect(waitedForExpiry).toBe(true); expect(await json(expired, 401)).toMatchObject({ error: { code: 'SESSION_EXPIRED' } });
});

test('missing metered accounts fail closed even when reservation rows were also lost', async () => {
  const { run } = await start(); await dispatch(run);
  await database.query("DELETE FROM entities WHERE kind IN ('execution-budget','budget-reservation')");
  await expect(setup()).rejects.toThrow('metered execution history');
  expect(await listEntities(database, 'execution-budget')).toHaveLength(0);
});

test('legacy active execution creates an explicit quarantine without inventing past metered consumption', async () => {
  const started = await start();
  const { budgetReservationId: _reservation, attemptId: _attempt, ...legacy } = started.run;
  const stored = (await getEntity<Record<string, unknown>>(database, 'run', started.run.id))!;
  delete stored['budgetReservationId']; delete stored['attemptId'];
  await putEntity(database, 'run', stored as { id: string; scope: typeof scope });
  await database.query("DELETE FROM entities WHERE kind IN ('execution-budget','budget-reservation','budget-ledger-entry')");
  await setup();
  const view = await projection();
  expect(view).toMatchObject({ availableConcurrency: 0, activeLegacyHolds: 1, budget: { historicalUsage: 'unmetered', consumedRuntimeSeconds: 0, consumedGenerations: 0, activeReservations: 0 } });
  expect((await internal(`/runs/${legacy.id}/dispatch`, { fencingGeneration: legacy.fencingGeneration, workerId })).status).toBe(409);
  const next = await work(); expect((await internal('/runs', { workItemId: next.id, expectedRevision: next.revision })).status).toBe(409);
  await json(await internal('/reconcile-runs', {}));
  expect((await projection()).activeLegacyHolds).toBe(1);
  const hold = (await getEntity<{ id: string; scope: typeof scope; releaseAt: string }>(database, 'budget-legacy-hold', legacy.id))!;
  await putEntity(database, 'budget-legacy-hold', { ...hold, releaseAt: new Date(Date.now() - 1000).toISOString() });
  expect((await internal('/runs', { workItemId: next.id, expectedRevision: next.revision })).status).toBe(201);
});

test('recent failed legacy Docker cleanup quarantines admission only through its remaining prior lifetime', async () => {
  const current = await work(false);
  const { job: queued } = await json<{ job: DeliveryJob }>(await request(`/work-items/${current.id}/delivery/build`, 'POST', buildBody(current, await requirements())), 201);
  const { job } = await json<{ job: DeliveryJob }>(await internal(`/delivery/jobs/${queued.id}/claim`, { workerId }));
  await json(await internal(`/delivery/jobs/${job.id}/checkpoint`, { workerId, fencingGeneration: job.fencingGeneration, status: 'blocked', summary: 'Synthetic historical Docker cleanup may still be running.' }));
  const stored = (await getEntity<DeliveryJob>(database, 'delivery-job', job.id))!;
  const { budgetReservationId: _reservation, attemptId: _attempt, executionDeadlineAt: _deadline, ...legacy } = stored;
  await putEntity(database, 'delivery-job', legacy);
  await database.query("DELETE FROM entities WHERE kind IN ('execution-budget','budget-reservation','budget-ledger-entry')");
  await setup();
  const hold = (await getEntity<{ id: string; scope: typeof scope; releaseAt: string }>(database, 'budget-legacy-hold', job.id))!;
  expect(Date.parse(hold.releaseAt) - Date.parse(stored.updatedAt)).toBe(120_000);
  expect(await projection()).toMatchObject({ activeLegacyHolds: 1, availableConcurrency: 0 });
  const next = await work(); expect((await internal('/runs', { workItemId: next.id, expectedRevision: next.revision })).status).toBe(409);
  await putEntity(database, 'budget-legacy-hold', { ...hold, releaseAt: new Date(Date.now() - 1000).toISOString() });
  expect((await internal('/runs', { workItemId: next.id, expectedRevision: next.revision })).status).toBe(201);
});
