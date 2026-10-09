import { z } from 'zod';
import { DelegationBindingSchema } from './delegation-refs.js';
import { PrerequisiteAcceptanceBindingRefSchema } from './planning-refs.js';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { DisciplineReviewSchema } from './disciplines.js';
import { ReviewPolicySchema, ReviewAssignmentRefSchema, ReviewExecutionRefSchema } from './review-refs.js';

export const MAX_APPLIED_DOCUMENT_PROPOSALS = 64;
const appliedProposalIds = z.array(IdSchema).max(MAX_APPLIED_DOCUMENT_PROPOSALS)
  .refine((ids) => new Set(ids).size === ids.length, 'Applied proposal identities must be unique.');

export const SharedDocumentSchema = z.strictObject({
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  id: IdSchema,
  scope: ScopeSchema,
  title: z.string().min(1).max(240),
  revision: RevisionSchema,
  content: z.string().max(2_000_000),
  durableRevision: z.number().int().nonnegative(),
  updatedAt: TimestampSchema,
  updatedBy: ActorRefSchema,
  contributors: z.array(ActorRefSchema).optional(),
  attributionComplete: z.boolean().optional(),
  acceptedArtifactId: IdSchema.optional(),
  collaborationEnabled: z.boolean().optional(),
  workItemId: IdSchema.optional(),
  runId: IdSchema.optional(),
  contextBundleId: IdSchema.optional(),
  appliedProposalIds: appliedProposalIds.optional(),
  audience: z.array(IdSchema).min(1).optional(),
}).refine((document) => document.durableRevision <= document.revision, {
  message: 'A durable revision cannot be ahead of the draft revision',
  path: ['durableRevision'],
});
export type SharedDocument = z.infer<typeof SharedDocumentSchema>;

export const DocumentProposalSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  documentId: IdSchema,
  baseRevision: RevisionSchema,
  author: ActorRefSchema,
  anchor: z.strictObject({
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    expectedText: z.string(),
  }).refine((anchor) => anchor.end >= anchor.start, 'Anchor end must follow start'),
  replacement: z.string(),
  status: z.enum(['proposed', 'applied', 'stale', 'rejected']),
  createdAt: TimestampSchema,
});
export type DocumentProposal = z.infer<typeof DocumentProposalSchema>;

export const ArtifactVersionSchema = z.strictObject({
  delegationBinding: DelegationBindingSchema.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  id: IdSchema,
  scope: ScopeSchema,
  documentId: IdSchema.optional(),
  workItemId: IdSchema.optional(),
  revision: RevisionSchema,
  digest: DigestSchema,
  mediaType: z.string().min(1),
  body: z.string(),
  bodyRef: z.string().min(1).optional(),
  publicationSources: z.array(z.strictObject({ artifactVersionId: IdSchema, revision: RevisionSchema, digest: DigestSchema })).max(24).refine(sources => new Set(sources.map(source => source.artifactVersionId)).size === sources.length, 'Publication source versions must be unique.').optional(),
  sourceImportId: IdSchema.optional(),
  sourceLabel: z.string().min(1).max(500).optional(),
  contextBundleId: IdSchema.optional(),
  appliedProposalIds: appliedProposalIds.optional(),
  createdBy: ActorRefSchema,
  contributors: z.array(ActorRefSchema).optional(),
  attributionComplete: z.boolean().optional(),
  createdAt: TimestampSchema,
  audience: z.array(IdSchema).min(1),
  sourceRevision: RevisionSchema,
  durable: z.literal(true),
});
export type ArtifactVersion = z.infer<typeof ArtifactVersionSchema>;

export const EvidenceSchema = z.strictObject({
  reviewPolicy: ReviewPolicySchema.optional(),
  reviewAssignment: ReviewAssignmentRefSchema.optional(),
  reviewExecution: ReviewExecutionRefSchema.optional(),
  id: IdSchema,
  scope: ScopeSchema,
  workItemId: IdSchema,
  artifactVersionId: IdSchema,
  requirementVersion: z.string().min(1),
  purpose: z.enum(['business-acceptance', 'protected-delivery']).optional(),
  requirementDigest: DigestSchema.optional(),
  acceptanceId: IdSchema.optional(),
  artifactDigest: DigestSchema,
  environment: z.string().min(1),
  evaluatorVersion: z.string().min(1),
  createdBy: ActorRefSchema,
  result: z.enum(['passed', 'failed', 'inconclusive']),
  disciplineReview: DisciplineReviewSchema.optional(),
  summary: z.string().min(1).max(20_000),
  createdAt: TimestampSchema,
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const DecisionSchema = z.strictObject({
  reviewPolicy: ReviewPolicySchema.optional(),
  reviewAssignment: ReviewAssignmentRefSchema.optional(),
  reviewExecution: ReviewExecutionRefSchema.optional(),
  id: IdSchema,
  scope: ScopeSchema,
  workItemId: IdSchema,
  workRevision: RevisionSchema,
  artifactDigest: DigestSchema,
  artifactVersionId: IdSchema.optional(),
  requirementVersions: z.array(z.string().min(1)),
  planRevision: RevisionSchema,
  policyVersion: z.string().min(1),
  evidenceIds: z.array(IdSchema),
  actor: ActorRefSchema,
  outcome: z.enum(['accepted', 'rejected']),
  reason: z.string().min(1).max(20_000),
  createdAt: TimestampSchema,
});
export type Decision = z.infer<typeof DecisionSchema>;

export const ReleaseSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  workItemId: IdSchema,
  artifactVersionId: IdSchema,
  buildDigest: DigestSchema,
  environment: z.string().min(1),
  decisionId: IdSchema,
  evidenceIds: z.array(IdSchema).min(1),
  policyVersion: z.string().min(1),
  status: z.enum(['prepared', 'deploying', 'healthy', 'unhealthy', 'uncertain', 'recovered']),
  receiptRef: z.string().optional(),
  createdAt: TimestampSchema,
});
export type Release = z.infer<typeof ReleaseSchema>;
