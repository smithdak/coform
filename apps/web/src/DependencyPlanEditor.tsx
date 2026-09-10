import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import type { WorkItem } from '@coform/contracts';
import type { EngagementData } from './api';
import { errorMessage } from './api';
import { currentConditions } from './Conditions';
import { ErrorNotice, StatusBadge } from './components';
import { dependencyDiff, dependencyDraftChanged, dependencyDraftIssue, dependencyDraftSelection, dependencyDraftStale, mayProposeDependencies, type DependencyDraftNode } from './dependency-plans';

export function DependencyPlanEditor({ data, initialWorkId, acceptedRevisionId, latestAcceptedRevisionId, onSubmit, onClose }: {
  data: EngagementData; initialWorkId?: string; acceptedRevisionId: string | null; latestAcceptedRevisionId: string | null;
  onSubmit: (request: { expectedAcceptedRevisionId: string | null; changes: { workItemId: string; expectedWorkRevision: number; dependencyIds: string[] }[]; reason: string }) => Promise<void>;
  onClose: () => void;
}) {
  const [expectedAcceptedRevisionId] = useState(acceptedRevisionId);
  const [nodes, setNodes] = useState<DependencyDraftNode[]>(() => {
    const work = data.workItems.find((item) => item.id === initialWorkId);
    return work ? [{ work, dependencyIds: [...work.dependencyIds] }] : [];
  });
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const stale = expectedAcceptedRevisionId !== latestAcceptedRevisionId || dependencyDraftStale(nodes, data.workItems);
  const unavailable = nodes.some(({ work, dependencyIds }) => !data.workItems.some((item) => item.id === work.id) || [...work.dependencyIds, ...dependencyIds].some((id) => !data.workItems.some((item) => item.id === id)));
  const issue = stale ? 'Work or the accepted plan changed while you were reviewing it. Close this draft and review a new proposal.' : nodes.some(({ work }) => !mayProposeDependencies(work, data)) ? 'Affected work needs current accepted business conditions and a proposed, blocked, or rework status.' : dependencyDraftIssue(nodes, data.workItems);
  async function submit() {
    if (issue || !reason.trim() || pending || attempted) return;
    setPending(true); setAttempted(true); setError('');
    try { await onSubmit({ expectedAcceptedRevisionId, changes: dependencyDraftSelection(nodes).map(({ work, dependencyIds }) => ({ workItemId: work.id, expectedWorkRevision: work.revision, dependencyIds })), reason: reason.trim() }); }
    catch (cause) { if (mounted.current) setError(`${errorMessage(cause)} Close and refresh plan history before recording another proposal.`); }
    finally { if (mounted.current) setPending(false); }
  }
  if (unavailable) return <><ErrorNotice message="Required work is unavailable. This proposal cannot be displayed or submitted. Refresh authorized work before continuing." /><button className="button secondary" onClick={onClose}>Close proposal</button></>;
  return <form className="stack-form dependency-plan-editor" onSubmit={(event) => { event.preventDefault(); if (step === 'edit') setStep('review'); else void submit(); }}>
    <p className="field-help">Choose existing work to change or explicitly reaffirm its ordering for the current accepted business conditions. A prerequisite means its deliverable must receive customer acceptance before this work starts. Planning can happen before that acceptance.</p>
    {step === 'edit' ? <>
      <label>Affected work<select value="" disabled={pending || attempted || nodes.length >= 32} onChange={(event) => { const work = data.workItems.find((item) => item.id === event.target.value); if (work && !nodes.some((node) => node.work.id === work.id)) setNodes((current) => [...current, { work, dependencyIds: [...work.dependencyIds] }]); }}><option value="">Add existing work to this change</option>{data.workItems.filter((item) => !nodes.some((node) => node.work.id === item.id)).map((item) => <option key={item.id} value={item.id} disabled={!mayProposeDependencies(item, data)}>{item.title}{mayProposeDependencies(item, data) ? '' : ' · needs eligible status and accepted conditions'}</option>)}</select></label>
      {!nodes.length ? <p className="section-empty">Choose the work whose ordering should change or be reaffirmed. No work will be created.</p> : null}
      {nodes.map((node) => <DependencyNodeEditor key={node.work.id} node={node} data={data} disabled={pending || attempted || stale} onChange={(dependencyIds) => setNodes((current) => current.map((item) => item.work.id === node.work.id ? { ...item, dependencyIds, reaffirmOrdering: false } : item))} onReaffirm={(reaffirmOrdering) => setNodes((current) => current.map((item) => item.work.id === node.work.id ? { ...item, reaffirmOrdering } : item))} onRemove={() => setNodes((current) => current.filter((item) => item.work.id !== node.work.id))} />)}
    </> : <DependencyDraftDiff nodes={dependencyDraftSelection(nodes)} data={data} />}
    <label>Reason for ordering change<textarea required rows={3} maxLength={8000} value={reason} disabled={pending || attempted || stale} onChange={(event) => setReason(event.target.value)} placeholder="Explain why these prerequisites should change or be reaffirmed for the current conditions." /></label>
    <p className="info-notice">Plan acceptance advances affected work and business-plan revisions while keeping their exact condition definitions and policy. It does not accept deliverables, select their bodies as inputs, or start work.</p>
    {issue ? <p className="field-help" role="status">{issue}</p> : null}{error ? <ErrorNotice message={error} /> : null}
    <div className="form-actions"><button type="button" className="button secondary" disabled={pending} onClick={onClose}>{attempted ? 'Close proposal' : 'Cancel'}</button>{step === 'review' && !attempted ? <button type="button" className="button secondary" onClick={() => setStep('edit')}><ArrowLeft size={14} />Edit changes</button> : null}<button type="submit" className="button primary" disabled={pending || attempted || Boolean(issue) || !reason.trim()}>{pending ? 'Recording proposal…' : step === 'edit' ? 'Review changes' : 'Submit plan proposal'}<ArrowRight size={14} /></button></div>
  </form>;
}

function DependencyNodeEditor({ node, data, disabled, onChange, onReaffirm, onRemove }: { node: DependencyDraftNode; data: EngagementData; disabled: boolean; onChange: (ids: string[]) => void; onReaffirm: (checked: boolean) => void; onRemove: () => void }) {
  const [search, setSearch] = useState('');
  const candidates = data.workItems.filter((item) => item.title.toLowerCase().includes(search.toLowerCase()));
  const assignee = data.members.find((member) => member.id === node.work.assignee.id);
  return <fieldset className="dependency-node" disabled={disabled}><legend>Prerequisites for {node.work.title}</legend><div className="dependency-node-header"><p>Viewed work v{node.work.revision} · business plan v{node.work.planRevision}<br />{assignee?.name ?? 'Assigned participant'} · {node.work.assignee.kind === 'agent' ? 'Agent' : 'Human'}</p><button type="button" className="icon-button" aria-label={`Remove affected work ${node.work.title}`} onClick={onRemove}><X size={15} /></button></div>
    <label>Find prerequisites for {node.work.title}<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search existing work" /></label>
    <div className="dependency-options">{candidates.map((item) => {
      const selected = node.dependencyIds.includes(item.id);
      return <label className="dependency-option" key={item.id}><input type="checkbox" aria-label={`Wait for ${item.title}`} checked={selected} disabled={disabled || item.id === node.work.id || (!selected && node.dependencyIds.length >= 8)} onChange={() => onChange(selected ? node.dependencyIds.filter((id) => id !== item.id) : [...node.dependencyIds, item.id])} /><span><strong>{item.title}</strong><span>{item.id === node.work.id ? 'Cannot depend on itself' : 'Starts after this work’s deliverable is accepted'}</span></span><StatusBadge status={item.status} /></label>;
    })}{!candidates.length ? <p className="section-empty">No work matches this search.</p> : null}</div><p className="field-help">{node.dependencyIds.length} / 8 selected. A completed badge alone does not verify an acceptance receipt.</p>
    {!dependencyDraftChanged([node]) ? <><label className="release-confirmation"><input type="checkbox" aria-label={`Reaffirm this ordering for ${node.work.title}`} checked={node.reaffirmOrdering === true} onChange={(event) => onReaffirm(event.target.checked)} /><span>Reaffirm this ordering for the current accepted business conditions.</span></label><p className="field-help">Use a new reviewed revision after conditions change, including when this work has no prerequisites. The ordering stays the same; starting remains a separate action.</p></> : null}
  </fieldset>;
}

export function DependencyDraftDiff({ nodes, data }: { nodes: readonly DependencyDraftNode[]; data: EngagementData }) {
  return <div className="dependency-diff" data-testid="dependency-plan-diff">{nodes.map(({ work, dependencyIds }) => {
    const diff = dependencyDiff(work.dependencyIds, dependencyIds);
    return <section className="dependency-diff-node" key={work.id}><h3>{work.title}</h3><p className="field-help">Viewed work v{work.revision} · business plan v{work.planRevision} → v{work.planRevision + 1} · {work.policyVersion}</p>
      {!diff.added.length && !diff.removed.length ? <p className="info-notice">Ordering unchanged; reaffirmed for the selected current business conditions.</p> : null}
      {(['added', 'removed', 'unchanged'] as const).map((kind) => <div className={`dependency-diff-${kind}`} key={kind}><h4>{kind === 'added' ? 'Added prerequisites' : kind === 'removed' ? 'Removed prerequisites' : 'Unchanged prerequisites'}</h4>{diff[kind].length ? <ul>{diff[kind].map((id) => <li key={id}>{data.workItems.find((item) => item.id === id)?.title ?? 'Prerequisite unavailable'}</li>)}</ul> : <p>None</p>}</div>)}
      <details><summary>Selected business conditions stay fixed</summary>{currentConditions(work, data).map(({ version }) => <p key={version.id}><strong>{version.title} · definition v{version.revision}</strong><br />{version.condition}</p>)}</details>
    </section>;
  })}</div>;
}
