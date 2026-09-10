import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { allowedTransitions } from '@coform/domain';
import { ArrowDownToLine, ArrowRight, ArrowUpRight, Check, ChevronRight, ClipboardCheck, Clock3, Code2, Eye, FileText, Filter, Flag, GitBranch, Play, Plus, Search, ShieldCheck, X } from 'lucide-react';
import type { Actor, ArtifactVersion, ContextBundle, RequirementRef, WorkItem, WorkStatus } from '@coform/contracts';
import { DocumentProposalDetailSchema } from '@coform/contracts';
import { api, errorMessage, type EngagementData, type ExecutionRun } from './api';
import { Avatar, dateTime, EmptyState, ErrorNotice, Modal, StatusBadge, statusLabels } from './components';
import { configuredFixture, useEngineering } from './engineering-api';
import { ConditionSelector, ConditionText, currentConditions, passingBusinessEvidence, WorkConditions } from './Conditions';
import { PrerequisiteReview, prerequisiteCommand, requiresPrerequisiteReview, RetainedPrerequisite, usePrerequisiteReview, WorkPrerequisites, WorkStartReview } from './WorkPrerequisites';
import { focusProposalCard } from './proposal-navigation';
const ExecutionAllowance = lazy(() => import('./Budget').then((module) => ({ default: module.ExecutionAllowance })));

export function Board({ data, onSelectWork, onCreate, onOpenDependencyPlans }: { data: EngagementData; onSelectWork: (work: WorkItem) => void; onCreate: () => void; onOpenDependencyPlans: () => void }) {
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('all');
  const work = data.workItems.filter((item) => `${item.title} ${item.objective}`.toLowerCase().includes(query.toLowerCase()) && (owner === 'all' || item.assignee.id === owner));
  const columns: { name: string; className: string; statuses: WorkStatus[] }[] = [
    { name: 'Up next', className: 'next', statuses: ['proposed', 'ready'] },
    { name: 'In progress', className: 'progress', statuses: ['running', 'rework', 'blocked', 'failed'] },
    { name: 'In review', className: 'review', statuses: ['verifying', 'waiting-for-decision'] },
    { name: 'Completed', className: 'done', statuses: ['completed', 'cancelled'] },
  ];
  return <div className="board-view"><div className="surface-header"><div className="surface-title"><h2>The work ahead</h2><span className="surface-description">From a shared idea to an accepted outcome.</span></div><div className="board-plan-actions"><button className="button secondary small" onClick={onOpenDependencyPlans}>Dependency plans</button><button className="button secondary small" onClick={onCreate}><Plus size={14} />Add work</button></div></div><div className="board-toolbar"><label className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find work…" aria-label="Search work items" /></label><label className="owner-filter"><Filter size={14} /><span className="sr-only">Filter by assignee</span><select value={owner} onChange={(event) => setOwner(event.target.value)}><option value="all">Everyone</option>{data.members.map((member) => <option key={member.id} value={member.id}>{member.name}{member.kind === 'agent' ? ' · Agent' : ''}</option>)}</select></label><span className="result-count">{work.length} work {work.length === 1 ? 'item' : 'items'}</span></div><div className="kanban">{columns.map((column) => {
    const items = work.filter((item) => column.statuses.includes(item.status));
    return <section className={`kanban-column column-${column.className}`} key={column.name}><div className="column-heading"><span className="column-dot" /><h3>{column.name}</h3><span>{items.length}</span></div><div className="column-items">{items.map((item) => { const assignee = data.members.find((member) => member.id === item.assignee.id); return <button className="work-card" key={item.id} onClick={() => onSelectWork(item)}><div className="work-card-top"><span className="work-reference">{item.id.startsWith('work-') ? `CF · ${item.id.replace('work-', '').slice(0, 8).toUpperCase()}` : item.id.slice(0, 12)}</span><ArrowUpRight size={14} /></div><h4>{item.title}</h4><p>{item.objective}</p><StatusBadge status={item.status} /><div className="work-card-bottom">{assignee ? <span className="card-assignee"><Avatar actor={assignee} small /><span>{assignee.name.split(' ')[0]}</span>{assignee.kind === 'agent' ? <span className="agent-label">Agent</span> : null}</span> : <span>Unassigned</span>}<span className="card-dependencies" title={`${item.dependencyIds.length} dependencies`}>{item.dependencyIds.length > 0 ? <><GitBranch size={13} />{item.dependencyIds.length}</> : <span>v{item.revision}</span>}</span></div></button>; })}{items.length === 0 ? <div className="column-empty">{column.className === 'next' ? 'Room for your next idea.' : column.className === 'progress' ? 'Ready when your team is.' : column.className === 'review' ? 'Good work deserves a second look.' : 'Accepted work belongs here.'}</div> : null}</div></section>;
  })}</div><div className="board-caption"><ShieldCheck size={14} />Completion follows an explicit human decision backed by versioned evidence.</div></div>;
}

export function CreateWorkModal({ data, sourceMessage, onClose, onCreated }: { data: EngagementData; sourceMessage?: { id: string; revision: number; body: string }; onClose: () => void; onCreated: (work: WorkItem) => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState(sourceMessage?.body ?? '');
  const [assigneeId, setAssigneeId] = useState('');
  const [executionKind, setExecutionKind] = useState<'document' | 'engineering'>('document');
  const engineering = useEngineering(data.engagement.id);
  const engineeringConfigured = !engineering.error && configuredFixture(engineering.data);
  const validExecution = executionKind === 'document' || (engineeringConfigured && data.members.some((member) => member.id === assigneeId && member.kind === 'agent'));
  const [inputArtifactIds, setInputArtifactIds] = useState<string[]>([]);
  const [requirements, setRequirements] = useState<RequirementRef[]>([]);
  const [createdWork, setCreatedWork] = useState<WorkItem | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!validExecution) return;
    setPending(true); setError('');
    try {
      const result = await api<{ workItem: WorkItem }>(`/api/engagements/${data.engagement.id}/work-items`, { method: 'POST', body: { title: title.trim(), objective: objective.trim(), executionKind, ...(assigneeId ? { assigneeId } : {}), ...(inputArtifactIds.length ? { inputArtifactIds } : {}), ...(sourceMessage ? { sourceMessageId: sourceMessage.id, sourceMessageRevision: sourceMessage.revision } : {}) } });
      if (requirements.length) setCreatedWork(result.workItem);
      else await onCreated(result.workItem);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  async function selectCreatedConditions() {
    if (!createdWork) return;
    setPending(true); setError('');
    try { const result = await api<{ workItem: WorkItem }>(`/api/work-items/${createdWork.id}/requirements`, { method: 'POST', body: { expectedRevision: createdWork.revision, requirements } }); await onCreated(result.workItem); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  if (createdWork) return <Modal title="Work proposal created" description={`“${createdWork.title}” is saved at revision ${createdWork.revision}. Now explicitly select its accepted conditions.`} onClose={() => { void onCreated(createdWork); }}><form className="stack-form" onSubmit={(event) => { event.preventDefault(); void selectCreatedConditions(); }}><ConditionSelector data={data} selected={requirements} onChange={setRequirements} disabled={pending} /><p className="field-help">This second command advances the work revision. If selection fails, the proposal remains saved and can be opened without creating a duplicate.</p>{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button className="button secondary" type="button" disabled={pending} onClick={() => { void onCreated(createdWork); }}>Open proposed work</button><button className="button primary" disabled={pending || !requirements.length}>{pending ? 'Selecting…' : 'Select conditions for work'}</button></div></form></Modal>;
  return <Modal title="Make room for the next step" description="Give the work a clear outcome and someone to move it forward." onClose={onClose}><form onSubmit={(event) => { void submit(event); }} className="stack-form"><label>Work title<input autoFocus required maxLength={240} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="What needs to happen?" /></label><label>Objective & acceptance conditions<textarea required value={objective} onChange={(event) => setObjective(event.target.value)} rows={5} maxLength={20_000} placeholder="Describe the outcome, inputs, and what good looks like." /></label><label>Execution type<select value={executionKind} disabled={pending} onChange={(event) => { const next = event.target.value as 'document' | 'engineering'; setExecutionKind(next); if (next === 'engineering' && !data.members.some((member) => member.id === assigneeId && member.kind === 'agent')) setAssigneeId(''); }}><option value="document">Document preparation</option><option value="engineering" disabled={!engineeringConfigured}>Engineering{engineeringConfigured ? ' · configured fixture' : ' · not configured'}</option></select></label><p className="field-help">{executionKind === 'engineering' ? 'Engineering work is started explicitly from Code. The configured fixture applies prescribed source changes without a model call.' : 'Document work uses the existing preparation workflow when explicitly made ready for an agent.'}{engineering.isPending ? ' Checking engineering configuration…' : engineering.error ? ' Engineering configuration is unavailable.' : ''}</p><label>Assign to<select value={assigneeId} required={executionKind === 'engineering'} disabled={pending} onChange={(event) => setAssigneeId(event.target.value)}><option value="">{executionKind === 'engineering' ? 'Select an agent' : 'Assign to me'}</option>{data.members.filter((member) => executionKind === 'document' || member.kind === 'agent').map((member) => <option key={member.id} value={member.id}>{member.name}{member.kind === 'agent' ? ' · Agent' : ''}</option>)}</select></label><SourceSelector data={data} selectedIds={inputArtifactIds} onChange={setInputArtifactIds} disabled={pending} /><ConditionSelector data={data} selected={requirements} onChange={setRequirements} disabled={pending} /><p className="field-help">Create the proposal first, then explicitly confirm the selected conditions. Without a selected accepted condition, execution must wait.</p>{sourceMessage ? <div className="info-notice"><GitBranch size={15} />Linked to the source message at revision {sourceMessage.revision}. Later message edits do not change these requirements.</div> : null}<p className="field-help">Work starts as a proposal. Assigning an agent records ownership; execution requires a configured runtime and explicit authority.</p>{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button type="button" className="button secondary" disabled={pending} onClick={onClose}>Cancel</button><button className="button primary" disabled={pending || !title.trim() || !objective.trim() || !validExecution}>{pending ? 'Creating…' : 'Create work'}<ArrowRight size={15} /></button></div></form></Modal>;
}

type Action = 'artifact' | 'evidence' | 'decision' | null;

export function WorkDetail({ work, data, actor, onClose, refresh, onNotice, onOpenDependencyPlans }: { work: WorkItem; data: EngagementData; actor: Actor; onClose: () => void; refresh: () => Promise<void>; onNotice: (message: string) => void; onOpenDependencyPlans: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [action, setAction] = useState<Action>(null);
  const [startStatus, setStartStatus] = useState<'ready' | 'running' | null>(null);
  const prerequisiteReview = usePrerequisiteReview(action === 'artifact' ? work : undefined, data);
  const [body, setBody] = useState('');
  const [summary, setSummary] = useState('');
  const [environment, setEnvironment] = useState('');
  const [result, setResult] = useState<'passed' | 'failed' | 'inconclusive'>('inconclusive');
  const [reason, setReason] = useState('');
  const [outcome, setOutcome] = useState<'accepted' | 'rejected'>('accepted');
  const [conditionVersion, setConditionVersion] = useState('');
  const [decisionConfirmed, setDecisionConfirmed] = useState(false);
  const [reviewedRevision, setReviewedRevision] = useState<number | null>(null);
  const [previewArtifactId, setPreviewArtifactId] = useState<string | null>(null);
  const artifact = data.artifacts.find((item) => item.id === work.artifactVersionId);
  const evidence = data.evidence.filter((item) => item.workItemId === work.id && item.artifactVersionId === artifact?.id);
  const conditions = currentConditions(work, data);
  const selectedCondition = conditions.find(({ version }) => version.id === conditionVersion);
  const passing = passingBusinessEvidence(work, artifact, data);
  const reviewStale = reviewedRevision !== work.revision;
  const allConditionsPassed = conditions.length > 0 && conditions.every(({ version }) => passing.some((item) => item.requirementVersion === version.id));
  const assignee = data.members.find((member) => member.id === work.assignee.id);
  const owner = data.members.find((member) => member.id === work.accountableOwner.id);
  const transitions = allowedTransitions(work.status).filter((status) => status !== 'completed');
  const isClosed = work.status === 'completed' || work.status === 'cancelled';
  const attributionIncomplete = Boolean(artifact && artifact.attributionComplete !== true);
  const canReview = actor.kind === 'human' && conditions.length > 0 && artifact && artifact.attributionComplete === true && artifact.createdBy.id !== actor.id && work.assignee.id !== actor.id && !(artifact.contributors ?? []).some((contributor) => contributor.id === actor.id);

  async function mutate(path: string, method: string, requestBody: unknown, notice: string) {
    setPending(true); setError('');
    try { await api(path, { method, body: requestBody }); await refresh(); setAction(null); setBody(''); setSummary(''); setReason(''); onNotice(notice); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }

  return <div className="work-detail"><div className="panel-header"><span className="eyebrow">WORK DETAILS</span><button type="button" className="icon-button" aria-label="Close work details" onClick={onClose}><X size={17} /></button></div><div className="detail-scroll"><StatusBadge status={work.status} /><h2>{work.title}</h2><p className="detail-objective">{work.objective}</p><div className="detail-properties"><label><span>Status</span><select disabled={pending || transitions.length === 0} value={work.status} onChange={(event) => { const status = event.target.value; if ((status === 'ready' || status === 'running') && requiresPrerequisiteReview(work)) setStartStatus(status); else void mutate(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status }, 'Work status updated.'); }}><option value={work.status}>{statusLabels[work.status]}</option>{transitions.map((status) => <option key={status} value={status} disabled={status === 'ready' && (!conditions.length || work.documentTask?.kind === 'suggest-document')}>{statusLabels[status]}{status === 'ready' && work.documentTask?.kind === 'suggest-document' ? ' · request a fresh selection' : status === 'ready' && !conditions.length ? ' · select conditions first' : ''}</option>)}</select></label><label><span>Assignee</span><select value={work.assignee.id} disabled={pending || isClosed} onChange={(event) => { void mutate(`/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, assigneeId: event.target.value }, 'Work handed off. Previous execution authority is fenced.'); }}>{data.members.map((member) => <option key={member.id} value={member.id}>{member.name}{member.kind === 'agent' ? ' · Agent' : ''}</option>)}</select></label><div><span>Accountable</span><strong>{owner?.name ?? work.accountableOwner.id}</strong></div><div><span>Revision</span><strong>{work.revision} <span className="muted">· {work.policyVersion}</span></strong></div><div><span>Execution type</span><strong>{work.executionKind === 'engineering' ? 'Engineering' : work.documentTask?.kind === 'suggest-document' ? 'Document suggestion' : 'Document preparation'}</strong></div><div><span>Acceptance</span><strong className={work.customerAcceptance === 'accepted' ? 'text-green' : ''}>{work.customerAcceptance}</strong></div></div>{assignee?.kind === 'agent' ? <div className="info-notice"><ShieldCheck size={16} /><span>Assigned to {assignee.name}. Agent execution requires a configured runtime and an execution grant.</span></div> : null}
      {work.documentTask?.kind === 'suggest-document' ? <p className="field-help">To request another suggestion, select the current saved text in its document and choose Ask assigned agent. Work awaiting review first needs an explicit move to Rework.</p> : null}
      <SelectedSources work={work} data={data} onPreview={setPreviewArtifactId} />
      <WorkConditions work={work} data={data} actor={actor} refresh={refresh} onNotice={onNotice} />
      <section className="detail-section"><Suspense fallback={<p className="budget-loading" role="status">Loading execution allowance…</p>}><ExecutionAllowance engagementId={data.engagement.id} compact /></Suspense></section><ExecutionHistory work={work} data={data} />
      <WorkPrerequisites work={work} data={data} onPropose={onOpenDependencyPlans} />
      <section className="detail-section"><div className="detail-section-heading"><h3><FileText size={14} />Deliverable</h3>{!isClosed ? <button className="text-button" onClick={() => { setAction(action === 'artifact' ? null : 'artifact'); setReviewedRevision(work.revision); setError(''); }}><Plus size={12} />{artifact ? 'New version' : 'Add'}</button> : null}</div>{artifact ? <div className="artifact-summary"><span className="artifact-file-icon"><FileText size={19} /></span><div><strong>Deliverable · v{artifact.revision}</strong><span>{dateTime(artifact.createdAt)}</span><code title={artifact.digest}>{artifact.digest.slice(0, 20)}…</code></div><button className="icon-button" title="Download deliverable" aria-label="Download deliverable" onClick={() => { void downloadArtifact(artifact.id, `${work.title}.txt`).catch((cause) => setError(errorMessage(cause))); }}><ArrowDownToLine size={15} /></button></div> : <p className="section-empty">Attach the actual output of this work so someone can review it.</p>}{artifact ? <button className="text-button artifact-read-button" onClick={() => setPreviewArtifactId(artifact.id)}><Eye size={13} />Read deliverable</button> : null}{action === 'artifact' ? <form className="inline-form" onSubmit={(event) => { event.preventDefault(); if (reviewStale || !prerequisiteReview.allowed) return; void mutate(`/api/engagements/${data.engagement.id}/artifacts`, 'POST', { workItemId: work.id, expectedRevision: reviewedRevision, ...prerequisiteCommand(prerequisiteReview), title: work.title, body: body.trim(), mediaType: 'text/plain' }, 'Immutable deliverable version published.'); }}><label>Deliverable content<textarea required rows={6} value={body} onChange={(event) => setBody(event.target.value)} placeholder="Paste the deliverable, findings, or a verifiable result with source references." /></label><p className="field-help">Publishing creates an immutable version. New versions need fresh evidence and acceptance.</p><PrerequisiteReview review={prerequisiteReview} work={work} data={data} disabled={pending || reviewStale} /><button className="button primary small" disabled={pending || reviewStale || !prerequisiteReview.allowed || !body.trim()}>{pending ? 'Publishing…' : 'Publish version'}</button></form> : null}</section>
      <section className="detail-section"><div className="detail-section-heading"><h3><ClipboardCheck size={14} />Independent evidence</h3>{artifact && !isClosed ? <button className="text-button" disabled={!canReview} title={!conditions.length ? 'Select accepted business conditions first' : attributionIncomplete ? 'This deliverable has incomplete author attribution' : canReview ? 'Record independent business-condition evidence' : 'A human reviewer must be independent of the author, contributors, and assignee'} onClick={() => { setAction(action === 'evidence' ? null : 'evidence'); setConditionVersion(''); setReviewedRevision(work.revision); setError(''); }}><Plus size={12} />Record</button> : null}</div>{attributionIncomplete ? <div className="info-notice attribution-notice"><ShieldCheck size={15} /><span>This deliverable has incomplete author attribution. Independent review is unavailable because Coform cannot establish every contributor. Prepare a new candidate through an attributed document or engineering workflow before recording verification. Ordinary Git source alone does not establish every contributor.</span></div> : null}{evidence.length ? evidence.map((item) => <div className="evidence-card" key={item.id}><span className="evidence-purpose">{item.purpose === 'business-acceptance' ? 'Business condition review' : item.purpose === 'protected-delivery' ? 'Protected delivery check · separate from business acceptance' : 'Historical evidence · unclassified'}</span><span className={`evidence-result result-${item.result}`}>{item.result === 'passed' ? <Check size={12} /> : <Flag size={12} />}{item.result}</span><strong className="evidence-condition">{data.requirementVersions?.find((version) => version.id === item.requirementVersion)?.title ?? item.requirementVersion}</strong><p>{item.summary}</p><span>{data.members.find((member) => member.id === item.createdBy.id)?.name ?? item.createdBy.id} · {item.environment}</span>{item.purpose !== 'business-acceptance' ? <p className="field-help">This record cannot satisfy a selected business condition.</p> : null}</div>) : <p className="section-empty">A human independent of the author, contributors, and assignee must review this exact deliverable against each selected condition.</p>}{action === 'evidence' && artifact ? canReview ? <form className="inline-form" onSubmit={(event) => { event.preventDefault(); if (!selectedCondition || reviewStale) return; void mutate(`/api/work-items/${work.id}/evidence`, 'POST', { artifactVersionId: artifact.id, requirementVersion: selectedCondition.version.id, environment: environment.trim(), evaluatorVersion: 'human-review@1', result, summary: summary.trim() }, 'Independent business-condition evidence recorded against this exact deliverable.'); }}><label>Business condition to review<select required value={conditionVersion} onChange={(event) => setConditionVersion(event.target.value)}><option value="">Select the exact condition</option>{conditions.map(({ version }) => <option value={version.id} key={version.id}>{version.title} · definition v{version.revision}</option>)}</select></label>{selectedCondition ? <ConditionText version={selectedCondition.version} data={data} /> : null}<p className="field-help">Reviewing deliverable v{artifact.revision} · <code>{artifact.digest}</code>. A protected check or preview alone is insufficient; record your own observations.</p><label>Review result<select value={result} onChange={(event) => setResult(event.target.value as typeof result)}><option value="inconclusive">Inconclusive</option><option value="passed">Passed</option><option value="failed">Failed</option></select></label><label>Environment / source<input required value={environment} onChange={(event) => setEnvironment(event.target.value)} placeholder="e.g. Preview URL or reviewed document" /></label><label>What did you verify?<textarea required rows={4} value={summary} onChange={(event) => setSummary(event.target.value)} placeholder="Describe what you observed for this exact condition and any limitations." /></label><button className="button primary small" disabled={pending || reviewStale || !selectedCondition || !summary.trim() || !environment.trim()}>{pending ? 'Recording…' : 'Record evidence'}</button></form> : <div className="info-notice"><ShieldCheck size={15} />Select accepted conditions and ask an independent human to review this deliverable. Its author, contributors, and assignee cannot verify it.</div> : null}</section>
      {!isClosed && artifact ? <section className="detail-section"><h3><ShieldCheck size={14} />Customer acceptance decision</h3><p className="field-help">{conditions.length ? `${conditions.filter(({ version }) => passing.some((item) => item.requirementVersion === version.id)).length} of ${conditions.length} selected conditions have qualifying passing human evidence for this deliverable.` : 'Select explicitly accepted business conditions before making a new deliverable decision.'} Integration and staging do not complete this step.</p>{action === 'decision' ? <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void mutate(`/api/work-items/${work.id}/decisions`, 'POST', { expectedRevision: work.revision, artifactVersionId: artifact.id, evidenceIds: passing.map((item) => item.id), outcome, reason: reason.trim() }, outcome === 'accepted' ? 'Deliverable accepted and work completed.' : 'Decision recorded. Work needs revision.'); }}><label>Decision<select value={outcome} onChange={(event) => { setOutcome(event.target.value as typeof outcome); setDecisionConfirmed(false); }}><option value="accepted">Accept this version</option><option value="rejected">Request changes</option></select></label><label>Reason<textarea required rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Explain the decision against the selected business conditions." /></label><p className="field-help">Work revision {work.revision}, deliverable v{artifact.revision} · <code>{artifact.digest}</code>. This decision uses the selected condition definitions and qualifying evidence above.</p><label className="release-confirmation"><input type="checkbox" checked={decisionConfirmed} onChange={(event) => setDecisionConfirmed(event.target.checked)} /><span>I {outcome === 'accepted' ? 'accept this exact deliverable against all selected business conditions' : 'request changes to this exact deliverable'}.</span></label><button className="button primary small" disabled={pending || reviewStale || actor.kind !== 'human' || !conditions.length || !decisionConfirmed || !reason.trim() || !['verifying', 'waiting-for-decision'].includes(work.status) || (outcome === 'accepted' && !allConditionsPassed)}>{pending ? 'Recording…' : 'Record decision'}</button></form> : <button className="button secondary full-width" disabled={actor.kind !== 'human' || !conditions.length} onClick={() => { setAction('decision'); setReviewedRevision(work.revision); setDecisionConfirmed(false); setError(''); }}>Review & decide<ArrowRight size={14} /></button>}</section> : null}
      {(action === 'evidence' || action === 'decision' || action === 'artifact') && reviewStale ? <ErrorNotice message="This work changed while you were reviewing it. Close and reopen the review action to inspect its current deliverable and conditions." /> : null}{error ? <ErrorNotice message={error} retry={() => { void refresh(); }} /> : null}<p className="detail-timestamp">Updated {dateTime(work.updatedAt)}</p>
    </div>{startStatus ? <WorkStartReview key={`${work.id}:${startStatus}`} work={work} data={data} status={startStatus} onClose={() => setStartStatus(null)} refresh={refresh} onRecorded={() => { setStartStatus(null); onNotice('Work status updated with its exact prerequisite receipt.'); }} /> : null}{previewArtifactId ? <ArtifactPreview artifactId={previewArtifactId} data={data} onClose={() => setPreviewArtifactId(null)} /> : null}</div>;
}

interface AcceptedSource {
  artifact: ArtifactVersion;
  title: string;
  label: string;
  historical: boolean;
}

export function availableSources(data: EngagementData): AcceptedSource[] {
  return data.artifacts.flatMap((artifact): AcceptedSource[] => {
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
    <legend>Accepted inputs <span>{selectedIds.length} / 12 selected</span></legend>
    <p className="field-help">Choose the exact versions this work should use. An earlier accepted document version stays fixed even when its draft changes.</p>
    {sources.length ? <>
      {sources.length > 5 ? <label className="source-search"><Search size={14} /><input aria-label="Find accepted inputs" placeholder="Find an accepted document or deliverable…" value={query} onChange={(event) => setQuery(event.target.value)} /></label> : null}
      <div className="source-options">{visible.map((source) => {
        const selected = selectedIds.includes(source.artifact.id);
        return <label className={`source-option ${selected ? 'source-option-selected' : ''}`} key={source.artifact.id}>
          <input type="checkbox" checked={selected} disabled={disabled || (!selected && selectedIds.length >= 12)} onChange={() => onChange(selected ? selectedIds.filter((id) => id !== source.artifact.id) : [...selectedIds, source.artifact.id])} />
          <span><strong>{source.title}</strong><span>{source.label}{source.historical ? ' · Earlier accepted version' : ''}</span></span>
        </label>;
      })}{visible.length === 0 ? <p className="section-empty">No accepted inputs match your search.</p> : null}</div>
      <p className="field-help">Only selected versions enter the execution context. The work objective and any linked source message are included separately.</p>
    </> : <p className="source-empty">No accepted inputs yet. Accept a document version or complete a reviewed work item to make it available here.</p>}
  </fieldset>;
}

function SelectedSources({ work, data, onPreview }: { work: WorkItem; data: EngagementData; onPreview: (id: string) => void }) {
  const ids = work.inputArtifactIds ?? [];
  return <section className="detail-section selected-sources"><div className="detail-section-heading"><h3><GitBranch size={14} />Accepted inputs</h3><span className="detail-count">{ids.length}</span></div>
    {ids.length ? <><p className="field-help">These immutable versions were selected when this work was created.</p><div className="selected-source-list">{ids.map((id) => {
      const artifact = data.artifacts.find((item) => item.id === id);
      return artifact ? <button type="button" className="selected-source" key={id} onClick={() => onPreview(id)}>
        <FileText size={15} /><span><strong>{artifactLabel(artifact, data)}</strong><span>{artifact.documentId && !artifact.workItemId ? 'Document revision' : 'Deliverable version'} {artifact.documentId && !artifact.workItemId ? artifact.sourceRevision : artifact.revision}</span><code title={artifact.digest}>{artifact.digest.slice(0, 18)}…</code></span><Eye size={13} />
      </button> : <p key={id} className="section-empty">A selected source is no longer available in this view.</p>;
    })}</div></> : <p className="section-empty">No accepted document or deliverable versions were selected.</p>}
    {work.origin ? <div className="source-origin"><GitBranch size={12} /><span>Linked conversation · message revision {work.origin.messageRevision}</span></div> : null}
  </section>;
}

function ExecutionHistory({ work, data }: { work: WorkItem; data: EngagementData }) {
  if (work.executionKind === 'engineering') return <section className="detail-section execution-history"><h3><Code2 size={14} />Engineering execution</h3><p className="section-empty">Requests, checkpoints, and candidate records appear in Code. Creating or assigning this work does not start the fixture.</p><Link className="text-button" to="/" search={{ engagement: work.scope.engagementId, channel: '', view: 'code' }} hash={`engineering=${encodeURIComponent(work.id)}`}>Open engineering in Code<ArrowUpRight size={13} /></Link></section>;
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
    <dl className="execution-metadata"><div><dt>Work revision</dt><dd>{run.workRevision}</dd></div><div><dt>Runtime</dt><dd>{run.runtime ?? 'Not reported'}</dd></div><div><dt>Input tokens</dt><dd>{run.usage?.inputTokens?.toLocaleString() ?? 'Not reported'}</dd></div><div><dt>Output tokens</dt><dd>{run.usage?.outputTokens?.toLocaleString() ?? 'Not reported'}</dd></div><div><dt>Model cost</dt><dd>{run.usage?.costMinor == null ? 'Unknown' : `${run.usage.costMinor.toLocaleString()} minor units · currency not recorded`}</dd></div></dl>
    {document ? <Link className="execution-output" to="/" search={{ engagement: run.scope.engagementId, channel: '', view: 'documents' }} hash={`document=${encodeURIComponent(document.id)}`}><FileText size={15} /><span><strong>{document.title}</strong><span>Open the attributed draft · v{document.revision}</span></span><ArrowUpRight size={13} /></Link> : null}
    {run.outputProposalId ? <ExecutionProposalLink proposalId={run.outputProposalId} engagementId={run.scope.engagementId} runId={run.id} /> : null}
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

function ArtifactPreview({ artifactId, data, onClose }: { artifactId: string; data: EngagementData; onClose: () => void }) {
  const [downloadError, setDownloadError] = useState('');
  const query = useQuery({ queryKey: ['artifact', artifactId], queryFn: () => api<{ artifact: ArtifactVersion }>(`/api/artifacts/${artifactId}`), staleTime: Infinity });
  const artifact = query.data?.artifact;
  const author = artifact ? data.members.find((member) => member.id === artifact.createdBy.id) : undefined;
  return <Modal title={artifact ? artifactLabel(artifact, data) : 'Immutable artifact'} onClose={onClose}>
    {query.isPending ? <p className="field-help" role="status">Loading and verifying this artifact…</p> : query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : artifact ? <><div className="artifact-preview-meta"><span>{artifact.documentId && !artifact.workItemId ? 'Accepted document revision' : 'Deliverable version'} {artifact.documentId && !artifact.workItemId ? artifact.sourceRevision : artifact.revision}</span><span>{author?.name ?? 'Former member'}{artifact.createdBy.kind === 'agent' ? ' · Agent' : ''}</span><time dateTime={artifact.createdAt}>{dateTime(artifact.createdAt)}</time>{(artifact.contributors?.length ?? 0) > 1 ? <span className="artifact-contributors">Contributors: {artifact.contributors?.map((contributor) => `${data.members.find((member) => member.id === contributor.id)?.name ?? 'Former member'}${contributor.kind === 'agent' ? ' (Agent)' : ''}`).join(', ')}</span> : null}<code title={artifact.digest}>{artifact.digest}</code></div><pre className="artifact-preview-body">{artifact.mediaType === 'text/html' ? new DOMParser().parseFromString(artifact.body.replace(/<\/(p|h[1-6]|li|blockquote)>/gi, '</$1>\n\n'), 'text/html').body.textContent : artifact.body}</pre><div className="form-actions"><button className="button secondary" type="button" onClick={onClose}>Close</button><button className="button primary" type="button" onClick={() => { void downloadArtifact(artifact.id, `${artifactLabel(artifact, data)}-v${artifact.revision}${artifact.mediaType === 'text/html' ? '.html' : artifact.mediaType === 'text/markdown' ? '.md' : '.txt'}`).catch((cause) => setDownloadError(errorMessage(cause))); }}><ArrowDownToLine size={14} />Download</button></div>{downloadError ? <ErrorNotice message={downloadError} /> : null}</> : null}
  </Modal>;
}

export async function downloadArtifact(id: string, name: string) {
  const { artifact } = await api<{ artifact: ArtifactVersion }>(`/api/artifacts/${id}`);
  const url = URL.createObjectURL(new Blob([artifact.body], { type: artifact.mediaType }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
