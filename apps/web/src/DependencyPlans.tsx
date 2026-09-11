import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Plus } from 'lucide-react';
import { CreateDependencyPlanSchema, DecideDependencyPlanSchema, DependencyPlanDetailSchema, DependencyPlanListSchema, businessBindingPayload, type Actor, type DependencyPlanDetail } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, ErrorNotice, Loading, Modal } from './components';
import { DependencyDraftDiff, DependencyPlanEditor } from './DependencyPlanEditor';
import { dependencyPlanReviewNode } from './dependency-plans';
import { PrerequisiteObservations } from './WorkPrerequisites';

export function planIsReadable(detail: DependencyPlanDetail, data: EngagementData) {
  if (Object.entries(data.scope).some(([key, value]) => detail.revision.scope[key as keyof typeof data.scope] !== value)) return false;
  return detail.revision.nodes.every((node) => [node.workItemId, ...node.previousDependencyIds, ...node.dependencyIds].every((id) => data.workItems.some((work) => work.id === id)) && node.businessBinding.requirements.every((ref) => data.requirementVersions?.some((version) => version.id === ref.versionId && version.requirementId === ref.requirementId && version.artifactVersionId === ref.artifactVersionId && version.digest === ref.digest) && data.requirementAcceptances?.some((decision) => decision.id === ref.acceptanceId && decision.requirementVersionId === ref.versionId && decision.requirementDigest === ref.digest && decision.actor.kind === 'human' && decision.outcome === 'accepted')));
}
function planChanged(detail: DependencyPlanDetail, data: EngagementData, acceptedRevisionId: string | null) {
  return detail.revision.baseAcceptedRevisionId !== acceptedRevisionId || detail.revision.nodes.some(node => {
    const work = data.workItems.find(item => item.id === node.workItemId);
    return !work || work.revision !== node.expectedWorkRevision || work.planRevision !== node.expectedPlanRevision || !work.businessBinding || businessBindingPayload(work.businessBinding) !== businessBindingPayload(node.businessBinding);
  });
}
function readPlan(value: unknown, engagementId: string) {
  const detail = DependencyPlanDetailSchema.parse(value);
  const expected = new Set(detail.revision.nodes.flatMap((node) => node.dependencyIds));
  if (detail.revision.scope.engagementId !== engagementId || detail.observations.length !== expected.size || !detail.observations.every((item) => expected.has(item.workItemId)) || new Set(detail.observations.map((item) => item.workItemId)).size !== expected.size) throw new Error('The plan projection does not match its proposed prerequisite edges.');
  return detail;
}

export function DependencyPlans({ data, actor, initialWorkId, onClose, refresh, onNotice }: { data: EngagementData; actor: Actor; initialWorkId?: string; onClose: () => void; refresh: () => Promise<void>; onNotice: (message: string) => void }) {
  const queryClient = useQueryClient();
  const [view, setView] = useState<'history' | 'compose' | { id: string }>(initialWorkId ? 'compose' : 'history');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const query = useQuery({ queryKey: ['dependency-plans', data.engagement.id], refetchOnMount: 'always', queryFn: async ({ signal }) => {
    const result = DependencyPlanListSchema.parse(await api<unknown>(`/api/engagements/${data.engagement.id}/dependency-plans`, { signal }));
    for (const detail of result.plans) readPlan(detail, data.engagement.id);
    return result;
  } });
  const visiblePlans = (query.data?.plans ?? []).filter((detail) => planIsReadable(detail, data)).sort((a, b) => b.revision.revision - a.revision.revision);
  async function refreshed() {
    await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ['dependency-plans', data.engagement.id] }), queryClient.invalidateQueries({ queryKey: ['dependency-plan'] }), queryClient.invalidateQueries({ queryKey: ['work-readiness'] })]);
  }
  return <Modal title={view === 'compose' ? 'Propose dependency change' : typeof view === 'object' ? 'Review plan revision' : 'Dependency plans'} description="A reviewed ordering change is separate from accepting a deliverable or starting work." onClose={onClose} className="dependency-plans-modal">
    {query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : !query.isFetchedAfterMount || !query.data ? <Loading text="Checking plan access…" /> : typeof view === 'object' ? <PlanReview key={view.id} revisionId={view.id} acceptedRevisionId={query.data.acceptedRevisionId} data={data} actor={actor} onBack={() => setView('history')} onDecided={async () => { await refreshed(); if (mounted.current) onNotice('Plan decision recorded. Work has not been made Ready.'); }} /> : view === 'compose' ? actor.kind !== 'human' ? <p className="info-notice">An authorized human must propose dependency changes.</p> : <DependencyPlanEditor data={data} {...(initialWorkId ? { initialWorkId } : {})} acceptedRevisionId={query.data.acceptedRevisionId} latestAcceptedRevisionId={query.data.acceptedRevisionId} onClose={() => setView('history')} onSubmit={async (input) => {
      const result = readPlan(await api<unknown>(`/api/engagements/${data.engagement.id}/dependency-plans`, { method: 'POST', body: CreateDependencyPlanSchema.parse(input) }), data.engagement.id);
      const confirmed = readPlan(await api<unknown>(`/api/dependency-plans/${result.revision.id}`), data.engagement.id);
      if (confirmed.revision.digest !== result.revision.digest) throw new Error('The proposal confirmation does not match the recorded revision.');
      await refreshed(); if (mounted.current) { setView({ id: result.revision.id }); onNotice('Dependency plan proposed. A separate human decision is required.'); }
    }} /> : <>
      <div className="dependency-plan-toolbar"><p>Only authorized existing work can be included.</p><button className="button primary small" disabled={actor.kind !== 'human'} onClick={() => setView('compose')}><Plus size={14} />Propose dependency change</button></div>
      <div className="dependency-plan-history">{visiblePlans.map((detail) => <article className="dependency-plan-card" key={detail.revision.id}><div className="dependency-plan-card-meta"><span>{detail.decision ? detail.decision.outcome === 'accepted' ? query.data.acceptedRevisionId === detail.revision.id ? 'Current accepted revision' : 'Accepted revision' : 'Rejected revision' : 'Proposed revision'}</span><span>{dateTime(detail.revision.createdAt)}</span></div><h3>Dependency plan revision {detail.revision.revision}</h3><p>{detail.revision.reason}</p><p className="field-help">Proposed by {data.members.find((member) => member.id === detail.revision.createdBy.id)?.name ?? 'Authorized human'} · Human</p><button className="button secondary small" onClick={() => setView({ id: detail.revision.id })}>Review plan revision</button></article>)}</div>
      {!visiblePlans.length ? <p className="section-empty">No dependency plans are available in this view. Propose an ordering change for work you can access.</p> : null}
    </>}
  </Modal>;
}

function PlanReview({ revisionId, acceptedRevisionId, data, actor, onBack, onDecided }: { revisionId: string; acceptedRevisionId: string | null; data: EngagementData; actor: Actor; onBack: () => void; onDecided: () => Promise<void> }) {
  const [outcome, setOutcome] = useState<'accepted' | 'rejected'>('accepted');
  const [reason, setReason] = useState('');
  const [confirmedDigest, setConfirmedDigest] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [checking, setChecking] = useState(false);
  const latestReview = useRef({ data, actor, acceptedRevisionId });
  latestReview.current = { data, actor, acceptedRevisionId };
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const query = useQuery({ queryKey: ['dependency-plan', revisionId], refetchOnMount: 'always', queryFn: async ({ signal }) => {
    const detail = readPlan(await api<unknown>(`/api/dependency-plans/${revisionId}`, { signal }), data.engagement.id);
    if (detail.revision.id !== revisionId) throw new Error('The returned plan does not match this review.');
    return detail;
  } });
  const detail = query.data;
  const stale = Boolean(detail && planChanged(detail, data, acceptedRevisionId));
  const unavailable = detail && !planIsReadable(detail, data);
  async function refreshRecordedRevision() {
    if (pending || query.isFetching || !detail) return;
    const expectedDigest = detail.revision.digest;
    const refreshed = await query.refetch();
    if (!mounted.current) return;
    if (refreshed.error || !refreshed.data || refreshed.data.revision.id !== revisionId || refreshed.data.revision.digest !== expectedDigest || !planIsReadable(refreshed.data, data)) {
      setError('The exact recorded revision could not be refreshed under current access. Return to plan history before trying again.');
      return;
    }
    setAttempted(false); setConfirmedDigest(null); setError('');
  }
  async function decide(event: React.FormEvent) {
    event.preventDefault();
    if (!detail || detail.decision || unavailable || pending || attempted || actor.kind !== 'human' || confirmedDigest !== detail.revision.digest || !reason.trim() || (outcome === 'accepted' && stale)) return;
    const input = DecideDependencyPlanSchema.parse({ expectedRevisionDigest: confirmedDigest, outcome, reason });
    setPending(true); setChecking(true); setAttempted(true); setError('');
    try {
      // Background refresh must not cancel a click. Keep its exact consent while
      // waiting for the current authorized immutable revision before dispatch.
      const checked = await query.refetch({ cancelRefetch: false });
      if (!mounted.current) return;
      const latest = latestReview.current;
      if (checked.error || !checked.data) throw new Error('The exact plan revision could not be checked. No decision was sent.');
      if (checked.data.revision.id !== revisionId || checked.data.revision.digest !== input.expectedRevisionDigest || checked.data.decision || !planIsReadable(checked.data, latest.data) || latest.actor.kind !== 'human' || latest.actor.id !== actor.id || (input.outcome === 'accepted' && planChanged(checked.data, latest.data, latest.acceptedRevisionId))) throw new Error('The reviewed plan or its current sources changed. No decision was sent.');
      setChecking(false);
      const receipt = readPlan(await api<unknown>(`/api/dependency-plans/${revisionId}/decisions`, { method: 'POST', body: input }), data.engagement.id);
      if (receipt.revision.id !== revisionId || receipt.revision.digest !== confirmedDigest || receipt.decision?.outcome !== outcome) throw new Error('The recorded decision did not match this exact plan review.');
      const fresh = readPlan(await api<unknown>(`/api/dependency-plans/${revisionId}`), data.engagement.id);
      if (fresh.decision?.id !== receipt.decision.id) throw new Error('The decision could not be confirmed by an authorized read.');
      if (mounted.current) await onDecided();
    } catch (cause) { if (mounted.current) setError(`${errorMessage(cause)} Refresh the recorded revision before making another decision.`); }
    finally { if (mounted.current) { setPending(false); setChecking(false); } }
  }
  if (query.error || unavailable) return <ErrorNotice message={unavailable ? 'This complete plan is unavailable under current source access.' : errorMessage(query.error)} retry={() => { void query.refetch(); }} />;
  if (!query.isFetchedAfterMount || !detail) return <Loading text="Loading the exact plan revision…" />;
  const nodes = detail.revision.nodes.map((node) => dependencyPlanReviewNode(data.workItems.find((work) => work.id === node.workItemId)!, node));
  return <div className="dependency-plan-review"><button className="text-button" onClick={onBack}><ArrowLeft size={14} />Back to dependency plans</button><h3>Dependency plan revision {detail.revision.revision}</h3><p>{detail.revision.reason}</p><p className="field-help">Proposed by {data.members.find((member) => member.id === detail.revision.createdBy.id)?.name ?? 'Authorized human'} · Human · {dateTime(detail.revision.createdAt)}</p><details><summary>Immutable plan identity</summary><code>{detail.revision.id}</code><code>{detail.revision.digest}</code></details>
    <DependencyDraftDiff nodes={nodes} data={data} /><section className="dependency-plan-observations"><h3>Current prerequisite acceptance observations</h3><p className="field-help">These observations may change while this immutable proposal stays fixed. An unfinished predecessor does not prevent approval of its ordering edge; it prevents starting dependent work.</p><PrerequisiteObservations observations={detail.observations} data={data} /></section>
    {detail.decision ? <div className="info-notice" data-testid="dependency-plan-decision"><div><strong>Plan {detail.decision.outcome}</strong><p>{data.members.find((member) => member.id === detail.decision?.actor.id)?.name ?? 'Authorized human'} · Human · {detail.decision.reason}</p>{detail.decision.outcome === 'accepted' ? <><p>Work has not been made Ready by this decision.</p><ul>{detail.decision.applied.map((item) => <li key={item.workItemId}>{data.workItems.find((work) => work.id === item.workItemId)?.title ?? 'Work'} · work v{item.workRevision}, business plan v{item.planRevision}</li>)}</ul></> : null}</div></div> : <form className="stack-form" onSubmit={(event) => { void decide(event); }}><label>Plan decision<select value={outcome} disabled={pending || attempted} onChange={(event) => { setOutcome(event.target.value as typeof outcome); setConfirmedDigest(null); }}><option value="accepted">Accept this plan revision</option><option value="rejected">Reject this plan revision</option></select></label><label>Plan decision reason<textarea required rows={3} maxLength={8000} value={reason} disabled={pending || attempted} onChange={(event) => setReason(event.target.value)} /></label><label className="release-confirmation"><input type="checkbox" checked={confirmedDigest === detail.revision.digest} disabled={pending || attempted || actor.kind !== 'human' || (outcome === 'accepted' && stale)} onChange={(event) => setConfirmedDigest(event.target.checked ? detail.revision.digest : null)} /><span>I {outcome === 'accepted' ? 'approve' : 'reject'} this exact ordering change for all listed work.</span></label>{stale ? <ErrorNotice message="Work or the accepted plan changed since this proposal. Acceptance requires a new proposal; this immutable revision may still be rejected." /> : null}{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button type="button" className="button secondary" disabled={pending || query.isFetching} onClick={() => { void refreshRecordedRevision(); }}>Refresh recorded revision</button><button className="button primary" disabled={pending || attempted || actor.kind !== 'human' || !reason.trim() || confirmedDigest !== detail.revision.digest || (outcome === 'accepted' && stale)}><Check size={14} />{checking ? 'Checking revision…' : pending ? 'Recording decision…' : 'Record plan decision'}</button></div></form>}
  </div>;
}
