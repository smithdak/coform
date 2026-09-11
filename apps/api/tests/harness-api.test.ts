import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttentionInboxSchema, AttentionReceiptSchema, BudgetProjectionSchema, type BudgetReservation, type HarnessApproval, type HarnessSession, type HarnessWorkProgress, type HarnessWorkUpdate, type Membership, type WorkItem } from '@coform/contracts';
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
    if (input.method === 'GET' && input.path === '/catalog') return { status: 200, body: { available: true, connections: [{ id: 'codex', name: 'Synthetic subscription profile', provider: 'codex', status: this.ready ? 'ready' : 'sign-in-required', models: [{ id: 'api-fixture-model', name: 'API fixture model', isDefault: true, reasoningEfforts: [{ id: 'high', name: 'High' }] }], approvalPolicies: [{ id: 'on-request', name: 'Workspace access' }] }], projects: [{ id: 'registered-project', name: 'Isolated protocol project' }] } };
    if (input.method === 'GET' && input.path === '/projects/registered-project/branches') return { status: 200, body: { projectId: 'registered-project', headCommit: 'a'.repeat(40), currentBranch: 'fixture-main', branches: [{ name: 'fixture-main', commit: 'a'.repeat(40), current: true }] } };
    if (input.method === 'GET' && input.path === '/sessions') return { status: 200, body: { sessions: this.scopedListing && input.actorId !== this.session.ownerId ? [] : [structuredClone(this.session)] } };
    if (input.method === 'POST' && input.path === '/sessions') return { status: 201, body: { session: structuredClone(this.session) } };
    if (input.method === 'GET' && input.path.startsWith('/sessions/native-session')) return { status: 200, body: { session: structuredClone(this.session), events: [], approvals: structuredClone(this.approvals), hasEarlier: false, firstSequence: 0, lastSequence: 0, executionReceipts: structuredClone(this.receipts) } };
    if (input.method === 'POST' && input.path === '/sessions/native-session/turns') {
      const fingerprint = JSON.stringify(input);
      const retained = this.responses.get(input.idempotencyKey!);
      if (retained) { if (retained.input !== fingerprint) return { status: 409, body: { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'Changed fixture intent' } } }; return structuredClone(retained.response); }
      const execution = (input.body as { execution: { attemptId: string; deadlineAt: string } }).execution;
      const turnId = randomUUID(); this.session = { ...this.session, revision: this.session.revision + 1, status: 'running', currentTurnId: turnId };
      this.receipts.push({ turnId, attemptId: execution.attemptId, deadlineAt: execution.deadlineAt, status: 'running' });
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
async function sharedTask(body: Record<string, unknown> = {}) {
  const response = await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Explicit synthetic task for a native update', objective: 'Share only the chosen final response and fixed execution phases.', assigneeId: 'human-alex', ...body });
  expect(response.status).toBe(201);
  return (await response.json() as { workItem: WorkItem }).workItem;
}
const linkTask = (work: WorkItem | null, shareResults = false, expectedLinkRevision = 0, cookie = alex, key = randomUUID()) => request(`${root}/sessions/native-session/work-link`, 'PATCH', {
  expectedSessionRevision: fixture.session.revision, expectedLinkRevision, workItemId: work?.id ?? null, ...(work ? { expectedWorkRevision: work.revision } : {}), shareResults,
}, cookie, key);
async function progressReport(phase: HarnessWorkProgress['phase'], sequence = 1, extra: Partial<HarnessWorkProgress> = {}): Promise<HarnessWorkProgress> {
  const [reservation] = await listEntities<BudgetReservation>(database, 'budget-reservation');
  return { sessionId: fixture.session.id, turnId: fixture.session.currentTurnId!, attemptId: reservation!.attemptId, deadlineAt: reservation!.deadlineAt!, phase, sequence, ...extra };
}
const report = (input: HarnessWorkProgress, key = randomUUID()) => internal(`/attempts/${input.attemptId}/progress`, input, key);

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

  it('validates supported model, reasoning and permissions before consuming allowance, retaining exact controls on retries', async () => {
    const before = await budget();
    for (const controls of [{ model: 'invented' }, { model: 'api-fixture-model', reasoningEffort: 'unsupported' }, { approvalPolicy: 'bypassPermissions' }]) {
      const result = await turn(randomUUID(), { expectedRevision: 1, text: 'Synthetic invalid control', ...controls });
      expect(result.status).toBe(409); expect(await result.json()).toMatchObject({ error: { code: 'HARNESS_CONTROL_UNAVAILABLE' } });
    }
    expect(await budget()).toEqual(before); expect(await listEntities(database, 'budget-reservation')).toHaveLength(0); expect(fixture.responses.size).toBe(0);
    const key = randomUUID(), body = { expectedRevision: 1, text: 'Synthetic exact controls', model: 'api-fixture-model', reasoningEffort: 'high', approvalPolicy: 'on-request' };
    const first = await turn(key, body); expect(first.status).toBe(201);
    expect(fixture.calls.find(call => call.path.endsWith('/turns'))?.body).toMatchObject(body);
    const charged = await budget(); expect(await (await turn(key, body)).json()).toEqual(await first.json()); expect(await budget()).toEqual(charged);
    expect((await turn(key, { ...body, approvalPolicy: 'default' })).status).toBe(409); expect(fixture.responses.size).toBe(1);
  });

  it('reads project branch metadata only through current authorized engagement scope without creating a session', async () => {
    const before = await budget();
    const result = await request(`${root}/projects/registered-project/branches`);
    expect(result.status).toBe(200); expect(await result.json()).toMatchObject({ projectId: 'registered-project', branches: [{ name: 'fixture-main', commit: 'a'.repeat(40) }] });
    const count = fixture.calls.length;
    expect((await request(`${root}/projects/registered-project/branches`, 'GET', undefined, morgan)).status).toBe(403); expect(fixture.calls).toHaveLength(count);
    expect(fixture.calls.every(call => call.method === 'GET')).toBe(true); expect(await budget()).toEqual(before);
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

  it('keeps unlinked sessions private and validates paired task choices before creating a session', async () => {
    expect((await request(`${root}/sessions`, 'POST', { title: 'Private session', connectionId: 'codex', projectId: 'registered-project', shareResults: true })).status).toBe(409);
    expect((await request(`${root}/sessions`, 'POST', { title: 'Private session', connectionId: 'codex', projectId: 'registered-project', expectedWorkRevision: 1 })).status).toBe(409);
    expect(fixture.calls.filter(call => call.method === 'POST')).toHaveLength(0);
    expect((await request(`${root}/sessions`, 'POST', { title: 'Private session', connectionId: 'codex', projectId: 'registered-project' })).status).toBe(201);
    expect(await listEntities(database, 'harness-work-link')).toHaveLength(0);
    expect((await turn()).status).toBe(201);
    expect(await listEntities(database, 'harness-work-update')).toHaveLength(0);
    expect((await report(await progressReport('running'))).status).toBe(403);
    expect(fixture.calls.find(call => call.path.endsWith('/turns'))?.body).not.toHaveProperty('execution.workSharing');
  });

  it('creates an explicit link once and returns only API-owned sharing metadata to the session owner', async () => {
    const work = await sharedTask(); const key = randomUUID();
    const input = { title: 'Private title must stay private', connectionId: 'codex', projectId: 'registered-project', workItemId: work.id, expectedWorkRevision: work.revision, shareResults: true };
    const response = await request(`${root}/sessions`, 'POST', input, alex, key);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ session: { workLink: { workItemId: work.id, shareResults: true, revision: 1 } } });
    expect((await request(`${root}/sessions`, 'POST', input, alex, key)).status).toBe(201);
    expect(fixture.calls.filter(call => call.method === 'POST' && call.path === '/sessions')).toHaveLength(1);
    expect(fixture.calls.find(call => call.method === 'POST' && call.path === '/sessions')?.body).not.toHaveProperty('workItemId');
    expect(await listEntities(database, 'harness-work-link')).toHaveLength(1);
    expect((await request(`${root}/sessions/native-session`, 'GET', undefined, jordan)).status).toBe(403);
    expect((await linkTask(work, true, 1, jordan)).status).toBe(403);
    expect((await linkTask({ ...work, revision: work.revision + 1 }, true, 1)).status).toBe(409);
    expect((await linkTask(work, true, 0)).status).toBe(409);
    expect(await (await request(`${root}/sessions/native-session`)).json()).toMatchObject({ session: { workLink: { revision: 1 } } });
    const cedarResponse = await request('/api/engagements/eng-cedar/work-items', 'POST', { title: 'Separate client task', objective: 'Must not link across client authority.', assigneeId: 'human-morgan' }, morgan);
    expect(cedarResponse.status).toBe(201);
    const cedar = (await cedarResponse.json() as { workItem: WorkItem }).workItem;
    expect((await linkTask(cedar, false, 1)).status).toBe(403);
  });

  it('recovers a transient linked-session creation failure with its original command', async () => {
    const work = await sharedTask(); const key = randomUUID();
    const input = { title: 'Recoverable private session', connectionId: 'codex', projectId: 'registered-project', workItemId: work.id, expectedWorkRevision: work.revision, shareResults: false };
    fixture.outage = true;
    expect((await request(`${root}/sessions`, 'POST', input, alex, key)).status).toBe(503);
    expect(await listEntities(database, 'harness-work-link')).toHaveLength(0);
    fixture.outage = false;
    expect((await request(`${root}/sessions`, 'POST', input, alex, key)).status).toBe(201);
    expect(await listEntities(database, 'harness-work-link')).toHaveLength(1);
    expect((await request(`${root}/sessions`, 'POST', input, alex, key)).status).toBe(201);
    expect(await listEntities(database, 'harness-work-link')).toHaveLength(1);
  });

  it('publishes fixed phases and one immutable opt-in final result without changing the task or exposing private records', async () => {
    const work = await sharedTask(); expect((await linkTask(work, true)).status).toBe(200);
    expect((await turn()).status).toBe(201);
    expect(fixture.calls.find(call => call.path.endsWith('/turns'))?.body).toMatchObject({ execution: { workSharing: { shareResults: true } } });
    let updates = await listEntities<HarnessWorkUpdate>(database, 'harness-work-update');
    expect(updates).toHaveLength(1); expect(updates[0]).toMatchObject({ workItemId: work.id, phase: 'starting', sequence: 0 });
    const running = await progressReport('running'); expect((await report(running)).status).toBe(200);
    const complete = await progressReport('completed', 2, { result: { body: 'The explicitly shared final response.', sourceEventIds: ['final-assistant-event'] } });
    expect((await report(complete)).status).toBe(409);
    const stopped = fixture.stop(); expect((await internal(`/attempts/${complete.attemptId}/receipt`, stopped)).status).toBe(200);
    const key = randomUUID(); expect((await report(complete, key)).status).toBe(200);
    expect((await report(complete, key)).status).toBe(200); expect((await report(complete)).status).toBe(200);
    app = await createApp(options());
    expect((await report(complete, key)).status).toBe(200);
    expect((await report({ ...complete, sequence: 3, result: { body: 'Replacement content', sourceEventIds: ['another-event'] } })).status).toBe(409);
    expect((await report({ ...complete, turnId: 'wrong-turn' })).status).toBe(409);
    updates = await listEntities(database, 'harness-work-update'); expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ phase: 'completed', result: { body: 'The explicitly shared final response.', mediaType: 'text/markdown', digest: expect.stringMatching(/^[a-f0-9]{64}$/), sourceEventIds: ['final-assistant-event'] } });
    expect(await getEntity(database, 'work', work.id)).toEqual(work);
    const snapshot = await (await request('/api/engagements/eng-northstar', 'GET', undefined, jordan)).json() as { harnessWorkUpdates: HarnessWorkUpdate[] };
    expect(snapshot.harnessWorkUpdates).toHaveLength(1);
    const shared = snapshot.harnessWorkUpdates[0]!;
    for (const privateField of ['sourceWork', 'sessionId', 'attemptId', 'turnId', 'title', 'input', 'reportDigest']) expect(shared).not.toHaveProperty(privateField);
    expect(JSON.stringify(shared)).not.toContain('Synthetic protocol check');
    const events = await database.query<{ body: { type: string; payload: Record<string, unknown> } }>("SELECT body FROM outbox WHERE event_type = 'work.native-progress'");
    expect(events).toHaveLength(3);
    for (const event of events) expect(Object.keys(event.body.payload).sort()).toEqual(['updateId', 'workItemId']);
  });

  it('rejects private or malformed content, progress regression and active relinking', async () => {
    const work = await sharedTask(); expect((await linkTask(work)).status).toBe(200); expect((await turn()).status).toBe(201);
    const running = await progressReport('running');
    expect((await report({ ...running, result: { body: 'Must remain private', sourceEventIds: ['private-event'] } })).status).toBe(409);
    expect((await internal(`/attempts/${running.attemptId}/progress`, { ...running, prompt: 'Forbidden extra private field' })).status).toBe(400);
    expect((await report({ ...running, sessionId: 'another-session' })).status).toBe(409);
    expect((await report({ ...running, deadlineAt: new Date(Date.parse(running.deadlineAt) + 1).toISOString() })).status).toBe(409);
    expect((await report({ ...running, sequence: 2 })).status).toBe(200); expect((await report(running)).status).toBe(409);
    expect((await linkTask(null, false, 1)).status).toBe(409);
    fixture.session.status = 'idle'; expect((await linkTask(null, false, 1)).status).toBe(409);
    const stopped = fixture.stop(); expect((await internal(`/attempts/${running.attemptId}/receipt`, stopped)).status).toBe(200);
    expect((await report({ ...running, phase: 'completed', sequence: 3, result: { body: 'Still private', sourceEventIds: ['final-event'] } })).status).toBe(409);
    expect((await report({ ...running, phase: 'completed', sequence: 3 })).status).toBe(200);
    expect((await listEntities<HarnessWorkUpdate>(database, 'harness-work-update'))[0]).not.toHaveProperty('result');
  });

  it('rechecks source access for publication and receipt replay while allowing inactive unlink after revocation', async () => {
    const created = await request('/api/channels/channel-general/messages', 'POST', { body: 'Private task source used only in this isolated test.' });
    expect(created.status).toBe(201); const message = (await created.json() as { message: { id: string; revision: number } }).message;
    const work = await sharedTask({ sourceMessageId: message.id, sourceMessageRevision: message.revision });
    expect((await linkTask(work, true)).status).toBe(200); expect((await turn()).status).toBe(201);
    const running = await progressReport('running'); const key = randomUUID(); expect((await report(running, key)).status).toBe(200);
    // Removing the current origin must not erase the captured publication scope.
    const { origin: _originalSource, ...withoutOrigin } = work;
    await putEntity(database, 'work', { ...withoutOrigin, revision: work.revision + 1 });
    const member = (await getEntity<Membership>(database, 'membership', 'membership-alex'))!;
    await putEntity(database, 'membership', { ...member, channelIds: member.channelIds.filter(channelId => channelId !== 'channel-general'), revision: member.revision + 1 });
    expect((await report(running, key)).status).toBe(403);
    const snapshot = await (await request('/api/engagements/eng-northstar')).json() as { workItems: WorkItem[]; harnessWorkUpdates: HarnessWorkUpdate[] };
    expect(snapshot.workItems.some(item => item.id === work.id)).toBe(true);
    expect(snapshot.harnessWorkUpdates).toHaveLength(0);
    const stopped = fixture.stop(); expect((await internal(`/attempts/${running.attemptId}/receipt`, stopped)).status).toBe(200);
    expect((await linkTask(null, false, 1)).status).toBe(200);
    expect((await report({ ...running, phase: 'completed', sequence: 2, result: { body: 'Do not disclose', sourceEventIds: ['final-event'] } })).status).toBe(409);
    expect((await listEntities<HarnessWorkUpdate>(database, 'harness-work-update'))[0]).not.toHaveProperty('result');
  });

  it('reports an unresolved expired attempt without sharing a result and rejects success stopped after its deadline', async () => {
    const work = await sharedTask(); expect((await linkTask(work, true)).status).toBe(200); expect((await turn()).status).toBe(201);
    const running = await progressReport('running');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(Date.parse(running.deadlineAt) + 1_000));
      const expired = await report(running);
      expect(expired.status).toBe(409);
      expect(await expired.json()).toMatchObject({ error: { code: 'STALE_FENCE' } });
      expect((await report({ ...running, phase: 'unconfirmed' })).status).toBe(200);
      expect((await listEntities<HarnessWorkUpdate>(database, 'harness-work-update'))[0]).toMatchObject({ phase: 'unconfirmed' });
      const receipt = fixture.stop(); expect((await internal(`/attempts/${running.attemptId}/receipt`, receipt)).status).toBe(200);
      expect((await report({ ...running, phase: 'completed', sequence: 2, result: { body: 'Late success must not publish', sourceEventIds: ['late-event'] } })).status).toBe(409);
      expect((await report({ ...running, phase: 'interrupted', sequence: 2 })).status).toBe(200);
      expect((await listEntities<HarnessWorkUpdate>(database, 'harness-work-update'))[0]).not.toHaveProperty('result');
    } finally { vi.useRealTimers(); }
  });
});
