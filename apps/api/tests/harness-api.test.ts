import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AttentionInboxSchema, AttentionReceiptSchema, BudgetProjectionSchema, type BudgetReservation, type HarnessApproval, type HarnessSession, type Membership } from '@coform/contracts';
import { createDatabase, getEntity, listEntities, putEntity, type Database } from '@coform/persistence';
import { createApp } from '../src/app.js';
import { northstarScope } from '../src/seed.js';
import type { HarnessApiOptions, HarnessBridgeRequest, HarnessBridgeResponse } from '../src/harness-api.js';

const origin = 'http://localhost:5173';
const tokens = { 'harness-api-alex-token': 'human-alex', 'harness-api-jordan-token': 'human-jordan', 'harness-api-morgan-token': 'human-morgan' };
const serviceToken = 'isolated-harness-service-token';
const root = '/api/engagements/eng-northstar/harness';
const schema = `harness_api_${randomUUID().replaceAll('-', '')}`;
type Receipt = { turnId: string; attemptId: string; deadlineAt: string; status: 'running' | 'stopped' | 'uncertain' | 'not-started'; stoppedAt?: string };
class FakeBridge {
  calls: HarnessBridgeRequest[] = [];
  responses = new Map<string, { input: string; response: HarnessBridgeResponse }>();
  receipts: Receipt[] = [];
  approvals: HarnessApproval[] = [];
  loseResponse = false;
  ready = true;
  scopedListing = false;
  outage = false;
  session: HarnessSession = { id: 'native-session', scope: northstarScope, ownerId: 'human-alex', title: 'Explicit isolated protocol fixture', provider: 'codex', connectionId: 'codex', projectId: 'registered-project', status: 'idle', revision: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastSequence: 0 };
  request = async (input: HarnessBridgeRequest): Promise<HarnessBridgeResponse> => {
    this.calls.push(structuredClone(input));
    if (this.outage) return { status: 503, body: { error: { code: 'FIXTURE_UNAVAILABLE', message: 'Synthetic disconnected bridge' } } };
    if (input.method === 'GET' && input.path === '/catalog') return { status: 200, body: { available: true, connections: [{ id: 'codex', name: 'Synthetic subscription profile', provider: 'codex', status: this.ready ? 'ready' : 'sign-in-required', models: [] }], projects: [{ id: 'registered-project', name: 'Isolated protocol project' }] } };
    if (input.method === 'GET' && input.path === '/sessions') return { status: 200, body: { sessions: this.scopedListing && input.actorId !== this.session.ownerId ? [] : [structuredClone(this.session)] } };
    if (input.method === 'GET' && input.path.startsWith('/sessions/native-session')) return { status: 200, body: { session: structuredClone(this.session), events: [], approvals: structuredClone(this.approvals), hasEarlier: false, firstSequence: 0, lastSequence: 0, executionReceipts: structuredClone(this.receipts) } };
    if (input.method === 'POST' && input.path === '/sessions/native-session/turns') {
      const fingerprint = JSON.stringify(input);
      const retained = this.responses.get(input.idempotencyKey!);
      if (retained) { if (retained.input !== fingerprint) return { status: 409, body: { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Changed fixture intent' } } }; return structuredClone(retained.response); }
      const execution = (input.body as { execution: { attemptId: string; deadlineAt: string } }).execution;
      const turnId = randomUUID(); this.session = { ...this.session, revision: this.session.revision + 1, status: 'running', currentTurnId: turnId };
      this.receipts.push({ turnId, ...execution, status: 'running' });
      const response = { status: 201, body: { session: structuredClone(this.session), turnId } };
      this.responses.set(input.idempotencyKey!, { input: fingerprint, response });
      if (this.loseResponse) { this.loseResponse = false; throw new Error('Synthetic committed response loss'); }
      return response;
    }
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'No fixture operation' } } };
  };
  options(): HarnessApiOptions { return { url: 'http://isolated-harness.invalid', token: serviceToken, request: this.request }; }
  stop(): Receipt {
    const previous = this.receipts[0]!;
    const receipt: Receipt = { ...previous, status: 'stopped', stoppedAt: new Date().toISOString() };
    this.receipts = [receipt]; this.session = { ...this.session, status: 'idle' }; return receipt;
  }
}
let database: Database; let app: Awaited<ReturnType<typeof createApp>>; let fixture: FakeBridge; let alex: string; let jordan: string; let morgan: string;
const options = () => ({ database, sessionTokens: tokens, webOrigin: origin, providersConfigured: false, executionLimits: { runtimeLimitSeconds: 600, generationLimit: 2, concurrencyLimit: 1 }, harness: fixture.options() });
async function login(token: string) {
  const response = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  expect(response.status).toBe(200); return response.headers.get('set-cookie')!.split(';')[0]!;
}
async function request(path: string, method = 'GET', body?: unknown, cookie = alex, key = randomUUID()) {
  return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function internal(path: string, body?: unknown, key: string = randomUUID(), token = serviceToken) {
  return app.request(`/api/internal/harness${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const turn = (key = randomUUID(), body: unknown = { expectedRevision: 1, text: 'Synthetic protocol check; no native process is invoked.' }) => request(`${root}/sessions/native-session/turns`, 'POST', body, alex, key);
async function budget() { return BudgetProjectionSchema.parse(await (await request('/api/engagements/eng-northstar/budget')).json()).budget; }

describe('native harness API with an explicit isolated fake bridge', () => {
  beforeAll(async () => { database = await createDatabase(process.env['TEST_DATABASE_URL'] ? { url: process.env['TEST_DATABASE_URL'], schema } : {}); }, 30_000);
  beforeEach(async () => {
    await database.query('TRUNCATE entities,sessions,outbox,command_receipts,document_updates,operation_journal RESTART IDENTITY');
    fixture = new FakeBridge(); app = await createApp(options());
    alex = await login('harness-api-alex-token'); jordan = await login('harness-api-jordan-token'); morgan = await login('harness-api-morgan-token');
  });
  afterAll(async () => { if (!database) return; if (process.env['TEST_DATABASE_URL']) await database.query(`DROP SCHEMA "${schema}" CASCADE`); await database.close(); });

  it('returns truthful unavailable configuration and denies cross-scope or guest harness access before bridging', async () => {
    const { harness: _harness, ...base } = options(); app = await createApp(base);
    expect(await (await request(`${root}/catalog`)).json()).toMatchObject({ available: false, connections: [], projects: [] });
    expect((await turn()).status).toBe(503);
    app = await createApp(options());
    expect((await request(`${root}/catalog`, 'GET', undefined, morgan)).status).toBe(403);
    await database.transaction(async (sql) => { const member = (await getEntity<Membership>(sql, 'membership', 'membership-jordan'))!; await putEntity(sql, 'membership', { ...member, role: 'guest' }); });
    expect((await request(`${root}/catalog`, 'GET', undefined, jordan)).status).toBe(403);
    expect(fixture.calls).toHaveLength(0); expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
  });

  it('never returns a bridge session belonging to another user or full scope', async () => {
    expect((await request(`${root}/sessions`, 'GET', undefined, jordan)).status).toBe(403);
    expect((await request(`${root}/sessions/native-session`, 'GET', undefined, jordan)).status).toBe(403);
    fixture.session.scope = { ...northstarScope, workspaceId: 'another-workspace' };
    const result = await request(`${root}/sessions/native-session`); expect(result.status).toBe(409);
    expect(await result.json()).not.toHaveProperty('session');
  });

  it('reserves and charges one bounded native attempt before bridge dispatch without inventing a work item or measured provider cost', async () => {
    const before = await budget(); const response = await turn(); expect(response.status).toBe(201);
    const [held] = await listEntities<BudgetReservation>(database, 'budget-reservation');
    expect(held).toMatchObject({ workItemId: 'native-session', executionKind: 'harness', runtimeSeconds: 300, generationUnits: 1, status: 'dispatched', workerId: 'harness-bridge', moneyStatus: 'not-applicable', observedMinor: null });
    expect(await getEntity(database, 'work', 'native-session')).toBeUndefined();
    const after = await budget(); expect(after.consumedRuntimeSeconds - before.consumedRuntimeSeconds).toBe(300); expect(after.consumedGenerations - before.consumedGenerations).toBe(1); expect(after.activeReservations).toBe(1);
    const call = fixture.calls.find((input) => input.method === 'POST')!;
    expect(call).toMatchObject({ actorId: 'human-alex', scope: northstarScope, body: { execution: { attemptId: held!.attemptId, deadlineAt: held!.deadlineAt } } });
    expect((await internal(`/attempts/${held!.attemptId}/authority`)).status).toBe(200);
    expect((await internal(`/attempts/${held!.attemptId}/authority`, undefined, randomUUID(), 'wrong-token')).status).toBe(401);
  });

  it('recovers an accepted but lost response after API reopen with one original attempt, deadline and native effect', async () => {
    const key = randomUUID(); fixture.loseResponse = true;
    expect((await turn(key)).status).toBe(503);
    const before = await budget(); const original = await listEntities<BudgetReservation>(database, 'budget-reservation');
    app = await createApp(options());
    const recovered = await turn(key); expect(recovered.status).toBe(201);
    expect(await (await turn(key)).json()).toEqual(await recovered.json());
    expect(fixture.responses.size).toBe(1);
    const posts = fixture.calls.filter((input) => input.method === 'POST'); expect(posts).toHaveLength(2); expect(posts[1]).toEqual(posts[0]);
    expect(await listEntities(database, 'budget-reservation')).toEqual(original); expect(await budget()).toEqual(before);
  });

  it('does not release capacity from rendered idle status or a not-started receipt, and refuses a new attempt', async () => {
    expect((await turn()).status).toBe(201); fixture.session.status = 'idle'; fixture.receipts[0]!.status = 'not-started';
    expect((await request(`${root}/sessions/native-session`)).status).toBe(200); expect((await budget()).activeReservations).toBe(1);
    expect((await turn(randomUUID(), { expectedRevision: 2, text: 'Must not begin another turn while original outcome is unresolved.' })).status).toBe(409);
    expect(fixture.responses.size).toBe(1); expect((await budget()).consumedGenerations).toBe(1);
    fixture.stop(); expect((await request(`${root}/sessions/native-session`)).status).toBe(200);
    expect((await budget()).activeReservations).toBe(0); expect((await budget()).consumedRuntimeSeconds).toBe(300);
  });

  it('rejects wrong stop identity and records the exact native stop once even after owner membership revocation', async () => {
    expect((await turn()).status).toBe(201); const [held] = await listEntities<BudgetReservation>(database, 'budget-reservation'); const receipt = fixture.stop();
    expect((await internal(`/attempts/${held!.attemptId}/receipt`, { ...receipt, turnId: 'wrong-turn' })).status).toBe(409);
    expect((await budget()).activeReservations).toBe(1);
    expect((await request('/api/memberships/membership-alex', 'DELETE', { expectedRevision: 1 })).status).toBe(200);
    expect((await internal(`/attempts/${held!.attemptId}/authority`)).status).toBe(403);
    expect((await request(`${root}/sessions/native-session`)).status).toBe(403);
    const key = `stop:${held!.attemptId}`;
    const recorded = await internal(`/attempts/${held!.attemptId}/receipt`, receipt, key); expect(recorded.status).toBe(200);
    expect(await (await internal(`/attempts/${held!.attemptId}/receipt`, receipt, key)).json()).toEqual(await recorded.json());
    const settled = (await listEntities<BudgetReservation>(database, 'budget-reservation'))[0]!;
    expect(settled).toMatchObject({ status: 'reconciled', moneyStatus: 'not-applicable', observedMinor: null });
    const ledger = await getEntity<{ activeReservations: number; consumedRuntimeSeconds: number }>(database, 'execution-budget', held!.budgetId);
    expect(ledger).toMatchObject({ activeReservations: 0, consumedRuntimeSeconds: 300 });
  });

  it('rejects unavailable subscription auth, stale session review and invalid runtime before any reservation or native turn', async () => {
    fixture.ready = false; expect((await turn()).status).toBe(409); fixture.ready = true;
    expect((await turn(randomUUID(), { expectedRevision: 2, text: 'Stale reviewed session' })).status).toBe(409);
    for (const runtimeSeconds of [0, 29, 3601]) expect((await turn(randomUUID(), { expectedRevision: 1, text: 'Invalid runtime', runtimeSeconds })).status).toBe(400);
    expect(await listEntities(database, 'budget-reservation')).toHaveLength(0); expect(fixture.responses.size).toBe(0);
  });

  it('honors shared cumulative capacity before invoking the native bridge', async () => {
    expect((await turn(randomUUID(), { expectedRevision: 1, text: 'Above current allowance', runtimeSeconds: 601 })).status).toBe(409);
    expect(fixture.responses.size).toBe(0); expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
    const [left, right] = await Promise.all([turn(), turn()]); expect([left.status, right.status].sort()).toEqual([201, 409]);
    expect(fixture.responses.size).toBe(1); expect(await listEntities(database, 'budget-reservation')).toHaveLength(1);
  });

  it('projects only current private pending approvals and persists personal read state without answering the native request', async () => {
    fixture.scopedListing = true;
    fixture.session = { ...fixture.session, status: 'waiting-approval', currentTurnId: 'pending-turn' };
    fixture.approvals = [{ id: 'private-approval', sessionId: fixture.session.id, turnId: 'pending-turn', revision: 1, kind: 'file-change', title: 'Private fixture change', description: 'A private pending request', status: 'pending', createdAt: new Date().toISOString() }];
    const inboxPath = '/api/client-spaces/space-northstar/inbox';
    const projection = AttentionInboxSchema.parse(await (await request(inboxPath)).json());
    expect(projection.nativeAttentionAvailable).toBe(true);
    const item = projection.items.find((entry) => entry.kind === 'harness-approval')!;
    expect(item).toMatchObject({ recipientId: 'human-alex', source: { kind: 'harness-approval', id: 'private-approval', revision: 1 }, destination: { kind: 'harness', sessionId: 'native-session', approvalId: 'private-approval' }, readState: 'unread', actionState: 'needs-action' });
    const path = `/api/engagements/eng-northstar/inbox/${item.id}`; const key = randomUUID();
    const input = { sourceRevision: item.source.revision, expectedRevision: item.revision, readState: 'read' };
    const marked = AttentionReceiptSchema.parse(await (await request(path, 'POST', input, alex, key)).json());
    expect(marked.item).toMatchObject({ readState: 'read', actionState: 'needs-action', revision: 1 });
    app = await createApp(options());
    expect(await (await request(path, 'POST', input, alex, key)).json()).toEqual(marked);
    expect(AttentionInboxSchema.parse(await (await request(inboxPath)).json()).items.find((entry) => entry.id === item.id)).toMatchObject({ readState: 'read', actionState: 'needs-action' });
    expect(AttentionInboxSchema.parse(await (await request(inboxPath, 'GET', undefined, jordan)).json()).items.some((entry) => entry.kind === 'harness-approval')).toBe(false);
    expect((await request(path, 'POST', input, jordan)).status).toBe(404);
    expect(fixture.approvals[0]!.status).toBe('pending');
    expect(fixture.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
    fixture.approvals[0]!.revision = 2;
    expect(AttentionInboxSchema.parse(await (await request(inboxPath)).json()).items.find((entry) => entry.id === item.id)).toMatchObject({ readState: 'unread', revision: 1, source: { revision: 2 } });
    fixture.approvals[0]!.status = 'approved'; fixture.session.status = 'idle';
    expect(AttentionInboxSchema.parse(await (await request(inboxPath)).json()).items.some((entry) => entry.id === item.id)).toBe(false);
    expect((await request(path, 'POST', input, alex, key)).status).toBe(404);
  });

  it('keeps authorized ordinary Inbox items during a bridge outage and never exposes a forged private native source', async () => {
    fixture.scopedListing = true;
    const created = await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Actual human attention survives a bridge outage', objective: 'An isolated proposed human task', assigneeId: 'human-alex', inputArtifactIds: [] });
    expect(created.status).toBe(201);
    fixture.outage = true;
    const response = await request('/api/client-spaces/space-northstar/inbox'); expect(response.status).toBe(200);
    const current = AttentionInboxSchema.parse(await response.json());
    expect(current).toMatchObject({ nativeAttentionAvailable: false, nativeAttentionNotice: expect.stringContaining('could not be checked') });
    expect(current.items.some((entry) => entry.title === 'Actual human attention survives a bridge outage')).toBe(true);
    expect(current.items.some((entry) => entry.kind === 'harness-approval')).toBe(false);
    fixture.outage = false;
    fixture.session.scope = { ...northstarScope, clientSpaceId: 'another-private-space' };
    const denied = await request('/api/client-spaces/space-northstar/inbox'); expect(denied.status).toBe(409); expect(await denied.json()).not.toHaveProperty('items');
    fixture.session.scope = northstarScope;
    await database.transaction(async (sql) => { const member = (await getEntity<Membership>(sql, 'membership', 'membership-jordan'))!; await putEntity(sql, 'membership', { ...member, role: 'guest' }); });
    fixture.calls = [];
    expect((await request('/api/client-spaces/space-northstar/inbox', 'GET', undefined, jordan)).status).toBe(200);
    expect(fixture.calls).toHaveLength(0);
    expect(await listEntities(database, 'budget-reservation')).toHaveLength(0);
  });
});
