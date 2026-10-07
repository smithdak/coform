import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ActorRef, BudgetProjection, BudgetReconciliation } from '@coform/contracts';
import { api, errorMessage } from './api';
import { ErrorNotice } from './components';
import { CreationIntent } from './creation-intent';
import { creationRecovery } from './creation-recovery';
import { executeProviderReceipt, providerReceiptInput, readReconciliation, receiptRecovery, receiptReviewVisible, reviewReceipt } from './provider-receipts';
import './provider-receipts.css';

export function ProviderReceipts({ engagementId, actor }: { engagementId: string; actor: ActorRef }) {
  const [recovery] = useState(() => creationRecovery({ actorId: actor.id, engagementId, form: 'provider-receipt' }, receiptRecovery));
  const [state, setState] = useState<BudgetReconciliation['state']>(recovery.review?.state ?? 'unresolved'); const [page, setPage] = useState(recovery.review?.page ?? 0);
  const [, redraw] = useState(0); const [pending, setPending] = useState(false); const [refreshError, setRefreshError] = useState('');
  const mounted = useRef(true); const busy = useRef(false); const formId = useId(); const client = useQueryClient();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const changed = () => { if (mounted.current) redraw(value => value + 1); };
  const query = useQuery({ queryKey: ['budget-reconciliation', actor.id, engagementId, state, page], retry: false, refetchOnMount: 'always', refetchInterval: 15_000,
    queryFn: async () => readReconciliation(await api<unknown>(`/api/engagements/${encodeURIComponent(engagementId)}/budget/reconciliation?state=${state}&page=${page}`), engagementId, state, page) });
  const review = recovery.review; const intent = recovery.intent; const saved = intent?.saved; const uncertain = intent?.uncertain ?? false;
  const stale = Boolean(review && query.data && query.data.budgetRevision !== review.budgetRevision);
  const locked = pending || intent !== null;
  const selectionVisible = receiptReviewVisible(review, query.data, query.error);
  const navigationLocked = locked || review !== null;
  async function refresh() {
    const result = await query.refetch(); if (result.error) throw result.error;
    await client.invalidateQueries({ queryKey: ['budget', engagementId] });
  }
  async function reset() {
    if (busy.current || uncertain) return;
    busy.current = true; setPending(true); setRefreshError('');
    try { await refresh(); Object.assign(recovery, receiptRecovery()); changed(); }
    catch (cause) { if (mounted.current) setRefreshError(errorMessage(cause)); }
    finally { busy.current = false; if (mounted.current) setPending(false); }
  }
  async function save(event?: FormEvent) {
    event?.preventDefault(); if (busy.current || saved || !review || (!intent && !selectionVisible) || (query.error && !uncertain)) return;
    recovery.error = ''; setRefreshError('');
    try {
      if (!intent) {
        if (stale) throw new Error('The allowance changed. Refresh and review the attempt again before recording a charge.');
        recovery.intent = new CreationIntent<BudgetProjection>(`/api/engagements/${encodeURIComponent(engagementId)}/budget/provider-receipts`, providerReceiptInput(recovery));
      }
    } catch (cause) { recovery.error = errorMessage(cause); changed(); return; }
    busy.current = true; setPending(true); changed();
    try {
      await executeProviderReceipt(recovery.intent!, review); changed();
      // A successful command confirms this receipt, but only a fresh authorized
      // read can replace the displayed accounting or a later access refusal.
      try { await refresh(); } catch (cause) { if (mounted.current) setRefreshError(errorMessage(cause)); }
    } catch (cause) { recovery.error = errorMessage(cause); if (!recovery.intent!.uncertain) recovery.intent = null; changed(); }
    finally { busy.current = false; if (mounted.current) setPending(false); }
  }
  return <section className="provider-receipts" aria-label="Provider receipt reconciliation">
    <div><h3>Provider receipts</h3><p>Record an actual provider charge for one confirmed stopped attempt. Missing billing stays unknown. A receipt releases only that monetary hold; charged runtime and attempts stay recorded.</p></div>
    <div className="provider-receipts-toolbar"><label htmlFor={`${formId}-view`}>Show</label><select id={`${formId}-view`} value={state} disabled={navigationLocked} onChange={event => { setState(event.target.value as BudgetReconciliation['state']); setPage(0); }}><option value="unresolved">Unknown charges</option><option value="reported">Recorded charges</option></select><button type="button" className="button secondary small" disabled={pending} onClick={() => { void query.refetch(); }}>Refresh receipts</button></div>
    <p className="provider-receipts-note">Only currently authorized shared provider attempts are listed. Private sessions and inaccessible sources are excluded. The engagement’s aggregate holds may include other attempts.</p>
    {query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : !query.data ? <p role="status">Loading provider attempts…</p> : <>
      {query.data.rows.length ? <ul className="provider-receipts-list">{query.data.rows.map(row => <li key={row.reservationId}>
        <div><strong>{row.subject.title}</strong><p>{row.executionKind === 'participation' ? 'Shared reply' : row.executionKind === 'engineering' ? 'Engineering' : 'Document'} · {new Date(row.dispatchedAt).toLocaleString()}</p><p className="provider-receipts-identifiers">Attempt <code>{row.attemptId}</code><br />Execution <code>{row.executionId}</code></p></div>
        <div>{row.moneyStatus === 'unknown' ? <><p><strong>Charge unknown</strong> · {row.heldMinor} {query.data!.currency} minor units held</p>{row.canRecord ? <button type="button" className="button secondary small" disabled={locked} onClick={() => { recovery.review = reviewReceipt(query.data!, row); recovery.amount = ''; recovery.reference = ''; recovery.confirmed = false; recovery.error = ''; changed(); }}>Review charge</button> : <p>Execution stop is unconfirmed. A financial receipt cannot release this execution.</p>}</> : <><p><strong>{row.observedMinor} {query.data!.currency} minor units recorded</strong></p>{row.receipt ? <p>Receipt: <span className="provider-receipts-reference">{row.receipt.receiptRef}</span><br />Recorded by {row.receipt.recordedBy} on {new Date(row.receipt.createdAt).toLocaleString()}</p> : <p>Charge reported by the execution adapter; no manually recorded receipt.</p>}</>}</div>
      </li>)}</ul> : <p>No {state === 'unresolved' ? 'unknown charges' : 'recorded charges'} are visible on this page.</p>}
      <div className="provider-receipts-toolbar"><button type="button" className="button secondary small" disabled={page === 0 || navigationLocked} onClick={() => setPage(value => value - 1)}>Previous receipts</button><span>Page {page + 1} · {query.data.total} visible attempts</span><button type="button" className="button secondary small" disabled={(page + 1) * 20 >= query.data.total || navigationLocked} onClick={() => setPage(value => value + 1)}>Next receipts</button></div>
    </>}
    {review && selectionVisible ? <form className="provider-receipts-form" onSubmit={event => { void save(event); }} aria-label="Record provider receipt">
      <h4>Review charge for {review.attempt.subject.title}</h4><p className="provider-receipts-identifiers">Attempt <code>{review.attempt.attemptId}</code><br />Reservation <code>{review.attempt.reservationId}</code></p>
      <p>Reviewing allowance revision {review.budgetRevision}. Use the final charge attributed to this exact attempt, including any overage. Do not paste credentials, invoice contents, or another person’s billing details.</p>
      <fieldset disabled={locked || stale}><legend className="sr-only">Provider charge details</legend>
        <label htmlFor={`${formId}-amount`}>Actual charge ({review.currency} minor units)</label><input id={`${formId}-amount`} type="text" inputMode="numeric" pattern="[0-9]+" value={recovery.amount} autoComplete="off" required onChange={event => { recovery.amount = event.target.value; changed(); }} /><p>Enter zero only if the provider confirmed no charge. For USD, 125 minor units means $1.25.</p>
        <label htmlFor={`${formId}-reference`}>Nonsecret receipt reference</label><input id={`${formId}-reference`} value={recovery.reference} maxLength={2000} required autoComplete="off" onChange={event => { recovery.reference = event.target.value; changed(); }} />
        <label className="provider-receipts-confirm"><input type="checkbox" checked={recovery.confirmed} onChange={event => { recovery.confirmed = event.target.checked; changed(); }} required />I reviewed the final provider charge and its attribution to this exact attempt.</label>
      </fieldset>
      {saved ? <p role="status"><strong>Provider receipt recorded.</strong> Confirmed at allowance revision {saved.budget.revision}. Other unknown charges may still prevent paid work.</p> : uncertain ? <p role="status"><strong>Receipt result not confirmed.</strong> The reviewed attempt, charge, reference and command key are retained. Retry this exact record operation before making another change.</p> : stale ? <p role="status">The allowance changed. Refresh and review the attempt again; your draft is retained until then.</p> : null}
      {recovery.error ? <ErrorNotice message={recovery.error} /> : null}
      <div className="provider-receipts-toolbar"><button type="button" className="button secondary" disabled={pending || uncertain} onClick={() => { void reset(); }}>{saved ? 'Review another receipt' : 'Refresh and clear draft'}</button>{!saved ? <button className="button primary" disabled={pending || (!uncertain && stale)}>{pending ? 'Recording…' : uncertain ? 'Retry exact receipt' : 'Record provider receipt'}</button> : null}</div>
    </form> : null}
    {review && !selectionVisible ? <div className="provider-receipts-form">
      {saved ? <p role="status"><strong>Provider receipt recorded.</strong> The command was confirmed. Refresh to review currently authorized accounting.</p>
        : uncertain ? <p role="status"><strong>Receipt result not confirmed.</strong> The selected attempt is no longer in this authorized view. It may have been settled or its source access may have changed. Its private draft is hidden; the exact command is retained.</p>
          : <p role="status">The selected attempt is no longer in this authorized view. Its draft is hidden. Refresh and review an available attempt before recording a charge.</p>}
      {recovery.error ? <ErrorNotice message={recovery.error} /> : null}
      <div className="provider-receipts-toolbar">{uncertain ? <button type="button" className="button primary" disabled={pending} onClick={() => { void save(); }}>{pending ? 'Checking receipt…' : 'Retry exact receipt'}</button> : <button type="button" className="button secondary" disabled={pending} onClick={() => { void reset(); }}>{saved ? 'Review another receipt' : 'Refresh and clear draft'}</button>}</div>
    </div> : null}
    {refreshError ? <ErrorNotice message={`The recorded operation is retained. ${refreshError}`} retry={() => { void query.refetch(); }} /> : null}
  </section>;
}
