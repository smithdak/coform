import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, RevisionSchema, ScopeSchema, TimestampSchema } from './core.js';
import { DocumentProfileSchema } from './disciplines.js';
import { ExecutionGrantSchema } from './execution.js';
import { WorkItemSchema } from './work.js';
import { DelegationBindingSchema } from './delegation-refs.js';

export const MAX_DELEGATION_CHILDREN = 4;
export const MAX_DELEGATION_LIFETIME_MS = 60 * 60_000;
const human = ActorRefSchema.extend({ kind: z.literal('human') });
const agent = ActorRefSchema.extend({ kind: z.literal('agent') });
const reason = z.string().trim().min(1).max(2000);
export const DelegationLimitsSchema = z.strictObject({
  costMinor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  runtimeSeconds: z.number().int().min(120).max(MAX_DELEGATION_CHILDREN * 120),
  generations: z.number().int().min(1).max(MAX_DELEGATION_CHILDREN),
  concurrency: z.number().int().min(1).max(MAX_DELEGATION_CHILDREN),
});
export type DelegationLimits = z.infer<typeof DelegationLimitsSchema>;
const childTerms = z.strictObject({
  title: z.string().trim().min(1).max(240), objective: z.string().trim().min(1).max(20_000),
  assigneeId: IdSchema, documentProfile: DocumentProfileSchema,
});
export const CreateDelegationProposalSchema = z.strictObject({
  expectedParentRevision: RevisionSchema, children: z.array(childTerms).min(1).max(MAX_DELEGATION_CHILDREN),
  limits: DelegationLimitsSchema, expiresAt: TimestampSchema, reason,
});
export type CreateDelegationProposal = z.infer<typeof CreateDelegationProposalSchema>;
export const DecideDelegationProposalSchema = z.strictObject({ expectedDigest: DigestSchema, outcome: z.enum(['accepted', 'rejected']), reason });
export const DelegationNodeSchema = childTerms.omit({ assigneeId: true }).extend({ nodeId: IdSchema, workItemId: IdSchema, assignee: agent });
export type DelegationNode = z.infer<typeof DelegationNodeSchema>;
const proposalBody = z.strictObject({
  version: z.literal(1), id: IdSchema, scope: ScopeSchema,
  parent: WorkItemSchema.refine(value => !value.delegationBinding, 'Delegation supports one level only.'), inputArtifacts: z.array(z.strictObject({ id: IdSchema, digest: DigestSchema })).max(12),
  children: z.array(DelegationNodeSchema).min(1).max(MAX_DELEGATION_CHILDREN)
    .refine(nodes => new Set(nodes.map(node => node.nodeId)).size === nodes.length && new Set(nodes.map(node => node.workItemId)).size === nodes.length, 'Delegation nodes and child work must be unique.'),
  limits: DelegationLimitsSchema, currency: z.string().regex(/^[A-Z]{3}$/),
  expiresAt: TimestampSchema, reason, createdBy: human, createdAt: TimestampSchema,
});
export const DelegationProposalSchema = proposalBody.extend({ digest: DigestSchema });
export type DelegationProposal = z.infer<typeof DelegationProposalSchema>;
const mandateBody = z.strictObject({
  version: z.literal(1), id: IdSchema, scope: ScopeSchema, proposalId: IdSchema, proposalDigest: DigestSchema,
  allocationId: IdSchema, rootGrant: ExecutionGrantSchema, actor: human, reason, createdAt: TimestampSchema,
});
export const DelegationMandateSchema = mandateBody.extend({ digest: DigestSchema });
export type DelegationMandate = z.infer<typeof DelegationMandateSchema>;
export const DelegationDecisionSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, proposalId: IdSchema, proposalDigest: DigestSchema,
  outcome: z.enum(['accepted', 'rejected']), mandateId: IdSchema.optional(), actor: human, reason, createdAt: TimestampSchema,
}).refine(value => (value.outcome === 'accepted') === Boolean(value.mandateId), 'Only an accepted delegation has a mandate.');
export type DelegationDecision = z.infer<typeof DelegationDecisionSchema>;
/** A cap on linked leaf reservations, not an extra hold on the global budget. */
export const DelegationAllocationSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, mandateId: IdSchema, mandateDigest: DigestSchema,
  limits: DelegationLimitsSchema, currency: z.string().regex(/^[A-Z]{3}$/), createdAt: TimestampSchema,
});
export type DelegationAllocation = z.infer<typeof DelegationAllocationSchema>;
export const DelegationRevocationSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, mandateId: IdSchema, mandateDigest: DigestSchema,
  actor: human, reason, createdAt: TimestampSchema,
});
export type DelegationRevocation = z.infer<typeof DelegationRevocationSchema>;
/** Immutable link from a child invocation to the reviewed mandate and allocation. */
export const DelegationExecutionSchema = z.strictObject({
  id: IdSchema, scope: ScopeSchema, binding: DelegationBindingSchema,
  workItemId: IdSchema, workRevision: RevisionSchema, workSelectionDigest: DigestSchema,
  runId: IdSchema, attemptId: IdSchema, reservationId: IdSchema,
  fencingGeneration: z.number().int().positive(), grant: ExecutionGrantSchema, createdAt: TimestampSchema,
});
export type DelegationExecution = z.infer<typeof DelegationExecutionSchema>;
export const DelegationUsageSchema = z.strictObject({
  costMinor: z.number().int().nonnegative(), runtimeSeconds: z.number().int().nonnegative(),
  generations: z.number().int().nonnegative(), concurrency: z.number().int().nonnegative(),
  unknownMoney: z.number().int().nonnegative(),
});
export type DelegationUsage = z.infer<typeof DelegationUsageSchema>;
export const DelegationDetailSchema = z.strictObject({
  proposal: DelegationProposalSchema, decision: DelegationDecisionSchema.optional(), mandate: DelegationMandateSchema.optional(),
  allocation: DelegationAllocationSchema.optional(), revocation: DelegationRevocationSchema.optional(),
  usage: DelegationUsageSchema.optional(),
});
export type DelegationDetail = z.infer<typeof DelegationDetailSchema>;
export const delegationProposalPayload = (input: DelegationProposal | z.infer<typeof proposalBody>): string => {
  const { digest: _digest, ...value } = input as DelegationProposal; return JSON.stringify(proposalBody.parse(value));
};
export const delegationMandatePayload = (input: DelegationMandate | z.infer<typeof mandateBody>): string => {
  const { digest: _digest, ...value } = input as DelegationMandate; return JSON.stringify(mandateBody.parse(value));
};
/** Only mutable progress/review fields are excluded; source selection is exact. */
export function delegationWorkSelectionPayload(input: z.infer<typeof WorkItemSchema>): string {
  const { revision: _revision, status: _status, customerAcceptance: _acceptance, artifactVersionId: _artifact,
    contributors: _contributors, createdAt: _created, updatedAt: _updated, ...selection } = WorkItemSchema.parse(input);
  return JSON.stringify(selection);
}
