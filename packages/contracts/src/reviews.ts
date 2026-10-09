import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { ContextBundleSchema } from './context.js';
import { DisciplineReviewSchema, DocumentProfileSchema } from './disciplines.js';
import { ReviewPolicySchema, ReviewAssignmentRefSchema, ReviewExecutionRefSchema, canonicalReviewPayload } from './review-refs.js';
import { WorkItemSchema } from './work.js';

const reviewer = ActorRefSchema.refine(actor => actor.kind === 'human' || actor.kind === 'agent', 'A reviewer must be a person or an agent.');
export const ReviewPolicyCurrentSchema = z.strictObject({ id: IdSchema, scope: ScopeSchema, policyId: IdSchema, policyDigest: DigestSchema })
  .refine(value => value.id === value.scope.engagementId, 'The current review policy belongs to its exact engagement.');
export type ReviewPolicyCurrent = z.infer<typeof ReviewPolicyCurrentSchema>;
export const DeliverableReviewRevocationSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, assignmentDigest: DigestSchema, actor: ActorRefSchema,
  reason: z.string().trim().min(1).max(2000), createdAt: TimestampSchema,
  recovery: z.strictObject({ operationId: z.string().uuid(), planDigest: DigestSchema }).optional(),
}).refine(value => value.recovery ? value.actor.kind === 'service' && value.actor.id === 'installation-recovery' : value.actor.kind === 'human', 'A recovery revocation requires explicit service provenance; ordinary withdrawal requires a human.');
export type DeliverableReviewRevocation = z.infer<typeof DeliverableReviewRevocationSchema>;
export const DeliverableReviewAssignmentSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, targetWork: WorkItemSchema,
  artifact: z.strictObject({ id: IdSchema, revision: RevisionSchema, digest: DigestSchema }),
  policy: ReviewPolicySchema, reviewer,
  requestedBy: ActorRefSchema.extend({ kind: z.literal('human') }),
  decision: z.enum(['evidence-only', 'review-and-decide']),
  reviewWorkItemId: IdSchema.optional(), createdAt: TimestampSchema, digest: DigestSchema,
}).refine(value => value.reviewer.kind === 'agent' ? value.reviewWorkItemId !== undefined : value.reviewWorkItemId === undefined, 'Only agent reviews create a separately budgeted review task.');
export type DeliverableReviewAssignment = z.infer<typeof DeliverableReviewAssignmentSchema>;
export function deliverableReviewAssignmentPayload(input: DeliverableReviewAssignment): string {
  const { digest: _digest, ...body } = DeliverableReviewAssignmentSchema.parse(input); return canonicalReviewPayload(body);
}
export const DeliverableReviewResultSchema = z.strictObject({
  checks: z.array(z.strictObject({
    requirementVersion: IdSchema, result: z.enum(['passed', 'failed', 'inconclusive']),
    summary: z.string().trim().min(1).max(8000), disciplineReview: DisciplineReviewSchema.optional(),
  })).min(1).max(6).refine(checks => new Set(checks.map(check => check.requirementVersion)).size === checks.length, 'Review each selected condition once.'),
  summary: z.string().trim().min(1).max(8000),
});
export type DeliverableReviewResult = z.infer<typeof DeliverableReviewResultSchema>;
export const DeliverableReviewRuntimeInputSchema = z.strictObject({
  assignment: ReviewAssignmentRefSchema,
  target: z.strictObject({ workItemId: IdSchema, workRevision: RevisionSchema, policyDigest: DigestSchema }),
  title: z.string().min(1).max(240), objective: z.string().min(1).max(20_000), contextBundle: ContextBundleSchema,
  artifact: z.strictObject({ id: IdSchema, revision: RevisionSchema, digest: DigestSchema, mediaType: z.string().min(1), body: z.string().max(60_000) }),
  conditions: z.array(z.strictObject({ id: IdSchema, digest: DigestSchema, acceptanceId: IdSchema, title: z.string().min(1).max(240), body: z.string().max(60_000) })).min(1).max(6),
  documentProfile: DocumentProfileSchema.optional(),
}).superRefine((value, context) => {
  if (value.objective !== value.contextBundle.objective) context.addIssue({ code: 'custom', message: 'The review objective differs from its execution context.' });
  const candidate = value.contextBundle.sources.find(source => source.kind === 'artifact' && source.id === value.artifact.id);
  if (!candidate || candidate.revision !== value.artifact.revision || candidate.digest !== value.artifact.digest || candidate.body !== value.artifact.body || candidate.mediaType !== value.artifact.mediaType) context.addIssue({ code: 'custom', message: 'Review requires the complete exact candidate in the execution context.' });
  if (new Set(value.conditions.map(condition => condition.id)).size !== value.conditions.length || value.conditions.some(condition => !value.contextBundle.sources.some(source => source.kind === 'artifact' && source.digest === condition.digest && source.body === condition.body))) context.addIssue({ code: 'custom', message: 'Review requires every exact accepted condition in the execution context.' });
});
export type DeliverableReviewRuntimeInput = z.infer<typeof DeliverableReviewRuntimeInputSchema>;
export const DeliverableReviewCheckpointSchema = z.strictObject({ assignmentDigest: DigestSchema, contextBundleDigest: DigestSchema, result: DeliverableReviewResultSchema });
export type DeliverableReviewCheckpoint = z.infer<typeof DeliverableReviewCheckpointSchema>;

export const DeliverableReviewExecutionSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, assignment: ReviewAssignmentRefSchema,
  execution: ReviewExecutionRefSchema, reviewer: ActorRefSchema.extend({ kind: z.literal('agent') }),
  result: DeliverableReviewResultSchema, evidenceIds: z.array(IdSchema).min(1).max(6),
  decisionId: IdSchema.optional(), createdAt: TimestampSchema, digest: DigestSchema,
});
export type DeliverableReviewExecution = z.infer<typeof DeliverableReviewExecutionSchema>;
export function deliverableReviewExecutionPayload(input: DeliverableReviewExecution): string {
  const { digest: _digest, ...body } = DeliverableReviewExecutionSchema.parse(input); return canonicalReviewPayload(body);
}
