import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DocumentRunSchema, DocumentSuggestionTargetSchema, PrerequisiteAcceptanceBindingRefSchema, ScopeSchema, businessBindingPayload, documentSuggestionTargetPayload, samePrerequisiteBinding, type DocumentRun } from '@coform/contracts';
import { suggestionSchema, SuggestionRuntimeResultSchema, type SuggestionRuntimeResult } from '@coform/runtime-api';

const sameScope = (a: unknown, b: unknown) => JSON.stringify(ScopeSchema.parse(a)) === JSON.stringify(ScopeSchema.parse(b));
const sameActor = (a: { id: string; kind: string }, b: { id: string; kind: string }) => a.id === b.id && a.kind === b.kind;
export function suggestionExecutionInput(current: { run: unknown; work: { id: string; objective: string }; bundle?: unknown; target?: unknown }) {
  const run = DocumentRunSchema.parse(current.run);
  const target = DocumentSuggestionTargetSchema.parse(current.target);
  const input = suggestionSchema.parse({ objective: current.work.objective, contextBundle: current.bundle, selectedText: target.anchor.expectedText, instruction: target.instruction });
  const actualTargetDigest = createHash('sha256').update(documentSuggestionTargetPayload(target)).digest('hex');
  if (actualTargetDigest !== target.digest.replace(/^sha256:/, '') || createHash('sha256').update(target.anchor.expectedText).digest('hex') !== target.anchor.textDigest || run.documentTask?.kind !== 'suggest-document' ||
      run.documentTask.targetId !== target.id || run.documentTask.targetDigest !== target.digest ||
      !sameScope(run.scope, target.scope) || !sameScope(input.contextBundle.scope, target.scope) ||
      !sameActor(run.actor, target.assignee) || !sameActor(input.contextBundle.actor, target.assignee) ||
      run.workItemId !== target.workItemId || current.work.id !== target.workItemId || run.workRevision !== target.workRevision ||
      input.contextBundle.runId !== run.id || input.contextBundle.workItemId !== target.workItemId || input.contextBundle.workRevision !== target.workRevision ||
      input.contextBundle.id !== run.contextBundleId || input.contextBundle.digest !== run.contextBundleDigest || !run.attemptId ||
      !samePrerequisiteBinding(run.prerequisiteBinding, target.prerequisiteBinding) || !samePrerequisiteBinding(run.prerequisiteBinding, input.contextBundle.prerequisiteBinding) ||
      !run.businessBinding || businessBindingPayload(run.businessBinding) !== businessBindingPayload(target.businessBinding)) {
    throw new Error('The suggestion target, execution and immutable context do not agree.');
  }
  return { run, target, input };
}
export type SuggestionExecutionInput = ReturnType<typeof suggestionExecutionInput>;

const bindingSchema = z.strictObject({
  schemaVersion: z.literal(1), operation: z.literal('document.propose'),
  runId: z.string().min(1), attemptId: z.string().min(1), fencingGeneration: z.number().int().positive(), workerId: z.string().min(1),
  targetId: z.string().min(1), targetDigest: z.string().min(1), contextBundleId: z.string().min(1), contextBundleDigest: z.string().min(1),
  budgetReservationId: z.string().min(1), executionDeadlineAt: z.iso.datetime(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
});
export type SuggestionInvocationBinding = z.infer<typeof bindingSchema>;
const receiptSchema = bindingSchema.extend({ result: SuggestionRuntimeResultSchema });

export function suggestionInvocationBinding(expected: SuggestionExecutionInput, raw: unknown, workerId: string): SuggestionInvocationBinding {
  const dispatched = DocumentRunSchema.parse(raw);
  const stableKeys = ['id', 'scope', 'workItemId', 'workRevision', 'actor', 'fencingGeneration', 'documentTask', 'attemptId', 'contextBundleId', 'contextBundleDigest', 'businessBinding', 'budgetReservationId'] as const satisfies readonly (keyof DocumentRun)[];
  if (stableKeys.some((key) => JSON.stringify(dispatched[key]) !== JSON.stringify(expected.run[key])) || !samePrerequisiteBinding(dispatched.prerequisiteBinding, expected.run.prerequisiteBinding) || dispatched.workerId !== workerId || dispatched.status !== 'running') {
    throw new Error('The dispatch changed this suggestion execution binding.');
  }
  return bindingSchema.parse({ schemaVersion: 1, operation: 'document.propose', runId: dispatched.id, attemptId: dispatched.attemptId,
    fencingGeneration: dispatched.fencingGeneration, workerId, targetId: expected.target.id, targetDigest: expected.target.digest,
    contextBundleId: dispatched.contextBundleId, contextBundleDigest: dispatched.contextBundleDigest,
    budgetReservationId: dispatched.budgetReservationId, executionDeadlineAt: dispatched.executionDeadlineAt,
    ...(dispatched.prerequisiteBinding ? { prerequisiteBinding: dispatched.prerequisiteBinding } : {}) });
}
export function suggestionJournalResult(binding: SuggestionInvocationBinding, result: SuggestionRuntimeResult) {
  return receiptSchema.parse({ ...binding, result });
}
export function readSuggestionJournalResult(binding: SuggestionInvocationBinding, raw: unknown): SuggestionRuntimeResult {
  const { result, ...recorded } = receiptSchema.parse(raw);
  if (JSON.stringify(recorded) !== JSON.stringify(bindingSchema.parse(binding))) throw new Error('The saved suggestion belongs to a different execution binding.');
  return result;
}
