import {
  BudgetReservationSchema, BudgetSchema, ContextBundleSchema, ContextManifestSchema, DocumentRunGrantSchema, DocumentRunSchema,
  DocumentSuggestionExecutionSchema, DocumentSuggestionRuntimeInputSchema, DocumentSuggestionTargetSchema, WorkItemSchema,
  businessBindingPayload, documentSuggestionTargetPayload, samePrerequisiteBinding,
  type AcceptedRequirementRecords, type Budget, type BudgetReservation, type ContextBundle, type DocumentProposalExecutionBinding,
  type DocumentRun, type DocumentRunGrant, type DocumentSuggestionExecution, type DocumentSuggestionRuntimeInput, type DocumentSuggestionTarget, type WorkItem,
} from '@coform/contracts';
import { assertScope, sameActor } from './authorization.js';
import { assertReservationAuthority } from './budget.js';
import { assertDependenciesReady } from './planning.js';
import { assertRevision, instant, invariant } from './errors.js';
import { assertCurrentBusinessBinding, assertHistoricalBusinessBinding, assertRequirementContext, verifyRequirementRecords } from './requirements.js';
import { transitionWorkItem } from './work.js';
import { assertPrerequisiteReference } from './reviewed-plans.js';

/** Pure deterministic hashing; no provider, filesystem, session, or CRDT mutation. */
export async function documentSuggestionDigest(body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
const sameDigest = (left: string, right: string) => left.replace(/^sha256:/, '') === right.replace(/^sha256:/, '');
function taskMatches(target: DocumentSuggestionTarget, task: WorkItem['documentTask']): boolean {
  return task?.kind === 'suggest-document' && task.targetId === target.id && sameDigest(task.targetDigest, target.digest);
}
async function verifiedTarget(raw: DocumentSuggestionTarget): Promise<DocumentSuggestionTarget> {
  const target = DocumentSuggestionTargetSchema.parse(raw);
  invariant(sameDigest(target.digest, await documentSuggestionDigest(documentSuggestionTargetPayload(target))) &&
    sameDigest(target.anchor.textDigest, await documentSuggestionDigest(target.anchor.expectedText)),
  'IMMUTABLE_VERSION', 'The captured suggestion target or selected text failed its immutable digest check');
  return target;
}

export interface DocumentSuggestionAdmissionInput {
  target: DocumentSuggestionTarget; work: WorkItem; acceptedRequirements: readonly AcceptedRequirementRecords[]; dependencies: readonly WorkItem[];
}
/** The API separately authorizes current memberships/sources and captures the actual canonical anchor. */
export async function assertDocumentSuggestionAdmission(input: DocumentSuggestionAdmissionInput): Promise<void> {
  const target = await verifiedTarget(input.target); const work = WorkItemSchema.parse(input.work);
  assertScope(target.scope, work.scope); assertRevision(work.revision, target.workRevision);
  invariant(work.id === target.workItemId && work.executionKind !== 'engineering' && work.status === 'ready' &&
    taskMatches(target, work.documentTask) && sameActor(work.assignee, target.assignee),
  'GRANT_DENIED', 'Only the exact ready document work and captured agent may admit this suggestion');
  const requirements = await Promise.all(input.acceptedRequirements.map(verifyRequirementRecords));
  assertCurrentBusinessBinding(work, target.businessBinding, requirements);
  assertPrerequisiteReference(work, target.prerequisiteBinding);
  assertDependenciesReady(work, [...input.dependencies]);
}

export interface DocumentSuggestionContextInput {
  target: DocumentSuggestionTarget; execution: DocumentSuggestionExecution; contextBundle: ContextBundle;
  acceptedRequirements: readonly AcceptedRequirementRecords[];
}
/** Immutable provenance validation also supports historical reads; no mutable run status is consulted. */
export async function assertDocumentSuggestionContext(input: DocumentSuggestionContextInput): Promise<DocumentSuggestionRuntimeInput> {
  const target = await verifiedTarget(input.target);
  const execution = DocumentSuggestionExecutionSchema.parse(input.execution);
  const bundle = ContextBundleSchema.parse(input.contextBundle);
  for (const record of [execution, bundle]) assertScope(target.scope, record.scope);
  invariant(samePrerequisiteBinding(target.prerequisiteBinding, execution.prerequisiteBinding) && samePrerequisiteBinding(execution.prerequisiteBinding, bundle.prerequisiteBinding),
    'IMMUTABLE_VERSION', 'The target, execution, and context must preserve one original prerequisite receipt');
  invariant(execution.workItemId === target.workItemId && execution.workRevision === target.workRevision &&
    taskMatches(target, execution.documentTask) && sameActor(execution.actor, target.assignee),
  'IMMUTABLE_VERSION', 'The suggestion execution differs from its captured target or assigned agent');
  const { digest: _digest, ...body } = bundle;
  invariant(sameDigest(bundle.digest, await documentSuggestionDigest(JSON.stringify(ContextManifestSchema.parse(body)))) &&
    bundle.id === execution.contextBundle.id && sameDigest(bundle.digest, execution.contextBundle.digest) &&
    bundle.runId === execution.id && bundle.workItemId === target.workItemId && bundle.workRevision === target.workRevision && sameActor(bundle.actor, execution.actor),
  'IMMUTABLE_VERSION', 'The original suggestion context identity or body changed');
  for (const source of bundle.sources) invariant(sameDigest(source.digest, await documentSuggestionDigest(source.body)), 'IMMUTABLE_VERSION', 'An execution source body differs from its recorded digest');
  const requirements = await Promise.all(input.acceptedRequirements.map(verifyRequirementRecords));
  assertHistoricalBusinessBinding(target.scope, target.businessBinding, requirements);
  invariant(businessBindingPayload(target.businessBinding) === businessBindingPayload(execution.businessBinding),
    'STALE_ACCEPTANCE', 'The immutable execution changed the original accepted condition set');
  assertRequirementContext({ id: target.workItemId, revision: target.workRevision, scope: target.scope, businessBinding: execution.businessBinding,
    acceptanceRequirementVersions: execution.businessBinding.requirements.map((entry) => entry.versionId),
    planRevision: execution.businessBinding.planRevision, policyVersion: execution.businessBinding.policyVersion }, bundle, requirements);
  return DocumentSuggestionRuntimeInputSchema.parse({ objective: bundle.objective, contextBundle: bundle, selectedText: target.anchor.expectedText, instruction: target.instruction });
}

export interface DocumentSuggestionAuthorityInput extends DocumentSuggestionContextInput {
  work: WorkItem; run: DocumentRun; grant: DocumentRunGrant; budget: Budget; reservation: BudgetReservation;
  workerId: string; now: string; phase: 'dispatch' | 'publish';
}
/** This supplements API source/membership checks. Only pre-dispatch API logic resolves the current Yjs anchor. */
export async function assertDocumentSuggestionAuthority(input: DocumentSuggestionAuthorityInput): Promise<void> {
  const prepared = await assertDocumentSuggestionContext(input);
  const target = input.target; const execution = input.execution;
  const work = WorkItemSchema.parse(input.work); const run = DocumentRunSchema.parse(input.run); const grant = DocumentRunGrantSchema.parse(input.grant);
  const reservation = BudgetReservationSchema.parse(input.reservation); const budget = BudgetSchema.parse(input.budget);
  for (const record of [work, run, grant, reservation, budget]) assertScope(target.scope, record.scope);
  invariant(work.id === target.workItemId && work.revision === target.workRevision + 1 && work.status === 'running' &&
    work.executionKind !== 'engineering' && taskMatches(target, work.documentTask) && sameActor(work.assignee, target.assignee) &&
    work.objective === prepared.objective && sameActor(work.accountableOwner, prepared.contextBundle.issuedBy),
  'REVISION_CONFLICT', 'The current running work no longer matches its admitted suggestion');
  assertCurrentBusinessBinding(work, execution.businessBinding, await Promise.all(input.acceptedRequirements.map(verifyRequirementRecords)));
  assertPrerequisiteReference(work, execution.prerequisiteBinding);
  invariant(samePrerequisiteBinding(run.prerequisiteBinding, execution.prerequisiteBinding), 'STALE_FENCE', 'The live run changed the captured prerequisite receipt');
  invariant(run.id === execution.id && run.workItemId === target.workItemId && run.workRevision === target.workRevision &&
    run.status === 'running' && taskMatches(target, run.documentTask) && sameActor(run.actor, execution.actor) &&
    run.attemptId === execution.attemptId && run.fencingGeneration === execution.fencingGeneration &&
    run.contextBundleId === execution.contextBundle.id && run.contextBundleDigest !== undefined && sameDigest(run.contextBundleDigest, execution.contextBundle.digest) &&
    run.businessBinding !== undefined && businessBindingPayload(run.businessBinding) === businessBindingPayload(execution.businessBinding),
  'STALE_FENCE', 'The live run no longer owns this exact suggestion attempt and input context');
  invariant(run.grantId === grant.id && sameActor(grant.actor, run.actor) && grant.generation === run.fencingGeneration &&
    !grant.revokedAt && instant(grant.expiresAt) > instant(input.now) && instant(run.leaseExpiresAt) > instant(input.now) &&
    grant.operations.includes('document.propose') && [target.id, target.documentId, target.workItemId].every((id) => grant.targetIds.includes(id)),
  'GRANT_DENIED', 'The live grant does not authorize this proposal operation and exact targets');
  invariant(run.budgetReservationId === reservation.id && reservation.budgetId === budget.id && reservation.executionId === run.id &&
    reservation.workItemId === work.id && reservation.attemptId === execution.attemptId && reservation.fencingGeneration === run.fencingGeneration &&
    reservation.executionKind === 'document' && reservation.generationUnits === 1 && reservation.runtimeSeconds <= 120 &&
    reservation.moneyStatus !== 'not-applicable' && reservation.costMinor > 0 && budget.limitMinor > 0,
  'BUDGET_EXHAUSTED', 'This provider-backed suggestion lacks its exact document execution and monetary reservation');
  if (input.phase === 'dispatch' && reservation.status === 'reserved') {
    invariant(!run.workerId && !run.executionDeadlineAt && input.workerId.length > 0 && instant(input.now) >= instant(reservation.createdAt),
      'STALE_FENCE', 'The undispatched attempt already has another worker or an invalid reservation time');
    invariant(!budget.unknownUsage && budget.activeReservations > 0 && budget.reservedMinor >= reservation.costMinor &&
      budget.reservedRuntimeSeconds >= reservation.runtimeSeconds && budget.reservedGenerations >= 1 &&
      budget.observedMinor + budget.reservedMinor <= budget.limitMinor && budget.consumedRuntimeSeconds + budget.reservedRuntimeSeconds <= budget.runtimeLimitSeconds &&
      budget.consumedGenerations + budget.reservedGenerations <= budget.generationLimit && budget.activeReservations <= budget.concurrencyLimit,
    'BUDGET_EXHAUSTED', 'Current shared provider and execution limits do not permit a new dispatch');
  } else {
    invariant(run.workerId === input.workerId && run.executionDeadlineAt === reservation.deadlineAt,
      'STALE_FENCE', 'The process or fixed execution deadline differs from the dispatched reservation');
    assertReservationAuthority(budget, reservation, { executionId: run.id, attemptId: execution.attemptId, workerId: input.workerId, fencingGeneration: run.fencingGeneration, now: input.now });
  }
}

export async function createDocumentProposalExecutionBinding(input: DocumentSuggestionContextInput): Promise<DocumentProposalExecutionBinding> {
  await assertDocumentSuggestionContext(input);
  const execution = DocumentSuggestionExecutionSchema.parse(input.execution);
  return { runId: execution.id, attemptId: execution.attemptId, fencingGeneration: execution.fencingGeneration,
    targetId: input.target.id, targetDigest: input.target.digest, contextBundle: execution.contextBundle, businessBinding: execution.businessBinding,
    ...(execution.prerequisiteBinding ? { prerequisiteBinding: execution.prerequisiteBinding } : {}) };
}

/** Publication completes this attempt, not the deliverable or its retained candidate/acceptance. */
export function completeDocumentSuggestionWork(work: WorkItem, expectedRevision: number, now: string): WorkItem {
  WorkItemSchema.parse(work); assertRevision(work.revision, expectedRevision);
  invariant(work.status === 'running' && work.executionKind !== 'engineering' && work.documentTask?.kind === 'suggest-document',
    'INVALID_TRANSITION', 'Only running suggestion work can finish by publishing a proposal');
  return transitionWorkItem(work, 'waiting-for-decision', expectedRevision, now);
}
