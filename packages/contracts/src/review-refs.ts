import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';

export const ReviewPolicyModeSchema = z.enum(['independent-agent-or-human', 'independent-human', 'any-assigned-reviewer', 'none']);
export type ReviewPolicyMode = z.infer<typeof ReviewPolicyModeSchema>;
export const DEFAULT_REVIEW_POLICY_MODE: ReviewPolicyMode = 'independent-agent-or-human';
export const reviewPolicyLabels: Record<ReviewPolicyMode, string> = {
  'independent-agent-or-human': 'Independent agent or human',
  'independent-human': 'Independent human',
  'any-assigned-reviewer': 'Any assigned reviewer',
  none: 'No additional review',
};
export const ReviewPolicySchema = z.strictObject({
  schemaVersion: z.literal(1), id: IdSchema, scope: ScopeSchema, revision: RevisionSchema,
  mode: ReviewPolicyModeSchema, createdBy: ActorRefSchema.extend({ kind: z.literal('human') }),
  createdAt: TimestampSchema, digest: DigestSchema,
});
export type ReviewPolicy = z.infer<typeof ReviewPolicySchema>;
export const ReviewAssignmentRefSchema = z.strictObject({ id: IdSchema, digest: DigestSchema });
export const ReviewExecutionRefSchema = z.strictObject({
  assignment: ReviewAssignmentRefSchema, runId: IdSchema, attemptId: IdSchema, workerId: IdSchema,
  fencingGeneration: RevisionSchema, contextBundleId: IdSchema, contextBundleDigest: DigestSchema,
  resultDigest: DigestSchema,
});
export type ReviewExecutionRef = z.infer<typeof ReviewExecutionRefSchema>;
export function canonicalReviewPayload(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalReviewPayload).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => `${JSON.stringify(key)}:${canonicalReviewPayload(entry)}`).join(',')}}`;
  return JSON.stringify(value);
}
export function reviewPolicyPayload(input: ReviewPolicy): string {
  const { digest: _digest, ...body } = ReviewPolicySchema.parse(input); return canonicalReviewPayload(body);
}
export function sameReviewPolicy(left: ReviewPolicy | undefined, right: ReviewPolicy | undefined): boolean {
  return left === undefined || right === undefined ? left === right : canonicalReviewPayload(ReviewPolicySchema.parse(left)) === canonicalReviewPayload(ReviewPolicySchema.parse(right));
}
