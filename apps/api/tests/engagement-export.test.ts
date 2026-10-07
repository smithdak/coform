import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { EngagementExportPayloadSchema, EngagementExportSchema, type ArtifactVersion, type Membership, type MessageRevision, type WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';
import { githubFixture, sourceBinding, sourceCommit } from './fixtures/github-source.js';

const origin = 'http://localhost:5173', schema = `coform_export_${randomUUID().replaceAll('-', '')}`;
let database: Database, app: Awaited<ReturnType<typeof createApp>>, owner: string, member: string;
let afterSnapshot: (() => Promise<void>) | undefined, remoteStatus = 200;
async function request(path: string, method = 'GET', body?: unknown, cookie = owner) { return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
async function json<T>(response: Response, status = 200): Promise<T> { const value: unknown = await response.json(); expect(response.status, JSON.stringify(value)).toBe(status); return value as T; }
async function exported(cookie = owner) { return EngagementExportSchema.parse(await json(await request('/api/engagements/eng-northstar/export', 'GET', undefined, cookie))); }
const commands = (path: string, method: string, body: unknown) => request(path, method, body);
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  afterSnapshot = undefined; remoteStatus = 200;
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  const observable: Database = { kind: database.kind, close: () => database.close(), query: (statement, parameters) => database.query(statement, parameters), async transaction(action) {
    let exporting = false;
    const result = await database.transaction(sql => action({ query: (statement, parameters) => { if (statement.startsWith('SELECT octet_length(body::text) AS bytes')) exporting = true; return sql.query(statement, parameters); } }));
    if (exporting && afterSnapshot) { const change = afterSnapshot; afterSnapshot = undefined; await change(); }
    return result;
  } };
  const fixture = githubFixture();
  app = await createApp({ database: observable, webOrigin: origin, sessionTokens: { 'export-owner-token': 'human-alex', 'export-member-token': 'human-jordan' }, githubSources: { bindings: [sourceBinding] }, githubCredentials: () => 'synthetic-private-export-source-token', githubFetch: (url, options) => remoteStatus === 200 ? fixture.fetch(url, options) : Promise.resolve(new Response('{}', { status: remoteStatus, headers: { 'Content-Type': 'application/json' } })) });
  for (const who of ['owner', 'member']) { const response = await request('/api/auth/session', 'POST', { token: `export-${who}-token` }, ''); expect(response.status).toBe(200); const cookie = response.headers.get('set-cookie')!.split(';')[0]!; if (who === 'owner') owner = cookie; else member = cookie; }
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('exports readable shared bytes with exact digest and preserves the source without private runtime or authentication state', async () => {
  const scope = (await getEntity<WorkItem>(database, 'work', 'work-homepage'))?.scope ?? (await json<{ scope: WorkItem['scope'] }>(await request('/api/engagements/eng-northstar'))).scope;
  for (const kind of ['harness-session', 'harness-run', 'grant', 'context-bundle']) await putEntity(database, kind, { id: `PRIVATE-${kind}`, scope, secret: 'PRIVATE_RUNTIME_SECRET' });
  const before = await database.query('SELECT kind,id,body FROM entities ORDER BY kind,id');
  const response = await request('/api/engagements/eng-northstar/export'); expect(response.headers.get('content-disposition')).toBe('attachment; filename="coform-engagement.json"'); expect(response.headers.get('cache-control')).toBe('no-store');
  const value = EngagementExportSchema.parse(await json(response)); const { digest, ...payload } = value;
  expect(createHash('sha256').update(JSON.stringify(EngagementExportPayloadSchema.parse(payload))).digest('hex')).toBe(digest);
  expect(value.records.some(record => record.kind === 'message')).toBe(true); expect(value.records.some(record => record.kind === 'work')).toBe(true);
  expect(JSON.stringify(value)).not.toContain('PRIVATE_RUNTIME_SECRET'); expect(JSON.stringify(value)).not.toContain('bodyRef'); expect(JSON.stringify(value)).not.toContain('memberIds');
  expect(await database.query('SELECT kind,id,body FROM entities ORDER BY kind,id')).toEqual(before);
});

test('preserves message edit history and exact requirement/artifact/human decision provenance', async () => {
  const room = (await json<{ channels: { id: string }[] }>(await request('/api/engagements/eng-northstar'))).channels[0]!;
  const { message } = await json<{ message: MessageRevision }>(await request(`/api/channels/${room.id}/messages`, 'POST', { body: 'Original shared statement.' }), 201);
  await json(await request(`/api/messages/${message.id}`, 'PUT', { expectedRevision: 1, body: 'Corrected shared statement.' }));
  const { workItem } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Portable reviewed result', assigneeId: 'agent-analyst' }), 201);
  const selected = await selectAcceptedRequirement(commands, workItem);
  const publication = await json<{ artifact: ArtifactVersion; workItem: WorkItem }>(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, body: 'A durable shared outcome.' }), 201);
  await json(await request(`/api/work-items/${publication.workItem.id}/decisions`, 'POST', { expectedRevision: publication.workItem.revision, artifactVersionId: publication.artifact.id, evidenceIds: [], outcome: 'rejected', reason: 'Preserve this explicit human review for rework.' }), 201);
  const value = await exported();
  expect(value.records.flatMap(record => record.kind === 'message-revision' && record.value.messageId === message.id ? [record.value.body] : [])).toEqual(['Original shared statement.', 'Corrected shared statement.']);
  expect(value.records).toContainEqual({ kind: 'artifact', value: publication.artifact });
  expect(value.records.some(record => record.kind === 'decision' && record.value.artifactDigest === publication.artifact.digest && record.value.outcome === 'rejected')).toBe(true);
  expect(value.records.some(record => record.kind === 'requirement-version' && record.value.id === selected.version.id)).toBe(true);
});

test('channel removal and original source revocation omit inaccessible content without revealing private record counts', async () => {
  const { workItem } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Original private source', assigneeId: 'agent-analyst' }), 201);
  const selected = await selectAcceptedRequirement(commands, workItem);
  const publication = await json<{ artifact: ArtifactVersion; workItem: WorkItem }>(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, body: 'PRIVATE_ORIGINAL_PUBLICATION' }), 201);
  await selectAcceptedRequirement(commands, publication.workItem);
  expect(JSON.stringify(await exported(member))).toContain('PRIVATE_ORIGINAL_PUBLICATION');
  const source = (await getEntity<ArtifactVersion>(database, 'artifact', selected.sourceArtifactId))!; await putEntity(database, 'artifact', { ...source, audience: source.audience.filter(id => id !== 'human-jordan') });
  const value = await exported(member); expect(JSON.stringify(value)).not.toContain('PRIVATE_ORIGINAL_PUBLICATION'); expect(value).not.toHaveProperty('omitted');
  const membership = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!; await putEntity(database, 'membership', { ...membership, channelIds: [] });
  const removed = await exported(member); expect(removed.records.some(record => ['message', 'message-revision', 'channel'].includes(record.kind))).toBe(false);
});

test('guests, revoked membership and expired sessions cannot obtain a readable export', async () => {
  const membership = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
  await putEntity(database, 'membership', { ...membership, role: 'guest' }); expect((await request('/api/engagements/eng-northstar/export', 'GET', undefined, member)).status).toBe(403);
  await putEntity(database, 'membership', { ...membership, revokedAt: new Date().toISOString() }); expect((await request('/api/engagements/eng-northstar/export', 'GET', undefined, member)).status).toBe(403);
  await database.query('DELETE FROM sessions'); expect((await request('/api/engagements/eng-northstar/export')).status).toBe(401);
});

test('corrupt immutable artifact content refuses the entire export instead of silently dropping it', async () => {
  const { workItem } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Integrity checked shared export' }), 201);
  const selected = await selectAcceptedRequirement(commands, workItem);
  const artifact = (await getEntity<ArtifactVersion>(database, 'artifact', selected.sourceArtifactId))!; await putEntity(database, 'artifact', { ...artifact, body: 'CORRUPTED_PRIVATE_BYTES' });
  const response = await request('/api/engagements/eng-northstar/export'); expect(response.status).toBe(503); expect(await response.text()).not.toContain('CORRUPTED_PRIVATE_BYTES');
});

test('channel access changed after initial snapshot prevents any earlier message bytes from being downloaded', async () => {
  const permission = (await getEntity<Membership>(database, 'membership', 'membership-jordan'))!;
  afterSnapshot = () => putEntity(database, 'membership', { ...permission, channelIds: [] });
  const response = await request('/api/engagements/eng-northstar/export', 'GET', undefined, member);
  expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: { code: 'EXPORT_CHANGED' } }); expect(response.headers.get('content-disposition')).toBeNull();
});

test('new remote GitHub authorization after initial snapshot prevents a revoked source and its derived publication from downloading', async () => {
  const imported = await json<{ artifact: ArtifactVersion }>(await request('/api/engagements/eng-northstar/sources/github', 'POST', { bindingId: sourceBinding.id, commit: sourceCommit, path: 'docs/requirements.md' }), 201);
  const body = 'DERIVED_PRIVATE_SOURCE_CONTENT';
  await putEntity(database, 'artifact', { ...imported.artifact, id: randomUUID(), sourceImportId: undefined, sourceLabel: undefined, body, digest: createHash('sha256').update(body).digest('hex'), publicationSources: [{ artifactVersionId: imported.artifact.id, revision: imported.artifact.sourceRevision, digest: imported.artifact.digest }] });
  afterSnapshot = async () => { remoteStatus = 403; };
  const response = await request('/api/engagements/eng-northstar/export');
  expect(response.status).toBe(503); const result = await response.text(); expect(result).toContain('EXPORT_CHANGED'); expect(result).not.toContain(body); expect(response.headers.get('content-disposition')).toBeNull();
});

test('retained exact source graph changes during snapshot cause retry instead of substituting a newly authorized task', async () => {
  const { workItem } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Original exported source graph' }), 201);
  const selected = await selectAcceptedRequirement(commands, workItem);
  afterSnapshot = async () => { await selectAcceptedRequirement(commands, selected.workItem); };
  const response = await request('/api/engagements/eng-northstar/export'); expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: { code: 'EXPORT_CHANGED' } });
});

test('bounded inspection refuses oversized scoped record sets without returning a partial export or hidden count', async () => {
  await database.query("INSERT INTO entities(kind,id,client_id,engagement_id,revision,body) SELECT 'message','bounded-'||n,'client-northstar','eng-northstar',1,jsonb_build_object('id','bounded-'||n) FROM generate_series(1,3001) n");
  const response = await request('/api/engagements/eng-northstar/export'); expect(response.status).toBe(503); const value = await response.text(); expect(value).toContain('EXPORT_LIMIT'); expect(value).not.toContain('3001'); expect(value).not.toContain('bounded-'); expect(response.headers.get('content-disposition')).toBeNull();
});
