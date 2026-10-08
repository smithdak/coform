import { BudgetProjectionSchema, BudgetReservationSchema, BudgetSchema, type Budget, type BudgetProjection, type BudgetReservation, type SubscriptionExecutionBinding } from '@coform/contracts';
import { assertScope } from './authorization.js';
import { instant, invariant } from './errors.js';

export interface ReservationInput {
  subscription?: SubscriptionExecutionBinding;
  parentAllocationId?: string;
  id: string;
  workItemId: string;
  executionKind: BudgetReservation['executionKind'];
  executionId: string;
  attemptId: string;
  fencingGeneration: number;
  costMinor: number;
  runtimeSeconds: number;
  moneyApplies: boolean;
  now: string;
}
export interface BudgetTransition { budget: Budget; reservation: BudgetReservation }

function nonnegativeInteger(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }
function balance(budget: Budget, changes: Partial<Budget>): Budget {
  return BudgetSchema.parse({ ...budget, ...changes, revision: budget.revision + 1 });
}
function revise(reservation: BudgetReservation, changes: Partial<BudgetReservation>): BudgetReservation {
  return BudgetReservationSchema.parse({ ...reservation, ...changes, revision: reservation.revision + 1 });
}
function bound(budget: Budget, reservation: BudgetReservation): void {
  BudgetSchema.parse(budget);
  BudgetReservationSchema.parse(reservation);
  assertScope(budget.scope, reservation.scope);
  invariant(reservation.budgetId === budget.id, 'REVISION_CONFLICT', 'The reservation belongs to a different budget');
}
function heldSlot(budget: Budget): void {
  invariant(budget.activeReservations > 0, 'REVISION_CONFLICT', 'The budget ledger no longer contains the execution slot');
}

/** Lock the engagement budget, then persist both records and an immutable ledger event atomically. */
export function reserveBudget(budget: Budget, input: ReservationInput): BudgetTransition {
  BudgetSchema.parse(budget);
  invariant(!input.parentAllocationId || input.executionKind === 'document', 'BUDGET_EXHAUSTED', 'This parent allocation only supports document specialist reservations');
  const validRuntime = input.executionKind === 'harness' ? input.runtimeSeconds >= 30 && input.runtimeSeconds <= 3600 : input.runtimeSeconds > 0 && input.runtimeSeconds <= 120;
  invariant(nonnegativeInteger(input.costMinor) && Number.isSafeInteger(input.runtimeSeconds) && validRuntime,
    'BUDGET_EXHAUSTED', 'Reservations require nonnegative cost and a bounded runtime allowance (harness 30–3600 seconds; other execution 1–120 seconds)');
  invariant(input.moneyApplies || input.costMinor === 0, 'BUDGET_EXHAUSTED', 'Execution without API monetary accounting cannot reserve provider money');
  invariant(!input.subscription || !input.moneyApplies && input.costMinor === 0, 'BUDGET_EXHAUSTED', 'Subscription usage cannot be represented as an API monetary reservation');
  const generationUnits = ['document', 'participation', 'engineering', 'delivery-build', 'harness'].includes(input.executionKind) ? 1 : 0;
  if (input.moneyApplies) {
    invariant(!budget.unknownUsage, 'BUDGET_EXHAUSTED', 'Reconcile unreported usage before reserving additional spend');
    invariant(budget.observedMinor + budget.reservedMinor + input.costMinor <= budget.limitMinor,
      'BUDGET_EXHAUSTED', 'The execution would exceed the engagement cost limit');
  }
  invariant(budget.consumedRuntimeSeconds + budget.reservedRuntimeSeconds + input.runtimeSeconds <= budget.runtimeLimitSeconds &&
    budget.consumedGenerations + budget.reservedGenerations + generationUnits <= budget.generationLimit &&
    budget.activeReservations + 1 <= budget.concurrencyLimit,
  'BUDGET_EXHAUSTED', 'The execution would exceed the engagement cumulative time, attempt, or concurrency limit');
  return {
    budget: balance(budget, {
      reservedMinor: budget.reservedMinor + input.costMinor,
      reservedRuntimeSeconds: budget.reservedRuntimeSeconds + input.runtimeSeconds,
      reservedGenerations: budget.reservedGenerations + generationUnits,
      activeReservations: budget.activeReservations + 1,
    }),
    reservation: BudgetReservationSchema.parse({
      ...(input.subscription ? { subscription: input.subscription } : {}),
      ...(input.parentAllocationId ? { parentAllocationId: input.parentAllocationId } : {}),
      id: input.id, budgetId: budget.id, revision: 1, scope: budget.scope, workItemId: input.workItemId,
      executionKind: input.executionKind, executionId: input.executionId, attemptId: input.attemptId,
      fencingGeneration: input.fencingGeneration, costMinor: input.costMinor, runtimeSeconds: input.runtimeSeconds,
      generationUnits, moneyStatus: input.moneyApplies ? 'reserved' : 'not-applicable', status: 'reserved',
      observedMinor: null, observedRuntimeSeconds: null, createdAt: input.now,
    }),
  };
}

/** First dispatch consumes the entire allowance once. Retrying transport never grants another invocation. */
export function dispatchBudget(budget: Budget, reservation: BudgetReservation, input: {
  workerId: string; fencingGeneration: number; now: string;
}): BudgetTransition {
  bound(budget, reservation);
  heldSlot(budget);
  invariant(reservation.status === 'reserved', 'REVISION_CONFLICT', 'The attempt has already dispatched or settled');
  invariant(input.fencingGeneration === reservation.fencingGeneration, 'STALE_FENCE', 'The reservation has an obsolete fencing generation');
  invariant(instant(input.now) >= instant(reservation.createdAt), 'REVISION_CONFLICT', 'Dispatch cannot precede its reservation');
  invariant(budget.reservedMinor >= reservation.costMinor && budget.reservedRuntimeSeconds >= reservation.runtimeSeconds && budget.reservedGenerations >= reservation.generationUnits,
    'REVISION_CONFLICT', 'The ledger no longer holds the reserved allowance');
  if (reservation.moneyStatus === 'reserved') {
    invariant(!budget.unknownUsage, 'BUDGET_EXHAUSTED', 'Reconcile unreported usage before dispatching additional spend');
    invariant(budget.observedMinor + budget.reservedMinor <= budget.limitMinor,
      'BUDGET_EXHAUSTED', 'Current reservations exceed the engagement cost limit');
  }
  invariant(budget.consumedRuntimeSeconds + budget.reservedRuntimeSeconds <= budget.runtimeLimitSeconds &&
    budget.consumedGenerations + budget.reservedGenerations <= budget.generationLimit &&
    budget.activeReservations <= budget.concurrencyLimit,
  'BUDGET_EXHAUSTED', 'Current reservations exceed the engagement time, attempt, or concurrency limit');
  return {
    budget: balance(budget, {
      reservedRuntimeSeconds: budget.reservedRuntimeSeconds - reservation.runtimeSeconds,
      consumedRuntimeSeconds: budget.consumedRuntimeSeconds + reservation.runtimeSeconds,
      reservedGenerations: budget.reservedGenerations - reservation.generationUnits,
      consumedGenerations: budget.consumedGenerations + reservation.generationUnits,
    }),
    reservation: revise(reservation, {
      status: 'dispatched', workerId: input.workerId, dispatchedAt: input.now,
      deadlineAt: new Date(instant(input.now) + reservation.runtimeSeconds * 1_000).toISOString(),
    }),
  };
}

/** This budget check supplements current membership, work, grant, and lease authorization. */
export function assertReservationAuthority(budget: Budget, reservation: BudgetReservation, input: {
  executionId: string; attemptId: string; workerId: string; fencingGeneration: number; now: string;
}): void {
  bound(budget, reservation);
  heldSlot(budget);
  invariant(reservation.status === 'dispatched' && reservation.executionId === input.executionId &&
    reservation.attemptId === input.attemptId && reservation.workerId === input.workerId && reservation.fencingGeneration === input.fencingGeneration,
  'STALE_FENCE', 'This worker does not own the dispatched execution attempt');
  invariant(instant(input.now) >= instant(reservation.dispatchedAt!) && instant(input.now) < instant(reservation.deadlineAt!),
    'STALE_FENCE', 'The fixed execution deadline has expired or has not begun');
}

/** Revocation cannot free a slot while its process may still be executing. */
export function markBudgetUncertain(budget: Budget, reservation: BudgetReservation, input: { now: string }): BudgetTransition {
  bound(budget, reservation);
  heldSlot(budget);
  invariant(reservation.status === 'dispatched', 'REVISION_CONFLICT', 'Only a dispatched attempt may become uncertain');
  invariant(instant(input.now) >= instant(reservation.dispatchedAt!), 'REVISION_CONFLICT', 'Uncertainty cannot precede dispatch');
  const provider = reservation.moneyStatus !== 'not-applicable';
  return {
    budget: balance(budget, { unknownUsage: budget.unknownUsage || provider }),
    reservation: revise(reservation, { status: 'uncertain', moneyStatus: provider ? 'unknown' : 'not-applicable' }),
  };
}

/** Accounting settlement does not publish artifacts or repeat an uncertain external effect. */
export function reconcileBudget(budget: Budget, reservation: BudgetReservation, input: {
  now: string; executionStopped: boolean; observedMinor: number | null; observedRuntimeSeconds: number | null;
}): BudgetTransition {
  bound(budget, reservation);
  heldSlot(budget);
  invariant(reservation.status === 'dispatched' || reservation.status === 'uncertain',
    'REVISION_CONFLICT', 'This reservation is undispatched or already reconciled');
  invariant(instant(input.now) >= instant(reservation.dispatchedAt!) && (input.executionStopped || instant(input.now) >= instant(reservation.deadlineAt!)),
    'REVISION_CONFLICT', 'The execution slot remains held until confirmed stop or its fixed deadline');
  invariant(input.observedMinor === null || nonnegativeInteger(input.observedMinor), 'BUDGET_EXHAUSTED', 'Observed usage must be a nonnegative amount or explicitly unknown');
  invariant(input.observedRuntimeSeconds === null || Number.isFinite(input.observedRuntimeSeconds) && input.observedRuntimeSeconds >= 0,
    'BUDGET_EXHAUSTED', 'Observed runtime must be nonnegative or explicitly unknown');
  const provider = reservation.moneyStatus !== 'not-applicable';
  invariant(provider || input.observedMinor === null, 'REVISION_CONFLICT', 'Subscription and local costs are unmeasured, not reported provider charges');
  invariant(reservation.moneyStatus !== 'unknown' || input.observedMinor === null,
    'REVISION_CONFLICT', 'Settle an existing unknown charge separately with all remaining unknown reservations');
  invariant(!provider || budget.reservedMinor >= reservation.costMinor, 'REVISION_CONFLICT', 'The ledger no longer holds the monetary reservation');
  const reported = provider && input.observedMinor !== null;
  return {
    budget: balance(budget, {
      activeReservations: budget.activeReservations - 1,
      reservedMinor: budget.reservedMinor - (reported ? reservation.costMinor : 0),
      observedMinor: budget.observedMinor + (reported ? input.observedMinor! : 0),
      unknownUsage: budget.unknownUsage || provider && !reported,
    }),
    reservation: revise(reservation, {
      status: 'reconciled', moneyStatus: provider ? reported ? 'reported' : 'unknown' : 'not-applicable',
      observedMinor: input.observedMinor, observedRuntimeSeconds: input.observedRuntimeSeconds,
    }),
  };
}

/** Only a never-dispatched attempt refunds allowance. The original planned cost remains auditable. */
export function releaseBudget(budget: Budget, reservation: BudgetReservation): BudgetTransition {
  bound(budget, reservation);
  heldSlot(budget);
  invariant(reservation.status === 'reserved', 'REVISION_CONFLICT', 'Dispatched allowance cannot be refunded');
  invariant(budget.reservedMinor >= reservation.costMinor && budget.reservedRuntimeSeconds >= reservation.runtimeSeconds &&
    budget.reservedGenerations >= reservation.generationUnits, 'REVISION_CONFLICT', 'The ledger no longer holds the reservation');
  return {
    budget: balance(budget, {
      reservedMinor: budget.reservedMinor - reservation.costMinor,
      reservedRuntimeSeconds: budget.reservedRuntimeSeconds - reservation.runtimeSeconds,
      reservedGenerations: budget.reservedGenerations - reservation.generationUnits,
      activeReservations: budget.activeReservations - 1,
    }),
    reservation: revise(reservation, { status: 'released', moneyStatus: 'not-applicable' }),
  };
}

/** The repository must supply every other unknown hold under the same engagement lock. */
export function settleUnknownUsage(budget: Budget, reservation: BudgetReservation, observedMinor: number,
  otherUnknownReservations: readonly BudgetReservation[]): BudgetTransition {
  bound(budget, reservation);
  invariant(reservation.status === 'reconciled' && reservation.moneyStatus === 'unknown' && nonnegativeInteger(observedMinor) &&
    budget.reservedMinor >= reservation.costMinor, 'REVISION_CONFLICT', 'Only an unresolved usage reservation can be settled');
  for (const other of otherUnknownReservations) {
    bound(budget, other);
    invariant(other.id !== reservation.id, 'REVISION_CONFLICT', 'The remaining unknown reservations cannot include the settled reservation');
  }
  return {
    budget: balance(budget, {
      reservedMinor: budget.reservedMinor - reservation.costMinor,
      observedMinor: budget.observedMinor + observedMinor,
      unknownUsage: otherUnknownReservations.some((item) => item.moneyStatus === 'unknown'),
    }),
    reservation: revise(reservation, { moneyStatus: 'reported', observedMinor }),
  };
}

export function projectBudget(budget: Budget, reservations: readonly BudgetReservation[]): BudgetProjection {
  BudgetSchema.parse(budget);
  for (const reservation of reservations) bound(budget, reservation);
  return BudgetProjectionSchema.parse({
    budget,
    availableRuntimeSeconds: Math.max(0, budget.runtimeLimitSeconds - budget.consumedRuntimeSeconds - budget.reservedRuntimeSeconds),
    availableGenerations: Math.max(0, budget.generationLimit - budget.consumedGenerations - budget.reservedGenerations),
    availableConcurrency: Math.max(0, budget.concurrencyLimit - budget.activeReservations),
    subscriptionAttempts: reservations.filter(reservation => reservation.subscription && reservation.dispatchedAt).length,
    unknownMoneyReservations: reservations.filter((reservation) => reservation.moneyStatus === 'unknown').length,
  });
}
