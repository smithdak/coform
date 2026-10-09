import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { DocumentProfileSchema } from './disciplines.js';
import { ConversationOriginSchema } from './collaboration.js';
import { DecisionSchema } from './artifacts.js';
import { BusinessBindingSchema, businessBindingPayload } from './requirements.js';
import { DependencyPlanBindingSchema, PrerequisiteAcceptanceBindingRefSchema } from './planning-refs.js';
import { ReviewPolicySchema } from './review-refs.js';

export const MAX_PLAN_CHANGES = 32;
export const MAX_DIRECT_PREREQUISITES = 8;
export const MAX_DEPENDENCY_CLOSURE = 256;
export const MAX_DEPENDENCY_DEPTH = 8;
const human = ActorRefSchema.extend({ kind: z.literal('human') });
const reason = z.string().trim().min(1).max(8_000);
const dependencies = z.array(IdSchema).max(MAX_DIRECT_PREREQUISITES)
  .refine((ids) => new Set(ids).size === ids.length, 'Prerequisite identities must be unique.');
const inputArtifacts = z.array(z.strictObject({ id: IdSchema, digest: DigestSchema })).max(12)
  .refine((refs) => new Set(refs.map((ref) => ref.id)).size === refs.length, 'Input artifacts must be unique.');

export const CreateDependencyPlanSchema = z.strictObject({
  expectedAcceptedRevisionId: IdSchema.nullable(),
  changes: z.array(z.strictObject({ workItemId: IdSchema, expectedWorkRevision: RevisionSchema, dependencyIds: dependencies })).min(1).max(MAX_PLAN_CHANGES)
    .refine((nodes) => new Set(nodes.map((node) => node.workItemId)).size === nodes.length, 'Changed work identities must be unique.'),
  reason,
});
export type CreateDependencyPlan = z.infer<typeof CreateDependencyPlanSchema>;
export const DecideDependencyPlanSchema = z.strictObject({ expectedRevisionDigest: DigestSchema, outcome: z.enum(['accepted', 'rejected']), reason });
export type DecideDependencyPlan = z.infer<typeof DecideDependencyPlanSchema>;

export const ReviewedDependencyPlanNodeSchema = z.strictObject({
  workItemId: IdSchema, expectedWorkRevision: RevisionSchema, expectedPlanRevision: RevisionSchema,
  businessBinding: BusinessBindingSchema, previousDependencyIds: dependencies, dependencyIds: dependencies,
});
export type ReviewedDependencyPlanNode = z.infer<typeof ReviewedDependencyPlanNodeSchema>;
const revisionBody = z.strictObject({
  schemaVersion: z.literal(1), id: IdSchema, planId: IdSchema, scope: ScopeSchema, revision: RevisionSchema,
  baseAcceptedRevisionId: IdSchema.nullable(),
  nodes: z.array(ReviewedDependencyPlanNodeSchema).min(1).max(MAX_PLAN_CHANGES)
    .refine((nodes) => new Set(nodes.map((node) => node.workItemId)).size === nodes.length, 'Changed work identities must be unique.'),
  reason, createdBy: human, createdAt: TimestampSchema,
});
export const ReviewedDependencyPlanRevisionSchema = revisionBody.extend({ digest: DigestSchema });
export type ReviewedDependencyPlanRevision = z.infer<typeof ReviewedDependencyPlanRevisionSchema>;
const decisionBody = z.strictObject({
  schemaVersion: z.literal(1), id: IdSchema, scope: ScopeSchema, revisionId: IdSchema, revisionDigest: DigestSchema,
  outcome: z.enum(['accepted', 'rejected']), actor: human, reason,
  applied: z.array(z.strictObject({ workItemId: IdSchema, workRevision: RevisionSchema, planRevision: RevisionSchema })).max(MAX_PLAN_CHANGES)
    .refine((nodes) => new Set(nodes.map((node) => node.workItemId)).size === nodes.length, 'Applied work identities must be unique.'),
  createdAt: TimestampSchema,
});
const coherentDecision = (value: z.infer<typeof decisionBody>) => value.outcome === 'accepted' ? value.applied.length > 0 : value.applied.length === 0;
export const ReviewedDependencyPlanDecisionSchema = decisionBody.extend({ digest: DigestSchema }).refine(coherentDecision, 'Only accepted plans record resulting work revisions.');
export type ReviewedDependencyPlanDecision = z.infer<typeof ReviewedDependencyPlanDecisionSchema>;

/** Frozen acceptance facts; later ownership or selected candidates cannot redefine independence. */
export const PrerequisiteAcceptedWorkSchema = z.strictObject({
  reviewPolicy: ReviewPolicySchema.optional(),
  id: IdSchema, completedWorkRevision: RevisionSchema, decisionWorkRevision: RevisionSchema,
  assignee: ActorRefSchema, businessBinding: BusinessBindingSchema, documentProfile: DocumentProfileSchema.optional(),
  dependencyIds: dependencies, dependencyPlanBinding: DependencyPlanBindingSchema.optional(),
  prerequisiteBinding: PrerequisiteAcceptanceBindingRefSchema.optional(),
}).refine((value) => value.completedWorkRevision === value.decisionWorkRevision + 1, 'Completion must immediately follow its exact acceptance decision revision.');
export type PrerequisiteAcceptedWork = z.infer<typeof PrerequisiteAcceptedWorkSchema>;
export const PrerequisiteAcceptanceRefSchema = z.strictObject({
  work: PrerequisiteAcceptedWorkSchema, decisionId: IdSchema, decisionDigest: DigestSchema,
  artifactVersionId: IdSchema, artifactDigest: DigestSchema,
});
export type PrerequisiteAcceptanceRef = z.infer<typeof PrerequisiteAcceptanceRefSchema>;

/** Original downstream source selection; no current-work walk is needed for retained provenance. */
export const PrerequisiteWorkSelectionSchema = z.strictObject({
  id: IdSchema, planRevision: RevisionSchema, accountableOwner: ActorRefSchema, assignee: ActorRefSchema,
  origin: ConversationOriginSchema.optional(), inputArtifacts,
  businessBinding: BusinessBindingSchema, dependencyPlanBinding: DependencyPlanBindingSchema,
});
export type PrerequisiteWorkSelection = z.infer<typeof PrerequisiteWorkSelectionSchema>;
export const PrerequisiteSelectionSchema = z.strictObject({
  schemaVersion: z.literal(1), scope: ScopeSchema, work: PrerequisiteWorkSelectionSchema,
  prerequisites: z.array(PrerequisiteAcceptanceRefSchema).max(MAX_DIRECT_PREREQUISITES)
    .refine((refs) => new Set(refs.map((ref) => ref.work.id)).size === refs.length, 'Accepted prerequisite work identities must be unique.'),
});
export type PrerequisiteSelection = z.infer<typeof PrerequisiteSelectionSchema>;
const bindingBody = z.strictObject({
  id: IdSchema, scope: ScopeSchema, selection: PrerequisiteSelectionSchema, selectionDigest: DigestSchema,
  capturedWorkRevision: RevisionSchema, createdBy: human, createdAt: TimestampSchema,
});
export const PrerequisiteAcceptanceBindingSchema = bindingBody.extend({ digest: DigestSchema });
export type PrerequisiteAcceptanceBinding = z.infer<typeof PrerequisiteAcceptanceBindingSchema>;

export const PrerequisiteObservationSchema = z.strictObject({ workItemId: IdSchema, status: z.enum(['accepted', 'incomplete', 'acceptance-unavailable']), acceptance: PrerequisiteAcceptanceRefSchema.optional() })
  .refine((value) => value.status === 'accepted' ? value.acceptance?.work.id === value.workItemId : value.acceptance === undefined, 'Accepted readiness must contain its exact accepted work receipt.');
export type PrerequisiteObservation = z.infer<typeof PrerequisiteObservationSchema>;
export const DependencyPlanDetailSchema = z.strictObject({ revision: ReviewedDependencyPlanRevisionSchema, decision: ReviewedDependencyPlanDecisionSchema.optional(), observations: z.array(PrerequisiteObservationSchema).max(MAX_DEPENDENCY_CLOSURE)
  .refine((observations) => new Set(observations.map((entry) => entry.workItemId)).size === observations.length, 'Proposed predecessor observations must be unique.') })
  .refine(({ revision, decision }) => !decision || decision.revisionId === revision.id && decision.revisionDigest === revision.digest && JSON.stringify(decision.scope) === JSON.stringify(revision.scope), 'The plan decision must refer to this exact revision.');
export type DependencyPlanDetail = z.infer<typeof DependencyPlanDetailSchema>;
export const DependencyPlanListSchema = z.strictObject({ acceptedRevisionId: IdSchema.nullable(), plans: z.array(DependencyPlanDetailSchema) });
export type DependencyPlanList = z.infer<typeof DependencyPlanListSchema>;
export const WorkReadinessSchema = z.strictObject({
  workItemId: IdSchema, workRevision: RevisionSchema, dependencyPlanBinding: DependencyPlanBindingSchema.optional(),
  requiresBinding: z.boolean(), status: z.enum(['unplanned', 'waiting', 'ready', 'invalid-plan']),
  prerequisites: z.array(PrerequisiteObservationSchema).max(MAX_DIRECT_PREREQUISITES)
    .refine((observations) => new Set(observations.map((entry) => entry.workItemId)).size === observations.length, 'Predecessor observations must be unique.'),
  selectionDigest: DigestSchema.optional(),
}).refine((value) => value.status === 'ready' ? value.requiresBinding && value.dependencyPlanBinding !== undefined && value.selectionDigest !== undefined && value.prerequisites.every((entry) => entry.status === 'accepted') :
  value.selectionDigest === undefined && (value.status === 'unplanned' ? !value.requiresBinding && value.dependencyPlanBinding === undefined && value.prerequisites.length === 0 : value.requiresBinding),
'Only an exact reviewed prerequisite selection has a start digest.');
export type WorkReadiness = z.infer<typeof WorkReadinessSchema>;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value);
}
const byId = <T extends { id: string }>(a: T, b: T) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const business = (value: z.infer<typeof BusinessBindingSchema>) => JSON.parse(businessBindingPayload(value)) as z.infer<typeof BusinessBindingSchema>;
function normalizedSelection(input: PrerequisiteSelection): PrerequisiteSelection {
  const value = PrerequisiteSelectionSchema.parse(input);
  value.work.inputArtifacts.sort(byId); value.work.businessBinding = business(value.work.businessBinding);
  value.prerequisites.sort((a, b) => byId(a.work, b.work));
  for (const ref of value.prerequisites) { ref.work.dependencyIds.sort(); ref.work.businessBinding = business(ref.work.businessBinding); }
  return value;
}
/** Stable selection hash excludes generated receipt identity, capture time and mutable work revision/status. */
export function prerequisiteSelectionPayload(input: PrerequisiteSelection): string { return canonical(normalizedSelection(input)); }
export function prerequisiteBindingPayload(input: Omit<PrerequisiteAcceptanceBinding, 'digest'> | PrerequisiteAcceptanceBinding): string {
  const { digest: _digest, ...raw } = input as PrerequisiteAcceptanceBinding;
  const value = bindingBody.parse(raw);
  return canonical({ ...value, selection: normalizedSelection(value.selection) });
}
export function reviewedDependencyPlanPayload(input: Omit<ReviewedDependencyPlanRevision, 'digest'> | ReviewedDependencyPlanRevision): string {
  const { digest: _digest, ...raw } = input as ReviewedDependencyPlanRevision;
  const value = revisionBody.parse(raw);
  value.nodes.sort((a, b) => byId({ id: a.workItemId }, { id: b.workItemId }));
  for (const node of value.nodes) { node.previousDependencyIds.sort(); node.dependencyIds.sort(); node.businessBinding = business(node.businessBinding); }
  return canonical(value);
}
export function reviewedDependencyPlanDecisionPayload(input: Omit<ReviewedDependencyPlanDecision, 'digest'> | ReviewedDependencyPlanDecision): string {
  const { digest: _digest, ...raw } = input as ReviewedDependencyPlanDecision;
  const value = decisionBody.refine(coherentDecision).parse(raw);
  value.applied.sort((a, b) => byId({ id: a.workItemId }, { id: b.workItemId }));
  return canonical(value);
}
/** Hash an existing immutable customer decision without rewriting its historical record. */
export function prerequisiteDecisionPayload(input: z.infer<typeof DecisionSchema>): string {
  const value = DecisionSchema.parse(input); value.requirementVersions.sort(); value.evidenceIds.sort(); return canonical(value);
}
export async function planningDigest(payload: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload)))].map((value) => value.toString(16).padStart(2, '0')).join('');
}
