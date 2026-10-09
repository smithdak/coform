import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import type { ArtifactVersion, BudgetReservation, Channel, ContextBundle, DocumentRun, Membership, SharedDocument, WorkItem } from '@coform/contracts';
import { selectAcceptedRequirement } from './fixtures/requirements.js';
import { createApp } from '../src/app.js';
import { replaceCanonicalContent } from './fixtures/document-state.js';
import type { CanonicalDocumentState } from '../src/document-state.js';

const origin = 'http://localhost:5173';
const serviceToken = 'context-test-service-token';
const schema = `coform_context_${randomUUID().replaceAll('-', '')}`;
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let cookie: string;
type Started = { run: { id: string; fencingGeneration: number; contextBundleId: string; contextBundleDigest: string }; work: WorkItem };
async function request(path: string, method = 'GET', body?: unknown, key = randomUUID()) {
  return app.request(`/api${path}`, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(path: string, body?: unknown, key = randomUUID()) {
  if (path.endsWith('/checkpoint') && body && typeof body === 'object') body = { ...body, workerId: 'context-test-worker' };
  return app.request(`/api/internal${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function acceptedDocument(content = '<p>Accepted source, not the latest mutable draft.</p>') {
  const created = await request('/engagements/eng-northstar/documents', 'POST', { title: 'Context source', content });
  expect(created.status).toBe(201);
  const { document } = await created.json() as { document: SharedDocument };
  const accepted = await request(`/documents/${document.id}/accept`, 'POST', { expectedRevision: 1 });
  expect(accepted.status).toBe(200);
  return await accepted.json() as { document: SharedDocument; artifact: ArtifactVersion };
}
async function createWork(inputArtifactIds: string[] = [], fromMessage = false) {
  const response = await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Scoped document preparation', objective: 'Create a reviewable document grounded in selected versions.', assigneeId: 'agent-analyst', inputArtifactIds, ...(fromMessage ? { sourceMessageId: 'message-brief', sourceMessageRevision: 1 } : {}) });
  expect(response.status).toBe(201);
  const work = (await response.json() as { workItem: WorkItem }).workItem;
  return (await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), work, inputArtifactIds[0] ? { sourceArtifactId: inputArtifactIds[0] } : {})).workItem;
}
async function start(work: WorkItem) {
  expect((await request(`/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'ready' })).status).toBe(200);
  const key = randomUUID();
  const response = await internal('/runs', { workItemId: work.id, expectedRevision: work.revision + 1 }, key);
  expect(response.status).toBe(201);
  const started = await response.json() as Started;
  expect(await (await internal('/runs', { workItemId: work.id, expectedRevision: work.revision + 1 }, key)).json()).toEqual(started);
  expect((await internal(`/runs/${started.run.id}/dispatch`, { fencingGeneration: started.run.fencingGeneration, workerId: 'context-test-worker' })).status).toBe(200);
  return started;
}

beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken, providersConfigured: true, executionLimits: { limitMinor: 1000, providerReservationMinor: 50 }, sessionTokens: { 'context-alex-token': 'human-alex', 'context-jordan-token': 'human-jordan' } });
  const login = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'context-alex-token' }) });
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
});
afterAll(async () => {
  if (!database) return;
  if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`);
  await database.close();
});

test('pins selected accepted artifacts and the exact conversation revision without ambient room history', async () => {
  const accepted = await acceptedDocument();
  const work = await createWork([accepted.artifact.id], true);
  expect((await request(`/documents/${accepted.document.id}`, 'PUT', { expectedRevision: 1, content: '<p>UNACCEPTED_SOURCE_SENTINEL</p>' })).status).toBe(200);
  expect((await request('/messages/message-brief', 'PUT', { expectedRevision: 1, body: 'AMENDED_MESSAGE_SENTINEL' })).status).toBe(200);
  expect((await request('/channels/channel-discovery/messages', 'POST', { body: 'AMBIENT_HISTORY_SENTINEL' })).status).toBe(201);
  const { run } = await start(work);
  const result = await (await internal(`/runs/${run.id}`)).json() as { bundle: ContextBundle };
  expect(result.bundle.id).toBe(run.contextBundleId);
  expect(result.bundle.digest).toBe(run.contextBundleDigest);
  expect(result.bundle.agencyContext).toMatchObject({ agent: { id: 'agent-analyst', name: 'Atlas', responsibility: 'Analysis agent' }, coordination: 'propose-reviewed-delegation-only' });
  expect(result.bundle.sources.map((source) => source.id)).toEqual(['message-brief', work.businessBinding!.requirements[0]!.artifactVersionId, accepted.artifact.id]);
  expect(result.bundle.sources[0]).toMatchObject({ revision: 1, channelId: 'channel-discovery', threadId: 'message-brief' });
  expect(result.bundle.sources[2]?.body).toBe(accepted.artifact.body);
  expect(JSON.stringify(result.bundle)).not.toMatch(/UNACCEPTED_SOURCE_SENTINEL|AMENDED_MESSAGE_SENTINEL|AMBIENT_HISTORY_SENTINEL/);
  expect(await (await request(`/runs/${run.id}/context`)).json()).toEqual({ bundle: result.bundle });
  expect(await listEntities(database, 'context-bundle')).toHaveLength(1);
});

test('channel audience changes fence running and queued document work without reviving it after access returns', async () => {
  const executing = await start(await createWork([], true));
  const queued = await createWork([], true);
  expect((await request(`/work-items/${queued.id}`, 'PATCH', { expectedRevision: queued.revision, status: 'ready' })).status).toBe(200);
  const ready = (await getEntity<WorkItem>(database, 'work', queued.id))!;
  const unrelated = await createWork();
  const before = (await getEntity<DocumentRun>(database, 'run', executing.run.id))!;
  const reservation = (await getEntity<BudgetReservation>(database, 'budget-reservation', before.budgetReservationId!))!;
  const room = (await getEntity<Channel>(database, 'channel', 'channel-discovery'))!;
  const response = await request('/channels/channel-discovery/members', 'PATCH', { expectedRevision: room.revision ?? 1, memberIds: room.memberIds.filter(id => id !== 'human-jordan') });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect((await getEntity<DocumentRun>(database, 'run', before.id))).toMatchObject({ status: 'cancelled', fencingGeneration: before.fencingGeneration + 1, executionDeadlineAt: before.executionDeadlineAt, attemptId: before.attemptId });
  expect(await getEntity(database, 'work', ready.id)).toMatchObject({ status: 'blocked', revision: ready.revision + 1 });
  expect(await getEntity(database, 'work', unrelated.id)).toEqual(unrelated);
  expect(await getEntity(database, 'budget-reservation', reservation.id)).toMatchObject({ status: 'uncertain', moneyStatus: 'unknown', costMinor: reservation.costMinor, deadlineAt: reservation.deadlineAt });
  expect((await request('/channels/channel-discovery/members', 'PATCH', { expectedRevision: 2, memberIds: room.memberIds })).status).toBe(200);
  expect((await internal('/runs', { workItemId: ready.id, expectedRevision: ready.revision })).status).toBe(409);
  expect((await internal(`/runs/${before.id}/checkpoint`, { fencingGeneration: before.fencingGeneration, status: 'running', summary: 'Old captured audience must remain fenced.' })).status).toBe(409);
  expect(await listEntities(database, 'run')).toHaveLength(1);
});

test('an authorized human can read immutable role attribution after its executing agent is removed', async () => {
  const { run } = await start(await createWork());
  const original = (await getEntity<ContextBundle>(database, 'context-bundle', run.contextBundleId))!;
  const member = (await getEntity<Membership>(database, 'membership', 'membership-atlas'))!;
  await putEntity(database, 'membership', { ...member, revision: member.revision + 1, revokedAt: new Date().toISOString() });
  const response = await request(`/runs/${run.id}/context`);
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
  expect(await response.json()).toEqual({ bundle: original });
  expect((await internal(`/runs/${run.id}`)).status).toBe(403);
  expect((await internal(`/runs/${run.id}/checkpoint`, { fencingGeneration: run.fencingGeneration, status: 'verifying', summary: 'Removed authors cannot resume execution.', artifact: { body: 'Must not publish.' } })).status).toBe(403);
  expect(await getEntity(database, 'context-bundle', run.contextBundleId)).toEqual(original);
});

test('a retained omitted context source still fences execution after its current input link is removed', async () => {
  const first = await acceptedDocument(`<p>${'a'.repeat(39_000)}</p>`);
  const second = await acceptedDocument(`<p>${'b'.repeat(39_000)}</p>`);
  const sourceWork = (await getEntity<WorkItem>(database, 'work', 'work-discovery'))!;
  await putEntity(database, 'document', { ...second.document, workItemId: sourceWork.id });
  const executing = await start(await createWork([first.artifact.id, second.artifact.id]));
  const bundle = (await getEntity<ContextBundle>(database, 'context-bundle', executing.run.contextBundleId))!;
  expect(bundle.omissions.some(source => source.id === second.artifact.id)).toBe(true);
  const current = (await getEntity<WorkItem>(database, 'work', executing.work.id))!;
  await putEntity(database, 'work', { ...current, inputArtifactIds: current.inputArtifactIds!.filter(id => id !== second.artifact.id) });
  const response = await request('/channels/channel-discovery/members', 'PATCH', { expectedRevision: 1, memberIds: ['human-alex', 'agent-analyst'] });
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
  expect(await getEntity(database, 'run', executing.run.id)).toMatchObject({ status: 'cancelled' });
  expect(await getEntity(database, 'work', current.id)).toMatchObject({ status: 'blocked' });
});

test('broken retained provenance rolls back channel, membership and earlier participation fences together', async () => {
  const first = await start(await createWork([], true));
  const second = await start(await createWork());
  const context = (await getEntity<ContextBundle>(database, 'context-bundle', second.run.contextBundleId))!;
  expect((await request('/channels/channel-discovery/participation/agent-analyst', 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: false })).status).toBe(200);
  expect((await request('/channels/channel-discovery/messages', 'POST', { body: 'Please discuss the channel sources.', mentions: ['agent-analyst'] })).status).toBe(201);
  const participation = await listEntities(database, 'participation-job');
  expect(participation).toHaveLength(1);
  await putEntity(database, 'context-bundle', { ...context, objective: 'Broken immutable context integrity.' });
  const room = await getEntity(database, 'channel', 'channel-discovery');
  const memberships = await listEntities(database, 'membership');
  const runs = await listEntities(database, 'run');
  const reservations = await listEntities(database, 'budget-reservation');
  const response = await request('/channels/channel-discovery/members', 'PATCH', { expectedRevision: 1, memberIds: ['human-alex', 'agent-analyst'] });
  expect(response.status).toBe(503);
  expect(await getEntity(database, 'channel', 'channel-discovery')).toEqual(room);
  expect(await listEntities(database, 'membership')).toEqual(memberships);
  expect(await listEntities(database, 'run')).toEqual(runs);
  expect(await listEntities(database, 'budget-reservation')).toEqual(reservations);
  expect(await listEntities(database, 'participation-job')).toEqual(participation);
  expect(await getEntity(database, 'work', first.work.id)).toMatchObject({ status: 'running' });
});

test('records whole-source budget omissions without silently clipping accepted evidence', async () => {
  const first = await acceptedDocument(`<p>${'a'.repeat(39_000)}</p>`);
  const second = await acceptedDocument(`<p>${'b'.repeat(39_000)}</p>`);
  const { run } = await start(await createWork([first.artifact.id, second.artifact.id]));
  const { bundle } = await (await request(`/runs/${run.id}/context`)).json() as { bundle: ContextBundle };
  expect(bundle.sources).toHaveLength(2);
  expect(bundle.sources[1]?.body).toBe(first.artifact.body);
  expect(bundle.omissions).toEqual([{ kind: 'artifact', id: second.artifact.id, revision: 1, reason: 'character-budget' }]);
  expect(bundle.retrieval).toEqual({ version: 'explicit-sources-v1', maxCharacters: 60_000 });
});

test('does not serve a context bundle whose stored body no longer matches the run digest', async () => {
  const { run } = await start(await createWork());
  const bundle = (await getEntity<ContextBundle>(database, 'context-bundle', run.contextBundleId))!;
  await putEntity(database, 'context-bundle', { ...bundle, objective: 'Corrupted or substituted stored objective.' });
  expect((await request(`/runs/${run.id}/context`)).status).toBe(503);
  expect((await internal(`/runs/${run.id}`)).status).toBe(503);
});

test('authorizes shared dependency ancestors without exponential reads and rechecks access on the next request', async () => {
  const first = await acceptedDocument();
  const work = await createWork();
  let inputs = [first.artifact.id];
  let last: ArtifactVersion = first.artifact;
  for (let level = 0; level < 8; level++) {
    const next: string[] = [];
    for (let branch = 0; branch < 2; branch++) {
      const workId = randomUUID();
      const { documentId: _documentId, ...source } = first.artifact;
      last = { ...source, id: randomUUID(), workItemId: workId };
      await putEntity(database, 'work', { ...work, id: workId, inputArtifactIds: inputs });
      await putEntity(database, 'artifact', last, true);
      next.push(last.id);
    }
    inputs = next;
  }
  let reads = 0;
  const measured: Database = { ...database, query: async (statement, parameters) => { reads++; return database.query(statement, parameters); } };
  app = await createApp({ database: measured, seedSample: false, webOrigin: origin, serviceToken, sessionTokens: {} });
  expect((await request(`/artifacts/${last.id}`)).status).toBe(200);
  expect(reads).toBeLessThan(150);
  await putEntity(database, 'artifact', { ...first.artifact, audience: first.artifact.audience.filter((id) => id !== 'human-alex') });
  expect((await request(`/artifacts/${last.id}`)).status).toBe(403);
});

test('rejects unaccepted inputs, cross-client references, and wider publication audiences', async () => {
  const accepted = await acceptedDocument();
  const unaccepted = { ...accepted.artifact, id: randomUUID() };
  await putEntity(database, 'artifact', unaccepted, true);
  const input = { title: 'Input check', assigneeId: 'agent-analyst', inputArtifactIds: [unaccepted.id] };
  expect((await request('/engagements/eng-northstar/work-items', 'POST', input)).status).toBe(409);
  await putEntity(database, 'artifact', { ...accepted.artifact, audience: ['human-alex', 'agent-analyst'] });
  expect((await request('/engagements/eng-northstar/work-items', 'POST', { ...input, inputArtifactIds: [accepted.artifact.id] })).status).toBe(403);
  const foreign = { ...accepted.artifact, id: randomUUID(), scope: { ...accepted.artifact.scope, clientId: 'other-client', engagementId: 'eng-cedar' } };
  await putEntity(database, 'artifact', foreign, true);
  expect((await request('/engagements/eng-northstar/work-items', 'POST', { ...input, inputArtifactIds: [foreign.id] })).status).toBe(403);
  expect(await listEntities(database, 'run')).toHaveLength(0);
});

test('rechecks source access before context retrieval, heartbeat receipt replay, and output publication', async () => {
  const accepted = await acceptedDocument();
  const { run } = await start(await createWork([accepted.artifact.id]));
  const key = randomUUID();
  const heartbeat = { fencingGeneration: run.fencingGeneration, status: 'running', summary: 'Validating source authority.' };
  expect((await internal(`/runs/${run.id}/checkpoint`, heartbeat, key)).status).toBe(200);
  await putEntity(database, 'artifact', { ...accepted.artifact, audience: accepted.artifact.audience.filter((id) => id !== 'agent-analyst') });
  expect((await internal(`/runs/${run.id}`)).status).toBe(403);
  expect((await internal(`/runs/${run.id}/checkpoint`, heartbeat, key)).status).toBe(403);
  expect((await internal(`/runs/${run.id}/checkpoint`, { ...heartbeat, status: 'verifying', artifact: { body: 'Must not publish after loss of source access.' } })).status).toBe(403);
  expect((await listEntities<SharedDocument>(database, 'document')).filter((document) => document.runId === run.id)).toHaveLength(0);
});

test('persists an attributed editable draft, preserves its original artifact, and submits accepted human edits as a new candidate', async () => {
  const { run, work } = await start(await createWork());
  const body = 'Synthetic runner fixture.\n\n<img src=x onerror="alert(1)">';
  const input = { fencingGeneration: run.fencingGeneration, status: 'verifying', summary: 'Synthetic prepared document for API verification.', artifact: { title: 'Agent draft', body }, runtime: 'synthetic-runner-fixture' };
  const key = randomUUID();
  const response = await internal(`/runs/${run.id}/checkpoint`, input, key);
  expect(response.status).toBe(200);
  const result = await response.json() as { artifact: ArtifactVersion; document: SharedDocument; workItem: WorkItem; run: { outputDocumentId: string } };
  expect(await (await internal(`/runs/${run.id}/checkpoint`, input, key)).json()).toEqual(result);
  expect(result.document).toMatchObject({ workItemId: work.id, runId: run.id, contextBundleId: run.contextBundleId, updatedBy: { id: 'agent-analyst', kind: 'agent' }, revision: 1, durableRevision: 1 });
  expect(result.document.content).toContain('&lt;img');
  expect(result.document.content).not.toContain('<img');
  expect(result.artifact.body).toBe(body);
  expect(result.run.outputDocumentId).toBe(result.document.id);
  expect(result.workItem.status).toBe('verifying');
  expect((await listEntities<SharedDocument>(database, 'document')).filter((document) => document.runId === run.id)).toHaveLength(1);
  const path = `/documents/${result.document.id}`;
  expect((await request(`${path}/submit`, 'POST', { expectedRevision: 1, expectedWorkRevision: result.workItem.revision })).status).toBe(409);
  expect((await request(path, 'PUT', { expectedRevision: 1, content: '<p>Human-refined deliverable.</p>' })).status).toBe(200);
  expect((await request(`${path}/accept`, 'POST', { expectedRevision: 2 })).status).toBe(200);
  const submitted = await request(`${path}/submit`, 'POST', { expectedRevision: 2, expectedWorkRevision: result.workItem.revision });
  expect(submitted.status).toBe(200);
  const candidate = await submitted.json() as { artifact: ArtifactVersion; workItem: WorkItem };
  expect(candidate.workItem).toMatchObject({ revision: result.workItem.revision + 1, status: 'verifying', customerAcceptance: 'pending', artifactVersionId: candidate.artifact.id });
  expect(candidate.artifact).toMatchObject({ body: '<p>Human-refined deliverable.</p>', createdBy: { id: 'human-alex', kind: 'human' }, documentId: result.document.id });
  expect((await getEntity<ArtifactVersion>(database, 'artifact', result.artifact.id))?.body).toBe(body);
  expect((await request(`${path}/submit`, 'POST', { expectedRevision: 2, expectedWorkRevision: result.workItem.revision })).status).toBe(409);
  expect((await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Unaccepted review candidate', inputArtifactIds: [candidate.artifact.id] })).status).toBe(409);
});

test('retains every coauthor across human edits and does not attribute unchanged CRDT initialization to its viewer', async () => {
  const { run } = await start(await createWork());
  const response = await internal(`/runs/${run.id}/checkpoint`, { fencingGeneration: run.fencingGeneration, status: 'verifying', summary: 'Synthetic authored draft.', artifact: { body: 'Agent-authored original.' } });
  const result = await response.json() as { document: SharedDocument; workItem: WorkItem };
  const initialization = await app.request(`/api/internal/documents/${result.document.id}/state/initialize`, { method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ sessionToken: cookie.split('=')[1] }) });
  expect(initialization.status).toBe(200);
  let state = await initialization.json() as CanonicalDocumentState;
  expect(await getEntity(database, 'document', result.document.id)).toMatchObject({ updatedBy: { id: 'agent-analyst', kind: 'agent' }, contributors: [{ id: 'agent-analyst', kind: 'agent' }] });
  async function sharedSave(expectedRevision: number, content: string) {
    expect(state.revision).toBe(expectedRevision);
    const saved = await app.request(`/api/internal/documents/${result.document.id}/state`, { method: 'PUT', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ sessionToken: cookie.split('=')[1], updateBase64: replaceCanonicalContent(state, content) }) });
    expect(saved.status).toBe(200);
    state = await saved.json() as CanonicalDocumentState;
  }
  await sharedSave(2, '<p>Alex authored the substantial requirements.</p>');
  const alexCookie = cookie;
  const login = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'context-jordan-token' }) });
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  await sharedSave(3, '<p>Alex authored the substantial requirements!</p>');
  expect((await request(`/documents/${result.document.id}/accept`, 'POST', { expectedRevision: 4 })).status).toBe(200);
  const submitted = await request(`/documents/${result.document.id}/submit`, 'POST', { expectedRevision: 4, expectedWorkRevision: result.workItem.revision });
  expect(submitted.status).toBe(200);
  const candidate = await submitted.json() as { artifact: ArtifactVersion; workItem: WorkItem };
  expect(candidate.artifact.contributors?.map((author) => author.id)).toEqual(['agent-analyst', 'human-alex', 'human-jordan']);
  expect(candidate.artifact.createdBy.id).toBe('human-jordan');
  cookie = alexCookie;
  const evidence = await request(`/work-items/${candidate.workItem.id}/evidence`, 'POST', { artifactVersionId: candidate.artifact.id, requirementVersion: candidate.workItem.acceptanceRequirementVersions[0], environment: 'private-workspace', evaluatorVersion: 'human-review-v1', result: 'passed', summary: 'A prior coauthor cannot supply independent verification.' });
  expect(evidence.status).toBe(403);
  expect(await listEntities(database, 'evidence')).toHaveLength(0);
});

test('does not turn incomplete legacy author history into independent-review eligibility after a new edit', async () => {
  const { run } = await start(await createWork());
  const response = await internal(`/runs/${run.id}/checkpoint`, { fencingGeneration: run.fencingGeneration, status: 'verifying', summary: 'Synthetic legacy provenance fixture.', artifact: { body: 'Earlier draft with incomplete recorded author history.' } });
  const result = await response.json() as { document: SharedDocument; workItem: WorkItem };
  const { contributors: _contributors, attributionComplete: _complete, ...legacy } = result.document;
  await putEntity(database, 'document', legacy);
  const path = `/documents/${result.document.id}`;
  const saved = await request(path, 'PUT', { expectedRevision: 1, content: '<p>A new edit does not reconstruct earlier authors.</p>' });
  expect((await saved.json() as { document: SharedDocument }).document.attributionComplete).toBe(false);
  expect((await request(`${path}/accept`, 'POST', { expectedRevision: 2 })).status).toBe(200);
  const submitted = await request(`${path}/submit`, 'POST', { expectedRevision: 2, expectedWorkRevision: result.workItem.revision });
  expect(submitted.status).toBe(200);
  const { artifact, workItem } = await submitted.json() as { artifact: ArtifactVersion; workItem: WorkItem };
  expect(artifact.attributionComplete).toBe(false);
  const login = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'context-jordan-token' }) });
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const evidence = await request(`/work-items/${workItem.id}/evidence`, 'POST', { artifactVersionId: artifact.id, requirementVersion: workItem.acceptanceRequirementVersions[0], environment: 'private-workspace', evaluatorVersion: 'human-review-v1', result: 'passed', summary: 'The earlier author history is unavailable.' });
  expect(evidence.status).toBe(409);
  expect(await evidence.json()).toMatchObject({ error: { code: 'ATTRIBUTION_INCOMPLETE' } });
});
