import { z } from 'zod';
import { DocumentProviderBindingSchema } from './document-provider.js';
import { SubscriptionExecutionBindingSchema } from './subscription.js';
import { DelegationBindingSchema } from './delegation-refs.js';
import { PrerequisiteAcceptanceBindingRefSchema, samePrerequisiteBinding } from './planning-refs.js';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { ContextBundleSchema } from './context.js';
import { BusinessBindingSchema, businessBindingPayload } from './requirements.js';
import { DocumentTaskSchema, WorkItemSchema } from './work.js';
import {
  AnchorRecordSchema, AnchorRequestSchema, CreateDocumentProposalSchema, DocumentProposalReplacementSchema,
  DocumentProposalSourceBindingSchema, isProposalScalarText, sourceBindingPayload,
} from './document-proposals.js';

export const MAX_DOCUMENT_SUGGESTION_INPUT_CHARACTERS = 60_000;
export const DocumentSuggestionInstructionSchema = z.string().min(1).max(8_000)
  .refine((value) => value.trim().length > 0 && isProposalScalarText(value), 'A nonempty scalar-safe instruction is required.');
export const DocumentSuggestionResultSchema = z.strictObject({
  replacement: DocumentProposalReplacementSchema, reason: CreateDocumentProposalSchema.shape.reason,
});
export type DocumentSuggestionResult = z.infer<typeof DocumentSuggestionResultSchema>;
export const DocumentSuggestionCheckpointSchema = DocumentSuggestionResultSchema.extend({ targetDigest: DigestSchema, contextBundleDigest: DigestSchema });
export type DocumentSuggestionCheckpoint = z.infer<typeof DocumentSuggestionCheckpointSchema>;

/** UTF-16 text allowance, matching the existing context policy; not a token or JSON-byte count. */
export function documentSuggestionInputCharacters(input: {
  objective: string; instruction: string; selectedText: string; sources: readonly { body: string }[];
}): number {
  return input.objective.length + input.instruction.length + input.selectedText.length + input.sources.reduce((total, source) => total + source.body.length, 0);
}
export const DocumentSuggestionRuntimeInputSchema = z.strictObject({
  objective: z.string().min(1).max(20_000), contextBundle: ContextBundleSchema,
  selectedText: AnchorRequestSchema.shape.expectedText, instruction: DocumentSuggestionInstructionSchema,
}).superRefine((input, context) => {
  if (input.objective !== input.contextBundle.objective) context.addIssue({ code: 'custom', message: 'The objective differs from the immutable context bundle.' });
  if (documentSuggestionInputCharacters({ ...input, sources: input.contextBundle.sources }) > MAX_DOCUMENT_SUGGESTION_INPUT_CHARACTERS) context.addIssue({ code: 'custom', message: 'The complete suggestion text exceeds its shared context allowance.' });
});
export type DocumentSuggestionRuntimeInput = z.infer<typeof DocumentSuggestionRuntimeInputSchema>;

export const CreateDocumentSuggestionRequestSchema = z.strictObject({
  expectedPrerequisiteBindingDigest: DigestSchema.optional(),
  workItemId: IdSchema, expectedWorkRevision: RevisionSchema, baseRevision: RevisionSchema,
  baseStateDigest: DigestSchema, anchor: AnchorRequestSchema, instruction: DocumentSuggestionInstructionSchema,
});
export type CreateDocumentSuggestionRequest = z.infer<typeof CreateDocumentSuggestionRequestSchema>;
export const DocumentSuggestionTargetRefSchema = z.strictObject({ targetId: IdSchema, targetDigest: DigestSchema });
export type DocumentSuggestionTargetRef = z.infer<typeof DocumentSuggestionTargetRefSchema>;
const targetBody = z.strictObject({
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  id: IdSchema, scope: ScopeSchema, documentId: IdSchema, workItemId: IdSchema,
  workRevision: RevisionSchema, requestedBy: ActorRefSchema.extend({ kind: z.literal('human') }),
  assignee: ActorRefSchema.extend({ kind: z.literal('agent') }), instruction: DocumentSuggestionInstructionSchema,
  baseRevision: RevisionSchema, baseStateDigest: DigestSchema, baseUpdateDigest: DigestSchema, baseContentDigest: DigestSchema,
  anchor: AnchorRecordSchema, sourceBinding: DocumentProposalSourceBindingSchema,
  businessBinding: BusinessBindingSchema, createdAt: TimestampSchema,
});
export const DocumentSuggestionTargetSchema = targetBody.extend({ digest: DigestSchema });
export type DocumentSuggestionTarget = z.infer<typeof DocumentSuggestionTargetSchema>;

/** Actual document-run records; additive fields remain absent on legacy preparation records. */
export const DocumentRunSchema = z.strictObject({
  subscription: SubscriptionExecutionBindingSchema.optional(),
  documentProvider: DocumentProviderBindingSchema.optional(),
  delegationBinding: DelegationBindingSchema.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  id: IdSchema, scope: ScopeSchema, workItemId: IdSchema, workRevision: RevisionSchema, actor: ActorRefSchema,
  fencingGeneration: z.number().int().positive(), grantId: IdSchema,
  status: z.enum(['running', 'verifying', 'blocked', 'cancelled']), summary: z.string().max(20_000),
  createdAt: TimestampSchema, updatedAt: TimestampSchema, leaseExpiresAt: TimestampSchema,
  documentTask: DocumentTaskSchema.optional(), contextBundleId: IdSchema.optional(), contextBundleDigest: DigestSchema.optional(),
  outputDocumentId: IdSchema.optional(), outputProposalId: IdSchema.optional(),
  budgetReservationId: IdSchema.optional(), attemptId: IdSchema.optional(), workerId: IdSchema.optional(), executionDeadlineAt: TimestampSchema.optional(),
  businessBinding: BusinessBindingSchema.optional(), runtime: z.string().max(200).optional(),
  usage: z.strictObject({ inputTokens: z.number().int().nonnegative().optional(), outputTokens: z.number().int().nonnegative().optional(), costMinor: z.number().int().nonnegative().nullable().optional() }).optional(),
});
export type DocumentRun = z.infer<typeof DocumentRunSchema>;
/** Existing document execution grant shape, shared without expanding its capabilities. */
export const DocumentRunGrantSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, actor: ActorRefSchema, operations: z.array(z.string().min(1)), targetIds: z.array(IdSchema),
  generation: z.number().int().positive(), expiresAt: TimestampSchema, revokedAt: TimestampSchema.optional(),
});
export type DocumentRunGrant = z.infer<typeof DocumentRunGrantSchema>;
/** Immutable admission provenance; the mutable run's later fence/status is not historical authority. */
export const DocumentSuggestionExecutionSchema = z.strictObject({
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  id: IdSchema, scope: ScopeSchema, workItemId: IdSchema, workRevision: RevisionSchema,
  actor: ActorRefSchema.extend({ kind: z.literal('agent') }), attemptId: IdSchema, fencingGeneration: z.number().int().positive(),
  documentTask: DocumentTaskSchema.options[1], contextBundle: z.strictObject({ id: IdSchema, digest: DigestSchema }),
  businessBinding: BusinessBindingSchema,
});
export type DocumentSuggestionExecution = z.infer<typeof DocumentSuggestionExecutionSchema>;
export const DocumentSuggestionRunProjectionSchema = DocumentRunSchema.pick({
  id: true, scope: true, workItemId: true, workRevision: true, actor: true, documentTask: true,
  status: true, summary: true, createdAt: true, updatedAt: true, outputProposalId: true,
  leaseExpiresAt: true, fencingGeneration: true, budgetReservationId: true, attemptId: true, executionDeadlineAt: true,
  contextBundleId: true, contextBundleDigest: true,
  prerequisiteBinding: true,
}).extend({ documentTask: DocumentTaskSchema.options[1] });
export type DocumentSuggestionRunProjection = z.infer<typeof DocumentSuggestionRunProjectionSchema>;
const scopeKey = (scope: z.infer<typeof ScopeSchema>) => JSON.stringify(ScopeSchema.parse(scope));
function matchingTarget(target: DocumentSuggestionTarget, work: z.infer<typeof WorkItemSchema>): boolean {
  return work.id === target.workItemId && scopeKey(work.scope) === scopeKey(target.scope);
}
function matchingTask(target: DocumentSuggestionTarget, task: z.infer<typeof DocumentTaskSchema> | undefined): boolean {
  return task?.kind === 'suggest-document' && task.targetId === target.id && task.targetDigest === target.digest;
}
export const DocumentSuggestionRequestReceiptSchema = z.strictObject({ target: DocumentSuggestionTargetSchema, workItem: WorkItemSchema })
  .refine(({ target, workItem }) => matchingTarget(target, workItem) && workItem.status === 'ready' && workItem.revision === target.workRevision &&
    matchingTask(target, workItem.documentTask) && workItem.assignee.kind === 'agent' && workItem.assignee.id === target.assignee.id &&
    workItem.businessBinding !== undefined && businessBindingPayload(workItem.businessBinding) === businessBindingPayload(target.businessBinding) && samePrerequisiteBinding(workItem.prerequisiteBinding, target.prerequisiteBinding),
  'The request receipt must retain the exact ready work and target.');
export type DocumentSuggestionRequestReceipt = z.infer<typeof DocumentSuggestionRequestReceiptSchema>;
export const DocumentSuggestionDetailSchema = z.strictObject({
  target: DocumentSuggestionTargetSchema, workItem: WorkItemSchema, run: DocumentSuggestionRunProjectionSchema.optional(),
}).refine(({ target, workItem, run }) => matchingTarget(target, workItem) && workItem.revision >= target.workRevision && (!run ||
  scopeKey(run.scope) === scopeKey(target.scope) && run.workItemId === target.workItemId && run.workRevision === target.workRevision &&
  matchingTask(target, run.documentTask) && run.actor.kind === 'agent' && run.actor.id === target.assignee.id && samePrerequisiteBinding(run.prerequisiteBinding, target.prerequisiteBinding)),
'The execution projection must belong to the exact captured target and original ready revision.');
export type DocumentSuggestionDetail = z.infer<typeof DocumentSuggestionDetailSchema>;
export const DocumentSuggestionListSchema = z.strictObject({ requests: z.array(DocumentSuggestionDetailSchema) })
  .refine(({ requests }) => new Set(requests.map((entry) => entry.target.id)).size === requests.length, 'Suggestion targets must be unique.');
export type DocumentSuggestionList = z.infer<typeof DocumentSuggestionListSchema>;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
  return JSON.stringify(value);
}
/** Portable canonical payload; trusted callers hash these exact UTF-8 bytes with SHA-256. */
export function documentSuggestionTargetPayload(input: Omit<DocumentSuggestionTarget, 'digest'> | DocumentSuggestionTarget): string {
  const { digest: _digest, ...body } = input as DocumentSuggestionTarget;
  const value = targetBody.parse(body);
  return canonical({ ...value, sourceBinding: JSON.parse(sourceBindingPayload(value.sourceBinding)), businessBinding: JSON.parse(businessBindingPayload(value.businessBinding)) });
}
