import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '@coform/persistence';
import { decodeCanonical } from '@coform/document-sync/canonical';
import type { ArtifactVersion, ContextBundle, DocumentRun, DocumentSuggestionDetail, DocumentSuggestionRequestReceipt, LiveDocumentProposal, SharedDocument, WorkItem } from '@coform/contracts';
import { createApp } from '../src/app.js';
import { createDocumentSuggestionFixture, SUGGESTION_TEST_LIMITS } from './fixtures/document-suggestions.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';
import { proposalInput } from './fixtures/proposals.js';
import type { CanonicalDocumentState } from '../src/document-state.js';

const origin = 'http://localhost:5173'; const serviceToken = 'suggestion-protocol-service';
const schema = `coform_suggestions_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let alex: string; let jordan: string; let morgan: string;
const options = () => ({ database, webOrigin: origin, serviceToken, providersConfigured: true, executionLimits: SUGGESTION_TEST_LIMITS, sessionTokens: { 'suggest-alex-token': 'human-alex', 'suggest-jordan-token': 'human-jordan', 'suggest-morgan-token': 'human-morgan' } });
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(path: string, method = 'GET', body?: unknown, key = randomUUID()) {
  return app.request(path, { method, headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const token = (cookie = alex) => cookie.slice(cookie.indexOf('=') + 1);
async function json<T>(result: Response, status = 200): Promise<T> { const value = await result.json(); expect(result.status, JSON.stringify(value)).toBe(status); return value as T; }
async function fixture(extra?: string[]) { return createDocumentSuggestionFixture({ human: request, internal, sessionToken: token(), ...(extra ? { additionalInputArtifactIds: extra } : {}) }); }
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function admit(f: Fixture, key = randomUUID()) { return json<{ run: DocumentRun; work: WorkItem }>(await internal('/api/internal/runs', 'POST', { workItemId: f.workItem.id, expectedRevision: f.workItem.revision }, key), 201); }
async function dispatch(run: DocumentRun, workerId = 'worker-synthetic') { return json<{ run: DocumentRun }>(await internal(`/api/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId })); }
async function result(f: Fixture, run: DocumentRun, key = randomUUID(), workerId = 'worker-synthetic') {
  return internal(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId, status: 'verifying', summary: 'Synthetic injected protocol result; no provider was called.', suggestion: { replacement: 'clearer wording', reason: 'An isolated synthetic result for the exact captured selection.', targetDigest: f.target.digest, contextBundleDigest: run.contextBundleDigest }, runtime: 'synthetic-api-protocol', usage: { costMinor: null } }, key);
}
async function edit(f: Fixture, action: (text: Y.XmlText) => void) {
  const document = decodeCanonical(f.base.updateBase64);
  try {
    action((document.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText);
    return json(await internal(`/api/internal/documents/${f.document.id}/state`, 'PUT', { sessionToken: token(), updateBase64: Buffer.from(Y.encodeStateAsUpdate(document)).toString('base64') }));
  } finally { document.destroy(); }
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp(options());
  async function login(value: string) { const response = await request('/api/auth/session', 'POST', { token: value }, ''); expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!; }
  alex = await login('suggest-alex-token'); jordan = await login('suggest-jordan-token'); morgan = await login('suggest-morgan-token');
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('captures an immutable saved selection before admission and exposes exact target-to-run identity', async () => {
  const f = await fixture();
  expect(f.target.workRevision).toBe(f.workItem.revision); expect(f.workItem.documentTask).toEqual({ kind: 'suggest-document', targetId: f.target.id, targetDigest: f.target.digest });
  expect(await listEntities(database, 'run')).toHaveLength(0);
  const before = await json<DocumentSuggestionDetail>(await request(`/api/document-suggestion-requests/${f.target.id}`));
  expect(before.target).toEqual(f.target); expect(before.run).toBeUndefined();
  expect((await request(`/api/document-suggestion-requests/${f.target.id}`, 'GET', undefined, morgan)).status).toBe(403);
  const { run } = await admit(f);
  const after = await json<DocumentSuggestionDetail>(await request(`/api/document-suggestion-requests/${f.target.id}`));
  expect(after.run?.id).toBe(run.id); expect(after.run?.documentTask).toEqual(f.workItem.documentTask);
  const current = await json<{ target: Fixture['target']; bundle: { sources: Array<{ id: string; body: string }> } }>(await internal(`/api/internal/runs/${run.id}`));
  expect(current.target).toEqual(f.target); expect(current.bundle.sources.some((source) => source.id === f.condition.artifact.id)).toBe(true);
  expect(current.bundle.sources.some((source) => source.id === f.condition.sourceArtifactId)).toBe(true);
});

test('publishes exactly one proposal after bounded dispatch without changing draft, accepted artifact or candidate', async () => {
  const f = await fixture();
  const accepted = await json<{ artifact: ArtifactVersion }>(await request(`/api/documents/${f.document.id}/accept`, 'POST', { expectedRevision: f.base.revision }));
  await edit(f, (text) => text.insert(0, 'Outside: '));
  const { run } = await admit(f); await dispatch(run);
  const key = randomUUID(); const published = await json<{ run: DocumentRun; workItem: WorkItem; proposal: LiveDocumentProposal }>(await result(f, run, key));
  expect(published.run.outputProposalId).toBe(published.proposal.id); expect(published.run.outputDocumentId).toBeUndefined();
  expect(published.workItem.status).toBe('waiting-for-decision'); expect(published.workItem.customerAcceptance).toBe('pending'); expect(published.workItem.artifactVersionId).toBe(f.workItem.artifactVersionId);
  expect(published.proposal.author).toEqual({ id: 'agent-analyst', kind: 'agent' });
  expect(published.proposal.sourceBinding.execution).toMatchObject({ runId: run.id, attemptId: run.attemptId, targetId: f.target.id, targetDigest: f.target.digest });
  expect((await getEntity<SharedDocument>(database, 'document', f.document.id))?.content).toBe('<p>Outside: Before selected text after.</p>');
  expect((await getEntity<ArtifactVersion>(database, 'artifact', accepted.artifact.id))?.body).toBe(accepted.artifact.body);
  expect(await json(await result(f, run, key))).toEqual(published); expect((await result(f, run)).status).toBe(409);
  expect(await listEntities(database, 'document-proposal')).toHaveLength(1);
  const budget = await json<{ budget: { consumedRuntimeSeconds: number; consumedGenerations: number; activeReservations: number; unknownUsage: boolean } }>(await request('/api/engagements/eng-northstar/budget'));
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 0, unknownUsage: true });
  const apply = await request(`/api/document-proposals/${published.proposal.id}/decisions`, 'POST', { expectedProposalDigest: published.proposal.digest, outcome: 'apply', reason: 'Human reviews this exact captured proposal.' }, jordan);
  expect(apply.status).toBe(200); expect((await getEntity<SharedDocument>(database, 'document', f.document.id))?.content).toBe('<p>Outside: Before clearer wording after.</p>');
});

test('checks selection before dispatch but retains an audited stale proposal if its interior changes during invocation', async () => {
  const f = await fixture(); const { run } = await admit(f); await dispatch(run);
  await edit(f, (text) => { text.delete(10, 1); text.insert(10, 'e'); });
  const published = await json<{ proposal: LiveDocumentProposal }>(await result(f, run));
  const applied = await json<{ decision: { outcome: string } }>(await request(`/api/document-proposals/${published.proposal.id}/decisions`, 'POST', { expectedProposalDigest: published.proposal.digest, outcome: 'apply', reason: 'Review after an interior edit.' }, jordan));
  expect(applied.decision.outcome).toBe('stale'); expect((await getEntity<SharedDocument>(database, 'document', f.document.id))?.content).toBe(f.base.content);
});

test('denies incorrect grant operations, missing targets, other workers and old fences', async () => {
  const f = await fixture(); const { run } = await admit(f);
  const grant = (await getEntity<{ id: string; scope: WorkItem['scope']; operations: string[]; targetIds: string[] }>(database, 'grant', run.grantId))!;
  await putEntity(database, 'grant', { ...grant, operations: ['prepare-document'] });
  expect((await internal(`/api/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'worker-synthetic' })).status).toBe(403);
  await putEntity(database, 'grant', { ...grant, targetIds: [f.workItem.id] });
  expect((await internal(`/api/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'worker-synthetic' })).status).toBe(409);
  await putEntity(database, 'grant', grant); await dispatch(run);
  expect((await result(f, run, randomUUID(), 'other-worker')).status).not.toBe(200);
  const current = (await getEntity<WorkItem>(database, 'work', f.workItem.id))!;
  expect((await request(`/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, assigneeId: 'human-alex', reason: 'Human takes over before publication.' })).status).toBe(200);
  expect((await result(f, run)).status).not.toBe(200); expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
});

test('blocks an unconfigured provider before dispatch and releases its undispatched reservation without charges', async () => {
  app = await createApp({ ...options(), providersConfigured: false });
  const f = await fixture(); const { run } = await admit(f);
  const denied = await internal(`/api/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'worker-synthetic' });
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'BUDGET_EXHAUSTED' } });
  await json(await internal(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'worker-synthetic', status: 'blocked', summary: 'Model execution is not configured; no provider invocation occurred.' }));
  const budget = await json<{ budget: { consumedRuntimeSeconds: number; consumedGenerations: number; activeReservations: number; unknownUsage: boolean } }>(await request('/api/engagements/eng-northstar/budget'));
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 0, consumedGenerations: 0, activeReservations: 0, unknownUsage: false }); expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
});

test('retains additional execution sources through proposal, applied draft, events and cached checkpoint reads', async () => {
  const source = await json<{ document: SharedDocument }>(await request('/api/engagements/eng-northstar/documents', 'POST', { title: 'Additional original context', content: '<p>Original execution-only private material.</p>' }), 201);
  const accepted = await json<{ artifact: ArtifactVersion }>(await request(`/api/documents/${source.document.id}/accept`, 'POST', { expectedRevision: 1 }));
  const f = await fixture([accepted.artifact.id]); const { run } = await admit(f); await dispatch(run);
  const key = randomUUID(); const published = await json<{ proposal: LiveDocumentProposal }>(await result(f, run, key));
  expect(published.proposal.sourceBinding.contextBundle).toBeUndefined(); expect(published.proposal.sourceBinding.execution?.contextBundle.id).toBe(run.contextBundleId);
  await json(await request(`/api/document-proposals/${published.proposal.id}/decisions`, 'POST', { expectedProposalDigest: published.proposal.digest, outcome: 'apply', reason: 'Apply while all original sources are authorized.' }, jordan));
  const work = (await getEntity<WorkItem>(database, 'work', f.workItem.id))!;
  await putEntity(database, 'work', { ...work, inputArtifactIds: [] });
  await putEntity(database, 'artifact', { ...accepted.artifact, audience: accepted.artifact.audience.filter((id) => id !== 'human-jordan' && id !== 'agent-analyst') });
  expect((await request(`/api/document-proposals/${published.proposal.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/api/documents/${f.document.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await result(f, run, key)).status).toBe(403);
  const events = await json<{ events: unknown[] }>(await request('/api/engagements/eng-northstar', 'GET', undefined, jordan));
  expect(JSON.stringify(events.events)).not.toContain(published.proposal.id);
});

test('keeps a published proposal readable and applicable after handoff and archived execution fencing', async () => {
  const f = await fixture(); const { run } = await admit(f); await dispatch(run);
  const published = await json<{ proposal: LiveDocumentProposal; workItem: WorkItem }>(await result(f, run));
  await json(await request(`/api/work-items/${f.workItem.id}`, 'PATCH', { expectedRevision: published.workItem.revision, assigneeId: 'human-alex', reason: 'A human now owns subsequent work; the original suggestion remains reviewable.' }));
  // Historical run/grant state is deliberately changed without altering the
  // separately immutable admission record or any original source authority.
  const archived = (await getEntity<DocumentRun>(database, 'run', run.id))!;
  await putEntity(database, 'run', { ...archived, status: 'cancelled', fencingGeneration: archived.fencingGeneration + 1 });
  const grant = (await getEntity<{ id: string; scope: WorkItem['scope']; generation: number }>(database, 'grant', run.grantId))!;
  await putEntity(database, 'grant', { ...grant, generation: grant.generation + 1, revokedAt: new Date().toISOString() });
  const detail = await json<{ proposal: LiveDocumentProposal }>(await request(`/api/document-proposals/${published.proposal.id}`, 'GET', undefined, jordan));
  expect(detail.proposal).toEqual(published.proposal);
  const applied = await json<{ decision: { outcome: string } }>(await request(`/api/document-proposals/${published.proposal.id}/decisions`, 'POST', { expectedProposalDigest: published.proposal.digest, outcome: 'apply', reason: 'Review the original immutable suggestion after execution has stopped.' }, jordan));
  expect(applied.decision.outcome).toBe('applied');
  expect((await getEntity<SharedDocument>(database, 'document', f.document.id))?.content).toBe('<p>Before clearer wording after.</p>');
  expect((await request(`/api/documents/${f.document.id}`, 'GET', undefined, jordan)).status).toBe(200);
});

test('denies a stale selection before dispatch without charging and requires a fresh request instead of generic Ready', async () => {
  const f = await fixture(); const { run } = await admit(f);
  await edit(f, (text) => { text.delete(10, 1); text.insert(10, 'e'); });
  const denied = await internal(`/api/internal/runs/${run.id}/dispatch`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'worker-synthetic' });
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'STALE_ANCHOR' } });
  const blocked = await json<{ workItem: WorkItem }>(await internal(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'worker-synthetic', status: 'blocked', summary: 'The saved selection changed before invocation; select a fresh span.' }));
  const ready = await request(`/api/work-items/${f.workItem.id}`, 'PATCH', { expectedRevision: blocked.workItem.revision, status: 'ready' });
  expect(ready.status).toBe(409); expect(await ready.json()).toMatchObject({ error: { code: 'FRESH_SUGGESTION_REQUIRED' } });
  expect((await getEntity<WorkItem>(database, 'work', f.workItem.id))?.status).toBe('blocked');
  const budget = await json<{ budget: { consumedRuntimeSeconds: number; consumedGenerations: number; activeReservations: number } }>(await request('/api/engagements/eng-northstar/budget'));
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 0, consumedGenerations: 0, activeReservations: 0 });
  expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
});

test('rechecks elapsed requester session expiry after the command transaction has begun', async () => {
  const f = await fixture(); let armed = false; let expiry = 0;
  const delayed: Database = { ...database, transaction: (action) => database.transaction((sql) => action({
    query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
      const response = await sql.query<T>(statement, parameters);
      if (armed && statement.includes('pg_advisory_xact_lock(hashtext')) {
        armed = false; await new Promise((resolve) => setTimeout(resolve, Math.max(0, expiry + 50 - Date.now())));
      }
      return response;
    },
  })) };
  app = await createApp({ ...options(), database: delayed }); expiry = Date.now() + 1_000;
  await database.query('UPDATE sessions SET expires_at=$2 WHERE token_hash=$1', [createHash('sha256').update(token()).digest('hex'), new Date(expiry).toISOString()]);
  const key = randomUUID(); armed = true;
  const denied = await request(`/api/documents/${f.document.id}/suggestion-requests`, 'POST', { ...f.requestBody, expectedWorkRevision: f.workItem.revision }, alex, key);
  expect(armed).toBe(false); expect(denied.status).toBe(401); expect(await denied.json()).toMatchObject({ error: { code: 'SESSION_EXPIRED' } });
  expect(await listEntities(database, 'document-suggestion-target')).toHaveLength(1);
  expect(await listEntities(database, 'run')).toHaveLength(0);
  expect((await getEntity<WorkItem>(database, 'work', f.workItem.id))?.revision).toBe(f.workItem.revision);
  expect(await database.query('SELECT result FROM command_receipts WHERE actor_id=$1 AND idempotency_key=$2', ['human-alex', key])).toHaveLength(0);
});

test('rejects accepted conditions sourced from the target draft before recording an unapplicable request', async () => {
  const { document } = await json<{ document: SharedDocument }>(await request('/api/engagements/eng-northstar/documents', 'POST', { title: 'Original browser self-source regression', content: '<p>Before selected text after.</p>' }), 201);
  const { artifact } = await json<{ artifact: ArtifactVersion }>(await request(`/api/documents/${document.id}/accept`, 'POST', { expectedRevision: 1 }));
  const base = await json<CanonicalDocumentState>(await internal(`/api/internal/documents/${document.id}/state/initialize`, 'POST', { sessionToken: token() }));
  const { workItem } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Same-target condition', assigneeId: 'agent-analyst' }), 201);
  const selected = await selectAcceptedRequirement(request, workItem, { sourceArtifactId: artifact.id });
  const key = randomUUID(); const selection = proposalInput(base, 7, 20, 'A prospective replacement');
  const denied = await request(`/api/documents/${document.id}/suggestion-requests`, 'POST', { workItemId: workItem.id, expectedWorkRevision: selected.workItem.revision, baseRevision: base.revision, baseStateDigest: base.stateDigest, anchor: selection.anchor, instruction: 'Improve the selected wording.' }, alex, key);
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'UNSUPPORTED_SUGGESTION_SOURCE' } });
  expect(await listEntities(database, 'document-suggestion-target')).toHaveLength(0); expect(await listEntities(database, 'run')).toHaveLength(0);
  expect((await getEntity<WorkItem>(database, 'work', workItem.id))?.revision).toBe(selected.workItem.revision);
  expect((await request(`/api/documents/${document.id}`)).status).toBe(200);
  expect(await database.query("SELECT sequence FROM outbox WHERE event_type='document.suggestion-requested'")).toHaveLength(0);
  expect(await database.query('SELECT result FROM command_receipts WHERE actor_id=$1 AND idempotency_key=$2', ['human-alex', key])).toHaveLength(0);
});

test('rolls back the complete application transaction when later source lineage would make the resulting draft unreadable', async () => {
  const f = await fixture(); const targetSnapshot = await json<{ artifact: ArtifactVersion }>(await request(`/api/documents/${f.document.id}/accept`, 'POST', { expectedRevision: f.base.revision }));
  const { run } = await admit(f); await dispatch(run); const { proposal } = await json<{ proposal: LiveDocumentProposal }>(await result(f, run));
  const sourceArtifact = (await getEntity<ArtifactVersion>(database, 'artifact', f.condition.sourceArtifactId))!;
  const sourceDocument = (await getEntity<SharedDocument>(database, 'document', sourceArtifact.documentId!))!;
  const { workItem: linked } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Later authorized source lineage', inputArtifactIds: [targetSnapshot.artifact.id] }), 201);
  // This fixture introduces a currently acyclic source→work→old target snapshot
  // path after proposal publication. It becomes cyclic only if applied.
  await putEntity(database, 'document', { ...sourceDocument, workItemId: linked.id });
  expect((await request(`/api/document-proposals/${proposal.id}`, 'GET', undefined, jordan)).status).toBe(200);
  const before = (await getEntity<SharedDocument>(database, 'document', f.document.id))!;
  const updates = await database.query('SELECT revision FROM document_updates WHERE document_id=$1', [f.document.id]);
  const events = await database.query('SELECT sequence FROM outbox WHERE aggregate_id=$1', [f.document.id]);
  const key = randomUUID();
  const denied = await request(`/api/document-proposals/${proposal.id}/decisions`, 'POST', { expectedProposalDigest: proposal.digest, outcome: 'apply', reason: 'This prospective application must not commit an unreadable source graph.' }, jordan, key);
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'PUBLICATION_SOURCE_INVALID' } });
  expect(await getEntity(database, 'document', f.document.id)).toEqual(before);
  expect(await database.query('SELECT revision FROM document_updates WHERE document_id=$1', [f.document.id])).toEqual(updates);
  expect(await database.query('SELECT sequence FROM outbox WHERE aggregate_id=$1', [f.document.id])).toEqual(events);
  expect(await listEntities(database, 'document-proposal-decision')).toHaveLength(0); expect(await listEntities(database, 'document-proposal-application')).toHaveLength(0);
  expect(await database.query('SELECT result FROM command_receipts WHERE actor_id=$1 AND idempotency_key=$2', ['human-jordan', key])).toHaveLength(0);
  expect((await request(`/api/documents/${f.document.id}`, 'GET', undefined, jordan)).status).toBe(200);
  expect((await getEntity<ArtifactVersion>(database, 'artifact', targetSnapshot.artifact.id))?.body).toBe(targetSnapshot.artifact.body);
});

test.each([false, true])('retains unknown money and releases a dispatched blocked slot only with observed local stop: %s', async (executionStopped) => {
  const f = await fixture(); const { run } = await admit(f); await dispatch(run);
  const invalid = await internal(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { fencingGeneration: run.fencingGeneration, workerId: 'worker-synthetic', status: 'running', summary: 'A heartbeat cannot assert terminal stop.', executionStopped: true });
  expect(invalid.status).toBe(422); expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_STOP_REPORT' } });
  const key = randomUUID(); const checkpoint = { fencingGeneration: run.fencingGeneration, workerId: 'worker-synthetic', status: 'blocked', summary: executionStopped ? 'The local runtime promise settled; provider cost remains unreported.' : 'The invocation journal is uncertain; local stop has not been observed.', ...(executionStopped ? { executionStopped: true } : {}), usage: { costMinor: null } };
  const stopped = await json(await internal(`/api/internal/runs/${run.id}/checkpoint`, 'POST', checkpoint, key));
  expect(await json(await internal(`/api/internal/runs/${run.id}/checkpoint`, 'POST', checkpoint, key))).toEqual(stopped);
  const budget = await json<{ budget: { consumedRuntimeSeconds: number; consumedGenerations: number; activeReservations: number; unknownUsage: boolean } }>(await request('/api/engagements/eng-northstar/budget'));
  expect(budget.budget).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: executionStopped ? 0 : 1, unknownUsage: true });
  const current = await json<{ reservation: { status: string; moneyStatus: string } }>(await internal(`/api/internal/runs/${run.id}`));
  expect(current.reservation).toMatchObject({ status: executionStopped ? 'reconciled' : 'uncertain', moneyStatus: 'unknown' });
  expect((await internal(`/api/internal/runs/${run.id}/checkpoint`, 'POST', { ...checkpoint, executionStopped: true })).status).toBe(409);
  expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
});

test('reserves instruction and selection capacity without silently omitting mandatory accepted source bodies', async () => {
  const f = await fixture();
  const { document } = await json<{ document: SharedDocument }>(await request('/api/engagements/eng-northstar/documents', 'POST', { title: 'Large mandatory accepted source', content: `<p>${'a'.repeat(55_000)}</p>` }), 201);
  const { artifact } = await json<{ artifact: ArtifactVersion }>(await request(`/api/documents/${document.id}/accept`, 'POST', { expectedRevision: 1 }));
  const selected = await selectAcceptedRequirement(request, f.workItem, { sourceArtifactId: artifact.id });
  const input = { ...f.requestBody, expectedWorkRevision: selected.workItem.revision, instruction: 'i'.repeat(8_000) };
  const denied = await request(`/api/documents/${f.document.id}/suggestion-requests`, 'POST', input);
  expect(denied.status).toBe(409); expect(await denied.json()).toMatchObject({ error: { code: 'ACCEPTANCE_REQUIRED' } });
  expect(await listEntities(database, 'document-suggestion-target')).toHaveLength(1); expect(await listEntities(database, 'run')).toHaveLength(0);
  expect((await getEntity<WorkItem>(database, 'work', f.workItem.id))?.revision).toBe(selected.workItem.revision);
  const receipt = await json<DocumentSuggestionRequestReceipt>(await request(`/api/documents/${f.document.id}/suggestion-requests`, 'POST', { ...input, instruction: 'Improve this selection.' }), 201);
  const { run } = await admit({ ...f, ...receipt });
  const { bundle } = await json<{ bundle: ContextBundle }>(await internal(`/api/internal/runs/${run.id}`));
  expect(bundle.sources.find((source) => source.id === artifact.id)?.body).toBe(artifact.body);
  expect(bundle.sources.find((source) => source.id === selected.artifact.id)?.body).toBe(selected.artifact.body);
  expect(bundle.omissions.some((source) => [artifact.id, selected.artifact.id].includes(source.id))).toBe(false);
  expect(bundle.objective.length + receipt.target.instruction.length + receipt.target.anchor.expectedText.length + bundle.sources.reduce((length, source) => length + source.body.length, 0)).toBeLessThanOrEqual(60_000);
});

test('keeps ordinary preparation and suggestion publication capabilities disjoint', async () => {
  const f = await fixture(); const suggest = await admit(f); await dispatch(suggest.run);
  const { workItem } = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Ordinary preparation compatibility', assigneeId: 'agent-analyst' }), 201);
  const selected = await selectAcceptedRequirement(request, workItem);
  const ready = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${workItem.id}`, 'PATCH', { expectedRevision: selected.workItem.revision, status: 'ready' }));
  const ordinary = await json<{ run: DocumentRun }>(await internal('/api/internal/runs', 'POST', { workItemId: workItem.id, expectedRevision: ready.workItem.revision }), 201); await dispatch(ordinary.run);
  const artifact = await internal(`/api/internal/runs/${suggest.run.id}/checkpoint`, 'POST', { fencingGeneration: suggest.run.fencingGeneration, workerId: 'worker-synthetic', status: 'verifying', summary: 'A suggestion grant cannot publish a replacement draft artifact.', artifact: { body: 'Wrong output operation' } });
  expect(artifact.status).toBe(422); expect(await artifact.json()).toMatchObject({ error: { code: 'INVALID_OUTPUT_OPERATION' } });
  const proposal = await result(f, ordinary.run);
  expect(proposal.status).toBe(422); expect(await proposal.json()).toMatchObject({ error: { code: 'INVALID_OUTPUT_OPERATION' } });
  expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
  expect((await getEntity<DocumentRun>(database, 'run', suggest.run.id))?.status).toBe('running'); expect((await getEntity<DocumentRun>(database, 'run', ordinary.run.id))?.outputDocumentId).toBeUndefined();
});
