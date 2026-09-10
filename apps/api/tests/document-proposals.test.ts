import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '@coform/persistence';
import { decodeCanonical } from '@coform/document-sync/canonical';
import { proposalPayload, type ArtifactVersion, type DocumentProposalDetail, type LiveDocumentProposal, type SharedDocument, type WorkItem } from '@coform/contracts';
import { createApp } from '../src/app.js';
import type { CanonicalDocumentState } from '../src/document-state.js';
import { syntheticAgentSession, proposalInput } from './fixtures/proposals.js';
import { selectAcceptedRequirement } from './fixtures/requirements.js';

const origin = 'http://localhost:5173'; const serviceToken = 'proposals-service-token';
const schema = `coform_proposals_${randomUUID().replaceAll('-', '')}`;
let database: Database; let app: Awaited<ReturnType<typeof createApp>>;
let alex: string; let jordan: string; let agent: string;
const options = () => ({ database, webOrigin: origin, serviceToken, sessionTokens: { 'proposals-alex-token': 'human-alex', 'proposals-jordan-token': 'human-jordan' } });
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(`/api${path}`, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(id: string, method = 'GET', body?: unknown, cookie = alex, initialize = false) {
  const sessionToken = cookie.slice(cookie.indexOf('=') + 1);
  return app.request(`/api/internal/documents/${id}/state${initialize ? '/initialize' : ''}`, { method, headers: { Authorization: `Bearer ${serviceToken}`, 'x-coform-session': sessionToken, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify({ sessionToken, ...(body as object) }) }) });
}
async function createDocument(content = '<p>Before selected text after.</p>') {
  const response = await request('/engagements/eng-northstar/documents', 'POST', { title: 'Proposed shared draft', content });
  expect(response.status).toBe(201); return (await response.json() as { document: SharedDocument }).document;
}
async function initialized(document: SharedDocument): Promise<CanonicalDocumentState> {
  const response = await internal(document.id, 'POST', {}, alex, true); expect(response.status).toBe(200); return await response.json() as CanonicalDocumentState;
}
async function createProposal(document: SharedDocument, state: CanonicalDocumentState, cookie = agent, key = randomUUID(), replacement = 'improved wording'): Promise<LiveDocumentProposal> {
  const response = await request(`/documents/${document.id}/proposals`, 'POST', proposalInput(state, 7, 20, replacement), cookie, key);
  expect(response.status).toBe(201); return (await response.json() as { proposal: LiveDocumentProposal }).proposal;
}
async function decide(proposal: LiveDocumentProposal, outcome: 'apply' | 'reject' = 'apply', cookie = jordan, key = randomUUID()) {
  return request(`/document-proposals/${proposal.id}/decisions`, 'POST', { expectedProposalDigest: proposal.digest, outcome, reason: 'A deliberate human decision on this exact draft suggestion.' }, cookie, key);
}
async function edit(document: SharedDocument, state: CanonicalDocumentState, action: (text: Y.XmlText) => void, cookie = alex) {
  const ydoc = decodeCanonical(state.updateBase64);
  try {
    action((ydoc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText);
    const response = await internal(document.id, 'PUT', { updateBase64: Buffer.from(Y.encodeStateAsUpdate(ydoc)).toString('base64') }, cookie);
    expect(response.status).toBe(200); return await response.json() as CanonicalDocumentState;
  } finally { ydoc.destroy(); }
}
beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
beforeEach(async () => {
  await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
  app = await createApp(options());
  async function login(token: string) { const response = await request('/auth/session', 'POST', { token }, ''); expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!; }
  alex = await login('proposals-alex-token'); jordan = await login('proposals-jordan-token'); agent = await syntheticAgentSession(database);
});
afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

test('records an agent suggestion without editing, then applies once with separate author and reviewer attribution', async () => {
  const document = await createDocument(); const base = await initialized(document);
  const accepted = await request(`/documents/${document.id}/accept`, 'POST', { expectedRevision: base.revision });
  const originalArtifact = (await accepted.json() as { artifact: ArtifactVersion }).artifact;
  const proposal = await createProposal(document, base);
  expect(proposal.author).toEqual({ id: 'agent-analyst', kind: 'agent' }); expect(proposal.sourceBinding.documentAudience).toBeUndefined();
  expect((await getEntity<SharedDocument>(database, 'document', document.id))?.revision).toBe(base.revision);
  const key = randomUUID(); const applied = await decide(proposal, 'apply', jordan, key);
  expect(applied.status).toBe(200); const result = await applied.json() as DocumentProposalDetail;
  expect(result.decision?.outcome).toBe('applied'); expect(result.application).toMatchObject({ author: proposal.author, appliedBy: { id: 'human-jordan', kind: 'human' }, before: { revision: base.revision }, after: { revision: base.revision + 1 } });
  const saved = await getEntity<SharedDocument>(database, 'document', document.id);
  expect(saved).toMatchObject({ content: '<p>Before improved wording after.</p>', updatedBy: proposal.author, appliedProposalIds: [proposal.id], acceptedArtifactId: originalArtifact.id });
  expect(saved?.contributors?.map((actor) => actor.id)).toEqual(['human-alex', 'agent-analyst']);
  expect((await getEntity<ArtifactVersion>(database, 'artifact', originalArtifact.id))?.body).toBe(originalArtifact.body);
  expect(await (await decide(proposal, 'apply', jordan, key)).json()).toEqual(result);
  expect((await decide(proposal)).status).toBe(409);
  expect(await (await request(`/document-proposals/${proposal.id}`)).json()).toEqual(result);
  expect((await listEntities(database, 'document-proposal-decision'))).toHaveLength(1); expect((await listEntities(database, 'document-proposal-application'))).toHaveLength(1);
  const version = await request(`/documents/${document.id}/accept`, 'POST', { expectedRevision: saved!.revision });
  expect((await version.json() as { artifact: ArtifactVersion }).artifact.appliedProposalIds).toEqual([proposal.id]);
});

test('preserves outside edits and stores a stale immutable decision for recreated interior characters', async () => {
  const document = await createDocument(); const base = await initialized(document); const proposal = await createProposal(document, base);
  await edit(document, base, (text) => text.insert(0, 'Outside: '));
  expect((await decide(proposal)).status).toBe(200);
  expect((await getEntity<SharedDocument>(database, 'document', document.id))?.content).toBe('<p>Outside: Before improved wording after.</p>');
  const other = await createDocument(); const otherBase = await initialized(other); const stale = await createProposal(other, otherBase);
  const changed = await edit(other, otherBase, (text) => { text.delete(10, 1); text.insert(10, 'e'); });
  expect(changed.content).toBe(otherBase.content);
  const key = randomUUID(); const response = await decide(stale, 'apply', jordan, key);
  expect(response.status).toBe(200); const result = await response.json() as DocumentProposalDetail;
  expect(result.decision).toMatchObject({ outcome: 'stale', observedRevision: changed.revision }); expect(result.application).toBeUndefined();
  expect((await getEntity<SharedDocument>(database, 'document', other.id))?.revision).toBe(changed.revision);
  expect(await (await decide(stale, 'apply', jordan, key)).json()).toEqual(result);
  expect((await decide(stale, 'reject')).status).toBe(409);
});

test('requires an exact base and human decision, rejects spoofed metadata, and permits one concurrent decision', async () => {
  const document = await createDocument(); const base = await initialized(document); const input = proposalInput(base, 7, 20, 'new wording');
  expect((await request(`/documents/${document.id}/proposals`, 'POST', { ...input, author: { id: 'human-jordan', kind: 'human' } }, agent)).status).toBe(400);
  expect((await request(`/documents/${document.id}/proposals`, 'POST', { ...input, sourceBinding: {} }, agent)).status).toBe(400);
  expect((await request(`/documents/${document.id}/proposals`, 'POST', { ...input, baseStateDigest: '0'.repeat(64) }, agent)).status).toBe(409);
  expect((await request(`/documents/${document.id}/proposals`, 'POST', { ...input, replacement: input.anchor.expectedText }, agent)).status).toBe(400);
  const proposal = await createProposal(document, base);
  await edit(document, base, (text) => text.insert(text.length, ' Outside.'));
  const oldBase = await request(`/documents/${document.id}/proposals`, 'POST', input, agent);
  expect(oldBase.status).toBe(409); expect(await oldBase.json()).toMatchObject({ error: { code: 'STALE_DOCUMENT_BASE' } });
  expect((await decide(proposal, 'apply', agent)).status).toBe(403);
  expect((await request(`/document-proposals/${proposal.id}/decisions`, 'POST', { expectedProposalDigest: '0'.repeat(64), outcome: 'apply', reason: 'Wrong immutable proposal.' }, jordan)).status).toBe(409);
  const responses = await Promise.all([decide(proposal, 'apply'), decide(proposal, 'reject', alex)]);
  expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  expect((await listEntities(database, 'document-proposal-decision'))).toHaveLength(1);
});

test('rejects a current HTML projection that differs from its canonical snapshot before recording a proposal', async () => {
  const document = await createDocument(); const base = await initialized(document);
  const original = (await getEntity<SharedDocument>(database, 'document', document.id))!;
  const input = proposalInput(base, 7, 20, 'Verified canonical wording'); const key = randomUUID();
  await putEntity(database, 'document', { ...original, content: '<p>A mismatched current projection.</p>' });
  const denied = await request(`/documents/${document.id}/proposals`, 'POST', input, agent, key);
  expect(denied.status).toBe(503); expect(await denied.json()).toMatchObject({ error: { code: 'DOCUMENT_STATE_INTEGRITY_FAILURE' } });
  expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
  expect(await database.query("SELECT sequence FROM outbox WHERE event_type='document.proposal-created' AND aggregate_id=$1", [document.id])).toHaveLength(0);
  expect(await database.query('SELECT result FROM command_receipts WHERE actor_id=$1 AND idempotency_key=$2', ['agent-analyst', key])).toHaveLength(0);
  expect((await getEntity<SharedDocument>(database, 'document', document.id))?.revision).toBe(base.revision);
  await putEntity(database, 'document', original);
  const restored = await request(`/documents/${document.id}/proposals`, 'POST', input, agent, key);
  expect(restored.status).toBe(201);
  expect(await listEntities(database, 'document-proposal')).toHaveLength(1);
  expect(await database.query("SELECT sequence FROM outbox WHERE event_type='document.proposal-created' AND aggregate_id=$1", [document.id])).toHaveLength(1);
});

test('rejection preserves the draft and proposal definition, including unknown historic author completeness', async () => {
  const document = await createDocument(); const { contributors: _contributors, attributionComplete: _complete, ...legacy } = document;
  await putEntity(database, 'document', legacy);
  const base = await initialized(document); const proposal = await createProposal(document, base);
  const result = await decide(proposal, 'reject'); expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ decision: { outcome: 'rejected' } });
  expect(await getEntity(database, 'document-proposal', proposal.id)).toEqual(proposal);
  const saved = await getEntity<SharedDocument>(database, 'document', document.id);
  expect(saved?.revision).toBe(base.revision); expect(saved?.attributionComplete).toBeUndefined(); expect(saved?.contributors).toBeUndefined();
  const fresh = await createProposal(document, base);
  expect((await decide(fresh)).status).toBe(200);
  expect((await getEntity<SharedDocument>(database, 'document', document.id))?.attributionComplete).toBe(false);
});

test('retains private proposal visibility after audience widening and refuses to publish into a broader draft', async () => {
  const document = await createDocument(); await putEntity(database, 'document', { ...document, audience: ['human-alex', 'agent-analyst'] });
  const base = await initialized(document); const proposal = await createProposal(document, base);
  const current = await getEntity<SharedDocument>(database, 'document', document.id);
  await putEntity(database, 'document', { ...current!, audience: ['human-alex', 'human-jordan', 'agent-analyst'] });
  expect((await request(`/documents/${document.id}`, 'GET', undefined, jordan)).status).toBe(200);
  expect((await request(`/document-proposals/${proposal.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect(await (await request(`/documents/${document.id}/proposals`, 'GET', undefined, jordan)).json()).toEqual({ proposals: [] });
  const denied = await decide(proposal, 'apply', alex); expect(denied.status).toBe(403); expect(await denied.json()).toMatchObject({ error: { code: 'PUBLICATION_AUDIENCE_DENIED' } });
  expect((await getEntity<SharedDocument>(database, 'document', document.id))?.revision).toBe(base.revision);
  const snapshot = await (await request('/engagements/eng-northstar', 'GET', undefined, jordan)).json() as { events: unknown[] };
  expect(JSON.stringify(snapshot.events)).not.toContain(proposal.id);
});

async function sourcedDocument() {
  const source = await createDocument('<p>Private source.</p>');
  const accepted = await request(`/documents/${source.id}/accept`, 'POST', { expectedRevision: 1 });
  const artifact = (await accepted.json() as { artifact: ArtifactVersion }).artifact;
  const created = await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Linked proposal source', inputArtifactIds: [artifact.id] });
  const work = (await created.json() as { workItem: WorkItem }).workItem;
  const document = await createDocument(); await putEntity(database, 'document', { ...document, workItemId: work.id });
  return { document, work, artifact };
}
test('reauthorizes original sources on cached creation, decision, direct reads and events after current work inputs change', async () => {
  const { document, work, artifact } = await sourcedDocument(); const base = await initialized(document); const createKey = randomUUID();
  const proposal = await createProposal(document, base, jordan, createKey); const decisionKey = randomUUID();
  expect((await decide(proposal, 'reject', jordan, decisionKey)).status).toBe(200);
  await putEntity(database, 'work', { ...work, inputArtifactIds: [] });
  await putEntity(database, 'artifact', { ...artifact, audience: artifact.audience.filter((id) => id !== 'human-jordan') });
  expect((await request(`/documents/${document.id}`, 'GET', undefined, jordan)).status).toBe(200);
  expect((await request(`/document-proposals/${proposal.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/documents/${document.id}/proposals`, 'POST', proposalInput(base, 7, 20, 'improved wording'), jordan, createKey)).status).toBe(403);
  expect((await decide(proposal, 'reject', jordan, decisionKey)).status).toBe(403);
  const snapshot = await (await request('/engagements/eng-northstar', 'GET', undefined, jordan)).json() as { events: unknown[] };
  expect(JSON.stringify(snapshot.events)).not.toContain(proposal.id);
});

test('carries applied proposal lineage into later suggestions and immutable artifacts, denying revoked original inputs', async () => {
  const { document, work, artifact } = await sourcedDocument(); const base = await initialized(document); const first = await createProposal(document, base);
  expect((await decide(first)).status).toBe(200);
  const current = await (await internal(document.id)).json() as CanonicalDocumentState;
  const nextInput = proposalInput(current, 7, 23, 'another refinement');
  const response = await request(`/documents/${document.id}/proposals`, 'POST', nextInput, agent);
  expect(response.status).toBe(201); const second = (await response.json() as { proposal: LiveDocumentProposal }).proposal;
  expect(second.sourceBinding.appliedProposalIds).toEqual([first.id]);
  expect((await decide(second)).status).toBe(200);
  const accepted = await request(`/documents/${document.id}/accept`, 'POST', { expectedRevision: current.revision + 1 });
  expect(accepted.status).toBe(200); const version = (await accepted.json() as { artifact: ArtifactVersion }).artifact;
  expect(version.appliedProposalIds).toEqual([first.id, second.id]);
  await putEntity(database, 'work', { ...work, inputArtifactIds: [] });
  await putEntity(database, 'artifact', { ...artifact, audience: artifact.audience.filter((id) => id !== 'human-jordan') });
  expect((await request(`/documents/${document.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/artifacts/${version.id}`, 'GET', undefined, jordan)).status).toBe(403);
  expect((await request(`/document-proposals/${second.id}`, 'GET', undefined, jordan)).status).toBe(403);
  const saved = await getEntity<SharedDocument>(database, 'document', document.id);
  await putEntity(database, 'document', { ...saved!, appliedProposalIds: [] });
  expect((await request(`/artifacts/${version.id}`, 'GET', undefined, jordan)).status).toBe(403);
  const snapshot = await (await request('/engagements/eng-northstar', 'GET', undefined, jordan)).json() as { events: unknown[] };
  expect(JSON.stringify(snapshot.events)).not.toContain(version.id);
  expect(JSON.stringify(snapshot.events)).not.toContain(second.id);
});

test('fails closed on a linked source graph containing an earlier artifact of the same mutable document', async () => {
  const document = await createDocument(); const base = await initialized(document);
  const accepted = await request(`/documents/${document.id}/accept`, 'POST', { expectedRevision: base.revision });
  const artifact = (await accepted.json() as { artifact: ArtifactVersion }).artifact;
  const created = await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Historical self-source fixture', inputArtifactIds: [artifact.id] });
  expect(created.status).toBe(201); const work = (await created.json() as { workItem: WorkItem }).workItem;
  const current = await getEntity<SharedDocument>(database, 'document', document.id);
  await putEntity(database, 'document', { ...current!, workItemId: work.id });
  expect((await request(`/documents/${document.id}`)).status).toBe(403);
  expect((await request(`/documents/${document.id}/proposals`, 'POST', proposalInput(base, 7, 20, 'replacement'), agent)).status).toBe(403);
  expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
});

test('fails closed on corrupt proposal digests and cycles in inherited immutable source bindings', async () => {
  const document = await createDocument(); const base = await initialized(document); const proposal = await createProposal(document, base);
  await putEntity(database, 'document-proposal', { ...proposal, reason: 'Changed after signing.' });
  expect((await request(`/document-proposals/${proposal.id}`)).status).toBe(503);
  expect((await decide(proposal)).status).toBe(503);
  const cyclic = { ...proposal, sourceBinding: { appliedProposalIds: [proposal.id] } };
  cyclic.digest = createHash('sha256').update(proposalPayload(cyclic)).digest('hex');
  await putEntity(database, 'document-proposal', cyclic);
  expect((await request(`/document-proposals/${proposal.id}`)).status).toBe(403);
  expect((await getEntity<SharedDocument>(database, 'document', document.id))?.revision).toBe(base.revision);
});

test('preserves the same authorization walk through retained business conditions instead of resetting cycle bounds', async () => {
  const document = await createDocument(); const base = await initialized(document); const proposal = await createProposal(document, base);
  const accepted = await request(`/documents/${document.id}/accept`, 'POST', { expectedRevision: base.revision });
  const artifact = (await accepted.json() as { artifact: ArtifactVersion }).artifact;
  const created = await request('/engagements/eng-northstar/work-items', 'POST', { title: 'Condition source-cycle fixture' });
  expect(created.status).toBe(201); const work = (await created.json() as { workItem: WorkItem }).workItem;
  const selected = await selectAcceptedRequirement((path, method, body) => request(path.slice(4), method, body), work, { sourceArtifactId: artifact.id });
  const cyclic = { ...proposal, sourceBinding: { work: { id: work.id, revision: selected.workItem.revision, inputArtifacts: [], businessBinding: selected.workItem.businessBinding! } } };
  cyclic.digest = createHash('sha256').update(proposalPayload(cyclic)).digest('hex');
  await putEntity(database, 'document-proposal', cyclic);
  const current = await getEntity<SharedDocument>(database, 'document', document.id);
  await putEntity(database, 'document', { ...current!, appliedProposalIds: [proposal.id] });
  expect((await request(`/documents/${document.id}`)).status).toBe(403);
  expect((await request(`/document-proposals/${proposal.id}`)).status).toBe(403);
});

test('rechecks a queued proposer logout and reviewer expiry inside the command transaction', async () => {
  const document = await createDocument(); const base = await initialized(document); const proposal = await createProposal(document, base);
  async function queued(command: () => Promise<Response>, revoke: () => Promise<unknown>) {
    let armed = false; let arrived!: () => void; let resume!: () => void;
    const waiting = new Promise<void>((resolve) => { arrived = resolve; });
    const released = new Promise<void>((resolve) => { resume = resolve; });
    const delayed: Database = { ...database, transaction: async (action) => {
      if (armed) { armed = false; arrived(); await released; }
      return database.transaction(action);
    } };
    app = await createApp({ ...options(), database: delayed }); armed = true;
    const pending = command();
    try { await waiting; await revoke(); } finally { resume(); }
    const response = await pending; expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: 'SESSION_EXPIRED' } });
  }
  const tokenHash = (cookie: string) => createHash('sha256').update(cookie.slice(cookie.indexOf('=') + 1)).digest('hex');
  await queued(() => request(`/documents/${document.id}/proposals`, 'POST', proposalInput(base, 7, 20, 'Logged-out suggestion'), alex),
    () => database.query('DELETE FROM sessions WHERE token_hash=$1', [tokenHash(alex)]));
  await queued(() => decide(proposal, 'apply', jordan),
    () => database.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [tokenHash(jordan)]));
  expect(await listEntities(database, 'document-proposal')).toHaveLength(1);
  expect(await listEntities(database, 'document-proposal-decision')).toHaveLength(0);
  expect((await getEntity<SharedDocument>(database, 'document', document.id))?.revision).toBe(base.revision);
});

test('uses actual elapsed session expiry after the SQL transaction has already begun', async () => {
  const document = await createDocument(); const base = await initialized(document);
  let armed = false; let expiry = 0;
  const delayed: Database = { ...database, transaction: (action) => database.transaction((sql) => action({
    query: async <T extends Row>(statement: string, parameters?: unknown[]): Promise<T[]> => {
      const result = await sql.query<T>(statement, parameters);
      if (armed && statement.includes('pg_advisory_xact_lock(hashtext')) {
        armed = false;
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, expiry + 50 - Date.now())));
      }
      return result;
    },
  })) };
  app = await createApp({ ...options(), database: delayed });
  expiry = Date.now() + 1_000;
  await database.query('UPDATE sessions SET expires_at=$2 WHERE token_hash=$1', [createHash('sha256').update(alex.slice(alex.indexOf('=') + 1)).digest('hex'), new Date(expiry).toISOString()]);
  armed = true;
  const result = await request(`/documents/${document.id}/proposals`, 'POST', proposalInput(base, 7, 20, 'Expired while queued'), alex);
  expect(armed).toBe(false); expect(result.status).toBe(401);
  expect(await result.json()).toMatchObject({ error: { code: 'SESSION_EXPIRED' } });
  expect(await listEntities(database, 'document-proposal')).toHaveLength(0);
});
