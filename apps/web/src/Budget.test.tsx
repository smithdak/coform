import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BudgetProjectionSchema, type BudgetProjection } from '@coform/contracts';
import { BudgetSummary, readBudgetProjection } from './Budget';

const projection = (): BudgetProjection => BudgetProjectionSchema.parse({
  budget: {
    id: 'budget-display-fixture',
    scope: { organizationId: 'org-fixture', workspaceId: 'workspace-fixture', clientId: 'client-fixture', clientSpaceId: 'space-fixture', engagementId: 'eng-fixture' },
    revision: 3, accountingStartedAt: '2026-09-09T12:00:00.000Z', historicalUsage: 'unmetered',
    currency: 'USD', limitMinor: 1000, reservedMinor: 300, observedMinor: 0, unknownUsage: true,
    runtimeLimitSeconds: 600, reservedRuntimeSeconds: 60, consumedRuntimeSeconds: 120,
    generationLimit: 5, reservedGenerations: 1, consumedGenerations: 2, concurrencyLimit: 2, activeReservations: 1,
  },
  availableRuntimeSeconds: 420, availableGenerations: 2, availableConcurrency: 1, unknownMoneyReservations: 1,
});

// These are rendering fixtures for accounting semantics, not measured runs or spend.
describe('read-only execution allowance', () => {
  it('separates remaining, reserved and conservatively charged runtime from measured execution time', () => {
    const html = renderToStaticMarkup(<BudgetSummary projection={projection()} />);
    expect(html).toContain('Remaining allowance</dt><dd>7m');
    expect(html).toContain('Reserved allowance</dt><dd>1m');
    expect(html).toContain('Charged runtime allowance</dt><dd>2m');
    expect(html).toContain('Limit 10m');
    expect(html).toContain('These values are not measured elapsed time.');
    expect(html).toContain('Execution attempts');
    expect(html).toContain('2 charged · 1 reserved');
    expect(html).toContain('1 available. Uncertain execution may retain its slot.');
    expect(html).not.toContain('fencing');
  });

  it('keeps unknown provider charges and earlier unmetered activity explicit alongside reported zero', () => {
    const html = renderToStaticMarkup(<BudgetSummary projection={projection()} />);
    expect(html).toContain('Observed API charges</dt><dd>0 USD minor units');
    expect(html).toContain('Monetary holds</dt><dd>300 USD minor units');
    expect(html).toContain('1 charge · amount unknown');
    expect(html).toContain('Reporting incomplete');
    expect(html).toContain('Earlier execution was unmetered. Its runtime and monetary totals are unknown');
    expect(html).toContain('Local infrastructure costs are unmetered.');
    expect(html).toContain('does not certify total spend or an exact final bill');
    expect(html).toContain('Local delivery can still use available runtime and capacity');
  });

  it('preserves a late reported monetary overage instead of clamping it to the admission allowance', () => {
    const input = projection();
    input.budget.observedMinor = 1300;
    input.budget.reservedMinor = 0;
    input.budget.unknownUsage = false;
    input.unknownMoneyReservations = 0;
    const html = renderToStaticMarkup(<BudgetSummary projection={input} />);
    expect(html).toContain('Observed API charges</dt><dd>1,300 USD minor units');
    expect(html).toContain('Configured monetary admission allowance</dt><dd>1,000 USD minor units');
    expect(html).toContain('Reported charges exceed the configured monetary admission allowance.');
    expect(html).not.toContain('Reporting incomplete');
  });

  it('keeps subscription attempts separate from observed API charges', () => {
    const input = projection(); input.subscriptionAttempts = 3;
    const html = renderToStaticMarkup(<BudgetSummary projection={input} />);
    expect(html).toContain('3 subscription attempts were dispatched.');
    expect(html).toContain('ChatGPT plan charges and remaining plan allowance are unreported');
    expect(html).toContain('Observed API charges</dt><dd>0 USD minor units');
    expect(html).toContain('Monetary holds</dt><dd>300 USD minor units');
  });

  it('identifies the sidebar account as shared and preserves receipts when runtime is exhausted', () => {
    const input = projection();
    input.availableRuntimeSeconds = 0;
    input.budget.consumedRuntimeSeconds = 540;
    const html = renderToStaticMarkup(<BudgetSummary projection={input} compact />);
    expect(html).toContain('Shared engagement allowance');
    expect(html).toContain('No runtime allowance remains for new reservations.');
    expect(html).toContain('Existing accounting and stop receipts can still be reconciled.');
  });

  it('explains legacy capacity quarantine separately from metered slots', () => {
    const input = projection();
    input.activeLegacyHolds = 1;
    input.availableConcurrency = 0;
    input.budget.activeReservations = 0;
    const html = renderToStaticMarkup(<BudgetSummary projection={input} />);
    expect(html).toContain('0</strong> of 2 metered slots held');
    expect(html).toContain('1 earlier execution may still be active without metered reservations.');
    expect(html).toContain('New capacity is held until that activity is reconciled.');
    expect(html).not.toContain('All execution slots are held.');
  });

  it('rejects absent legacy accounting and cross-engagement projections instead of defaulting totals', () => {
    const { consumedRuntimeSeconds: _consumed, ...legacyBudget } = projection().budget;
    expect(() => readBudgetProjection({ ...projection(), budget: legacyBudget }, 'eng-fixture')).toThrow('incomplete execution accounting');
    expect(() => readBudgetProjection(projection(), 'eng-other')).toThrow('does not belong to this engagement');
    expect(() => readBudgetProjection({}, 'eng-fixture')).toThrow('incomplete execution accounting');
  });
});
