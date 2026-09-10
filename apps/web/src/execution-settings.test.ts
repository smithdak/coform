import { describe, expect, it } from 'vitest';
import { BudgetProjectionSchema, type BudgetProjection } from '@coform/contracts';
import { ApiError, type api } from './api';
import { CreationIntent } from './creation-intent';
import { executeExecutionPolicy, executionPolicyInput, executionPolicyRecovery, executionSettingsAdministrator } from './execution-settings';

const projection = () => BudgetProjectionSchema.parse({
  budget: {
    id: 'budget-settings', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' },
    revision: 8, accountingStartedAt: '2026-09-09T12:00:00.000Z', historicalUsage: 'none', currency: 'USD',
    limitMinor: 1000, reservedMinor: 300, observedMinor: 200, unknownUsage: false,
    runtimeLimitSeconds: 600, reservedRuntimeSeconds: 120, consumedRuntimeSeconds: 120,
    generationLimit: 5, reservedGenerations: 1, consumedGenerations: 2, concurrencyLimit: 2, activeReservations: 1,
  }, availableRuntimeSeconds: 360, availableGenerations: 2, availableConcurrency: 1, unknownMoneyReservations: 0,
});
const actor = { id: 'human-admin', kind: 'human' as const, name: 'Administrator', role: 'Designer', availability: 'active' as const };
const session = () => ({ actor, memberships: [{ id: 'membership', actorId: actor.id, scope: projection().budget.scope, role: 'admin', channelIds: [], revision: 1 }] });

describe('engagement execution settings', () => {
  it('requires the authenticated human and exact active scope membership, not an actor display role', () => {
    expect(executionSettingsAdministrator(session(), actor, projection().budget.scope)).toBe(true);
    expect(executionSettingsAdministrator({ ...session(), memberships: [{ ...session().memberships[0], role: 'member' }] }, { ...actor }, projection().budget.scope)).toBe(false);
    expect(executionSettingsAdministrator({ ...session(), memberships: [{ ...session().memberships[0], revokedAt: '2026-09-09T13:00:00.000Z' }] }, actor, projection().budget.scope)).toBe(false);
    expect(executionSettingsAdministrator(session(), actor, { ...projection().budget.scope, workspaceId: 'other-workspace' })).toBe(false);
    expect(executionSettingsAdministrator({ ...session(), memberships: [...session().memberships, ...session().memberships] }, actor, projection().budget.scope)).toBe(false);
    expect(() => executionSettingsAdministrator({ actor }, actor, projection().budget.scope)).toThrow('could not be verified');
    expect(() => executionSettingsAdministrator(session(), { ...actor, id: 'different-human' }, projection().budget.scope)).toThrow('could not be verified');
    const agent = { ...actor, kind: 'agent' as const };
    expect(executionSettingsAdministrator({ ...session(), actor: agent }, agent, projection().budget.scope)).toBe(false);
  });

  it('validates whole units and preserves existing monetary, runtime, attempt and concurrency holds', () => {
    const { budget } = projection();
    const draft = executionPolicyRecovery(budget).draft;
    expect(executionPolicyInput(draft, budget).expectedRevision).toBe(8);
    for (const field of ['limitMinor', 'runtimeLimitSeconds', 'generationLimit', 'concurrencyLimit'] as const) {
      expect(() => executionPolicyInput({ ...draft, [field]: '0' }, budget)).toThrow('already used or reserved');
      for (const invalid of ['', '-1', '1.5', '1e3', '9007199254740992']) expect(() => executionPolicyInput({ ...draft, [field]: invalid }, budget)).toThrow('whole number');
    }
    expect(executionPolicyInput({ limitMinor: '500', runtimeLimitSeconds: '240', generationLimit: '3', concurrencyLimit: '1' }, budget)).toMatchObject({ expectedRevision: 8, limitMinor: 500, runtimeLimitSeconds: 240, generationLimit: 3, concurrencyLimit: 1 });
  });

  it('pins the reviewed ledger and replays one PUT/key/payload after response loss and later access denial', async () => {
    const current = projection();
    const recovery = executionPolicyRecovery(current.budget);
    recovery.draft.runtimeLimitSeconds = '900';
    const intent = new CreationIntent<BudgetProjection>('/api/engagements/engagement/budget/policy', executionPolicyInput(recovery.draft, recovery.reviewedBudget));
    const result = projection(); result.budget.revision = 9; result.budget.runtimeLimitSeconds = 900; result.availableRuntimeSeconds = 660;
    const requests: Array<{ method?: string; body?: unknown; key?: string }> = [];
    const receipts = new Map<string, unknown>();
    let attempt = 0;
    const send: typeof api = async <T>(_path: string, options: Parameters<typeof api>[1] = {}): Promise<T> => {
      requests.push({ ...(options.method ? { method: options.method } : {}), body: options.body, ...(options.idempotencyKey ? { key: options.idempotencyKey } : {}) });
      if (attempt++ === 1) throw new ApiError('Access revoked', 'ACCESS_DENIED', 403);
      receipts.set(options.idempotencyKey!, result);
      if (attempt === 1) throw new TypeError('Lost committed response');
      return receipts.get(options.idempotencyKey!) as T;
    };
    await expect(executeExecutionPolicy(intent, 'engagement', send)).rejects.toThrow('Lost');
    current.budget.revision = 20; recovery.draft.runtimeLimitSeconds = '1200';
    await expect(executeExecutionPolicy(intent, 'engagement', send)).rejects.toThrow('Access revoked');
    expect(intent.uncertain).toBe(true);
    expect(await executeExecutionPolicy(intent, 'engagement', send)).toEqual(result);
    expect(receipts.size).toBe(1);
    expect(requests).toEqual(Array.from({ length: 3 }, () => ({ method: 'PUT', key: intent.idempotencyKey, body: { expectedRevision: 8, limitMinor: 1000, runtimeLimitSeconds: 900, generationLimit: 5, concurrencyLimit: 2 } })));
    expect(await executeExecutionPolicy(intent, 'engagement', send)).toEqual(result);
    expect(requests).toHaveLength(3);
  });

  it('does not confirm a save from an incomplete or cross-engagement success response', async () => {
    const { budget } = projection();
    const intent = new CreationIntent<BudgetProjection>('/policy', executionPolicyInput(executionPolicyRecovery(budget).draft, budget));
    const send: typeof api = async <T>(): Promise<T> => ({ saved: true }) as T;
    await expect(executeExecutionPolicy(intent, 'engagement', send)).rejects.toThrow('incomplete');
    expect(intent.saved).toBeUndefined(); expect(intent.uncertain).toBe(true);
    const wrong: typeof api = async <T>(): Promise<T> => projection() as T;
    await expect(executeExecutionPolicy(intent, 'different-engagement', wrong)).rejects.toThrow('does not belong');
    expect(intent.saved).toBeUndefined();
  });
});
