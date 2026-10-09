import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DocumentRunSchema, canonicalReviewPayload, samePrerequisiteBinding, type DocumentRun } from '@coform/contracts';
import { reviewSchema, DeliverableReviewRuntimeResultSchema, readReviewResult, type DeliverableReviewRuntimeResult } from '@coform/runtime-api';

const same = (a: unknown, b: unknown) => canonicalReviewPayload(a) === canonicalReviewPayload(b);
const hash = (value: unknown) => createHash('sha256').update(canonicalReviewPayload(value)).digest('hex');
export function reviewExecutionInput(current: { run: unknown; work: { id: string; objective: string }; bundle?: unknown; review?: unknown }) {
  const run = DocumentRunSchema.parse(current.run);
  const input = reviewSchema.parse(current.review);
  const context = input.contextBundle;
  if (run.documentTask?.kind !== 'review-deliverable' || run.documentTask.targetId !== input.assignment.id || run.documentTask.targetDigest !== input.assignment.digest ||
    run.actor.kind !== 'agent' || !same(run.scope, context.scope) || !same(run.actor, context.actor) ||
    run.workItemId !== current.work.id || context.runId !== run.id || context.workItemId !== current.work.id || context.workRevision !== run.workRevision ||
    context.id !== run.contextBundleId || context.digest !== run.contextBundleDigest || !run.attemptId ||
    input.objective !== current.work.objective || !same(current.bundle, context) || !samePrerequisiteBinding(run.prerequisiteBinding, context.prerequisiteBinding)) {
    throw new Error('The review assignment, execution and immutable context do not agree.');
  }
  return { run, input };
}
export type ReviewExecutionInput = ReturnType<typeof reviewExecutionInput>;

const stableKeys = ['id', 'scope', 'workItemId', 'workRevision', 'actor', 'grantId', 'fencingGeneration', 'documentTask', 'attemptId', 'contextBundleId', 'contextBundleDigest', 'businessBinding', 'delegationBinding', 'prerequisiteBinding', 'budgetReservationId', 'subscription', 'documentProvider'] as const satisfies readonly (keyof DocumentRun)[];
const stableRun = (run: DocumentRun) => Object.fromEntries(stableKeys.map(key => [key, run[key]]));
const bindingSchema = z.strictObject({
  schemaVersion: z.literal(1), operation: z.literal('deliverable.review'),
  runId: z.string().min(1), attemptId: z.string().min(1), fencingGeneration: z.number().int().positive(), workerId: z.string().min(1),
  assignmentId: z.string().min(1), assignmentDigest: z.string().min(1), contextBundleId: z.string().min(1), contextBundleDigest: z.string().min(1),
  executionDigest: z.string().min(1), inputDigest: z.string().min(1),
  budgetReservationId: z.string().min(1), executionDeadlineAt: z.iso.datetime(),
});
export type ReviewInvocationBinding = z.infer<typeof bindingSchema>;
const receiptSchema = bindingSchema.extend({ result: DeliverableReviewRuntimeResultSchema });
export function reviewInvocationBinding(expected: ReviewExecutionInput, raw: unknown, workerId: string): ReviewInvocationBinding {
  const dispatched = DocumentRunSchema.parse(raw);
  if (!same(stableRun(dispatched), stableRun(expected.run)) || dispatched.workerId !== workerId || dispatched.status !== 'running') throw new Error('The dispatch changed this review execution binding.');
  return bindingSchema.parse({ schemaVersion: 1, operation: 'deliverable.review', runId: dispatched.id, attemptId: dispatched.attemptId,
    fencingGeneration: dispatched.fencingGeneration, workerId, assignmentId: expected.input.assignment.id, assignmentDigest: expected.input.assignment.digest,
    contextBundleId: dispatched.contextBundleId, contextBundleDigest: dispatched.contextBundleDigest,
    executionDigest: hash(stableRun(dispatched)), inputDigest: hash(expected.input), budgetReservationId: dispatched.budgetReservationId, executionDeadlineAt: dispatched.executionDeadlineAt });
}
export function reviewJournalResult(binding: ReviewInvocationBinding, result: DeliverableReviewRuntimeResult) { return receiptSchema.parse({ ...binding, result }); }
export function readReviewJournalResult(expected: ReviewExecutionInput, binding: ReviewInvocationBinding, raw: unknown): DeliverableReviewRuntimeResult {
  const { result, ...recorded } = receiptSchema.parse(raw);
  if (!same(recorded, bindingSchema.parse(binding))) throw new Error('The saved review belongs to a different execution binding.');
  const { runtime: _runtime, usage: _usage, ...findings } = result;
  readReviewResult(expected.input, findings);
  return result;
}
export function assertReviewCurrent(current: Parameters<typeof reviewExecutionInput>[0], expected: ReviewExecutionInput, binding: ReviewInvocationBinding, workerId: string) {
  const latest = reviewExecutionInput(current);
  if (!same(latest.input, expected.input) || !same(reviewInvocationBinding(expected, latest.run, workerId), binding)) throw new Error('The current review assignment or execution authority changed.');
}
