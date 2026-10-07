import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ActorRef, BudgetProjection } from '@coform/contracts';
import { api, ApiError, errorMessage } from './api';
import { BudgetSummary, readBudgetProjection } from './Budget';
import { ErrorNotice } from './components';
import { CreationIntent } from './creation-intent';
import { creationRecovery } from './creation-recovery';
import { executeExecutionPolicy, executionPolicyInput, executionPolicyRecovery, executionSettingsAdministrator, type ExecutionLimitField } from './execution-settings';
import './execution-settings.css';
import { ProviderReceipts } from './ProviderReceipts';

export function ExecutionSettings({ engagementId, actor }: { engagementId: string; actor: ActorRef }) {
  return <ScopedExecutionSettings key={`${actor.kind}:${actor.id}:${engagementId}`} engagementId={engagementId} actor={actor} />;
}

function ScopedExecutionSettings({ engagementId, actor }: { engagementId: string; actor: ActorRef }) {
  const query = useQuery({
    queryKey: ['budget', engagementId],
    queryFn: async () => readBudgetProjection(await api<unknown>(`/api/engagements/${encodeURIComponent(engagementId)}/budget`), engagementId),
    refetchInterval: 15_000,
    retry: false,
  });
  const access = useQuery({
    queryKey: ['execution-settings-access', actor.id, engagementId],
    queryFn: () => api<unknown>('/api/session'),
    refetchOnMount: 'always', refetchInterval: 15_000, retry: false,
  });
  const accessDenied = (cause: unknown) => cause instanceof ApiError && [401, 403, 404].includes(cause.status);
  if ((query.error && (!query.data || accessDenied(query.error))) || accessDenied(access.error)) return <div className="execution-settings"><ErrorNotice message={query.error instanceof ApiError && query.error.status === 403 ? 'Execution settings are available to internal engagement members.' : errorMessage(query.error ?? access.error)} retry={() => { void query.refetch(); void access.refetch(); }} /></div>;
  if (!query.data) return <p className="execution-settings-loading" role="status">Loading this engagement’s execution allowance…</p>;
  let canEdit = false;
  let accessError = access.error ? errorMessage(access.error) : '';
  if (access.data && !access.error) {
    try { canEdit = executionSettingsAdministrator(access.data, actor, query.data.budget.scope); }
    catch (cause) { accessError = errorMessage(cause); }
  }
  return <div className="execution-settings">
    {query.error ? <ErrorNotice message={`Showing the last recorded allowance. ${errorMessage(query.error)}`} retry={() => { void query.refetch(); }} /> : null}
    <BudgetSummary projection={query.data} compact onRefresh={() => { void query.refetch(); }} refreshing={query.isFetching} />
    {access.isPending ? <p role="status">Checking your settings access…</p>
      : accessError ? <ErrorNotice message={`Settings access could not be verified. ${accessError}`} retry={() => { void access.refetch(); }} />
        : canEdit ? <><ExecutionPolicyForm engagementId={engagementId} actor={actor} projection={query.data} budgetUnavailable={Boolean(query.error)} /><ProviderReceipts engagementId={engagementId} actor={actor} /></>
          : <p className="execution-settings-readonly">Only a human administrator of this engagement can change its execution limits. Your current allowance is shown above.</p>}
  </div>;
}

function ExecutionPolicyForm({ engagementId, actor, projection, budgetUnavailable }: { engagementId: string; actor: ActorRef; projection: BudgetProjection; budgetUnavailable: boolean }) {
  const client = useQueryClient();
  const formId = useId();
  const key = { actorId: actor.id, engagementId, form: 'execution-policy' };
  const [recovery] = useState(() => creationRecovery(key, () => executionPolicyRecovery(projection.budget)));
  const [, redraw] = useState(0);
  const [pending, setPending] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const mounted = useRef(true);
  const busy = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const changed = () => { if (mounted.current) redraw((revision) => revision + 1); };
  const stale = projection.budget.revision !== recovery.reviewedBudget.revision;
  const saved = recovery.intent?.saved;
  const uncertain = recovery.intent?.uncertain ?? false;
  const locked = pending || recovery.intent !== null;
  const edited = (Object.keys(recovery.draft) as ExecutionLimitField[]).some((field) => recovery.draft[field] !== String(recovery.reviewedBudget[field]));
  const fields: Array<{ field: ExecutionLimitField; label: string; help: string }> = [
    { field: 'limitMinor', label: `Provider allowance (${projection.budget.currency} minor units)`, help: 'Total monetary admission limit for this accounting period. Provider charges and holds remain recorded.' },
    { field: 'runtimeLimitSeconds', label: 'Runtime allowance (seconds)', help: 'Total shared allowance. Each execution reserves a fixed duration, charged when it starts.' },
    { field: 'generationLimit', label: 'Execution attempts', help: 'Total native harness turns, document, engineering and build attempts. Already charged and reserved attempts count toward this limit.' },
    { field: 'concurrencyLimit', label: 'Concurrent executions', help: 'Maximum shared execution slots. Active and uncertain executions may hold a slot.' },
  ];
  async function refresh(): Promise<BudgetProjection> {
    return client.fetchQuery({ queryKey: ['budget', engagementId], staleTime: 0,
      queryFn: async () => readBudgetProjection(await api<unknown>(`/api/engagements/${encodeURIComponent(engagementId)}/budget`), engagementId) });
  }
  async function loadLatest() {
    if (busy.current || uncertain) return;
    busy.current = true; setPending(true); setRefreshError('');
    try {
      const latest = await refresh();
      Object.assign(recovery, executionPolicyRecovery(latest.budget));
      changed();
    } catch (cause) { if (mounted.current) setRefreshError(errorMessage(cause)); }
    finally { busy.current = false; if (mounted.current) setPending(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy.current || saved || (budgetUnavailable && !uncertain)) return;
    recovery.error = ''; setRefreshError('');
    try {
      if (!recovery.intent) {
        if (stale) throw new Error('The allowance changed while you were editing. Load current limits and review them before saving.');
        recovery.intent = new CreationIntent(`/api/engagements/${encodeURIComponent(engagementId)}/budget/policy`, executionPolicyInput(recovery.draft, recovery.reviewedBudget));
      }
    } catch (cause) { recovery.error = errorMessage(cause); changed(); return; }
    busy.current = true; setPending(true); changed();
    try {
      await executeExecutionPolicy(recovery.intent, engagementId);
      // The command receipt confirms this save. Only a fresh authorized read
      // updates shared accounting; a delayed receipt must not clear a newer 403.
      changed();
      try { await refresh(); }
      catch (cause) { if (mounted.current) setRefreshError(errorMessage(cause)); }
    } catch (cause) {
      recovery.error = errorMessage(cause);
      if (!recovery.intent.uncertain) recovery.intent = null;
      changed();
    } finally { busy.current = false; if (mounted.current) setPending(false); }
  }
  return <form className="execution-settings-form" onSubmit={(event) => { void save(event); }} aria-label="Engagement execution limits">
    <div className="execution-settings-heading"><h3>Execution limits</h3><p>Shared by everyone in this engagement. Increasing limits can allow already-ready work to start. Model configuration and execution permissions still apply.</p></div>
    <fieldset disabled={locked || stale || budgetUnavailable} className="execution-settings-fields"><legend className="sr-only">Limits for this engagement</legend>
      {fields.map(({ field, label, help }) => <div className="execution-settings-field" key={field}>
        <label htmlFor={`${formId}-${field}`}>{label}</label>
        <input id={`${formId}-${field}`} type="text" inputMode="numeric" pattern="[0-9]+" autoComplete="off" value={recovery.draft[field]} aria-describedby={`${formId}-${field}-help`} onChange={(event) => { recovery.draft[field] = event.target.value; recovery.error = ''; changed(); }} required />
        <p id={`${formId}-${field}-help`}>{help}</p>
      </div>)}
    </fieldset>
    <p className="execution-settings-revision">Reviewing allowance revision {recovery.reviewedBudget.revision}. Limits must cover existing usage and reservations; lowering them does not undo charges or cancel running work.</p>
    {saved ? <div className="execution-settings-notice" role="status"><strong>Limits saved.</strong><p>Recorded at allowance revision {saved.budget.revision}.{refreshError ? ' The latest allowance could not be refreshed. Your save is confirmed.' : ''}</p><button type="button" className="button secondary small" disabled={pending} onClick={() => { void loadLatest(); }}>{pending ? 'Refreshing…' : refreshError ? 'Retry refresh' : 'Review current limits'}</button></div>
      : uncertain ? <div className="execution-settings-notice" role="status"><strong>Save result not confirmed.</strong><p>These fields and the reviewed revision are retained. Retry this exact save to check its result before making another change.</p></div>
        : stale ? <div className="execution-settings-notice" role="status"><strong>The allowance changed.</strong><p>Your draft is retained. Loading current limits replaces it with the latest recorded values for a fresh review.</p><button type="button" className="button secondary small" disabled={pending} onClick={() => { void loadLatest(); }}>Load current limits</button></div> : null}
    {recovery.error ? <ErrorNotice message={recovery.error} /> : null}
    {refreshError ? <ErrorNotice message={refreshError} {...(!saved ? { retry: () => { void loadLatest(); } } : {})} /> : null}
    {!saved ? <div className="execution-settings-actions"><button type="button" className="button secondary" disabled={locked} onClick={() => { void loadLatest(); }}>Reset to current limits</button><button className="button primary" disabled={pending || (!uncertain && (stale || budgetUnavailable || !edited))}>{pending ? 'Saving…' : uncertain ? 'Retry exact save' : 'Save limits'}</button></div> : null}
  </form>;
}
