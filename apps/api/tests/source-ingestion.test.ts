import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { type ArtifactVersion, type ContextBundle, type GitHubSourceBinding, type Membership, type SourceImport, type WorkItem } from '@coform/contracts';
import { appendEvent, createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { materializeContext } from '../src/context.js';
import { githubFixture, json as remoteJson, sourceBinding, sourceBody, sourceCommit } from './fixtures/github-source.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';

const schema = `sources_${randomUUID().replaceAll('-', '')}`;
const origin = 'http://localhost:5173'; const token = 'synthetic-private-github-token-no-account';
const scope = sourceBinding.scope; const endpoint = `/engagements/${scope.engagementId}/sources`;
const input = { bindingId: sourceBinding.id, commit: sourceCommit, path: 'docs/requirements.md' };
const hash = (body: string) => createHash('sha256').update(body).digest('hex');
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let cookie: string; let fixture: ReturnType<typeof githubFixture>;
let binding: GitHubSourceBinding; let externalStatus: number; let credential: string | undefined;
async function login(person = 'alex') {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: `sources-${person}-test-token` }) });
  expect(response.status).toBe(200); cookie = response.headers.get('set-cookie')!.split(';')[0]!;
}
const request = (path: string, body?: unknown, key = randomUUID()) => app.request(`/api${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function json<T>(response: Response, status = 200): Promise<T> { const value = await response.json(); expect(response.status, JSON.stringify(value)).toBe(status); return value as T; }
type Result = { source: SourceImport; artifact: ArtifactVersion };
async function create() { app = await createApp({ database, webOrigin: origin, serviceToken: 'source-context-protocol-service', sessionTokens: { 'sources-alex-test-token': 'human-alex', 'sources-jordan-test-token': 'human-jordan', 'sources-morgan-test-token': 'human-morgan' }, githubSources: { bindings: [binding] }, githubCredentials: reference => reference === binding.credentialEnv ? credential : undefined, githubFetch: async (url, options) => externalStatus === 200 ? fixture.fetch(url, options) : remoteJson({}, externalStatus) }); }
async function imported(key = randomUUID()) { return json<Result>(await request(`${endpoint}/github`, input, key), 201); }
async function derived(source: Result) {
  const body = 'Derived private result'; const id = randomUUID();
  const context = materializeContext({ id: randomUUID(), scope, runId: 'source-protocol-run', workItemId: 'source-protocol-work', workRevision: 1, actor: { id: 'human-alex', kind: 'human' }, issuedBy: { id: 'human-alex', kind: 'human' }, objective: 'Explicit source-DAG authorization fixture', sources: [{ kind: 'artifact', id: source.artifact.id, revision: 1, digest: source.artifact.digest, body: source.artifact.body, mediaType: 'text/markdown' }], createdAt: new Date().toISOString() });
  await putEntity(database, 'context-bundle', context, true);
  await putEntity(database, 'artifact', { id, scope, revision: 1, sourceRevision: 1, digest: hash(body), body, mediaType: 'text/markdown', contextBundleId: context.id, audience: source.artifact.audience, createdBy: { id: 'human-alex', kind: 'human' }, createdAt: new Date().toISOString(), durable: true } satisfies ArtifactVersion, true);
  return id;
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  fixture = githubFixture(); binding = structuredClone(sourceBinding); externalStatus = 200; credential = token;
  await create(); await login();
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('imports immutable Markdown with exact repository/commit/blob identity and deduplicates concurrent imports and command replay', async () => {
  const key = randomUUID(); const [result, concurrent] = await Promise.all([imported(key), imported()]); expect(concurrent).toEqual(result);
  expect(result.artifact).toMatchObject({ body: sourceBody, digest: hash(sourceBody), mediaType: 'text/markdown', sourceImportId: result.source.id, attributionComplete: false });
  expect(result.source).toMatchObject({ repositoryId: binding.repositoryId, owner: binding.owner, repository: binding.repository, commit: sourceCommit, path: input.path, artifactVersionId: result.artifact.id, importedBy: { id: 'human-alex', kind: 'human' } });
  expect(await imported(key)).toEqual(result);
  const competing = await Promise.all([imported(), imported()]); expect(competing.every(value => value.artifact.id === result.artifact.id)).toBe(true);
  expect(await listEntities(database, 'source-import')).toHaveLength(1); expect(await listEntities(database, 'artifact')).toHaveLength(1);
  expect(await listEntities(database, 'requirement-acceptance')).toHaveLength(0); expect(await listEntities(database, 'run')).toHaveLength(0);
  expect(JSON.stringify(result)).not.toContain(token); expect(JSON.stringify(result)).not.toContain('credentialEnv');
});
test('retrieves searchable reference material only after current scope and audience checks', async () => {
  const result = await imported();
  expect(await json(await request(`/sources/${result.source.id}`))).toEqual(result);
  const search = await json<{ matches: Array<{ excerpt: string; artifactVersionId: string }> }>(await request(`${endpoint}/search?q=private%20project`));
  expect(search.matches).toHaveLength(1); expect(search.matches[0]).toMatchObject({ artifactVersionId: result.artifact.id }); expect(search.matches[0]!.excerpt).toContain('private project access');
  binding = { ...binding, audience: ['human-alex'] }; await create(); await login('jordan');
  const calls = fixture.requests.length;
  expect((await request(`/sources/${result.source.id}`)).status).toBe(403); expect((await request(`/artifacts/${result.artifact.id}`)).status).toBe(403);
  expect(await json(await request(`${endpoint}/search?q=private`))).toMatchObject({ matches: [] }); expect(fixture.requests).toHaveLength(calls);
  expect(await json(await request(endpoint))).toMatchObject({ bindings: [], sources: [] });
});
test('denies browser-supplied authority, branch names, unallowlisted paths and cross-scope bindings before reading GitHub', async () => {
  for (const injection of [{ credentialEnv: 'COFORM_GITHUB_TOKEN_OTHER' }, { token }, { owner: 'another' }, { audience: ['human-jordan'] }, { sourceImportId: 'chosen' }, { url: 'https://unapproved.example' }, { scope }]) expect((await request(`${endpoint}/github`, { ...input, ...injection })).status).toBe(400);
  expect((await request(`${endpoint}/github`, { ...input, commit: 'main' })).status).toBe(400);
  expect((await request(`${endpoint}/github`, { ...input, path: 'docs/hidden.md' })).status).toBe(403);
  binding = { ...binding, scope: { ...scope, clientId: 'other-client' } }; await create();
  expect([403, 409]).toContain((await request(`${endpoint}/github`, input)).status);
  expect(fixture.requests).toHaveLength(0); expect(await listEntities(database, 'source-import')).toHaveLength(0);
});
test('source revocation closes direct and derived reads, search and cached import replay without deleting history', async () => {
  const key = randomUUID(); const result = await imported(key); const outputId = await derived(result);
  expect((await request(`/artifacts/${outputId}`)).status).toBe(200);
  await json(await request(`/sources/${result.source.id}/revoke`, { reason: 'Source permission withdrawn' }));
  for (const id of [result.artifact.id, outputId]) expect((await request(`/artifacts/${id}`)).status).toBe(403);
  expect((await request(`${endpoint}/github`, input, key)).status).toBe(403);
  expect((await request(`${endpoint}/github`, input)).status).toBe(403);
  expect(await json(await request(`${endpoint}/search?q=private`))).toMatchObject({ matches: [] });
  expect((await getEntity<ArtifactVersion>(database, 'artifact', result.artifact.id))?.body).toBe(sourceBody);
  expect(await listEntities(database, 'source-import')).toHaveLength(1);
});
test('only a current human administrator can revoke and replaying a revocation cannot restore administrator access', async () => {
  const result = await imported(); await login('jordan');
  // This seed member is intentionally demoted for this protocol test.
  const permission = (await listEntities<Membership>(database, 'membership', scope.engagementId)).find(value => value.actorId === 'human-jordan')!;
  await putEntity(database, 'membership', { ...permission, role: 'member' });
  expect((await request(`/sources/${result.source.id}/revoke`, { reason: 'Unauthorized' })).status).toBe(403);
  await login(); const key = randomUUID(); await json(await request(`/source-bindings/${binding.id}/revoke`, { reason: 'Repository access revoked' }, key));
  const owner = (await listEntities<Membership>(database, 'membership', scope.engagementId)).find(value => value.actorId === 'human-alex')!;
  await putEntity(database, 'membership', { ...owner, role: 'member' });
  expect((await request(`/source-bindings/${binding.id}/revoke`, { reason: 'Repository access revoked' }, key)).status).toBe(403);
  expect((await request(`/artifacts/${result.artifact.id}`)).status).toBe(403);
});
test('rechecks live repository account access on each read and denies dependent output when credentials expire', async () => {
  const result = await imported(); const outputId = await derived(result);
  const before = fixture.requests.length; expect((await request(`/artifacts/${outputId}`)).status).toBe(200); expect(fixture.requests.length).toBe(before + 2);
  externalStatus = 401;
  expect((await request(`/artifacts/${result.artifact.id}`)).status).toBe(403); expect((await request(`/artifacts/${outputId}`)).status).toBe(403);
  expect(await json(await request(`${endpoint}/search?q=private`))).toMatchObject({ matches: [] });
  externalStatus = 200; credential = undefined;
  expect((await request(`/artifacts/${result.artifact.id}`)).status).toBe(503);
});
test('temporary GitHub outage denies retrieval without creating permanent revocation and recovers on the next request', async () => {
  const result = await imported(); externalStatus = 503;
  expect((await request(`/sources/${result.source.id}`)).status).toBe(503);
  expect(await json(await request(`${endpoint}/search?q=private`))).toMatchObject({ matches: [] });
  expect(await listEntities(database, 'source-revocation')).toHaveLength(0);
  expect(await listEntities(database, 'source-binding-revocation')).toHaveLength(0);
  externalStatus = 200; expect((await request(`/sources/${result.source.id}`)).status).toBe(200);
});
test('revocation or membership changes during a fetch prevent publication after remote I/O completes', async () => {
  const original = fixture.fetch;
  fixture.fetch = async (url, options) => {
    const response = await original(url, options);
    if (String(url).includes('/git/blobs/')) {
      const permission = (await listEntities<Membership>(database, 'membership', scope.engagementId)).find(value => value.actorId === 'human-alex')!;
      await putEntity(database, 'membership', { ...permission, revokedAt: new Date().toISOString() });
    }
    return response;
  };
  expect((await request(`${endpoint}/github`, input)).status).toBe(403);
  expect(await listEntities(database, 'source-import')).toHaveLength(0); expect(await listEntities(database, 'artifact')).toHaveLength(0);
});
test('operator binding revision changes retain immutable history and require a distinct explicit import', async () => {
  const first = await imported(); binding = { ...binding, revision: 2 }; await create();
  expect((await request(`/artifacts/${first.artifact.id}`)).status).toBe(403);
  const second = await imported(); expect(second.source.id).not.toBe(first.source.id); expect(second.artifact.body).toBe(sourceBody);
  expect((await getEntity<SourceImport>(database, 'source-import', first.source.id))?.bindingRevision).toBe(1);
  expect(await listEntities(database, 'source-import')).toHaveLength(2);
});

test.each(['commit-suffix', 'record-id', 'blob', 'byte-length', 'tree'] as const)('fails closed when retained provenance has a corrupted %s', async corruption => {
  const result = await imported(); const changed = { ...result.source };
  if (corruption === 'commit-suffix') changed.commit = `${sourceCommit.slice(0, -1)}b`;
  if (corruption === 'record-id') changed.id = 'changed-source-id';
  if (corruption === 'blob') changed.blob = 'e'.repeat(40);
  if (corruption === 'byte-length') changed.byteLength += 1;
  if (corruption === 'tree') changed.tree = 'f'.repeat(40);
  await database.query("UPDATE entities SET body=$1::jsonb WHERE kind='source-import' AND id=$2", [JSON.stringify(changed), result.source.id]);
  expect((await request(`/artifacts/${result.artifact.id}`)).status).toBe(403);
});
test('fresh final publication authorization rolls back an import when GitHub access disappears after the earlier check', async () => {
  const original = fixture.fetch; let repositoryChecks = 0;
  fixture.fetch = async (url, options) => {
    if (!String(url).includes('/git/') && ++repositoryChecks === 3) return remoteJson({}, 403);
    return original(url, options);
  };
  expect((await request(`${endpoint}/github`, input)).status).toBe(403);
  expect(repositoryChecks).toBe(3); expect(await listEntities(database, 'artifact')).toHaveLength(0); expect(await listEntities(database, 'source-import')).toHaveLength(0);
});
test('an open event stream rechecks GitHub access after an earlier authorized event', async () => {
  const source = await imported(); const artifactId = await derived(source);
  const watermark = (await database.query<{ cursor: string }>('SELECT COALESCE(max(sequence),0)::text AS cursor FROM outbox'))[0]!.cursor;
  await appendEvent(database, { type: 'artifact.updated', scope, aggregateId: artifactId, payload: { marker: 'FIRST_AUTHORIZED_SOURCE_EVENT' } });
  const response = await request(`/events?engagementId=${scope.engagementId}&cursor=${watermark}`);
  const reader = response.body!.getReader(); const decoder = new TextDecoder();
  try {
    const first = decoder.decode((await reader.read()).value); expect(first).toContain('FIRST_AUTHORIZED_SOURCE_EVENT');
    externalStatus = 403;
    await appendEvent(database, { type: 'artifact.updated', scope, aggregateId: artifactId, payload: { marker: 'SECOND_REVOKED_SOURCE_EVENT' } });
    const second = decoder.decode((await reader.read()).value); expect(second).toContain('event: change'); expect(second).not.toContain('SECOND_REVOKED_SOURCE_EVENT'); expect(second).not.toContain(artifactId);
  } finally { await reader.cancel(); }
});

test('selected imported reference enters the ordinary immutable execution context while business acceptance stays separate', async () => {
  binding = { ...binding, audience: (await listEntities<Membership>(database, 'membership', scope.engagementId)).filter(member => !member.revokedAt && member.role !== 'guest').map(member => member.actorId) }; await create();
  const source = await imported();
  const proposed = await json<{ workItem: WorkItem }>(await request(`/engagements/${scope.engagementId}/work-items`, { title: 'Use authorized GitHub reference', objective: 'Explain the imported reference against the accepted business condition.', assigneeId: 'agent-analyst', inputArtifactIds: [source.artifact.id] }), 201);
  const selected = await selectAcceptedRequirement((path, _method, body) => request(path.slice(4), body), proposed.workItem);
  const readyResponse = await app.request(`/api/work-items/${selected.workItem.id}`, { method: 'PATCH', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ expectedRevision: selected.workItem.revision, status: 'ready' }) });
  const ready = await json<{ workItem: WorkItem }>(readyResponse);
  const execution = await app.request('/api/internal/runs', { method: 'POST', headers: { Authorization: 'Bearer source-context-protocol-service', 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ workItemId: ready.workItem.id, expectedRevision: ready.workItem.revision }) });
  const started = await json<{ run: { contextBundleId: string } }>(execution, 201);
  const context = (await getEntity<ContextBundle>(database, 'context-bundle', started.run.contextBundleId))!;
  expect(context.sources).toContainEqual(expect.objectContaining({ kind: 'artifact', id: source.artifact.id, digest: source.artifact.digest, body: sourceBody }));
  expect((await getEntity<WorkItem>(database, 'work', proposed.workItem.id))?.customerAcceptance).toBe('pending');
  expect(await listEntities(database, 'source-import')).toHaveLength(1);
});
