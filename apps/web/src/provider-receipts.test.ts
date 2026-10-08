import { describe, expect, it } from 'vitest';
import { BudgetReconciliationSchema, type BudgetProjection } from '@coform/contracts';
import { ApiError, type api } from './api';
import { CreationIntent } from './creation-intent';
import { executeProviderReceipt, providerReceiptInput, readReconciliation, receiptRecovery, receiptReviewVisible, reviewReceipt } from './provider-receipts';
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const view = () => BudgetReconciliationSchema.parse({ schemaVersion: 1, scope, budgetId: 'budget', budgetRevision: 8, currency: 'USD', generatedAt: '2026-09-09T12:00:00.000Z', coverage: 'currently-authorized-shared-provider-attempts', state: 'unresolved', page: 0, pageSize: 20, total: 1, rows: [{ reservationId: 'reservation', executionId: 'run', attemptId: 'attempt', executionKind: 'document', subject: { kind: 'work', id: 'work', title: 'Reviewed task' }, status: 'reconciled', moneyStatus: 'unknown', heldMinor: 50, observedMinor: null, dispatchedAt: '2026-09-09T11:00:00.000Z', canRecord: true }] });
const response = (): BudgetProjection => ({ budget: { id: 'budget', scope, revision: 9, accountingStartedAt: '2026-09-09T10:00:00.000Z', historicalUsage: 'none', currency: 'USD', limitMinor: 1000, reservedMinor: 0, observedMinor: 125, unknownUsage: false, runtimeLimitSeconds: 600, reservedRuntimeSeconds: 0, consumedRuntimeSeconds: 120, generationLimit: 5, reservedGenerations: 0, consumedGenerations: 1, concurrencyLimit: 2, activeReservations: 0 }, subscriptionAttempts: 0, availableRuntimeSeconds: 480, availableGenerations: 4, availableConcurrency: 2, unknownMoneyReservations: 0 });

describe('provider receipt review', () => {
  it('hides retained source details when a fresh authorized page omits the selection or access fails', () => {
    const data = view(); const review = reviewReceipt(data, data.rows[0]!);
    expect(receiptReviewVisible(review, data, null)).toBe(true);
    expect(receiptReviewVisible(review, { ...data, rows: [], total: 0 }, null)).toBe(false);
    expect(receiptReviewVisible(review, data, new ApiError('Revoked', 'ACCESS_DENIED', 403))).toBe(false);
    expect(receiptReviewVisible(review, { ...data, state: 'reported' }, null)).toBe(false);
    expect(receiptReviewVisible(review, { ...data, page: 1 }, null)).toBe(false);
  });
  it('requires a stopped authorized attempt and an explicit actual whole-unit amount, including confirmed zero', () => {
    const data = view(); const recovery = receiptRecovery(); recovery.review = reviewReceipt(data, data.rows[0]!); recovery.reference = 'nonsecret-charge-reference';
    expect(recovery.amount).toBe('');
    for (const amount of ['', '1.25', '-1', '1e3', '9007199254740992']) { recovery.amount = amount; expect(() => providerReceiptInput(recovery)).toThrow('whole number'); }
    recovery.amount = '0'; expect(() => providerReceiptInput(recovery)).toThrow('Confirm'); recovery.confirmed = true;
    expect(providerReceiptInput(recovery)).toEqual({ expectedRevision: 8, reservationId: 'reservation', observedMinor: 0, receiptRef: 'nonsecret-charge-reference' });
    expect(() => reviewReceipt(data, { ...data.rows[0]!, status: 'uncertain', canRecord: false })).toThrow('confirmed stopped');
    expect(() => reviewReceipt(data, { ...data.rows[0]!, reservationId: 'not-listed' })).toThrow('confirmed stopped');
    expect(() => readReconciliation(data, 'different', 'unresolved', 0)).toThrow('does not belong');
    expect(() => readReconciliation(data, 'engagement', 'reported', 0)).toThrow('does not belong');
  });
  it('pins the exact attempt, accounting revision and receipt through lost response and revoked replay', async () => {
    const data = view(); const recovery = receiptRecovery(); const review = reviewReceipt(data, data.rows[0]!); recovery.review = review; recovery.amount = '125'; recovery.reference = 'charge-125'; recovery.confirmed = true;
    const intent = new CreationIntent<BudgetProjection>('/receipts', providerReceiptInput(recovery)); const calls: unknown[] = []; let attempt = 0;
    const send: typeof api = async <T>(_path: string, options = {}): Promise<T> => {
      calls.push(structuredClone(options)); attempt++;
      if (attempt === 1) throw new TypeError('Committed response lost');
      if (attempt === 2) throw new ApiError('Original source revoked', 'ACCESS_DENIED', 403);
      return response() as T;
    };
    await expect(executeProviderReceipt(intent, review, send)).rejects.toThrow('lost');
    recovery.amount = '999'; data.budgetRevision = 100; data.rows[0]!.attemptId = 'other-attempt';
    await expect(executeProviderReceipt(intent, review, send)).rejects.toThrow('revoked'); expect(intent.uncertain).toBe(true);
    expect(await executeProviderReceipt(intent, review, send)).toEqual(response());
    expect(calls).toEqual(Array.from({ length: 3 }, () => ({ method: 'POST', idempotencyKey: intent.idempotencyKey, body: { expectedRevision: 8, reservationId: 'reservation', observedMinor: 125, receiptRef: 'charge-125' } })));
  });
  it('keeps an ambiguous result unconfirmed when its response account or revision is wrong', async () => {
    const data = view(); const review = reviewReceipt(data, data.rows[0]!); const intent = new CreationIntent<BudgetProjection>('/receipts', {});
    for (const budget of [{ ...response().budget, id: 'other' }, { ...response().budget, revision: 8 }, { ...response().budget, scope: { ...scope, workspaceId: 'other' } }]) {
      const send: typeof api = async <T>(): Promise<T> => ({ ...response(), budget }) as T;
      await expect(executeProviderReceipt(intent, review, send)).rejects.toThrow('does not confirm'); expect(intent.uncertain).toBe(true); expect(intent.saved).toBeUndefined();
    }
  });
});
