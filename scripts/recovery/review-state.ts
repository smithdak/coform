import { createHash } from 'node:crypto';
import {
  BudgetReservationSchema, ContextBundleSchema, ContextManifestSchema, DecisionSchema,
  DeliverableReviewAssignmentSchema, DeliverableReviewExecutionSchema, DeliverableReviewRevocationSchema,
  EvidenceSchema, ReviewPolicyCurrentSchema, ReviewPolicySchema,
  canonicalReviewPayload, deliverableReviewAssignmentPayload, deliverableReviewExecutionPayload, reviewPolicyPayload,
} from '../../packages/contracts/src/index.js';

type Entity = { kind: string; id: string; body: Record<string, unknown> };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const same = (a: unknown, b: unknown) => canonicalReviewPayload(a) === canonicalReviewPayload(b);
const key = (value: Entity) => `${value.kind}:${value.id}`;
function ensure(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
export const reviewKinds = new Set(['review-policy', 'review-policy-current', 'deliverable-review-assignment', 'deliverable-review-execution', 'deliverable-review-revocation']);

/** Retain findings under their original policy, including post-backup history.
 * This carries no operational task, membership, grant, or permission to replay. */
export function currentReviewState(entities: Entity[]): Entity[] {
  const contexts = new Set(entities.filter(value => value.kind === 'deliverable-review-execution').map(value => DeliverableReviewExecutionSchema.parse(value.body).execution.contextBundleId));
  const tasks = new Set(entities.filter(value => value.kind === 'deliverable-review-assignment').flatMap(value => {
    const task = DeliverableReviewAssignmentSchema.parse(value.body).reviewWorkItemId; return task ? [task] : [];
  }));
  return entities.filter(value => reviewKinds.has(value.kind)
    || ['evidence', 'decision'].includes(value.kind) && Boolean(value.body['reviewPolicy'] || value.body['reviewAssignment'] || value.body['reviewExecution'])
    || value.kind === 'context-bundle' && (contexts.has(value.id) || tasks.has(String(value.body['workItemId']))));
}

function validate(entities: Entity[]) {
  const policies = new Map(entities.filter(value => value.kind === 'review-policy').map(value => {
    const policy = ReviewPolicySchema.parse(value.body);
    ensure(policy.id === value.id && hash(reviewPolicyPayload(policy)) === policy.digest, 'Immutable review policy integrity is invalid');
    return [policy.id, policy];
  }));
  const pointers = new Map(entities.filter(value => value.kind === 'review-policy-current').map(value => {
    const pointer = ReviewPolicyCurrentSchema.parse(value.body); const policy = policies.get(pointer.policyId);
    ensure(pointer.id === value.id && policy && policy.digest === pointer.policyDigest && same(policy.scope, pointer.scope), 'Current review policy lost its exact history');
    return [canonicalReviewPayload(pointer.scope), policy];
  }));
  const grouped = new Map<string, number[]>();
  for (const policy of policies.values()) {
    const scope = canonicalReviewPayload(policy.scope); const revisions = grouped.get(scope) ?? [];
    revisions.push(policy.revision); grouped.set(scope, revisions);
  }
  for (const [scope, revisions] of grouped) {
    revisions.sort((a, b) => a - b);
    ensure(revisions.every((revision, i) => revision === i + 1) && pointers.get(scope)?.revision === revisions.length, 'Review policy history or current revision regressed');
  }
  const policyRef = (body: Record<string, unknown>) => {
    if (!body['reviewPolicy']) return;
    const policy = ReviewPolicySchema.parse(body['reviewPolicy']);
    ensure(same(policies.get(policy.id), policy) && same(policy.scope, body['scope']), 'Review record changed its original policy');
  };
  const assignments = new Map(entities.filter(value => value.kind === 'deliverable-review-assignment').map(value => {
    const assignment = DeliverableReviewAssignmentSchema.parse(value.body);
    ensure(assignment.id === value.id && hash(deliverableReviewAssignmentPayload(assignment)) === assignment.digest
      && same(policies.get(assignment.policy.id), assignment.policy) && same(assignment.scope, assignment.policy.scope)
      && same(assignment.scope, assignment.targetWork.scope) && same(assignment.targetWork.reviewPolicy, assignment.policy)
      && assignment.targetWork.artifactVersionId === assignment.artifact.id && assignment.targetWork.businessBinding,
    'Immutable review assignment lost its target or policy');
    return [assignment.id, assignment];
  }));
  const tasks = [...assignments.values()].flatMap(value => value.reviewWorkItemId ? [value.reviewWorkItemId] : []);
  ensure(new Set(tasks).size === tasks.length, 'Review assignments cannot share an execution task');
  for (const value of entities.filter(value => value.kind === 'deliverable-review-revocation')) {
    const revocation = DeliverableReviewRevocationSchema.parse(value.body); const assignment = assignments.get(value.id);
    ensure(revocation.id === value.id && assignment && assignment.digest === revocation.assignmentDigest && same(assignment.scope, revocation.scope), 'Review withdrawal lost its exact assignment');
  }
  const evidence = new Map(entities.filter(value => value.kind === 'evidence').map(value => [value.id, value]));
  const decisions = new Map(entities.filter(value => value.kind === 'decision').map(value => [value.id, value]));
  const contexts = new Map(entities.filter(value => value.kind === 'context-bundle').map(value => [value.id, value]));
  for (const value of currentReviewState(entities).filter(value => value.kind === 'context-bundle')) {
    const context = ContextBundleSchema.parse(value.body); const { digest, ...manifest } = context;
    const assignment = [...assignments.values()].find(item => item.reviewWorkItemId === context.workItemId);
    ensure(context.id === value.id && assignment && same(context.scope, assignment.scope) && same(context.actor, assignment.reviewer)
      && hash(JSON.stringify(ContextManifestSchema.parse(manifest))) === digest.replace(/^sha256:/, '')
      && context.sources.every(source => hash(source.body) === source.digest.replace(/^sha256:/, '')),
    'Review attempt lost its original immutable context');
  }
  const reservations = entities.filter(value => value.kind === 'budget-reservation').map(value => BudgetReservationSchema.parse(value.body));
  const executions = new Map(entities.filter(value => value.kind === 'deliverable-review-execution').map(value => {
    const receipt = DeliverableReviewExecutionSchema.parse(value.body); const assignment = assignments.get(receipt.assignment.id);
    ensure(receipt.id === value.id && receipt.execution.runId === value.id && hash(deliverableReviewExecutionPayload(receipt)) === receipt.digest
      && hash(canonicalReviewPayload(receipt.result)) === receipt.execution.resultDigest && same(receipt.assignment, receipt.execution.assignment)
      && assignment && assignment.digest === receipt.assignment.digest && same(receipt.scope, assignment.scope) && same(receipt.reviewer, assignment.reviewer),
    'Immutable review execution lost its assignment or result');
    const context = ContextBundleSchema.parse(contexts.get(receipt.execution.contextBundleId)?.body);
    const { digest, ...manifest } = context;
    ensure(digest === receipt.execution.contextBundleDigest && hash(JSON.stringify(ContextManifestSchema.parse(manifest))) === digest.replace(/^sha256:/, '')
      && context.id === receipt.execution.contextBundleId && context.runId === receipt.id && context.workItemId === assignment.reviewWorkItemId
      && same(context.scope, assignment.scope) && same(context.actor, receipt.reviewer)
      && context.sources.every(source => hash(source.body) === source.digest.replace(/^sha256:/, '')),
    'Review execution lost its immutable execution context');
    const candidate = context.sources.find(source => source.kind === 'artifact' && source.id === assignment.artifact.id);
    ensure(candidate?.digest === assignment.artifact.digest, 'Review context lost the original candidate');
    const held = reservations.filter(value => value.executionId === receipt.id);
    ensure(held.length === 1 && held[0]!.executionKind === 'document' && held[0]!.workItemId === assignment.reviewWorkItemId
      && same(held[0]!.scope, receipt.scope) && held[0]!.attemptId === receipt.execution.attemptId
      && held[0]!.fencingGeneration === receipt.execution.fencingGeneration && held[0]!.workerId === receipt.execution.workerId,
    'Review execution lost its original accounting fence');
    const selected = assignment.targetWork.businessBinding!.requirements;
    ensure(receipt.result.checks.length === selected.length && selected.every(ref => receipt.result.checks.some(check => check.requirementVersion === ref.versionId))
      && receipt.evidenceIds.length === selected.length && new Set(receipt.evidenceIds).size === selected.length, 'Review execution lost its complete condition findings');
    for (const id of receipt.evidenceIds) {
      const item = EvidenceSchema.parse(evidence.get(id)?.body); const check = receipt.result.checks.find(value => value.requirementVersion === item.requirementVersion);
      const condition = selected.find(value => value.versionId === item.requirementVersion);
      ensure(item.id === id && check && condition && condition.digest === item.requirementDigest && condition.acceptanceId === item.acceptanceId
        && item.result === check.result && item.summary === check.summary && same(item.disciplineReview, check.disciplineReview)
        && same(item.reviewExecution, receipt.execution), 'Review evidence changed its actual execution result');
    }
    const expectedDecision = assignment.decision === 'review-and-decide' && (receipt.result.checks.every(check => check.result === 'passed') || receipt.result.checks.some(check => check.result === 'failed'));
    ensure(Boolean(receipt.decisionId) === expectedDecision, 'Review execution lost its decision outcome');
    if (receipt.decisionId) {
      const decision = DecisionSchema.parse(decisions.get(receipt.decisionId)?.body);
      ensure(decision.id === receipt.decisionId && same(decision.reviewExecution, receipt.execution)
        && same(decision.evidenceIds, receipt.evidenceIds) && decision.reason === receipt.result.summary
        && decision.artifactVersionId === assignment.artifact.id && decision.workRevision === assignment.targetWork.revision
        && decision.planRevision === assignment.targetWork.planRevision && decision.policyVersion === assignment.targetWork.policyVersion
        && same(decision.requirementVersions, assignment.targetWork.acceptanceRequirementVersions)
        && decision.outcome === (receipt.result.checks.every(check => check.result === 'passed') ? 'accepted' : 'rejected'), 'Review decision changed its actual execution outcome');
    }
    return [receipt.id, receipt];
  }));
  ensure(new Set([...executions.values()].map(value => value.assignment.id)).size === executions.size, 'An assigned review cannot have multiple executions');
  for (const value of entities) {
    policyRef(value.body);
    if (['evidence', 'decision'].includes(value.kind) && (value.body['reviewPolicy'] || value.body['reviewAssignment'] || value.body['reviewExecution'])) {
      const item = value.kind === 'evidence' ? EvidenceSchema.parse(value.body) : DecisionSchema.parse(value.body);
      const actor = 'createdBy' in item ? item.createdBy : item.actor;
      ensure(item.id === value.id && (actor.kind !== 'agent' || item.reviewAssignment && item.reviewExecution)
        && (!item.reviewExecution || item.reviewAssignment), 'Review finding lost its actor or execution provenance');
      if (value.kind === 'decision' && item.reviewPolicy) ensure(item.artifactVersionId, 'Review decision lost its exact candidate identity');
    }
    if (!['evidence', 'decision'].includes(value.kind) || !value.body['reviewAssignment']) continue;
    const item = value.kind === 'evidence' ? EvidenceSchema.parse(value.body) : DecisionSchema.parse(value.body);
    const assignment = assignments.get(item.reviewAssignment!.id); const actor = 'createdBy' in item ? item.createdBy : item.actor;
    ensure(item.id === value.id && assignment && assignment.digest === item.reviewAssignment!.digest && same(item.scope, assignment.scope)
      && item.workItemId === assignment.targetWork.id && item.artifactDigest === assignment.artifact.digest
      && item.artifactVersionId === assignment.artifact.id
      && same(item.reviewPolicy, assignment.policy) && same(actor, assignment.reviewer), 'Review finding changed its original assignment');
    if (actor.kind === 'agent') {
      const receipt = item.reviewExecution && executions.get(item.reviewExecution.runId);
      ensure(receipt && same(receipt.execution, item.reviewExecution) && (value.kind === 'evidence' ? receipt.evidenceIds.includes(item.id) : receipt.decisionId === item.id), 'Agent review finding lost its execution receipt');
    } else ensure(!item.reviewExecution, 'Human review cannot claim an agent execution');
  }
}

/** An archived immutable record must still exist exactly in current authority. */
export function validateReviewHistory(current: Entity[], restored: Entity[] = []): void {
  validate(current); validate(restored);
  const indexed = new Map(currentReviewState(current).map(value => [key(value), value]));
  for (const before of currentReviewState(restored)) {
    const after = indexed.get(key(before));
    ensure(after && same(before.body['scope'], after.body['scope']), 'Current review history cannot omit or rescope an archived record');
    if (before.kind !== 'review-policy-current') ensure(same(before, after), 'Immutable review history changed after the backup');
    // Both pointers must select the latest complete policy chain; preserving
    // every old immutable revision above makes a rewind impossible.
  }
}

/** Called inside the replacement's activation transaction. Completed findings
 * survive; all other assignments require an explicit new human assignment. */
export function recoveredReviewRevocations(entities: Entity[], recovery: { operationId: string; planDigest: string; createdAt: string }): Entity[] {
  const withdrawn = new Set(entities.filter(value => value.kind === 'deliverable-review-revocation').map(value => value.id));
  const completed = new Set(entities.filter(value => value.kind === 'deliverable-review-execution').map(value => DeliverableReviewExecutionSchema.parse(value.body).assignment.id));
  const evidence = new Map(entities.filter(value => value.kind === 'evidence').map(value => [value.id, value]));
  for (const value of entities.filter(value => value.kind === 'decision' && value.body['reviewPolicy'])) {
    const decision = DecisionSchema.parse(value.body);
    if (decision.reviewAssignment) completed.add(decision.reviewAssignment.id);
    for (const id of decision.evidenceIds) {
      const assignment = evidence.get(id)?.body['reviewAssignment'] as { id: string } | undefined;
      if (assignment) completed.add(assignment.id);
    }
  }
  return entities.filter(value => value.kind === 'deliverable-review-assignment' && !withdrawn.has(value.id) && !completed.has(value.id)).map(value => {
    const assignment = DeliverableReviewAssignmentSchema.parse(value.body);
    return { kind: 'deliverable-review-revocation', id: assignment.id, body: DeliverableReviewRevocationSchema.parse({
      id: assignment.id, scope: assignment.scope, assignmentDigest: assignment.digest, actor: { id: 'installation-recovery', kind: 'service' },
      reason: 'Stopped by installation recovery. Retain the original review history and explicitly assign a fresh review.', createdAt: recovery.createdAt,
      recovery: { operationId: recovery.operationId, planDigest: recovery.planDigest },
    }) };
  });
}
