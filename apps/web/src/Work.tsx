import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { allowedTransitions, requiresIndependentReview } from '@coform/domain';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check, ChevronRight, ClipboardCheck, Clock3, Code2, Eye, FileText, Filter, Flag, LayoutList, Columns3, GitBranch, Play, Plus, Search, ShieldCheck, X } from 'lucide-react';
import type { Actor, ArtifactVersion, ContextBundle, RequirementRef, WorkItem, WorkStatus } from '@coform/contracts';
import { DocumentProposalDetailSchema, DocumentProfileSchema, documentProfiles, disciplineMediaType, disciplineReviewValid, type DocumentProfile } from '@coform/contracts';
import { DisciplineReviewEditor, disciplineReview, type ReviewNotes, type DisciplineInput } from './Discipline';
import { api, errorMessage, type EngagementData, type ExecutionRun } from './api';
import { Avatar, dateTime, EmptyState, ErrorNotice, Modal, StatusBadge, statusLabels } from './components';
import { configuredEngineering, useEngineering } from './engineering-api';
import { acceptedConditions, ConditionSelector, ConditionText, currentConditions, passingBusinessEvidence, WorkConditions, type WorkConditionsHandle } from './Conditions';
import { PrerequisiteReview, prerequisiteCommand, requiresPrerequisiteReview, RetainedPrerequisite, usePrerequisiteReview, WorkPrerequisites, WorkStartReview } from './WorkPrerequisites';
import { focusProposalCard } from './proposal-navigation';
import { CreationIntent } from './creation-intent';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { filterBoardWork, workBoardGroups, type BoardStatusFilter } from './work-board';
import { nextWorkStep, type WorkNextStep } from './work-next-step';
import { ArtifactPreview } from './ArtifactPreview';
import { ArtifactComparison } from './ArtifactComparison';
import { ArtifactAuthoring, artifactAuthoringError } from './ArtifactAuthoring';
import { NativeWorkUpdates } from './NativeWorkUpdates';
import { WorkResolutionGuide } from './WorkResolutionGuide';
import { WorkDelegation } from './WorkDelegation';
import { useWorkReviews, currentReviewAssignment, reviewActorAllowed, WorkReviewAssignments } from './ReviewPolicy';
import './work-detail.css';
const ExecutionAllowance = lazy(() => import('./Budget').then((module) => ({ default: module.ExecutionAllowance })));

export function Board({ data, status, onStatusChange: setStatus, onSelectWork, onCreate, onOpenDependencyPlans }: { data: EngagementData; status: BoardStatusFilter; onStatusChange: (status: BoardStatusFilter) => void; onSelectWork: (work: WorkItem) => void; onCreate: () => void; onOpenDependencyPlans: () => void }) {
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('all');
  const [view, setView] = useState<'board' | 'list'>(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches ? 'list' : 'board');
  const work = filterBoardWork(data.workItems, { query, assignee: owner, status });
  const filtered = query.trim() !== '' || owner !== 'all' || status !== 'all';
  const clearFilters = () => { setQuery(''); setOwner('all'); setStatus('all'); };
  const workCard = (item: WorkItem) => {
    const assignee = data.members.find((member) => member.id === item.assignee.id);
    return <button className={`work-card${view === 'list' ? ' work-list-item' : ''}`} key={item.id} onClick={() => onSelectWork(item)}>
      <div className="work-card-top"><span className="work-reference">{item.id.startsWith('work-') ? `CF · ${item.id.replace('work-', '').slice(0, 8).toUpperCase()}` : item.id.slice(0, 12)}</span><ArrowUpRight size={14} aria-hidden="true" /></div>
      <div className="work-list-main"><h4>{item.title}</h4><p>{item.objective}</p></div>
      <StatusBadge status={item.status} />
      <div className="work-card-bottom work-list-meta">{assignee ? <span className="card-assignee"><Avatar actor={assignee} small /><span>{assignee.name}</span>{assignee.kind === 'agent' ? <span className="agent-label">Agent</span> : null}</span> : <span>Assignee unavailable</span>}<span className="card-dependencies" title={`${item.dependencyIds.length} dependencies`}>{item.dependencyIds.length > 0 ? <><GitBranch size={13} />{item.dependencyIds.length}</> : <span>v{item.revision}</span>}</span></div>
    </button>;
  };
  return <div className="board-view">
    <div className="surface-header"><p className="surface-summary">Assignments, progress, and review</p><div className="board-plan-actions"><button className="button secondary small" onClick={onOpenDependencyPlans}>Dependency plans</button><button className="button secondary small" onClick={onCreate}><Plus size={14} />Add task</button></div></div>
    <div className="board-toolbar">
      <label className="search-field"><Search size={15} aria-hidden="true" /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find tasks…" aria-label="Search tasks" /></label>
      <label className="owner-filter"><Filter size={14} aria-hidden="true" /><span className="sr-only">Filter by assignee</span><select value={owner} onChange={(event) => setOwner(event.target.value)}><option value="all">Everyone</option>{data.members.map((member) => <option key={member.id} value={member.id}>{member.name}{member.kind === 'agent' ? ' · Agent' : ''}</option>)}</select></label>
      <label className="board-status-filter"><span className="sr-only">Filter by status</span><select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="all">All statuses</option><option value="review">All tasks in review</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <div className="board-view-toggle" role="group" aria-label="Task layout"><button type="button" aria-pressed={view === 'board'} onClick={() => setView('board')}><Columns3 size={15} aria-hidden="true" />Board</button><button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}><LayoutList size={15} aria-hidden="true" />List</button></div>
      <span className="result-count" role="status">{work.length} {work.length === 1 ? 'task' : 'tasks'}</span>{filtered ? <button className="text-button" onClick={clearFilters}>Clear filters</button> : null}
    </div>
    {work.length === 0 ? <EmptyState title={filtered ? 'No tasks match' : 'No tasks yet'} description={filtered ? 'Try a different search, assignee, or status.' : 'Create a task with an outcome and an assignee.'} action={filtered ? <button className="button secondary" onClick={clearFilters}>Show all tasks</button> : <button className="button primary" onClick={onCreate}><Plus size={14} />Add task</button>} /> : view === 'list' ? <div className="work-list">{work.map(workCard)}</div> : <div className="kanban">{workBoardGroups.filter((column) => status === 'all' || column.statuses.some((value) => status === 'review' ? ['verifying', 'waiting-for-decision'].includes(value) : value === status)).map((column) => {
      const items = work.filter((item) => column.statuses.includes(item.status));
      return <section className={`kanban-column column-${column.className}`} key={column.name}><div className="column-heading"><span className="column-dot" /><h3>{column.name}</h3><span>{items.length}</span></div><div className="column-items">{items.map(workCard)}{items.length === 0 ? <div className="column-empty">{column.empty}</div> : null}</div></section>;
    })}</div>}
    <div className="board-caption"><ShieldCheck size={14} />Completion follows the task’s selected review policy and an explicit acceptance decision. Cancelled tasks remain separate.</div>
  </div>;
}

export interface WorkTemplate { id: string; title: string; objective: string; documentProfile?: DocumentProfile; assigneeId?: string }
interface WorkCreationProps { data: EngagementData; actorId: string; sourceMessage?: { id: string; revision: number; body: string }; initialTemplate?: WorkTemplate; onClose: () => void; onCreated: (work: WorkItem) => Promise<void> }
interface WorkCreationRecovery {
  draft: { title: string; objective: string; assigneeId: string; executionKind: 'document' | 'engineering'; documentProfile: DocumentProfile | ''; inputArtifactIds: string[]; requirements: RequirementRef[] };
  creation: { current: CreationIntent<{ workItem: WorkItem }> | null };
  selection: { current: CreationIntent<{ workItem: WorkItem }> | null };
  createdWork: WorkItem | null;
  needsConditions: boolean;
}
export function CreateWorkModal(props: WorkCreationProps) {
  return <CreateWorkForm key={JSON.stringify([props.actorId, props.data.engagement.id, props.sourceMessage?.id, props.sourceMessage?.revision, props.initialTemplate?.id])} {...props} />;
}
function CreateWorkForm({ data, actorId, sourceMessage, initialTemplate, onClose, onCreated }: WorkCreationProps) {
  const recoveryKey = { actorId, engagementId: data.engagement.id, form: initialTemplate ? `work:template:${initialTemplate.id}` : `work:${sourceMessage?.id ?? 'new'}:${sourceMessage?.revision ?? ''}` };
  const [recovery] = useState(() => creationRecovery<WorkCreationRecovery>(recoveryKey, () => ({ draft: { title: initialTemplate?.title ?? '', objective: initialTemplate?.objective ?? sourceMessage?.body ?? '', assigneeId: initialTemplate?.assigneeId ?? '', executionKind: 'document', documentProfile: initialTemplate?.documentProfile ?? '', inputArtifactIds: [], requirements: [] }, creation: { current: null }, selection: { current: null }, createdWork: null, needsConditions: false })));
  const [title, setTitle] = useState(recovery.draft.title);
  const [objective, setObjective] = useState(recovery.draft.objective);
  const [assigneeId, setAssigneeId] = useState(recovery.draft.assigneeId);
  const [executionKind, setExecutionKind] = useState<'document' | 'engineering'>(recovery.draft.executionKind);
  const [documentProfile, setDocumentProfile] = useState<DocumentProfile | ''>(recovery.draft.documentProfile ?? '');
  const engineering = useEngineering(data.engagement.id);
  const engineeringConfigured = !engineering.error && configuredEngineering(engineering.data);
  const validExecution = executionKind === 'document' || (engineeringConfigured && data.members.some((member) => member.id === assigneeId && member.kind === 'agent'));
  const [inputArtifactIds, setInputArtifactIds] = useState<string[]>(recovery.draft.inputArtifactIds);
  const [requirements, setRequirements] = useState<RequirementRef[]>(recovery.draft.requirements);
  const [createdWork, setCreatedWorkState] = useState<WorkItem | null>(recovery.createdWork ?? recovery.selection.current?.saved?.workItem ?? recovery.creation.current?.saved?.workItem ?? null);
  const [needsConditions, setNeedsConditionsState] = useState(recovery.needsConditions);
  const setCreatedWork = (value: WorkItem) => { recovery.createdWork = value; setCreatedWorkState(value); };
  const setNeedsConditions = (value: boolean) => { recovery.needsConditions = value; setNeedsConditionsState(value); };
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(recovery.creation.current?.uncertain || recovery.selection.current?.uncertain ? 'A previous save is unconfirmed. Retry the same request to resolve it.' : '');
  const creation = recovery.creation;
  const selection = recovery.selection;
  const formLocked = pending || Boolean(creation.current?.uncertain);
  const conditionsLocked = pending || Boolean(selection.current?.uncertain);
  function close() {
    if (pending) return;
    if ((creation.current?.uncertain || selection.current?.uncertain) && !window.confirm('This save is still unconfirmed. It may already be recorded. Close without resolving it?')) return;
    releaseCreationRecovery(recoveryKey, recovery);
    onClose();
  }
  async function openSaved(work: WorkItem) {
    setPending(true); setError('');
    try { await onCreated(work); releaseCreationRecovery(recoveryKey, recovery); }
    catch (cause) { setError(`Your work is saved. The workspace could not refresh: ${errorMessage(cause)}`); }
    finally { setPending(false); }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending || (!creation.current && !validExecution)) return;
    const intent = creation.current ?? new CreationIntent<{ workItem: WorkItem }>(`/api/engagements/${data.engagement.id}/work-items`, { title: title.trim(), objective: objective.trim(), executionKind, ...(documentProfile ? { documentProfile } : {}), ...(assigneeId ? { assigneeId } : {}), ...(inputArtifactIds.length ? { inputArtifactIds } : {}), ...(sourceMessage ? { sourceMessageId: sourceMessage.id, sourceMessageRevision: sourceMessage.revision } : {}) });
    creation.current = intent;
    recovery.draft = { title, objective, assigneeId, executionKind, documentProfile, inputArtifactIds: [...inputArtifactIds], requirements: [...requirements] };
    setPending(true); setError('');
    try {
      const result = await intent.execute();
      setCreatedWork(result.workItem); setNeedsConditions(requirements.length > 0);
      if (!requirements.length) {
        try { await onCreated(result.workItem); releaseCreationRecovery(recoveryKey, recovery); }
        catch (cause) { setError(`Your work is saved. The workspace could not refresh: ${errorMessage(cause)}`); }
      }
    } catch (cause) {
      if (!intent.uncertain) creation.current = null;
      setError(intent.uncertain ? `The save could not be confirmed. Retry save to check the same request. ${errorMessage(cause)}` : errorMessage(cause));
    } finally { setPending(false); }
  }
  async function selectCreatedConditions() {
    if (!createdWork || pending) return;
    const intent = selection.current ?? new CreationIntent<{ workItem: WorkItem }>(`/api/work-items/${createdWork.id}/requirements`, { expectedRevision: createdWork.revision, requirements });
    selection.current = intent;
    recovery.draft.requirements = [...requirements];
    setPending(true); setError('');
    try {
      const result = await intent.execute();
      setCreatedWork(result.workItem); setNeedsConditions(false);
      try { await onCreated(result.workItem); releaseCreationRecovery(recoveryKey, recovery); }
      catch (cause) { setError(`Your conditions are saved. The workspace could not refresh: ${errorMessage(cause)}`); }
    } catch (cause) {
      if (!intent.uncertain) selection.current = null;
      setError(intent.uncertain ? `Condition selection is unconfirmed. Retry selection to check the same request. ${errorMessage(cause)}` : errorMessage(cause));
    } finally { setPending(false); }
  }
  if (createdWork) return <Modal title="Task proposal created" description={`“${createdWork.title}” is saved.${needsConditions ? ' Confirm the accepted conditions it must satisfy.' : ' Open the saved task to continue.'}`} onClose={close}>
    {needsConditions ? <form className="stack-form" onSubmit={(event) => { event.preventDefault(); void selectCreatedConditions(); }}><ConditionSelector data={data} selected={requirements} onChange={setRequirements} disabled={conditionsLocked} /><p className="field-help">These accepted definitions are separate from the objective. Selecting them records the exact conditions for this work.</p>{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button className="button secondary" type="button" disabled={conditionsLocked} onClick={() => { void openSaved(createdWork); }}>Open proposed task</button><button className="button primary" disabled={pending || !requirements.length}>{pending ? 'Selecting…' : selection.current?.uncertain ? 'Retry selection' : 'Select conditions for task'}</button></div></form> : <div className="stack-form">{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button className="button secondary" disabled={pending} onClick={close}>Close</button><button className="button primary" disabled={pending} onClick={() => { void openSaved(createdWork); }}>{pending ? 'Opening…' : 'Open saved task'}<ArrowRight size={15} /></button></div></div>}
  </Modal>;
  return <Modal title="New task" description="Define an outcome, choose an assignee, and select the conditions for review." onClose={close}><form onSubmit={(event) => { void submit(event); }} className="stack-form">
    <label>Task title<input autoFocus required disabled={formLocked} maxLength={240} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Prepare the campaign brief" /></label>
    <label>Objective<textarea required disabled={formLocked} value={objective} onChange={(event) => setObjective(event.target.value)} rows={5} maxLength={20_000} placeholder="Describe the outcome and context the assignee needs." /></label>
    <p className="field-help">The objective guides the work. Accepted conditions below define what the selected reviewer must verify.</p>
    <label>Execution type<select value={executionKind} disabled={formLocked} onChange={(event) => { const next = event.target.value as 'document' | 'engineering'; setExecutionKind(next); if (next === 'engineering') setDocumentProfile(''); if (next === 'engineering' && !data.members.some((member) => member.id === assigneeId && member.kind === 'agent')) setAssigneeId(''); }}><option value="document">Document preparation</option><option value="engineering" disabled={!engineeringConfigured}>Engineering{engineeringConfigured ? ' · configured' : ' · not configured'}</option></select></label>
    <p className="field-help">{executionKind === 'engineering' ? 'Engineering starts explicitly from Engineering & builds, where you review the registered runtime and its execution allowance.' : 'An agent can prepare a document after its accepted conditions are selected and the work is made ready.'}{engineering.isPending ? ' Checking engineering configuration…' : engineering.error ? ' Engineering configuration is unavailable.' : ''}</p>
    {executionKind === 'document' ? <><label>Deliverable profile<select value={documentProfile} disabled={formLocked} onChange={event => setDocumentProfile(event.target.value === '' ? '' : DocumentProfileSchema.parse(event.target.value))}><option value="">General document</option>{DocumentProfileSchema.options.map(profile => <option key={profile} value={profile}>{documentProfiles[profile].label}</option>)}</select></label>{documentProfile ? <p className="field-help">{documentProfiles[documentProfile].purpose} Its versioned sections and independent review criteria stay fixed for this task.</p> : null}</> : null}
    <label>Assign to<select value={assigneeId} required={executionKind === 'engineering'} disabled={formLocked} onChange={(event) => setAssigneeId(event.target.value)}><option value="">{executionKind === 'engineering' ? 'Select an agent' : 'Assign to me'}</option>{data.members.filter((member) => executionKind === 'document' || member.kind === 'agent').map((member) => <option key={member.id} value={member.id}>{member.name}{member.kind === 'agent' ? ' · Agent' : ''}</option>)}</select></label>
    <SourceSelector data={data} selectedIds={inputArtifactIds} onChange={setInputArtifactIds} disabled={formLocked} />
    <ConditionSelector data={data} selected={requirements} onChange={setRequirements} disabled={formLocked} />
    <p className="field-help">Create the proposal, then confirm the selected conditions. Execution waits until accepted conditions are selected.</p>
    {sourceMessage ? <div className="info-notice"><GitBranch size={15} />Linked to source message revision {sourceMessage.revision}. Later message edits do not change this objective.</div> : null}
    <p className="field-help">Assigning an agent records ownership. It does not start execution.</p>
    {error ? <ErrorNotice message={error} /> : null}
    <div className="form-actions"><button type="button" className="button secondary" disabled={pending} onClick={close}>Cancel</button><button className="button primary" disabled={pending || (!creation.current && (!title.trim() || !objective.trim() || !validExecution))}>{pending ? 'Creating…' : creation.current?.uncertain ? 'Retry save' : 'Create task'}<ArrowRight size={15} /></button></div>
  </form></Modal>;
}

type Action = 'artifact' | 'evidence' | 'decision' | null;
interface WorkReviewDraft {
  action: Action; body: string; artifactMediaType: string; summary: string; environment: string;
  result: 'passed' | 'failed' | 'inconclusive'; reason: string;
  outcome: 'accepted' | 'rejected'; conditionVersion: string; disciplineChecks: ReviewNotes; reviewedRevision: number | null;
}
interface WorkReviewCommand {
  intent: CreationIntent<unknown>; method: string; notice: string;
  description: string; workRevision: number; error?: string;
}
interface WorkReviewRecovery { draft: WorkReviewDraft; command: WorkReviewCommand | null }
const emptyWorkReviewDraft = (): WorkReviewDraft => ({ action: null, body: '', artifactMediaType: 'text/plain', summary: '', environment: '', result: 'inconclusive', reason: '', outcome: 'accepted', conditionVersion: '', disciplineChecks: {}, reviewedRevision: null });

export function WorkDetail({ work, data, actor, onClose, refresh, onNotice, onOpenDependencyPlans, showObjective = false }: { work: WorkItem; data: EngagementData; actor: Actor; onClose: () => void; refresh: () => Promise<void>; onNotice: (message: string) => void; onOpenDependencyPlans: () => void; showObjective?: boolean }) {
  const reviewSection = useRef<HTMLDivElement>(null);
  const conditionsSection = useRef<HTMLFieldSetElement>(null);
  const evidenceSection = useRef<HTMLElement>(null);
  const decisionSection = useRef<HTMLElement>(null);
  const contextSection = useRef<HTMLDivElement>(null);
  const settingsSection = useRef<HTMLDivElement>(null);
  const guideSection = useRef<HTMLDivElement>(null);
  const focusGuideAfterSave = useRef(false);
  const sectionId = useId();
  const conditionsControl = useRef<WorkConditionsHandle>(null);
  const requestedFocus = useRef<HTMLElement | null>(null);
  function showSection(section: HTMLElement | null) {
    // Open ancestor disclosures before moving focus; navigation never performs a command.
    let ancestor = section?.parentElement;
    while (ancestor) {
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
      ancestor = ancestor.parentElement;
    }
    section?.scrollIntoView({ block: 'start' });
    section?.focus({ preventScroll: true });
  }
  const recoveryKey = { actorId: actor.id, engagementId: data.engagement.id, form: `work-review:${work.id}` };
  const [recovery] = useState(() => creationRecovery<WorkReviewRecovery>(recoveryKey, () => ({ draft: emptyWorkReviewDraft(), command: null })));
  const [draft, setDraft] = useState(recovery.draft);
  const { action, body, artifactMediaType, summary, environment, result, reason, outcome, conditionVersion, reviewedRevision } = draft;
  function updateDraft<K extends keyof WorkReviewDraft>(field: K, value: WorkReviewDraft[K]) {
    creationRecovery(recoveryKey, () => recovery);
    recovery.draft = { ...recovery.draft, [field]: value };
    setDraft(recovery.draft);
  }
  const setAction = (value: Action) => {
    if (value === 'artifact' && work.documentProfile && !recovery.draft.body) recovery.draft = { ...recovery.draft, artifactMediaType: disciplineMediaType };
    updateDraft('action', value);
  };
  function setArtifactDraft(value: { body: string; mediaType: string }) {
    creationRecovery(recoveryKey, () => recovery);
    recovery.draft = { ...recovery.draft, body: value.body, artifactMediaType: value.mediaType };
    setDraft(recovery.draft);
  }
  const setSummary = (value: string) => updateDraft('summary', value);
  const setEnvironment = (value: string) => updateDraft('environment', value);
  const setResult = (value: WorkReviewDraft['result']) => updateDraft('result', value);
  const setReason = (value: string) => updateDraft('reason', value);
  const setOutcome = (value: WorkReviewDraft['outcome']) => updateDraft('outcome', value);
  const setConditionVersion = (value: string) => updateDraft('conditionVersion', value);
  const setReviewedRevision = (value: number | null) => updateDraft('reviewedRevision', value);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(recovery.command?.error ?? '');
  const [startStatus, setStartStatus] = useState<'ready' | 'running' | null>(null);
  const prerequisiteReview = usePrerequisiteReview(action === 'artifact' ? work : undefined, data);
  const artifactError = action === 'artifact' ? artifactAuthoringError(body, artifactMediaType) : '';
  const disciplineChecks = draft.disciplineChecks ?? {};
  const reviewProfile = work.documentProfile ? disciplineReview(work.documentProfile, disciplineChecks) : undefined;
  const disciplineReviewReady = !work.documentProfile || disciplineReviewValid(work.documentProfile, result, reviewProfile);
  const profileSources = work.documentProfile ? disciplineSources(work, data) : [];
  // Human confirmation is intentionally never restored with a form draft.
  const [decisionConfirmed, setDecisionConfirmed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const commandLocked = pending || recovery.command !== null;
  const [previewArtifactId, setPreviewArtifactId] = useState<string | null>(null);
  const [compareVersions, setCompareVersions] = useState(false);
  const artifact = data.artifacts.find((item) => item.id === work.artifactVersionId);
  const evidence = data.evidence.filter((item) => item.workItemId === work.id && item.artifactVersionId === artifact?.id);
  const businessEvidence = evidence.filter((item) => item.purpose === 'business-acceptance');
  const supportingEvidence = evidence.filter((item) => item.purpose !== 'business-acceptance');
  const conditions = currentConditions(work, data);
  const selectedCondition = conditions.find(({ version }) => version.id === conditionVersion);
  const passing = passingBusinessEvidence(work, artifact, data);
  const passingConditionCount = conditions.filter(({ version }) => passing.some((item) => item.requirementVersion === version.id)).length;
  const reviewStale = reviewedRevision !== work.revision;
  const allConditionsPassed = conditions.length > 0 && (work.reviewPolicy?.mode === 'none' || passingConditionCount === conditions.length);
  const reviewAssignments = useWorkReviews(work, actor.id);
  const humanAssignment = !reviewAssignments.isFetching && !reviewAssignments.error ? currentReviewAssignment(work, reviewAssignments.data, actor.id)?.assignment : undefined;
  const assignee = data.members.find((member) => member.id === work.assignee.id);
  const owner = data.members.find((member) => member.id === work.accountableOwner.id);
  const transitions = allowedTransitions(work.status).filter((status) => status !== 'completed');
  const isClosed = work.status === 'completed' || work.status === 'cancelled';
  const decisionStatusAllowed = work.status === 'verifying' || work.status === 'waiting-for-decision';
  const attributionIncomplete = Boolean(artifact && artifact.attributionComplete !== true);
  const canReview = actor.kind === 'human' && conditions.length > 0 && artifact && reviewActorAllowed(work, artifact, actor) && (work.reviewPolicy?.mode !== 'any-assigned-reviewer' || humanAssignment !== undefined);
  const evidenceUnavailableReason = !artifact ? 'Publish a deliverable version before recording review evidence.'
    : actor.kind !== 'human' ? 'An agent records observations through its explicitly assigned review task.'
    : !conditions.length ? 'Select accepted business conditions before recording evidence.'
    : attributionIncomplete && requiresIndependentReview(work.reviewPolicy) ? 'This deliverable has incomplete author attribution. Prepare a fully attributed candidate before independent review.'
    : !reviewActorAllowed(work, artifact, actor) ? work.reviewPolicy?.mode === 'independent-agent-or-human' ? 'Choose an independent agent or person in Review policy & assignments below.' : 'This policy requires another person independent of the author, contributors and assignee. Select the current policy below to use agent review.'
    : work.reviewPolicy?.mode === 'any-assigned-reviewer' && !humanAssignment ? 'Assign yourself to this exact candidate before recording evidence.' : null;
  const hasSuggestionOutput = (data.runs ?? []).some((run) => run.workItemId === work.id && run.outputProposalId && run.documentTask?.kind === 'suggest-document' && work.documentTask?.kind === 'suggest-document' && run.documentTask.targetId === work.documentTask.targetId && run.documentTask.targetDigest === work.documentTask.targetDigest);
  const latestExecution = (data.runs ?? []).filter(run => run.workItemId === work.id).sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
  const nextStep = nextWorkStep({ work, artifact, conditionCount: conditions.length, availableConditionCount: acceptedConditions(data).length, passingCount: passingConditionCount, canReview: Boolean(canReview), canChooseConditions: actor.kind === 'human' && !isClosed && work.status !== 'failed', canDecide: actor.kind === 'human' && decisionStatusAllowed, hasSuggestionOutput, reviewRestriction: evidenceUnavailableReason, ...(latestExecution ? { latestExecutionSummary: latestExecution.summary } : {}) });
  function openNextSection(step: WorkNextStep) {
    if (commandLocked) return;
    if (step.form === 'conditions') { conditionsControl.current?.openSelection(); return; }
    const sections = { review: reviewSection, conditions: conditionsSection, evidence: evidenceSection, decision: decisionSection, context: contextSection, settings: settingsSection };
    if (step.target === 'code' || step.target === 'documents') return;
    if (step.target === 'start') { setStartStatus('ready'); return; }
    const section = sections[step.target].current;
    if (step.form && (step.form !== 'evidence' || canReview) && (step.form !== 'decision' || (actor.kind === 'human' && decisionStatusAllowed && conditions.length))) {
      setAction(step.form); setReviewedRevision(work.revision); setError('');
      if (step.form === 'evidence') setConditionVersion('');
      if (step.form === 'decision') setDecisionConfirmed(false);
      requestedFocus.current = section;
    }
    showSection(section);
  }
  useEffect(() => {
    if (focusGuideAfterSave.current && !commandLocked) {
      focusGuideAfterSave.current = false;
      const nextAction = guideSection.current?.querySelector<HTMLElement>('button:not(:disabled), a[href]') ?? guideSection.current;
      nextAction?.focus({ preventScroll: true });
      nextAction?.scrollIntoView({ block: 'nearest' });
    }
    const section = requestedFocus.current;
    if (!section) return;
    requestedFocus.current = null;
    const field = section.querySelector<HTMLElement>('form textarea, form select, form input');
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'nearest' });
  });


  async function resolveCommand(command: WorkReviewCommand) {
    if (pending) return;
    const focusOwner = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let ownsFocus = Boolean(focusOwner?.closest('.work-review-sequence form, .work-command-recovery'));
    // Disabling the submitted fieldset may blur its button to body. Retain that
    // handoff only until the person focuses or clicks somewhere else.
    const relinquishFocus = (event: Event) => {
      if (event.target instanceof HTMLElement && event.target !== document.body && event.target !== focusOwner && !focusOwner?.contains(event.target)) ownsFocus = false;
    };
    document.addEventListener('focusin', relinquishFocus);
    document.addEventListener('pointerdown', relinquishFocus);
    setPending(true); setError(''); delete command.error;
    try {
      if (command.intent.saved === undefined) {
        // CreationIntent owns the exact key/body; this adapter preserves PATCH.
        await command.intent.execute((path, options) => api(path, { ...options, method: command.method }));
      }
      if (!mounted.current) return;
      try {
        await refresh();
        if (!mounted.current) return;
        focusGuideAfterSave.current = ownsFocus && (document.activeElement === focusOwner || document.activeElement === document.body);
        recovery.command = null; recovery.draft = emptyWorkReviewDraft();
        releaseCreationRecovery(recoveryKey, recovery);
        if (mounted.current) { setDraft(recovery.draft); setDecisionConfirmed(false); onNotice(command.notice); }
      } catch (cause) {
        command.error = `Your change is saved. The workspace could not refresh: ${errorMessage(cause)}`;
        if (mounted.current) setError(command.error);
      }
    } catch (cause) {
      if (!command.intent.uncertain) recovery.command = null;
      command.error = command.intent.uncertain
        ? `The result is unconfirmed. Retry the same request to resolve it. ${errorMessage(cause)}`
        : errorMessage(cause);
      if (mounted.current) setError(command.error);
    } finally {
      document.removeEventListener('focusin', relinquishFocus);
      document.removeEventListener('pointerdown', relinquishFocus);
      if (mounted.current) setPending(false);
    }
  }

  async function mutate(path: string, method: string, requestBody: unknown, notice: string) {
    if (commandLocked) return;
    const description = path.endsWith('/evidence') ? 'Independent evidence'
      : path.endsWith('/decisions') ? 'Human acceptance decision'
      : path.endsWith('/artifacts') ? 'Deliverable version'
      : path.endsWith('/candidate') ? 'Candidate version selection'
      : typeof requestBody === 'object' && requestBody !== null && 'assigneeId' in requestBody ? 'Work handoff' : 'Work status change';
    const commandRevision = typeof requestBody === 'object' && requestBody !== null && 'expectedRevision' in requestBody && typeof requestBody.expectedRevision === 'number' ? requestBody.expectedRevision : reviewedRevision ?? work.revision;
    const command: WorkReviewCommand = { intent: new CreationIntent(path, requestBody), method, notice, description, workRevision: commandRevision };
    creationRecovery(recoveryKey, () => recovery); recovery.command = command;
    await resolveCommand(command);
  }

  return <div className="work-detail"><div className="panel-header"><span className="panel-title">Work details</span><button type="button" className="icon-button" aria-label="Close work details" onClick={onClose}><X size={17} /></button></div>{recovery.command ? <div className="work-command-recovery" id={`${sectionId}-command`} role="status"><strong>{recovery.command.intent.saved !== undefined ? 'Change saved' : pending ? 'Saving change…' : 'Result unconfirmed'}</strong><p>{recovery.command.description} · work revision {recovery.command.workRevision}. {recovery.command.intent.saved !== undefined ? 'Refresh the workspace to see the saved result.' : 'The original request is retained. Resolve it before starting another change.'}</p>{error || recovery.command.error ? <p className="work-command-error">{error || recovery.command.error}</p> : null}<button type="button" className="button secondary small" disabled={pending} onClick={() => { if (recovery.command) void resolveCommand(recovery.command); }}>{pending ? 'Checking…' : recovery.command.intent.saved !== undefined ? 'Refresh saved result' : 'Retry request'}</button></div> : error ? <ErrorNotice message={error} /> : null}<div className="detail-scroll"><div className="work-detail-title"><h2>{work.title}</h2><div className="work-detail-status"><StatusBadge status={work.status} /><span className="work-detail-assignee">{work.assignee.id === actor.id ? <>Assigned to <strong>you</strong></> : <>Assigned to <strong>{assignee?.name ?? 'an authorized member'}</strong></>}{work.assignee.kind === 'agent' ? ' · Agent' : null}</span></div></div>
      <div ref={guideSection} tabIndex={-1}>{!recovery.command ? <WorkResolutionGuide key={work.id} work={work} data={data} actor={actor} artifact={artifact} step={nextStep} onOpen={openNextSection} onStart={() => setStartStatus('ready')} onDependencies={onOpenDependencyPlans} onRead={() => { if (artifact) setPreviewArtifactId(artifact.id); }} onReviewCondition={id => { openNextSection({ title: '', detail: '', label: '', target: 'evidence', form: 'evidence' }); if (canReview) setConditionVersion(id); }} /> : null}</div>
      <details className="work-objective" open={showObjective}><summary>Objective</summary><p className="detail-objective">{work.objective}</p></details>
      <section className="work-progress" aria-label="Recorded task progress"><h3>Progress</h3><dl><div><dt>Conditions</dt><dd>{conditions.length ? `${conditions.length} selected` : work.businessBinding ? 'Selection needs review' : 'Not selected'}</dd></div><div><dt>Deliverable</dt><dd>{artifact ? `Version ${artifact.revision}` : work.artifactVersionId ? 'Unavailable in this view' : 'Not submitted'}</dd></div><div><dt>Independent review</dt><dd>{conditions.length ? `${passingConditionCount} of ${conditions.length} verified` : 'Needs selected conditions'}</dd></div><div><dt>Human decision</dt><dd>{work.customerAcceptance === 'accepted' ? 'Accepted' : work.customerAcceptance === 'rejected' ? 'Changes requested' : 'Pending'}</dd></div></dl></section>
    <WorkDelegation key={`${actor.id}:${work.id}`} work={work} data={data} actor={actor} refresh={refresh} />
      <NativeWorkUpdates updates={(data.harnessWorkUpdates ?? []).filter(update => update.workItemId === work.id)} members={data.members} />
      <div className="work-review-sequence" id={`${sectionId}-review`} ref={reviewSection} tabIndex={-1} role="region" aria-label="Deliverable review">
      <WorkReviewAssignments work={work} data={data} actor={actor} {...(artifact ? { artifact } : {})} refresh={refresh} locked={commandLocked} query={reviewAssignments} />
      {work.documentTask?.kind !== 'review-deliverable' ? <section className="detail-section"><div className="detail-section-heading"><h3><FileText size={14} />Deliverable</h3>{!isClosed ? <button className="text-button" disabled={commandLocked} onClick={() => { setAction(action === 'artifact' ? null : 'artifact'); setReviewedRevision(work.revision); setError(''); }}><Plus size={12} />{artifact ? 'New version' : 'Add'}</button> : null}</div>{artifact ? <div className="artifact-summary"><span className="artifact-file-icon"><FileText size={19} /></span><div><strong>Deliverable · v{artifact.revision}</strong><span>{dateTime(artifact.createdAt)}</span></div><button className="icon-button" title="Download deliverable" aria-label="Download deliverable" onClick={() => { void downloadArtifact(artifact.id, `${work.title}.txt`).catch((cause) => setError(errorMessage(cause))); }}><ArrowDownToLine size={15} /></button></div> : <p className="section-empty">Attach the actual output of this work so someone can review it.</p>}{artifact ? <button className="button secondary full-width artifact-read-button" onClick={() => setPreviewArtifactId(artifact.id)}><Eye size={13} />Read deliverable</button> : null}{data.artifacts.filter(version => version.workItemId === work.id).length > 1 ? <button type="button" className="button secondary full-width artifact-read-button" onClick={() => setCompareVersions(true)}>Compare versions</button> : null}{artifact ? <details className="work-artifact-identity"><summary>Exact deliverable identity</summary><dl><dt>Artifact</dt><dd>{artifact.id}</dd><dt>Digest</dt><dd>{artifact.digest}</dd></dl></details> : null}{action === 'artifact' ? <form className="inline-form" onSubmit={(event) => { event.preventDefault(); if (reviewStale || !prerequisiteReview.allowed || artifactError) return; void mutate(`/api/engagements/${data.engagement.id}/artifacts`, 'POST', { workItemId: work.id, expectedRevision: reviewedRevision, ...prerequisiteCommand(prerequisiteReview), title: work.title, body, mediaType: artifactMediaType }, 'Immutable deliverable version published.'); }}><fieldset className="work-command-fields" disabled={commandLocked}><ArtifactAuthoring body={body} mediaType={artifactMediaType} title={work.title} disabled={commandLocked} onChange={setArtifactDraft} {...(work.documentProfile ? { profile: work.documentProfile, sources: profileSources } : {})} /><p className="field-help">Publishing creates an immutable version. New versions need fresh evidence and acceptance.</p><PrerequisiteReview review={prerequisiteReview} work={work} data={data} disabled={pending || reviewStale} /><button className="button primary small" disabled={pending || reviewStale || !prerequisiteReview.allowed || !body.trim() || Boolean(artifactError)}>{pending ? 'Publishing…' : 'Publish version'}</button></fieldset></form> : null}</section> : null}
      <fieldset className="work-command-fields" ref={conditionsSection} tabIndex={-1} disabled={commandLocked}><WorkConditions work={work} data={data} actor={actor} refresh={refresh} onNotice={onNotice} selectionRef={conditionsControl} /></fieldset>
      <section className="detail-section" ref={evidenceSection} tabIndex={-1}><div className="detail-section-heading"><h3><ClipboardCheck size={14} />{requiresIndependentReview(work.reviewPolicy) ? 'Independent evidence' : 'Review evidence'}</h3>{artifact && !isClosed ? <button className="text-button" disabled={commandLocked || !canReview} aria-describedby={!canReview ? `${sectionId}-evidence-help` : undefined} title={evidenceUnavailableReason ?? 'Record business-condition evidence under the selected review policy'} onClick={() => { setAction(action === 'evidence' ? null : 'evidence'); setConditionVersion(''); setReviewedRevision(work.revision); setError(''); }}><Plus size={12} />Record</button> : null}</div>{!canReview && !isClosed ? <p id={`${sectionId}-evidence-help`} className={`field-help evidence-unavailable ${attributionIncomplete ? 'attribution-notice' : ''}`}>{evidenceUnavailableReason}</p> : null}{attributionIncomplete && isClosed ? <p className="field-help evidence-unavailable">This historical deliverable has incomplete author attribution. Its recorded history is retained.</p> : null}{businessEvidence.length ? businessEvidence.map((item) => <WorkEvidenceRecord key={item.id} item={item} data={data} />) : <p className="section-empty">No qualifying business-condition evidence has been recorded for this exact deliverable.</p>}{supportingEvidence.length ? <details className="supporting-evidence"><summary>Protected & historical evidence <span>{supportingEvidence.length}</span></summary><p className="field-help">These records remain available, but do not satisfy selected business conditions.</p>{supportingEvidence.map((item) => <WorkEvidenceRecord key={item.id} item={item} data={data} />)}</details> : null}{action === 'evidence' && artifact ? canReview ? <form className="inline-form" onSubmit={(event) => { event.preventDefault(); if (!selectedCondition || reviewStale || !disciplineReviewReady) return; void mutate(`/api/work-items/${work.id}/evidence`, 'POST', { artifactVersionId: artifact.id, requirementVersion: selectedCondition.version.id, environment: environment.trim(), evaluatorVersion: 'human-review@1', result, summary: summary.trim(), ...(humanAssignment ? { reviewAssignmentId: humanAssignment.id } : {}), ...(reviewProfile ? { disciplineReview: reviewProfile } : {}) }, 'Business-condition evidence recorded against this exact deliverable and review policy.'); }}><fieldset className="work-command-fields" disabled={commandLocked}><label>Business condition to review<select required value={conditionVersion} onChange={(event) => setConditionVersion(event.target.value)}><option value="">Select the exact condition</option>{conditions.map(({ version }) => <option value={version.id} key={version.id}>{version.title} · definition v{version.revision}</option>)}</select></label>{selectedCondition ? <ConditionText version={selectedCondition.version} data={data} /> : null}<p className="field-help">Reviewing deliverable v{artifact.revision} · <code>{artifact.digest}</code>. A protected check or preview alone is insufficient; record your own observations.</p><label>Review result<select value={result} onChange={(event) => setResult(event.target.value as typeof result)}><option value="inconclusive">Inconclusive</option><option value="passed">Passed</option><option value="failed">Failed</option></select></label>{work.documentProfile ? <DisciplineReviewEditor profile={work.documentProfile} value={disciplineChecks} disabled={commandLocked} onChange={value => updateDraft('disciplineChecks', value)} /> : null}<label>Environment / source<input required value={environment} onChange={(event) => setEnvironment(event.target.value)} placeholder="e.g. Preview URL or reviewed document" /></label><label>What did you verify?<textarea required rows={4} value={summary} onChange={(event) => setSummary(event.target.value)} placeholder="Describe what you observed for this exact condition and any limitations." /></label><button className="button primary small" disabled={pending || reviewStale || !selectedCondition || !disciplineReviewReady || !summary.trim() || !environment.trim()}>{pending ? 'Recording…' : 'Record evidence'}</button></fieldset></form> : <div className="info-notice"><ShieldCheck size={15} />Select accepted conditions and assign a reviewer permitted by the task’s review policy.</div> : null}</section>
      {!isClosed && artifact ? <section className="detail-section" ref={decisionSection} tabIndex={-1}><h3><ShieldCheck size={14} />Acceptance decision</h3><p className="field-help">{work.reviewPolicy?.mode === 'none' ? 'This task does not require additional review evidence. You must still explicitly decide against its selected conditions.' : conditions.length ? `${passingConditionCount} of ${conditions.length} selected conditions have qualifying passing evidence for this deliverable.` : 'Select explicitly accepted business conditions before making a new deliverable decision.'} Integration and staging do not complete this step.</p>{!decisionStatusAllowed ? <div className="work-state-notice"><p>Acceptance decisions are unavailable while work is {statusLabels[work.status].toLowerCase()}. It must be in verification or waiting for a decision before you can review acceptance.</p><button type="button" className="text-button" onClick={() => showSection(settingsSection.current)}>Review work status<ArrowRight size={13} /></button></div> : null}{action === 'decision' ? <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void mutate(`/api/work-items/${work.id}/decisions`, 'POST', { expectedRevision: work.revision, artifactVersionId: artifact.id, evidenceIds: passing.map((item) => item.id), outcome, reason: reason.trim() }, outcome === 'accepted' ? 'Deliverable accepted and work completed.' : 'Decision recorded. Work needs revision.'); }}><fieldset className="work-command-fields" disabled={commandLocked}><label>Decision<select value={outcome} onChange={(event) => { setOutcome(event.target.value as typeof outcome); setDecisionConfirmed(false); }}><option value="accepted">Accept this version</option><option value="rejected">Request changes</option></select></label><label>Reason<textarea required rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Explain the decision against the selected business conditions." /></label><p className="field-help">Work revision {work.revision}, deliverable v{artifact.revision} · <code>{artifact.digest}</code>. This decision uses the selected condition definitions and qualifying evidence above.</p><label className="release-confirmation"><input type="checkbox" checked={decisionConfirmed} onChange={(event) => setDecisionConfirmed(event.target.checked)} /><span>I {outcome === 'accepted' ? 'accept this exact deliverable against all selected business conditions' : 'request changes to this exact deliverable'}.</span></label><button className="button primary small" disabled={pending || reviewStale || actor.kind !== 'human' || !conditions.length || !decisionConfirmed || !reason.trim() || !['verifying', 'waiting-for-decision'].includes(work.status) || (outcome === 'accepted' && !allConditionsPassed)}>{pending ? 'Recording…' : 'Record decision'}</button></fieldset></form> : <button className="button secondary full-width" disabled={commandLocked || !decisionStatusAllowed || actor.kind !== 'human' || !conditions.length} onClick={() => { setAction('decision'); setReviewedRevision(work.revision); setDecisionConfirmed(false); setError(''); }}>Review & decide<ArrowRight size={14} /></button>}</section> : null}
      {action && reviewStale ? <div className="work-state-notice" role="status"><p>This work changed while you were reviewing it. Your notes are retained; inspect the current deliverable and conditions before continuing.</p>{!commandLocked ? <button type="button" className="button secondary small" onClick={() => { setReviewedRevision(work.revision); setConditionVersion(''); setDecisionConfirmed(false); updateDraft('disciplineChecks', Object.fromEntries(Object.entries(disciplineChecks).map(([id, check]) => [id, { ...check, result: 'inconclusive' as const }]))); prerequisiteReview.confirm(false); }}>Review current version</button> : null}</div> : null}</div><details className="work-detail-disclosure work-secondary-section"><summary>Context & activity</summary><div className="work-detail-context" id={`${sectionId}-context`} ref={contextSection} tabIndex={-1} role="region" aria-label="Work context and activity">
      {work.documentTask?.kind === 'suggest-document' ? <p className="field-help">To request another suggestion, select the current saved text in its document and choose Ask agent. Work awaiting review first needs an explicit move to Rework.</p> : null}
      <ExecutionHistory work={work} data={data} />
      <WorkPrerequisites work={work} data={data} onPropose={onOpenDependencyPlans} />
      <details className="work-detail-disclosure"><summary>Selected inputs <span>{work.inputArtifactIds?.length ?? 0}</span></summary><SelectedSources work={work} data={data} onPreview={setPreviewArtifactId} /></details>
      <details className="work-detail-disclosure"><summary>Execution allowance</summary><Suspense fallback={<p className="budget-loading" role="status">Loading execution allowance…</p>}><ExecutionAllowance engagementId={data.engagement.id} compact /></Suspense></details></div></details><details className="work-detail-disclosure work-secondary-section"><summary>Task settings</summary><div className="work-detail-settings" id={`${sectionId}-settings`} ref={settingsSection} tabIndex={-1} role="region" aria-label="Work settings"><div className="detail-properties"><label><span>Status</span><select disabled={commandLocked || transitions.length === 0} value={work.status} onChange={(event) => { const status = event.target.value; if ((status === 'ready' || status === 'running') && requiresPrerequisiteReview(work)) setStartStatus(status); else void mutate(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status }, 'Work status updated.'); }}><option value={work.status}>{statusLabels[work.status]}</option>{transitions.map((status) => <option key={status} value={status} disabled={status === 'ready' && (!conditions.length || work.documentTask?.kind === 'suggest-document')}>{statusLabels[status]}{status === 'ready' && work.documentTask?.kind === 'suggest-document' ? ' · request a fresh selection' : status === 'ready' && !conditions.length ? ' · select conditions first' : ''}</option>)}</select></label><label><span>Assignee</span><select value={work.assignee.id} disabled={commandLocked || isClosed || work.documentTask?.kind === 'review-deliverable'} onChange={(event) => { void mutate(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, assigneeId: event.target.value }, 'Work handed off. Previous execution authority is fenced.'); }}>{data.members.map((member) => <option key={member.id} value={member.id}>{member.name}{member.kind === 'agent' ? ' · Agent' : ''}</option>)}</select></label><div><span>Accountable</span><strong>{owner?.name ?? work.accountableOwner.id}</strong></div><div><span>Revision</span><strong>{work.revision} <span className="muted">· {work.policyVersion}</span></strong></div><div><span>Execution type</span><strong>{work.executionKind === 'engineering' ? 'Engineering' : work.documentTask?.kind === 'review-deliverable' ? 'Assigned deliverable review' : work.documentTask?.kind === 'suggest-document' ? 'Document suggestion' : work.documentProfile ? documentProfiles[work.documentProfile].label : 'Document preparation'}</strong></div><div><span>Acceptance</span><strong className={work.customerAcceptance === 'accepted' ? 'text-green' : ''}>{work.customerAcceptance}</strong></div></div>{assignee?.kind === 'agent' ? <div className="info-notice"><ShieldCheck size={16} /><span>Assigned to {assignee.name}. Agent execution requires a configured runtime and an execution grant.</span></div> : null}<p className="detail-timestamp">Updated {dateTime(work.updatedAt)}</p></div></details>
    </div>{startStatus ? <WorkStartReview key={`${work.id}:${startStatus}`} work={work} data={data} status={startStatus} onClose={() => setStartStatus(null)} refresh={refresh} onRecorded={() => { setStartStatus(null); onNotice('Work status updated. The next step reflects its current state.'); }} /> : null}{compareVersions ? <ArtifactComparison key={work.id} work={work} data={data} actor={actor} locked={commandLocked} onClose={() => setCompareVersions(false)} onSelect={selection => { setCompareVersions(false); void mutate(`/api/work-items/${work.id}/candidate`, 'POST', selection, 'Exact deliverable version selected. Review its evidence and record a new acceptance decision.'); }} /> : null}{previewArtifactId ? <ArtifactPreview artifactId={previewArtifactId} data={data} onClose={() => setPreviewArtifactId(null)} onDownload={downloadArtifact} /> : null}</div>;
}

function WorkEvidenceRecord({ item, data }: { item: EngagementData['evidence'][number]; data: EngagementData }) {
  return <div className="evidence-card"><span className="evidence-purpose">{item.purpose === 'business-acceptance' ? 'Business condition review' : item.purpose === 'protected-delivery' ? 'Protected delivery check · separate from business acceptance' : 'Historical evidence · unclassified'}</span><span className={`evidence-result result-${item.result}`}>{item.result === 'passed' ? <Check size={12} /> : <Flag size={12} />}{item.result}</span><strong className="evidence-condition">{data.requirementVersions?.find((version) => version.id === item.requirementVersion)?.title ?? item.requirementVersion}</strong><p>{item.summary}</p><span>{data.members.find((member) => member.id === item.createdBy.id)?.name ?? item.createdBy.id} · {item.environment}</span>{item.disciplineReview ? <details><summary>{documentProfiles[item.disciplineReview.profile].label} review findings</summary>{item.disciplineReview.checks.map(check => <div key={check.id}><strong>{documentProfiles[item.disciplineReview!.profile].checks.find(definition => definition.id === check.id)?.label ?? check.id} · {check.result}</strong><p>{check.notes}</p></div>)}</details> : null}{item.purpose !== 'business-acceptance' ? <p className="field-help">This record cannot satisfy a selected business condition.</p> : null}</div>;
}

function disciplineSources(work: WorkItem, data: EngagementData): DisciplineInput[] {
  const ids = new Set(work.inputArtifactIds ?? []);
  for (const selected of work.businessBinding?.requirements ?? []) {
    ids.add(selected.artifactVersionId);
    const version = data.requirementVersions?.find(item => item.id === selected.versionId);
    if (version) ids.add(version.source.artifactVersionId);
  }
  return data.artifacts.filter(artifact => ids.has(artifact.id)).map(artifact => ({ kind: 'artifact', id: artifact.id, revision: artifact.sourceRevision, digest: artifact.digest, label: artifactLabel(artifact, data) }));
}

interface AcceptedSource {
  artifact: ArtifactVersion;
  title: string;
  label: string;
  historical: boolean;
}

export function availableSources(data: EngagementData): AcceptedSource[] {
  return data.artifacts.flatMap((artifact): AcceptedSource[] => {
    if (artifact.sourceImportId) return [{ artifact, title: artifact.sourceLabel ?? 'Imported GitHub reference', label: 'External reference · current source access required', historical: false }];
    if (artifact.documentId && !artifact.workItemId) {
      const document = data.documents.find((item) => item.id === artifact.documentId);
      if (!document?.acceptedArtifactId) return [];
      return [{ artifact, title: document.title, label: `Accepted document · revision ${artifact.sourceRevision}`, historical: document.acceptedArtifactId !== artifact.id }];
    }
    const work = data.workItems.find((item) => item.id === artifact.workItemId && item.artifactVersionId === artifact.id && item.customerAcceptance === 'accepted' && item.status === 'completed');
    return work ? [{ artifact, title: work.title, label: `Accepted deliverable · version ${artifact.revision}`, historical: false }] : [];
  }).sort((left, right) => left.title.localeCompare(right.title) || right.artifact.sourceRevision - left.artifact.sourceRevision);
}

function artifactLabel(artifact: ArtifactVersion, data: EngagementData): string {
  if (artifact.sourceImportId) return artifact.sourceLabel ?? 'Imported GitHub reference';
  const condition = data.requirementVersions?.find((version) => version.artifactVersionId === artifact.id);
  if (condition) return `${condition.title} · condition definition v${condition.revision}`;
  if (artifact.documentId && !artifact.workItemId) return data.documents.find((document) => document.id === artifact.documentId)?.title ?? 'Shared document';
  return data.workItems.find((work) => work.id === artifact.workItemId)?.title ?? 'Deliverable';
}

function SourceSelector({ data, selectedIds, onChange, disabled }: { data: EngagementData; selectedIds: string[]; onChange: (ids: string[]) => void; disabled: boolean }) {
  const [query, setQuery] = useState('');
  const sources = availableSources(data);
  const visible = sources.filter((source) => `${source.title} ${source.label}`.toLowerCase().includes(query.toLowerCase()));
  return <fieldset className="source-selector" disabled={disabled}>
    <legend>Inputs <span>{selectedIds.length} / 12 selected</span></legend>
    <p className="field-help">Choose accepted documents, accepted deliverables, or imported references. Each version stays fixed. Importing a reference does not accept its claims or business conditions.</p>
    {sources.length ? <>
      {sources.length > 5 ? <label className="source-search"><Search size={14} /><input aria-label="Find inputs" placeholder="Find a document, deliverable, or imported reference…" value={query} onChange={(event) => setQuery(event.target.value)} /></label> : null}
      <div className="source-options">{visible.map((source) => {
        const selected = selectedIds.includes(source.artifact.id);
        return <label className={`source-option ${selected ? 'source-option-selected' : ''}`} key={source.artifact.id}>
          <input type="checkbox" checked={selected} disabled={disabled || (!selected && selectedIds.length >= 12)} onChange={() => onChange(selected ? selectedIds.filter((id) => id !== source.artifact.id) : [...selectedIds, source.artifact.id])} />
          <span><strong>{source.title}</strong><span>{source.label}{source.historical ? ' · Earlier accepted version' : ''}</span></span>
        </label>;
      })}{visible.length === 0 ? <p className="section-empty">No inputs match your search.</p> : null}</div>
      <p className="field-help">These selected versions are additional execution inputs. The objective, linked source message, and selected business conditions with their accepted sources are included separately.</p>
    </> : <p className="source-empty">No inputs yet. Accept a document or deliverable, or import a GitHub reference in Settings → Sources.</p>}
  </fieldset>;
}

function SelectedSources({ work, data, onPreview }: { work: WorkItem; data: EngagementData; onPreview: (id: string) => void }) {
  const ids = work.inputArtifactIds ?? [];
  return <section className="detail-section selected-sources"><div className="detail-section-heading"><h3><GitBranch size={14} />Selected inputs</h3><span className="detail-count">{ids.length}</span></div>
    {ids.length ? <><p className="field-help">This work pins these immutable input versions. Selected business conditions and their accepted sources are included separately.</p><div className="selected-source-list">{ids.map((id) => {
      const artifact = data.artifacts.find((item) => item.id === id);
      return artifact ? <button type="button" className="selected-source" key={id} onClick={() => onPreview(id)}>
        <FileText size={15} /><span><strong>{artifactLabel(artifact, data)}</strong><span>{artifact.sourceImportId ? 'External reference · source access required' : `${artifact.documentId && !artifact.workItemId ? 'Document revision' : 'Deliverable version'} ${artifact.documentId && !artifact.workItemId ? artifact.sourceRevision : artifact.revision}`}</span><code title={artifact.digest}>{artifact.digest.slice(0, 18)}…</code></span><Eye size={13} />
      </button> : <p key={id} className="section-empty">A selected source is no longer available in this view.</p>;
    })}</div></> : <p className="section-empty">No additional input versions were selected.</p>}
    {work.origin ? <div className="source-origin"><GitBranch size={12} /><span>Linked conversation · message revision {work.origin.messageRevision}</span></div> : null}
  </section>;
}

function ExecutionHistory({ work, data }: { work: WorkItem; data: EngagementData }) {
  if (work.executionKind === 'engineering') return <section className="detail-section execution-history"><h3><Code2 size={14} />Engineering execution</h3><p className="section-empty">Requests, checkpoints, and candidate records appear in Engineering & builds. Creating or assigning this work does not start execution.</p><Link className="text-button" to="/" search={{ engagement: work.scope.engagementId, channel: '', view: 'code' }} hash={`engineering=${encodeURIComponent(work.id)}`}>Open Engineering & builds<ArrowUpRight size={13} /></Link></section>;
  const runs = (data.runs ?? []).filter((run) => run.workItemId === work.id).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return <section className="detail-section execution-history"><div className="detail-section-heading"><h3><Play size={13} />Executions</h3><span className="detail-count">{runs.length}</span></div>
    {runs.length ? runs.map((run) => <ExecutionCard key={run.id} run={run} data={data} />) : <p className="section-empty">No execution has been recorded for this work.</p>}
  </section>;
}

function ExecutionCard({ run, data }: { run: ExecutionRun; data: EngagementData }) {
  const [showContext, setShowContext] = useState(false);
  const member = data.members.find((actor) => actor.id === run.actor.id);
  const expired = run.status === 'running' && new Date(run.leaseExpiresAt).getTime() < Date.now();
  const document = data.documents.find((item) => item.id === run.outputDocumentId || item.runId === run.id);
  return <article className="execution-card" aria-label={`Execution by ${member?.name ?? 'agent'}`}>
    <div className="execution-card-header"><span>{member?.name ?? 'Agent'} <span className="agent-label">Agent</span></span>{expired ? <span className="status-badge status-blocked"><Clock3 size={10} />Awaiting reconciliation</span> : <StatusBadge status={run.status} />}</div>
    <p className="execution-summary">{run.summary}</p>
    {run.documentTask?.kind === 'suggest-document' ? <p className="field-help">Document suggestion · a human separately applies or rejects the proposed text.</p> : null}
    {expired ? <p className="field-help">The recorded lease expired. Execution status is awaiting reconciliation.</p> : null}

    {document ? <Link className="execution-output" to="/" search={{ engagement: run.scope.engagementId, channel: '', view: 'documents' }} hash={`document=${encodeURIComponent(document.id)}`}><FileText size={15} /><span><strong>{document.title}</strong><span>Open the attributed draft · v{document.revision}</span></span><ArrowUpRight size={13} /></Link> : null}
    {run.outputProposalId ? <ExecutionProposalLink proposalId={run.outputProposalId} engagementId={run.scope.engagementId} runId={run.id} /> : null}
    <details className="execution-record-details"><summary>Runtime & usage details</summary><dl className="execution-metadata"><div><dt>Work revision</dt><dd>{run.workRevision}</dd></div><div><dt>Runtime</dt><dd>{run.runtime ?? 'Not reported'}</dd></div><div><dt>Input tokens</dt><dd>{run.usage?.inputTokens?.toLocaleString() ?? 'Not reported'}</dd></div><div><dt>Output tokens</dt><dd>{run.usage?.outputTokens?.toLocaleString() ?? 'Not reported'}</dd></div><div><dt>Model cost</dt><dd>{run.usage?.costMinor == null ? 'Unknown' : `${run.usage.costMinor.toLocaleString()} minor units · currency not recorded`}</dd></div></dl></details>
    {run.contextBundleId ? <><button type="button" className="text-button execution-context-button" aria-expanded={showContext} onClick={() => setShowContext(!showContext)}><GitBranch size={12} />{showContext ? 'Hide captured context' : 'View captured context'}<ChevronRight size={12} className={showContext ? 'context-chevron-open' : ''} /></button>{showContext ? <RunContext run={run} data={data} /> : null}</> : <p className="field-help">This execution has no recorded context bundle.</p>}
    <RetainedPrerequisite binding={run.prerequisiteBinding} data={data} />
    <time dateTime={run.updatedAt} className="execution-timestamp">Updated {dateTime(run.updatedAt)}</time>
  </article>;
}

function ExecutionProposalLink({ proposalId, engagementId, runId }: { proposalId: string; engagementId: string; runId: string }) {
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function open() {
    if (pending) return;
    setPending(true); setError('');
    try {
      const { proposal } = DocumentProposalDetailSchema.parse(await api<unknown>(`/api/document-proposals/${proposalId}`));
      if (proposal.id !== proposalId || proposal.scope.engagementId !== engagementId || proposal.sourceBinding.execution?.runId !== runId) throw new Error('The proposal does not belong to this execution.');
      if (mounted.current) {
        await navigate({ to: '/', search: { engagement: engagementId, channel: '', view: 'documents' }, hash: `document=${encodeURIComponent(proposal.documentId)}&proposal=${encodeURIComponent(proposal.id)}` });
        if (mounted.current) focusProposalCard(proposal.id);
      }
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { if (mounted.current) setPending(false); }
  }
  return <><button type="button" className="execution-output execution-proposal-link" disabled={pending} onClick={() => { void open(); }}><FileText size={15} /><span><strong>{pending ? 'Checking proposal access…' : 'Open recorded proposal'}</strong><span>Read its attributed text and human decision</span></span><ArrowUpRight size={13} /></button>{error ? <ErrorNotice message={error} /> : null}</>;
}

function RunContext({ run, data }: { run: ExecutionRun; data: EngagementData }) {
  const query = useQuery({ queryKey: ['run-context', run.id], queryFn: () => api<{ bundle: ContextBundle }>(`/api/runs/${run.id}/context`), staleTime: Infinity });
  if (query.isPending) return <p className="field-help" role="status">Loading the captured context…</p>;
  if (query.error) return <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} />;
  const bundle = query.data.bundle;
  return <CapturedContext bundle={bundle} data={data} />;
}

export function CapturedContext({ bundle, data }: { bundle: ContextBundle; data: EngagementData }) {
  return <div className="run-context"><strong>Immutable execution context</strong><p>Captured {dateTime(bundle.createdAt)} for work revision {bundle.workRevision}.</p><code title={bundle.digest}>{bundle.digest.slice(0, 22)}…</code><details><summary>Accepted objective</summary><p className="context-objective">{bundle.objective}</p></details><h4>{bundle.sources.length} captured {bundle.sources.length === 1 ? 'source' : 'sources'}</h4>{bundle.sources.map((source) => {
    const artifact = source.kind === 'artifact' ? data.artifacts.find((item) => item.id === source.id) : undefined;
    return <div className="context-source" key={`${source.kind}:${source.id}:${source.revision}`}><span>{source.kind === 'message' ? 'Source message' : artifact ? artifactLabel(artifact, data) : 'Selected artifact'}</span><span>Revision {source.revision}</span><code title={source.digest}>{source.digest.slice(0, 18)}…</code><details><summary>Read captured source</summary><pre className="captured-source-body">{source.body}</pre></details></div>;
  })}{bundle.omissions.length ? <div className="context-omissions"><strong>{bundle.omissions.length} {bundle.omissions.length === 1 ? 'source was' : 'sources were'} omitted</strong><p>The context character limit was reached. Omitted source content was not supplied to this execution.</p>{bundle.omissions.map((source) => <span key={`${source.kind}:${source.id}:${source.revision}`}>{source.kind === 'message' ? 'Message' : 'Artifact'} {source.id.slice(0, 12)} · revision {source.revision}</span>)}</div> : null}</div>;
}

export async function downloadArtifact(id: string, name: string) {
  const { artifact } = await api<{ artifact: ArtifactVersion }>(`/api/artifacts/${id}`);
  const url = URL.createObjectURL(new Blob([artifact.body], { type: artifact.mediaType }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
