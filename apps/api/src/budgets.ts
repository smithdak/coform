import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { SubscriptionExecutionBindingSchema, BudgetReservationSchema, BudgetSchema, type Budget, type BudgetReservation, type Scope, type DocumentProviderBinding, type DocumentProviderConfiguration, type SubscriptionExecutionBinding } from '@coform/contracts';
import { assertDocumentProviderBinding, assertReservationAuthority, assertRevision, assertScope, dispatchBudget, DomainError, markBudgetUncertain, projectBudget, reconcileBudget, releaseBudget, reserveBudget, settleUnknownUsage } from '@coform/domain';
import type { SubscriptionPolicy } from './subscription.js';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';

export const ExecutionLimitsSchema = z.strictObject({
  runtimeLimitSeconds: z.number().int().nonnegative().default(3600),
  generationLimit: z.number().int().nonnegative().default(20),
  concurrencyLimit: z.number().int().nonnegative().default(2),
  currency: z.string().regex(/^[A-Z]{3}$/).default('USD'),
  limitMinor: z.number().int().nonnegative().optional(),
  providerReservationMinor: z.number().int().positive().optional(),
});
export type ExecutionLimits = z.input<typeof ExecutionLimitsSchema>;
type ExecutionKind = 'document' | 'participation' | 'engineering' | 'engineering-reconcile' | 'delivery-build' | 'delivery-integrate' | 'delivery-release' | 'delivery-reconcile' | 'harness';
export type BudgetExecution = {
  id: string; scope: Scope; budgetReservationId?: string | undefined; attemptId?: string | undefined;
  fencingGeneration: number; workerId?: string | undefined;
  documentProvider?: DocumentProviderBinding | undefined;
  subscription?: SubscriptionExecutionBinding | undefined;
};
const fail = (message: string): never => { throw new DomainError('BUDGET_EXHAUSTED', message); };
export const executionBudgetId = (scope: Scope) => `budget-${createHash('sha256').update(JSON.stringify([scope.organizationId, scope.workspaceId, scope.clientId, scope.clientSpaceId, scope.engagementId])).digest('hex')}`;
const allowance: Record<ExecutionKind, number> = { document: 120, participation: 60, engineering: 120, 'engineering-reconcile': 30, 'delivery-build': 120, 'delivery-integrate': 30, 'delivery-release': 30, 'delivery-reconcile': 30, harness: 300 };

/** Every mutation is called with the engagement advisory lock held by the command transaction. */
export function createExecutionBudgets(database: Database, options: { limits?: ExecutionLimits; providersConfigured?: boolean; documentProvider?: DocumentProviderConfiguration; subscription?: SubscriptionPolicy } = {}) {
  const limits = ExecutionLimitsSchema.parse(options.limits ?? {});
  const now = () => new Date().toISOString();
  const documentConfigured = options.documentProvider?.enabled ?? options.providersConfigured;
  async function documentAuthority(scope: Scope, binding: DocumentProviderBinding | undefined, budget: Budget) {
    await assertDocumentProviderBinding(options.documentProvider, binding, scope, { kind: 'agent', id: binding?.agentId ?? '' });
    if (binding && binding.currency !== budget.currency) return fail('The provider declaration and engagement allowance currencies differ.');
  }
  async function save(sql: SqlConnection, budget: Budget, reservation: BudgetReservation | undefined, event: string, notify = true) {
    await putEntity(sql, 'execution-budget', BudgetSchema.parse(budget));
    if (reservation) await putEntity(sql, 'budget-reservation', BudgetReservationSchema.parse(reservation));
    await putEntity(sql, 'budget-ledger-entry', { id: randomUUID(), scope: budget.scope, budgetId: budget.id, type: event, budgetRevision: budget.revision, ...(reservation ? { reservationId: reservation.id, executionId: reservation.executionId, reservation } : {}), budget, createdAt: now() }, true);
    if (notify) await appendEvent(sql, { type: 'budget.updated', scope: budget.scope, aggregateId: budget.id, payload: { revision: budget.revision } });
  }
  async function account(sql: SqlConnection, scope: Scope): Promise<Budget> {
    const id = executionBudgetId(scope);
    const existing = await getEntity<Budget>(sql, 'execution-budget', id, true);
    if (existing) { assertScope(scope, existing.scope); return BudgetSchema.parse(existing); }
    if ((await listEntities<BudgetReservation>(sql, 'budget-reservation', scope.engagementId)).length) return fail('This engagement has reservations but its budget ledger is unavailable. Restore the ledger before admitting execution.');
    type HistoricalExecution = { id: string; status: string; grantId: string; updatedAt?: string; leaseExpiresAt?: string; budgetReservationId?: string; attemptId?: string };
    const historical = [...(await listEntities<HistoricalExecution>(sql, 'run', scope.engagementId)).map((entry) => ({ ...entry, sourceKind: 'document' })), ...(await listEntities<HistoricalExecution>(sql, 'delivery-job', scope.engagementId)).map((entry) => ({ ...entry, sourceKind: 'delivery' })), ...(await listEntities<HistoricalExecution>(sql, 'engineering-job', scope.engagementId)).map((entry) => ({ ...entry, sourceKind: 'engineering' })), ...(await listEntities<HistoricalExecution>(sql, 'harness-turn', scope.engagementId)).map((entry) => ({ ...entry, sourceKind: 'harness' }))];
    const participation = await listEntities<{ budgetReservationId?: string; attemptId?: string }>(sql, 'participation-job', scope.engagementId);
    if (historical.some((entry) => entry.budgetReservationId || entry.attemptId) || participation.some(entry => entry.budgetReservationId || entry.attemptId) || (await listEntities(sql, 'budget-ledger-entry', scope.engagementId)).length || (await listEntities(sql, 'budget-provider-receipt', scope.engagementId)).length) return fail('This engagement has metered execution history but its budget account is missing. Restore the ledger; counters cannot be reset.');
    const history = historical.length;
    // Old workers predate the ledger. Do not invent counters, but quarantine their
    // possible last dispatch through the prior grant/lease plus bounded lifetime.
    for (const execution of historical.filter((item) => !item.budgetReservationId)) {
      const active = ['running', 'queued', 'dispatched', 'uncertain'].includes(execution.status);
      const failedCleanupUntil = execution.sourceKind === 'delivery' && ['blocked', 'cancelled'].includes(execution.status) ? (Date.parse(execution.updatedAt ?? '') || 0) + 120_000 : 0;
      if (!active && failedCleanupUntil <= Date.now()) continue;
      const grant = active ? await getEntity<{ expiresAt: string }>(sql, 'grant', execution.grantId) ?? await getEntity<{ expiresAt: string }>(sql, 'delivery-grant', execution.grantId) : undefined;
      const releaseAt = new Date(active ? Math.max(Date.now(), Date.parse(execution.leaseExpiresAt ?? '') || 0, Date.parse(grant?.expiresAt ?? '') || 0) + 120_000 : failedCleanupUntil).toISOString();
      await putEntity(sql, 'budget-legacy-hold', { id: execution.id, scope, releaseAt, createdAt: now(), reason: 'Historical execution or failed Docker cleanup predates budget dispatch accounting.' }, true);
    }
    const budget = BudgetSchema.parse({ id, scope, revision: 1, accountingStartedAt: now(), historicalUsage: history ? 'unmetered' : 'none', currency: limits.currency, limitMinor: limits.limitMinor ?? 0, reservedMinor: 0, observedMinor: 0, unknownUsage: false, runtimeLimitSeconds: limits.runtimeLimitSeconds, reservedRuntimeSeconds: 0, consumedRuntimeSeconds: 0, concurrencyLimit: limits.concurrencyLimit, activeReservations: 0, generationLimit: limits.generationLimit, reservedGenerations: 0, consumedGenerations: 0 });
    await save(sql, budget, undefined, 'account-initialized', false); return budget;
  }
  async function reservation(sql: SqlConnection, execution: BudgetExecution): Promise<BudgetReservation> {
    if (!execution.budgetReservationId || !execution.attemptId) return fail('This legacy execution lacks a durable budget reservation. Create a new metered execution after stopping the old attempt.');
    const value = await getEntity<BudgetReservation>(sql, 'budget-reservation', execution.budgetReservationId, true);
    if (!value) return fail('The execution budget reservation is unavailable. Restore its ledger before executing.');
    const result = BudgetReservationSchema.parse(value);
    assertScope(execution.scope, result.scope);
    if (JSON.stringify(result.subscription) !== JSON.stringify(execution.subscription ? SubscriptionExecutionBindingSchema.parse(execution.subscription) : undefined)) throw new DomainError('GRANT_DENIED', 'The reservation subscription differs from the execution admission');
    if (result.executionId !== execution.id || result.attemptId !== execution.attemptId) throw new DomainError('GRANT_DENIED', 'The reservation belongs to another execution attempt');
    return result;
  }
  async function reap(sql: SqlConnection, scope: Scope) {
    for (const held of await listEntities<BudgetReservation>(sql, 'budget-reservation', scope.engagementId)) {
      if (held.status === 'reserved' && Date.parse(held.createdAt) + 10 * 60_000 <= Date.now()) {
        const result = releaseBudget(await account(sql, scope), held);
        await save(sql, result.budget, result.reservation, 'undispatched-expired');
      } else if (['dispatched', 'uncertain'].includes(held.status) && held.deadlineAt && Date.parse(held.deadlineAt) <= Date.now()) {
        const result = reconcileBudget(await account(sql, scope), held, { now: now(), executionStopped: false, observedMinor: null, observedRuntimeSeconds: null });
        await save(sql, result.budget, result.reservation, 'bounded-lifetime-expired');
      }
    }
  }
  return {
    async initialize() {
      for (const engagement of await listEntities<{ scope: Scope }>(database, 'engagement')) await database.transaction(async (sql) => {
        await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [engagement.scope.engagementId]);
        await account(sql, engagement.scope);
      });
    },
    async admit(sql: SqlConnection, input: { scope: Scope; workItemId: string; executionId: string; executionKind: ExecutionKind; fencingGeneration: number; runtimeSeconds?: number; providerReservationMinor?: number; parentAllocationId?: string; documentProvider?: DocumentProviderBinding; subscription?: SubscriptionExecutionBinding }) {
      await reap(sql, input.scope);
      const budget = await account(sql, input.scope);
      const documentKind = ['document', 'participation'].includes(input.executionKind);
      if (input.subscription) {
        if (input.documentProvider || input.providerReservationMinor !== undefined || !options.subscription) return fail('Subscription authority cannot combine with an API-key monetary reservation.');
        await options.subscription.authorize(sql, { id: input.executionId, scope: input.scope, subscription: input.subscription }, { kind: 'agent', id: input.subscription.agentId }, input.subscription.purpose);
        await options.subscription.reserve(sql, { id: input.executionId, scope: input.scope, subscription: input.subscription });
      } else if (documentKind) await documentAuthority(input.scope, input.documentProvider, budget);
      else if (input.documentProvider) return fail('Document provider authority cannot fund another execution kind.');
      const documentReservation = input.documentProvider?.reservationMinor ?? limits.providerReservationMinor;
      if (input.documentProvider && budget.limitMinor <= 0) return fail('Scoped provider admission requires a separately reviewed positive engagement monetary allowance.');
      if (!input.subscription && input.executionKind === 'participation' && (!documentConfigured || !documentReservation || budget.limitMinor <= 0)) return fail('Shared responses require configured provider access and an explicit positive monetary limit and reservation.');
      if ((await listEntities<{ releaseAt: string }>(sql, 'budget-legacy-hold', input.scope.engagementId)).some((hold) => Date.parse(hold.releaseAt) > Date.now())) return fail('A historical unmetered execution may still be running. New admission is held until its last possible bounded lifetime ends.');
      const engineeringProvider = input.providerReservationMinor !== undefined;
      if (engineeringProvider && (input.executionKind !== 'engineering' || !Number.isSafeInteger(input.providerReservationMinor) || input.providerReservationMinor! <= 0 || budget.limitMinor <= 0)) return fail('Provider engineering requires a positive configured reservation and engagement monetary limit.');
      const moneyApplies = !input.subscription && (engineeringProvider || documentKind && documentConfigured === true && (documentReservation ?? 0) > 0 && budget.limitMinor > 0);
      if (input.parentAllocationId && input.executionKind !== 'document') return fail('This delegation profile only allocates document specialist execution.');
      const result = reserveBudget(budget, { ...(input.subscription ? { subscription: input.subscription } : {}), ...(input.parentAllocationId ? { parentAllocationId: input.parentAllocationId } : {}), id: randomUUID(), workItemId: input.workItemId, executionKind: input.executionKind, executionId: input.executionId, attemptId: randomUUID(), fencingGeneration: input.fencingGeneration, runtimeSeconds: input.subscription ? Math.min(allowance[input.executionKind], input.subscription.limits.runtimeSeconds) : input.executionKind === 'harness' ? input.runtimeSeconds ?? allowance.harness : allowance[input.executionKind], costMinor: moneyApplies ? input.providerReservationMinor ?? documentReservation! : 0, moneyApplies, now: now() });
      await save(sql, result.budget, result.reservation, 'reserved'); return result.reservation;
    },
    async get(sql: SqlConnection, execution: BudgetExecution) { return reservation(sql, execution); },
    async dispatch(sql: SqlConnection, execution: BudgetExecution, workerId: string) {
      const current = await reservation(sql, execution); const budget = await account(sql, execution.scope);
      if (execution.subscription) {
        if (!options.subscription) return fail('Subscription execution is not configured.');
        await options.subscription.authorize(sql, execution, { kind: 'agent', id: execution.subscription.agentId }, execution.subscription.purpose);
      } else if (['document', 'participation'].includes(current.executionKind)) {
        await documentAuthority(execution.scope, execution.documentProvider, budget);
        const required = execution.documentProvider?.reservationMinor ?? limits.providerReservationMinor;
        if (!documentConfigured || !required || budget.limitMinor <= 0 || current.moneyStatus === 'not-applicable' || execution.documentProvider && current.costMinor !== required) return fail('Provider dispatch requires the exact admitted declaration, positive limit and reservation. No provider invocation was authorized.');
      }
      if (current.moneyStatus !== 'not-applicable' && (budget.unknownUsage || budget.observedMinor + budget.reservedMinor > budget.limitMinor)) return fail('Unreported or excess provider usage must be reconciled before dispatch.');
      if (budget.consumedRuntimeSeconds + budget.reservedRuntimeSeconds > budget.runtimeLimitSeconds || budget.consumedGenerations + budget.reservedGenerations > budget.generationLimit || budget.activeReservations > budget.concurrencyLimit) return fail('Current execution limits do not cover the outstanding reservations.');
      const result = dispatchBudget(budget, current, { workerId, fencingGeneration: execution.fencingGeneration, now: now() });
      await save(sql, result.budget, result.reservation, 'dispatched'); return result.reservation;
    },
    async authorize(sql: SqlConnection, execution: BudgetExecution, workerId?: string, allowReserved = false) {
      const current = await reservation(sql, execution); const budget = await account(sql, execution.scope);
      if (execution.subscription) {
        if (!options.subscription) return fail('Subscription execution is not configured.');
        await options.subscription.authorize(sql, execution, { kind: 'agent', id: execution.subscription.agentId }, execution.subscription.purpose);
      } else if (['document', 'participation'].includes(current.executionKind)) await documentAuthority(execution.scope, execution.documentProvider, budget);
      if (allowReserved && current.status === 'reserved') {
        if (execution.fencingGeneration !== current.fencingGeneration) throw new DomainError('GRANT_DENIED', 'This budget reservation has an obsolete fencing generation');
        return current;
      }
      if (!workerId) throw new DomainError('GRANT_DENIED', 'The dispatched execution requires its owning worker identity');
      assertReservationAuthority(budget, current, { executionId: execution.id, attemptId: execution.attemptId!, workerId, fencingGeneration: execution.fencingGeneration, now: now() });
      return current;
    },
    async receipt(sql: SqlConnection, execution: BudgetExecution, workerId?: string) {
      const held = await reservation(sql, execution);
      if (!['released', 'reconciled', 'uncertain'].includes(held.status) || held.fencingGeneration !== execution.fencingGeneration || (held.workerId && held.workerId !== workerId)) throw new DomainError('GRANT_DENIED', 'This terminal receipt belongs to another execution attempt or worker');
      return held;
    },
    async stopped(sql: SqlConnection, execution: BudgetExecution, observedMinor: number | null) {
      const held = await reservation(sql, execution);
      if (['released', 'reconciled'].includes(held.status)) return held;
      const budget = await account(sql, execution.scope);
      const result = held.status === 'reserved' ? releaseBudget(budget, held) : reconcileBudget(budget, held, { now: now(), executionStopped: true, observedMinor: held.moneyStatus === 'not-applicable' || held.moneyStatus === 'unknown' ? null : observedMinor, observedRuntimeSeconds: null });
      await save(sql, result.budget, result.reservation, held.status === 'reserved' ? 'released-before-dispatch' : 'execution-stopped'); return result.reservation;
    },
    async fence(sql: SqlConnection, execution: BudgetExecution) {
      if (!execution.budgetReservationId) return;
      const held = await reservation(sql, execution);
      if (['released', 'reconciled', 'uncertain'].includes(held.status)) return;
      const budget = await account(sql, execution.scope);
      const result = held.status === 'reserved' ? releaseBudget(budget, held) : markBudgetUncertain(budget, held, { now: now() });
      await save(sql, result.budget, result.reservation, held.status === 'reserved' ? 'cancelled-before-dispatch' : 'stop-unconfirmed');
    },
    reap,
    async reapAll() {
      for (const budget of await listEntities<Budget>(database, 'execution-budget')) await database.transaction(async (sql) => {
        await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [budget.scope.engagementId]);
        await reap(sql, budget.scope);
      });
    },
    async projection(sql: SqlConnection, scope: Scope) {
      const budget = await account(sql, scope);
      const projection = projectBudget(budget, await listEntities<BudgetReservation>(sql, 'budget-reservation', scope.engagementId));
      const activeLegacyHolds = (await listEntities<{ releaseAt: string }>(sql, 'budget-legacy-hold', scope.engagementId)).filter((hold) => Date.parse(hold.releaseAt) > Date.now()).length;
      return { ...projection, activeLegacyHolds, availableConcurrency: activeLegacyHolds ? 0 : projection.availableConcurrency };
    },
    async updatePolicy(sql: SqlConnection, scope: Scope, expectedRevision: number, policy: { limitMinor: number; runtimeLimitSeconds: number; generationLimit: number; concurrencyLimit: number }) {
      const budget = await account(sql, scope); assertRevision(budget.revision, expectedRevision);
      if (policy.limitMinor < budget.observedMinor + budget.reservedMinor || policy.runtimeLimitSeconds < budget.consumedRuntimeSeconds + budget.reservedRuntimeSeconds || policy.generationLimit < budget.consumedGenerations + budget.reservedGenerations || policy.concurrencyLimit < budget.activeReservations) return fail('The policy cannot discard consumed allowance or existing reservations. Set limits that cover the current ledger.');
      const changed = BudgetSchema.parse({ ...budget, ...policy, revision: budget.revision + 1 });
      await save(sql, changed, undefined, 'policy-updated'); return changed;
    },
    async settle(sql: SqlConnection, scope: Scope, reservationId: string, expectedRevision: number, observedMinor: number, receiptRef: string, recordedBy: string) {
      const budget = await account(sql, scope); assertRevision(budget.revision, expectedRevision);
      const held = await getEntity<BudgetReservation>(sql, 'budget-reservation', reservationId, true);
      if (!held) return fail('The reservation was not found.');
      assertScope(scope, held.scope);
      const others = (await listEntities<BudgetReservation>(sql, 'budget-reservation', scope.engagementId)).filter((entry) => entry.id !== held.id);
      const receiptId = createHash('sha256').update(`${budget.id}:${receiptRef}`).digest('hex');
      const existing = await getEntity(sql, 'budget-provider-receipt', receiptId, true);
      if (existing) throw new DomainError('REVISION_CONFLICT', 'This provider receipt has already been allocated to a reservation.');
      const result = settleUnknownUsage(budget, held, observedMinor, others);
      await putEntity(sql, 'budget-provider-receipt', { id: receiptId, scope, budgetId: budget.id, reservationId, observedMinor, currency: budget.currency, receiptRef, recordedBy, createdAt: now() }, true);
      await save(sql, result.budget, result.reservation, 'provider-receipt-recorded'); return result.budget;
    },
  };
}
export type ExecutionBudgets = ReturnType<typeof createExecutionBudgets>;
