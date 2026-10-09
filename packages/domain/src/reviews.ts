import { sameReviewPolicy, type ActorRef, type ArtifactVersion, type Evidence, type ReviewPolicy, type WorkItem } from '@coform/contracts';
import { assertScope } from './authorization.js';
import { invariant } from './errors.js';

export type ReviewWork = Pick<WorkItem, 'scope' | 'assignee'> & Partial<Pick<WorkItem, 'reviewPolicy'>>;
export function requiresIndependentReview(policy: ReviewPolicy | undefined): boolean {
  return !policy || policy.mode === 'independent-human' || policy.mode === 'independent-agent-or-human';
}
export function assertReviewActor(work: ReviewWork, artifact: ArtifactVersion, actor: ActorRef): void {
  const policy = work.reviewPolicy;
  if (policy) assertScope(work.scope, policy.scope);
  if (requiresIndependentReview(policy)) {
    invariant(artifact.attributionComplete === true, 'INDEPENDENCE_REQUIRED', 'Independent review requires complete implementation authorship history.');
    invariant(actor.id !== artifact.createdBy.id && actor.id !== work.assignee.id && !(artifact.contributors ?? []).some(contributor => contributor.id === actor.id),
      'INDEPENDENCE_REQUIRED', 'An implementation author, contributor, or assignee cannot independently verify their own work.');
  }
  invariant(actor.kind === 'human' || actor.kind === 'agent' && policy !== undefined && policy.mode !== 'independent-human',
    'INDEPENDENCE_REQUIRED', !policy || policy.mode === 'independent-human' ? 'The selected policy requires an actual human review.' : 'The selected review policy does not allow this reviewer kind.');

}
/** Execution provenance is created by the trusted fenced checkpoint, never by a caller-supplied reviewer ID. */
export function assertReviewEvidencePolicy(work: ReviewWork, artifact: ArtifactVersion, evidence: Evidence): void {
  invariant(sameReviewPolicy(work.reviewPolicy, evidence.reviewPolicy), 'STALE_ACCEPTANCE', 'Evidence was recorded under a different review policy.');
  assertReviewActor(work, artifact, evidence.createdBy);
  if (work.reviewPolicy?.mode === 'any-assigned-reviewer') invariant(evidence.reviewAssignment, 'ACCEPTANCE_REQUIRED', 'This policy requires an explicit reviewer assignment.');
  if (evidence.createdBy.kind === 'agent') {
    invariant(evidence.reviewAssignment && evidence.reviewExecution && evidence.reviewAssignment.id === evidence.reviewExecution.assignment.id && evidence.reviewAssignment.digest === evidence.reviewExecution.assignment.digest,
      'ACCEPTANCE_REQUIRED', 'Agent evidence requires its exact authorized review assignment and fenced execution receipt.');
    invariant(evidence.evaluatorVersion === 'agent-review@1', 'ACCEPTANCE_REQUIRED', 'Agent evidence must retain the actual agent review profile.');
  } else invariant(evidence.reviewExecution === undefined && evidence.evaluatorVersion === 'human-review@1', 'ACCEPTANCE_REQUIRED', 'An actual human review must retain human-review@1 and cannot claim an agent execution receipt.');
}
