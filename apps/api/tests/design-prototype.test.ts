import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { designPrototypeMediaType, designPrototypeTemplate, type ArtifactVersion, type WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';

const schema = `coform_design_${randomUUID().replaceAll('-', '')}`;
const origin = 'http://localhost:5173'; let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let cookie: string;
async function request(path: string, method = 'GET', body?: unknown, key = randomUUID(), session = cookie) { return app.request(`/api${path}`, { method, headers: { Cookie: session, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, sessionTokens: { 'prototype-author-token': 'human-alex' } });
  const login = await request('/auth/session', 'POST', { token: 'prototype-author-token' }, randomUUID(), ''); expect(login.status).toBe(200); cookie = login.headers.get('set-cookie')!.split(';')[0]!;
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });
async function work() { const response = await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Interactive design alternative', assigneeId: 'human-alex' }); expect(response.status).toBe(201); return (await response.json() as { workItem: WorkItem }).workItem; }
const publication = (workItem: WorkItem, body = JSON.stringify(designPrototypeTemplate(), null, 2)) => ({ workItemId: workItem.id, expectedRevision: workItem.revision, body, mediaType: designPrototypeMediaType });

test('publishes and retrieves exact structured bytes through the ordinary immutable artifact route without approval or effects', async () => {
  const current = await work(), input = publication(current), key = randomUUID(); const before = await listEntities(database, 'artifact');
  const response = await request('/engagements/eng-northstar/artifacts', 'POST', input, key); expect(response.status).toBe(201);
  const result = await response.json() as { artifact: ArtifactVersion; workItem: WorkItem };
  expect(result.artifact).toMatchObject({ body: input.body, mediaType: designPrototypeMediaType, digest: createHash('sha256').update(input.body).digest('hex'), workItemId: current.id, createdBy: { kind: 'human', id: 'human-alex' }, durable: true });
  expect(result.workItem).toMatchObject({ customerAcceptance: 'pending', status: 'verifying' });
  expect(await (await request(`/artifacts/${result.artifact.id}`)).json()).toEqual({ artifact: result.artifact });
  expect(await (await request('/engagements/eng-northstar/artifacts', 'POST', input, key)).json()).toEqual(result);
  expect(await listEntities(database, 'artifact')).toHaveLength(before.length + 1);
  for (const kind of ['evidence', 'decision', 'release', 'run']) expect(await listEntities(database, kind)).toHaveLength(0);
});
test('rejects malformed, executable, unversioned and unsupported action payloads without changing work or artifact state', async () => {
  const current = await work(); const before = await listEntities(database, 'artifact');
  const template = designPrototypeTemplate();
  const bodies = ['{invalid', JSON.stringify({ ...template, schemaVersion: 2 }), JSON.stringify({ ...template, script: 'fetch("https://outside.invalid")' }), JSON.stringify({ ...template, screens: [{ ...template.screens[0], blocks: [{ kind: 'actions', buttons: [{ label: 'Run', emphasis: 'primary', action: { kind: 'eval', code: 'run()' } }] }] }] })];
  for (const body of bodies) { const response = await request('/engagements/eng-northstar/artifacts', 'POST', publication(current, body)); expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ error: { code: 'INVALID_DESIGN_PROTOTYPE' } }); }
  expect(await getEntity(database, 'work', current.id)).toEqual(current); expect(await listEntities(database, 'artifact')).toEqual(before);
});
test('structured publishing still requires current authenticated scope and the exact work revision', async () => {
  const current = await work(), input = publication(current);
  expect((await request('/engagements/eng-northstar/artifacts', 'POST', input, randomUUID(), '')).status).toBe(401);
  expect((await request('/engagements/eng-other/artifacts', 'POST', input)).status).toBe(404);
  expect((await request('/engagements/eng-northstar/artifacts', 'POST', { ...input, expectedRevision: current.revision + 1 })).status).toBe(409);
  expect(await getEntity(database, 'work', current.id)).toEqual(current);
});
