import { BudgetReconciliationSchema, ProviderReceiptInputSchema, type BudgetProjection, type BudgetReconciliation, type ProviderReceiptInput, type ReconciliationAttempt } from '@coform/contracts';
import { api } from './api';
import { readBudgetProjection } from './Budget';
import { CreationIntent } from './creation-intent';

export function readReconciliation(value: unknown, engagementId: string, state: BudgetReconciliation['state'], page: number): BudgetReconciliation {
  const parsed = BudgetReconciliationSchema.safeParse(value);
  if (!parsed.success) throw new Error('The provider receipt history is incomplete. Refresh before recording a charge.');
  if (parsed.data.scope.engagementId !== engagementId || parsed.data.state !== state || parsed.data.page !== page) throw new Error('The provider receipt history does not belong to this view.');
  return parsed.data;
}
export type ReceiptReview = { budgetId: string; budgetRevision: number; currency: string; scope: BudgetReconciliation['scope']; state: BudgetReconciliation['state']; page: number; attempt: ReconciliationAttempt };
export type ReceiptRecovery = { review: ReceiptReview | null; amount: string; reference: string; confirmed: boolean; intent: CreationIntent<BudgetProjection> | null; error: string };
export const receiptRecovery = (): ReceiptRecovery => ({ review: null, amount: '', reference: '', confirmed: false, intent: null, error: '' });
export function reviewReceipt(view: BudgetReconciliation, attempt: ReconciliationAttempt): ReceiptReview {
  if (!attempt.canRecord || attempt.status !== 'reconciled' || attempt.moneyStatus !== 'unknown' || !view.rows.some(row => row.reservationId === attempt.reservationId && row.attemptId === attempt.attemptId)) throw new Error('This attempt is not a confirmed stopped execution with an unknown charge.');
  return structuredClone({ budgetId: view.budgetId, budgetRevision: view.budgetRevision, currency: view.currency, scope: view.scope, state: view.state, page: view.page, attempt });
}
export function receiptReviewVisible(review: ReceiptReview | null, view: BudgetReconciliation | undefined, error: unknown): boolean {
  return Boolean(review && view && !error && view.state === review.state && view.page === review.page && view.budgetId === review.budgetId && view.rows.some(row => row.reservationId === review.attempt.reservationId && row.attemptId === review.attempt.attemptId));
}
export function providerReceiptInput(recovery: ReceiptRecovery): ProviderReceiptInput {
  if (!recovery.review) throw new Error('Choose an authorized provider attempt first.');
  if (!/^[0-9]+$/.test(recovery.amount) || !Number.isSafeInteger(Number(recovery.amount))) throw new Error('Enter the actual charge as a whole number of currency minor units. Missing or estimated charges cannot settle a hold.');
  if (!recovery.confirmed) throw new Error('Confirm that the final provider charge belongs to this exact attempt.');
  const parsed = ProviderReceiptInputSchema.safeParse({ expectedRevision: recovery.review.budgetRevision, reservationId: recovery.review.attempt.reservationId, observedMinor: Number(recovery.amount), receiptRef: recovery.reference });
  if (!parsed.success) throw new Error('Enter a nonsecret provider receipt reference of 1–2,000 characters.');
  return parsed.data;
}
export async function executeProviderReceipt(intent: CreationIntent<BudgetProjection>, review: ReceiptReview, send: typeof api = api): Promise<BudgetProjection> {
  return intent.execute(async <T>(path: string, options: { method: string; body: unknown; idempotencyKey: string }): Promise<T> => {
    const result = readBudgetProjection(await send<unknown>(path, options), review.scope.engagementId);
    if (result.budget.id !== review.budgetId || result.budget.currency !== review.currency || JSON.stringify(result.budget.scope) !== JSON.stringify(review.scope) || result.budget.revision <= review.budgetRevision) throw new Error('The receipt result does not confirm the reviewed accounting revision. Retry the exact record operation.');
    return result as T;
  });
}
