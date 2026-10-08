import { useQuery } from '@tanstack/react-query';
import { BudgetProjectionSchema, type BudgetProjection } from '@coform/contracts';
import { CircleAlert, Clock3, History, Layers3, RefreshCw, Repeat2 } from 'lucide-react';
import { api, ApiError } from './api';
import { ErrorNotice } from './components';

const accountingDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A missing or older server contract must never turn missing accounting into zero. */
export function readBudgetProjection(value: unknown, engagementId: string): BudgetProjection {
  const result = BudgetProjectionSchema.safeParse(value);
  if (!result.success) throw new Error('The server returned incomplete execution accounting. No totals are shown.');
  if (result.data.budget.scope.engagementId !== engagementId) throw new Error('The execution account does not belong to this engagement.');
  return result.data;
}

export function ExecutionAllowance({ engagementId, compact = false }: { engagementId: string; compact?: boolean }) {
  const query = useQuery({
    queryKey: ['budget', engagementId],
    queryFn: async () => readBudgetProjection(await api<unknown>(`/api/engagements/${encodeURIComponent(engagementId)}/budget`), engagementId),
    staleTime: 10_000,
    refetchInterval: 15_000,
    retry: (count, error) => !(error instanceof ApiError && [401, 403, 404].includes(error.status)) && count < 2,
  });
  const refresh = () => { void query.refetch(); };
  if (query.error) {
    const message = query.error instanceof ApiError && query.error.status === 403
      ? 'Execution accounting is available to internal engagement members.'
      : query.error instanceof ApiError && query.error.status === 404
        ? 'Execution accounting is not available from this installation. Usage has not been reported here.'
        : query.error.message;
    return <section className={`execution-budget ${compact ? 'budget-compact' : ''}`} aria-label={budgetTitle(compact)}><BudgetHeading compact={compact} /><div className="budget-error"><ErrorNotice message={message} {...(query.error instanceof ApiError && query.error.status === 403 ? {} : { retry: refresh })} /></div></section>;
  }
  if (query.isPending) return <section className={`execution-budget ${compact ? 'budget-compact' : ''}`} aria-label={budgetTitle(compact)}><BudgetHeading compact={compact} /><p className="budget-loading" role="status">Loading recorded execution allowance…</p></section>;
  return <BudgetSummary projection={query.data} compact={compact} onRefresh={refresh} refreshing={query.isFetching} />;
}

export function BudgetSummary({ projection, compact = false, onRefresh, refreshing = false }: { projection: BudgetProjection; compact?: boolean; onRefresh?: () => void; refreshing?: boolean }) {
  const { budget, availableRuntimeSeconds, availableConcurrency, availableGenerations, unknownMoneyReservations } = projection;
  const chargedPercent = budget.runtimeLimitSeconds ? Math.min(100, budget.consumedRuntimeSeconds / budget.runtimeLimitSeconds * 100) : 0;
  const reservedPercent = budget.runtimeLimitSeconds ? Math.min(100 - chargedPercent, budget.reservedRuntimeSeconds / budget.runtimeLimitSeconds * 100) : 0;
  const moneyIncomplete = budget.unknownUsage || unknownMoneyReservations > 0;
  const legacyHolds = projection.activeLegacyHolds;
  const legacyCapacityHeld = legacyHolds !== undefined && legacyHolds > 0;
  const aboveMoneyAllowance = budget.observedMinor > budget.limitMinor;
  const accounting = <>
    <div className="allowance-runtime-head"><span>Runtime allowance</span><strong>Limit {runtimeAllowance(budget.runtimeLimitSeconds)}</strong></div>
    <div className="allowance-meter" aria-hidden="true"><span className="allowance-charged" style={{ width: `${chargedPercent}%` }} /><span className="allowance-reserved" style={{ width: `${reservedPercent}%` }} /></div>
    <dl className="allowance-runtime-grid" aria-label="Runtime allowance breakdown">
      <div><dt>Remaining allowance</dt><dd>{runtimeAllowance(availableRuntimeSeconds)}</dd></div>
      <div><dt>Reserved allowance</dt><dd>{runtimeAllowance(budget.reservedRuntimeSeconds)}</dd></div>
      <div><dt>Charged runtime allowance</dt><dd>{runtimeAllowance(budget.consumedRuntimeSeconds)}</dd></div>
    </dl>
    <div className="allowance-resources">
      <div className="allowance-resource"><div><Layers3 size={13} /><strong>Shared execution capacity</strong></div><p><strong>{budget.activeReservations.toLocaleString()}</strong> of {budget.concurrencyLimit.toLocaleString()} metered slots held</p><span>{availableConcurrency.toLocaleString()} available. Uncertain execution may retain its slot.</span></div>
      <div className="allowance-resource"><div><Repeat2 size={13} /><strong>Execution attempts</strong></div><p><strong>{availableGenerations.toLocaleString()}</strong> remaining of {budget.generationLimit.toLocaleString()}</p><span>{budget.consumedGenerations.toLocaleString()} charged · {budget.reservedGenerations.toLocaleString()} reserved</span></div>
    </div>
    <p className="allowance-note">The full runtime allowance is charged at dispatch. These values are not measured elapsed time. Native harness turns, document runs, shared agent replies, engineering, and builds consume attempts; development integration, releases, and reconciliation still require runtime and capacity.</p>
    {legacyCapacityHeld ? <div className="allowance-exhausted"><CircleAlert size={14} /><span>{legacyHolds.toLocaleString()} earlier {legacyHolds === 1 ? 'execution may' : 'executions may'} still be active without metered reservations. New capacity is held until that activity is reconciled.</span></div> : availableRuntimeSeconds === 0 ? <div className="allowance-exhausted"><CircleAlert size={14} /><span>No runtime allowance remains for new reservations. Existing accounting and stop receipts can still be reconciled.</span></div> : availableConcurrency === 0 ? <div className="allowance-exhausted"><CircleAlert size={14} /><span>All execution slots are held. New execution must wait for capacity to be released.</span></div> : null}
    <section className="allowance-money" aria-label="Provider charge accounting">
      <div className="allowance-money-heading"><h4>API charges and subscription usage</h4>{moneyIncomplete ? <span className="allowance-money-status">Reporting incomplete</span> : null}</div>
      <dl><div><dt>Observed API charges</dt><dd>{minorUnits(budget.observedMinor, budget.currency)}</dd></div><div><dt>Monetary holds</dt><dd>{minorUnits(budget.reservedMinor, budget.currency)}</dd></div><div><dt>Configured monetary admission allowance</dt><dd>{minorUnits(budget.limitMinor, budget.currency)}</dd></div><div><dt>Unreported provider charges</dt><dd>{unknownMoneyReservations > 0 ? `${unknownMoneyReservations.toLocaleString()} ${unknownMoneyReservations === 1 ? 'charge' : 'charges'} · amount unknown` : budget.unknownUsage ? 'Unknown usage remains unresolved' : 'None recorded in this accounting period'}</dd></div></dl>
      {moneyIncomplete ? <p className="allowance-note">Unreported provider amounts remain unknown and their monetary holds stay reserved. Local delivery can still use available runtime and capacity without a provider charge.</p> : null}
      {aboveMoneyAllowance ? <div className="allowance-exhausted"><CircleAlert size={14} /><span>Reported charges exceed the configured monetary admission allowance. The recorded overage is preserved.</span></div> : null}
      {projection.subscriptionAttempts > 0 ? <p className="allowance-note">{projection.subscriptionAttempts.toLocaleString()} subscription attempts were dispatched. ChatGPT plan charges and remaining plan allowance are unreported; they are not included as zero-dollar API calls.</p> : null}
      <p className="allowance-note">Local infrastructure costs are unmetered. Provider reports can arrive later; this account does not certify total spend or an exact final bill.</p>
    </section>
    <div className="allowance-accounting-start"><History size={12} /><span>Accounting since <time dateTime={budget.accountingStartedAt}>{accountingDate.format(new Date(budget.accountingStartedAt))}</time> · revision {budget.revision}</span></div>
    {budget.historicalUsage === 'unmetered' ? <p className="allowance-history">Earlier execution was unmetered. Its runtime and monetary totals are unknown and excluded from these counters.</p> : null}
  </>;
  return <section className={`execution-budget ${compact ? 'budget-compact' : ''}`} aria-label={budgetTitle(compact)}>
    <BudgetHeading compact={compact} {...(onRefresh ? { onRefresh, refreshing } : {})} />
    {compact ? <><div className="allowance-compact-summary"><span>{runtimeAllowance(availableRuntimeSeconds)} runtime allowance remaining</span><span>{availableGenerations.toLocaleString()} execution attempts remaining</span>{moneyIncomplete ? <span className="allowance-compact-unknown">Provider charges remain unresolved</span> : null}{legacyCapacityHeld ? <span className="allowance-compact-unknown">Earlier execution is holding capacity</span> : null}</div><details className="allowance-details"><summary>View allowance and charges</summary>{accounting}</details></> : accounting}
  </section>;
}

function BudgetHeading({ compact, onRefresh, refreshing = false }: { compact: boolean; onRefresh?: () => void; refreshing?: boolean }) {
  return <div className="execution-budget-heading"><div><h3><Clock3 size={compact ? 13 : 16} />{budgetTitle(compact)}</h3><p>Shared across this engagement. Runtime readiness and execution permissions also apply.</p></div>{onRefresh ? <button type="button" className="icon-button" aria-label="Refresh execution allowance" disabled={refreshing} onClick={onRefresh}><RefreshCw size={14} /></button> : null}</div>;
}

function budgetTitle(compact: boolean) { return compact ? 'Shared engagement allowance' : 'Execution allowance'; }
function minorUnits(value: number, currency: string) { return `${value.toLocaleString()} ${currency} minor units`; }
function runtimeAllowance(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  return [hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', remainder || (!hours && !minutes) ? `${remainder}s` : ''].filter(Boolean).join(' ');
}
