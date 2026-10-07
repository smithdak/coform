import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { ArtifactVersion, ContextBundle, Evidence, RequirementAcceptance, RequirementRef, RequirementVersion, SharedDocument, WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { acceptRequirement, selectAcceptedRequirement } from './fixtures/requirements.js';

const origin = 'http://localhost:5173';
const serviceToken = 'requirement-protocol-service';
const schema = `coform_requirements_${randomUUID().replaceAll('-', '')}`;
let database: Database;
let app: Awaited<ReturnType<typeof createApp>>;
let alex: string;
let jordan: string;
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(path, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(path: string, body?: unknown) {
  return app.request(`/api/internal${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function work(assigneeId = 'agent-analyst') {
  const result = await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Condition-bound deliverable', objective: 'Use the exact accepted business condition.', assigneeId });
  expect(result.status).toBe(201); return (await result.json() as { workItem: WorkItem }).workItem;
}
async function source(content = '<p>Business source whose actual body must reach execution.</p>') {
  const created = await request('/api/engagements/eng-northstar/documents', 'POST', { title: 'Requirement source', content });
  const { document } = await created.json() as { document: SharedDocument };
  const result = await request(`/api/documents/${document.id}/accept`, 'POST', { expectedRevision: document.revision });
  expect(result.status).toBe(200); return await result.json() as { document: SharedDocument; artifact: ArtifactVersion };
}
async function readyAndStart(current: WorkItem) {
  const ready = await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'ready' });
  expect(ready.status).toBe(200);
  return internal('/runs', { workItemId: current.id, expectedRevision: (await ready.json() as { workItem: WorkItem }).workItem.revision });
}

beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { 'requirements-alex': 'human-alex', 'requirements-jordan': 'human-jordan' } });
  const signIn = async (token: string) => (await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) })).headers.get('set-cookie')!.split(';')[0]!;
  alex = await signIn('requirements-alex'); jordan = await signIn('requirements-jordan');
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('records one immutable proposed body and one explicit human definition decision, without accepting work', async () => {
  const original = await source(); const key = randomUUID();
  const input = { sourceArtifactId: original.artifact.id, title: 'Accessible outcome', condition: 'A reviewer can find the approved contact option.' };
  const created = await request('/api/engagements/eng-northstar/requirements', 'POST', input, alex, key);
  expect(created.status).toBe(201); const proposed = await created.json() as { version: RequirementVersion; artifact: ArtifactVersion };
  expect(await (await request('/api/engagements/eng-northstar/requirements', 'POST', input, alex, key)).json()).toEqual(proposed);
  expect(proposed.artifact.body).toContain(input.condition);
  expect(proposed.artifact.digest).toBe(proposed.version.digest);
  expect(await listEntities(database, 'requirement-acceptance')).toHaveLength(0);
  const current = await work();
  const fakeRef = { requirementId: proposed.version.requirementId, versionId: proposed.version.id, artifactVersionId: proposed.artifact.id, digest: proposed.version.digest, acceptanceId: 'not-a-human-decision' };
  expect((await request(`/api/work-items/${current.id}/requirements`, 'POST', { expectedRevision: current.revision, requirements: [fakeRef] })).status).toBe(404);
  const decide = { expectedDigest: proposed.version.digest, outcome: 'accepted', reason: 'Accept this definition, not its future output.' };
  const [first, second] = await Promise.all([request(`/api/requirements/${proposed.version.id}/decisions`, 'POST', decide), request(`/api/requirements/${proposed.version.id}/decisions`, 'POST', decide, jordan)]);
  expect([first.status, second.status].sort()).toEqual([201, 409]);
  expect(await listEntities(database, 'requirement-acceptance')).toHaveLength(1);
  expect((await getEntity<WorkItem>(database, 'work', current.id))?.customerAcceptance).toBe('pending');
  expect(await listEntities(database, 'decision')).toHaveLength(0);
});

test('keeps earlier source and condition versions immutable and denies impersonation or stale revision', async () => {
  const accepted = await acceptRequirement(request, 'eng-northstar');
  const sourceArtifact = (await getEntity<ArtifactVersion>(database, 'artifact', accepted.sourceArtifactId))!;
  expect((await request(`/api/documents/${sourceArtifact.documentId}`, 'PUT', { expectedRevision: 1, content: '<p>New draft, not accepted.</p>' })).status).toBe(200);
  const replacement = { sourceArtifactId: accepted.sourceArtifactId, requirementId: accepted.version.requirementId, expectedRevision: 1, title: 'Amended outcome', condition: 'An explicitly revised independent condition.' };
  expect((await request('/api/engagements/eng-northstar/requirements', 'POST', replacement)).status).toBe(201);
  expect((await request('/api/engagements/eng-northstar/requirements', 'POST', replacement)).status).toBe(409);
  expect((await request('/api/engagements/eng-northstar/requirements', 'POST', { ...replacement, expectedRevision: 2, createdBy: { id: 'human-jordan', kind: 'human' } })).status).toBe(400);
  expect((await getEntity<ArtifactVersion>(database, 'artifact', accepted.artifact.id))?.body).toBe(accepted.artifact.body);
  expect((await getEntity<ArtifactVersion>(database, 'artifact', accepted.sourceArtifactId))?.body).toBe(sourceArtifact.body);
});

test('requires explicit binding for new execution while legacy reads remain available', async () => {
  const current = await work();
  expect(current.businessBinding).toBeUndefined(); expect(current.acceptanceRequirementVersions).toEqual([]);
  await putEntity(database, 'work', { ...current, status: 'ready' });
  const started = await internal('/runs', { workItemId: current.id, expectedRevision: current.revision });
  expect(started.status).toBe(409); expect(await started.json()).toMatchObject({ error: { code: 'BUSINESS_BINDING_REQUIRED' } });
  expect(await listEntities(database, 'run')).toHaveLength(0); expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
  expect((await request('/api/engagements/eng-northstar')).status).toBe(200);
  expect((await request('/api/documents/document-brief')).status).toBe(200);
});

test('includes exact condition and source bodies in document execution and rejects omitted mandatory inputs', async () => {
  const acceptedSource = await source();
  const selected = await selectAcceptedRequirement(request, await work(), { sourceArtifactId: acceptedSource.artifact.id, condition: 'MANDATORY_BUSINESS_CONDITION_SENTINEL' });
  const started = await readyAndStart(selected.workItem);
  expect(started.status).toBe(201);
  const { run } = await started.json() as { run: { id: string } };
  const { bundle } = await (await internal(`/runs/${run.id}`)).json() as { bundle: ContextBundle };
  expect(bundle.sources.map((item) => item.id)).toEqual([selected.artifact.id, acceptedSource.artifact.id]);
  expect(bundle.sources.find((item) => item.id === selected.artifact.id)?.body).toBe(selected.artifact.body);
  expect(bundle.sources.find((item) => item.id === acceptedSource.artifact.id)?.body).toBe(acceptedSource.artifact.body);
  const huge = await source(`<p>${'x'.repeat(60_000)}</p>`);
  const another = await selectAcceptedRequirement(request, await work(), { sourceArtifactId: huge.artifact.id });
  const denied = await readyAndStart(another.workItem);
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'ACCEPTANCE_REQUIRED' } });
  expect(await listEntities(database, 'run')).toHaveLength(1);
});

test('rechecks source access for condition artifacts, decisions, selected work, snapshots, and cached receipts', async () => {
  const accepted = await selectAcceptedRequirement(request, await work('human-alex'), { condition: 'PRIVATE_CONDITION_BODY_SENTINEL' });
  const artifact = (await getEntity<ArtifactVersion>(database, 'artifact', accepted.sourceArtifactId))!;
  expect((await request(`/api/requirements/${accepted.version.id}`, 'GET', undefined, jordan)).status).toBe(200);
  await putEntity(database, 'artifact', { ...artifact, audience: artifact.audience.filter((actor) => actor !== 'human-jordan') });
  expect((await request(`/api/requirements/${accepted.version.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/api/artifacts/${accepted.artifact.id}`, 'GET', undefined, jordan)).status).toBe(403);
  const snapshot = await request('/api/engagements/eng-northstar', 'GET', undefined, jordan);
  expect(snapshot.status).toBe(200); expect(JSON.stringify(await snapshot.json())).not.toContain('PRIVATE_CONDITION_BODY_SENTINEL');
  await putEntity(database, 'artifact', artifact);
  const key = randomUUID(); const body = { expectedRevision: accepted.workItem.revision, requirements: [accepted.requirementRef] };
  expect((await request(`/api/work-items/${accepted.workItem.id}/requirements`, 'POST', body, alex, key)).status).toBe(200);
  await putEntity(database, 'artifact', { ...artifact, audience: artifact.audience.filter((actor) => actor !== 'human-alex') });
  expect((await request(`/api/work-items/${accepted.workItem.id}/requirements`, 'POST', body, alex, key)).status).toBe(403);
});

test('denies source/body substitution and self-derived requirement cycles transactionally', async () => {
  const accepted = await acceptRequirement(request, 'eng-northstar');
  await putEntity(database, 'artifact', { ...accepted.artifact, body: 'corrupted immutable body' });
  expect((await request(`/api/artifacts/${accepted.artifact.id}`)).status).toBe(503);
  const current = await work('human-alex'); const own = await source();
  await putEntity(database, 'document', { ...own.document, workItemId: current.id });
  const condition = await acceptRequirement(request, current.scope.engagementId, { sourceArtifactId: own.artifact.id });
  const selected = await request(`/api/work-items/${current.id}/requirements`, 'POST', { expectedRevision: current.revision, requirements: [condition.requirementRef] });
  expect(selected.status).toBe(403);
  expect((await getEntity<WorkItem>(database, 'work', current.id))?.businessBinding).toBeUndefined();
});

test('fences a reserved document attempt on explicit reselection without inventing provider usage', async () => {
  const selected = await selectAcceptedRequirement(request, await work());
  const started = await readyAndStart(selected.workItem); expect(started.status).toBe(201);
  const result = await started.json() as { run: { id: string; fencingGeneration: number }; work: WorkItem };
  const next = await acceptRequirement(request, 'eng-northstar', { condition: 'A separately accepted replacement outcome.' });
  const replacement = await request(`/api/work-items/${selected.workItem.id}/requirements`, 'POST', { expectedRevision: result.work.revision, requirements: [next.requirementRef] });
  expect(replacement.status).toBe(200);
  expect((await getEntity<{ status: string }>(database, 'run', result.run.id))?.status).toBe('cancelled');
  expect((await internal(`/runs/${result.run.id}/dispatch`, { workerId: 'cannot-revive-old-run', fencingGeneration: result.run.fencingGeneration })).status).toBe(409);
  const budget = await (await request('/api/engagements/eng-northstar/budget')).json() as { budget: { consumedRuntimeSeconds: number; consumedGenerations: number } };
  expect(budget.budget.consumedRuntimeSeconds).toBe(0); expect(budget.budget.consumedGenerations).toBe(0);
});

test('only independent exact human business evidence can establish customer acceptance', async () => {
  const selected = await selectAcceptedRequirement(request, await work('human-alex'));
  const published = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, body: 'The candidate reviewed against the actual selected condition.' });
  expect(published.status).toBe(201); const { artifact, workItem } = await published.json() as { artifact: ArtifactVersion; workItem: WorkItem };
  const review = { artifactVersionId: artifact.id, requirementVersion: selected.version.id, environment: 'human:observed-preview', evaluatorVersion: 'claimed-automatic-check', result: 'passed', summary: 'I inspected this exact candidate against the displayed condition.' };
  expect((await request(`/api/work-items/${workItem.id}/evidence`, 'POST', review)).status).toBe(403);
  const evidenceResponse = await request(`/api/work-items/${workItem.id}/evidence`, 'POST', review, jordan); expect(evidenceResponse.status).toBe(201);
  const { evidence } = await evidenceResponse.json() as { evidence: Evidence };
  expect(evidence).toMatchObject({ purpose: 'business-acceptance', evaluatorVersion: 'human-review@1', requirementDigest: selected.version.digest, acceptanceId: selected.acceptance.id });
  const decision = { expectedRevision: workItem.revision, artifactVersionId: artifact.id, evidenceIds: [evidence.id], outcome: 'accepted', reason: 'Accept the independently reviewed business outcome.' };
  await putEntity(database, 'evidence', { ...evidence, purpose: 'protected-delivery' });
  expect((await request(`/api/work-items/${workItem.id}/decisions`, 'POST', decision)).status).toBe(409);
  const { purpose: _purpose, ...unclassified } = evidence;
  await putEntity(database, 'evidence', unclassified);
  expect((await request(`/api/work-items/${workItem.id}/decisions`, 'POST', decision)).status).toBe(409);
  await putEntity(database, 'evidence', { ...evidence, requirementDigest: 'f'.repeat(64) });
  expect((await request(`/api/work-items/${workItem.id}/decisions`, 'POST', decision)).status).toBe(403);
  await putEntity(database, 'evidence', evidence);
  expect((await request(`/api/work-items/${workItem.id}/decisions`, 'POST', decision)).status).toBe(201);
  expect((await getEntity<WorkItem>(database, 'work', workItem.id))?.customerAcceptance).toBe('accepted');
});

test('retains original condition source access on generated artifacts after the work selects another condition', async () => {
  app = await createApp({ database, seedSample: false, webOrigin: origin, serviceToken, sessionTokens: {}, providersConfigured: true, executionLimits: { providerReservationMinor: 10 } });
  const budget = await (await request('/api/engagements/eng-northstar/budget')).json() as { budget: { revision: number; runtimeLimitSeconds: number; generationLimit: number; concurrencyLimit: number } };
  expect((await request('/api/engagements/eng-northstar/budget/policy', 'PUT', { expectedRevision: budget.budget.revision, limitMinor: 100, runtimeLimitSeconds: budget.budget.runtimeLimitSeconds, generationLimit: budget.budget.generationLimit, concurrencyLimit: budget.budget.concurrencyLimit })).status).toBe(200);
  const selected = await selectAcceptedRequirement(request, await work(), { condition: 'ORIGINAL_PRIVATE_CONDITION' });
  const started = await readyAndStart(selected.workItem); expect(started.status).toBe(201);
  const { run } = await started.json() as { run: { id: string; fencingGeneration: number } };
  const workerId = 'synthetic-requirement-review-worker';
  expect((await internal(`/runs/${run.id}/dispatch`, { workerId, fencingGeneration: run.fencingGeneration })).status).toBe(200);
  const published = await internal(`/runs/${run.id}/checkpoint`, { workerId, fencingGeneration: run.fencingGeneration, status: 'verifying', summary: 'Synthetic protocol result, no provider was invoked.', artifact: { body: 'ORIGINAL_PRIVATE_OUTPUT' } });
  expect(published.status).toBe(200);
  const { artifact, document, workItem } = await published.json() as { artifact: ArtifactVersion; document: SharedDocument; workItem: WorkItem };
  const replacement = await acceptRequirement(request, 'eng-northstar', { condition: 'A new separately accepted public condition.' });
  expect((await request(`/api/work-items/${workItem.id}/requirements`, 'POST', { expectedRevision: workItem.revision, requirements: [replacement.requirementRef] })).status).toBe(200);
  const priorSource = (await getEntity<ArtifactVersion>(database, 'artifact', selected.sourceArtifactId))!;
  await putEntity(database, 'artifact', { ...priorSource, audience: priorSource.audience.filter((actor) => actor !== 'human-jordan') });
  expect((await request(`/api/artifacts/${artifact.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/api/documents/${document.id}`, 'GET', undefined, jordan)).status).toBe(403);
  const snapshot = await request('/api/engagements/eng-northstar', 'GET', undefined, jordan); expect(snapshot.status).toBe(200);
  const body = JSON.stringify(await snapshot.json()); expect(body).not.toContain('ORIGINAL_PRIVATE_OUTPUT'); expect(body).not.toContain('ORIGINAL_PRIVATE_CONDITION');
});

test('a non-document legacy artifact with incomplete authorship cannot acquire business evidence', async () => {
  const selected = await selectAcceptedRequirement(request, await work('human-alex'));
  const published = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, body: 'Historical unclassified implementation authorship.' });
  const { artifact, workItem } = await published.json() as { artifact: ArtifactVersion; workItem: WorkItem };
  const { attributionComplete: _complete, ...legacy } = artifact; await putEntity(database, 'artifact', legacy);
  const result = await request(`/api/work-items/${workItem.id}/evidence`, 'POST', { artifactVersionId: artifact.id, requirementVersion: selected.version.id, environment: 'manual-review', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Old authorship cannot be invented by this review.' }, jordan);
  expect(result.status).toBe(409); expect(await result.json()).toMatchObject({ error: { code: 'ATTRIBUTION_INCOMPLETE' } });
  expect(await listEntities(database, 'evidence')).toHaveLength(0);
});

test('cached business reviews and rejected decisions cannot bypass an original source revocation after reselection', async () => {
  const selected = await selectAcceptedRequirement(request, await work('human-alex'));
  const published = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, body: 'A manually supplied independent artifact without an execution context bundle.' });
  const { artifact, workItem } = await published.json() as { artifact: ArtifactVersion; workItem: WorkItem };
  const evidenceKey = randomUUID(); const review = { artifactVersionId: artifact.id, requirementVersion: selected.version.id, environment: 'observed-review', evaluatorVersion: 'human-review@1', result: 'failed', summary: 'PRIVATE_ORIGINAL_CONDITION_REVIEW' };
  const reviewed = await request(`/api/work-items/${workItem.id}/evidence`, 'POST', review, jordan, evidenceKey); expect(reviewed.status).toBe(201);
  const decisionKey = randomUUID(); const decision = { expectedRevision: workItem.revision, artifactVersionId: artifact.id, evidenceIds: [], outcome: 'rejected', reason: 'PRIVATE_ORIGINAL_CONDITION_DECISION' };
  const rejected = await request(`/api/work-items/${workItem.id}/decisions`, 'POST', decision, alex, decisionKey); expect(rejected.status).toBe(201);
  const changed = (await rejected.json() as { workItem: WorkItem }).workItem;
  const replacement = await acceptRequirement(request, 'eng-northstar', { condition: 'Replacement condition whose sources remain accessible.' });
  expect((await request(`/api/work-items/${workItem.id}/requirements`, 'POST', { expectedRevision: changed.revision, requirements: [replacement.requirementRef] })).status).toBe(200);
  const priorSource = (await getEntity<ArtifactVersion>(database, 'artifact', selected.sourceArtifactId))!;
  await putEntity(database, 'artifact', { ...priorSource, audience: priorSource.audience.filter((actor) => !['human-alex', 'human-jordan'].includes(actor)) });
  expect((await request(`/api/artifacts/${artifact.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/api/work-items/${workItem.id}/evidence`, 'POST', review, jordan, evidenceKey)).status).toBe(403);
  expect((await request(`/api/work-items/${workItem.id}/decisions`, 'POST', decision, alex, decisionKey)).status).toBe(403);
  const snapshot = await request('/api/engagements/eng-northstar'); expect(snapshot.status).toBe(200);
  expect(JSON.stringify(await snapshot.json())).not.toMatch(/PRIVATE_ORIGINAL_CONDITION_REVIEW|PRIVATE_ORIGINAL_CONDITION_DECISION/);
});

test('rejects a rejected definition, cross-client source, and unresolved external effect selection', async () => {
  const accepted = await acceptRequirement(request, 'eng-northstar'); const current = await work();
  const rejected: RequirementAcceptance = { ...accepted.acceptance, id: randomUUID(), outcome: 'rejected' };
  await putEntity(database, 'requirement-acceptance', rejected, true);
  const bad: RequirementRef = { ...accepted.requirementRef, acceptanceId: rejected.id };
  expect((await request(`/api/work-items/${current.id}/requirements`, 'POST', { expectedRevision: current.revision, requirements: [bad] })).status).toBe(409);
  expect((await request('/api/engagements/eng-cedar/requirements', 'POST', { sourceArtifactId: accepted.sourceArtifactId, title: 'Wrong client', condition: 'Cannot copy source into another client.' })).status).toBe(403);
  await putEntity(database, 'engineering-job', { id: randomUUID(), scope: current.scope, workItemId: current.id, candidateOperationId: 'uncertain-effect', status: 'blocked' });
  expect((await request(`/api/work-items/${current.id}/requirements`, 'POST', { expectedRevision: current.revision, requirements: [accepted.requirementRef] })).status).toBe(409);
});
