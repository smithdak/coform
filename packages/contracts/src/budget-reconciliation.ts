import { z } from 'zod';
import { IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';

export const ProviderReceiptInputSchema = z.strictObject({
  expectedRevision: RevisionSchema, reservationId: IdSchema,
  observedMinor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  receiptRef: z.string().trim().min(1).max(2000),
});
export type ProviderReceiptInput = z.infer<typeof ProviderReceiptInputSchema>;

export const ProviderReceiptSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, budgetId: IdSchema, reservationId: IdSchema,
  observedMinor: z.number().int().nonnegative(), currency: z.string().min(1).max(20),
  receiptRef: z.string().min(1).max(2000), recordedBy: IdSchema, createdAt: TimestampSchema,
});
export const ReconciliationAttemptSchema = z.strictObject({
  reservationId: IdSchema, executionId: IdSchema, attemptId: IdSchema,
  executionKind: z.enum(['document', 'engineering', 'participation']),
  subject: z.strictObject({ kind: z.enum(['work', 'channel']), id: IdSchema, title: z.string().min(1).max(240) }),
  status: z.enum(['uncertain', 'reconciled']), moneyStatus: z.enum(['unknown', 'reported']),
  heldMinor: z.number().int().nonnegative(), observedMinor: z.number().int().nonnegative().nullable(),
  dispatchedAt: TimestampSchema, canRecord: z.boolean(), receipt: ProviderReceiptSchema.optional(),
});
export type ReconciliationAttempt = z.infer<typeof ReconciliationAttemptSchema>;
export const BudgetReconciliationSchema = z.strictObject({
  schemaVersion: z.literal(1), scope: ScopeSchema, budgetId: IdSchema, budgetRevision: RevisionSchema,
  currency: z.string().min(1).max(20), generatedAt: TimestampSchema,
  coverage: z.literal('currently-authorized-shared-provider-attempts'),
  state: z.enum(['unresolved', 'reported']), page: z.number().int().min(0).max(49), pageSize: z.literal(20),
  total: z.number().int().nonnegative().max(1000), rows: z.array(ReconciliationAttemptSchema).max(20),
});
export type BudgetReconciliation = z.infer<typeof BudgetReconciliationSchema>;
