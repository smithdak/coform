import {
  BudgetReservationSchema, DelegationAllocationSchema, DelegationMandateSchema, DelegationProposalSchema,
  DelegationUsageSchema, ExecutionGrantSchema, MAX_DELEGATION_LIFETIME_MS, WorkItemSchema,
  delegationMandatePayload, delegationProposalPayload, planningDigest,
  businessBindingPayload,
  type BudgetReservation, type DelegationAllocation, type DelegationMandate, type DelegationNode,
  type DelegationProposal, type DelegationUsage, type ExecutionGrant, type WorkItem,
} from '@coform/contracts';
import { assertDelegatedGrant, assertScope } from './authorization.js';
import { instant, invariant } from './errors.js';

/** The parent allocation limits ordinary leaf holds; it never adds a second global charge. */
export function delegationUsage(reservations: readonly BudgetReservation[]): DelegationUsage {
  const usage: DelegationUsage = { costMinor: 0, runtimeSeconds: 0, generations: 0, concurrency: 0, unknownMoney: 0 };
  for (const raw of reservations) {
    const reservation = BudgetReservationSchema.parse(raw);
    if (reservation.status === 'released') continue;
    usage.costMinor += reservation.moneyStatus === 'reported' ? Math.max(reservation.costMinor, reservation.observedMinor!) : reservation.costMinor;
    usage.runtimeSeconds += reservation.runtimeSeconds;
    usage.generations += reservation.generationUnits;
    if (['reserved', 'dispatched', 'uncertain'].includes(reservation.status)) usage.concurrency += 1;
    if (reservation.moneyStatus === 'unknown') usage.unknownMoney += 1;
  }
  return DelegationUsageSchema.parse(usage);
}

/** Call under the engagement lock before leaf admission/dispatch, never from browser totals. */
export function assertDelegationCapacity(allocation: DelegationAllocation, childWorkIds: readonly string[], reservations: readonly BudgetReservation[]): DelegationUsage {
  DelegationAllocationSchema.parse(allocation);
  const attempts = new Set<string>(); const participatingChildren = new Set<string>();
  for (const reservation of reservations) {
    assertScope(allocation.scope, reservation.scope);
    invariant(reservation.parentAllocationId === allocation.id && reservation.executionKind === 'document' && childWorkIds.includes(reservation.workItemId), 'GRANT_DENIED', 'A child reservation is outside the reviewed delegation allocation');
    invariant(!attempts.has(reservation.attemptId), 'GRANT_DENIED', 'A delegated attempt cannot consume multiple child reservations'); attempts.add(reservation.attemptId);
    if (reservation.status !== 'released') {
      invariant(!participatingChildren.has(reservation.workItemId), 'GRANT_DENIED', 'This mandate permits one dispatched attempt per specialist child'); participatingChildren.add(reservation.workItemId);
    }
  }
  const usage = delegationUsage(reservations);
  invariant(usage.costMinor <= allocation.limits.costMinor && usage.runtimeSeconds <= allocation.limits.runtimeSeconds && usage.generations <= allocation.limits.generations && usage.concurrency <= allocation.limits.concurrency,
    'BUDGET_EXHAUSTED', 'The delegated work would exceed its reviewed aggregate cost, runtime, attempt, or concurrency cap');
  return usage;
}

export async function assertDelegationMandate(proposal: DelegationProposal, mandate: DelegationMandate, allocation: DelegationAllocation, now: string): Promise<void> {
  proposal = DelegationProposalSchema.parse(proposal); mandate = DelegationMandateSchema.parse(mandate); allocation = DelegationAllocationSchema.parse(allocation);
  assertScope(proposal.scope, mandate.scope); assertScope(proposal.scope, proposal.parent.scope); assertScope(proposal.scope, allocation.scope);
  invariant(await planningDigest(delegationProposalPayload(proposal)) === proposal.digest && await planningDigest(delegationMandatePayload(mandate)) === mandate.digest,
    'GRANT_DENIED', 'The reviewed delegation record failed its immutable digest check');
  invariant(!proposal.parent.delegationBinding && proposal.parent.assignee.kind === 'agent' && proposal.parent.businessBinding !== undefined && !['running', 'cancelled', 'failed'].includes(proposal.parent.status),
    'GRANT_DENIED', 'Delegation requires a shared parent with accepted conditions and no active or nested execution');
  invariant(mandate.proposalId === proposal.id && mandate.proposalDigest === proposal.digest && allocation.id === mandate.allocationId && allocation.mandateId === mandate.id && allocation.mandateDigest === mandate.digest && allocation.currency === proposal.currency && JSON.stringify(allocation.limits) === JSON.stringify(proposal.limits),
    'GRANT_DENIED', 'The mandate and allocation must retain the exact reviewed proposal');
  const grant = mandate.rootGrant;
  assertScope(proposal.scope, grant.scope);
  invariant(grant.actor.kind === 'agent' && grant.actor.id === proposal.parent.assignee.id && grant.issuedBy.kind === 'human' && grant.issuedBy.id === mandate.actor.id && !grant.parentGrantId && !grant.revokedAt && grant.delegationDepth === 0 && grant.maxDelegationDepth === 1 && grant.revocationGeneration === 0,
    'GRANT_DENIED', 'Only the human-reviewed root grant can delegate one level');
  invariant(JSON.stringify(grant.operations) === JSON.stringify(['prepare-document']) && JSON.stringify(grant.environments) === JSON.stringify(['shared']) && JSON.stringify(grant.targetIds) === JSON.stringify(proposal.children.map(child => child.workItemId)) && !grant.targetIds.includes(proposal.parent.id),
    'GRANT_DENIED', 'The delegation grants only the explicitly reviewed document targets');
  invariant(grant.maxCostMinor === proposal.limits.costMinor && grant.maxRuntimeSeconds === proposal.limits.runtimeSeconds && grant.expiresAt === proposal.expiresAt && instant(grant.expiresAt) > instant(now) && instant(grant.expiresAt) - instant(proposal.createdAt) <= MAX_DELEGATION_LIFETIME_MS && instant(mandate.createdAt) >= instant(proposal.createdAt) && instant(now) >= instant(mandate.createdAt),
    'GRANT_DENIED', 'The parent grant retains its original bounded resource and expiry limits');
}

export function delegatedExecutionGrant(mandate: DelegationMandate, child: DelegationNode, reservation: BudgetReservation, input: { id: string; generation: number; expiresAt: string; now: string }): ExecutionGrant {
  assertScope(mandate.scope, reservation.scope);
  invariant(reservation.workItemId === child.workItemId && reservation.parentAllocationId === mandate.allocationId && reservation.executionKind === 'document', 'GRANT_DENIED', 'The child grant must identify its exact parent-linked document reservation');
  const grant = ExecutionGrantSchema.parse({ id: input.id, scope: mandate.scope, actor: child.assignee, issuedBy: mandate.actor,
    operations: ['prepare-document'], targetIds: [child.workItemId], environments: ['shared'], maxCostMinor: reservation.costMinor, maxRuntimeSeconds: reservation.runtimeSeconds,
    expiresAt: new Date(Math.min(instant(input.expiresAt), instant(mandate.rootGrant.expiresAt))).toISOString(), revocationGeneration: input.generation,
    parentGrantId: mandate.rootGrant.id, delegationDepth: 1, maxDelegationDepth: 1,
  });
  assertDelegatedGrant(mandate.rootGrant, grant, mandate.actor, input.now); return grant;
}

/** Progress cannot amend the reviewed agent, objective, source selection or output profile. */
export function assertDelegationChildSelection(proposal: DelegationProposal, mandate: DelegationMandate, node: DelegationNode, work: WorkItem): void {
  work = WorkItemSchema.parse(work);
  assertScope(proposal.scope, work.scope);
  invariant(work.id === node.workItemId && work.title === node.title && work.objective === node.objective && work.assignee.kind === 'agent' && work.assignee.id === node.assignee.id && work.accountableOwner.kind === 'human' && work.accountableOwner.id === mandate.actor.id && work.executionKind === 'document' && work.documentProfile === node.documentProfile && (!work.documentTask || work.documentTask.kind === 'prepare-document'),
    'GRANT_DENIED', 'This child differs from its reviewed specialist, objective or delivery profile');
  invariant(work.planRevision === proposal.parent.planRevision && work.policyVersion === proposal.parent.policyVersion && work.businessBinding !== undefined && proposal.parent.businessBinding !== undefined && businessBindingPayload(work.businessBinding) === businessBindingPayload(proposal.parent.businessBinding) && JSON.stringify(work.acceptanceRequirementVersions) === JSON.stringify(proposal.parent.acceptanceRequirementVersions) && JSON.stringify(work.inputArtifactIds ?? []) === JSON.stringify(proposal.parent.inputArtifactIds ?? []) && JSON.stringify(work.origin) === JSON.stringify(proposal.parent.origin) && work.dependencyIds.length === 0 && !work.dependencyPlanBinding && !work.prerequisiteBinding,
    'GRANT_DENIED', 'Changed child conditions or sources require a newly reviewed delegation');
  invariant(work.delegationBinding?.mandateId === mandate.id && work.delegationBinding.mandateDigest === mandate.digest && work.delegationBinding.allocationId === mandate.allocationId && work.delegationBinding.nodeId === node.nodeId,
    'GRANT_DENIED', 'The child must retain its exact reviewed parent mandate');
}
