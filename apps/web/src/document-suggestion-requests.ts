import type { DocumentSuggestionDetail, WorkItem } from '@coform/contracts';
import type { EngagementData } from './api';
import { currentConditions } from './Conditions';

/** These are display preconditions. The locked API command remains authoritative. */
export function suggestionWorkIssue(work: WorkItem, data: EngagementData): string | undefined {
  if (work.executionKind === 'engineering') return 'Choose document work for a text suggestion.';
  if (work.assignee.kind !== 'agent') return 'Assign this document work to an agent.';
  if (['verifying', 'waiting-for-decision'].includes(work.status)) return 'Move this work to Rework before requesting a new suggestion.';
  if (!['proposed', 'ready', 'blocked', 'rework'].includes(work.status)) return work.status === 'running' ? 'An execution is already in progress.' : 'This work is closed to new suggestion requests.';
  if (data.runs.some((run) => run.workItemId === work.id && run.status === 'running')) return 'An earlier execution is still recorded as running. Wait for reconciliation or update the work explicitly.';
  if (!currentConditions(work, data).length) return 'Select current, accepted business conditions in the work details.';
  return undefined;
}

export function suggestionRequestState(detail: DocumentSuggestionDetail, now = Date.now()): { label: string; description: string; tone: string } {
  const { target, workItem, run } = detail;
  if (run) {
    // Do not attach an unrelated execution or its output to this request.
    if (run.workRevision !== target.workRevision || run.documentTask?.kind !== 'suggest-document' || run.documentTask.targetId !== target.id || run.documentTask.targetDigest !== target.digest) return { label: 'Record unavailable', description: 'The execution does not match this recorded request.', tone: 'blocked' };
    if (run.status === 'running') return Date.parse(run.leaseExpiresAt) <= now
      ? { label: 'Awaiting reconciliation', description: run.summary, tone: 'blocked' }
      : { label: 'Running', description: run.summary, tone: 'running' };
    if (run.status === 'blocked') return { label: 'Blocked', description: run.summary, tone: 'blocked' };
    if (run.status === 'cancelled') return { label: 'Cancelled', description: run.summary, tone: 'cancelled' };
    if (run.outputProposalId) return { label: 'Proposal recorded', description: 'Open the suggestion to review its current human decision. Recording a proposal does not edit the draft.', tone: 'verifying' };
    return { label: 'No proposal recorded', description: run.summary, tone: 'blocked' };
  }
  const task = workItem.documentTask;
  const current = task?.kind === 'suggest-document' && task.targetId === target.id && task.targetDigest === target.digest && workItem.revision === target.workRevision;
  return current && workItem.status === 'ready'
    ? { label: 'Awaiting admission', description: 'The request is saved. No execution has been recorded yet; execution permissions, capacity, and runtime readiness still apply.', tone: 'ready' }
    : { label: 'No execution recorded', description: 'The work has changed since this request was recorded. This earlier request is retained as history.', tone: 'cancelled' };
}
