import { createHash, randomUUID } from 'node:crypto';
import type { Hono, Context } from 'hono';
import { z } from 'zod';
import { ActorSchema, HarnessApprovalResponseSchema, HarnessBranchesSchema, HarnessCatalogSchema, HarnessCreateSessionSchema, HarnessLoginSchema, HarnessPromptSchema, HarnessSessionDetailSchema, HarnessSessionSchema, HarnessSessionUpdateSchema, HarnessWorkLinkUpdateSchema, HarnessWorkProgressSchema, HarnessProviderSchema, ScopeSchema, harnessControlError, type WorkItem, type Actor, type ActorRef, type AttentionItem, type HarnessSession, type HarnessSessionDetail, type Scope } from '@coform/contracts';
import { assertScope } from '@coform/domain';
import { getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import type { ExecutionBudgets } from './budgets.js';
import { createHarnessWork, HarnessApiError, StoredHarnessWorkLinkSchema } from './harness-work.js';
export { HarnessApiError } from './harness-work.js';

type ApiContext = Context<{ Variables: { actor: Actor } }>;
export interface HarnessBridgeRequest { actorId: string; scope: Scope; method: string; path: string; body?: unknown; idempotencyKey?: string }
export interface HarnessBridgeResponse { status: number; body: unknown }
export interface HarnessApiOptions {
  url: string; token: string;
  /** Explicit isolated adapter injection; production configuration has no function fields. */
  request?: (input: HarnessBridgeRequest) => Promise<HarnessBridgeResponse>;
}
export type NativeAttentionItem = Omit<AttentionItem, 'id' | 'recipientId' | 'readState' | 'revision'>;
export type NativeAttentionLoader = (sql: SqlConnection, scope: Scope, actor: ActorRef) => Promise<{ available: boolean; items: NativeAttentionItem[] }>;
type Services = {
  database: Database; budgets: ExecutionBudgets;
  parse: <T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number) => Promise<T>;
  entity: <T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean) => Promise<T>;
  membership: (sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean) => Promise<unknown>;
  assertSession: (context: ApiContext, sql: SqlConnection) => Promise<void>;
  authorizeWorkSnapshot: (sql: SqlConnection, sourceWork: WorkItem, actor: ActorRef, write: boolean) => Promise<void>;
  command: <T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>) => Promise<T>;
};
const id = z.string().min(1).max(128);
const key = z.string().min(8).max(200);
const StoppedReceiptSchema = z.strictObject({ turnId: id, attemptId: id, deadlineAt: z.iso.datetime(), status: z.literal('stopped'), stoppedAt: z.iso.datetime() });
type StoppedReceipt = z.infer<typeof StoppedReceiptSchema>;
const TurnSchema = z.object({
  id, scope: ScopeSchema, ownerId: id, sessionId: id, executionId: id, attemptId: id, budgetReservationId: id,
  fencingGeneration: z.literal(1), workerId: z.literal('harness-bridge'), bridgeBinding: z.string(),
  deadlineAt: z.iso.datetime(), idempotencyKey: key, input: HarnessPromptSchema,
  status: z.enum(['dispatched', 'uncertain', 'stopped']), createdAt: z.iso.datetime(),
  provider: HarnessProviderSchema.optional(), workLink: StoredHarnessWorkLinkSchema.optional(),
  turnId: id.optional(), response: z.object({ status: z.number().int(), body: z.unknown() }).optional(), stoppedReceipt: StoppedReceiptSchema.optional(),
});
type Turn = z.infer<typeof TurnSchema>;
const denied = () => new HarnessApiError(403, 'HARNESS_ACCESS_DENIED', 'This agent workspace is outside your current human membership or private session ownership.');
const execution = (turn: Turn) => ({ id: turn.executionId, scope: turn.scope, budgetReservationId: turn.budgetReservationId, attemptId: turn.attemptId, fencingGeneration: turn.fencingGeneration });

export function registerHarnessApi(app: Hono<{ Variables: { actor: Actor } }>, services: Services, options?: HarnessApiOptions) {
  const { database, budgets, parse, entity, membership, assertSession, command } = services;
  const workSharing = createHarnessWork(services);
  const bridgeBinding = options ? createHash('sha256').update(options.url).digest('hex') : '';
  const send = options?.request ?? (async (input: HarnessBridgeRequest): Promise<HarnessBridgeResponse> => {
    if (!options) throw new HarnessApiError(503, 'HARNESS_UNAVAILABLE', 'A native agent bridge has not been configured for this installation.');
    try {
      const response = await fetch(new URL('/command', options.url), { method: 'POST', headers: { Authorization: `Bearer ${options.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(25_000) });
      const text = await response.text();
      if (Buffer.byteLength(text) > 12_000_000) throw new Error('Oversized bridge response');
      return { status: response.status, body: JSON.parse(text) as unknown };
    } catch { throw new HarnessApiError(503, 'HARNESS_RESPONSE_UNCONFIRMED', 'The native agent bridge response could not be confirmed. Keep the original request when retrying.'); }
  });
  async function actorScope(context: ApiContext): Promise<Scope> {
    const actor = context.get('actor');
    if (actor.kind !== 'human') throw denied();
    const engagement = await entity<{ id: string; scope: Scope }>(database, 'engagement', id.parse(context.req.param('id')), actor, true);
    await authorize(context, engagement.scope);
    return engagement.scope;
  }
  async function authorize(context: ApiContext, scope: Scope, sql?: SqlConnection): Promise<void> {
    const check = async (connection: SqlConnection) => {
      await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [scope.engagementId]);
      await assertSession(context, connection);
      const actor = context.get('actor'); if (actor.kind !== 'human') throw denied();
      await membership(connection, actor, scope, true);
    };
    if (sql) await check(sql); else await database.transaction(check);
  }
  async function bridge(context: ApiContext, scope: Scope, method: string, path: string, body?: unknown): Promise<HarnessBridgeResponse> {
    if (!options) throw new HarnessApiError(503, 'HARNESS_UNAVAILABLE', 'A native agent bridge has not been configured for this installation.');
    return send({ actorId: context.get('actor').id, scope, method, path, ...(body === undefined ? {} : { body }), ...(method === 'GET' ? {} : { idempotencyKey: key.parse(context.req.header('Idempotency-Key')) }) });
  }
  function owned(value: unknown, scope: Scope, actor: ActorRef, sessionId?: string): HarnessSession {
    const session = HarnessSessionSchema.parse(value);
    assertScope(scope, session.scope);
    if (session.ownerId !== actor.id || (sessionId !== undefined && session.id !== sessionId)) throw denied();
    return session;
  }
  const pathFor = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;
  async function inspect(context: ApiContext, scope: Scope, sessionId: string): Promise<HarnessSessionDetail> {
    const response = await bridge(context, scope, 'GET', pathFor(sessionId));
    if (response.status < 200 || response.status >= 300) throw new HarnessApiError(response.status === 404 ? 404 : response.status === 403 ? 403 : 503, 'HARNESS_SESSION_UNAVAILABLE', 'The native session is unavailable to your current membership.');
    return detail(response.body, scope, context.get('actor'), sessionId);
  }
  function detail(value: unknown, scope: Scope, actor: ActorRef, sessionId: string): HarnessSessionDetail {
    const result = HarnessSessionDetailSchema.parse(value); owned(result.session, scope, actor, sessionId);
    if (result.events.some((event) => event.sessionId !== sessionId) || result.approvals.some((approval) => approval.sessionId !== sessionId)) throw denied();
    return result;
  }
  async function loadTurn(sql: SqlConnection, attemptId: string): Promise<Turn> {
    const raw = await getEntity(sql, 'harness-turn', attemptId);
    if (!raw) throw denied();
    const turn = TurnSchema.parse(raw);
    if (turn.attemptId !== attemptId || turn.id !== attemptId || turn.bridgeBinding !== bridgeBinding) throw denied();
    return turn;
  }
  async function settle(sql: SqlConnection, turn: Turn, value: StoppedReceipt) {
    if (value.attemptId !== turn.attemptId || value.deadlineAt !== turn.deadlineAt || (turn.turnId && value.turnId !== turn.turnId)) throw new HarnessApiError(409, 'HARNESS_RECEIPT_MISMATCH', 'The stop receipt does not match this exact native attempt and deadline.');
    const reservation = await budgets.get(sql, execution(turn));
    if (Date.parse(value.stoppedAt) < Date.parse(reservation.dispatchedAt!) || Date.parse(value.stoppedAt) > Date.now() + 5_000) throw new HarnessApiError(409, 'HARNESS_RECEIPT_MISMATCH', 'The stop receipt has an invalid observed time.');
    if (turn.stoppedReceipt && JSON.stringify(turn.stoppedReceipt) !== JSON.stringify(value)) throw new HarnessApiError(409, 'HARNESS_RECEIPT_MISMATCH', 'A different immutable stop receipt was already recorded for this attempt.');
    await budgets.stopped(sql, execution(turn), null);
    await putEntity(sql, 'harness-turn', TurnSchema.parse({ ...turn, turnId: value.turnId, status: 'stopped', stoppedReceipt: value }));
  }
  async function observe(context: ApiContext, scope: Scope, result: HarnessSessionDetail) {
    await database.transaction(async (sql) => {
      await authorize(context, scope, sql);
      for (const receipt of result.executionReceipts ?? []) {
        const raw = await getEntity(sql, 'harness-turn', receipt.attemptId);
        if (!raw) continue;
        const turn = await loadTurn(sql, receipt.attemptId); assertScope(scope, turn.scope);
        if (turn.ownerId !== context.get('actor').id || turn.sessionId !== result.session.id || receipt.deadlineAt !== turn.deadlineAt || (turn.turnId && receipt.turnId !== turn.turnId)) throw denied();
        if (receipt.status === 'stopped') await settle(sql, turn, StoppedReceiptSchema.parse(receipt));
        else if (!turn.turnId) await putEntity(sql, 'harness-turn', TurnSchema.parse({ ...turn, turnId: id.parse(receipt.turnId) }));
      }
    });
  }
  const root = '/api/engagements/:id/harness';
  app.get(`${root}/catalog`, async (context) => {
    const scope = await actorScope(context);
    if (!options) return context.json({ available: false, message: 'A native agent bridge has not been configured for this installation.', connections: [], projects: [] });
    const response = await bridge(context, scope, 'GET', '/catalog'); await authorize(context, scope);
    return context.json(response.status >= 200 && response.status < 300 ? HarnessCatalogSchema.parse(response.body) : response.body, response.status as 200);
  });
  app.get(`${root}/sessions`, async (context) => {
    const scope = await actorScope(context); const response = await bridge(context, scope, 'GET', '/sessions'); await authorize(context, scope);
    if (response.status >= 200 && response.status < 300) {
      const result = z.object({ sessions: z.array(HarnessSessionSchema) }).parse(response.body);
      for (const session of result.sessions) owned(session, scope, context.get('actor'));
      return context.json({ sessions: await Promise.all(result.sessions.map(session => workSharing.enrich(database, session))) });
    }
    return context.json(response.body, response.status as 200);
  });
  app.get(`${root}/projects/:pid/branches`, async (context) => {
    const scope = await actorScope(context), projectId = id.parse(context.req.param('pid'));
    const response = await bridge(context, scope, 'GET', `/projects/${encodeURIComponent(projectId)}/branches`); await authorize(context, scope);
    if (response.status < 200 || response.status >= 300) return context.json(response.body, response.status as 200);
    const result = HarnessBranchesSchema.parse(response.body);
    if (result.projectId !== projectId) throw denied();
    return context.json(result);
  });
  app.post(`${root}/sessions`, async (context) => {
    const scope = await actorScope(context); const input = await parse(context, HarnessCreateSessionSchema);
    const { workItemId, expectedWorkRevision, shareResults = false, ...nativeInput } = input;
    if ((workItemId === undefined) !== (expectedWorkRevision === undefined) || (shareResults && workItemId === undefined)) throw new HarnessApiError(409, 'HARNESS_WORK_CONFLICT', 'Link an exact reviewed task before choosing to share its results.');
    const response = await command(context, scope, input, async (sql, actor) => {
      if (workItemId) await workSharing.source(sql, scope, actor.id, workItemId, expectedWorkRevision);
      const result = await bridge(context, scope, 'POST', '/sessions', nativeInput);
      if (result.status >= 500) throw new HarnessApiError(503, 'HARNESS_RESPONSE_UNCONFIRMED', 'Session creation could not be confirmed. Retry the original request when the bridge is available.');
      if (result.status >= 200 && result.status < 300) {
        const session = owned(z.object({ session: HarnessSessionSchema }).parse(result.body).session, scope, actor);
        if (workItemId) await workSharing.save(sql, session, { workItemId, expectedWorkRevision, shareResults, expectedLinkRevision: 0 });
      }
      return result;
    });
    await authorize(context, scope);
    if (response.status >= 200 && response.status < 300) {
      const session = owned(z.object({ session: HarnessSessionSchema }).parse(response.body).session, scope, context.get('actor'));
      const current = await inspect(context, scope, session.id);
      return context.json({ session: await workSharing.enrich(database, current.session) }, response.status as 200);
    }
    return context.json(response.body, response.status as 200);
  });
  app.get(`${root}/sessions/:sid`, async (context) => {
    const scope = await actorScope(context); const sessionId = id.parse(context.req.param('sid'));
    const query = new URLSearchParams();
    for (const field of ['before', 'after']) { const value = context.req.query(field); if (value !== undefined) query.set(field, z.string().regex(/^\d+$/).max(16).parse(value)); }
    const response = await bridge(context, scope, 'GET', `${pathFor(sessionId)}${query.size ? `?${query}` : ''}`); await authorize(context, scope);
    if (response.status >= 200 && response.status < 300) { const result = detail(response.body, scope, context.get('actor'), sessionId); await observe(context, scope, result); return context.json({ ...result, session: await workSharing.enrich(database, result.session) }); }
    return context.json(response.body, response.status as 200);
  });
  app.patch(`${root}/sessions/:sid`, async (context) => {
    const scope = await actorScope(context); const sessionId = id.parse(context.req.param('sid')); const input = await parse(context, HarnessSessionUpdateSchema);
    await inspect(context, scope, sessionId); await authorize(context, scope);
    const response = await bridge(context, scope, 'PATCH', pathFor(sessionId), input); await authorize(context, scope);
    if (response.status >= 200 && response.status < 300) {
      const session = owned(z.object({ session: HarnessSessionSchema }).parse(response.body).session, scope, context.get('actor'), sessionId);
      return context.json({ session: await workSharing.enrich(database, session) }, response.status as 200);
    }
    return context.json(response.body, response.status as 200);
  });
  app.patch(`${root}/sessions/:sid/work-link`, async (context) => {
    const scope = await actorScope(context); const sessionId = id.parse(context.req.param('sid'));
    const input = await parse(context, HarnessWorkLinkUpdateSchema);
    if ((input.workItemId === null) !== (input.expectedWorkRevision === undefined) || (input.workItemId === null && input.shareResults)) throw new HarnessApiError(409, 'HARNESS_WORK_CONFLICT', 'A linked task requires its exact reviewed revision; an unlinked session cannot share results.');
    await command(context, scope, input, async (sql) => {
      const current = await inspect(context, scope, sessionId);
      if (current.session.revision !== input.expectedSessionRevision) throw new HarnessApiError(409, 'REVISION_CONFLICT', 'The session changed. Review its current revision before changing task sharing.');
      if (!['idle', 'interrupted', 'failed', 'archived'].includes(current.session.status)) throw new HarnessApiError(409, 'HARNESS_SESSION_BUSY', 'Finish or interrupt the current turn before changing its task link.');
      for (const raw of await listEntities<Turn>(sql, 'harness-turn', scope.engagementId)) if (raw.sessionId === sessionId) {
        const turn = await loadTurn(sql, raw.attemptId);
        if (turn.ownerId !== current.session.ownerId) throw denied();
        const receipt = current.executionReceipts?.find(receipt => receipt.attemptId === turn.attemptId && receipt.status === 'stopped');
        if (receipt) await settle(sql, turn, StoppedReceiptSchema.parse(receipt));
        const held = await budgets.get(sql, execution(turn));
        if (['reserved', 'dispatched', 'uncertain'].includes(held.status)) throw new HarnessApiError(409, 'HARNESS_START_UNCONFIRMED', 'Resolve the original native attempt before changing what its results may share.');
      }
      const link = await workSharing.save(sql, current.session, input);
      return { sessionId, linkRevision: link.revision };
    }, async () => { await inspect(context, scope, sessionId); });
    const current = await inspect(context, scope, sessionId); await authorize(context, scope);
    return context.json({ session: await workSharing.enrich(database, current.session) });
  });
  app.post(`${root}/sessions/:sid/turns`, async (context) => {
    const scope = await actorScope(context); const sessionId = id.parse(context.req.param('sid')); const input = await parse(context, HarnessPromptSchema);
    const recorded = await command(context, scope, input, async (sql, actor) => {
      const current = await inspect(context, scope, sessionId);
      if (current.session.revision !== input.expectedRevision) throw new HarnessApiError(409, 'REVISION_CONFLICT', 'The session changed. Review its current revision before sending a new turn.');
      if (!['idle', 'interrupted', 'failed'].includes(current.session.status)) throw new HarnessApiError(409, 'HARNESS_SESSION_BUSY', 'Finish or interrupt the current native turn before starting another.');
      const readiness = await bridge(context, scope, 'GET', '/catalog');
      const catalog = readiness.status >= 200 && readiness.status < 300 ? HarnessCatalogSchema.parse(readiness.body) : undefined;
      if (!catalog?.available || !catalog.projects.some((project) => project.id === current.session.projectId) || !catalog.connections.some((connection) => connection.id === current.session.connectionId && connection.provider === current.session.provider && connection.status === 'ready')) throw new HarnessApiError(409, 'HARNESS_NOT_READY', 'This native subscription connection and project must be ready before an execution allowance is charged.');
      const connection = catalog.connections.find(connection => connection.id === current.session.connectionId && connection.provider === current.session.provider)!;
      const controlsError = harnessControlError(connection, { model: input.model ?? current.session.model, reasoningEffort: input.reasoningEffort ?? current.session.reasoningEffort, approvalPolicy: input.approvalPolicy ?? current.session.approvalPolicy });
      if (controlsError) throw new HarnessApiError(409, 'HARNESS_CONTROL_UNAVAILABLE', controlsError);
      await budgets.reap(sql, scope);
      for (const raw of await listEntities<Turn>(sql, 'harness-turn', scope.engagementId)) if (raw.sessionId === sessionId) {
        const held = await budgets.get(sql, execution(TurnSchema.parse(raw)));
        if (['reserved', 'dispatched', 'uncertain'].includes(held.status)) throw new HarnessApiError(409, 'HARNESS_START_UNCONFIRMED', 'The previous native attempt still holds execution capacity. Inspect or interrupt it before starting another.');
      }
      const linked = await workSharing.load(sql, current.session);
      if (linked?.workItemId) await workSharing.authorize(sql, linked, actor);
      const executionId = randomUUID();
      const reservation = await budgets.admit(sql, { scope, workItemId: sessionId, executionId, executionKind: 'harness', fencingGeneration: 1, runtimeSeconds: input.runtimeSeconds ?? 300 });
      const reference = { id: executionId, scope, budgetReservationId: reservation.id, attemptId: reservation.attemptId, fencingGeneration: 1 };
      const dispatched = await budgets.dispatch(sql, reference, 'harness-bridge');
      const turn = TurnSchema.parse({ id: reservation.attemptId, scope, ownerId: actor.id, sessionId, executionId, attemptId: reservation.attemptId, budgetReservationId: reservation.id, fencingGeneration: 1, workerId: 'harness-bridge', bridgeBinding, deadlineAt: dispatched.deadlineAt, idempotencyKey: key.parse(context.req.header('Idempotency-Key')), input, status: 'dispatched', createdAt: new Date().toISOString(), provider: current.session.provider, ...(linked?.workItemId ? { workLink: linked } : {}) });
      await putEntity(sql, 'harness-turn', turn, true);
      await workSharing.start(sql, turn);
      return { attemptId: turn.attemptId };
    }, async () => { await inspect(context, scope, sessionId); });
    let turn = await loadTurn(database, recorded.attemptId);
    if (turn.ownerId !== context.get('actor').id || turn.sessionId !== sessionId) throw denied(); assertScope(scope, turn.scope);
    if (turn.response) {
      await authorize(context, scope);
      if (turn.workLink) await workSharing.current(database, turn);
      const result = z.object({ session: HarnessSessionSchema, turnId: id }).parse(turn.response.body);
      return context.json({ ...result, session: await workSharing.enrich(database, owned(result.session, scope, context.get('actor'), sessionId)) }, turn.response.status as 200);
    }
    await database.transaction(async (sql) => { await authorize(context, scope, sql); if (turn.workLink) await workSharing.current(sql, turn); await budgets.authorize(sql, execution(turn), 'harness-bridge'); });
    let response: HarnessBridgeResponse;
    try { response = await send({ actorId: turn.ownerId, scope, method: 'POST', path: `${pathFor(sessionId)}/turns`, idempotencyKey: turn.idempotencyKey, body: { ...turn.input, execution: { attemptId: turn.attemptId, deadlineAt: turn.deadlineAt, ...(turn.workLink ? { workSharing: { shareResults: turn.workLink.shareResults } } : {}) } } }); }
    catch (cause) {
      await database.transaction(async (sql) => { await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [scope.engagementId]); const latest = await loadTurn(sql, turn.attemptId); if (!latest.response && latest.status !== 'stopped') await putEntity(sql, 'harness-turn', TurnSchema.parse({ ...latest, status: 'uncertain' })); });
      if (cause instanceof HarnessApiError) throw cause;
      throw new HarnessApiError(503, 'HARNESS_RESPONSE_UNCONFIRMED', 'The native turn response was lost. Its original attempt and deadline remain reserved; retry this exact request to recover its receipt.');
    }
    if (response.status >= 200 && response.status < 300) {
      const result = z.object({ session: HarnessSessionSchema, turnId: id }).parse(response.body); owned(result.session, scope, context.get('actor'), sessionId);
      await database.transaction(async (sql) => {
        await authorize(context, scope, sql); turn = await loadTurn(sql, recorded.attemptId);
        if (turn.turnId && turn.turnId !== result.turnId) throw denied();
        await putEntity(sql, 'harness-turn', TurnSchema.parse({ ...turn, turnId: result.turnId, response }));
      });
    }
    await authorize(context, scope);
    if (response.status >= 200 && response.status < 300) {
      const result = z.object({ session: HarnessSessionSchema, turnId: id }).parse(response.body);
      return context.json({ ...result, session: await workSharing.enrich(database, owned(result.session, scope, context.get('actor'), sessionId)) }, response.status as 200);
    }
    return context.json(response.body, response.status as 200);
  });
  app.post(`${root}/sessions/:sid/interrupt`, async (context) => {
    const scope = await actorScope(context); const sessionId = id.parse(context.req.param('sid')); const input = await parse(context, z.strictObject({ expectedRevision: z.number().int().positive() }));
    await inspect(context, scope, sessionId); await authorize(context, scope);
    const response = await bridge(context, scope, 'POST', `${pathFor(sessionId)}/interrupt`, input); await authorize(context, scope);
    if (response.status >= 200 && response.status < 300) {
      const session = owned(z.object({ session: HarnessSessionSchema }).parse(response.body).session, scope, context.get('actor'), sessionId);
      return context.json({ session: await workSharing.enrich(database, session) }, response.status as 200);
    }
    return context.json(response.body, response.status as 200);
  });
  app.post(`${root}/sessions/:sid/approvals/:aid`, async (context) => {
    const scope = await actorScope(context); const sessionId = id.parse(context.req.param('sid')); const approvalId = id.parse(context.req.param('aid')); const input = await parse(context, HarnessApprovalResponseSchema);
    const current = await inspect(context, scope, sessionId); await observe(context, scope, current);
    const approval = current.approvals.find((entry) => entry.id === approvalId);
    if (!approval) throw denied();
    if (input.decision === 'approve') await database.transaction(async (sql) => {
      await authorize(context, scope, sql);
      const turn = (await listEntities<Turn>(sql, 'harness-turn', scope.engagementId)).find((entry) => entry.sessionId === sessionId && entry.ownerId === context.get('actor').id && entry.turnId === approval.turnId);
      if (!turn) throw denied(); await budgets.authorize(sql, execution(TurnSchema.parse(turn)), 'harness-bridge');
    });
    await authorize(context, scope);
    const response = await bridge(context, scope, 'POST', `${pathFor(sessionId)}/approvals/${encodeURIComponent(approvalId)}`, input); await authorize(context, scope);
    return context.json(response.body, response.status as 200);
  });
  for (const method of ['GET', 'POST', 'DELETE'] as const) app.on(method, `${root}/connections/:cid/login`, async (context) => {
    const scope = await actorScope(context); const connectionId = id.parse(context.req.param('cid'));
    const response = await bridge(context, scope, method, `/connections/${encodeURIComponent(connectionId)}/login`, method === 'GET' ? undefined : {}); await authorize(context, scope);
    if (response.status >= 200 && response.status < 300 && !(method === 'GET' && response.body === null)) HarnessLoginSchema.parse(response.body);
    return context.json(response.body, response.status as 200);
  });
  app.post(`${root}/connections/:cid/login/code`, async (context) => {
    const scope = await actorScope(context); const connectionId = id.parse(context.req.param('cid')); const input = await parse(context, z.strictObject({ code: z.string().trim().min(1).max(8192) }));
    const response = await bridge(context, scope, 'POST', `/connections/${encodeURIComponent(connectionId)}/login/code`, input); await authorize(context, scope);
    if (response.status >= 200 && response.status < 300) HarnessLoginSchema.parse(response.body);
    return context.json(response.body, response.status as 200);
  });
  app.get('/api/internal/harness/attempts/:attemptId/authority', async (context) => {
    try {
      return await database.transaction(async (sql) => {
        const turn = await loadTurn(sql, id.parse(context.req.param('attemptId')));
        await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [turn.scope.engagementId]);
        const owner = ActorSchema.parse(await getEntity(sql, 'actor', turn.ownerId)); if (owner.kind !== 'human') throw denied();
        await membership(sql, owner, turn.scope, true);
        const held = await budgets.authorize(sql, execution(turn), 'harness-bridge');
        if (held.deadlineAt !== turn.deadlineAt || turn.status === 'stopped') throw denied();
        return context.json({ authorized: true, attemptId: turn.attemptId, deadlineAt: turn.deadlineAt });
      });
    } catch { return context.json({ error: { code: 'HARNESS_AUTHORITY_DENIED', message: 'This original native attempt no longer has current execution authority.' } }, 403); }
  });
  app.post('/api/internal/harness/attempts/:attemptId/progress', async (context) => {
    const input = await parse(context, HarnessWorkProgressSchema, 2_100_000);
    const original = await loadTurn(database, id.parse(context.req.param('attemptId')));
    async function authorizeReport(sql: SqlConnection) {
      const turn = await loadTurn(sql, original.attemptId);
      if (input.attemptId !== turn.attemptId || input.sessionId !== turn.sessionId || input.deadlineAt !== turn.deadlineAt || (turn.turnId && input.turnId !== turn.turnId)) throw new HarnessApiError(409, 'HARNESS_RECEIPT_MISMATCH', 'The progress report does not match this original native attempt and deadline.');
      const owner = ActorSchema.parse(await getEntity(sql, 'actor', turn.ownerId));
      if (owner.kind !== 'human') throw denied();
      await membership(sql, owner, turn.scope, true);
      await workSharing.current(sql, turn);
      return turn;
    }
    return context.json(await command(context, original.scope, input, async (sql) => {
      const turn = await authorizeReport(sql);
      const held = await budgets.get(sql, execution(turn));
      const terminal = ['completed', 'failed', 'interrupted'].includes(input.phase);
      if (terminal) {
        const receipt = turn.stoppedReceipt;
        if (turn.status !== 'stopped' || held.status !== 'reconciled' || !receipt || receipt.turnId !== input.turnId || receipt.attemptId !== input.attemptId || receipt.deadlineAt !== input.deadlineAt) throw new HarnessApiError(409, 'HARNESS_RECEIPT_MISMATCH', 'A terminal shared outcome requires the exact confirmed stop receipt.');
      } else if (input.phase === 'unconfirmed') {
        if (turn.status === 'stopped' || !['dispatched', 'uncertain'].includes(held.status)) throw new HarnessApiError(409, 'HARNESS_RECEIPT_MISMATCH', 'Only an unresolved original attempt may report an unconfirmed outcome.');
      } else {
        if (turn.status === 'stopped') throw denied();
        await budgets.authorize(sql, execution(turn), 'harness-bridge');
      }
      const result = await workSharing.progress(sql, turn, input, turn.stoppedReceipt?.stoppedAt);
      if (!turn.turnId) await putEntity(sql, 'harness-turn', TurnSchema.parse({ ...turn, turnId: input.turnId }));
      return result;
    }, async (sql) => { await authorizeReport(sql); }));
  });
  app.post('/api/internal/harness/attempts/:attemptId/receipt', async (context) => {
    const input = await parse(context, StoppedReceiptSchema); const original = await loadTurn(database, id.parse(context.req.param('attemptId')));
    return context.json(await command(context, original.scope, input, async (sql) => {
      const turn = await loadTurn(sql, original.attemptId); await settle(sql, turn, input); return { recorded: true, attemptId: turn.attemptId };
    }));
  });
  const attention: NativeAttentionLoader = async (sql, scope, actor) => {
    // An installation without a native bridge has no native Inbox source to poll.
    if (!options || actor.kind !== 'human') return { available: true, items: [] };
    const currentMembership = await membership(sql, actor, scope);
    if ((currentMembership as { role?: string }).role === 'guest') return { available: true, items: [] };
    await membership(sql, actor, scope, true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unavailable = () => new HarnessApiError(503, 'HARNESS_ATTENTION_UNAVAILABLE', 'Native agent attention could not be checked.');
    try {
      const items = await Promise.race([
        (async () => {
          const request = async (path: string) => {
            let response: HarnessBridgeResponse;
            try { response = await send({ actorId: actor.id, scope, method: 'GET', path }); }
            catch { throw unavailable(); }
            if (response.status >= 500) throw unavailable();
            if (response.status < 200 || response.status >= 300) throw denied();
            return response.body;
          };
          const sessions = z.object({ sessions: z.array(HarnessSessionSchema) }).parse(await request('/sessions')).sessions;
          const result: NativeAttentionItem[] = [];
          for (const listed of sessions) {
            const session = owned(listed, scope, actor);
            if (session.status !== 'waiting-approval') continue;
            const current = detail(await request(pathFor(session.id)), scope, actor, session.id);
            if (current.session.status !== 'waiting-approval') continue;
            for (const approval of current.approvals) {
              if (approval.status !== 'pending') continue;
              if (approval.turnId !== current.session.currentTurnId || result.some((item) => item.source.id === approval.id)) throw denied();
              result.push({ scope, kind: 'harness-approval', source: { kind: 'harness-approval', id: approval.id, revision: approval.revision },
                title: approval.title.slice(0, 240), summary: `${session.title} · ${approval.description}`.slice(0, 2_000), createdAt: approval.createdAt,
                destination: { kind: 'harness', sessionId: session.id, approvalId: approval.id }, actionState: 'needs-action' });
            }
          }
          return result;
        })(),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(unavailable()), 2_500); }),
      ]);
      return { available: true, items };
    } catch (error) {
      if (error instanceof HarnessApiError && error.code === 'HARNESS_ATTENTION_UNAVAILABLE') return { available: false, items: [] };
      throw error;
    } finally { clearTimeout(timer); }
  };
  return { attention };
}
