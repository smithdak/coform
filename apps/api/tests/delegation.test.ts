import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { disciplineMediaType, disciplineTemplate, type ArtifactVersion, type Budget, type BudgetReservation, type ContextBundle, type DelegationDetail, type DocumentRun, type WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';

const schema = `delegation_${randomUUID().replaceAll('-', '')}`;
const origin = 'http://localhost:5173', serviceToken = 'delegation-protocol-service';
let database: Database, app: Awaited<ReturnType<typeof createApp>>, cookie: string;
const request = (path: string, method = 'GET', body?: unknown, key = randomUUID()) => app.request(`/api${path}`, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const internal = (path: string, body?: unknown, key = randomUUID()) => app.request(`/api/internal${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function json<T>(pending: Promise<Response> | Response, status = 200): Promise<T> { const response = await pending; const body: unknown = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T; }
async function setup(limits = { costMinor: 100, runtimeSeconds: 240, generations: 2, concurrency: 2 }) {
  const created = await json<{ workItem: WorkItem }>(request('/engagements/eng-northstar/work-items', 'POST', { title: 'Coordinate the reviewed engagement', assigneeId: 'agent-analyst' }), 201);
  const selected = await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), created.workItem);
  const parent = selected.workItem;
  const input = { expectedParentRevision: parent.revision, children: [{ title: 'Discover source-backed needs', objective: 'Prepare a discovery brief from the reviewed parent sources.', assigneeId: 'agent-analyst', documentProfile: 'discovery@1' }, { title: 'Review architecture alternatives', objective: 'Compare implementation alternatives from the reviewed parent sources.', assigneeId: 'agent-analyst', documentProfile: 'architecture@1' }], limits, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), reason: 'Delegate two bounded specialist outputs for independent review.' };
  const { delegation } = await json<{ delegation: DelegationDetail }>(request(`/work-items/${parent.id}/delegations`, 'POST', input), 201);
  return { parent, selected, input, proposal: delegation.proposal };
}
async function accepted(limits?: Parameters<typeof setup>[0]) {
  const f = await setup(limits); const key = randomUUID();
  const input = { expectedDigest: f.proposal.digest, outcome: 'accepted', reason: 'I reviewed the children, exact sources and aggregate allowance.' };
  const result = await json<{ delegation: DelegationDetail }>(request(`/delegations/${f.proposal.id}/decision`, 'POST', input, key));
  const children = await Promise.all(f.proposal.children.map(node => getEntity<WorkItem>(database, 'work', node.workItemId).then(value => value!)));
  return { ...f, ...result, children, decisionInput: input, decisionKey: key };
}
async function ready(work: WorkItem) { return (await json<{ workItem: WorkItem }>(request(`/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'ready' }))).workItem; }
async function admitted(work: WorkItem) { const selected = await ready(work); return json<{ run: DocumentRun; work: WorkItem; reservation: BudgetReservation }>(internal('/runs', { workItemId: selected.id, expectedRevision: selected.revision }), 201); }
async function dispatch(run: DocumentRun) { return json<{ run: DocumentRun; reservation: BudgetReservation }>(internal(`/runs/${run.id}/dispatch`, { workerId: 'specialist-worker', fencingGeneration: run.fencingGeneration })); }
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { 'delegation-owner': 'human-alex' }, providersConfigured: true, executionLimits: { limitMinor: 500, providerReservationMinor: 50 } });
  const response = await request('/auth/session', 'POST', { token: 'delegation-owner' }); expect(response.status).toBe(200); cookie = response.headers.get('set-cookie')!.split(';')[0]!;
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('a human-reviewed mandate creates proposed children without execution or upfront spending entitlement', async () => {
  const f = await accepted();
  expect(f.children.map(child => child.status)).toEqual(['proposed', 'proposed']);
  expect(await listEntities(database, 'run', f.parent.scope.engagementId)).toEqual([]);
  expect(await listEntities(database, 'budget-reservation', f.parent.scope.engagementId)).toEqual([]);
  expect(await json(request(`/delegations/${f.proposal.id}/decision`, 'POST', f.decisionInput, f.decisionKey))).toEqual({ delegation: f.delegation });
  const first = await admitted(f.children[0]!); expect(first.reservation.parentAllocationId).toBe(f.delegation.allocation!.id);
  expect(first.run.delegationBinding).toEqual(f.children[0]!.delegationBinding);
  const running = await dispatch(first.run);
  const loaded = await json<{ bundle: ContextBundle }>(internal(`/runs/${running.run.id}`));
  expect(loaded.bundle.delegationBinding).toEqual(first.run.delegationBinding);
  const draft = disciplineTemplate('discovery@1', 'Reviewed specialist output');
  for (const section of draft.sections) section.claims = [{ kind: 'unknown', text: 'Confirm the remaining uncertainty with the accountable stakeholder.', citations: [] }];
  const completed = await json<{ artifact: ArtifactVersion; workItem: WorkItem }>(internal(`/runs/${running.run.id}/checkpoint`, { workerId: 'specialist-worker', fencingGeneration: running.run.fencingGeneration, status: 'verifying', summary: 'Prepared the bounded specialist output for review.', artifact: { body: JSON.stringify(draft), mediaType: disciplineMediaType }, usage: { costMinor: 30 } }));
  expect(completed.artifact.delegationBinding).toEqual(first.run.delegationBinding); expect(completed.workItem.customerAcceptance).toBe('pending');
  const budget = (await listEntities<Budget>(database, 'execution-budget', f.parent.scope.engagementId))[0]!;
  expect(budget).toMatchObject({ observedMinor: 30, consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 0 });
  const second = await admitted(f.children[1]!); expect(second.reservation.parentAllocationId).toBe(first.reservation.parentAllocationId);
  const detail = await json<{ delegations: DelegationDetail[] }>(request(`/work-items/${f.parent.id}/delegations`));
  expect(detail.delegations[0]!.usage).toMatchObject({ costMinor: 100, runtimeSeconds: 240, generations: 2, concurrency: 1 });
}, 20_000);

test('concurrent child admissions share the parent cap and roll back rejected global reservations', async () => {
  const f = await accepted({ costMinor: 50, runtimeSeconds: 120, generations: 1, concurrency: 1 });
  const children = await Promise.all(f.children.map(ready));
  const responses = await Promise.all(children.map(child => internal('/runs', { workItemId: child.id, expectedRevision: child.revision })));
  expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
  const reservations = await listEntities<BudgetReservation>(database, 'budget-reservation', f.parent.scope.engagementId);
  expect(reservations).toHaveLength(1); expect(reservations[0]!.parentAllocationId).toBe(f.delegation.allocation!.id);
  expect((await listEntities<Budget>(database, 'execution-budget', f.parent.scope.engagementId))[0]).toMatchObject({ reservedMinor: 50, reservedRuntimeSeconds: 120, activeReservations: 1 });
}, 20_000);

test('parent takeover fences running descendants, preserves unknown holds and prevents stale result publication', async () => {
  const f = await accepted(); const first = await admitted(f.children[0]!); const running = await dispatch(first.run);
  const second = await admitted(f.children[1]!);
  await json(request(`/work-items/${f.parent.id}`, 'PATCH', { expectedRevision: f.parent.revision, assigneeId: 'human-alex', reason: 'Human takeover of the entire delegation.' }));
  expect((await getEntity<DocumentRun>(database, 'run', first.run.id))?.status).toBe('cancelled');
  expect((await getEntity<DocumentRun>(database, 'run', second.run.id))?.status).toBe('cancelled');
  expect(await getEntity(database, 'delegation-revocation', f.delegation.mandate!.id)).toBeDefined();
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', first.reservation.id))).toMatchObject({ status: 'uncertain', moneyStatus: 'unknown', costMinor: 50 });
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', second.reservation.id))).toMatchObject({ status: 'released', moneyStatus: 'not-applicable' });
  expect((await listEntities<Budget>(database, 'execution-budget', f.parent.scope.engagementId))[0]).toMatchObject({ reservedMinor: 50, unknownUsage: true, consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 1 });
  expect((await internal(`/runs/${running.run.id}/checkpoint`, { workerId: 'specialist-worker', fencingGeneration: running.run.fencingGeneration, status: 'running', summary: 'Stale child continues' })).status).toBe(409);
  expect((await internal(`/runs/${second.run.id}/dispatch`, { workerId: 'specialist-worker', fencingGeneration: second.run.fencingGeneration })).status).toBe(409);
}, 20_000);

test('a channel source change revokes the whole retained mandate and blocks descendants after access is restored', async () => {
  const f = await accepted(); const first = await admitted(f.children[0]!); const running = await dispatch(first.run);
  const source = (await getEntity<ArtifactVersion>(database, 'artifact', f.selected.sourceArtifactId))!;
  const document = (await getEntity<{ id: string; scope: WorkItem['scope'] }>(database, 'document', source.documentId!))!;
  await putEntity(database, 'document', { ...document, workItemId: 'work-discovery' });
  await json(request('/channels/channel-discovery/members', 'PATCH', { expectedRevision: 1, memberIds: ['human-alex', 'agent-analyst'] }));
  expect(await getEntity(database, 'delegation-revocation', f.delegation.mandate!.id)).toBeDefined();
  for (const child of f.children) expect(await getEntity(database, 'work', child.id)).toMatchObject({ status: 'blocked' });
  expect(await getEntity(database, 'run', running.run.id)).toMatchObject({ status: 'cancelled' });
  expect(await getEntity(database, 'budget-reservation', first.reservation.id)).toMatchObject({ status: 'uncertain', moneyStatus: 'unknown', costMinor: 50, parentAllocationId: first.reservation.parentAllocationId });
  await json(request('/channels/channel-discovery/members', 'PATCH', { expectedRevision: 2, memberIds: ['human-alex', 'human-jordan', 'agent-analyst'] }));
  const blocked = (await getEntity<WorkItem>(database, 'work', f.children[1]!.id))!;
  expect((await request(`/work-items/${blocked.id}`, 'PATCH', { expectedRevision: blocked.revision, status: 'ready' })).status).toBe(409);
  expect((await internal(`/runs/${running.run.id}/checkpoint`, { workerId: 'specialist-worker', fencingGeneration: running.run.fencingGeneration, status: 'running', summary: 'Old authority stays revoked.' })).status).toBe(409);
}, 20_000);

test('changed child source or reservation lineage cannot bypass the mandate at dispatch', async () => {
  const f = await accepted(); const first = await admitted(f.children[0]!);
  const child = (await getEntity<WorkItem>(database, 'work', first.work.id))!;
  await putEntity(database, 'work', { ...child, objective: 'An unreviewed task' });
  expect((await internal(`/runs/${first.run.id}/dispatch`, { workerId: 'specialist-worker', fencingGeneration: first.run.fencingGeneration })).status).toBe(403);
  await putEntity(database, 'work', child);
  await putEntity(database, 'budget-reservation', { ...first.reservation, parentAllocationId: 'different-allocation' });
  expect((await internal(`/runs/${first.run.id}/dispatch`, { workerId: 'specialist-worker', fencingGeneration: first.run.fencingGeneration })).status).toBe(503);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', first.reservation.id))?.status).toBe('reserved');
}, 20_000);

test('a parent mandate can be stopped after source revocation, without reviving cached child admission', async () => {
  const f = await accepted(); const child = await ready(f.children[0]!); const key = randomUUID(); const input = { workItemId: child.id, expectedRevision: child.revision };
  const admitted = await json<{ run: DocumentRun; reservation: BudgetReservation }>(internal('/runs', input, key), 201);
  const original = (await getEntity<ArtifactVersion>(database, 'artifact', f.selected.sourceArtifactId))!;
  await putEntity(database, 'artifact', { ...original, audience: original.audience.filter(id => id !== 'human-alex' && id !== 'agent-analyst') });
  expect((await internal(`/runs/${admitted.run.id}/dispatch`, { workerId: 'specialist-worker', fencingGeneration: admitted.run.fencingGeneration })).status).toBe(403);
  const stopped = await json<{ revocation: { mandateId: string } }>(request(`/delegation-mandates/${f.delegation.mandate!.id}/revoke`, 'POST', { expectedDigest: f.delegation.mandate!.digest, reason: 'Stop descendants despite the unavailable historical source.' }));
  expect(stopped.revocation.mandateId).toBe(f.delegation.mandate!.id);
  expect((await getEntity<BudgetReservation>(database, 'budget-reservation', admitted.reservation.id))?.status).toBe('released');
  await putEntity(database, 'artifact', original);
  const replay = await internal('/runs', input, key); expect(replay.status).toBe(409);
  expect((await listEntities<Budget>(database, 'execution-budget', f.parent.scope.engagementId))[0]).toMatchObject({ reservedMinor: 0, consumedRuntimeSeconds: 0, activeReservations: 0 });
}, 20_000);

test('stale proposal acceptance and changed source access cannot create child work or reserve capacity', async () => {
  const f = await setup();
  await json(request(`/work-items/${f.parent.id}`, 'PATCH', { expectedRevision: f.parent.revision, assigneeId: 'human-alex', reason: 'The human took over before delegation approval.' }));
  expect((await request(`/delegations/${f.proposal.id}/decision`, 'POST', { expectedDigest: f.proposal.digest, outcome: 'accepted', reason: 'Stale plan' })).status).toBe(409);
  for (const node of f.proposal.children) expect(await getEntity(database, 'work', node.workItemId)).toBeUndefined();
  expect(await listEntities(database, 'delegation-mandate', f.parent.scope.engagementId)).toEqual([]);
  expect(await listEntities(database, 'budget-reservation', f.parent.scope.engagementId)).toEqual([]);
}, 20_000);

test('parent source revocation still hides a completed child artifact after mutable work ancestry is removed', async () => {
  const f = await accepted(); const first = await admitted(f.children[0]!); const running = await dispatch(first.run);
  const draft = disciplineTemplate('discovery@1', 'Retained delegated provenance');
  for (const section of draft.sections) section.claims = [{ kind: 'unknown', text: 'Further source-backed review remains required.', citations: [] }];
  const { artifact } = await json<{ artifact: ArtifactVersion }>(internal(`/runs/${running.run.id}/checkpoint`, { workerId: 'specialist-worker', fencingGeneration: running.run.fencingGeneration, status: 'verifying', summary: 'Ready for independent review.', artifact: { body: JSON.stringify(draft), mediaType: disciplineMediaType }, usage: { costMinor: 30 } }));
  const mutable = (await getEntity<WorkItem>(database, 'work', first.work.id))!;
  const { delegationBinding: _binding, ...unlinked } = mutable; await putEntity(database, 'work', unlinked);
  const parent = (await getEntity<WorkItem>(database, 'work', f.parent.id))!;
  await putEntity(database, 'work', { ...parent, origin: { channelId: 'channel-cedar', threadId: 'hidden', messageId: 'hidden', messageRevision: 1 } });
  expect((await request(`/artifacts/${artifact.id}`)).status).toBe(403);
}, 20_000);


test('expiry prevents both first dispatch and later publication without refunding a dispatched hold', async () => {
  const f = await accepted(); const first = await admitted(f.children[0]!); const second = await admitted(f.children[1]!);
  await dispatch(first.run);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date(Date.parse(f.proposal.expiresAt) + 1000));
    expect((await internal(`/runs/${second.run.id}/dispatch`, { workerId: 'specialist-worker', fencingGeneration: second.run.fencingGeneration })).status).toBe(409);
    expect((await internal(`/runs/${first.run.id}/checkpoint`, { workerId: 'specialist-worker', fencingGeneration: first.run.fencingGeneration, status: 'running', summary: 'The expired mandate cannot publish progress.' })).status).toBe(409);
    expect((await getEntity<BudgetReservation>(database, 'budget-reservation', first.reservation.id))?.status).toBe('dispatched');
    expect((await getEntity<BudgetReservation>(database, 'budget-reservation', second.reservation.id))?.status).toBe('reserved');
  } finally { vi.useRealTimers(); }
}, 20_000);

test('reported provider overage consumes the parent allowance before another child can start', async () => {
  const f = await accepted(); const first = await admitted(f.children[0]!); await dispatch(first.run);
  const draft = disciplineTemplate('discovery@1', 'Measured cost consumes the parent cap');
  for (const section of draft.sections) section.claims = [{ kind: 'unknown', text: 'Verify the remaining question with a stakeholder.', citations: [] }];
  await json(internal(`/runs/${first.run.id}/checkpoint`, { workerId: 'specialist-worker', fencingGeneration: first.run.fencingGeneration, status: 'verifying', summary: 'Review the specialist result.', artifact: { body: JSON.stringify(draft), mediaType: disciplineMediaType }, usage: { costMinor: 80 } }));
  const second = await ready(f.children[1]!);
  expect((await internal('/runs', { workItemId: second.id, expectedRevision: second.revision })).status).toBe(409);
  expect(await listEntities(database, 'budget-reservation', f.parent.scope.engagementId)).toHaveLength(1);
  const detail = await json<{ delegations: DelegationDetail[] }>(request(`/work-items/${f.parent.id}/delegations`));
  expect(detail.delegations[0]!.usage).toMatchObject({ costMinor: 80, runtimeSeconds: 120, generations: 1 });
}, 20_000);

test('a corrupted parent input cycle fails closed without recursively authorizing its own child output', async () => {
  const f = await accepted(); const first = await admitted(f.children[0]!); await dispatch(first.run);
  const draft = disciplineTemplate('discovery@1', 'Retained parent provenance');
  for (const section of draft.sections) section.claims = [{ kind: 'unknown', text: 'A later parent input must not authorize its own child.', citations: [] }];
  const { artifact } = await json<{ artifact: ArtifactVersion }>(internal(`/runs/${first.run.id}/checkpoint`, { workerId: 'specialist-worker', fencingGeneration: first.run.fencingGeneration, status: 'verifying', summary: 'Review the specialist result.', artifact: { body: JSON.stringify(draft), mediaType: disciplineMediaType }, usage: { costMinor: 20 } }));
  await putEntity(database, 'work', { ...f.parent, inputArtifactIds: [artifact.id] });
  expect((await request(`/artifacts/${artifact.id}`)).status).toBe(403);
  expect((await request(`/work-items/${f.children[1]!.id}`, 'PATCH', { expectedRevision: f.children[1]!.revision, status: 'ready' })).status).toBe(403);
}, 20_000);


test('human replacement output retains the original delegated parent source graph', async () => {
  const f = await accepted(); const child = f.children[0]!;
  const draft = disciplineTemplate('discovery@1', 'Human-prepared replacement');
  for (const section of draft.sections) section.claims = [{ kind: 'unknown', text: 'The human replacement retains the reviewed parent source restrictions.', citations: [] }];
  const { artifact, workItem } = await json<{ artifact: ArtifactVersion; workItem: WorkItem }>(request(`/engagements/${child.scope.engagementId}/artifacts`, 'POST', { workItemId: child.id, expectedRevision: child.revision, body: JSON.stringify(draft), mediaType: disciplineMediaType }), 201);
  expect(artifact.delegationBinding).toEqual(child.delegationBinding);
  const { delegationBinding: _binding, ...unlinked } = workItem; await putEntity(database, 'work', unlinked);
  await putEntity(database, 'work', { ...f.parent, origin: { channelId: 'channel-cedar', threadId: 'hidden', messageId: 'hidden', messageRevision: 1 } });
  expect((await request(`/artifacts/${artifact.id}`)).status).toBe(403);
}, 20_000);
