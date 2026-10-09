import { type ArtifactVersion, type WorkItem } from '@coform/contracts';

export type WorkNextTarget = 'review' | 'conditions' | 'evidence' | 'decision' | 'context' | 'settings' | 'code' | 'documents' | 'start';
export interface WorkNextStep {
  title: string;
  detail: string;
  label: string;
  target: WorkNextTarget;
  form?: 'artifact' | 'conditions' | 'evidence' | 'decision';
  attention?: boolean;
}

export function nextWorkStep({ work, artifact, conditionCount, availableConditionCount, passingCount, canReview, canChooseConditions, canDecide, hasSuggestionOutput, reviewRestriction, latestExecutionSummary }: {
  work: WorkItem;
  artifact: Pick<ArtifactVersion, 'revision' | 'attributionComplete'> | undefined;
  conditionCount: number;
  availableConditionCount?: number;
  passingCount: number;
  canReview: boolean;
  canChooseConditions: boolean;
  canDecide: boolean;
  hasSuggestionOutput: boolean;
  reviewRestriction?: string | null;
  latestExecutionSummary?: string;
}): WorkNextStep {
  const recorded = latestExecutionSummary ? ` Latest recorded execution: ${latestExecutionSummary}` : '';
  if (work.status === 'completed') return { title: work.customerAcceptance === 'accepted' ? 'Customer acceptance is recorded' : 'This task is complete', detail: 'The deliverable and its recorded evidence remain available for reference.', label: 'View outcome', target: 'review' };
  if (work.status === 'cancelled') return { title: 'This task was cancelled', detail: 'Its history remains available. Cancellation does not record customer acceptance.', label: 'View task history', target: 'context' };
  if (work.status === 'failed') return { title: 'This task failed', detail: `Inspect the execution record before choosing a recovery.${recorded}`, label: 'View blockers', target: 'context', attention: true };
  if (!conditionCount && availableConditionCount === 0 && !work.businessBinding) return { title: 'Define what a successful result looks like', detail: 'This workspace has no accepted business conditions to select yet. Open a source document, write an observable condition, and review its definition. Then select it for this task.', label: 'Open source documents', target: 'documents', attention: true };
  if (!conditionCount) return {
    title: work.businessBinding ? 'The selected conditions need review' : 'Choose what must be verified',
    detail: work.businessBinding ? 'The exact accepted conditions are unavailable or no longer match this task. Review the set and source access.' : 'No accepted business conditions are selected. Choose them before starting work or reviewing a deliverable.',
    label: canChooseConditions ? 'Select conditions' : 'View conditions', target: 'conditions',
    ...(canChooseConditions ? { form: 'conditions' as const } : {}), attention: true,
  };
  if (work.status === 'blocked') return { title: 'Let’s get this task moving', detail: `This task is marked blocked. Review the recorded activity to understand what stopped it.${recorded}`, label: 'View blockers', target: 'context', attention: true };
  if (work.documentTask?.kind === 'review-deliverable') return work.status === 'proposed' ? { title: 'Start the assigned review when ready', detail: 'This budgeted task reviews the exact candidate and conditions under its assigned authority. It does not create another deliverable.', label: 'Review start', target: 'start', attention: true } : { title: work.status === 'verifying' ? 'Review observations recorded' : 'Assigned review execution', detail: 'Read the execution record and the original task for its evidence and acceptance outcome. A fresh review requires a new assignment.', label: 'View review activity', target: 'context' };
  if (work.documentTask?.kind === 'suggest-document' && work.status === 'rework') return { title: 'Select fresh text for another suggestion', detail: 'Open the source document, select its current saved text, and choose Ask agent. A new request records a fresh target.', label: 'View suggestion activity', target: 'context' };
  if (work.documentTask?.kind === 'suggest-document') return hasSuggestionOutput
    ? { title: 'A text suggestion is available', detail: 'Read the recorded proposal and its human decision. Applying it is separate from accepting a deliverable.', label: 'View recorded proposal', target: 'context' }
    : { title: 'The suggestion request is awaiting a result', detail: `Execution history records its progress or blocker.${recorded}`, label: 'View suggestion activity', target: 'context' };
  if (work.status === 'rework') return { title: 'A revised deliverable is needed', detail: 'Read the review notes, then publish a new version. Earlier evidence stays bound to the version it reviewed.', label: 'Add revised deliverable', target: 'review', form: 'artifact', attention: true };
  if (!artifact && work.artifactVersionId) return { title: 'The current deliverable is unavailable', detail: 'Restore authorized access to this exact version before reviewing it.', label: 'Inspect task context', target: 'context', attention: true };
  if (!artifact) {
    if (work.executionKind === 'engineering') return { title: 'An engineering candidate is needed', detail: 'Read candidate preparation and verification in Engineering & builds. No deliverable is attached yet.', label: 'Open engineering activity', target: 'code' };
    if (work.status === 'proposed') return { title: 'Review readiness before starting', detail: 'The conditions are selected. Review the prerequisites and what happens when this task becomes Ready.', label: 'Review start', target: 'start', attention: true };
    if (work.assignee.kind === 'agent') return { title: work.status === 'running' ? 'This task is marked in progress' : 'The agent has not submitted a deliverable', detail: `Execution history records actual progress and blockers. Assignment alone does not start an execution.${recorded}`, label: 'View execution activity', target: 'context' };
    return { title: 'The deliverable is ready to be prepared', detail: 'Publish the actual result so a reviewer can check the selected conditions.', label: 'Add deliverable', target: 'review', form: 'artifact', attention: true };
  }
  if (artifact.attributionComplete !== true && (!work.reviewPolicy || ['independent-human', 'independent-agent-or-human'].includes(work.reviewPolicy.mode))) return { title: 'This deliverable needs complete attribution', detail: 'Independent evidence cannot qualify for this version. Prepare a fully attributed candidate before review.', label: 'Inspect deliverable', target: 'review', attention: true };
  if (!['verifying', 'waiting-for-decision'].includes(work.status)) return { title: 'The task must enter review first', detail: `Customer decisions are unavailable while it is ${work.status.replaceAll('-', ' ')}. Review its status before continuing.`, label: 'Review task settings', target: 'settings', attention: true };
  const remaining = work.reviewPolicy?.mode === 'none' ? 0 : conditionCount - passingCount;
  if (remaining > 0) return canReview
    ? { title: `${remaining} ${remaining === 1 ? 'condition needs' : 'conditions need'} your review`, detail: `Read deliverable v${artifact.revision} against the selected definitions, then record what you observed.`, label: 'Record review evidence', target: 'evidence', form: 'evidence', attention: true }
    : { title: 'Waiting for an independent reviewer', detail: reviewRestriction ?? 'Assign an eligible reviewer under this task’s review policy to record the remaining evidence.', label: 'View review requirements', target: 'evidence' };
  return { title: 'A customer decision is needed', detail: work.reviewPolicy?.mode === 'none' ? 'The selected policy requires no additional review evidence. Record an explicit decision against the accepted conditions.' : 'The selected conditions have passing evidence. Record a decision, or let an explicitly assigned agent with decision authority complete its review.', label: canDecide ? 'Review customer decision' : 'View decision requirements', target: 'decision', ...(canDecide ? { form: 'decision' as const, attention: true } : {}) };
}
