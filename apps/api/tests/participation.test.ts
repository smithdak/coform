import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import type { Actor, Budget, BudgetReservation, Channel, Membership, MessageRevision, ParticipationJob, Scope, WorkItem } from '@coform/contracts';
import { createApp } from '../src/app.js';

const origin = 'http://localhost:5173'; const serviceToken = 'participation-isolated-service';
const scope: Scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const owner: Actor = { id: 'owner', kind: 'human', name: 'Owner', role: 'Project lead', availability: 'active' };
const member: Actor = { ...owner, id: 'member', name: 'Member' };
const agent: Actor = { id: 'specialist', kind: 'agent', name: 'Design specialist', role: 'Review interaction and accessibility tradeoffs', availability: 'idle' };
const schema = `participation_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let cookie: string; let memberCookie: string;
const options = () => ({ database, seedSample: false, sessionTokens: { 'isolated-owner-access-token': owner.id, 'isolated-member-access-token': member.id }, webOrigin: origin, serviceToken, providersConfigured: true, executionLimits: { limitMinor: 10_000, providerReservationMinor: 50 } });
const request = (path: string, method = 'GET', body?: unknown, session = cookie, key = randomUUID()) => app.request(`/api${path}`, { method, headers: { Origin: origin, Cookie: session, 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(path.startsWith('/internal/') ? { Authorization: `Bearer ${serviceToken}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function json<T>(response: Response, status = 200): Promise<T> { const result = await response.json(); expect(response.status, JSON.stringify(result)).toBe(status); return result as T; }
async function login(token: string) { const response = await request('/auth/session', 'POST', { token }, ''); expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!; }
const settings = (body: unknown = {}) => request('/channels/shared/participation/specialist', 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: true, ...body as object });
async function mention(key = randomUUID()) { return (await json<{ message: MessageRevision }>(await request('/channels/shared/messages', 'POST', { body: '@Design specialist Please compare two navigation approaches.', mentions: [agent.id] }, cookie, key), 201)).message; }
async function queued() { const jobs = await listEntities<ParticipationJob>(database, 'participation-job'); expect(jobs).toHaveLength(1); return jobs[0]!; }
const dispatch = (job: ParticipationJob, workerId = 'worker-one', key = randomUUID()) => request(`/internal/participation/${job.id}/dispatch`, 'POST', { workerId }, '', key);
const result = { body: 'For this navigation question, compare discoverability, keyboard access, and narrow-screen behavior. No implementation has been performed.', runtime: 'openai:synthetic-model', usage: { inputTokens: 100, outputTokens: 30, costMinor: null } };
const publish = (job: ParticipationJob, key = randomUUID()) => request(`/internal/participation/${job.id}/result`, 'POST', { workerId: 'worker-one', contextDigest: job.contextDigest, result }, '', key);
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  for (const actor of [owner, member, agent]) await putEntity(database, 'actor', actor, true);
  await putEntity(database, 'engagement', { id: scope.engagementId, scope, name: 'Shared delivery', clientName: 'Private team' }, true);
  await putEntity(database, 'channel', { id: 'shared', scope, name: 'design', description: '', visibility: 'internal', memberIds: [owner.id, member.id, agent.id], revision: 1, createdAt: new Date().toISOString() } satisfies Channel, true);
  for (const actor of [owner, member, agent]) await putEntity(database, 'membership', { id: `${actor.id}-membership`, scope, actorId: actor.id, role: actor.id === owner.id ? 'admin' : actor.kind === 'agent' ? 'agent' : 'member', channelIds: ['shared'], revision: 1 } satisfies Membership, true);
  app = await createApp(options()); cookie = await login('isolated-owner-access-token'); memberCookie = await login('isolated-member-access-token');
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('requires explicit administrator opt-in and durably deduplicates a human mention before any provider reservation', async () => {
  await mention(); expect(await listEntities(database, 'participation-job')).toEqual([]);
  expect((await request('/channels/shared/participation/specialist', 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: true }, memberCookie)).status).toBe(403);
  await json(await settings()); const key = randomUUID(); const message = await mention(key); await mention(key);
  const job = await queued(); expect(job).toMatchObject({ source: { kind: 'mention', messageId: message.id, messageRevision: 1 }, requestedBy: { id: owner.id, kind: 'human' }, status: 'queued', context: { agent: { role: agent.role } } });
  expect(await listEntities(database, 'budget-reservation')).toEqual([]);
  app = await createApp(options()); expect((await json<{ jobs: { id: string }[] }>(await request('/internal/participation/poll', 'POST', { workerId: 'worker-one' }))).jobs).toEqual([{ id: job.id }]);
});
test('serializes dispatch, publishes exactly one attributed thread response, and retains unknown monetary usage without triggering peers', async () => {
  await json(await settings()); const source = await mention(); const job = await queued();
  const responses = await Promise.all([dispatch(job), dispatch(job, 'worker-two')]); expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
  const running = (await getEntity<ParticipationJob>(database, 'participation-job', job.id))!;
  const key = randomUUID(); const body = { workerId: running.workerId, contextDigest: running.contextDigest, result };
  const first = await json(await request(`/internal/participation/${job.id}/result`, 'POST', body, '', key));
  expect(await json(await request(`/internal/participation/${job.id}/result`, 'POST', body, '', key))).toEqual(first);
  const messages = await listEntities<MessageRevision>(database, 'message'); expect(messages).toHaveLength(2);
  expect(messages.find(message => message.id !== source.id)).toMatchObject({ author: { id: agent.id, kind: 'agent' }, threadId: source.threadId, mentions: [], causalDepth: 1, runId: job.id });
  expect(await listEntities(database, 'participation-job')).toHaveLength(1);
  expect((await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]).toMatchObject({ executionKind: 'participation', generationUnits: 1, runtimeSeconds: 60, status: 'reconciled', moneyStatus: 'unknown', observedMinor: null });
  expect((await listEntities<Budget>(database, 'execution-budget'))[0]).toMatchObject({ reservedMinor: 50, unknownUsage: true, consumedGenerations: 1, activeReservations: 0 });
});
test.each(['unconfigured', 'no-reservation', 'no-limit'] as const)('fails closed before provider dispatch with %s monetary admission', async kind => {
  const configured = options();
  app = await createApp({ ...configured, providersConfigured: kind !== 'unconfigured', executionLimits: kind === 'no-reservation' ? { limitMinor: 10_000 } : configured.executionLimits });
  if (kind === 'no-limit') { const budget = (await listEntities<Budget>(database, 'execution-budget'))[0]!; await putEntity(database, 'execution-budget', { ...budget, limitMinor: 0 }); }
  await json(await settings()); await mention(); const job = await queued();
  expect((await dispatch(job)).status).toBe(409); expect(await listEntities(database, 'budget-reservation')).toEqual([]);
  expect(await getEntity(database, 'participation-job', job.id)).toMatchObject({ status: 'queued' });
});
test.each(['disabled-policy', 'requester-revoked', 'agent-revoked', 'source-edited', 'archived-channel'] as const)('rechecks %s before publishing and does not restore authority by replaying dispatch', async kind => {
  await json(await settings()); const source = await mention(); const job = await queued(); const dispatchKey = randomUUID(); await json(await dispatch(job, 'worker-one', dispatchKey));
  if (kind === 'disabled-policy') await json(await settings({ expectedRevision: 1, enabled: false }));
  if (kind === 'requester-revoked' || kind === 'agent-revoked') { const id = kind === 'requester-revoked' ? owner.id : agent.id; const permission = (await getEntity<Membership>(database, 'membership', `${id}-membership`))!; await putEntity(database, 'membership', { ...permission, revokedAt: new Date().toISOString() }); }
  if (kind === 'source-edited') await putEntity(database, 'message', { ...source, revision: 2, body: 'Changed question' });
  if (kind === 'archived-channel') { const room = (await getEntity<Channel>(database, 'channel', 'shared'))!; await putEntity(database, 'channel', { ...room, archivedAt: new Date().toISOString() }); }
  expect((await publish(job)).status).toBeGreaterThanOrEqual(400); expect((await dispatch(job, 'worker-one', dispatchKey)).status).toBeGreaterThanOrEqual(400);
  expect(await listEntities(database, 'message')).toHaveLength(1);
  await json(await request(`/internal/participation/${job.id}/stopped`, 'POST', { workerId: 'worker-one', reason: 'provider-failed' }));
  expect((await listEntities<Budget>(database, 'execution-budget'))[0]).toMatchObject({ unknownUsage: true, reservedMinor: 50, activeReservations: 0 });
});
test('human cancellation fences a dispatched response and never gives the same trigger another attempt', async () => {
  await json(await settings()); const key = randomUUID(); await mention(key); const job = await queued(); await json(await dispatch(job));
  await json(await request(`/participation/${job.id}/cancel`, 'POST', {}));
  expect((await publish(job)).status).toBe(409); await mention(key);
  expect(await listEntities(database, 'participation-job')).toHaveLength(1); expect((await dispatch(job)).status).toBe(409);
  expect((await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]).toMatchObject({ status: 'uncertain', moneyStatus: 'unknown' });
});
test('cancelling an already posted response reports its terminal state and never redirects to another queued human request', async () => {
  await json(await settings()); await mention(); const first = await queued(); await json(await dispatch(first)); await json(await publish(first));
  const secondSource = await mention();
  const second = (await listEntities<ParticipationJob>(database, 'participation-job')).find(job => job.source.messageId === secondSource.id)!;
  const stale = await json<{ job: ParticipationJob }>(await request(`/participation/${first.id}/cancel`, 'POST', {}));
  expect(stale.job).toMatchObject({ id: first.id, status: 'replied' }); expect(await getEntity(database, 'participation-job', second.id)).toMatchObject({ status: 'queued' });
  await json(await request('/internal/participation/poll', 'POST', { workerId: 'worker-one' }));
  expect((await dispatch(second)).status).toBe(409);
  const cancelled = await json<{ job: ParticipationJob }>(await request(`/participation/${second.id}/cancel`, 'POST', {}));
  expect(cancelled.job).toMatchObject({ id: second.id, status: 'cancelled' });
  await json(await request('/internal/participation/poll', 'POST', { workerId: 'worker-one' }));
  expect(await getEntity(database, 'participation-job', second.id)).toMatchObject({ status: 'cancelled' });
  expect(await listEntities(database, 'budget-reservation')).toHaveLength(1);
});
test('assignment responses use the human-assigned source thread and stop after a task handoff or source access change', async () => {
  await json(await settings({ respondToMentions: false })); const source = await mention();
  const work = (await json<{ workItem: WorkItem }>(await request(`/engagements/${scope.engagementId}/work-items`, 'POST', { title: 'Compare navigation options', objective: 'Explain a recommended direction and accessibility tradeoffs.', assigneeId: agent.id, sourceMessageId: source.id, sourceMessageRevision: source.revision }), 201)).workItem;
  const job = await queued(); expect(job.source).toMatchObject({ kind: 'assignment', workItemId: work.id, workRevision: 1 }); expect(job.context.assignment).toMatchObject({ objective: work.objective });
  await json(await dispatch(job)); await putEntity(database, 'work', { ...work, revision: 2, assignee: { kind: 'human', id: owner.id } });
  expect((await publish(job)).status).toBe(409); expect(await listEntities(database, 'message')).toHaveLength(1);
});
test('an ACL remove-and-restore cancels active replies immediately and retains dispatched unknown costs', async () => {
  await json(await settings()); await mention(); const job = await queued(); await json(await dispatch(job));
  const before = (await getEntity<ParticipationJob>(database, 'participation-job', job.id))!;
  const reserved = (await getEntity<BudgetReservation>(database, 'budget-reservation', before.budgetReservationId!))!;
  await json(await request('/channels/shared/members', 'PATCH', { expectedRevision: 1, memberIds: [owner.id, agent.id] }));
  await json(await request('/channels/shared/members', 'PATCH', { expectedRevision: 2, memberIds: [owner.id, member.id, agent.id] }));
  expect(await getEntity(database, 'participation-job', job.id)).toMatchObject({ status: 'cancelled', executionDeadlineAt: before.executionDeadlineAt, attemptId: before.attemptId });
  expect(await getEntity(database, 'budget-reservation', reserved.id)).toMatchObject({ status: 'uncertain', moneyStatus: 'unknown', costMinor: reserved.costMinor, deadlineAt: reserved.deadlineAt, attemptId: reserved.attemptId });
  expect((await publish(job)).status).toBeGreaterThanOrEqual(400);
  expect((await dispatch(job, 'new-worker')).status).toBeGreaterThanOrEqual(400);
  expect((await json<{ jobs: unknown[] }>(await request('/internal/participation/poll', 'POST', { workerId: 'new-worker' }))).jobs).toEqual([]);
  expect(await listEntities(database, 'message')).toHaveLength(1);
  expect((await listEntities<Budget>(database, 'execution-budget'))[0]).toMatchObject({ reservedMinor: 50, unknownUsage: true, consumedGenerations: 1, consumedRuntimeSeconds: 60 });
});
test('changing a different source room immediately cancels its dependent assignment response', async () => {
  const room = (await json<{ channel: Channel }>(await request(`/engagements/${scope.engagementId}/channels`, 'POST', { name: 'source-room', description: '', visibility: 'internal', memberIds: [member.id, agent.id] }), 201)).channel;
  const sourceMessage = (await json<{ message: MessageRevision }>(await request(`/channels/${room.id}/messages`, 'POST', { body: 'Separate restricted source', mentions: [] }), 201)).message;
  const sourceWork = (await json<{ workItem: WorkItem }>(await request(`/engagements/${scope.engagementId}/work-items`, 'POST', { title: 'Source work', assigneeId: owner.id, sourceMessageId: sourceMessage.id, sourceMessageRevision: 1 }), 201)).workItem;
  const created = await json<{ document: { id: string; scope: Scope } }>(await request(`/engagements/${scope.engagementId}/documents`, 'POST', { title: 'Source content', content: '<p>Scoped source.</p>' }), 201);
  const accepted = await json<{ artifact: { id: string }; document: { id: string; scope: Scope } }>(await request(`/documents/${created.document.id}/accept`, 'POST', { expectedRevision: 1 }));
  await putEntity(database, 'document', { ...accepted.document, workItemId: sourceWork.id });
  await json(await settings({ respondToMentions: false })); const source = await mention();
  const work = (await json<{ workItem: WorkItem }>(await request(`/engagements/${scope.engagementId}/work-items`, 'POST', { title: 'Dependent shared assignment', assigneeId: agent.id, sourceMessageId: source.id, sourceMessageRevision: 1, inputArtifactIds: [accepted.artifact.id] }), 201)).workItem;
  const job = await queued(); await json(await dispatch(job));
  await json(await request(`/channels/${room.id}/members`, 'PATCH', { expectedRevision: 1, memberIds: [owner.id, agent.id] }));
  expect(await getEntity(database, 'participation-job', job.id)).toMatchObject({ status: 'cancelled', channelId: 'shared' });
  expect(await getEntity(database, 'work', work.id)).toMatchObject({ status: 'blocked' });
  expect((await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]).toMatchObject({ status: 'uncertain', moneyStatus: 'unknown', costMinor: 50 });
  await json(await request(`/channels/${room.id}/members`, 'PATCH', { expectedRevision: 2, memberIds: room.memberIds }));
  expect((await publish(job)).status).toBeGreaterThanOrEqual(400);
});
test.each(['unchanged', 'edited-after-reply', 'restricted-source'] as const)('adds readers only with provable historical assignment authority: %s', async variant => {
  await json(await settings({ respondToMentions: false })); const source = await mention();
  let inputArtifactIds: string[] = [];
  if (variant === 'restricted-source') {
    const created = await json<{ document: { id: string } }>(await request(`/engagements/${scope.engagementId}/documents`, 'POST', { title: 'Restricted source', content: '<p>Original members only.</p>' }), 201);
    const accepted = await json<{ artifact: { id: string } }>(await request(`/documents/${created.document.id}/accept`, 'POST', { expectedRevision: 1 }));
    inputArtifactIds = [accepted.artifact.id];
  }
  const work = (await json<{ workItem: WorkItem }>(await request(`/engagements/${scope.engagementId}/work-items`, 'POST', { title: 'Historical assignment', assigneeId: agent.id, sourceMessageId: source.id, sourceMessageRevision: source.revision, inputArtifactIds }), 201)).workItem;
  const job = await queued(); await json(await dispatch(job)); await json(await publish(job));
  if (variant === 'edited-after-reply') await putEntity(database, 'work', { ...work, revision: work.revision + 1, inputArtifactIds: [], objective: 'Later task omits all former source context.' });
  const newcomer: Actor = { ...member, id: 'new-reader' };
  await putEntity(database, 'actor', newcomer);
  await putEntity(database, 'membership', { id: 'new-reader-membership', actorId: newcomer.id, scope, role: 'member', revision: 1, channelIds: [] });
  const beforeRoom = await getEntity(database, 'channel', 'shared');
  const beforeMemberships = await listEntities(database, 'membership');
  const response = await request('/channels/shared/members', 'PATCH', { expectedRevision: 1, memberIds: [owner.id, member.id, agent.id, newcomer.id] });
  if (variant === 'unchanged') expect(response.status).toBe(200);
  else {
    expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ error: { code: 'CHANNEL_HISTORY_RESTRICTED' } });
    expect(await getEntity(database, 'channel', 'shared')).toEqual(beforeRoom);
    expect(await listEntities(database, 'membership')).toEqual(beforeMemberships);
    expect(await getEntity(database, 'work', work.id)).toMatchObject({ status: 'proposed' });
  }
  expect(await getEntity(database, 'participation-job', job.id)).toMatchObject({ status: 'replied' });
});
test('revoked former members do not block a current authorized assignment audience', async () => {
  await json(await settings({ respondToMentions: false })); const source = await mention();
  const permission = (await getEntity<Membership>(database, 'membership', `${member.id}-membership`))!; await putEntity(database, 'membership', { ...permission, revokedAt: new Date().toISOString() });
  await json(await request(`/engagements/${scope.engagementId}/work-items`, 'POST', { title: 'Discuss the next step', assigneeId: agent.id, sourceMessageId: source.id, sourceMessageRevision: source.revision }), 201);
  await json(await dispatch(await queued()));
});
test('fixed deadline recovery blocks an interrupted attempt without refunding generations or replaying provider work', async () => {
  await json(await settings()); await mention(); const job = await queued(); await json(await dispatch(job));
  const running = (await getEntity<ParticipationJob>(database, 'participation-job', job.id))!;
  const reservation = (await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]!;
  const past = new Date(Date.now() - 1000).toISOString(); const dispatchedAt = new Date(Date.now() - 61_000).toISOString();
  await putEntity(database, 'participation-job', { ...running, executionDeadlineAt: past });
  await putEntity(database, 'budget-reservation', { ...reservation, createdAt: dispatchedAt, dispatchedAt, deadlineAt: past });
  await json(await request('/internal/participation/poll', 'POST', { workerId: 'restarted-worker' }));
  expect(await getEntity(database, 'participation-job', job.id)).toMatchObject({ status: 'blocked' });
  expect((await listEntities<Budget>(database, 'execution-budget'))[0]).toMatchObject({ unknownUsage: true, consumedGenerations: 1, activeReservations: 0 });
  expect((await dispatch(job, 'restarted-worker')).status).toBe(409);
});
test('oversized escaped context blocks only the reply, preserving the original valid human message', async () => {
  await json(await settings());
  const body = `Question ${'\u0001'.repeat(19_000)}`;
  await json(await request('/channels/shared/messages', 'POST', { body, mentions: [agent.id] }), 201);
  const job = await queued(); expect(job).toMatchObject({ status: 'blocked' }); expect(job.summary).toContain('original message or task was saved');
  expect((await listEntities<MessageRevision>(database, 'message'))[0]?.body).toBe(body);
  expect((await dispatch(job)).status).toBe(409); expect(await listEntities(database, 'budget-reservation')).toEqual([]);
});
test('keeps private channels and unrelated threads outside the provider context', async () => {
  await json(await settings());
  const createdAt = new Date().toISOString();
  await putEntity(database, 'message', { id: 'private-message', scope, channelId: 'private-room', threadId: 'private-message', revision: 1, body: 'Private secret must not be sent', author: { id: owner.id, kind: 'human' }, mentions: [], causalDepth: 0, createdAt } satisfies MessageRevision);
  await json(await request('/channels/shared/messages', 'POST', { body: 'Unrelated discussion without mention', mentions: [] }), 201);
  await mention(); const job = await queued(); expect(job.context.messages).toHaveLength(1);
  expect(JSON.stringify(job.context)).not.toContain('Private secret'); expect(JSON.stringify(job.context)).not.toContain('Unrelated discussion');
});
test('retained assignment status does not expose source identifiers after the task becomes inaccessible to a channel reader', async () => {
  await json(await settings({ respondToMentions: false })); const source = await mention();
  const work = (await json<{ workItem: WorkItem }>(await request(`/engagements/${scope.engagementId}/work-items`, 'POST', { title: 'Review navigation', assigneeId: agent.id, sourceMessageId: source.id, sourceMessageRevision: 1 }), 201)).workItem;
  const job = await queued();
  const room = (await getEntity<Channel>(database, 'channel', 'shared'))!;
  await putEntity(database, 'channel', { ...room, id: 'private-room', memberIds: [owner.id, agent.id] });
  await putEntity(database, 'message', { ...source, id: 'private-source', channelId: 'private-room', threadId: 'private-source' });
  for (const id of [owner.id, agent.id]) { const permission = (await getEntity<Membership>(database, 'membership', `${id}-membership`))!; await putEntity(database, 'membership', { ...permission, channelIds: [...permission.channelIds, 'private-room'] }); }
  await putEntity(database, 'work', { ...work, revision: 2, origin: { channelId: 'private-room', threadId: 'private-source', messageId: 'private-source', messageRevision: 1 } });
  expect((await json<{ jobs: unknown[] }>(await request('/channels/shared/participation', 'GET', undefined, memberCookie))).jobs).toEqual([]);
  expect((await dispatch(job)).status).toBe(409);
});
test('cancelled uncertain jobs release runtime capacity at the fixed deadline while money remains unknown', async () => {
  await json(await settings()); await mention(); const job = await queued(); await json(await dispatch(job));
  await json(await request(`/participation/${job.id}/cancel`, 'POST', {}));
  const cancelled = (await getEntity<ParticipationJob>(database, 'participation-job', job.id))!;
  const reservation = (await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]!;
  const past = new Date(Date.now() - 1000).toISOString(); const dispatchedAt = new Date(Date.now() - 61_000).toISOString();
  await putEntity(database, 'participation-job', { ...cancelled, executionDeadlineAt: past });
  await putEntity(database, 'budget-reservation', { ...reservation, createdAt: dispatchedAt, dispatchedAt, deadlineAt: past });
  await json(await request('/internal/participation/poll', 'POST', { workerId: 'restarted-worker' }));
  expect(await getEntity(database, 'participation-job', job.id)).toMatchObject({ status: 'cancelled', reservationClosedAt: expect.any(String) });
  expect((await listEntities<Budget>(database, 'execution-budget'))[0]).toMatchObject({ unknownUsage: true, reservedMinor: 50, consumedGenerations: 1, activeReservations: 0 });
});
