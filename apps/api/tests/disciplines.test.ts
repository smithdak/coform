import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { disciplineMediaType, disciplineTemplate, documentProfiles, type ArtifactVersion, type ContextBundle, type DisciplineCitation, type DocumentProfile, type Evidence, type WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { acceptRequirement, selectAcceptedRequirement } from './fixtures/requirements.js';

const origin = 'http://localhost:5173', serviceToken = 'isolated-discipline-service';
const schema = `coform_disciplines_${randomUUID().replaceAll('-', '')}`;
let database: Database, app: Awaited<ReturnType<typeof createApp>>, owner: string, reviewer: string;
async function request(path: string, method = 'GET', body?: unknown, cookie = owner) { return app.request(path, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
async function internal(path: string, body?: unknown) { return app.request(`/api/internal${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) }); }
async function json<T>(pending: Promise<Response>, status = 200) { const response = await pending, body: unknown = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T; }
async function work(profile: DocumentProfile = 'architecture@1', assigneeId = 'human-alex') { return (await json<{ workItem: WorkItem }>(request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'A reviewable discipline deliverable', documentProfile: profile, assigneeId }), 201)).workItem; }
function body(profile: DocumentProfile, citation?: DisciplineCitation) { const draft = disciplineTemplate(profile, 'Versioned discipline proposal'); for (const section of draft.sections) section.claims = [{ kind: citation ? 'observation' : 'unknown', text: citation ? 'The captured source records the condition to verify.' : 'Evidence is missing; confirm this point with the accountable stakeholder.', citations: citation ? [citation] : [] }]; return JSON.stringify(draft); }
const review = (profile: DocumentProfile) => ({ profile, checks: documentProfiles[profile].checks.map(check => ({ id: check.id, result: 'passed', notes: 'The independent reviewer inspected the exact deliverable and recorded its limitations.' })) });
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken, sessionTokens: { 'discipline-owner': 'human-alex', 'discipline-reviewer': 'human-jordan' } });
  for (const who of ['owner', 'reviewer']) { const response = await request('/api/auth/session', 'POST', { token: `discipline-${who}` }, ''); expect(response.status).toBe(200); const cookie = response.headers.get('set-cookie')!.split(';')[0]!; if (who === 'owner') owner = cookie; else reviewer = cookie; }
});
afterAll(async () => { if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('rejects unsupported or mutable discipline selection and plain, substituted, or forged-citation publication atomically', async () => {
  expect((await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Wrong mode', documentProfile: 'architecture@1', executionKind: 'engineering' })).status).toBe(422);
  expect((await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Unknown profile', documentProfile: 'arbitrary@1' })).status).toBe(400);
  const current = await work();
  expect((await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, documentProfile: 'strategy@1' })).status).toBe(400);
  for (const artifact of [{ body: 'An ordinary document', mediaType: 'text/plain' }, { body: body('strategy@1'), mediaType: disciplineMediaType }, { body: body('architecture@1', { kind: 'artifact', id: 'private-unsupplied-artifact', revision: 1, digest: 'f'.repeat(64) }), mediaType: disciplineMediaType }]) expect((await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: current.id, expectedRevision: current.revision, ...artifact })).status).toBe(409);
  expect(await listEntities(database, 'artifact')).toHaveLength(0); expect(await getEntity(database, 'work', current.id)).toEqual(current);
});

test.each(Object.keys(documentProfiles) as DocumentProfile[])('%s needs exact independent human rubric evidence and accepted business conditions before acceptance', async profile => {
  const selected = await selectAcceptedRequirement(request, await work(profile));
  const published = await json<{ artifact: ArtifactVersion; workItem: WorkItem }>(request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, mediaType: disciplineMediaType, body: body(profile, { kind: 'artifact', id: selected.artifact.id, revision: selected.artifact.sourceRevision, digest: selected.artifact.digest }) }), 201);
  const evidence = { artifactVersionId: published.artifact.id, requirementVersion: selected.version.id, environment: 'human:exact-candidate', evaluatorVersion: 'ignored-client-value', result: 'passed', summary: 'Observed the accepted outcome and every required discipline criterion.' };
  expect((await request(`/api/work-items/${published.workItem.id}/evidence`, 'POST', { ...evidence, disciplineReview: review(profile) })).status).toBe(403);
  for (const rubric of [undefined, { ...review(profile), checks: review(profile).checks.slice(1) }, { ...review(profile), checks: review(profile).checks.map((check, index) => ({ ...check, result: index === 0 ? 'inconclusive' : 'passed' })) }]) expect((await request(`/api/work-items/${published.workItem.id}/evidence`, 'POST', { ...evidence, ...(rubric ? { disciplineReview: rubric } : {}) }, reviewer)).status).toBe(409);
  expect(await listEntities(database, 'evidence')).toHaveLength(0);
  const { evidence: acceptedEvidence } = await json<{ evidence: Evidence }>(request(`/api/work-items/${published.workItem.id}/evidence`, 'POST', { ...evidence, disciplineReview: review(profile) }, reviewer), 201);
  expect(acceptedEvidence.disciplineReview).toEqual(review(profile));
  const decision = { expectedRevision: published.workItem.revision, artifactVersionId: published.artifact.id, evidenceIds: [acceptedEvidence.id], outcome: 'accepted', reason: 'The independently reviewed exact candidate meets the agreed condition.' };
  await putEntity(database, 'evidence', { ...acceptedEvidence, disciplineReview: undefined });
  expect((await request(`/api/work-items/${published.workItem.id}/decisions`, 'POST', decision)).status).toBe(409);
  await putEntity(database, 'evidence', acceptedEvidence);
  await json(request(`/api/work-items/${published.workItem.id}/decisions`, 'POST', decision), 201);
  expect((await getEntity<WorkItem>(database, 'work', published.workItem.id))?.customerAcceptance).toBe('accepted');
});

test('execution pins the profile and citations in captured context and publishes a classified draft without accepting it', async () => {
  app = await createApp({ database, seedSample: false, webOrigin: origin, serviceToken, sessionTokens: {}, providersConfigured: true, executionLimits: { providerReservationMinor: 10 } });
  const { budget } = await json<{ budget: { revision: number; runtimeLimitSeconds: number; generationLimit: number; concurrencyLimit: number } }>(request('/api/engagements/eng-northstar/budget'));
  await json(request('/api/engagements/eng-northstar/budget/policy', 'PUT', { expectedRevision: budget.revision, limitMinor: 100, runtimeLimitSeconds: budget.runtimeLimitSeconds, generationLimit: budget.generationLimit, concurrencyLimit: budget.concurrencyLimit }));
  const selected = await selectAcceptedRequirement(request, await work('discovery@1', 'agent-analyst'));
  const ready = await json<{ workItem: WorkItem }>(request(`/api/work-items/${selected.workItem.id}`, 'PATCH', { expectedRevision: selected.workItem.revision, status: 'ready' }));
  const { run } = await json<{ run: { id: string; fencingGeneration: number } }>(internal('/runs', { workItemId: ready.workItem.id, expectedRevision: ready.workItem.revision }), 201);
  const { bundle } = await json<{ bundle: ContextBundle }>(internal(`/runs/${run.id}`)); expect(bundle.documentProfile).toBe('discovery@1');
  const workerId = 'isolated-discipline-worker';
  await json(internal(`/runs/${run.id}/dispatch`, { workerId, fencingGeneration: run.fencingGeneration }));
  const common = { workerId, fencingGeneration: run.fencingGeneration, status: 'verifying', summary: 'Synthetic protocol draft. No provider was called.' };
  expect((await internal(`/runs/${run.id}/checkpoint`, { ...common, artifact: { body: body('strategy@1'), mediaType: disciplineMediaType } })).status).toBe(409);
  const captured = bundle.sources[0]!;
  const produced = await json<{ artifact: ArtifactVersion; workItem: WorkItem; document?: unknown }>(internal(`/runs/${run.id}/checkpoint`, { ...common, artifact: { body: body('discovery@1', { kind: captured.kind, id: captured.id, revision: captured.revision, digest: captured.digest }), mediaType: disciplineMediaType } }));
  expect(produced.artifact.contextBundleId).toBe(bundle.id); expect(produced.artifact.mediaType).toBe(disciplineMediaType); expect(produced.workItem.customerAcceptance).toBe('pending'); expect(produced.document).toBeUndefined();
  expect(await listEntities(database, 'evidence')).toHaveLength(0); expect(await listEntities(database, 'decision')).toHaveLength(0);
});

test('human publication retains all original source permissions after condition reselection, even for uncited proposals', async () => {
  const selected = await selectAcceptedRequirement(request, await work());
  const published = await json<{ artifact: ArtifactVersion; workItem: WorkItem }>(request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, mediaType: disciplineMediaType, body: body('architecture@1') }), 201);
  expect(published.artifact.publicationSources?.map(source => source.artifactVersionId).sort()).toEqual([selected.artifact.id, selected.sourceArtifactId].sort());
  const replacement = await acceptRequirement(request, 'eng-northstar', { condition: 'A separately accepted replacement condition.' });
  await json(request(`/api/work-items/${published.workItem.id}/requirements`, 'POST', { expectedRevision: published.workItem.revision, requirements: [replacement.requirementRef] }));
  const original = (await getEntity<ArtifactVersion>(database, 'artifact', selected.sourceArtifactId))!;
  await putEntity(database, 'artifact', { ...original, audience: original.audience.filter(id => id !== 'human-jordan') });
  expect((await request(`/api/artifacts/${published.artifact.id}`, 'GET', undefined, reviewer)).status).toBe(403);
  expect((await request(`/api/work-items/${published.workItem.id}/evidence`, 'POST', { artifactVersionId: published.artifact.id, requirementVersion: replacement.version.id, environment: 'human:unavailable-source', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Cannot establish evidence after losing original source authority.', disciplineReview: review('architecture@1') }, reviewer)).status).toBe(403);
  const snapshot = await json<{ artifacts: ArtifactVersion[] }>(request('/api/engagements/eng-northstar', 'GET', undefined, reviewer)); expect(snapshot.artifacts.map(artifact => artifact.id)).not.toContain(published.artifact.id);
  await putEntity(database, 'artifact', { ...original, sourceRevision: original.sourceRevision + 1 });
  expect((await request(`/api/artifacts/${published.artifact.id}`)).status).toBe(403);
});
