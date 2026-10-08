import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { subscriptionRuntimeName, type Actor, type Budget, type BudgetReservation, type Channel, type ContextBundle, type DocumentRun, type Membership, type ParticipationJob, type Scope, type SubscriptionConnectionRef, type SubscriptionConsent, type WorkItem } from '@coform/contracts';
import { createApp } from '../src/app.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';

/** Synthetic account observation and service results; never live-account evidence. */
const origin = 'http://localhost:5173'; const serviceToken = 'subscription-isolated-service';
const scope: Scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'subscription-engagement' };
const owner: Actor = { id: 'owner', kind: 'human', name: 'Owner', role: 'Project lead', availability: 'active' };
const other: Actor = { ...owner, id: 'other', name: 'Other administrator' };
const member: Actor = { ...owner, id: 'member', name: 'Member' };
const agent: Actor = { id: 'specialist', kind: 'agent', name: 'Specialist', role: 'Prepare grounded discussion', availability: 'idle' };
const schema = `subscription_${randomUUID().replaceAll('-', '')}`;
const reference = (ownerId = owner.id): SubscriptionConnectionRef => ({ id: 'owner-selected-account', ownerId, revision: 1, digest: 'a'.repeat(64) });
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let cookie: string; let otherCookie: string; let memberCookie: string;
let observations: Map<string, { connection: SubscriptionConnectionRef; status: string; planUsageEnabled: boolean }>;
const base = `/engagements/${scope.engagementId}`;
const request = (path: string, method = 'GET', body?: unknown, session = cookie, key = randomUUID()) => app.request(`/api${path}`, { method, headers: { Origin: origin, Cookie: session, 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(path.startsWith('/internal/') ? { Authorization: `Bearer ${serviceToken}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function json<T>(response: Response, status = 200): Promise<T> { const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(status); return result as T; }
async function login(token: string) { const response = await request('/auth/session', 'POST', { token }, ''); expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!; }
const registration = (connection = reference(), expectedRevision = 0) => ({ connection, expectedRevision, label: 'Synthetic private account', models: [{ id: 'synthetic-model', label: 'Synthetic model' }] });
const consentInput = (purpose: 'document' | 'participation' = 'participation', extra = {}) => ({ connection: reference(), agentId: agent.id, purpose, model: 'synthetic-model', limits: { runtimeSeconds: 60, attempts: 4, concurrency: 1 }, expiresAt: new Date(Date.now() + 3600_000).toISOString(), enabled: true, expectedRevision: 0, ...extra });
const editConsent = (consent: SubscriptionConsent, extra = {}) => ({ connection: consent.connection, agentId: consent.agentId, purpose: consent.purpose, model: consent.model, limits: consent.limits, expiresAt: consent.expiresAt, enabled: consent.enabled, expectedRevision: consent.revision, ...extra });
async function connect(purpose: 'document' | 'participation' = 'participation', extra = {}) {
  await json(await request(`${base}/subscription-connections`, 'POST', registration()), 201);
  return (await json<{ consent: SubscriptionConsent }>(await request(`${base}/subscription-consents`, 'POST', consentInput(purpose, extra)), 201)).consent;
}
async function shared() { await json(await request('/channels/shared/participation/specialist', 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: false })); }
async function mention() { await json(await request('/channels/shared/messages', 'POST', { body: 'Explain this shared design question.', mentions: [agent.id] }), 201); return (await listEntities<ParticipationJob>(database, 'participation-job')).at(-1)!; }
const dispatch = (job: ParticipationJob, key = randomUUID()) => request(`/internal/participation/${job.id}/dispatch`, 'POST', { workerId: 'subscription-worker' }, '', key);
const result = (job: ParticipationJob, key = randomUUID(), runtime = subscriptionRuntimeName('synthetic-model')) => request(`/internal/participation/${job.id}/result`, 'POST', { workerId: 'subscription-worker', contextDigest: job.contextDigest, result: { body: 'Here is a bounded proposed comparison, not verified implementation.', runtime, usage: { inputTokens: 30, outputTokens: 12, costMinor: null } } }, '', key);
async function work(extra = {}) {
  const created = (await json<{ workItem: WorkItem }>(await request(`${base}/work-items`, 'POST', { title: 'Grounded document', objective: 'Prepare a proposed delivery document.', assigneeId: agent.id, ...extra }), 201)).workItem;
  const accepted = await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), created);
  return (await json<{ workItem: WorkItem }>(await request(`/work-items/${created.id}`, 'PATCH', { expectedRevision: accepted.workItem.revision, status: 'ready' }))).workItem;
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  for (const actor of [owner, other, member, agent]) await putEntity(database, 'actor', actor, true);
  await putEntity(database, 'engagement', { id: scope.engagementId, scope, name: 'Subscription protocol fixture', clientName: 'Private team' }, true);
  await putEntity(database, 'channel', { id: 'shared', scope, name: 'design', description: '', visibility: 'internal', memberIds: [owner.id, other.id, member.id, agent.id], revision: 1, createdAt: new Date().toISOString() } satisfies Channel, true);
  for (const actor of [owner, other, member, agent]) await putEntity(database, 'membership', { id: `${actor.id}-membership`, scope, actorId: actor.id, role: actor.kind === 'agent' ? 'agent' : actor.id === member.id ? 'member' : 'admin', channelIds: ['shared'], revision: 1 } satisfies Membership, true);
  observations = new Map([owner, other].map(actor => [actor.id, { connection: reference(actor.id), status: 'ready', planUsageEnabled: true }]));
  app = await createApp({ database, seedSample: false, sessionTokens: { 'isolated-owner-token': owner.id, 'isolated-other-token': other.id, 'isolated-member-token': member.id }, webOrigin: origin, serviceToken, subscriptionObserver: async ref => observations.get(ref.ownerId), executionLimits: { runtimeLimitSeconds: 600, generationLimit: 10, concurrencyLimit: 4 } });
  cookie = await login('isolated-owner-token'); otherCookie = await login('isolated-other-token'); memberCookie = await login('isolated-member-token');
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('requires the current account-owning administrator and explicit consent without starting execution', async () => {
  expect((await request(`${base}/subscription-connections`, 'POST', registration(), otherCookie)).status).toBe(403);
  expect((await request(`${base}/subscription-connections`, 'POST', registration(), memberCookie)).status).toBe(403);
  const consent = await connect();
  expect(consent.connection).toEqual(reference()); expect(consent.digest).toMatch(/^[a-f0-9]{64}$/);
  const visible = await json<{ connections: unknown[]; consents: unknown[] }>(await request(`${base}/subscriptions`, 'GET', undefined, otherCookie));
  expect(visible.connections).toEqual([]); expect(visible.consents).toEqual([]);
  expect((await request(`${base}/subscriptions`, 'GET', undefined, memberCookie)).status).toBe(403);
  expect(await listEntities(database, 'budget-reservation')).toEqual([]); expect(await listEntities(database, 'run')).toEqual([]);
  expect((await request(`${base}/subscription-consents`, 'POST', consentInput('document', { model: 'unlisted' }))).status).toBe(403);
});
test('shared execution protocol uses local limits with unmeasured subscription charges and observable token coverage', async () => {
  await connect(); await shared(); const job = await mention(); await json(await dispatch(job));
  const key = randomUUID(); const first = await json(await result(job, key)); expect(await json(await result(job, key))).toEqual(first);
  const reservation = (await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]!;
  expect(reservation).toMatchObject({ subscription: { connection: reference() }, runtimeSeconds: 60, generationUnits: 1, status: 'reconciled', moneyStatus: 'not-applicable', costMinor: 0, observedMinor: null });
  const projection = await json<{ budget: Budget; subscriptionAttempts: number }>(await request(`${base}/budget`));
  expect(projection.subscriptionAttempts).toBe(1); expect(projection.budget).toMatchObject({ limitMinor: 0, observedMinor: 0, unknownUsage: false, consumedGenerations: 1, consumedRuntimeSeconds: 60, activeReservations: 0 });
  const report = await json<{ provider: unknown }>(await request(`${base}/report`));
  expect(report.provider).toMatchObject({ attempts: 1, subscriptionAttempts: 1, inputTokens: 30, outputTokens: 12, observedMinor: null, reportedChargeAttempts: 0, unknownChargeAttempts: 0, pendingChargeAttempts: 0 });
  expect((await request(`${base}/budget/provider-receipts`, 'POST', { expectedRevision: projection.budget.revision, reservationId: reservation.id, observedMinor: 0, receiptRef: 'not-an-api-invoice' })).status).toBeGreaterThanOrEqual(400);
});
test.each(['connection-revision', 'consent-revoked', 'owner-revoked', 'owner-channel-removed'] as const)('rechecks %s before result and cached dispatch, with no repeated invocation authority', async change => {
  const consent = await connect(); await shared(); const job = await mention(); const key = randomUUID(); await json(await dispatch(job, key));
  if (change === 'connection-revision') observations.set(owner.id, { connection: { ...reference(), revision: 2, digest: 'b'.repeat(64) }, status: 'ready', planUsageEnabled: true });
  if (change === 'consent-revoked') await json(await request(`${base}/subscription-consents`, 'POST', editConsent(consent, { enabled: false })), 201);
  if (change === 'owner-revoked' || change === 'owner-channel-removed') { const permission = (await getEntity<Membership>(database, 'membership', 'owner-membership'))!; await putEntity(database, 'membership', { ...permission, ...(change === 'owner-revoked' ? { revokedAt: new Date().toISOString() } : { channelIds: [] }) }); }
  expect((await result(job)).status).toBeGreaterThanOrEqual(400); expect((await dispatch(job, key)).status).toBeGreaterThanOrEqual(400);
  expect(await listEntities(database, 'message')).toHaveLength(1);
  expect((await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]).toMatchObject({ status: 'dispatched', moneyStatus: 'not-applicable', observedMinor: null });
});
test('revokes retained consent after reconnect and agent removal, and permits a separately consenting new owner', async () => {
  const consent = await connect();
  const renewed = { ...reference(), revision: 2, digest: 'b'.repeat(64) };
  observations.set(owner.id, { connection: renewed, status: 'ready', planUsageEnabled: true });
  await json(await request(`${base}/subscription-connections`, 'POST', registration(renewed, 1)), 201);
  const permission = (await getEntity<Membership>(database, 'membership', 'specialist-membership'))!; await putEntity(database, 'membership', { ...permission, revokedAt: new Date().toISOString() });
  const disabled = (await json<{ consent: SubscriptionConsent }>(await request(`${base}/subscription-consents`, 'POST', editConsent(consent, { enabled: false })), 201)).consent;
  expect(disabled.connection).toEqual(consent.connection); expect(disabled.enabled).toBe(false);
  await putEntity(database, 'membership', permission);
  await json(await request(`${base}/subscription-connections`, 'POST', registration(reference(other.id)), otherCookie), 201);
  const replacement = (await json<{ consent: SubscriptionConsent }>(await request(`${base}/subscription-consents`, 'POST', consentInput('participation', { connection: reference(other.id), expectedRevision: disabled.revision }), otherCookie), 201)).consent;
  expect(replacement.connection.ownerId).toBe(other.id);
});
test('reservation enforces owner-scoped concurrency for multiple already queued replies', async () => {
  await connect(); await shared(); const one = await mention(); const two = await mention(); expect(one.id).not.toBe(two.id);
  await json(await dispatch(one)); expect((await dispatch(two)).status).toBe(409);
  await json(await result(one)); await json(await dispatch(two));
  expect((await listEntities<Budget>(database, 'execution-budget'))[0]).toMatchObject({ consumedGenerations: 2, activeReservations: 1 });
});
test('concurrent dispatch in four engagements shares one account allowance and retries cannot duplicate reservations', async () => {
  const scopes = Array.from({ length: 4 }, (_, index) => ({ ...scope, engagementId: `concurrent-subscription-${index}` }));
  const originalRoom = (await getEntity<Channel>(database, 'channel', 'shared'))!;
  for (const selected of scopes) {
    const channelId = `${selected.engagementId}-shared`;
    await putEntity(database, 'engagement', { id: selected.engagementId, scope: selected, name: 'Synthetic concurrent subscription engagement' }, true);
    await putEntity(database, 'channel', { ...originalRoom, id: channelId, scope: selected, memberIds: [owner.id, agent.id] }, true);
    for (const actor of [owner, agent]) {
      const permission = (await getEntity<Membership>(database, 'membership', `${actor.id}-membership`))!;
      await putEntity(database, 'membership', { ...permission, id: `${selected.engagementId}-${actor.id}`, scope: selected, channelIds: [channelId] }, true);
    }
    await json(await request(`/engagements/${selected.engagementId}/subscription-connections`, 'POST', registration()), 201);
    await json(await request(`/engagements/${selected.engagementId}/subscription-consents`, 'POST', consentInput('participation', { limits: { runtimeSeconds: 60, attempts: 2, concurrency: 1 } })), 201);
    await json(await request(`/channels/${channelId}/participation/${agent.id}`, 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: false }));
    for (let index = 0; index < 2; index++) await json(await request(`/channels/${channelId}/messages`, 'POST', { body: 'Compare these proposed designs.', mentions: [agent.id] }), 201);
  }
  const jobs = await listEntities<ParticipationJob>(database, 'participation-job');
  expect(jobs).toHaveLength(8); expect(await listEntities(database, 'subscription-admission')).toHaveLength(8);
  // Different engagement transaction locks cannot substitute for the global
  // account lock. Actual PostgreSQL CI supplies independent pooled connections.
  const raced = await Promise.all(jobs.map(async job => { const key = randomUUID(); return { job, key, response: await dispatch(job, key) }; }));
  expect(raced.map(row => row.response.status).sort()).toEqual([200, 409, 409, 409, 409, 409, 409, 409]);
  const winning = raced.find(row => row.response.ok)!; const winner = winning.job;
  const held = await listEntities<BudgetReservation>(database, 'budget-reservation');
  expect(held).toHaveLength(1); expect(held[0]).toMatchObject({ executionId: winner.id, status: 'dispatched', moneyStatus: 'not-applicable', observedMinor: null });
  const deadline = (await getEntity<ParticipationJob>(database, 'participation-job', winner.id))!.executionDeadlineAt;
  expect(deadline).toBeDefined();
  await Promise.all(Array.from({ length: 4 }, async () => { await json(await dispatch(winner, winning.key)); }));
  expect((await dispatch(winner)).status).toBe(409);
  expect(await listEntities(database, 'budget-reservation')).toHaveLength(1);
  expect((await getEntity<ParticipationJob>(database, 'participation-job', winner.id))!.executionDeadlineAt).toBe(deadline);
  await json(await result(winner));
  const pending = jobs.filter(job => job.id !== winner.id);
  const second = await Promise.all(pending.map(async job => ({ job, response: await dispatch(job) })));
  expect(second.map(row => row.response.status).sort()).toEqual([200, 409, 409, 409, 409, 409, 409]);
  const next = second.find(row => row.response.ok)!.job; await json(await result(next));
  const reservations = await listEntities<BudgetReservation>(database, 'budget-reservation');
  expect(reservations).toHaveLength(2); expect(reservations.every(row => row.status === 'reconciled' && row.moneyStatus === 'not-applicable')).toBe(true);
  const budgets = await listEntities<Budget>(database, 'execution-budget');
  expect(budgets.reduce((sum, row) => sum + row.activeReservations, 0)).toBe(0);
  expect(budgets.reduce((sum, row) => sum + row.consumedGenerations, 0)).toBe(2);
  expect(await listEntities(database, 'subscription-admission')).toHaveLength(8);
}, 15_000);
test('identical opaque connection IDs from different owners do not share registration or concurrency authority', async () => {
  await connect(); await shared(); const first = await mention(); await json(await dispatch(first));
  await json(await request(`${base}/subscription-connections`, 'POST', registration(reference(other.id)), otherCookie), 201);
  await json(await request(`${base}/subscription-consents`, 'POST', consentInput('document', { connection: reference(other.id) }), otherCookie), 201);
  const ready = await work();
  const admitted = await json<{ run: DocumentRun }>(await request('/internal/runs', 'POST', { workItemId: ready.id, expectedRevision: ready.revision }), 201);
  expect(admitted.run.subscription?.connection.ownerId).toBe(other.id);
  expect((await listEntities<Budget>(database, 'execution-budget'))[0]?.activeReservations).toBe(2);
  const own = await json<{ connections: { connection: SubscriptionConnectionRef }[] }>(await request(`${base}/subscriptions`));
  expect(own.connections).toHaveLength(1); expect(own.connections[0]!.connection.ownerId).toBe(owner.id);
});
test('lifetime consent attempt cap is not reset by result transport replay or consent revision', async () => {
  const consent = await connect('participation', { limits: { runtimeSeconds: 60, attempts: 1, concurrency: 1 } }); await shared(); const first = await mention(); await json(await dispatch(first)); await json(await result(first));
  await json(await request(`${base}/subscription-consents`, 'POST', editConsent(consent)), 201);
  await mention(); expect(await listEntities(database, 'participation-job')).toHaveLength(1); expect(await listEntities(database, 'subscription-admission')).toHaveLength(1);
});
test('document output becomes an immutable review candidate with subscription identity, never human acceptance', async () => {
  await connect('document'); const ready = await work();
  const run = (await json<{ run: DocumentRun }>(await request('/internal/runs', 'POST', { workItemId: ready.id, expectedRevision: ready.revision }), 201)).run;
  expect(run.subscription?.purpose).toBe('document'); expect(run.documentProvider).toBeUndefined();
  await json(await request(`/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'subscription-document' }));
  const output = { fencingGeneration: run.fencingGeneration, workerId: 'subscription-document', status: 'verifying', summary: 'Synthetic proposed draft for review.', artifact: { title: 'Proposed draft', body: '# Proposed draft\nThis is a proposal grounded in the supplied source.' }, runtime: subscriptionRuntimeName('synthetic-model'), usage: { inputTokens: 45, outputTokens: 20, costMinor: null } };
  expect((await request(`/internal/runs/${run.id}/checkpoint`, 'POST', { ...output, runtime: 'openai:synthetic-model' })).status).toBe(409);
  const completed = await json<{ workItem: WorkItem; artifact: { id: string; digest: string; contextBundleId: string } }>(await request(`/internal/runs/${run.id}/checkpoint`, 'POST', output));
  expect(completed.workItem.status).toBe('verifying'); expect(completed.workItem.customerAcceptance).toBe('pending'); expect(completed.artifact.contextBundleId).toBe(run.contextBundleId); expect(completed.artifact.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(await listEntities(database, 'decision')).toEqual([]);
});

test('document admission replay and original captured source access stay bound after mutable work origin changes', async () => {
  await connect('document');
  const room = (await getEntity<Channel>(database, 'channel', 'shared'))!;
  await putEntity(database, 'channel', { ...room, id: 'original-source', name: 'original-source' });
  for (const actor of [owner, other, member, agent]) {
    const permission = (await getEntity<Membership>(database, 'membership', `${actor.id}-membership`))!;
    await putEntity(database, 'membership', { ...permission, channelIds: [...permission.channelIds, 'original-source'] });
  }
  const posted = await json<{ message: { id: string; revision: number } }>(await request('/channels/original-source/messages', 'POST', { body: 'Captured original source must remain authorized.' }), 201);
  const ready = await work({ sourceMessageId: posted.message.id, sourceMessageRevision: posted.message.revision });
  const key = randomUUID(); const input = { workItemId: ready.id, expectedRevision: ready.revision };
  const started = await json<{ run: DocumentRun }>(await request('/internal/runs', 'POST', input, '', key), 201);
  expect(await json(await request('/internal/runs', 'POST', input, '', key), 201)).toEqual(started);
  const bundle = (await getEntity<ContextBundle>(database, 'context-bundle', started.run.contextBundleId!))!;
  expect(bundle.sources.some(source => source.id === posted.message.id)).toBe(true);
  const current = (await getEntity<WorkItem>(database, 'work', ready.id))!;
  const { origin: _origin, ...withoutOrigin } = current;
  await putEntity(database, 'work', withoutOrigin);
  const permission = (await getEntity<Membership>(database, 'membership', 'owner-membership'))!;
  await putEntity(database, 'membership', { ...permission, channelIds: ['shared'] });
  // The account owner can still read the new work selection. The original
  // captured source alone now denies access, even on the old receipt replay.
  expect((await json<{ workItems: WorkItem[] }>(await request(base))).workItems.some(entry => entry.id === ready.id)).toBe(true);
  expect((await request('/internal/runs', 'POST', input, '', key)).status).toBe(403);
  expect((await request(`/internal/runs/${started.run.id}/dispatch`, 'POST', { fencingGeneration: started.run.fencingGeneration, workerId: 'source-worker' })).status).toBe(403);
  expect(await listEntities(database, 'run')).toHaveLength(1);
  expect((await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]!.status).toBe('reserved');
});
