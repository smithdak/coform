import type { ActorRef, Handoff, RunnerLease, WorkItem, WorkStatus } from '@coform/contracts';
import { assertAcceptance, type AcceptanceInput } from './acceptance.js';
import { assertScope, sameActor } from './authorization.js';
import { assertRevision, instant, invariant } from './errors.js';
import { assertDependenciesReady } from './planning.js';

const transitions: Record<WorkStatus, readonly WorkStatus[]> = {
  proposed: ['ready', 'blocked', 'cancelled'],
  ready: ['running', 'blocked', 'cancelled'],
  running: ['verifying', 'waiting-for-decision', 'blocked', 'failed', 'cancelled'],
  verifying: ['completed', 'waiting-for-decision', 'rework', 'blocked', 'failed', 'cancelled'],
  'waiting-for-decision': ['ready', 'running', 'verifying', 'completed', 'rework', 'blocked', 'cancelled'],
  blocked: ['ready', 'rework', 'cancelled'],
  rework: ['ready', 'running', 'blocked', 'failed', 'cancelled'],
  completed: [],
  failed: ['rework', 'cancelled'],
  cancelled: [],
};

export function allowedTransitions(status: WorkStatus): readonly WorkStatus[] {
  return transitions[status];
}

export function transitionWorkItem(
  work: WorkItem,
  status: WorkStatus,
  expectedRevision: number,
  now: string,
  acceptance?: AcceptanceInput,
  dependencies: readonly WorkItem[] = [],
): WorkItem {
  assertRevision(work.revision, expectedRevision);
  invariant(transitions[work.status].includes(status), 'INVALID_TRANSITION', `Cannot move work from ${work.status} to ${status}`);
  invariant(instant(now) >= instant(work.updatedAt), 'REVISION_CONFLICT', 'Work timestamps must not move backwards');
  if (status === 'ready' || status === 'running') {
    invariant(work.acceptanceRequirementVersions.length > 0, 'ACCEPTANCE_REQUIRED', 'Define acceptance conditions before starting work');
    assertDependenciesReady(work, dependencies);
  }
  if (status === 'completed') {
    invariant(acceptance, 'ACCEPTANCE_REQUIRED', 'Completion requires a version-bound decision and passing evidence');
    assertAcceptance(work, acceptance);
  }
  return {
    ...work,
    status,
    revision: work.revision + 1,
    updatedAt: now,
    ...(status === 'completed' && acceptance ? {
      customerAcceptance: 'accepted' as const,
      artifactVersionId: acceptance.artifact.id,
    } : {}),
  };
}

export interface HandoffInput {
  id: string;
  to: ActorRef;
  initiatedBy: ActorRef;
  reason: string;
  expectedRevision: number;
  now: string;
  lease?: RunnerLease;
  currentFencingGeneration?: number;
}

export interface HandoffResult {
  workItem: WorkItem;
  handoff: Handoff;
  lease?: RunnerLease;
}

/** Commit all returned records in one transaction before exposing the new owner. */
export function handoffWorkItem(work: WorkItem, input: HandoffInput): HandoffResult {
  assertRevision(work.revision, input.expectedRevision);
  invariant(!['completed', 'cancelled'].includes(work.status), 'INVALID_TRANSITION', 'Closed work cannot be handed off');
  invariant(!sameActor(work.assignee, input.to), 'INVALID_TRANSITION', 'The recipient already owns this work');
  invariant(input.reason.trim().length > 0, 'INVALID_TRANSITION', 'A handoff requires context');
  invariant(instant(input.now) >= instant(work.updatedAt), 'REVISION_CONFLICT', 'Work timestamps must not move backwards');
  if (input.lease) {
    assertScope(work.scope, input.lease.scope);
    invariant(input.lease.workItemId === work.id, 'STALE_FENCE', 'The lease belongs to another work item');
    invariant(sameActor(input.lease.holder, work.assignee), 'STALE_FENCE', 'The previous assignee does not hold this lease');
    invariant(
      input.currentFencingGeneration === undefined || input.currentFencingGeneration === input.lease.fencingGeneration,
      'STALE_FENCE', 'The lease generation no longer matches the execution control record',
    );
  }
  const previousGeneration = input.lease?.fencingGeneration ?? input.currentFencingGeneration ?? 0;
  invariant(Number.isSafeInteger(previousGeneration) && previousGeneration >= 0, 'STALE_FENCE', 'The current fence is invalid');
  const fencingGeneration = previousGeneration + 1;
  const workItem: WorkItem = {
    ...work,
    assignee: input.to,
    revision: work.revision + 1,
    updatedAt: input.now,
    status: work.status === 'running' ? 'ready' : work.status,
  };
  const handoff: Handoff = {
    id: input.id,
    scope: work.scope,
    workItemId: work.id,
    from: work.assignee,
    to: input.to,
    initiatedBy: input.initiatedBy,
    workRevision: workItem.revision,
    previousFencingGeneration: previousGeneration,
    fencingGeneration,
    reason: input.reason,
    createdAt: input.now,
  };
  return {
    workItem,
    handoff,
    ...(input.lease ? { lease: { ...input.lease, status: 'revoked' as const, fencingGeneration } } : {}),
  };
}

export function assertLease(
  lease: RunnerLease,
  input: { runId: string; workItemId: string; scope: RunnerLease['scope']; actor: ActorRef; fencingGeneration: number; now: string },
): void {
  assertScope(lease.scope, input.scope);
  invariant(
    lease.status === 'active' && lease.runId === input.runId && lease.workItemId === input.workItemId &&
    sameActor(lease.holder, input.actor) && lease.fencingGeneration === input.fencingGeneration &&
    instant(lease.expiresAt) > instant(input.now),
    'STALE_FENCE', 'Execution write authority expired, was revoked, or belongs to an obsolete owner',
  );
}
