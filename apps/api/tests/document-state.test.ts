import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { createDatabase, getEntity, putEntity, type Database } from '@coform/persistence';
import { decodeCanonical, initializeCanonical, validateCanonical, type CanonicalState } from '@coform/document-sync/canonical';
import type { ArtifactVersion, SharedDocument, WorkItem } from '@coform/contracts';
import { createApp } from '../src/app.js';
import type { CanonicalDocumentState } from '../src/document-state.js';

const origin = 'http://localhost:5173';
const serviceToken = 'canonical-service-token';
const schema = `coform_document_${randomUUID().replaceAll('-', '')}`;
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let alex: string; let jordan: string;
const b64 = (value: Uint8Array) => Buffer.from(value).toString('base64');
const token = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);
const options = () => ({ database, webOrigin: origin, serviceToken, sessionTokens: { 'canonical-alex-token': 'human-alex', 'canonical-jordan-token': 'human-jordan' } });
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(`/api${path}`, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(id: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID(), initialize = false) {
  return app.request(`/api/internal/documents/${id}/state${initialize ? '/initialize' : ''}`, { method, headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'x-coform-session': token(cookie), 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify({ sessionToken: token(cookie), ...(body as object) }) }) });
}
async function document(content = '<p>Shared starting text.</p>'): Promise<SharedDocument> {
  const response = await request('/engagements/eng-northstar/documents', 'POST', { title: 'Canonical shared draft', content });
  expect(response.status).toBe(201);
  return (await response.json() as { document: SharedDocument }).document;
}
async function initialize(id: string, cookie = alex, key = randomUUID()): Promise<CanonicalDocumentState> {
  const response = await internal(id, 'POST', {}, cookie, key, true);
  expect(response.status).toBe(200);
  return await response.json() as CanonicalDocumentState;
}
function edit(state: CanonicalState, text: string, atEnd = false): string {
  const document = decodeCanonical(state.updateBase64);
  try {
    const before = Y.encodeStateVector(document);
    const span = (document.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
    span.insert(atEnd ? span.length : 0, text);
    return b64(Y.encodeStateAsUpdate(document, before));
  } finally { document.destroy(); }
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp(options());
  async function login(value: string) {
    const response = await request('/auth/session', 'POST', { token: value }, '');
    expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!;
  }
  alex = await login('canonical-alex-token'); jordan = await login('canonical-jordan-token');
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('initializes once from stored HTML, persists its exact materialization, and preserves authorship', async () => {
  const draft = await document('<p>An <b>existing</b> draft.</p>');
  expect((await internal(draft.id)).status).toBe(409);
  const [a, b] = await Promise.all([initialize(draft.id, jordan), initialize(draft.id)]);
  expect(a).toEqual(b); expect(a.revision).toBe(2); expect(a.content).toBe('<p>An <strong>existing</strong> draft.</p>');
  expect(validateCanonical(a).stateDigest).toBe(a.stateDigest);
  expect((await database.query('SELECT * FROM document_updates WHERE document_id = $1', [draft.id]))).toHaveLength(1);
  expect(await getEntity(database, 'document', draft.id)).toMatchObject({ updatedBy: draft.updatedBy, contributors: draft.contributors, attributionComplete: true, content: a.content, collaborationEnabled: true });
  expect(await (await internal(draft.id)).json()).toEqual(a);
  expect((await request(`/documents/${draft.id}`, 'PUT', { expectedRevision: 2, content: '<p>Stale manual content</p>' })).status).toBe(409);
});

test('concurrent updates merge against current durable state; replays and duplicate bytes do not revise twice', async () => {
  const draft = await document(); const base = await initialize(draft.id);
  const first = edit(base, 'Alex: '); const second = edit(base, ' Jordan.', true); const key = randomUUID();
  const [a, b] = await Promise.all([internal(draft.id, 'PUT', { updateBase64: first }, alex, key), internal(draft.id, 'PUT', { updateBase64: second }, jordan)]);
  expect(a.status).toBe(200); expect(b.status).toBe(200);
  const originalReceipt = await a.json();
  const current = await (await internal(draft.id)).json() as CanonicalDocumentState;
  expect(current.content).toBe('<p>Alex: Shared starting text. Jordan.</p>'); expect(current.revision).toBe(4);
  expect(await (await internal(draft.id, 'PUT', { updateBase64: first }, alex, key)).json()).toEqual(originalReceipt);
  expect(await (await internal(draft.id, 'PUT', { updateBase64: first })).json()).toEqual(current);
  expect((await database.query('SELECT * FROM document_updates WHERE document_id = $1', [draft.id]))).toHaveLength(3);
  const saved = await getEntity<SharedDocument>(database, 'document', draft.id);
  expect(saved?.contributors?.map((actor) => actor.id).sort()).toEqual(['human-alex', 'human-jordan']);
  expect((await internal(draft.id, 'PUT', { updateBase64: second }, alex, key)).status).toBe(409);
});

test('rejects caller HTML, malformed updates, extra roots, and pending dependencies without committing', async () => {
  const draft = await document(); const base = await initialize(draft.id);
  expect((await internal(draft.id, 'PUT', { updateBase64: base.updateBase64, content: '<p>Forged</p>' })).status).toBe(400);
  expect((await internal(draft.id, 'PUT', { updateBase64: 'AQID' })).status).toBe(400);
  const invalid = decodeCanonical(base.updateBase64); invalid.getMap('hidden').set('value', 'unsupported');
  expect((await internal(draft.id, 'PUT', { updateBase64: b64(Y.encodeStateAsUpdate(invalid)) })).status).toBe(409); invalid.destroy();
  const offline = decodeCanonical(base.updateBase64); const text = (offline.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText;
  text.insert(0, 'dependency '); const before = Y.encodeStateVector(offline); text.insert(0, 'later ');
  const pending = await internal(draft.id, 'PUT', { updateBase64: b64(Y.encodeStateAsUpdate(offline, before)) });
  expect(pending.status).toBe(409); expect(await pending.json()).toMatchObject({ error: { code: 'INCOMPLETE_DOCUMENT_UPDATE' } }); offline.destroy();
  expect(await (await internal(draft.id)).json()).toEqual(base);
  expect((await database.query('SELECT * FROM document_updates WHERE document_id = $1', [draft.id]))).toHaveLength(1);
});

test('preserves unknown legacy contributors on upgrade and keeps incomplete history after subsequent edits', async () => {
  const draft = await document('<p>A <b>legacy</b> draft.</p>');
  const { contributors: _authors, attributionComplete: _complete, ...legacy } = draft;
  await putEntity(database, 'document', { ...legacy, collaborationEnabled: true });
  const old = initializeCanonical(draft.content);
  await database.query('INSERT INTO document_updates(document_id,revision,actor_id,update_base64) VALUES($1,$2,$3,$4)', [draft.id, 1, draft.updatedBy.id, old.updateBase64]);
  expect((await internal(draft.id)).status).toBe(409);
  const state = await initialize(draft.id, jordan);
  const upgraded = await getEntity<SharedDocument>(database, 'document', draft.id);
  expect(upgraded?.updatedBy).toEqual(draft.updatedBy); expect(upgraded?.contributors).toBeUndefined(); expect(upgraded?.attributionComplete).toBeUndefined();
  expect((await internal(draft.id, 'PUT', { updateBase64: edit(state, 'Jordan added: ') }, jordan)).status).toBe(200);
  const changed = await getEntity<SharedDocument>(database, 'document', draft.id);
  expect(changed?.attributionComplete).toBe(false); expect(changed?.contributors?.map((actor) => actor.id)).toEqual(['human-alex', 'human-jordan']);
});

test('fails closed on legacy HTML/state mismatch and missing or corrupted canonical metadata', async () => {
  const legacy = await document('<p>Original retained HTML</p>');
  await database.query('INSERT INTO document_updates(document_id,revision,actor_id,update_base64) VALUES($1,$2,$3,$4)', [legacy.id, 1, 'human-alex', initializeCanonical('<p>Different Yjs text</p>').updateBase64]);
  expect((await internal(legacy.id, 'POST', {}, alex, randomUUID(), true)).status).toBe(503);
  const draft = await document(); const key = randomUUID(); await initialize(draft.id, alex, key);
  await database.query("UPDATE document_updates SET canonical_metadata = jsonb_set(canonical_metadata,'{contentDigest}',to_jsonb($2::text)) WHERE document_id = $1", [draft.id, '0'.repeat(64)]);
  expect((await internal(draft.id)).status).toBe(503);
  expect((await internal(draft.id, 'POST', {}, alex, key, true)).status).toBe(503);
  expect((await internal(draft.id, 'POST', {}, alex, randomUUID(), true)).status).toBe(503);
  await database.query('DELETE FROM document_updates WHERE document_id = $1', [draft.id]);
  expect((await internal(draft.id, 'POST', {}, alex, randomUUID(), true)).status).toBe(503);
});

test('rechecks session, original source visibility, and human editor identity for replay and fresh merge', async () => {
  const source = await document();
  const accepted = await request(`/documents/${source.id}/accept`, 'POST', { expectedRevision: 1 });
  const artifact = (await accepted.json() as { artifact: ArtifactVersion }).artifact;
  const workResponse = await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Source-bound draft', inputArtifactIds: [artifact.id] });
  const work = (await workResponse.json() as { workItem: WorkItem }).workItem;
  const draft = await document(); await putEntity(database, 'document', { ...draft, workItemId: work.id });
  const key = randomUUID(); const state = await initialize(draft.id, jordan, key);
  await putEntity(database, 'artifact', { ...artifact, audience: artifact.audience.filter((actor) => actor !== 'human-jordan') });
  expect((await internal(draft.id, 'POST', {}, jordan, key, true)).status).toBe(403);
  expect((await internal(draft.id, 'PUT', { updateBase64: edit(state, 'Denied ') }, jordan)).status).toBe(403);
  const agentToken = randomUUID();
  await database.query('INSERT INTO sessions(token_hash,actor_id,expires_at) VALUES($1,$2,$3)', [createHash('sha256').update(agentToken).digest('hex'), 'agent-analyst', new Date(Date.now() + 60_000).toISOString()]);
  const agent = await internal(draft.id, 'PUT', { updateBase64: state.updateBase64 }, `coform_session=${agentToken}`);
  expect(agent.status).toBe(403); expect(await agent.json()).toMatchObject({ error: { code: 'HUMAN_EDITOR_REQUIRED' } });
  await database.query('DELETE FROM sessions WHERE token_hash=$1', [createHash('sha256').update(token(alex)).digest('hex')]);
  expect((await internal(draft.id)).status).toBe(401);
});

test('rolls back snapshot, materialization, event, and receipt together when commit fails, then safely retries', async () => {
  const draft = await document(); const base = await initialize(draft.id); const updateBase64 = edit(base, 'Once: '); const key = randomUUID();
  const failing: Database = { ...database, transaction: (action) => database.transaction(async (sql) => {
    const result = await action(sql);
    const snapshots = await sql.query<{ revision: number }>('SELECT revision FROM document_updates WHERE document_id=$1', [draft.id]);
    if (snapshots.some((row) => row.revision > base.revision)) throw new Error('Synthetic commit failure');
    return result;
  }) };
  app = await createApp({ ...options(), database: failing });
  expect((await internal(draft.id, 'PUT', { updateBase64 }, alex, key)).status).toBe(500);
  expect((await getEntity<SharedDocument>(database, 'document', draft.id))?.revision).toBe(base.revision);
  expect((await database.query('SELECT * FROM command_receipts WHERE actor_id=$1 AND idempotency_key=$2', ['human-alex', key]))).toHaveLength(0);
  expect((await database.query('SELECT * FROM document_updates WHERE document_id=$1', [draft.id]))).toHaveLength(1);
  app = await createApp(options());
  const succeeded = await internal(draft.id, 'PUT', { updateBase64 }, alex, key);
  expect(succeeded.status).toBe(200); expect(await succeeded.json()).toMatchObject({ revision: base.revision + 1, content: '<p>Once: Shared starting text.</p>' });
  expect((await internal(draft.id, 'PUT', { updateBase64 }, alex, key)).status).toBe(200);
  expect((await database.query('SELECT * FROM document_updates WHERE document_id=$1', [draft.id]))).toHaveLength(2);
});
