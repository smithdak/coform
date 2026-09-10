import { samePrerequisiteBinding, type ArtifactVersion, type WorkItem } from '@coform/contracts';
import { invariant } from './errors.js';

/** Actual Current/Retained records are validated separately; candidate identity must also remain exact. */
export function assertCandidatePrerequisites(
  work: Partial<Pick<WorkItem, 'dependencyIds' | 'dependencyPlanBinding' | 'prerequisiteBinding'>>,
  artifact: Pick<ArtifactVersion, 'prerequisiteBinding'>,
): void {
  const planned = work.dependencyPlanBinding !== undefined || work.prerequisiteBinding !== undefined || (work.dependencyIds?.length ?? 0) > 0;
  invariant(!planned || work.dependencyPlanBinding !== undefined && work.prerequisiteBinding !== undefined,
    'DEPENDENCY_NOT_READY', 'Reviewed work requires its exact captured prerequisite acceptance binding');
  invariant(samePrerequisiteBinding(work.prerequisiteBinding, artifact.prerequisiteBinding),
    'STALE_ACCEPTANCE', 'The candidate was published under a different prerequisite selection');
}
