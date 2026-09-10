import { describe, expect, it } from 'vitest';
import { BudgetReservationSchema, BudgetSchema } from '@coform/contracts';
import {
  assertReservationAuthority, dispatchBudget, markBudgetUncertain, projectBudget, reconcileBudget,
  releaseBudget, reserveBudget, settleUnknownUsage, type ReservationInput,
} from '../src/index.js';
import { budget, now } from './fixtures.js';

const request: ReservationInput = {
  id: 'reservation-1', workItemId: 'work-1', executionKind: 'document', executionId: 'run-1',
  attemptId: 'attempt-1', fencingGeneration: 7, runtimeSeconds: 60, costMinor: 0, moneyApplies: false, now,
};
const worker = { workerId: 'process-1', fencingGeneration: 7, now };
const stopped = { now, executionStopped: true, observedMinor: null, observedRuntimeSeconds: null };
const authority = { ...worker, executionId: request.executionId, attemptId: request.attemptId };

describe('persisted execution reservations', () => {
  it('bounds subscription harness turns independently while retaining shared attempt accounting and older execution limits', () => {
    const account = { ...budget, runtimeLimitSeconds: 5_000 };
    const admitted = reserveBudget(account, { ...request, executionKind: 'harness', workItemId: 'native-session', runtimeSeconds: 3600 });
    expect(admitted.reservation).toMatchObject({ executionKind: 'harness', runtimeSeconds: 3600, generationUnits: 1, moneyStatus: 'not-applicable', observedMinor: null });
    const dispatched = dispatchBudget(admitted.budget, admitted.reservation, worker);
    expect(dispatched.budget).toMatchObject({ consumedRuntimeSeconds: 3600, consumedGenerations: 1, activeReservations: 1 });
    expect(dispatched.reservation.deadlineAt).toBe('2026-09-09T13:00:00.000Z');
    expect(() => reserveBudget(account, { ...request, executionKind: 'harness', runtimeSeconds: 29 })).toThrow('bounded runtime');
    expect(() => reserveBudget(account, { ...request, executionKind: 'harness', runtimeSeconds: 3601 })).toThrow('bounded runtime');
    for (const executionKind of ['document', 'engineering', 'delivery-build'] as const) {
      expect(() => reserveBudget(account, { ...request, executionKind, runtimeSeconds: 121 })).toThrow('bounded runtime');
      expect(BudgetReservationSchema.safeParse({ ...admitted.reservation, executionKind }).success).toBe(false);
    }
  });

  it('charges full allowance at dispatch once and never refunds a quick successful attempt', () => {
    const reserved = reserveBudget(budget, request);
    expect(reserved.budget).toMatchObject({ reservedRuntimeSeconds: 60, consumedRuntimeSeconds: 0, reservedGenerations: 1, activeReservations: 1, revision: 2 });
    const dispatched = dispatchBudget(reserved.budget, reserved.reservation, worker);
    expect(dispatched.budget).toMatchObject({ reservedRuntimeSeconds: 0, consumedRuntimeSeconds: 60, reservedGenerations: 0, consumedGenerations: 1, activeReservations: 1 });
    expect(dispatched.reservation).toMatchObject({ revision: 2, workerId: 'process-1', deadlineAt: '2026-09-09T12:01:00.000Z' });
    expect(() => dispatchBudget(dispatched.budget, dispatched.reservation, worker)).toThrow('already dispatched');
    const done = reconcileBudget(dispatched.budget, dispatched.reservation, { ...stopped, observedRuntimeSeconds: 0.5 });
    expect(done.budget).toMatchObject({ consumedRuntimeSeconds: 60, consumedGenerations: 1, activeReservations: 0 });
    expect(done.reservation.observedRuntimeSeconds).toBe(0.5);
    expect(() => releaseBudget(done.budget, done.reservation)).toThrow();
  });

  it('stops sequential zero-cost retries at cumulative runtime rather than only concurrent runtime', () => {
    let current = budget;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const admitted = reserveBudget(current, { ...request, id: `reservation-${attempt}`, attemptId: `attempt-${attempt}` });
      const dispatched = dispatchBudget(admitted.budget, admitted.reservation, worker);
      current = reconcileBudget(dispatched.budget, dispatched.reservation, stopped).budget;
    }
    expect(current.consumedRuntimeSeconds).toBe(120);
    expect(() => reserveBudget(current, { ...request, runtimeSeconds: 1 })).toThrow('cumulative');
  });

  it('shares slots and cumulative runtime between documents, builds, and release supervision', () => {
    const doc = reserveBudget(budget, { ...request, runtimeSeconds: 40 });
    const build = reserveBudget(doc.budget, { ...request, id: 'build-hold', executionKind: 'delivery-build', executionId: 'build-1', runtimeSeconds: 40 });
    expect(build.budget).toMatchObject({ activeReservations: 2, reservedGenerations: 2, reservedRuntimeSeconds: 80 });
    expect(() => reserveBudget(build.budget, { ...request, executionKind: 'delivery-release', runtimeSeconds: 1 })).toThrow('concurrency');
    const released = releaseBudget(build.budget, build.reservation);
    const promotion = reserveBudget(released.budget, { ...request, id: 'release-hold', executionKind: 'delivery-release', runtimeSeconds: 30 });
    expect(promotion.reservation.generationUnits).toBe(0);
    expect(promotion.budget.reservedRuntimeSeconds).toBe(70);
  });

  it('counts generation attempts independently from fencing generations', () => {
    const reserved = reserveBudget({ ...budget, generationLimit: 1 }, { ...request, fencingGeneration: 900 });
    const dispatched = dispatchBudget(reserved.budget, reserved.reservation, { ...worker, fencingGeneration: 900 });
    const settled = reconcileBudget(dispatched.budget, dispatched.reservation, stopped);
    expect(settled.budget.consumedGenerations).toBe(1);
    expect(() => reserveBudget(settled.budget, { ...request, runtimeSeconds: 1 })).toThrow('attempt');
    expect(reserveBudget(settled.budget, { ...request, executionKind: 'delivery-reconcile', runtimeSeconds: 1 }).reservation.generationUnits).toBe(0);
  });

  it('charges engineering observation and development integration without inventing generation attempts', () => {
    const held = reserveBudget({ ...budget, concurrencyLimit: 1 }, { ...request, executionKind: 'engineering' });
    const dispatched = dispatchBudget(held.budget, held.reservation, worker);
    const uncertain = markBudgetUncertain(dispatched.budget, dispatched.reservation, { now });
    expect(() => reserveBudget(uncertain.budget, { ...request, executionKind: 'engineering-reconcile', runtimeSeconds: 30 })).toThrow('concurrency');
    const afterDeadline = '2026-09-09T12:01:01.000Z';
    const expired = reconcileBudget(uncertain.budget, uncertain.reservation, { ...stopped, now: afterDeadline, executionStopped: false });
    let current = expired.budget;
    for (const executionKind of ['engineering-reconcile', 'delivery-integrate'] as const) {
      const admitted = reserveBudget(current, { ...request, id: executionKind, executionKind, executionId: executionKind, attemptId: executionKind, runtimeSeconds: 30, now: afterDeadline });
      expect(admitted.reservation.generationUnits).toBe(0);
      const started = dispatchBudget(admitted.budget, admitted.reservation, { ...worker, now: afterDeadline });
      current = reconcileBudget(started.budget, started.reservation, { ...stopped, now: afterDeadline }).budget;
    }
    expect(current).toMatchObject({ consumedRuntimeSeconds: 120, consumedGenerations: 1, activeReservations: 0, unknownUsage: false });
  });

  it('returns all undispatched holds on a configuration blocker without inventing provider usage', () => {
    const held = reserveBudget(budget, { ...request, costMinor: 30, moneyApplies: true });
    const canceled = releaseBudget(held.budget, held.reservation);
    expect(canceled.budget).toMatchObject({ reservedRuntimeSeconds: 0, reservedGenerations: 0, reservedMinor: 0, consumedRuntimeSeconds: 0, consumedGenerations: 0, activeReservations: 0 });
    expect(canceled.reservation).toMatchObject({ status: 'released', costMinor: 30, observedMinor: null, observedRuntimeSeconds: null });
    expect(() => releaseBudget(canceled.budget, canceled.reservation)).toThrow();
  });

  it('retains uncertain slots until fixed deadline even when authority is revoked', () => {
    const reserved = reserveBudget({ ...budget, concurrencyLimit: 1 }, request);
    const running = dispatchBudget(reserved.budget, reserved.reservation, worker);
    const uncertain = markBudgetUncertain(running.budget, running.reservation, { now });
    expect(uncertain.budget.activeReservations).toBe(1);
    expect(() => assertReservationAuthority(uncertain.budget, uncertain.reservation, authority)).toThrow('does not own');
    expect(() => reserveBudget(uncertain.budget, { ...request, runtimeSeconds: 1 })).toThrow('concurrency');
    expect(() => reconcileBudget(uncertain.budget, uncertain.reservation, { ...stopped, executionStopped: false, now: '2026-09-09T12:00:59.999Z' })).toThrow('remains held');
    const expired = reconcileBudget(uncertain.budget, uncertain.reservation, { ...stopped, executionStopped: false, now: uncertain.reservation.deadlineAt! });
    expect(expired.budget).toMatchObject({ activeReservations: 0, consumedRuntimeSeconds: 60, unknownUsage: false });
  });

  it('permits confirmed early stop to release only its slot, including revoked work accounting', () => {
    const reserved = reserveBudget(budget, request);
    const running = dispatchBudget(reserved.budget, reserved.reservation, worker);
    const uncertain = markBudgetUncertain(running.budget, running.reservation, { now });
    const stoppedEarly = reconcileBudget(uncertain.budget, uncertain.reservation, stopped);
    expect(stoppedEarly.budget).toMatchObject({ activeReservations: 0, consumedRuntimeSeconds: 60 });
    expect(stoppedEarly.reservation.status).toBe('reconciled');
  });

  it('binds worker, attempt, execution, fencing, and exact deadline without replenishing on heartbeats', () => {
    const reserved = reserveBudget(budget, request);
    expect(() => dispatchBudget(reserved.budget, reserved.reservation, { ...worker, fencingGeneration: 6 })).toThrow('obsolete');
    const running = dispatchBudget(reserved.budget, reserved.reservation, worker);
    for (const patch of [{ workerId: 'process-2' }, { attemptId: 'other-attempt' }, { executionId: 'other-run' }, { fencingGeneration: 8 }, { now: running.reservation.deadlineAt! }]) {
      expect(() => assertReservationAuthority(running.budget, running.reservation, { ...authority, ...patch })).toThrow();
    }
    for (let second = 0; second < 60; second++) {
      assertReservationAuthority(running.budget, running.reservation, { ...authority, now: new Date(Date.parse(now) + second * 1000).toISOString() });
    }
    expect(running.reservation.deadlineAt).toBe('2026-09-09T12:01:00.000Z');
    expect(running.budget.consumedRuntimeSeconds).toBe(60);
  });

  it('blocks admitted paid dispatch after a sibling reports unknown usage, while bounded local work remains possible', () => {
    const providerA = reserveBudget({ ...budget, runtimeLimitSeconds: 300, concurrencyLimit: 3 }, { ...request, moneyApplies: true, costMinor: 20 });
    const providerB = reserveBudget(providerA.budget, { ...request, id: 'provider-b', moneyApplies: true, costMinor: 20 });
    const local = reserveBudget(providerB.budget, { ...request, id: 'local', executionKind: 'delivery-build' });
    const runningA = dispatchBudget(local.budget, providerA.reservation, worker);
    const unknownA = markBudgetUncertain(runningA.budget, runningA.reservation, { now });
    expect(() => dispatchBudget(unknownA.budget, providerB.reservation, worker)).toThrow('unreported');
    expect(dispatchBudget(unknownA.budget, local.reservation, worker).reservation.moneyStatus).toBe('not-applicable');
    expect(unknownA.budget).toMatchObject({ reservedMinor: 40, unknownUsage: true });
  });

  it.each([
    { runtimeLimitSeconds: 59 }, { generationLimit: 0 }, { concurrencyLimit: 0 },
  ])('rechecks current operator limits before dispatch: %j', (changedLimits) => {
    const held = reserveBudget(budget, request);
    expect(() => dispatchBudget({ ...held.budget, ...changedLimits }, held.reservation, worker)).toThrow('limit');
  });

  it('retains each unknown provider hold until its own independent receipt is settled', () => {
    const first = reserveBudget(budget, { ...request, moneyApplies: true, costMinor: 30 });
    const second = reserveBudget(first.budget, { ...request, id: 'reservation-2', moneyApplies: true, costMinor: 30 });
    const run1 = dispatchBudget(second.budget, first.reservation, worker);
    const run2 = dispatchBudget(run1.budget, second.reservation, worker);
    const unknown1 = markBudgetUncertain(run2.budget, run1.reservation, { now });
    const done1 = reconcileBudget(unknown1.budget, unknown1.reservation, stopped);
    const done2 = reconcileBudget(done1.budget, run2.reservation, stopped);
    expect(() => reconcileBudget(unknown1.budget, unknown1.reservation, { ...stopped, observedMinor: 10 })).toThrow('separately');
    const settled1 = settleUnknownUsage(done2.budget, done1.reservation, 20, [done2.reservation]);
    expect(settled1.budget).toMatchObject({ reservedMinor: 30, observedMinor: 20, unknownUsage: true });
    const settled2 = settleUnknownUsage(settled1.budget, done2.reservation, 0, []);
    expect(settled2.budget).toMatchObject({ reservedMinor: 0, observedMinor: 20, unknownUsage: false, consumedRuntimeSeconds: 120 });
  });

  it('rejects cross-client reservations and projects only engagement aggregates', () => {
    const held = reserveBudget(budget, request);
    const foreign = { ...held.reservation, scope: { ...held.reservation.scope, clientId: 'other-client' } };
    expect(() => dispatchBudget(held.budget, foreign, worker)).toThrow('different');
    expect(() => projectBudget(held.budget, [foreign])).toThrow('different');
    const view = projectBudget(held.budget, [held.reservation]);
    expect(view).toMatchObject({ availableRuntimeSeconds: 60, availableGenerations: 19, availableConcurrency: 1, unknownMoneyReservations: 0 });
    expect(JSON.stringify(view)).not.toContain('run-1');
    expect(JSON.stringify(view)).not.toContain('work-1');
  });

  it('requires explicit history markers and rejects forged allowance/deadline representations', () => {
    const { accountingStartedAt: _started, historicalUsage: _history, consumedRuntimeSeconds: _consumed, ...legacy } = budget;
    expect(BudgetSchema.safeParse(legacy).success).toBe(false);
    const held = reserveBudget(budget, request);
    expect(BudgetReservationSchema.safeParse({ ...held.reservation, generationUnits: 0 }).success).toBe(false);
    const running = dispatchBudget(held.budget, held.reservation, worker);
    expect(BudgetReservationSchema.safeParse({ ...running.reservation, deadlineAt: '2026-09-09T12:02:00.000Z' }).success).toBe(false);
    expect(() => reserveBudget(budget, { ...request, runtimeSeconds: 121 })).toThrow('120');
    expect(() => reserveBudget(budget, { ...request, runtimeSeconds: 0 })).toThrow('120');
    expect(() => reconcileBudget(running.budget, running.reservation, { ...stopped, observedMinor: 0 })).toThrow('unmeasured');
  });
});
