import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { ArtifactVersion, ContextBundle, Decision, DeliverableReviewAssignment, DeliverableReviewRuntimeInput, DocumentRun, Evidence, ReviewPolicy, WorkItem } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';
import { SUGGESTION_TEST_LIMITS } from './fixtures/document-suggestions.js';

const origin = 'http://localhost:5173'; const serviceToken = 'review-protocol-service';
const schema = `coform_reviews_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let alex: string; let jordan: string;
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(path: string, body?: unknown, key = randomUUID()) {
  return app.request(`/api/internal${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function json<T>(response: Response, status = 200): Promise<T> { const body = await response.json(); expect(response.status, JSON.stringify(body)).toBe(status); return body as T; }
async function target() {
  const created = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Reviewable deliverable', assigneeId: 'human-alex' }), 201);
  const condition = await selectAcceptedRequirement(request, created.workItem, { condition: 'The supplied document states the agreed outcome.' });
  const candidate = await json<{ workItem: WorkItem; artifact: ArtifactVersion }>(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: condition.workItem.id, expectedRevision: condition.workItem.revision, body: 'The agreed outcome is explicitly stated.' }), 201);
  return { ...candidate, condition };
}
async function setPolicy(mode: ReviewPolicy['mode']) {
  const current = await json<{ policy: ReviewPolicy | null }>(await request('/api/engagements/eng-northstar/review-policy'));
  return json<{ policy: ReviewPolicy }>(await request('/api/engagements/eng-northstar/review-policy', 'POST', { expectedPolicyDigest: current.policy?.digest ?? null, mode }));
}
async function assign(f: Awaited<ReturnType<typeof target>>, reviewerId = 'agent-analyst', decision = 'review-and-decide') {
  return json<{ assignment: DeliverableReviewAssignment; work: WorkItem }>(await request(`/api/work-items/${f.workItem.id}/reviews`, 'POST', { expectedRevision: f.workItem.revision, artifactVersionId: f.artifact.id, reviewerId, decision }), 201);
}
async function start(assigned: Awaited<ReturnType<typeof assign>>) {
  const ready = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${assigned.work.id}`, 'PATCH', { expectedRevision: assigned.work.revision, status: 'ready' }));
  const admitted = await json<{ run: DocumentRun }>(await internal('/runs', { workItemId: ready.workItem.id, expectedRevision: ready.workItem.revision }), 201);
  const { run } = await json<{ run: DocumentRun }>(await internal(`/runs/${admitted.run.id}/dispatch`, { fencingGeneration: admitted.run.fencingGeneration, workerId: 'review-worker' }));
  const current = await json<{ bundle: ContextBundle; review: DeliverableReviewRuntimeInput }>(await internal(`/runs/${run.id}`));
  return { run, ...current };
}
function checkpoint(current: Awaited<ReturnType<typeof start>>, result: 'passed' | 'failed' | 'inconclusive' = 'passed') {
  return { fencingGeneration: current.run.fencingGeneration, workerId: 'review-worker', status: 'verifying', summary: 'Injected structured review protocol result; no provider was invoked.', runtime: 'synthetic-review-protocol', usage: { inputTokens: 21, outputTokens: 13, costMinor: null }, review: { assignmentDigest: current.review.assignment.digest, contextBundleDigest: current.bundle.digest, result: { checks: current.review.conditions.map(condition => ({ requirementVersion: condition.id, result, summary: 'Observed the exact supplied statement. This test injects provider output.' })), summary: 'Synthetic review observations only.' } } };
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp({ database, webOrigin: origin, serviceToken, providersConfigured: true, executionLimits: SUGGESTION_TEST_LIMITS, sessionTokens: { 'review-alex-token': 'human-alex', 'review-jordan-token': 'human-jordan' } });
  const login = async (token: string) => (await request('/api/auth/session', 'POST', { token }, '')).headers.get('set-cookie')!.split(';')[0]!;
  alex = await login('review-alex-token'); jordan = await login('review-jordan-token');
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('new work pins the independent agent-or-human default; policy changes do not rewrite old work or decisions', async () => {
  const f = await target(); expect(f.workItem.reviewPolicy?.mode).toBe('independent-agent-or-human');
  const historical = structuredClone(f.workItem.reviewPolicy);
  await setPolicy('independent-human'); expect((await getEntity<WorkItem>(database, 'work', f.workItem.id))?.reviewPolicy).toEqual(historical);
  const next = await target(); expect(next.workItem.reviewPolicy?.mode).toBe('independent-human');
  expect((await request(`/api/work-items/${next.workItem.id}/reviews`, 'POST', { expectedRevision: next.workItem.revision, artifactVersionId: next.artifact.id, reviewerId: 'agent-analyst', decision: 'evidence-only' })).status).toBe(403);
});

test('an explicit separately started agent review publishes bound observations and authorized acceptance exactly once', async () => {
  const f = await target(); const assignment = await assign(f);
  expect(assignment.work.status).toBe('proposed'); expect(await listEntities(database, 'run')).toHaveLength(0);
  const current = await start(assignment); expect(current.review.artifact.body).toBe(f.artifact.body); expect(current.review.conditions[0]?.id).toBe(f.condition.version.id);
  const key = randomUUID(); const body = checkpoint(current);
  const result = await json(await internal(`/runs/${current.run.id}/checkpoint`, body, key));
  expect(await json(await internal(`/runs/${current.run.id}/checkpoint`, body, key))).toEqual(result);
  expect((await internal(`/runs/${current.run.id}/checkpoint`, body)).status).toBe(409);
  const evidence = await listEntities<Evidence>(database, 'evidence'); expect(evidence).toHaveLength(1);
  expect(evidence[0]).toMatchObject({ createdBy: { id: 'agent-analyst', kind: 'agent' }, evaluatorVersion: 'agent-review@1', reviewExecution: { runId: current.run.id, attemptId: current.run.attemptId, workerId: 'review-worker' }, reviewPolicy: f.workItem.reviewPolicy });
  expect((await getEntity<WorkItem>(database, 'work', f.workItem.id))?.status).toBe('completed');
  expect(await getEntity(database, 'work', assignment.work.id)).toMatchObject({ status: 'completed', customerAcceptance: 'pending' });
  expect(await listEntities(database, 'decision')).toHaveLength(1); expect(await listEntities(database, 'deliverable-review-execution')).toHaveLength(1);
  const reservation = await getEntity<{ status: string; costMinor: number | null; usage: unknown }>(database, 'budget-reservation', current.run.budgetReservationId!);
  expect(reservation).toBeDefined(); expect((await getEntity<DocumentRun>(database, 'run', current.run.id))?.usage?.costMinor).toBeNull();
});

test.each(['inconclusive', 'failed'] as const)('actual %s observations are retained and never become passing acceptance', async result => {
  const f = await target(); const current = await start(await assign(f));
  await json(await internal(`/runs/${current.run.id}/checkpoint`, checkpoint(current, result)));
  const work = await getEntity<WorkItem>(database, 'work', f.workItem.id);
  expect(work?.customerAcceptance).toBe(result === 'failed' ? 'rejected' : 'pending');
  expect((await listEntities<Evidence>(database, 'evidence'))[0]?.result).toBe(result);
});

test('evidence-only agent assignment cannot make a decision, and a human can decide from its real result', async () => {
  const f = await target(); const current = await start(await assign(f, 'agent-analyst', 'evidence-only'));
  await json(await internal(`/runs/${current.run.id}/checkpoint`, checkpoint(current)));
  expect(await listEntities(database, 'decision')).toHaveLength(0);
  const evidence = await listEntities<Evidence>(database, 'evidence');
  await json(await request(`/api/work-items/${f.workItem.id}/decisions`, 'POST', { expectedRevision: f.workItem.revision, artifactVersionId: f.artifact.id, evidenceIds: evidence.map(item => item.id), outcome: 'accepted', reason: 'I reviewed the actual agent observations.' }), 201);
});

test('self-review is denied by default and any-assigned-reviewer requires an explicit assignment', async () => {
  const f = await target();
  expect((await request(`/api/work-items/${f.workItem.id}/reviews`, 'POST', { expectedRevision: f.workItem.revision, artifactVersionId: f.artifact.id, reviewerId: 'human-alex', decision: 'evidence-only' })).status).toBe(403);
  const selected = await setPolicy('any-assigned-reviewer');
  f.workItem = (await json<{ workItem: WorkItem }>(await request(`/api/work-items/${f.workItem.id}/review-policy`, 'POST', { expectedRevision: f.workItem.revision, expectedPolicyDigest: selected.policy.digest }))).workItem;
  const body = { artifactVersionId: f.artifact.id, requirementVersion: f.condition.version.id, environment: 'Observed supplied bytes', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Explicit self-review allowed by the selected policy.' };
  expect((await request(`/api/work-items/${f.workItem.id}/evidence`, 'POST', body)).status).toBe(409);
  const assignment = await assign(f, 'human-alex', 'evidence-only');
  await json(await request(`/api/work-items/${f.workItem.id}/evidence`, 'POST', { ...body, reviewAssignmentId: assignment.assignment.id }), 201);
});

test('no additional review preserves explicit human acceptance without inventing evidence', async () => {
  await setPolicy('none'); const f = await target();
  const result = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${f.workItem.id}/decisions`, 'POST', { expectedRevision: f.workItem.revision, artifactVersionId: f.artifact.id, evidenceIds: [], outcome: 'accepted', reason: 'I accept this exact version under the recorded no-additional-review policy.' }), 201);
  expect(result.workItem.status).toBe('completed'); expect(await listEntities(database, 'evidence')).toHaveLength(0);
});

test('withdrawn assignment refuses publication and preserves unknown accounting', async () => {
  const f = await target(); const assignment = await assign(f); const current = await start(assignment);
  await json(await request(`/api/reviews/${assignment.assignment.id}/revoke`, 'POST', { expectedDigest: assignment.assignment.digest, reason: 'Withdraw this exact dispatched review.' }));
  const before = await getEntity(database, 'budget-reservation', current.run.budgetReservationId!);
  expect((await internal(`/runs/${current.run.id}/checkpoint`, checkpoint(current))).status).toBe(409);
  expect((await internal(`/runs/${current.run.id}/dispatch`, { fencingGeneration: current.run.fencingGeneration, workerId: 'new-worker' })).status).toBe(409);
  expect(await getEntity(database, 'budget-reservation', current.run.budgetReservationId!)).toEqual(before);
  expect(await listEntities(database, 'evidence')).toHaveLength(0); expect(await listEntities(database, 'decision')).toHaveLength(0);
});

test('service requests and forged public observations cannot impersonate an agent review', async () => {
  const f = await target();
  const response = await request(`/api/work-items/${f.workItem.id}/evidence`, 'POST', { artifactVersionId: f.artifact.id, requirementVersion: f.condition.version.id, environment: 'Forged', evaluatorVersion: 'agent-review@1', result: 'passed', summary: 'Not a real agent result.', createdBy: { kind: 'agent', id: 'agent-analyst' } });
  expect(response.status).toBe(400); expect(await listEntities(database, 'evidence')).toHaveLength(0);
  const current = await start(await assign(f));
  const forged = checkpoint(current); forged.review.contextBundleDigest = '0'.repeat(64);
  expect((await internal(`/runs/${current.run.id}/checkpoint`, forged)).status).toBe(409);
  expect(await listEntities(database, 'evidence')).toHaveLength(0);
});

test('current source revocation hides retained agent evidence and denies a cached checkpoint receipt', async () => {
  const f = await target(); const current = await start(await assign(f, 'agent-analyst', 'evidence-only'));
  const key = randomUUID(); const body = checkpoint(current); await json(await internal(`/runs/${current.run.id}/checkpoint`, body, key));
  const source = (await getEntity<ArtifactVersion>(database, 'artifact', f.condition.sourceArtifactId))!;
  await putEntity(database, 'artifact', { ...source, audience: source.audience.filter(id => id !== 'agent-analyst' && id !== 'human-jordan') });
  expect((await internal(`/runs/${current.run.id}/checkpoint`, body, key)).status).toBe(403);
  const snapshot = await json<{ evidence: Evidence[] }>(await request('/api/engagements/eng-northstar', 'GET', undefined, jordan));
  expect(snapshot.evidence.some(item => item.workItemId === f.workItem.id)).toBe(false);
});

// These mutations occur after a real dispatch; none may re-interpret the retained review.
test.each(['candidate', 'policy', 'reviewer-access'] as const)('%s drift after dispatch refuses review evidence without freeing unknown accounting', async change => {
  const f = await target(); const assignment = await assign(f); const current = await start(assignment);
  if (change === 'candidate') await json(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: f.workItem.id, expectedRevision: f.workItem.revision, body: 'A different candidate must receive a different review.' }), 201);
  if (change === 'policy') { const policy = await setPolicy('independent-human'); await json(await request(`/api/work-items/${f.workItem.id}/review-policy`, 'POST', { expectedRevision: f.workItem.revision, expectedPolicyDigest: policy.policy.digest })); }
  if (change === 'reviewer-access') { const member = (await listEntities<{ id: string; actorId: string; scope: WorkItem['scope'] }>(database, 'membership')).find(value => value.actorId === 'agent-analyst' && value.scope.engagementId === f.workItem.scope.engagementId)!; expect(member).toBeDefined(); await putEntity(database, 'membership', { ...member, revokedAt: new Date().toISOString() }); }

  const retained = await getEntity(database, 'budget-reservation', current.run.budgetReservationId!);
  expect([403, 409, 503]).toContain((await internal(`/runs/${current.run.id}/checkpoint`, checkpoint(current))).status);
  expect(await getEntity(database, 'budget-reservation', current.run.budgetReservationId!)).toEqual(retained);
  expect(await listEntities(database, 'deliverable-review-execution')).toHaveLength(0); expect(await listEntities(database, 'evidence')).toHaveLength(0); expect(await listEntities(database, 'decision')).toHaveLength(0);
});

test('completed review current read returns terminal outcome without requiring another live assignment', async () => {
  const f = await target(); const current = await start(await assign(f)); await json(await internal(`/runs/${current.run.id}/checkpoint`, checkpoint(current)));
  const terminal = await json<{ run: DocumentRun; review?: unknown }>(await internal(`/runs/${current.run.id}`));
  expect(terminal.run.status).toBe('verifying'); expect(terminal.review).toBeUndefined();
  expect((await request(`/api/work-items/${f.workItem.id}/reviews`)).headers.get('cache-control')).toBe('private, no-store');
  expect((await request('/api/engagements/eng-northstar/review-policy')).headers.get('cache-control')).toBe('private, no-store');
});

test('a review assignment cannot be handed off by editing its generated task', async () => {
  const f = await target(); const assignment = await assign(f);
  const response = await request(`/api/work-items/${assignment.work.id}`, 'PATCH', { expectedRevision: assignment.work.revision, assigneeId: 'human-alex' });
  expect(response.status).toBe(409); expect((await response.json()).error.code).toBe('FRESH_REVIEW_REQUIRED');
  expect(await getEntity(database, 'work', assignment.work.id)).toEqual(assignment.work);
});

test('generated review tasks reject replacement conditions and manually published results', async () => {
  const f = await target(); const assignment = await assign(f);
  const body = { expectedRevision: assignment.work.revision, requirements: f.workItem.businessBinding!.requirements };
  expect((await request(`/api/work-items/${assignment.work.id}/requirements`, 'POST', body)).status).toBe(409);
  expect((await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: assignment.work.id, expectedRevision: assignment.work.revision, body: 'Forged review output' })).status).toBe(409);
  expect(await getEntity(database, 'work', assignment.work.id)).toEqual(assignment.work);
});

test.each(['accepted', 'rejected'] as const)('no-review %s decision retains exact original candidate access independently of current work', async outcome => {
  await setPolicy('none'); const f = await target();
  const result = await json<{ workItem: WorkItem; decision: { id: string; artifactVersionId: string } }>(await request(`/api/work-items/${f.workItem.id}/decisions`, 'POST', { expectedRevision: f.workItem.revision, artifactVersionId: f.artifact.id, evidenceIds: [], outcome, reason: 'Private original decision must follow its original candidate.' }), 201);
  expect(result.decision.artifactVersionId).toBe(f.artifact.id);
  if (outcome === 'rejected') await json(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: f.workItem.id, expectedRevision: result.workItem.revision, body: 'The new public candidate does not expose original private findings.' }), 201);
  await putEntity(database, 'artifact', { ...f.artifact, audience: f.artifact.audience.filter(id => id !== 'human-jordan') });
  const snapshot = await json<{ decisions: { id: string }[]; workItems: WorkItem[] }>(await request('/api/engagements/eng-northstar', 'GET', undefined, jordan));
  expect(snapshot.workItems.some(item => item.id === f.workItem.id)).toBe(true);
  expect(snapshot.decisions.some(item => item.id === result.decision.id)).toBe(false);
});

test('agent decision reads require the exact retained result, authority and decision receipt identity', async () => {
  const f = await target(); const current = await start(await assign(f));
  await json(await internal(`/runs/${current.run.id}/checkpoint`, checkpoint(current)));
  const decision = (await listEntities<Decision>(database, 'decision'))[0]!;
  const original = await json<{ decisions: Decision[] }>(await request('/api/engagements/eng-northstar'));
  expect(original.decisions.find(value => value.id === decision.id)).toEqual(decision);
  for (const changed of [
    { ...decision, reason: 'A fabricated conclusion absent from the model result.' },
    { ...decision, outcome: 'rejected' as const },
    { ...decision, reviewExecution: { ...decision.reviewExecution!, attemptId: 'unrelated-attempt' } },
  ]) {
    await putEntity(database, 'decision', changed);
    const response = await request('/api/engagements/eng-northstar');
    expect(response.status).toBe(503); expect((await response.json()).error.code).toBe('REVIEW_INTEGRITY');
  }
  await putEntity(database, 'decision', decision);
  await putEntity(database, 'decision', { ...decision, id: randomUUID() });
  expect((await request('/api/engagements/eng-northstar')).status).toBe(503);
});
