import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Bot, Clock3, RefreshCw } from 'lucide-react';
import {
  CreateDocumentSuggestionRequestSchema, DocumentSuggestionListSchema, DocumentSuggestionRequestReceiptSchema,
  type Actor, type DocumentSuggestionDetail, type SharedDocument, type WorkItem,
} from '@coform/contracts';
import { PrerequisiteReview, prerequisiteCommand, usePrerequisiteReview } from './WorkPrerequisites';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, ErrorNotice, Loading, Modal, statusLabels } from './components';
import { ConditionText, currentConditions } from './Conditions';
import type { ProposalSelection } from './document-proposals';
import { suggestionRequestState, suggestionWorkIssue } from './document-suggestion-requests';
import { focusProposalCard } from './proposal-navigation';

type SaveState = { dirty: boolean; confirmed: boolean; revision: number };
type Props = {
  document: SharedDocument; data: EngagementData; actor: Actor; live: boolean; saveState: SaveState;
  selection: ProposalSelection | null; onCloseSelection: () => void;
  refresh: () => Promise<void>; onNotice: (message: string) => void; onSelectWork: (work: WorkItem) => void;
};

export function DocumentSuggestionRequests({ document, data, actor, live, saveState, selection, onCloseSelection, refresh, onNotice, onSelectWork }: Props) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['document-suggestion-requests', document.id], retry: false, staleTime: 0,
    queryFn: async () => {
      const result = DocumentSuggestionListSchema.parse(await api<unknown>(`/api/documents/${document.id}/suggestion-requests`));
      if (result.requests.some((entry) => entry.target.documentId !== document.id)) throw new Error('The request history belongs to a different document.');
      return result;
    },
    refetchInterval: (state) => state.state.error ? false : state.state.data?.requests.some((entry) => entry.run?.status === 'running' || suggestionRequestState(entry).label === 'Awaiting admission') ? 5_000 : false,
  });
  // Source revocation must also remove cached instruction/selection text and an open dialog.
  if (query.error) return <section className="document-agent-requests"><ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /></section>;
  const requests = [...(query.data?.requests ?? [])].sort((left, right) => right.target.createdAt.localeCompare(left.target.createdAt));
  async function updated(targetId: string) {
    await Promise.all([client.invalidateQueries({ queryKey: ['document-suggestion-requests', document.id] }), refresh()]);
    const current = client.getQueryState(['document-suggestion-requests', document.id]);
    const history = client.getQueryData<{ requests: DocumentSuggestionDetail[] }>(['document-suggestion-requests', document.id]);
    if (current?.error || !history?.requests.some((entry) => entry.target.id === targetId)) throw new Error('The request was recorded, but its current source access could not be revalidated.');
  }
  return <section className="document-agent-requests" aria-labelledby="document-agent-requests-title">
    <div className="suggestions-heading"><div><h3 id="document-agent-requests-title"><Bot size={17} />Agent requests <span>{requests.length}</span></h3><p>Assigned work can produce a suggestion for human review.</p></div><button type="button" className="icon-button" aria-label="Refresh agent requests" disabled={query.isFetching} onClick={() => { void query.refetch(); }}><RefreshCw size={15} /></button></div>
    {query.isPending ? <Loading text="Loading recorded agent requests…" /> : requests.length ? <div className="agent-request-list">{requests.map((detail) => <SuggestionRequestCard key={detail.target.id} detail={detail} data={data} onSelectWork={onSelectWork} />)}</div> : <p className="suggestions-empty">Select saved text, then choose Ask assigned agent. A human reviews the resulting proposal before applying it.</p>}
    {selection && query.data ? <RequestSuggestion key={`${selection.baseRevision}:${JSON.stringify(selection.anchor.start)}`} document={document} selection={selection} data={data}
      allowed={actor.kind === 'human' && live && saveState.confirmed && !saveState.dirty && saveState.revision === selection.baseRevision && !query.isFetching}
      savedBaseCurrent={saveState.revision === selection.baseRevision} onClose={onCloseSelection} updated={updated} onNotice={onNotice} onSelectWork={onSelectWork} /> : null}
  </section>;
}

export function SuggestionRequestCard({ detail, data, onSelectWork }: { detail: DocumentSuggestionDetail; data: EngagementData; onSelectWork: (work: WorkItem) => void }) {
  const { target, workItem, run } = detail;
  const state = suggestionRequestState(detail);
  const agent = data.members.find((member) => member.id === target.assignee.id);
  const requester = data.members.find((member) => member.id === target.requestedBy.id);
  const proposalId = state.label === 'Proposal recorded' ? run?.outputProposalId : undefined;
  return <article className="agent-request-card" data-testid={`suggestion-request-${target.id}`}>
    <div className="suggestion-card-heading"><div><strong>{agent?.name ?? 'Former agent'} <span className="agent-label">Agent</span></strong><span>Requested by {requester?.name ?? 'Former member'} · Human · {dateTime(target.createdAt)}</span></div><span className={`status-badge status-${state.tone}`}>{state.label}</span></div>
    <button type="button" className="text-button agent-request-work" onClick={() => onSelectWork(workItem)}>{workItem.title}<ArrowUpRight size={13} /></button>
    <p className="agent-request-instruction"><strong>Instruction</strong>{target.instruction}</p>
    <p className="agent-request-state" role="status">{state.description}</p>
    <details className="agent-request-target"><summary>Selected text · saved draft v{target.baseRevision}</summary><blockquote>{target.anchor.expectedText}</blockquote><p>Captured for work revision {target.workRevision}. Current work: {statusLabels[workItem.status]} · revision {workItem.revision}.</p></details>
    {proposalId ? <Link className="button secondary small agent-request-output" to="/" search={{ engagement: target.scope.engagementId, channel: '', view: 'documents' }} hash={`document=${encodeURIComponent(target.documentId)}&proposal=${encodeURIComponent(proposalId)}`} onClick={() => { focusProposalCard(proposalId); }}>Review recorded proposal<ArrowUpRight size={13} /></Link> : null}
  </article>;
}

function RequestSuggestion({ document, selection, data, allowed, savedBaseCurrent, onClose, updated, onNotice, onSelectWork }: {
  document: SharedDocument; selection: ProposalSelection; data: EngagementData; allowed: boolean; savedBaseCurrent: boolean;
  onClose: () => void; updated: (targetId: string) => Promise<void>; onNotice: (message: string) => void; onSelectWork: (work: WorkItem) => void;
}) {
  const [viewedWork, setViewedWork] = useState<{ id: string; revision: number } | null>(() => {
    const linked = data.workItems.find((item) => item.id === document.workItemId);
    return linked && !suggestionWorkIssue(linked, data) ? { id: linked.id, revision: linked.revision } : null;
  });
  const [instruction, setInstruction] = useState('');
  const [pending, setPending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const work = data.workItems.find((item) => item.id === viewedWork?.id);
  const prerequisiteReview = usePrerequisiteReview(work, data);
  const options = data.workItems.filter((item) => item.executionKind !== 'engineering' && item.assignee.kind === 'agent');
  const changed = Boolean(viewedWork && (!work || work.revision !== viewedWork.revision));
  const issue = changed ? 'The work changed while this dialog was open. Close it and select the current saved text again.' : work ? suggestionWorkIssue(work, data) : undefined;
  const conditions = work ? currentConditions(work, data) : [];
  const agent = data.members.find((member) => member.id === work?.assignee.id);
  const request = CreateDocumentSuggestionRequestSchema.safeParse({ ...selection, workItemId: viewedWork?.id, expectedWorkRevision: viewedWork?.revision, instruction });
  const canSubmit = allowed && prerequisiteReview.allowed && !issue && !pending && !attempted && request.success;
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!canSubmit || !request.success) return;
    setPending(true); setAttempted(true); setError('');
    try {
      const result = DocumentSuggestionRequestReceiptSchema.parse(await api<unknown>(`/api/documents/${document.id}/suggestion-requests`, { method: 'POST', body: { ...request.data, ...prerequisiteCommand(prerequisiteReview) } }));
      if (result.target.documentId !== document.id || result.target.workItemId !== request.data.workItemId || result.target.workRevision !== request.data.expectedWorkRevision + 1 || result.target.baseRevision !== selection.baseRevision || result.target.baseStateDigest !== selection.baseStateDigest || result.target.instruction !== instruction) throw new Error('The request receipt did not match the selected document and work revision.');
      await updated(result.target.id);
      if (mounted.current) { onNotice('Agent request recorded. Its execution and any resulting proposal appear in this document.'); onClose(); }
    } catch (cause) { if (mounted.current) setError(`${errorMessage(cause)} Close this dialog and refresh agent requests to check for a recorded request before starting another.`); }
    finally { if (mounted.current) setPending(false); }
  }
  return <Modal title="Ask the assigned agent" description="Request a plain-text replacement for this exact saved selection." onClose={onClose}>
    <form className="stack-form agent-request-form" onSubmit={(event) => { void submit(event); }}>
      <div className="suggestion-original"><span className="eyebrow">SELECTED TEXT · SAVED v{selection.baseRevision}</span><blockquote>{selection.anchor.expectedText}</blockquote></div>
      <label>Assigned document work<select autoFocus value={viewedWork?.id ?? ''} disabled={pending || attempted} onChange={(event) => { const selected = options.find((item) => item.id === event.target.value); setViewedWork(selected ? { id: selected.id, revision: selected.revision } : null); }}><option value="">Choose work for this request</option>{options.map((item) => <option key={item.id} value={item.id}>{item.title} · {statusLabels[item.status]}</option>)}</select></label>
      {!options.length ? <p className="field-help">Create document work in Board, assign it to an agent, and select accepted business conditions.<Link to="/" search={{ engagement: data.engagement.id, channel: '', view: 'board' }} onClick={onClose}>Open Board<ArrowUpRight size={12} /></Link></p> : null}
      {work ? <div className="agent-request-work-summary"><p><strong>{agent?.name ?? 'Assigned agent'}</strong> <span className="agent-label">Agent</span> · viewed work revision {viewedWork?.revision}</p><p className="field-help">{issue ?? 'This request records a new ready work revision. Execution still requires current permission, capacity, and a configured provider.'}</p><button type="button" className="text-button" disabled={pending} onClick={() => { onClose(); onSelectWork(work); }}>Open work details<ArrowUpRight size={12} /></button></div> : null}
      {conditions.length ? <details className="agent-request-conditions"><summary>Selected accepted conditions · {conditions.length}</summary>{conditions.map(({ version }) => <ConditionText key={version.id} version={version} data={data} />)}</details> : null}
      <PrerequisiteReview review={prerequisiteReview} work={work} data={data} disabled={pending || attempted || changed} />
      <p className="field-help">Accepted conditions and inputs must be independent of this target draft.</p>
      <label>Instruction<textarea required rows={3} maxLength={8000} value={instruction} disabled={pending || attempted} onChange={(event) => setInstruction(event.target.value)} placeholder="Describe the change you want the agent to suggest." /></label>
      <div className="info-notice"><Clock3 size={16} /><span>Existing document allowance: up to 120 seconds and one execution attempt. The full runtime allowance is charged only at dispatch. Provider charges may remain unknown.</span></div>
      <p className="field-help">The assigned agent produces a proposal. A human separately decides whether to apply it. The draft and any accepted work candidate stay unchanged by this request.</p>
      {!savedBaseCurrent ? <p className="agent-request-warning" role="status">The saved draft changed. Close this dialog and select the current text again.</p> : !allowed ? <p className="field-help" role="status">Wait for current access and durable save confirmation.</p> : null}
      {error ? <ErrorNotice message={error} /> : null}
      <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>{attempted ? 'Close' : 'Cancel'}</button><button className="button primary" disabled={!canSubmit}>{pending ? 'Recording request…' : 'Start suggestion request'}<Bot size={14} /></button></div>
    </form>
  </Modal>;
}
