import { sameReviewPolicy, type AcceptedRequirementRecords, type ArtifactVersion, type Decision, type Evidence, type WorkItem } from '@coform/contracts';
import { assertScope, sameActor } from './authorization.js';
import { invariant } from './errors.js';
import { assertAcceptedRequirements, assertBusinessEvidence } from './requirements.js';
import { assertCandidatePrerequisites } from './prerequisite-references.js';
import { requiresIndependentReview } from './reviews.js';

export type AcceptanceWork = Pick<WorkItem, 'id' | 'scope' | 'revision' | 'assignee' | 'artifactVersionId' | 'businessBinding' | 'acceptanceRequirementVersions' | 'planRevision' | 'policyVersion'> &
  Partial<Pick<WorkItem, 'dependencyIds' | 'dependencyPlanBinding' | 'prerequisiteBinding' | 'documentProfile' | 'reviewPolicy'>>;

export interface AcceptanceInput {
  artifact: ArtifactVersion;
  evidence: readonly Evidence[];
  decision: Decision;
  /** Actual immutable accepted condition/source records, loaded under current authorization. */
  requirements?: readonly AcceptedRequirementRecords[];
  /** An accepted mandate may choose an alternative; independence is required by default. */
  requireIndependentVerification?: boolean;
  requireHumanDecision?: boolean;
  environment?: string;
}

function sameValues(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && [...leftSet].every((value) => rightSet.has(value));
}

export function assertAcceptance(work: AcceptanceWork, input: AcceptanceInput): void {
  const { artifact, evidence, decision } = input;
  assertScope(work.scope, artifact.scope);
  assertScope(work.scope, decision.scope);
  assertCandidatePrerequisites(work, artifact);
  invariant(artifact.durable === true, 'NOT_DURABLE', 'Acceptance requires a durably saved artifact');
  if (requiresIndependentReview(work.reviewPolicy) && input.requireIndependentVerification !== false) {
    invariant(
      artifact.attributionComplete === true,
      'INDEPENDENCE_REQUIRED', artifact.documentId === undefined ? 'Independent verification requires complete implementation authorship history' : 'Independent verification requires complete document authorship history',
    );
  }
  invariant(
    (artifact.workItemId === undefined || artifact.workItemId === work.id) &&
    (work.artifactVersionId === undefined || work.artifactVersionId === artifact.id),
    'STALE_ACCEPTANCE', 'The artifact is not the work item’s current candidate',
  );
  invariant(
    decision.workItemId === work.id && decision.workRevision === work.revision &&
    decision.artifactDigest === artifact.digest && (decision.artifactVersionId === undefined ? !work.reviewPolicy : decision.artifactVersionId === artifact.id) && decision.planRevision === work.planRevision &&
    decision.policyVersion === work.policyVersion &&
    sameValues(decision.requirementVersions, work.acceptanceRequirementVersions),
    'STALE_ACCEPTANCE', 'The decision does not match the current work, artifact, requirements, plan, or policy',
  );
  invariant(decision.outcome === 'accepted', 'ACCEPTANCE_REQUIRED', 'The current deliverable has not been accepted');
  invariant(sameReviewPolicy(work.reviewPolicy, decision.reviewPolicy), 'STALE_ACCEPTANCE', 'The acceptance decision must retain the exact reviewed policy.');
  if (decision.actor.kind === 'agent' && work.reviewPolicy && work.reviewPolicy.mode !== 'independent-human' && work.reviewPolicy.mode !== 'none') {
    invariant(decision.reviewAssignment && decision.reviewExecution && decision.reviewAssignment.id === decision.reviewExecution.assignment.id && decision.reviewAssignment.digest === decision.reviewExecution.assignment.digest,
      'ACCEPTANCE_REQUIRED', 'An agent decision requires an explicitly authorized review execution.');
  } else if (input.requireHumanDecision !== false) {
    invariant(decision.actor.kind === 'human', 'INDEPENDENCE_REQUIRED', 'A human acceptance decision is required');
  }
  invariant(work.acceptanceRequirementVersions.length > 0, 'ACCEPTANCE_REQUIRED', 'Work requires explicit acceptance conditions');
  if (work.reviewPolicy?.mode !== 'none') invariant(decision.evidenceIds.length > 0, 'ACCEPTANCE_REQUIRED', 'The decision must reference verification evidence');
  invariant(new Set(decision.evidenceIds).size === decision.evidenceIds.length, 'STALE_ACCEPTANCE', 'Evidence references must be unique');
  assertAcceptedRequirements(work, input.requirements ?? []);

  const selected = decision.evidenceIds.map((id) => {
    const item = evidence.find((candidate) => candidate.id === id);
    invariant(item, 'ACCEPTANCE_REQUIRED', `Evidence ${id} is unavailable`);
    assertScope(work.scope, item.scope);
    const requirement = input.requirements?.find((record) => record.version.id === item.requirementVersion);
    invariant(requirement, 'ACCEPTANCE_REQUIRED', 'Evidence requires its actual accepted business condition records');
    invariant(
      item.workItemId === work.id && item.artifactVersionId === artifact.id &&
      item.artifactDigest === artifact.digest &&
      work.acceptanceRequirementVersions.includes(item.requirementVersion) &&
      (input.environment === undefined || input.environment === item.environment),
      'STALE_ACCEPTANCE', 'Evidence must verify the current candidate and requirement in the required environment',
    );
    invariant(item.result === 'passed', 'ACCEPTANCE_REQUIRED', 'Failed or inconclusive evidence cannot establish acceptance');
    if (requiresIndependentReview(work.reviewPolicy) && input.requireIndependentVerification !== false) {
      invariant(
        !sameActor(item.createdBy, artifact.createdBy) && !sameActor(item.createdBy, work.assignee) &&
        !(artifact.contributors ?? []).some((contributor) => sameActor(contributor, item.createdBy)),
        'INDEPENDENCE_REQUIRED', 'An implementation author, contributor, or assignee cannot independently verify their own work',
      );
    }
    assertBusinessEvidence(work, artifact, requirement, item);
    if (decision.actor.kind === 'agent') invariant(sameActor(decision.actor, item.createdBy) && item.reviewExecution?.runId === decision.reviewExecution?.runId && item.reviewExecution?.resultDigest === decision.reviewExecution?.resultDigest,
      'STALE_ACCEPTANCE', 'An agent decision must use only the evidence from its own authorized review.');
    return item;
  });
  for (const version of work.reviewPolicy?.mode === 'none' ? [] : work.acceptanceRequirementVersions) {
    invariant(selected.some((item) => item.requirementVersion === version), 'ACCEPTANCE_REQUIRED', `Requirement ${version} lacks passing evidence`);
  }
}
