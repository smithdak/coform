import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { BudgetReconciliationSchema, BudgetReservationSchema, BudgetSchema, ContextBundleSchema, DocumentRunSchema, EngineeringAttemptSchema, EngineeringJobSchema, EngineeringSpecSchema, ParticipationJobSchema, ProviderReceiptSchema, engineeringSpecPayload, type Actor, type ActorRef, type Channel, type ContextBundle, type Membership, type ReconciliationAttempt, type Scope, type WorkItem } from '@coform/contracts';
import { assertScope, DomainError } from '@coform/domain';
import { getEntity, type Database, type SqlConnection } from '@coform/persistence';

type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean, lock?: boolean, ancestry?: ReadonlySet<string>, verified?: Set<string>): Promise<T>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  channel(sql: SqlConnection, id: string, actor: ActorRef, write?: boolean): Promise<Channel>;
  authorizeContextSources(sql: SqlConnection, id: string, scope: Scope, actor: ActorRef, trail: ReadonlySet<string>, verified: Set<string>): Promise<void>;
  assertSession(context: Context<{ Variables: { actor: Actor } }>, sql: SqlConnection): Promise<void>;
};
export class BudgetReconciliationError extends Error {
  constructor(readonly status: 403 | 404 | 503, readonly code: string, message: string) { super(message); }
}
const unavailable = (): never => { throw new BudgetReconciliationError(503, 'RECONCILIATION_HISTORY_INVALID', 'The original provider attempt or its accounting history is unavailable. Ask your operator to inspect the retained records.'); };
const denied = (): never => { throw new BudgetReconciliationError(403, 'RECONCILIATION_SOURCE_DENIED', 'This shared provider attempt is outside your currently authorized source audience.'); };
const invisible = (error: unknown) => error instanceof DomainError && ['ACCESS_DENIED', 'AUDIENCE_MISMATCH', 'ACCEPTANCE_REQUIRED', 'STALE_ACCEPTANCE', 'IMMUTABLE_VERSION'].includes(error.code) || Boolean(error && typeof error === 'object' && 'status' in error && [403, 404].includes(Number(error.status)));
const parseRecord = <T>(schema: z.ZodType<T>, value: unknown): T => { const result = schema.safeParse(value); return result.success ? result.data : unavailable(); };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function registerBudgetReconciliation(app: Hono<{ Variables: { actor: Actor } }>, services: Services) {
  async function administrator(sql: SqlConnection, actor: ActorRef, scope: Scope) {
    const member = await services.membership(sql, actor, scope, true);
    if (actor.kind !== 'human' || member.role !== 'admin') throw new BudgetReconciliationError(403, 'ADMIN_REQUIRED', 'Only an authorized human administrator can review or record provider receipts.');
  }
  async function authorize(sql: SqlConnection, scope: Scope, id: string, actor: ActorRef, verified = new Set<string>()) {
    await administrator(sql, actor, scope);
    const raw = await getEntity(sql, 'budget-reservation', id);
    if (!raw) throw new BudgetReconciliationError(404, 'RESERVATION_UNAVAILABLE', 'This provider attempt is unavailable.');
    const held = parseRecord(BudgetReservationSchema, raw); assertScope(scope, held.scope);
    const budget = parseRecord(BudgetSchema, await getEntity(sql, 'execution-budget', held.budgetId)); assertScope(scope, budget.scope);
    const read = <T extends { scope: Scope }>(kind: string, target: string) => services.entity<T>(sql, kind, target, actor, false, false, new Set(), verified);
    const context = async (bundleId: string | undefined, expectedDigest: string | undefined, execution: { id: string; workItemId: string; workRevision: number; actor: ActorRef }): Promise<ContextBundle> => {
      if (!bundleId || !expectedDigest) return unavailable();
      const bundle = parseRecord(ContextBundleSchema, await getEntity(sql, 'context-bundle', bundleId)); assertScope(scope, bundle.scope);
      if (bundle.id !== bundleId || bundle.digest !== expectedDigest || bundle.runId !== execution.id || bundle.workItemId !== execution.workItemId || bundle.workRevision !== execution.workRevision || bundle.actor.id !== execution.actor.id || bundle.actor.kind !== execution.actor.kind) return unavailable();
      await services.authorizeContextSources(sql, bundle.id, scope, actor, new Set(), verified);
      for (const source of bundle.sources) if (source.channelId) await services.channel(sql, source.channelId, actor);
      return bundle;
    };
    let subject: ReconciliationAttempt['subject'];
    if (held.executionKind === 'document') {
      const run = parseRecord(DocumentRunSchema, await read('run', held.executionId)); assertScope(scope, run.scope);
      if (run.budgetReservationId !== held.id || run.attemptId !== held.attemptId || run.workItemId !== held.workItemId) return unavailable();
      await context(run.contextBundleId, run.contextBundleDigest, run);
      const work = await read<WorkItem>('work', run.workItemId); subject = { kind: 'work', id: work.id, title: work.title };
    } else if (held.executionKind === 'engineering') {
      const job = parseRecord(EngineeringJobSchema, await read('engineering-job', held.executionId)); assertScope(scope, job.scope);
      if (job.budgetReservationId !== held.id || job.attemptId !== held.attemptId || job.workItemId !== held.workItemId || job.mode !== 'provider') return unavailable();
      const spec = parseRecord(EngineeringSpecSchema, await getEntity(sql, 'engineering-spec', job.specId)); assertScope(scope, spec.scope); assertScope(scope, spec.work.scope);
      const attempt = parseRecord(EngineeringAttemptSchema, await getEntity(sql, 'engineering-attempt', held.attemptId)); assertScope(scope, attempt.scope);
      if (createHash('sha256').update(engineeringSpecPayload(spec)).digest('hex') !== spec.digest || spec.id !== job.specId || spec.work.id !== job.workItemId || spec.work.revision !== job.workRevision || spec.work.budgetReservationId !== held.id || attempt.id !== held.attemptId || attempt.attemptId !== held.attemptId || attempt.budgetReservationId !== held.id || attempt.runId !== job.id || attempt.specId !== spec.id || attempt.specDigest !== spec.digest || attempt.fencingGeneration !== held.fencingGeneration || attempt.workerId !== held.workerId || attempt.deadlineAt !== held.deadlineAt) return unavailable();
      await context(spec.contextBundleId, spec.contextBundleDigest, { id: job.id, workItemId: job.workItemId, workRevision: job.workRevision, actor: spec.work.assignee });
      if (spec.work.origin) await services.channel(sql, spec.work.origin.channelId, actor);
      for (const dependencyId of spec.work.dependencyIds) await read('work', dependencyId);
      const work = await read<WorkItem>('work', job.workItemId); subject = { kind: 'work', id: work.id, title: work.title };
    } else if (held.executionKind === 'participation') {
      const job = parseRecord(ParticipationJobSchema, await getEntity(sql, 'participation-job', held.executionId)); assertScope(scope, job.scope);
      const sourceWorkId = job.source.kind === 'assignment' ? job.source.workItemId : job.source.messageId;
      if (job.id !== held.executionId || job.budgetReservationId !== held.id || job.attemptId !== held.attemptId || sourceWorkId !== held.workItemId || digest(job.context) !== job.contextDigest) return unavailable();
      const room = await services.channel(sql, job.channelId, actor); await read('message', job.source.messageId);
      for (const message of job.context.messages) await read('message', message.id);
      if (job.source.kind === 'assignment') {
        const work = await read<WorkItem>('work', job.source.workItemId);
        // Legacy assignment context has no complete immutable work-source graph.
        if (work.revision !== job.source.workRevision) return denied();
      }
      subject = { kind: 'channel', id: room.id, title: room.name };
    } else return denied(); // Aggregate budget access never grants private harness access.
    return { held, budget, subject };
  }
  app.get('/api/engagements/:id/budget/reconciliation', context => services.database.transaction(async connection => {
    context.header('Cache-Control', 'private, no-store');
    // READ COMMITTED acquires a fresh snapshot after waiting for engagement writers.
    // Keep the same engagement lock until the bounded authorized result is complete.
    await connection.query('SET TRANSACTION READ ONLY');
    await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [context.req.param('id')]);
    const sql = connection; const actor = context.get('actor');
    const engagement = await services.entity<{ scope: Scope }>(sql, 'engagement', context.req.param('id'), actor, true);
    await administrator(sql, actor, engagement.scope);
    const options = z.strictObject({ state: z.enum(['unresolved', 'reported']).default('unresolved'), page: z.coerce.number().int().min(0).max(49).default(0) }).parse(context.req.query());
    const accounts = await sql.query<{ body: unknown }>("SELECT body FROM entities WHERE kind='execution-budget' AND engagement_id=$1 LIMIT 2", [engagement.scope.engagementId]);
    if (accounts.length !== 1) return unavailable();
    const budget = parseRecord(BudgetSchema, accounts[0]!.body); assertScope(engagement.scope, budget.scope);
    const parameters = [engagement.scope.engagementId, options.state === 'unresolved' ? 'unknown' : 'reported'];
    const predicate = "kind='budget-reservation' AND engagement_id=$1 AND body->>'moneyStatus'=$2 AND body->>'executionKind' IN ('document','engineering','participation')";
    const totals = await sql.query<{ count: number; bytes: string }>(`SELECT count(*)::int AS count,COALESCE(sum(octet_length(body::text)),0)::text AS bytes FROM entities WHERE ${predicate}`, parameters);
    const limit = (): never => { throw new BudgetReconciliationError(503, 'RECONCILIATION_LIMIT', 'This engagement exceeds the bounded receipt inspection limit. Ask your operator to inspect its accounting history.'); };
    if ((totals[0]?.count ?? 0) > 1000 || Number(totals[0]?.bytes ?? 0) > 20_000_000) return limit();
    const records = await sql.query<{ body: unknown }>(`SELECT body FROM entities WHERE ${predicate} ORDER BY created_at DESC,id LIMIT 1000`, parameters);
    const rows: ReconciliationAttempt[] = []; const verified = new Set<string>(); const deadline = Date.now() + 10_000;
    for (const raw of records) {
      if (Date.now() >= deadline) return limit();
      const reservation = parseRecord(BudgetReservationSchema, raw.body);
      try {
        const { held, subject } = await authorize(sql, engagement.scope, reservation.id, actor, verified);
        if (held.budgetId !== budget.id || !held.dispatchedAt || !['uncertain', 'reconciled'].includes(held.status)) return unavailable();
        const receipts = await sql.query<{ body: unknown }>("SELECT body FROM entities WHERE kind='budget-provider-receipt' AND engagement_id=$1 AND body->>'reservationId'=$2 LIMIT 2", [engagement.scope.engagementId, held.id]);
        if (receipts.length > 1) return unavailable();
        const receipt = receipts[0] ? parseRecord(ProviderReceiptSchema, receipts[0].body) : undefined;
        if (receipt) { assertScope(budget.scope, receipt.scope); if (receipt.budgetId !== budget.id || receipt.reservationId !== held.id || receipt.currency !== budget.currency || receipt.observedMinor !== held.observedMinor || held.moneyStatus !== 'reported') return unavailable(); }
        rows.push({ reservationId: held.id, executionId: held.executionId, attemptId: held.attemptId, executionKind: held.executionKind as ReconciliationAttempt['executionKind'], subject, status: held.status as ReconciliationAttempt['status'], moneyStatus: held.moneyStatus as ReconciliationAttempt['moneyStatus'], heldMinor: held.moneyStatus === 'unknown' ? held.costMinor : 0, observedMinor: held.observedMinor, dispatchedAt: held.dispatchedAt, canRecord: held.status === 'reconciled' && held.moneyStatus === 'unknown', ...(receipt ? { receipt } : {}) });
      } catch (error) { if (!invisible(error)) throw error; }
    }
    if (Date.now() >= deadline) return limit();
    // Session expiry/logout is independent of the engagement's writer lock.
    // Use the uncached connection after every original-source read completes.
    await services.assertSession(context, connection);
    return context.json(BudgetReconciliationSchema.parse({ schemaVersion: 1, scope: budget.scope, budgetId: budget.id, budgetRevision: budget.revision, currency: budget.currency, generatedAt: new Date().toISOString(), coverage: 'currently-authorized-shared-provider-attempts', ...options, pageSize: 20, total: rows.length, rows: rows.slice(options.page * 20, (options.page + 1) * 20) }));
  }));
  return { authorize };
}
