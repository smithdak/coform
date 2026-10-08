import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { disciplineMediaType, disciplineTemplate, type ArtifactVersion, type Channel, type ContextBundle, type DisciplineCitation, type DisciplineCitationSource, type DocumentRun as Run, type SharedDocument, type WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';

const origin = 'http://localhost:5173', serviceToken = 'isolated-citation-service', schema = `coform_citations_${randomUUID().replaceAll('-', '')}`;
const hash = (body: string) => createHash('sha256').update(body).digest('hex');
let database: Database, app: Awaited<ReturnType<typeof createApp>>, owner: string, reviewer: string;
async function request(path: string, method = 'GET', body?: unknown, cookie = owner) { return app.request(path, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
async function json<T>(pending: Promise<Response> | Response, status = 200) { const response = await pending, body: unknown = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T; }
function report(citation: DisciplineCitation) { const result = disciplineTemplate('architecture@1', 'Cited architecture'); for (const section of result.sections) section.claims = [{ kind: 'observation', text: 'Review this exact source before accepting the observation.', citations: [{ kind: citation.kind, id: citation.id, revision: citation.revision, digest: citation.digest }] }]; return JSON.stringify(result); }
const path = (artifact: ArtifactVersion) => `/api/artifacts/${artifact.id}/citations/0/0/0?digest=${artifact.digest}`;
async function human() {
  const work = (await json<{ workItem: WorkItem }>(request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Cited human deliverable', documentProfile: 'architecture@1' }), 201)).workItem;
  const selected = await selectAcceptedRequirement(request, work);
  const source = (await getEntity<ArtifactVersion>(database, 'artifact', selected.sourceArtifactId))!;
  const { artifact } = await json<{ artifact: ArtifactVersion }>(request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, body: report({ kind: 'artifact', id: source.id, revision: source.sourceRevision, digest: source.digest }), mediaType: disciplineMediaType }), 201);
  return { source, artifact };
}
async function message() {
  const work = (await json<{ workItem: WorkItem }>(request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Cited conversation', documentProfile: 'architecture@1', assigneeId: 'agent-analyst', sourceMessageId: 'message-brief', sourceMessageRevision: 1 }), 201)).workItem;
  const selected = await selectAcceptedRequirement(request, work);
  const { budget } = await json<{ budget: { revision: number; runtimeLimitSeconds: number; generationLimit: number; concurrencyLimit: number } }>(request('/api/engagements/eng-northstar/budget'));
  await json(request('/api/engagements/eng-northstar/budget/policy', 'PUT', { expectedRevision: budget.revision, limitMinor: 100, runtimeLimitSeconds: budget.runtimeLimitSeconds, generationLimit: budget.generationLimit, concurrencyLimit: budget.concurrencyLimit }));
  const ready = await json<{ workItem: WorkItem }>(request(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: selected.workItem.revision, status: 'ready' }));
  const internal = (endpoint: string, body?: unknown) => app.request(`/api/internal${endpoint}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const { run } = await json<{ run: Run }>(internal('/runs', { workItemId: work.id, expectedRevision: ready.workItem.revision }), 201);
  const { bundle } = await json<{ bundle: ContextBundle }>(internal(`/runs/${run.id}`));
  const source = bundle.sources.find(value => value.kind === 'message')!;
  await json(internal(`/runs/${run.id}/dispatch`, { workerId: 'citation-protocol-worker', fencingGeneration: run.fencingGeneration }));
  const { artifact } = await json<{ artifact: ArtifactVersion }>(internal(`/runs/${run.id}/checkpoint`, { workerId: 'citation-protocol-worker', fencingGeneration: run.fencingGeneration, status: 'verifying', summary: 'Injected checkpoint; no model invocation.', artifact: { body: report(source), mediaType: disciplineMediaType } }));
  return { source, artifact };
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken, providersConfigured: true, executionLimits: { providerReservationMinor: 10 }, sessionTokens: { 'citation-fixture-owner': 'human-alex', 'citation-fixture-reviewer': 'human-jordan' } });
  for (const name of ['owner', 'reviewer']) { const response = await request('/api/auth/session', 'POST', { token: `citation-fixture-${name}` }, ''); expect(response.status).toBe(200); const cookie = response.headers.get('set-cookie')!.split(';')[0]!; if (name === 'owner') owner = cookie; else reviewer = cookie; }
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('reads the exact cited artifact after its live document changes and refuses different parent/ordinal identities', async () => {
  const { source, artifact } = await human();
  const document = (await getEntity<SharedDocument>(database, 'document', source.documentId!))!;
  await json(request(`/api/documents/${document.id}`, 'PUT', { expectedRevision: document.revision, content: '<p>Later document bytes must not replace the citation.</p>' }));
  const response = await request(path(artifact), 'GET', undefined, reviewer); expect(response.headers.get('cache-control')).toBe('private, no-store');
  const result = await json<DisciplineCitationSource>(Promise.resolve(response)); expect(result.body).toBe(source.body); expect(result.citation).toEqual({ kind: 'artifact', id: source.id, revision: source.sourceRevision, digest: source.digest });
  expect(result.parentArtifactDigest).toBe(artifact.digest);
  expect((await request(path(artifact).replace(artifact.digest, 'f'.repeat(64)))).status).toBe(409);
  expect((await request(path(artifact).replace('/0/0/0?', '/0/0/1?'))).status).toBe(404);
  expect((await request(path(artifact).replace('/0/0/0?', '/0/0/999?'))).status).toBe(400);
});
test('current source audience revocation denies a previously readable citation and its parent', async () => {
  const { source, artifact } = await human(); await json(request(path(artifact), 'GET', undefined, reviewer));
  await putEntity(database, 'artifact', { ...source, audience: source.audience.filter(id => id !== 'human-jordan') });
  for (const endpoint of [path(artifact), `/api/artifacts/${artifact.id}`]) { const response = await request(endpoint, 'GET', undefined, reviewer); expect(response.status).toBe(403); expect(await response.text()).not.toContain(source.body); }
});
test('refuses substituted citation provenance or corrupted immutable source bytes', async () => {
  const { source, artifact } = await human();
  const forged = report({ kind: 'artifact', id: source.id, revision: source.sourceRevision + 1, digest: source.digest });
  const substituted = { ...artifact, body: forged, digest: hash(forged) }; await putEntity(database, 'artifact', substituted);
  expect((await request(path(substituted))).status).toBe(503);
  await putEntity(database, 'artifact', artifact); await putEntity(database, 'artifact', { ...source, body: 'Substituted bytes' });
  expect((await request(path(artifact))).status).toBe(503);
});
test('opens the historical message revision after edits, then denies current channel revocation', async () => {
  const { source, artifact } = await message();
  await json(request(`/api/messages/${source.id}`, 'PUT', { expectedRevision: source.revision, body: 'Later conversation amendment must not replace the captured revision.' }));
  const result = await json<DisciplineCitationSource>(request(path(artifact), 'GET', undefined, reviewer)); expect(result.body).toBe(source.body); expect(result.citation.revision).toBe(1); expect(result.label).toBe('Message in discovery');
  const room = (await getEntity<Channel>(database, 'channel', source.channelId!))!;
  await putEntity(database, 'channel', { ...room, memberIds: room.memberIds.filter(id => id !== 'human-jordan') });
  const denied = await request(path(artifact), 'GET', undefined, reviewer); expect(denied.status).toBe(403); expect(await denied.text()).not.toContain(source.body);
});
test('refuses historical message bytes or identity that disagree with the captured context', async () => {
  const { source, artifact } = await message();
  const historical = (await getEntity<{ id: string; scope: ArtifactVersion['scope']; body: string; messageId: string }>(database, 'message-revision', `${source.id}:${source.revision}`))!;
  for (const changed of [{ ...historical, body: 'Corrupted history' }, { ...historical, messageId: 'another-message' }]) { await putEntity(database, 'message-revision', changed); expect((await request(path(artifact))).status).toBe(503); }
});
test('rechecks the uncached browser session after source reads', async () => {
  const { artifact } = await human(); let sessionReads = 0;
  const instrumented: Database = { ...database, transaction: action => database.transaction(sql => {
    const observed: SqlConnection = { ...sql, query: async <T extends Record<string, unknown>>(statement: string, parameters?: unknown[]) => {
      if (statement.startsWith('SELECT actor_id FROM sessions') && ++sessionReads === 2) return [] as T[];
      return sql.query<T>(statement, parameters);
    } };
    return action(observed);
  }) };
  app = await createApp({ database: instrumented, seedSample: false, webOrigin: origin, sessionTokens: {} });
  expect((await request(path(artifact))).status).toBe(401); expect(sessionReads).toBe(2);
});
