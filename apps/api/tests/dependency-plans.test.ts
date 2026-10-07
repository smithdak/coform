import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '@coform/persistence';
import { disciplineMediaType, disciplineTemplate, documentProfiles, type DocumentProfile } from '@coform/contracts';
import type { ArtifactVersion, Channel, Decision, DependencyPlanDetail, DocumentRun, DocumentSuggestionRequestReceipt, Evidence, LiveDocumentProposal, PrerequisiteAcceptanceBinding, SharedDocument, WorkItem, WorkReadiness } from '@coform/contracts';
import { createApp } from '../src/app.js';
import { acceptRequirement, type RequirementFixtureRequest } from './fixtures/requirements.js';
import { proposalInput } from './fixtures/proposals.js';
import type { CanonicalDocumentState } from '../src/document-state.js';

const origin = 'http://localhost:5173'; const serviceToken = 'dependency-protocol-service';
const schema = `coform_dependencies_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let alex: string; let jordan: string;
const options = () => ({ database, webOrigin: origin, serviceToken, sessionTokens: { 'dependency-authority-alex-token': 'human-alex', 'dependency-authority-jordan-token': 'human-jordan' }, providersConfigured: true, executionLimits: { runtimeLimitSeconds: 3600, generationLimit: 20, concurrencyLimit: 2, limitMinor: 1000, providerReservationMinor: 50 } });
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key, ...(path.startsWith('/api/internal/') ? { Authorization: `Bearer ${serviceToken}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function json<T>(response: Response, status = 200): Promise<T> { const value: unknown = await response.json(); expect(response.status, JSON.stringify(value)).toBe(status); return value as T; }
const publicRequest: RequirementFixtureRequest = (path, method, body) => request(path, method, body);
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp(options());
  for (const actor of ['alex', 'jordan']) {
    const response = await request('/api/auth/session', 'POST', { token: `dependency-authority-${actor}-token` }, ''); expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!; if (actor === 'alex') alex = cookie; else jordan = cookie;
  }
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

async function work(title: string, originMessage?: string, condition?: Awaited<ReturnType<typeof acceptRequirement>>) {
  const accepted = condition ?? await acceptRequirement(publicRequest, 'eng-northstar');
  const created = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title, assigneeId: 'agent-analyst', ...(originMessage ? { sourceMessageId: originMessage, sourceMessageRevision: 1 } : {}) }), 201);
  const selected = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${created.workItem.id}/requirements`, 'POST', { expectedRevision: created.workItem.revision, requirements: [accepted.requirementRef] }));
  return { workItem: selected.workItem, accepted };
}
async function latest(id: string) { return (await getEntity<WorkItem>(database, 'work', id))!; }
async function ready(id: string) { return json<WorkReadiness>(await request(`/api/work-items/${id}/readiness`)); }
async function propose(changes: { workItem: WorkItem; dependencyIds: string[] }[], key = randomUUID()) {
  const list = await json<{ acceptedRevisionId: string | null }>(await request('/api/engagements/eng-northstar/dependency-plans'));
  return json<DependencyPlanDetail>(await request('/api/engagements/eng-northstar/dependency-plans', 'POST', { expectedAcceptedRevisionId: list.acceptedRevisionId, changes: changes.map(({ workItem, dependencyIds }) => ({ workItemId: workItem.id, expectedWorkRevision: workItem.revision, dependencyIds })), reason: 'Human reviews this exact bounded ordering change.' }, alex, key), 201);
}
async function decide(detail: DependencyPlanDetail, outcome: 'accepted' | 'rejected' = 'accepted', key = randomUUID()) {
  return json<DependencyPlanDetail>(await request(`/api/dependency-plans/${detail.revision.id}/decisions`, 'POST', { expectedRevisionDigest: detail.revision.digest, outcome, reason: 'Human decides the exact immutable dependency revision.' }, alex, key), 201);
}
async function plan(workItem: WorkItem, dependencyIds: string[]) { const detail = await decide(await propose([{ workItem, dependencyIds }])); return { detail, workItem: await latest(workItem.id) }; }
async function candidate(workItem: WorkItem, body = 'An actual human-authored deliverable for independent review.') {
  const readiness = await ready(workItem.id);
  return json<{ artifact: ArtifactVersion; workItem: WorkItem }>(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: workItem.id, expectedRevision: workItem.revision, body, ...(readiness.selectionDigest ? { expectedPrerequisiteBindingDigest: readiness.selectionDigest } : {}) }), 201);
}
async function complete(workItem: WorkItem) {
  const result = await candidate(workItem);
  const { evidence } = await json<{ evidence: Evidence }>(await request(`/api/work-items/${workItem.id}/evidence`, 'POST', { artifactVersionId: result.artifact.id, requirementVersion: result.workItem.acceptanceRequirementVersions[0], environment: 'isolated-human-review', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Jordan independently examined the actual candidate against the exact accepted condition.' }, jordan), 201);
  const decided = await json<{ workItem: WorkItem; decision: Decision }>(await request(`/api/work-items/${workItem.id}/decisions`, 'POST', { expectedRevision: result.workItem.revision, artifactVersionId: result.artifact.id, evidenceIds: [evidence.id], outcome: 'accepted', reason: 'Human accepts this independently verified deliverable.' }), 201);
  return { ...result, ...decided, evidence };
}
async function truth() {
  return { work: await listEntities(database, 'work'), plans: await listEntities(database, 'dependency-plan'), decisions: await listEntities(database, 'dependency-plan-decision'), bindings: await listEntities(database, 'prerequisite-binding'), artifacts: await listEntities(database, 'artifact'), events: await database.query('SELECT sequence,body FROM outbox ORDER BY sequence'), receipts: await database.query('SELECT actor_id,idempotency_key,result FROM command_receipts ORDER BY actor_id,idempotency_key') };
}

test('reviews A → B → C while open, then captures only A’s exact independent acceptance at explicit B start', async () => {
  const a = await work('Prerequisite A'); const b = await work('Dependent B', undefined, a.accepted); const c = await work('Dependent C', undefined, a.accepted);
  const proposed = await propose([{ workItem: b.workItem, dependencyIds: [a.workItem.id] }, { workItem: c.workItem, dependencyIds: [b.workItem.id] }]);
  expect(proposed.observations.map((entry) => entry.status)).toEqual(['incomplete', 'incomplete']);
  await decide(proposed); let current = await latest(b.workItem.id);
  expect(current.planRevision).toBe(b.workItem.planRevision + 1); expect(current.businessBinding!.planRevision).toBe(current.planRevision);
  expect(await ready(current.id)).toMatchObject({ status: 'waiting', requiresBinding: true });
  const before = await truth();
  expect((await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'ready' })).status).toBe(409);
  expect(await truth()).toEqual(before);
  const accepted = await complete(a.workItem); const observed = await ready(current.id);
  expect(observed).toMatchObject({ status: 'ready', prerequisites: [{ acceptance: { work: { completedWorkRevision: accepted.workItem.revision, decisionWorkRevision: accepted.decision.workRevision }, decisionId: accepted.decision.id, artifactVersionId: accepted.artifact.id, artifactDigest: accepted.artifact.digest } }] });
  const key = randomUUID(); const input = { expectedRevision: current.revision, status: 'ready', expectedPrerequisiteBindingDigest: observed.selectionDigest };
  const started = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${current.id}`, 'PATCH', input, alex, key));
  expect(await json(await request(`/api/work-items/${current.id}`, 'PATCH', input, alex, key))).toEqual(started);
  const { binding } = await json<{ binding: PrerequisiteAcceptanceBinding }>(await request(`/api/prerequisite-bindings/${started.workItem.prerequisiteBinding!.id}`));
  expect(binding.selectionDigest).toBe(observed.selectionDigest); expect(binding.capturedWorkRevision).toBe(current.revision);
  const { run } = await json<{ run: DocumentRun }>(await request('/api/internal/runs', 'POST', { workItemId: current.id, expectedRevision: started.workItem.revision }), 201);
  expect(run.prerequisiteBinding).toEqual(started.workItem.prerequisiteBinding);
  expect((await json<{ bundle: { prerequisiteBinding: unknown } }>(await request(`/api/runs/${run.id}/context`))).bundle.prerequisiteBinding).toEqual(run.prerequisiteBinding);
  expect(await ready(c.workItem.id)).toMatchObject({ status: 'waiting' });
});

test('rejects outside-edge cycles and stale multi-work decisions without partial application or receipts', async () => {
  const a = await work('Open A'); const b = await work('Open B', undefined, a.accepted); const c = await work('Open C', undefined, a.accepted);
  const bPlan = await plan(b.workItem, [a.workItem.id]);
  const list = await json<{ acceptedRevisionId: string | null }>(await request('/api/engagements/eng-northstar/dependency-plans'));
  const beforeCycle = await truth();
  const cycle = await request('/api/engagements/eng-northstar/dependency-plans', 'POST', { expectedAcceptedRevisionId: list.acceptedRevisionId, changes: [{ workItemId: a.workItem.id, expectedWorkRevision: a.workItem.revision, dependencyIds: [bPlan.workItem.id] }], reason: 'This would close the unchanged external B→A edge into a cycle.' });
  expect(cycle.status).toBe(409); expect(await truth()).toEqual(beforeCycle);
  const proposed = await propose([{ workItem: a.workItem, dependencyIds: [] }, { workItem: c.workItem, dependencyIds: [bPlan.workItem.id] }]);
  await json(await request(`/api/work-items/${c.workItem.id}`, 'PATCH', { expectedRevision: c.workItem.revision, status: 'blocked' }));
  const before = await truth(); const result = await request(`/api/dependency-plans/${proposed.revision.id}/decisions`, 'POST', { expectedRevisionDigest: proposed.revision.digest, outcome: 'accepted', reason: 'The second changed work snapshot is now stale.' });
  expect(result.status).toBe(409); expect(await truth()).toEqual(before);
});

test('requires reviewed-empty proof and fresh candidate submission after removing the last dependency', async () => {
  const a = await complete((await work('Accepted A')).workItem); const b = await work('Candidate B');
  let current = (await plan(b.workItem, [a.workItem.id])).workItem;
  const first = await candidate(current); const oldRef = first.artifact.prerequisiteBinding;
  current = (await json<{ workItem: WorkItem }>(await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: first.workItem.revision, status: 'rework' }))).workItem;
  current = (await plan(current, [])).workItem;
  const observed = await ready(current.id); expect(observed).toMatchObject({ status: 'ready', requiresBinding: true, prerequisites: [] }); expect(observed.selectionDigest).toBeTruthy();
  const missing = await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: current.id, expectedRevision: current.revision, body: first.artifact.body }); expect(missing.status).toBe(409);
  const stale = await request(`/api/work-items/${current.id}/evidence`, 'POST', { artifactVersionId: first.artifact.id, requirementVersion: current.acceptanceRequirementVersions[0], environment: 'review', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'Old candidate cannot acquire new prerequisite authority.' }, jordan); expect(stale.status).toBe(409);
  const second = await candidate(current, first.artifact.body); expect(second.artifact.id).not.toBe(first.artifact.id); expect(second.artifact.prerequisiteBinding).not.toEqual(oldRef);
  expect((await request(`/api/artifacts/${first.artifact.id}`, 'GET', undefined, jordan)).status).toBe(200);
});

test('gates direct Running and rejects legacy completed flags without real accepted records', async () => {
  const a = await work('Legacy A'); const b = await work('Direct-running B', undefined, a.accepted);
  let current = (await plan(b.workItem, [a.workItem.id])).workItem;
  await putEntity(database, 'work', { ...a.workItem, status: 'completed', customerAcceptance: 'accepted', revision: a.workItem.revision + 1 });
  expect(await ready(current.id)).toMatchObject({ status: 'waiting', prerequisites: [{ status: 'acceptance-unavailable' }] });
  await putEntity(database, 'work', a.workItem); const accepted = await complete(a.workItem);
  current = (await json<{ workItem: WorkItem }>(await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'blocked' }))).workItem;
  current = (await json<{ workItem: WorkItem }>(await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'rework' }))).workItem;
  expect((await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'running' })).status).toBe(409);
  const observation = await ready(current.id);
  const started = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'running', expectedPrerequisiteBindingDigest: observation.selectionDigest }));
  expect(started.workItem.status).toBe('running'); expect(started.workItem.prerequisiteBinding).toBeDefined(); expect(accepted.decision.id).toBe(observation.prerequisites[0]!.acceptance!.decisionId);
});

test('keeps an old bound artifact readable under P after new private Q while revoking original P sources denies it', async () => {
  const a = await complete((await work('Public A')).workItem);
  const message = await json<{ message: { id: string } }>(await request('/api/channels/channel-engineering/messages', 'POST', { body: 'A private prerequisite origin after its later room revocation.' }), 201);
  const q = await complete((await work('Later private Q', message.message.id)).workItem);
  const b = await work('Historical result B'); let current = (await plan(b.workItem, [a.workItem.id])).workItem;
  const first = await candidate(current); current = (await json<{ workItem: WorkItem }>(await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: first.workItem.revision, status: 'rework' }))).workItem;
  const room = (await getEntity<Channel>(database, 'channel', 'channel-engineering'))!; await putEntity(database, 'channel', { ...room, memberIds: room.memberIds.filter((id) => id !== 'human-jordan') });
  current = (await plan(current, [q.workItem.id])).workItem;
  expect((await request(`/api/work-items/${current.id}/readiness`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/api/artifacts/${first.artifact.id}`, 'GET', undefined, jordan)).status).toBe(200);
  const originalSource = (await getEntity<ArtifactVersion>(database, 'artifact', a.artifact.id))!;
  await putEntity(database, 'artifact', { ...originalSource, audience: originalSource.audience.filter((id) => id !== 'human-jordan') });
  expect((await request(`/api/artifacts/${first.artifact.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/api/prerequisite-bindings/${first.artifact.prerequisiteBinding!.id}`, 'GET', undefined, jordan)).status).toBe(403);
});

test('rolls back a prospectively cyclic plan whose predecessor retains a document linked to the changed work', async () => {
  const a = await work('Source cycle A'); const b = await work('Source cycle B', undefined, a.accepted);
  const created = await json<{ document: SharedDocument }>(await request('/api/engagements/eng-northstar/documents', 'POST', { title: 'Earlier linked document', content: '<p>An older snapshot remains linked to B.</p>' }), 201);
  await putEntity(database, 'document', { ...created.document, workItemId: b.workItem.id });
  const accepted = await json<{ artifact: ArtifactVersion }>(await request(`/api/documents/${created.document.id}/accept`, 'POST', { expectedRevision: created.document.revision }));
  await putEntity(database, 'work', { ...a.workItem, inputArtifactIds: [accepted.artifact.id] });
  const proposed = await propose([{ workItem: b.workItem, dependencyIds: [a.workItem.id] }]);
  const before = await truth(); const response = await request(`/api/dependency-plans/${proposed.revision.id}/decisions`, 'POST', { expectedRevisionDigest: proposed.revision.digest, outcome: 'accepted', reason: 'Scheduling alone looks acyclic, but retained document sources point back to B.' });
  expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ error: { code: 'DEPENDENCY_SOURCE_INVALID' } });
  expect(await truth()).toEqual(before); expect((await request(`/api/work-items/${b.workItem.id}/readiness`)).status).toBe(200);
});

test.each(['logout', 'expiry'] as const)('reauthorizes a queued plan decision against actual session %s before replay', async (mode) => {
  const a = await work('Session A'); const proposed = await propose([{ workItem: a.workItem, dependencyIds: [] }]); const key = randomUUID();
  const input = { expectedRevisionDigest: proposed.revision.digest, outcome: 'rejected', reason: 'An exact human rejection cannot replay after session loss.' };
  const path = `/api/dependency-plans/${proposed.revision.id}/decisions`;
  await json(await request(path, 'POST', input, alex, key), 201); const before = await truth();
  let armed = false; let expiry = Date.now() + 700; let arrived!: () => void; let release!: () => void;
  const entered = new Promise<void>((resolve) => { arrived = resolve; }); const gate = new Promise<void>((resolve) => { release = resolve; });
  const delayed: Database = { ...database, transaction: (action) => mode === 'logout' ? (async () => { if (armed) { armed = false; arrived(); await gate; } return database.transaction(action); })() : database.transaction((sql) => action({ query: async <T extends Row>(statement: string, values?: unknown[]) => {
    const result = await sql.query<T>(statement, values); if (armed && statement.includes('pg_advisory_xact_lock(hashtext')) { armed = false; await new Promise((resolve) => setTimeout(resolve, Math.max(0, expiry + 30 - Date.now()))); } return result;
  } })) };
  app = await createApp({ ...options(), database: delayed });
  if (mode === 'expiry') { expiry = Date.now() + 700; await database.query('UPDATE sessions SET expires_at=$2 WHERE token_hash=$1', [createHash('sha256').update(alex.slice(alex.indexOf('=') + 1)).digest('hex'), new Date(expiry).toISOString()]); }
  armed = true; const pending = request(path, 'POST', input, alex, key);
  if (mode === 'logout') { await entered; try { await json(await request('/api/auth/session', 'DELETE')); } finally { release(); } }
  expect((await pending).status).toBe(401); expect(await truth()).toEqual(before);
});

async function requestedSuggestion(workItem: WorkItem) {
  const created = await json<{ document: SharedDocument }>(await request('/api/engagements/eng-northstar/documents', 'POST', { title: 'Independent suggestion target', content: '<p>Before selected text after.</p>' }), 201);
  const base = await json<CanonicalDocumentState>(await request(`/api/internal/documents/${created.document.id}/state/initialize`, 'POST', { sessionToken: alex.slice(alex.indexOf('=') + 1) }));
  const selected = proposalInput(base, 7, 20, 'clearer wording'); const observation = await ready(workItem.id);
  const input = { workItemId: workItem.id, expectedWorkRevision: workItem.revision, baseRevision: base.revision, baseStateDigest: base.stateDigest, anchor: selected.anchor, instruction: 'Suggest a clearer replacement within this exact selection.', expectedPrerequisiteBindingDigest: observation.selectionDigest };
  const captured = await json<DocumentSuggestionRequestReceipt>(await request(`/api/documents/${created.document.id}/suggestion-requests`, 'POST', input), 201);
  return { ...captured, document: created.document, base };
}

test('binds planned suggestion target, immutable execution and proposal, preserving its original proof after a new plan', async () => {
  const a = await complete((await work('Suggestion prerequisite A')).workItem); const b = await work('Planned suggestion B');
  let current = (await plan(b.workItem, [a.workItem.id])).workItem;
  const captured = await requestedSuggestion(current);
  expect(captured.target.prerequisiteBinding).toEqual(captured.workItem.prerequisiteBinding);
  const { run } = await json<{ run: DocumentRun }>(await request('/api/internal/runs', 'POST', { workItemId: current.id, expectedRevision: captured.workItem.revision }), 201);
  await json(await request(`/api/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'dependency-suggestion-worker' }));
  const output = await json<{ proposal: LiveDocumentProposal; workItem: WorkItem }>(await request(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'dependency-suggestion-worker', status: 'verifying', summary: 'Synthetic API protocol result; no provider was invoked.', suggestion: { replacement: 'clearer wording', reason: 'A bounded attributed replacement.', targetDigest: captured.target.digest, contextBundleDigest: run.contextBundleDigest }, usage: { costMinor: null } }));
  expect(output.proposal.sourceBinding.execution?.prerequisiteBinding).toEqual(captured.target.prerequisiteBinding);
  current = (await json<{ workItem: WorkItem }>(await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: output.workItem.revision, status: 'rework' }))).workItem;
  current = (await plan(current, [])).workItem;
  expect(current.documentTask).toEqual(captured.workItem.documentTask);
  const observation = await ready(current.id);
  const staleRestart = await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'ready', expectedPrerequisiteBindingDigest: observation.selectionDigest });
  expect(staleRestart.status).toBe(409); expect(await staleRestart.json()).toMatchObject({ error: { code: 'FRESH_SUGGESTION_REQUIRED' } });
  expect((await request(`/api/document-proposals/${output.proposal.id}`, 'GET', undefined, jordan)).status).toBe(200);
  const applied = await json<{ decision: { outcome: string } }>(await request(`/api/document-proposals/${output.proposal.id}/decisions`, 'POST', { expectedProposalDigest: output.proposal.digest, outcome: 'apply', reason: 'Jordan deliberately applies the original attributed proposal after the ordering changed.' }, jordan));
  expect(applied.decision.outcome).toBe('applied');
  expect((await getEntity<SharedDocument>(database, 'document', captured.document.id))?.content).toBe('<p>Before clearer wording after.</p>');
  expect((await latest(current.id)).customerAcceptance).toBe('pending');
});

test.each(['dispatch', 'publication'] as const)('denies ordinary document %s after original prerequisite audience revocation', async (phase) => {
  const a = await complete((await work('Source revocation A')).workItem); const b = await work('Ordinary planned document B');
  const current = (await plan(b.workItem, [a.workItem.id])).workItem; const observation = await ready(current.id);
  const started = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, status: 'ready', expectedPrerequisiteBindingDigest: observation.selectionDigest }));
  const { run } = await json<{ run: DocumentRun }>(await request('/api/internal/runs', 'POST', { workItemId: current.id, expectedRevision: started.workItem.revision }), 201);
  if (phase === 'publication') await json(await request(`/api/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'dependency-document-worker' }));
  await putEntity(database, 'artifact', { ...a.artifact, audience: a.artifact.audience.filter((id) => id !== 'agent-analyst') });
  const before = await truth();
  const denied = phase === 'dispatch' ? await request(`/api/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'dependency-document-worker' }) : await request(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'dependency-document-worker', status: 'verifying', summary: 'An obsolete worker cannot publish after its prerequisite source was revoked.', artifact: { body: 'Do not publish this obsolete output.' }, usage: { costMinor: null } });
  expect(denied.status).toBe(403); expect(await truth()).toEqual(before);
  const budget = await json<{ budget: { consumedRuntimeSeconds: number; consumedGenerations: number; activeReservations: number } }>(await request('/api/engagements/eng-northstar/budget'));
  expect(budget.budget.consumedRuntimeSeconds).toBe(phase === 'publication' ? 120 : 0); expect(budget.budget.consumedGenerations).toBe(phase === 'publication' ? 1 : 0); expect(budget.budget.activeReservations).toBe(1);
  expect((await getEntity<DocumentRun>(database, 'run', run.id))?.prerequisiteBinding).toEqual(started.workItem.prerequisiteBinding);
});

test('removed predecessor IDs remain protected in historical plan detail and cached decision receipts', async () => {
  const message = await json<{ message: { id: string } }>(await request('/api/channels/channel-engineering/messages', 'POST', { body: 'Original prerequisite source whose channel can later revoke access.' }), 201);
  const a = await work('Removed private predecessor', message.message.id); const b = await work('Still-visible work after edge removal');
  const initial = await plan(b.workItem, [a.workItem.id]); const removal = await propose([{ workItem: initial.workItem, dependencyIds: [] }]);
  const key = randomUUID(); const path = `/api/dependency-plans/${removal.revision.id}/decisions`;
  const input = { expectedRevisionDigest: removal.revision.digest, outcome: 'accepted', reason: 'Jordan explicitly removes this former dependency.' };
  await json(await request(path, 'POST', input, jordan, key), 201);
  const room = (await getEntity<Channel>(database, 'channel', 'channel-engineering'))!;
  await putEntity(database, 'channel', { ...room, memberIds: room.memberIds.filter((id) => id !== 'human-jordan') });
  expect((await request(`/api/work-items/${b.workItem.id}/readiness`, 'GET', undefined, jordan)).status).toBe(200);
  expect((await request(`/api/dependency-plans/${removal.revision.id}`, 'GET', undefined, jordan)).status).toBe(403);
  const before = await truth(); expect((await request(path, 'POST', input, jordan, key)).status).toBe(403); expect(await truth()).toEqual(before);
  const listed = await json<{ plans: DependencyPlanDetail[] }>(await request('/api/engagements/eng-northstar/dependency-plans', 'GET', undefined, jordan));
  expect(listed.plans.some((entry) => entry.revision.id === removal.revision.id)).toBe(false);
});


test.each(Object.keys(documentProfiles) as DocumentProfile[])('retains exact %s acceptance when its output becomes a reviewed prerequisite', async profile => {
  const accepted = await acceptRequirement(publicRequest, 'eng-northstar');
  const { workItem: proposed } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Discipline predecessor', documentProfile: profile, assigneeId: 'agent-analyst' }), 201);
  const { workItem: parent } = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${proposed.id}/requirements`, 'POST', { expectedRevision: proposed.revision, requirements: [accepted.requirementRef] }));
  const report = disciplineTemplate(profile, 'Reviewed predecessor deliverable');
  for (const section of report.sections) section.claims = [{ kind: 'observation', text: 'The attached accepted business condition states the outcome to verify.', citations: [{ kind: 'artifact', id: accepted.artifact.id, revision: accepted.artifact.sourceRevision, digest: accepted.artifact.digest }] }];
  const published = await json<{ artifact: ArtifactVersion; workItem: WorkItem }>(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: parent.id, expectedRevision: parent.revision, body: JSON.stringify(report), mediaType: disciplineMediaType }), 201);
  const { evidence: review } = await json<{ evidence: Evidence }>(await request(`/api/work-items/${parent.id}/evidence`, 'POST', { artifactVersionId: published.artifact.id, requirementVersion: accepted.version.id, environment: 'independent-discipline-review', evaluatorVersion: 'human-review@1', result: 'passed', summary: 'The independent reviewer checked the exact discipline candidate and business condition.', disciplineReview: { profile, checks: documentProfiles[profile].checks.map(check => ({ id: check.id, result: 'passed', notes: 'Inspected the exact source-backed claim and its stated scope.' })) } }, jordan), 201);
  const completed = await json<{ workItem: WorkItem; decision: Decision }>(await request(`/api/work-items/${parent.id}/decisions`, 'POST', { expectedRevision: published.workItem.revision, artifactVersionId: published.artifact.id, evidenceIds: [review.id], outcome: 'accepted', reason: 'The exact independently reviewed discipline outcome is accepted.' }), 201);
  const next = await work('Next multidisciplinary task', undefined, accepted);
  const planned = await plan(next.workItem, [parent.id]); const observation = await ready(next.workItem.id);
  expect(observation.status).toBe('ready'); expect(observation.prerequisites[0]?.acceptance?.work.documentProfile).toBe(profile);
  const downstream = await candidate(planned.workItem);
  const receipt = await json<{ binding: PrerequisiteAcceptanceBinding }>(await request(`/api/prerequisite-bindings/${downstream.artifact.prerequisiteBinding!.id}`));
  expect(receipt.binding.selection.prerequisites[0]?.work.documentProfile).toBe(profile);
  // Later predecessor ownership cannot rewrite the originally independent discipline acceptance.
  await putEntity(database, 'work', { ...completed.workItem, revision: completed.workItem.revision + 1, assignee: { id: 'human-jordan', kind: 'human' } });
  expect((await request(`/api/artifacts/${downstream.artifact.id}`, 'GET', undefined, jordan)).status).toBe(200);
  // Retained validation still needs its exact rubric, even though the parent is no longer consulted as current work.
  await putEntity(database, 'evidence', { ...review, disciplineReview: undefined });
  const denied = await request(`/api/artifacts/${downstream.artifact.id}`, 'GET', undefined, jordan);
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'ACCEPTANCE_REQUIRED' } });
});
