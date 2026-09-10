import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from '@tanstack/react-router';
import { Check, MessageSquarePlus, RefreshCw, X } from 'lucide-react';
import {
  CreateDocumentProposalSchema, DocumentProposalDetailSchema, DocumentProposalListSchema,
  LiveDocumentProposalSchema, type Actor, type ActorRef, type DocumentProposalDetail,
} from '@coform/contracts';
import { api, errorMessage } from './api';
import { dateTime, ErrorNotice, Loading, Modal } from './components';
import type { ProposalSelection } from './document-proposals';
import { focusProposalCard } from './proposal-navigation';

type SaveState = { dirty: boolean; confirmed: boolean; revision: number };
type Props = {
  documentId: string; actor: Actor; members: Actor[]; live: boolean; saveState: SaveState;
  selection: ProposalSelection | null; onCloseSelection: () => void;
  refresh: () => Promise<void>; onNotice: (message: string) => void;
};
const statusLabels = { pending: 'Pending', applied: 'Applied', rejected: 'Rejected', stale: 'Stale' };
function person(actor: ActorRef, members: Actor[]): string {
  const name = members.find((member) => member.id === actor.id)?.name ?? actor.id;
  return `${name} · ${actor.kind === 'agent' ? 'Agent' : actor.kind === 'human' ? 'Human' : 'Service'}`;
}
function useMounted() {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return mounted;
}

export function DocumentSuggestions({ documentId, actor, members, live, saveState, selection, onCloseSelection, refresh, onNotice }: Props) {
  const client = useQueryClient();
  const location = useLocation();
  const linkedProposalId = new URLSearchParams(location.hash.replace(/^#/, '')).get('proposal');
  const focusedProposal = useRef<string | null>(null);
  const [decision, setDecision] = useState<{ id: string; outcome: 'apply' | 'reject' } | null>(null);
  const query = useQuery({
    queryKey: ['document-proposals', documentId], retry: false, staleTime: 0,
    queryFn: async () => {
      const result = DocumentProposalListSchema.parse(await api<unknown>(`/api/documents/${documentId}/proposals`));
      if (result.proposals.some((detail) => detail.proposal.documentId !== documentId)) throw new Error('The suggestion response belongs to a different document.');
      return result;
    },
  });
  const items = query.data?.proposals ?? [];
  const linkedProposal = items.find((item) => item.proposal.id === linkedProposalId);
  const selected = items.find((item) => item.proposal.id === decision?.id);
  const ready = live && saveState.confirmed && !saveState.dirty;
  useEffect(() => {
    if (!linkedProposalId) { focusedProposal.current = null; return; }
    if (!linkedProposal || query.error || focusedProposal.current === linkedProposalId) return;
    if (focusProposalCard(linkedProposalId)) focusedProposal.current = linkedProposalId;
  }, [linkedProposalId, linkedProposal, query.error]);
  async function updated() {
    await Promise.all([client.invalidateQueries({ queryKey: ['document-proposals', documentId] }), refresh()]);
    // A revoked source can fail the refresh even after a previously authorized
    // command committed. Never use that response to reopen sensitive modal data.
    if (client.getQueryState(['document-proposals', documentId])?.error) throw new Error('Document access could not be revalidated.');
  }
  // An authorization error hides cached proposal bodies and any open modal.
  if (query.error) return <section className="document-suggestions"><ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /></section>;
  return <section className="document-suggestions" aria-labelledby="document-suggestions-title">
    <div className="suggestions-heading"><div><h3 id="document-suggestions-title"><MessageSquarePlus size={17} />Suggestions <span>{items.length}</span></h3><p>Review a text replacement before it changes the shared draft.</p></div><button className="icon-button" aria-label="Refresh suggestions" disabled={query.isFetching} onClick={() => { void query.refetch(); }}><RefreshCw size={15} /></button></div>
    {query.isPending ? <Loading text="Loading document suggestions…" /> : !items.length ? <p className="suggestions-empty">{live ? 'Select saved text in the editor, then choose Suggest replacement.' : 'Enable live editing to select text and suggest a replacement.'}</p> : null}
    {linkedProposalId && !query.isPending && !query.isFetching && !linkedProposal ? <p className="field-help" role="status">The linked proposal is not available with your current access.</p> : null}
    {(['pending', 'applied', 'rejected', 'stale'] as const).map((status) => {
      const group = items.filter((item) => (item.decision?.outcome ?? 'pending') === status);
      if (!group.length) return null;
      const cards = group.map((detail) => <SuggestionCard key={detail.proposal.id} detail={detail} members={members} ready={ready && saveState.revision >= (detail.application?.after.revision ?? 0)} actor={actor} busy={query.isFetching}
        onDecide={(outcome) => setDecision({ id: detail.proposal.id, outcome })} />);
      return status === 'pending' ? <div className="suggestion-group" key={status}><h4>Pending <span>{group.length}</span></h4>{cards}</div>
        : <details className="suggestion-group suggestion-history" key={status}><summary>{statusLabels[status]} <span>{group.length}</span></summary>{cards}</details>;
    })}
    <p className="field-help">Applying a suggestion edits the draft. Accepting a document version, agreeing a business condition, and accepting work remain separate decisions.</p>
    {selection && query.data ? <CreateSuggestion key={`${selection.baseRevision}:${JSON.stringify(selection.anchor.start)}`} documentId={documentId} selection={selection}
      allowed={ready && actor.kind === 'human' && !query.isFetching} onClose={onCloseSelection} updated={updated} onNotice={onNotice} /> : null}
    {decision && selected ? <DecideSuggestion detail={selected} outcome={decision.outcome} members={members}
      allowed={actor.kind === 'human' && !query.isFetching && (decision.outcome === 'reject' || ready)} onClose={() => setDecision(null)} updated={updated} onNotice={onNotice} /> : null}
  </section>;
}

export function SuggestionPreview({ original, replacement }: { original: string; replacement: string }) {
  return <div className="suggestion-preview"><div><span className="eyebrow">ORIGINAL TEXT</span><blockquote>{original}</blockquote></div><div><span className="eyebrow">REPLACEMENT</span>{replacement ? <blockquote>{replacement}</blockquote> : <p className="suggestion-deletion">Delete the selected text</p>}</div></div>;
}

export function SuggestionCard({ detail, members, ready, actor, busy, onDecide }: {
  detail: DocumentProposalDetail; members: Actor[]; ready: boolean; actor: Actor; busy: boolean;
  onDecide: (outcome: 'apply' | 'reject') => void;
}) {
  const { proposal, decision, application } = detail;
  const status = decision?.outcome ?? 'pending';
  return <article className={`suggestion-card suggestion-${status}`} id={`proposal-${proposal.id}`} tabIndex={-1} data-testid={`proposal-${proposal.id}`}>
    <div className="suggestion-card-heading"><div><strong>Suggested by {person(proposal.author, members)}</strong><span>Saved draft v{proposal.baseRevision} · {dateTime(proposal.createdAt)}</span></div><span className={`suggestion-status ${status}`}>{statusLabels[status]}</span></div>
    <SuggestionPreview original={proposal.anchor.expectedText} replacement={proposal.replacement} />
    <p className="suggestion-reason"><strong>Reason</strong>{proposal.reason}</p>
    {decision ? <div className="suggestion-decision"><strong>{decision.outcome === 'applied' ? 'Applied' : decision.outcome === 'rejected' ? 'Rejected' : 'Apply attempt recorded'} by {person(decision.actor, members)}</strong><p>{decision.reason}</p>
      {application ? <p role="status">{ready ? `Applied to shared draft v${application.after.revision}.` : `Applied durably as v${application.after.revision} · waiting for the shared editor to confirm its current saved state.`} Content author: {person(application.author, members)}.</p> : null}
      {decision.outcome === 'stale' ? <p className="suggestion-stale-help">The original text, formatting, or position changed. This suggestion made no edit. Select the current text to create a new suggestion.</p> : null}
    </div> : <div className="suggestion-actions"><span className="field-help">{actor.kind !== 'human' ? 'A human must decide whether to apply or reject this suggestion.' : !ready ? 'Wait for a durably saved live draft before applying.' : 'Other edits can remain; the server will check this exact text anchor.'}</span><button className="button secondary small" disabled={busy || actor.kind !== 'human'} onClick={() => onDecide('reject')}><X size={13} />Reject</button><button className="button primary small" disabled={busy || actor.kind !== 'human' || !ready} onClick={() => onDecide('apply')}><Check size={13} />Apply to draft</button></div>}
  </article>;
}

function CreateSuggestion({ documentId, selection, allowed, onClose, updated, onNotice }: {
  documentId: string; selection: ProposalSelection; allowed: boolean; onClose: () => void;
  updated: () => Promise<void>; onNotice: (message: string) => void;
}) {
  const [replacement, setReplacement] = useState(selection.anchor.expectedText);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false); const [error, setError] = useState('');
  const mounted = useMounted();
  const request = CreateDocumentProposalSchema.safeParse({ ...selection, replacement, reason });
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!allowed || pending || !request.success) return;
    setPending(true); setError('');
    try {
      const response = await api<{ proposal: unknown }>(`/api/documents/${documentId}/proposals`, { method: 'POST', body: request.data });
      const proposal = LiveDocumentProposalSchema.parse(response.proposal);
      if (proposal.documentId !== documentId || proposal.baseRevision !== selection.baseRevision || proposal.baseStateDigest !== selection.baseStateDigest) throw new Error('The recorded suggestion did not match the selected saved version.');
      await updated();
      if (mounted.current) { onNotice('Suggestion recorded. The shared draft has not changed.'); onClose(); }
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { if (mounted.current) setPending(false); }
  }
  return <Modal title="Suggest a text replacement" description={`Based on the exact selection in durably saved draft v${selection.baseRevision}.`} onClose={onClose}>
    <form className="stack-form" onSubmit={(event) => { void submit(event); }}>
      <div className="suggestion-original"><span className="eyebrow">ORIGINAL TEXT · SAVED v{selection.baseRevision}</span><blockquote>{selection.anchor.expectedText}</blockquote></div>
      <label>Replacement text<textarea autoFocus rows={4} maxLength={2048} value={replacement} onChange={(event) => setReplacement(event.target.value)} /></label>
      <p className="field-help">Plain text keeps the original formatting. Leave this empty to suggest deleting the selection.</p>
      <label>Suggestion reason<textarea required rows={3} maxLength={20000} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Explain why this replacement helps." /></label>
      <details className="suggestion-live-preview"><summary>Preview replacement</summary><SuggestionPreview original={selection.anchor.expectedText} replacement={replacement} /></details>
      <p className="field-help">Your suggestion is attributed to your authenticated identity. Another edit may make its anchor stale; the server checks it before applying.</p>
      {error ? <ErrorNotice message={error} /> : null}
      <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Cancel</button><button className="button primary" disabled={!allowed || pending || !request.success || replacement === selection.anchor.expectedText}>{pending ? 'Recording…' : 'Record suggestion'}</button></div>
    </form>
  </Modal>;
}

function DecideSuggestion({ detail, outcome, members, allowed, onClose, updated, onNotice }: {
  detail: DocumentProposalDetail; outcome: 'apply' | 'reject'; members: Actor[]; allowed: boolean;
  onClose: () => void; updated: () => Promise<void>; onNotice: (message: string) => void;
}) {
  const [reason, setReason] = useState(''); const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false); const [error, setError] = useState('');
  const mounted = useMounted();
  const { proposal } = detail;
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!allowed || detail.decision || pending || !confirmed || !reason.trim()) return;
    setPending(true); setError('');
    try {
      const result = DocumentProposalDetailSchema.parse(await api<unknown>(`/api/document-proposals/${proposal.id}/decisions`, { method: 'POST', body: { expectedProposalDigest: proposal.digest, outcome, reason } }));
      if (result.proposal.id !== proposal.id || result.proposal.digest !== proposal.digest || !result.decision) throw new Error('The decision response did not match this suggestion.');
      await updated();
      if (mounted.current) {
        onNotice(result.decision.outcome === 'stale' ? 'The suggestion is stale. No edit was made; select the current text to suggest again.' : result.decision.outcome === 'applied' ? 'Suggestion applied to the durable draft. Waiting for shared editor confirmation.' : 'Suggestion rejected. The draft is unchanged.');
        onClose();
      }
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { if (mounted.current) setPending(false); }
  }
  return <Modal title={outcome === 'apply' ? 'Apply this suggestion to the draft' : 'Reject this suggestion'} description={`Suggested by ${person(proposal.author, members)} from saved draft v${proposal.baseRevision}.`} onClose={onClose}>
    <form className="stack-form" onSubmit={(event) => { void submit(event); }}>
      <SuggestionPreview original={proposal.anchor.expectedText} replacement={proposal.replacement} />
      <p className="suggestion-reason"><strong>Suggestion reason</strong>{proposal.reason}</p>
      <label>Suggestion decision reason<textarea autoFocus required rows={3} maxLength={20000} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <label className="check-label"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span>{outcome === 'apply' ? 'Apply this exact replacement to the shared draft if its original anchor is still valid.' : 'Reject this exact suggestion without changing the shared draft.'}</span></label>
      <p className="field-help">{outcome === 'apply' ? 'The proposer remains the content author. You will be recorded as the human who applied it. This does not accept a document version or complete work.' : 'The suggestion and this decision remain in document history.'}</p>
      {detail.decision ? <p className="info-notice">A decision has already been recorded for this suggestion. Close this dialog to read it.</p> : null}
      {error ? <ErrorNotice message={error} /> : null}
      <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Cancel</button><button className={outcome === 'apply' ? 'button primary' : 'button secondary'} disabled={!allowed || Boolean(detail.decision) || pending || !confirmed || !reason.trim()}>{pending ? 'Recording…' : outcome === 'apply' ? 'Confirm apply to draft' : 'Confirm rejection'}</button></div>
    </form>
  </Modal>;
}
