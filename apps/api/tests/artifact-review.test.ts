import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { ArtifactVersion, Evidence, Membership, WorkItem } from '@coform/contracts';
import { designPrototypeMediaType, designPrototypeTemplate } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';

const schema = `coform_artifact_review_${randomUUID().replaceAll('-', '')}`;
const origin = 'http://localhost:5173';
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let alex: string; let jordan: string;
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(`/api${path}`, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function json<T>(response: Response, status = 200): Promise<T> { const body: unknown = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T; }
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken: 'artifact-review-service', sessionTokens: { 'artifact-review-alex-token': 'human-alex', 'artifact-review-jordan-token': 'human-jordan' } });
  for (const name of ['alex', 'jordan']) { const response = await request('/auth/session', 'POST', { token: `artifact-review-${name}-token` }, ''); expect(response.status).toBe(200); const cookie = response.headers.get('set-cookie')!.split(';')[0]!; if (name === 'alex') alex = cookie; else jordan = cookie; }
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });
async function work() {
  const created = await json<{ workItem: WorkItem }>(await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Compare design alternatives', assigneeId: 'human-alex' }), 201);
  return (await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), created.workItem, { condition: 'Independent review confirms the chosen design explains its main action.' })).workItem;
}
async function publish(workItem: WorkItem, body: string, mediaType = 'text/markdown') { return json<{ workItem: WorkItem; artifact: ArtifactVersion }>(await request('/engagements/eng-northstar/artifacts', 'POST', { workItemId: workItem.id, expectedRevision: workItem.revision, body, mediaType }), 201); }
const selection = (workItem: WorkItem, artifact: ArtifactVersion) => ({ expectedRevision: workItem.revision, artifactVersionId: artifact.id, expectedArtifactDigest: artifact.digest, reason: 'After comparing both alternatives, choose the clearer first design for independent review.' });
async function pair() { const first = await publish(await work(), '# First design\nA clear call to action.'); const second = await publish(first.workItem, '# Second design\nAn alternative navigation.'); return { first, second }; }

test('selects the exact earlier immutable version without copying authorship, accepting work, or duplicating a retry', async () => {
  const { first, second } = await pair(); const originalArtifacts = await listEntities(database, 'artifact'); const key = randomUUID();
  const input = selection(second.workItem, first.artifact);
  const result = await json<{ workItem: WorkItem }>(await request(`/work-items/${second.workItem.id}/candidate`, 'POST', input, alex, key));
  expect(result.workItem).toMatchObject({ revision: second.workItem.revision + 1, artifactVersionId: first.artifact.id, status: 'verifying', customerAcceptance: 'pending' });
  expect(await json(await request(`/work-items/${second.workItem.id}/candidate`, 'POST', input, alex, key))).toEqual(result);
  expect(await listEntities(database, 'artifact')).toEqual(originalArtifacts);
  expect(await listEntities(database, 'decision')).toHaveLength(0); expect(await listEntities(database, 'release')).toHaveLength(0);
  const events = await database.query<{ body: { payload: { actor: unknown; reason: string; previousArtifactVersionId: string } } }>("SELECT body FROM outbox WHERE event_type='work.candidate-selected'");
  expect(events).toHaveLength(1); expect(events[0]!.body.payload).toMatchObject({ actor: { id: 'human-alex', kind: 'human' }, reason: input.reason, previousArtifactVersionId: second.artifact.id });
});
test('competing reviewer choices reject a stale work revision without overriding the winner', async () => {
  const { first, second } = await pair(); const third = await publish(second.workItem, 'A third alternative.');
  const choices = await Promise.all([request(`/work-items/${third.workItem.id}/candidate`, 'POST', selection(third.workItem, first.artifact)), request(`/work-items/${third.workItem.id}/candidate`, 'POST', selection(third.workItem, second.artifact), jordan)]);
  expect(choices.map(response => response.status).sort()).toEqual([200, 409]);
  expect((await getEntity<WorkItem>(database, 'work', third.workItem.id))!.revision).toBe(third.workItem.revision + 1);
});
test('review evidence remains bound to its exact candidate and the original author cannot self-verify after reselection', async () => {
  const first = await publish(await work(), JSON.stringify(designPrototypeTemplate('First design')), designPrototypeMediaType);
  const second = await publish(first.workItem, JSON.stringify(designPrototypeTemplate('Alternative design')), designPrototypeMediaType);
  const path = `/work-items/${second.workItem.id}`;
  const evidenceBody = { artifactVersionId: second.artifact.id, requirementVersion: second.workItem.acceptanceRequirementVersions[0], environment: 'Independent comparison', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Jordan examined the second design and its main action.' };
  const evidence = await json<{ evidence: Evidence }>(await request(`${path}/evidence`, 'POST', evidenceBody, jordan), 201);
  const result = await json<{ workItem: WorkItem }>(await request(`${path}/candidate`, 'POST', selection(second.workItem, first.artifact)));
  expect((await request(`${path}/evidence`, 'POST', { ...evidenceBody, artifactVersionId: first.artifact.id })).status).toBe(403);
  expect((await request(`${path}/decisions`, 'POST', { expectedRevision: result.workItem.revision, artifactVersionId: first.artifact.id, evidenceIds: [evidence.evidence.id], outcome: 'accepted', reason: 'This mismatched evidence must not authorize acceptance.' })).status).toBe(409);
  const reviewed = await json<{ evidence: Evidence }>(await request(`${path}/evidence`, 'POST', { ...evidenceBody, artifactVersionId: first.artifact.id, summary: 'Jordan independently reviewed the chosen first design.' }, jordan), 201);
  const accepted = await json<{ workItem: WorkItem }>(await request(`${path}/decisions`, 'POST', { expectedRevision: result.workItem.revision, artifactVersionId: first.artifact.id, evidenceIds: [reviewed.evidence.id], outcome: 'accepted', reason: 'Accept this exact independently reviewed alternative.' }), 201);
  expect(accepted.workItem.customerAcceptance).toBe('accepted');
  expect((await request(`${path}/candidate`, 'POST', selection(accepted.workItem, second.artifact))).status).toBe(409);
  const implementation = await json<{ workItem: WorkItem }>(await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Implement the accepted design', assigneeId: 'agent-analyst', inputArtifactIds: [first.artifact.id] }), 201);
  expect(implementation.workItem.inputArtifactIds).toEqual([first.artifact.id]);
  expect((await request('/engagements/eng-northstar/work-items', 'POST', { title: 'The unaccepted alternative cannot replace the input', assigneeId: 'agent-analyst', inputArtifactIds: [second.artifact.id] })).status).toBe(409);
});
test('rejects a different task, a changed fingerprint, and tampered immutable content without changing the selected candidate', async () => {
  const { first, second } = await pair(); const other = await publish(await work(), 'A different task’s design.'); const path = `/work-items/${second.workItem.id}/candidate`;
  expect((await request(path, 'POST', selection(second.workItem, other.artifact))).status).toBe(403);
  expect((await request(path, 'POST', { ...selection(second.workItem, first.artifact), expectedArtifactDigest: '0'.repeat(64) })).status).toBe(409);
  await putEntity(database, 'artifact', { ...first.artifact, body: 'Unrecorded tampering' });
  expect((await request(path, 'POST', selection(second.workItem, first.artifact))).status).toBe(503);
  expect(await getEntity(database, 'work', second.workItem.id)).toEqual(second.workItem);
});
test('source audience and current membership are checked again before command receipt replay', async () => {
  const { first, second } = await pair(); const input = selection(second.workItem, first.artifact); const path = `/work-items/${second.workItem.id}/candidate`; const key = randomUUID();
  expect((await request(path, 'POST', input, alex, key)).status).toBe(200);
  await putEntity(database, 'artifact', { ...first.artifact, audience: ['human-jordan'] });
  expect((await request(path, 'POST', input, alex, key)).status).toBe(403);
  await putEntity(database, 'artifact', first.artifact);
  const member = (await listEntities<Membership>(database, 'membership', 'eng-northstar')).find(item => item.actorId === 'human-alex')!;
  await putEntity(database, 'membership', { ...member, revokedAt: new Date().toISOString(), revision: member.revision + 1 });
  expect((await request(path, 'POST', input, alex, key)).status).toBe(403);
});
