import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearch } from '@tanstack/react-router';
import { z } from 'zod';
import { BudgetProjectionSchema, CreateDelegationProposalSchema, DelegationDetailSchema, documentProfiles, type Actor, type DelegationDetail, type DocumentProfile, type WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, ErrorNotice } from './components';
import { CreationIntent } from './creation-intent';
import { creationRecovery } from './creation-recovery';
import './work-delegation.css';

type ChildDraft = { title: string; objective: string; assigneeId: string; documentProfile: DocumentProfile };
type Draft = { revision: number; children: ChildDraft[]; costMinor: string; runtimeSeconds: string; generations: string; concurrency: string; minutes: string; reason: string };
type Recovery = { draft: Draft; command: { intent: CreationIntent<unknown>; description: string; error: string } | null };
const responseSchema = z.strictObject({ delegations: z.array(DelegationDetailSchema) });
const childDraft = (assigneeId: string): ChildDraft => ({ title: '', objective: '', assigneeId, documentProfile: 'discovery@1' });

export function WorkDelegation({ work, data, actor, refresh }: { work: WorkItem; data: EngagementData; actor: Actor; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(Boolean(work.delegationBinding));
  const agents = data.members.filter(value => value.kind === 'agent');
  const recoveryKey = { actorId: actor.id, engagementId: data.engagement.id, form: `delegation:${work.id}` };
  const [recovery] = useState(() => creationRecovery<Recovery>(recoveryKey, () => ({ draft: { revision: work.revision, children: [childDraft(agents[0]?.id ?? '')], costMinor: '', runtimeSeconds: '480', generations: '4', concurrency: '2', minutes: '30', reason: '' }, command: null })));
  const [draft, setDraft] = useState(recovery.draft);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(recovery.command?.error ?? '');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const query = useQuery({ queryKey: ['delegations', work.id, work.revision], enabled: open,
    queryFn: async ({ signal }) => responseSchema.parse(await api(`/api/work-items/${encodeURIComponent(work.id)}/delegations`, { signal })), refetchOnMount: 'always', staleTime: 0 });
  const refetchDelegation = query.refetch;
  useEffect(() => { if (open) void refetchDelegation({ cancelRefetch: false }); }, [data.watermark, open, refetchDelegation]);
  const budget = useQuery({ queryKey: ['budget', data.engagement.id], enabled: open && !work.delegationBinding,
    queryFn: async ({ signal }) => BudgetProjectionSchema.parse(await api(`/api/engagements/${encodeURIComponent(data.engagement.id)}/budget`, { signal })), staleTime: 10_000 });
  const locked = pending || recovery.command !== null;
  const currentRead = query.isFetchedAfterMount && !query.isFetching && !query.error && Boolean(query.data);
  const eligible = !work.delegationBinding && work.assignee.kind === 'agent' && Boolean(work.businessBinding) && !['running', 'cancelled', 'failed'].includes(work.status);
  const currentMandate = query.data?.delegations.some(value => value.mandate && !value.revocation && Date.parse(value.proposal.expiresAt) > Date.now());
  function update(next: Partial<Draft>) { recovery.draft = { ...recovery.draft, ...next }; setDraft(recovery.draft); }
  function updateChild(index: number, next: Partial<ChildDraft>) { update({ children: draft.children.map((child, position) => position === index ? { ...child, ...next } : child) }); }
  async function resolve(command: NonNullable<Recovery['command']>) {
    setPending(true); setError('');
    try {
      await command.intent.execute();
      await refresh();
      const projection = await query.refetch(); if (projection.error) throw projection.error;
      recovery.command = null;
    } catch (cause) {
      command.error = errorMessage(cause);
      if (!command.intent.uncertain && command.intent.saved === undefined) recovery.command = null;
      if (mounted.current) setError(command.error);
    } finally { if (mounted.current) setPending(false); }
  }
  async function send(path: string, body: unknown, description: string) {
    if (locked) return;
    const command = { intent: new CreationIntent<unknown>(path, body), description, error: '' };
    recovery.command = command; await resolve(command);
  }
  async function propose() {
    try {
      const input = CreateDelegationProposalSchema.parse({ expectedParentRevision: draft.revision, children: draft.children, limits: { costMinor: Number(draft.costMinor), runtimeSeconds: Number(draft.runtimeSeconds), generations: Number(draft.generations), concurrency: Number(draft.concurrency) }, expiresAt: new Date(Date.now() + Number(draft.minutes) * 60_000).toISOString(), reason: draft.reason });
      await send(`/api/work-items/${encodeURIComponent(work.id)}/delegations`, input, 'Save this exact delegation proposal');
    } catch (cause) { setError(errorMessage(cause)); }
  }
  const currency = budget.data?.budget.currency;
  return <details className="work-delegation" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{work.delegationBinding ? 'Reviewed parent delegation' : 'Delegate specialist work'}</summary>
    {open ? <div className="delegation-content">
      <p>Review one level of up to four document specialists. Each child allows one dispatched attempt. Approval creates proposed tasks; start each task explicitly. Children inherit this parent’s review policy, and each output needs acceptance under that policy.</p>
      {recovery.command ? <div className="info-notice" role="status"><strong>{recovery.command.intent.saved !== undefined ? 'Change saved; refresh pending' : 'Request result unconfirmed'}</strong><p>{recovery.command.description}. The original request is retained before another change can start.</p><button className="button secondary small" type="button" disabled={pending} onClick={() => { if (recovery.command) void resolve(recovery.command); }}>{pending ? 'Checking…' : recovery.command.intent.saved !== undefined ? 'Refresh saved result' : 'Retry original request'}</button></div> : null}
      {error ? <ErrorNotice message={error} /> : null}
      {query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : query.isPending ? <p role="status">Loading reviewed delegation…</p> : null}
      {!query.error ? query.data?.delegations.map(detail => <DelegationCard key={detail.proposal.id} detail={detail} work={work} data={data} disabled={locked || !currentRead} send={send} />) : null}
      {!work.delegationBinding && !eligible ? <p className="field-help">Choose an agent assignee and accepted business conditions on a parent task without active execution before proposing specialist work.</p> : null}
      {eligible && !currentMandate && !query.error ? <details className="delegation-create"><summary>Propose a delegation</summary><form onSubmit={event => { event.preventDefault(); void propose(); }}>
        <p className="field-help">Parent revision {draft.revision}. Children inherit these accepted conditions and selected source versions. No private agent session is included.</p>
        {draft.revision !== work.revision ? <p className="info-notice">The parent changed. Review the current task before <button type="button" className="text-button" disabled={locked} onClick={() => update({ revision: work.revision })}>using parent revision {work.revision}</button>.</p> : null}
        <fieldset disabled={locked}><legend>Specialist tasks</legend>{draft.children.map((child, index) => <fieldset key={index} className="delegation-child"><legend>Specialist {index + 1}</legend>
          <label>Task title<input required maxLength={240} value={child.title} onChange={event => updateChild(index, { title: event.target.value })} /></label>
          <label>Objective<textarea required maxLength={20_000} value={child.objective} onChange={event => updateChild(index, { objective: event.target.value })} /></label>
          <label>Agent<select required value={child.assigneeId} onChange={event => updateChild(index, { assigneeId: event.target.value })}><option value="">Choose an agent</option>{agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>
          <label>Document profile<select value={child.documentProfile} onChange={event => updateChild(index, { documentProfile: event.target.value as DocumentProfile })}>{Object.entries(documentProfiles).map(([id, profile]) => <option key={id} value={id}>{profile.label}</option>)}</select></label>
          {draft.children.length > 1 ? <button type="button" className="text-button" onClick={() => update({ children: draft.children.filter((_, position) => position !== index) })}>Remove specialist {index + 1}</button> : null}
        </fieldset>)}<button type="button" className="button secondary small" disabled={draft.children.length >= 4} onClick={() => update({ children: [...draft.children, childDraft(agents[0]?.id ?? '')] })}>Add specialist</button></fieldset>
        {budget.error ? <ErrorNotice message={errorMessage(budget.error)} retry={() => { void budget.refetch(); }} /> : null}
        <fieldset className="delegation-limits" disabled={locked}><legend>Shared allowance</legend>
          <label>Money cap ({currency ?? 'currency loading'} minor units)<input type="number" required min="0" max={Number.MAX_SAFE_INTEGER} step="1" value={draft.costMinor} onChange={event => update({ costMinor: event.target.value })} /></label>
          <label>Runtime cap (seconds)<input type="number" required min="120" max="480" step="1" value={draft.runtimeSeconds} onChange={event => update({ runtimeSeconds: event.target.value })} /></label>
          <label>Total attempts<input type="number" required min="1" max="4" step="1" value={draft.generations} onChange={event => update({ generations: event.target.value })} /></label>
          <label>Simultaneous executions<input type="number" required min="1" max="4" step="1" value={draft.concurrency} onChange={event => update({ concurrency: event.target.value })} /></label>
          <label>Expires after (minutes)<input type="number" required min="1" max="60" step="1" value={draft.minutes} onChange={event => update({ minutes: event.target.value })} /></label>
        </fieldset>
        <p className="field-help">A shared cap reserves no capacity in advance. Each start also needs available engagement allowance. A dispatched child consumes its full 120-second allowance and one attempt; uncertain charges retain their holds.</p>
        <label>Proposal reason<textarea required maxLength={2000} disabled={locked} value={draft.reason} onChange={event => update({ reason: event.target.value })} /></label>
        <button type="submit" className="button primary" disabled={locked || !currentRead || !currency || Boolean(budget.error) || draft.revision !== work.revision}>Save proposal for review</button>
      </form></details> : null}
    </div> : null}
  </details>;
}

function DelegationCard({ detail, work, data, disabled, send }: { detail: DelegationDetail; work: WorkItem; data: EngagementData; disabled: boolean; send: (path: string, body: unknown, description: string) => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [stopReason, setStopReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const labelId = useId();
  const parent = data.workItems.find(value => value.id === detail.proposal.parent.id);
  const isParent = work.id === detail.proposal.parent.id;
  const fresh = Boolean(parent && parent.revision === detail.proposal.parent.revision && Date.parse(detail.proposal.expiresAt) > Date.now());
  return <section className="delegation-card" aria-labelledby={labelId}><h3 id={labelId}>{detail.mandate ? 'Reviewed specialist mandate' : 'Delegation proposal'}</h3>
    <DelegationEvidence detail={detail} data={data} renderTask={task => <DelegationTaskLink work={task} />} />
    {!isParent && parent ? <DelegationTaskLink work={parent}>Open parent task</DelegationTaskLink> : null}
    {isParent && !detail.decision ? <form onSubmit={event => { event.preventDefault(); void send(`/api/delegations/${encodeURIComponent(detail.proposal.id)}/decision`, { expectedDigest: detail.proposal.digest, outcome: 'accepted', reason }, 'Approve these exact proposed children'); }}>
      {!fresh ? <p className="info-notice">The parent changed or this proposal expired. Prepare a fresh proposal before approval.</p> : null}
      <label>Decision reason<textarea required disabled={disabled} value={reason} maxLength={2000} onChange={event => setReason(event.target.value)} /></label>
      <label className="release-confirmation"><input type="checkbox" checked={confirmed} disabled={disabled || !fresh} onChange={event => setConfirmed(event.target.checked)} /><span>I reviewed these exact child tasks, source versions, shared limits, and expiry. Each child needs a separate explicit start.</span></label>
      <div className="delegation-actions"><button type="submit" className="button primary small" disabled={disabled || !fresh || !confirmed || !reason.trim()}>Approve proposed tasks</button><button type="button" className="button secondary small" disabled={disabled || !reason.trim()} onClick={() => { void send(`/api/delegations/${encodeURIComponent(detail.proposal.id)}/decision`, { expectedDigest: detail.proposal.digest, outcome: 'rejected', reason }, 'Reject this delegation proposal'); }}>Reject proposal</button></div>
    </form> : null}
    {isParent && detail.mandate && !detail.revocation ? <form onSubmit={event => { event.preventDefault(); if (detail.mandate) void send(`/api/delegation-mandates/${encodeURIComponent(detail.mandate.id)}/revoke`, { expectedDigest: detail.mandate.digest, reason: stopReason }, 'Stop the parent mandate and fence its descendants'); }}><label>Stop reason<textarea required maxLength={2000} disabled={disabled} value={stopReason} onChange={event => setStopReason(event.target.value)} /></label><button type="submit" className="button secondary small" disabled={disabled || !stopReason.trim()}>Stop all delegated execution</button><p className="field-help">Completed outputs remain in history. Unknown provider charges and consumed runtime remain accounted for.</p></form> : null}
  </section>;
}

export function DelegationEvidence({ detail, data, renderTask }: { detail: DelegationDetail; data: Pick<EngagementData, 'members' | 'artifacts' | 'workItems'>; renderTask?: (work: WorkItem) => ReactNode }) {
  const { proposal, decision, usage } = detail;
  return <><p><strong>{proposal.parent.title}</strong> · parent revision {proposal.parent.revision}</p><p className="field-help">{detail.revocation ? 'Stopped' : decision?.outcome === 'rejected' ? 'Rejected' : detail.mandate ? 'Approved; explicit child starts required' : 'Awaiting human review'} · expires {dateTime(proposal.expiresAt)}</p>
    <ol className="delegation-nodes">{proposal.children.map(node => { const work = data.workItems.find(value => value.id === node.workItemId); return <li key={node.nodeId}><strong>{node.title}</strong><p>{node.objective}</p><p className="field-help">{data.members.find(value => value.id === node.assignee.id)?.name ?? 'Authorized specialist'} · {documentProfiles[node.documentProfile].label}{work ? ` · ${work.status}` : ''}</p>{work && renderTask ? renderTask(work) : null}</li>; })}</ol>
    <dl className="delegation-totals"><div><dt>Money allowance</dt><dd>{usage ? `${usage.costMinor} / ` : ''}{proposal.limits.costMinor} {proposal.currency} minor units</dd></div><div><dt>Runtime allowance</dt><dd>{usage ? `${usage.runtimeSeconds} / ` : ''}{proposal.limits.runtimeSeconds} seconds</dd></div><div><dt>Execution attempts</dt><dd>{usage ? `${usage.generations} / ` : ''}{proposal.limits.generations}</dd></div><div><dt>Active executions</dt><dd>{usage ? `${usage.concurrency} / ` : ''}{proposal.limits.concurrency}</dd></div></dl>
    <p className="field-help">This shared cap provides no entitlement to future engagement capacity. Each dispatched child uses its full admitted allowance; reported overages and uncertain holds remain included.</p>
    {usage?.unknownMoney ? <p className="info-notice">{usage.unknownMoney} provider {usage.unknownMoney === 1 ? 'charge remains' : 'charges remain'} unknown. The monetary holds are retained.</p> : null}
    <details><summary>Reviewed sources and exact identity</summary><p>Proposal <code>{proposal.id}</code></p><p>Digest <code>{proposal.digest}</code></p><ul>{proposal.inputArtifacts.map(source => <li key={source.id}>{data.artifacts.find(value => value.id === source.id)?.sourceLabel ?? 'Authorized source version'} <code>{source.id}</code><code>{source.digest}</code></li>)}</ul><p>Proposal reason: {proposal.reason}</p>{decision ? <p>Human decision: {decision.reason}</p> : null}{detail.revocation ? <p>Stop reason: {detail.revocation.reason}</p> : null}</details>
  </>;
}
function DelegationTaskLink({ work, children = 'Open specialist task' }: { work: WorkItem; children?: ReactNode }) {
  const location = useLocation(); const search = useSearch({ from: '/' }); const hash = new URLSearchParams(location.hash); hash.set('work', work.id);
  return <Link className="text-button" to="/" search={search} hash={hash.toString()} resetScroll={false} aria-label={`Open task: ${work.title}`}>{children}</Link>;
}
