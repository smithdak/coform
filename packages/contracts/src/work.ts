import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { ConversationOriginSchema } from './collaboration.js';
import { BusinessBindingSchema } from './requirements.js';
import { DependencyPlanBindingSchema, PrerequisiteAcceptanceBindingRefSchema } from './planning-refs.js';
import { DocumentProfileSchema } from './disciplines.js';
import { DelegationBindingSchema } from './delegation-refs.js';
import { ReviewPolicySchema } from './review-refs.js';

export const WorkStatusSchema = z.enum([
  'proposed', 'ready', 'running', 'verifying', 'waiting-for-decision',
  'blocked', 'rework', 'completed', 'failed', 'cancelled',
]);
export type WorkStatus = z.infer<typeof WorkStatusSchema>;

/** Missing on legacy work means ordinary document preparation; no target is invented. */
export const DocumentTaskSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('prepare-document') }),
  z.strictObject({ kind: z.literal('suggest-document'), targetId: IdSchema, targetDigest: DigestSchema }),
  z.strictObject({ kind: z.literal('review-deliverable'), targetId: IdSchema, targetDigest: DigestSchema }),
]);
export type DocumentTask = z.infer<typeof DocumentTaskSchema>;

export const WorkItemSchema = z.strictObject({
  reviewPolicy: ReviewPolicySchema.optional(),
  delegationBinding: DelegationBindingSchema.optional(),
  id: IdSchema,
  revision: RevisionSchema,
  scope: ScopeSchema,
  title: z.string().trim().min(1).max(240),
  objective: z.string().min(1).max(20_000),
  status: WorkStatusSchema,
  executionKind: z.enum(['document', 'engineering']).optional(),
  documentProfile: DocumentProfileSchema.optional(),
  documentTask: DocumentTaskSchema.optional(),
  customerAcceptance: z.enum(['pending', 'accepted', 'rejected']),
  accountableOwner: ActorRefSchema,
  assignee: ActorRefSchema,
  contributors: z.array(ActorRefSchema),
  dependencyIds: z.array(IdSchema),
  acceptanceRequirementVersions: z.array(z.string().min(1)),
  businessBinding: BusinessBindingSchema.optional(),
  dependencyPlanBinding: DependencyPlanBindingSchema.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  planRevision: RevisionSchema,
  policyVersion: z.string().min(1),
  origin: ConversationOriginSchema.optional(),
  inputArtifactIds: z.array(IdSchema).max(12).refine((ids) => new Set(ids).size === ids.length, 'Input versions must be unique').optional(),
  artifactVersionId: IdSchema.optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type WorkItem = z.infer<typeof WorkItemSchema>;

export const WorkSpecSchema = z.strictObject({
  delegationBinding: DelegationBindingSchema.optional(),
  id: IdSchema,
  revision: RevisionSchema,
  scope: ScopeSchema,
  accountableOwner: ActorRefSchema,
  assignee: ActorRefSchema,
  documentTask: DocumentTaskSchema.optional(),
  origin: ConversationOriginSchema.optional(),
  objective: z.string().min(1),
  capabilityVersion: z.string().min(1),
  documentProfile: DocumentProfileSchema.optional(),
  inputArtifactDigests: z.array(DigestSchema),
  dependencyIds: z.array(IdSchema),
  acceptanceRequirementVersions: z.array(z.string().min(1)).min(1),
  businessBinding: BusinessBindingSchema.optional(),
  dependencyPlanBinding: DependencyPlanBindingSchema.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
  planRevision: RevisionSchema,
  policyVersion: z.string().min(1),
  executionGrantId: IdSchema,
  budgetReservationId: IdSchema,
});
export type WorkSpec = z.infer<typeof WorkSpecSchema>;

export const PlanRevisionSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  revision: RevisionSchema,
  workItems: z.array(WorkSpecSchema),
  createdAt: TimestampSchema,
  createdBy: ActorRefSchema,
  status: z.enum(['proposed', 'accepted', 'superseded']),
});
export type PlanRevision = z.infer<typeof PlanRevisionSchema>;

export const RunnerLeaseSchema = z.strictObject({
  runId: IdSchema,
  workItemId: IdSchema,
  runnerId: IdSchema,
  scope: ScopeSchema,
  holder: ActorRefSchema,
  fencingGeneration: z.number().int().positive(),
  expiresAt: TimestampSchema,
  status: z.enum(['active', 'revoked', 'expired']),
});
export type RunnerLease = z.infer<typeof RunnerLeaseSchema>;

export const HandoffSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  workItemId: IdSchema,
  from: ActorRefSchema,
  to: ActorRefSchema,
  initiatedBy: ActorRefSchema,
  workRevision: RevisionSchema,
  previousFencingGeneration: z.number().int().nonnegative(),
  fencingGeneration: z.number().int().positive(),
  reason: z.string().min(1),
  createdAt: TimestampSchema,
});
export type Handoff = z.infer<typeof HandoffSchema>;
