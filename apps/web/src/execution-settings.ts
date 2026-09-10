import { ActorSchema, MembershipSchema, type ActorRef, type Budget, type BudgetProjection, type Scope } from '@coform/contracts';
import { api } from './api';
import { readBudgetProjection } from './Budget';
import { CreationIntent } from './creation-intent';

export type ExecutionLimitField = 'limitMinor' | 'runtimeLimitSeconds' | 'generationLimit' | 'concurrencyLimit';
export type ExecutionLimitDraft = Record<ExecutionLimitField, string>;
export type ExecutionPolicy = Record<ExecutionLimitField, number> & { expectedRevision: number };
export interface ExecutionPolicyRecovery {
  reviewedBudget: Budget;
  draft: ExecutionLimitDraft;
  intent: CreationIntent<BudgetProjection> | null;
  error: string;
}

export function executionSettingsAdministrator(value: unknown, actor: ActorRef, scope: Scope): boolean {
  if (!value || typeof value !== 'object') throw new Error('Your current settings access could not be verified.');
  const input = value as Record<string, unknown>;
  const current = ActorSchema.safeParse(input['actor']);
  const memberships = MembershipSchema.array().safeParse(input['memberships']);
  if (!current.success || !memberships.success || current.data.id !== actor.id || current.data.kind !== actor.kind) throw new Error('Your current settings access could not be verified.');
  const matching = memberships.data.filter((member) => member.actorId === actor.id && !member.revokedAt &&
    member.scope.organizationId === scope.organizationId && member.scope.workspaceId === scope.workspaceId &&
    member.scope.clientId === scope.clientId && member.scope.clientSpaceId === scope.clientSpaceId && member.scope.engagementId === scope.engagementId);
  return actor.kind === 'human' && matching.length === 1 && matching[0]!.role === 'admin';
}

export function executionPolicyRecovery(budget: Budget): ExecutionPolicyRecovery {
  return {
    reviewedBudget: structuredClone(budget),
    draft: { limitMinor: String(budget.limitMinor), runtimeLimitSeconds: String(budget.runtimeLimitSeconds), generationLimit: String(budget.generationLimit), concurrencyLimit: String(budget.concurrencyLimit) },
    intent: null, error: '',
  };
}

export function executionPolicyInput(draft: ExecutionLimitDraft, budget: Budget): ExecutionPolicy {
  const parse = (field: ExecutionLimitField, label: string, minimum: number): number => {
    const text = draft[field].trim();
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw new Error(`${label} must be a whole number of zero or more.`);
    const value = Number(text);
    if (value < minimum) throw new Error(`${label} must cover the ${minimum.toLocaleString()} already used or reserved.`);
    return value;
  };
  return {
    expectedRevision: budget.revision,
    limitMinor: parse('limitMinor', 'Provider allowance', budget.observedMinor + budget.reservedMinor),
    runtimeLimitSeconds: parse('runtimeLimitSeconds', 'Runtime allowance', budget.consumedRuntimeSeconds + budget.reservedRuntimeSeconds),
    generationLimit: parse('generationLimit', 'Execution attempts', budget.consumedGenerations + budget.reservedGenerations),
    concurrencyLimit: parse('concurrencyLimit', 'Concurrent executions', budget.activeReservations),
  };
}

export function executeExecutionPolicy(intent: CreationIntent<BudgetProjection>, engagementId: string, send: typeof api = api): Promise<BudgetProjection> {
  return intent.execute(async <T>(path: string, options: { method: string; body: unknown; idempotencyKey: string }): Promise<T> =>
    readBudgetProjection(await send<unknown>(path, { ...options, method: 'PUT' }), engagementId) as T);
}
