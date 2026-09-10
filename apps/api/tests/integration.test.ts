import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDatabase, createFileBlobStore, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import type { ArtifactVersion, Channel, Membership, MessageRevision, WorkItem } from '@coform/contracts';
import { selectAcceptedRequirement } from './fixtures/requirements.js';
import { createApp } from '../src/app.js';
import { replaceCanonicalContent } from './fixtures/document-state.js';
import type { CanonicalDocumentState } from '../src/document-state.js';

const tokens = { 'alex-test-token-123456': 'human-alex', 'jordan-test-token-123456': 'human-jordan', 'morgan-test-token-123456': 'human-morgan' };
const serviceToken = 'service-test-token-123456';
const origin = 'http://localhost:5173';
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let alexCookie: string;
let jordanCookie: string;
const schema = `coform_test_${randomUUID().replaceAll('-', '')}`;

async function signIn(token = 'alex-test-token-123456') {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  expect(response.status).toBe(200);
  expect(response.headers.get('Set-Cookie')).toContain('HttpOnly');
  return response.headers.get('Set-Cookie')!.split(';')[0]!;
}
async function request(path: string, method = 'GET', body?: unknown, cookie = alexCookie, key = randomUUID()) {
  return app.request(path, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function service(path: string, body: unknown, key = randomUUID(), method = 'POST') {
  if (path.endsWith('/checkpoint') && body && typeof body === 'object') body = { ...body, workerId: 'integration-test-worker' };
  return app.request(`/api/internal${path}`, { method, headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) });
}
async function createWork(assigneeId = 'human-alex') {
  const response = await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Verified test deliverable', objective: 'Demonstrate a version-bound independent review.', assigneeId });
  expect(response.status).toBe(201);
  const work = (await response.json() as { workItem: WorkItem }).workItem;
  return (await selectAcceptedRequirement(request, work)).workItem;
}
async function startRun(dispatch = true) {
  const work = await createWork('agent-analyst');
  const ready = await request(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'ready' });
  expect(ready.status).toBe(200);
  const started = await service('/runs', { workItemId: work.id, expectedRevision: work.revision + 1 });
  expect(started.status).toBe(201);
  const result = await started.json() as { run: { id: string; fencingGeneration: number }; work: WorkItem };
  if (dispatch) expect((await service(`/runs/${result.run.id}/dispatch`, { fencingGeneration: result.run.fencingGeneration, workerId: 'integration-test-worker' })).status).toBe(200);
  return result;
}

describe('private workspace API invariants', () => {
  beforeAll(async () => {
    database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {});
  }, 30_000);
  beforeEach(async () => {
    await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
    app = await createApp({ database, sessionTokens: tokens, webOrigin: origin, serviceToken, providersConfigured: true, executionLimits: { limitMinor: 1000, providerReservationMinor: 50 } });
    alexCookie = await signIn();
    jordanCookie = await signIn('jordan-test-token-123456');
  });
  afterAll(async () => {
    if (!database) return;
    if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`);
    await database.close();
  });

  it('requires a real session and verified origin, and isolates client data', async () => {
    expect((await app.request('/api/session')).status).toBe(401);
    expect((await app.request('/api/auth/session', { method: 'POST', headers: { Origin: 'https://attacker.invalid' }, body: JSON.stringify({ token: 'alex-test-token-123456' }) })).status).toBe(403);
    expect((await app.request('/api/auth/session', { method: 'POST', body: JSON.stringify({ token: 'alex-test-token-123456' }) })).status).toBe(403);
    expect((await request('/api/engagements/eng-cedar')).status).toBe(403);
    expect((await request('/api/channels/channel-cedar/messages')).status).toBe(403);
    expect((await request('/api/channels/channel-cedar/messages', 'POST', { body: 'Should not persist' })).status).toBe(403);
    const session = await (await request('/api/session')).json() as { workspaces: Array<{ clientSpaces: Array<{ name: string }> }> };
    expect(session.workspaces[0]!.clientSpaces.map((space) => space.name)).toEqual(['Northstar']);
    const foreign = await signIn('morgan-test-token-123456');
    expect((await request('/api/engagements/eng-northstar', 'GET', undefined, foreign)).status).toBe(403);
  });

  it('shares durable attributed messages across two human sessions and deduplicates commands', async () => {
    const key = randomUUID();
    const first = await request('/api/channels/channel-general/messages', 'POST', { body: 'A durable shared conversation.' }, alexCookie, key);
    const repeated = await request('/api/channels/channel-general/messages', 'POST', { body: 'A durable shared conversation.' }, alexCookie, key);
    expect(first.status).toBe(201);
    expect(await repeated.json()).toEqual(await first.json());
    const messages = await (await request('/api/channels/channel-general/messages', 'GET', undefined, jordanCookie)).json() as { messages: MessageRevision[] };
    expect(messages.messages.filter((message) => message.body === 'A durable shared conversation.')).toHaveLength(1);
    expect(messages.messages.at(-1)?.author.id).toBe('human-alex');
    const mismatch = await request('/api/channels/channel-general/messages', 'POST', { body: 'Changed payload' }, alexCookie, key);
    expect(mismatch.status).toBe(409);
    expect((await database.query('SELECT * FROM outbox WHERE event_type = $1', ['message.created'])).length).toBe(1);
  });

  it('serializes racing work commands and refuses stale revisions', async () => {
    const work = await createWork();
    const [left, right] = await Promise.all([
      request(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'ready' }),
      request(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'blocked' }),
    ]);
    expect([left.status, right.status].sort()).toEqual([200, 409]);
    expect((await getEntity<WorkItem>(database, 'work', work.id))?.revision).toBe(work.revision + 1);
  });

  it('preserves the accepted source revision when its message changes', async () => {
    const response = await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Source-bound work', sourceMessageId: 'message-brief', sourceMessageRevision: 1 });
    const work = (await response.json() as { workItem: WorkItem }).workItem;
    const edited = await request('/api/messages/message-brief', 'PUT', { expectedRevision: 1, body: 'An amended requirement that needs explicit review.' });
    expect(edited.status).toBe(200);
    expect((await getEntity<WorkItem>(database, 'work', work.id))?.origin?.messageRevision).toBe(1);
    const original = await getEntity<MessageRevision>(database, 'message-revision', 'message-brief:1');
    expect(original?.body).toContain('Map the campaign');
    expect((await listEntities(database, 'amendment')).length).toBeGreaterThan(0);
    expect((await request('/api/messages/message-brief', 'PUT', { expectedRevision: 2, body: 'Other human rewrite' }, jordanCookie)).status).toBe(403);
  });

  it('keeps accepted document snapshots immutable while newer edits require another decision', async () => {
    const accepted = await request('/api/documents/document-brief/accept', 'POST', { expectedRevision: 1 });
    expect(accepted.status).toBe(200);
    const artifact = (await accepted.json() as { artifact: ArtifactVersion }).artifact;
    expect((await request('/api/documents/document-brief', 'PUT', { expectedRevision: 1, content: '<p>New, unaccepted content.</p>' })).status).toBe(200);
    expect((await getEntity<ArtifactVersion>(database, 'artifact', artifact.id))?.body).toEqual(artifact.body);
    expect((await request('/api/documents/document-brief/accept', 'POST', { expectedRevision: 1 })).status).toBe(409);
  });

  it('does not allow self-verification, missing evidence, or obsolete candidate acceptance', async () => {
    const work = await createWork('human-alex');
    const published = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: work.id, expectedRevision: work.revision, body: 'Reviewed candidate one' });
    const { artifact, workItem } = await published.json() as { artifact: ArtifactVersion; workItem: WorkItem };
    const evidenceInput = { artifactVersionId: artifact.id, requirementVersion: work.acceptanceRequirementVersions[0], environment: 'manual:local-review', evaluatorVersion: 'review-checklist-v1', result: 'passed', summary: 'Independently reviewed the objective and artifact contents.' };
    expect((await request(`/api/work-items/${work.id}/evidence`, 'POST', evidenceInput)).status).toBe(403);
    expect((await request(`/api/work-items/${work.id}/decisions`, 'POST', { expectedRevision: workItem.revision, artifactVersionId: artifact.id, evidenceIds: [], outcome: 'accepted', reason: 'Missing verification' })).status).toBe(409);
    const verification = await request(`/api/work-items/${work.id}/evidence`, 'POST', evidenceInput, jordanCookie);
    expect(verification.status).toBe(201);
    const evidence = await verification.json() as { evidence: { id: string } };
    const replaced = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: work.id, expectedRevision: work.revision + 1, body: 'Candidate two supersedes the old evidence' });
    expect(replaced.status).toBe(201);
    expect((await request(`/api/work-items/${work.id}/decisions`, 'POST', { expectedRevision: 3, artifactVersionId: artifact.id, evidenceIds: [evidence.evidence.id], outcome: 'accepted', reason: 'Stale candidate' })).status).toBe(409);
    expect((await getEntity<WorkItem>(database, 'work', work.id))?.status).toBe('verifying');
  });

  it('completes only an exact candidate with independent evidence and a human decision', async () => {
    const work = await createWork('human-alex');
    const published = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: work.id, expectedRevision: work.revision, body: 'The deliverable to be independently reviewed' });
    const { artifact, workItem } = await published.json() as { artifact: ArtifactVersion; workItem: WorkItem };
    const evidenceResponse = await request(`/api/work-items/${work.id}/evidence`, 'POST', { artifactVersionId: artifact.id, requirementVersion: work.acceptanceRequirementVersions[0], environment: 'manual:local-review', evaluatorVersion: 'review-checklist-v1', result: 'passed', summary: 'Reviewed all requirements against this exact content digest.' }, jordanCookie);
    const { evidence } = await evidenceResponse.json() as { evidence: { id: string } };
    const accepted = await request(`/api/work-items/${work.id}/decisions`, 'POST', { expectedRevision: workItem.revision, artifactVersionId: artifact.id, evidenceIds: [evidence.id], outcome: 'accepted', reason: 'Accepted for this engagement.' });
    expect(accepted.status).toBe(201);
    expect((await accepted.json() as { workItem: WorkItem }).workItem).toMatchObject({ status: 'completed', customerAcceptance: 'accepted' });
  });

  it('fences a live execution before human handoff, including replayed checkpoints', async () => {
    const { run, work } = await startRun();
    const checkpointKey = randomUUID();
    const heartbeat = { fencingGeneration: run.fencingGeneration, status: 'running', summary: 'Current lease verified before preparing a draft.' };
    expect((await service(`/runs/${run.id}/checkpoint`, heartbeat, checkpointKey)).status).toBe(200);
    expect((await request(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, assigneeId: 'human-jordan', reason: 'A human takes over this task.' })).status).toBe(200);
    expect((await service(`/runs/${run.id}/checkpoint`, heartbeat, checkpointKey)).status).toBe(409);
    const staleOutput = await service(`/runs/${run.id}/checkpoint`, { fencingGeneration: run.fencingGeneration, status: 'verifying', summary: 'Too late', artifact: { body: 'Must never become the authorized artifact' } });
    expect(staleOutput.status).toBe(409);
    expect((await listEntities<ArtifactVersion>(database, 'artifact')).filter((artifact) => artifact.workItemId === work.id)).toHaveLength(0);
  });

  it('records unavailable provider execution as blocked without manufacturing an artifact', async () => {
    const { run, work } = await startRun(false);
    const checkpoint = await service(`/runs/${run.id}/checkpoint`, { fencingGeneration: run.fencingGeneration, status: 'blocked', summary: 'OPENAI_MODEL is not configured; no model call was made.' });
    expect(checkpoint.status).toBe(200);
    expect((await getEntity<WorkItem>(database, 'work', work.id))?.status).toBe('blocked');
    expect((await listEntities<ArtifactVersion>(database, 'artifact')).filter((artifact) => artifact.workItemId === work.id)).toHaveLength(0);
  });

  it('revalidates revoked membership for reads, command replays, and collaboration saves', async () => {
    const key = randomUUID();
    const body = { body: 'Jordan’s earlier authorized message.' };
    expect((await request('/api/channels/channel-general/messages', 'POST', body, jordanCookie, key)).status).toBe(201);
    expect((await request('/api/memberships/membership-jordan', 'DELETE', { expectedRevision: 1 })).status).toBe(200);
    expect((await request('/api/engagements/eng-northstar', 'GET', undefined, jordanCookie)).status).toBe(403);
    expect((await request('/api/channels/channel-general/messages', 'POST', body, jordanCookie, key)).status).toBe(403);
    expect((await service('/authorize', { sessionToken: jordanCookie.split('=')[1], documentId: 'document-brief', write: true })).status).toBe(403);
  });

  it('acknowledges a document update only after persistence and blocks stale manual overwrites', async () => {
    const initialized = await service('/documents/document-brief/state/initialize', { sessionToken: alexCookie.split('=')[1] });
    expect(initialized.status).toBe(200);
    const state = await initialized.json() as CanonicalDocumentState;
    const saved = await service('/documents/document-brief/state', { sessionToken: alexCookie.split('=')[1], updateBase64: replaceCanonicalContent(state, '<p>Durable collaborative state</p>') }, randomUUID(), 'PUT');
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ revision: 3, durableRevision: 3, durable: true, content: '<p>Durable collaborative state</p>' });
    expect(await getEntity(database, 'document', 'document-brief')).toMatchObject({ collaborationEnabled: true, updatedBy: { id: 'human-alex' } });
    expect((await database.query('SELECT * FROM document_updates WHERE document_id = $1', ['document-brief'])).length).toBe(2);
    expect((await request('/api/documents/document-brief', 'PUT', { expectedRevision: 3, content: 'Overwrite synchronized changes' })).status).toBe(409);
    expect((await request('/api/documents/document-brief/accept', 'POST', { expectedRevision: 3 })).status).toBe(200);
  });

  it('replays durable events in cursor order without admitting cross-client subscriptions', async () => {
    expect((await request('/api/events?engagementId=eng-cedar')).status).toBe(403);
    await createWork();
    const response = await app.request('/api/internal/events?after=0', { headers: { Authorization: `Bearer ${serviceToken}` } });
    const first = await response.json() as { events: Array<{ id: string; type: string }> };
    expect(first.events.some((event) => event.type === 'work.created')).toBe(true);
    const cursor = first.events.at(-1)!.id;
    const next = await app.request(`/api/internal/events?after=${cursor}`, { headers: { Authorization: `Bearer ${serviceToken}` } });
    expect(await next.json()).toEqual({ events: [] });
  });

  it('enforces private room visibility on derived work, artifacts, snapshots, SSE, and replayed commands', async () => {
    const secret = 'PRIVATE_DISCOVERY_SENTINEL';
    const key = randomUUID();
    const messageInput = { body: secret };
    expect((await request('/api/channels/channel-discovery/messages', 'POST', messageInput, jordanCookie, key)).status).toBe(201);
    const original = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
    await putEntity(database, 'membership', { ...original, revision: 2, channelIds: original.channelIds.filter((id) => id !== 'channel-discovery') });
    const room = (await getEntity<Channel>(database, 'channel', 'channel-discovery'))!;
    await putEntity(database, 'channel', { ...room, memberIds: room.memberIds.filter((id) => id !== 'human-jordan') });
    const candidate = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: 'work-discovery', expectedRevision: 1, body: secret });
    expect(candidate.status).toBe(201);
    const { artifact } = await candidate.json() as { artifact: ArtifactVersion };
    expect(artifact.audience).not.toContain('human-jordan');
    expect((await request('/api/work-items/work-discovery', 'PATCH', { expectedRevision: 2, status: 'blocked' }, jordanCookie)).status).toBe(403);
    expect((await request('/api/channels/channel-discovery/messages', 'POST', messageInput, jordanCookie, key)).status).toBe(403);
    expect((await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Cannot assign restricted source', sourceMessageId: 'message-brief', sourceMessageRevision: 1, assigneeId: 'human-jordan' })).status).toBe(403);
    const snapshot = await request('/api/engagements/eng-northstar', 'GET', undefined, jordanCookie);
    expect(snapshot.status).toBe(200);
    expect(await snapshot.text()).not.toContain(secret);
    await request('/api/channels/channel-general/messages', 'POST', { body: 'Public stream marker' });
    const stream = await request('/api/events?engagementId=eng-northstar', 'GET', undefined, jordanCookie);
    const reader = stream.body!.getReader();
    const chunk = await reader.read();
    const text = new TextDecoder().decode(chunk.value);
    expect(text).not.toContain(secret);
    expect(text).toContain('Public stream marker');
    await reader.cancel();
  });

  it('rejects expired lease dispatch replays and reconciles dead runners to a fenced blocker', async () => {
    const { run, work } = await startRun();
    const key = randomUUID();
    const input = { fencingGeneration: run.fencingGeneration, status: 'running', summary: 'Lease check before model invocation.' };
    expect((await service(`/runs/${run.id}/checkpoint`, input, key)).status).toBe(200);
    await database.query("UPDATE entities SET body = jsonb_set(body, '{leaseExpiresAt}', to_jsonb($2::text)) WHERE kind = 'run' AND id = $1", [run.id, new Date(Date.now() - 1000).toISOString()]);
    expect((await service(`/runs/${run.id}/checkpoint`, input, key)).status).toBe(409);
    const recovered = await service('/reconcile-runs', {});
    expect(await recovered.json()).toEqual({ reconciled: [run.id] });
    expect((await getEntity<WorkItem>(database, 'work', work.id))?.status).toBe('blocked');
    expect((await service(`/runs/${run.id}/checkpoint`, { ...input, status: 'verifying', artifact: { body: 'A stale worker must not publish this' } })).status).toBe(409);
    expect((await service('/reconcile-runs', {})).status).toBe(200);
  });
});

it('survives closing and reopening the persistent local database with sessions and work intact', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-persistence-'));
  let db = await createDatabase({ directory });
  try {
    app = await createApp({ database: db, sessionTokens: tokens, webOrigin: origin });
    const cookie = await signIn();
    const created = await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Survives a full API restart' }, cookie);
    const work = (await created.json() as { workItem: WorkItem }).workItem;
    await db.close();
    db = await createDatabase({ directory });
    app = await createApp({ database: db, sessionTokens: tokens, webOrigin: origin });
    const restored = await request('/api/engagements/eng-northstar', 'GET', undefined, cookie);
    expect(restored.status).toBe(200);
    expect((await restored.json() as { workItems: WorkItem[] }).workItems.some((item) => item.id === work.id)).toBe(true);
  } finally { await db.close(); await rm(directory, { recursive: true, force: true }); }
}, 30_000);

it('publishes immutable filesystem artifacts with authorized, digest-checked API retrieval', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-artifact-api-'));
  const db = await createDatabase();
  try {
    const store = createFileBlobStore(directory);
    app = await createApp({ database: db, sessionTokens: tokens, webOrigin: origin, artifactStore: store });
    const cookie = await signIn();
    const published = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: 'work-discovery', expectedRevision: 1, body: 'An immutable stored deliverable.' }, cookie);
    expect(published.status).toBe(201);
    const { artifact } = await published.json() as { artifact: ArtifactVersion };
    expect(artifact.bodyRef).toBeTruthy();
    expect(await store.get(artifact.scope, artifact.bodyRef!)).toBe(artifact.body);
    const downloaded = await request(`/api/artifacts/${artifact.id}`, 'GET', undefined, cookie);
    expect(await downloaded.json()).toEqual({ artifact });
    const otherClient = await signIn('morgan-test-token-123456');
    expect((await request(`/api/artifacts/${artifact.id}`, 'GET', undefined, otherClient)).status).toBe(403);
    expect((await getEntity<ArtifactVersion>(db, 'artifact', artifact.id))?.bodyRef).toBe(artifact.bodyRef);
  } finally { await db.close(); await rm(directory, { recursive: true, force: true }); }
}, 30_000);

it('does not acknowledge an artifact or publish an outbox event when blob storage fails', async () => {
  const db = await createDatabase();
  try {
    app = await createApp({ database: db, sessionTokens: tokens, webOrigin: origin, artifactStore: {
      async put() { throw new Error('Injected storage failure'); },
      async get() { throw new Error('Injected storage failure'); },
    } });
    const cookie = await signIn();
    const response = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: 'work-discovery', expectedRevision: 1, body: 'Must not be acknowledged on failed storage.' }, cookie);
    expect(response.status).toBe(500);
    expect((await listEntities(db, 'artifact')).length).toBe(0);
    expect((await db.query('SELECT * FROM outbox')).length).toBe(0);
    expect((await getEntity<WorkItem>(db, 'work', 'work-discovery'))?.revision).toBe(1);
  } finally { await db.close(); }
}, 30_000);
