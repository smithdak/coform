import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Check, ClipboardCopy, Eye } from 'lucide-react';
import type { Actor, ArtifactVersion, WorkItem } from '@coform/contracts';
import { allowedTransitions } from '@coform/domain';
import type { EngagementData } from './api';
import { errorMessage } from './api';
import { currentConditions, passingBusinessEvidence } from './Conditions';
import { ErrorNotice, Loading } from './components';
import { PrerequisiteObservations, PrerequisiteTaskLink, requiresPrerequisiteReview, useWorkReadiness } from './WorkPrerequisites';
import { ResolutionGuide } from './ResolutionGuide';
import type { WorkNextStep } from './work-next-step';
import './work-resolution.css';

export function WorkResolutionGuide({ work, data, actor, artifact, step, onOpen, onStart, onDependencies, onRead, onReviewCondition }: {
  work: WorkItem; data: EngagementData; actor: Actor; artifact: ArtifactVersion | undefined; step: WorkNextStep;
  onOpen: (step: WorkNextStep) => void; onStart: () => void; onDependencies: () => void;
  onRead: () => void; onReviewCondition: (id: string) => void;
}) {
  const closed = ['completed', 'cancelled'].includes(work.status);
  const conditions = currentConditions(work, data);
  const inspectPrerequisites = !closed && conditions.length > 0 && ['blocked', 'proposed', 'rework', 'ready'].includes(work.status) && requiresPrerequisiteReview(work);
  const readiness = useWorkReadiness(inspectPrerequisites ? work : undefined);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const taskUrl = typeof window === 'undefined' ? '' : (() => { const url = new URL(window.location.href); url.searchParams.set('engagement', work.scope.engagementId); url.searchParams.set('channel', ''); url.searchParams.set('view', 'board'); url.hash = new URLSearchParams({ work: work.id }).toString(); return url.toString(); })();
  const canStart = actor.kind === 'human' && allowedTransitions(work.status).includes('ready') && conditions.length > 0 && work.documentTask?.kind !== 'suggest-document';
  // Keep the refresh control in the same footer slot through loading, errors,
  // and newly ready outcomes. Replacing focused controls loses keyboard place.
  const prerequisiteFooter = (message: string) => <><p>{message}</p><button type="button" className="text-button" aria-disabled={readiness.isFetching} onClick={() => { if (!readiness.isFetching) void readiness.refetch(); }}>Check again</button></>;
  if (inspectPrerequisites && (readiness.error || !readiness.authorityReady || !readiness.data || readiness.isFetching)) return <ResolutionGuide title="Check what this task is waiting for" description="The latest prerequisite outcomes determine which step you can take next." tone="neutral" footer={prerequisiteFooter('This check does not start the task or record a decision.')}>
    {readiness.error ? <ErrorNotice message={errorMessage(readiness.error)} /> : <Loading text="Checking prerequisite outcomes…" />}
  </ResolutionGuide>;
  if (inspectPrerequisites && readiness.data && readiness.data.status !== 'ready') {
    const invalidPlan = readiness.data.status === 'invalid-plan';
    const waiting = readiness.data.prerequisites.filter(item => item.status !== 'accepted');
    return <ResolutionGuide title={invalidPlan ? 'Review the dependency plan' : `${waiting.length} prerequisite ${waiting.length === 1 ? 'task needs' : 'tasks need'} acceptance`} description={invalidPlan ? 'This task’s prerequisites need an accepted dependency plan. Review the proposed order and the outcomes this work relies on.' : 'Finish the acceptance steps on the tasks below, then return here to review a start.'} footer={prerequisiteFooter('Opening a task keeps your place in this workspace. Use Back to return; starting this task remains your choice.')}>
      {waiting.length ? <PrerequisiteObservations observations={waiting} data={data} renderWorkAction={predecessor => <PrerequisiteTaskLink work={predecessor} />} /> : null}
      {invalidPlan ? <div className="resolution-actions"><button type="button" className="button primary" onClick={onDependencies}>Review dependency plans<ArrowRight size={14} /></button></div> : null}
    </ResolutionGuide>;
  }
  const blocked = work.status === 'blocked' && conditions.length > 0;
  const failed = work.status === 'failed';
  const passing = passingBusinessEvidence(work, artifact, data);
  const remaining = conditions.filter(({ version }) => !passing.some(item => item.requirementVersion === version.id));
  const reviewers = artifact ? data.members.filter(member => member.kind === 'human' && member.id !== artifact.createdBy.id && member.id !== work.assignee.id && !(artifact.contributors ?? []).some(author => author.id === member.id)) : [];
  const waitingForReviewer = step.target === 'evidence' && !step.form && remaining.length > 0;
  function openContext(target: 'context' | 'settings') { onOpen({ title: step.title, detail: step.detail, label: step.label, target }); }
  async function copyTaskLink() {
    try { await navigator.clipboard.writeText(taskUrl); setCopied(true); setCopyFailed(false); }
    catch { setCopied(false); setCopyFailed(true); }
  }
  const primary = step.target === 'code' || step.target === 'documents' ? <Link className="button primary" to="/" search={{ engagement: data.engagement.id, channel: '', view: step.target === 'code' ? 'code' : 'documents' }} hash={step.target === 'code' ? `engineering=${encodeURIComponent(work.id)}` : ''}>{step.label}<ArrowRight size={14} /></Link>
    : <button type="button" className={`button ${step.attention ? 'primary' : 'secondary'}`} disabled={step.target === 'start' && !canStart} onClick={() => { if (step.target === 'start') { if (canStart) onStart(); } else onOpen(step); }}>{step.label}<ArrowRight size={14} /></button>;
  const footerText = blocked ? 'Nothing changes until you review and confirm an action.' : step.form === 'conditions' ? 'After selection, this guide updates to the next step for this task.' : waitingForReviewer ? 'Copying a link does not notify anyone or grant access. The reviewer must have access to this task.' : undefined;
  return <ResolutionGuide title={step.title} description={step.detail} tone={work.status === 'completed' ? 'success' : step.attention ? 'attention' : 'neutral'} footer={inspectPrerequisites ? prerequisiteFooter(footerText ?? 'Prerequisite outcomes are checked before you review a start.') : footerText}>
    {blocked || failed ? <>
      {blocked ? <p className="resolution-ready-note"><Check size={15} aria-hidden="true" />Conditions selected{inspectPrerequisites ? ' · prerequisite acceptances checked' : ''}</p> : null}
      <p className="resolution-question">{failed ? 'How would you like to continue?' : 'What would help move this forward?'}</p>
      <div className="resolution-paths">
        <button type="button" onClick={() => openContext('context')}><span><strong>Review what stopped</strong><span>Read execution notes and task history.</span></span><ArrowRight size={16} /></button>
        {canStart ? <button type="button" onClick={onStart}><span><strong>Review a restart</strong><span>Check prerequisites before making this task Ready.</span></span><ArrowRight size={16} /></button> : null}
        <button type="button" onClick={() => openContext('settings')}><span><strong>{failed ? 'Review rework options' : 'Adjust the task'}</strong><span>{failed ? 'Move to Rework when you are ready to revise the result.' : 'Review ownership or choose Rework if the result needs changes.'}</span></span><ArrowRight size={16} /></button>
      </div>
    </> : step.form === 'evidence' ? <>
      <div className="resolution-actions"><button type="button" className="button secondary" onClick={onRead}><Eye size={15} />Read before reviewing</button></div>
      <p className="resolution-question">Which condition will you review?</p>
      <div className="resolution-paths">{remaining.map(({ version }) => <button type="button" key={version.id} onClick={() => onReviewCondition(version.id)}><span><strong>{version.title}</strong><span>Record your observations for definition v{version.revision}.</span></span><ArrowRight size={16} /></button>)}</div>
    </> : <div className="resolution-actions">{primary}</div>}
    {waitingForReviewer ? <div className="resolution-reviewer"><p>{reviewers.length ? `People who may review: ${reviewers.map(member => member.name).join(', ')}.` : 'Ask your workspace administrator to arrange access for an independent human reviewer.'}</p><button type="button" className="text-button" onClick={() => { void copyTaskLink(); }}><ClipboardCopy size={14} />Copy task link</button><span role="status">{copied ? 'Task link copied.' : ''}</span>{copyFailed ? <label>Copy this task link<input readOnly value={taskUrl} onFocus={event => event.target.select()} /></label> : null}</div> : null}
  </ResolutionGuide>;
}
