import { z } from 'zod';
import { ActorRefSchema, DigestSchema, IdSchema, ScopeSchema, TimestampSchema } from './core.js';
import { WorkSpecSchema } from './work.js';
import { SubscriptionExecutionBindingSchema } from './subscription.js';

export const ExecutionGrantSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  actor: ActorRefSchema,
  issuedBy: ActorRefSchema,
  operations: z.array(z.string().min(1)),
  targetIds: z.array(IdSchema),
  environments: z.array(z.string().min(1)),
  maxCostMinor: z.number().int().nonnegative(),
  maxRuntimeSeconds: z.number().int().nonnegative(),
  expiresAt: TimestampSchema,
  revocationGeneration: z.number().int().nonnegative(),
  revokedAt: TimestampSchema.optional(),
  parentGrantId: IdSchema.optional(),
  delegationDepth: z.number().int().nonnegative(),
  maxDelegationDepth: z.number().int().nonnegative(),
});
export type ExecutionGrant = z.infer<typeof ExecutionGrantSchema>;

export const ToolInvocationSchema = z.strictObject({
  scope: ScopeSchema,
  actor: ActorRefSchema,
  operation: z.string().min(1),
  targetId: IdSchema,
  environment: z.string().min(1),
  grantGeneration: z.number().int().nonnegative(),
  estimatedCostMinor: z.number().int().nonnegative(),
  estimatedRuntimeSeconds: z.number().int().nonnegative(),
});
export type ToolInvocation = z.infer<typeof ToolInvocationSchema>;

export const BudgetSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  revision: z.number().int().positive(),
  accountingStartedAt: TimestampSchema,
  historicalUsage: z.enum(['none', 'unmetered']),
  currency: z.string().regex(/^[A-Z]{3}$/),
  limitMinor: z.number().int().nonnegative(),
  reservedMinor: z.number().int().nonnegative(),
  observedMinor: z.number().int().nonnegative(),
  unknownUsage: z.boolean(),
  runtimeLimitSeconds: z.number().int().nonnegative(),
  reservedRuntimeSeconds: z.number().int().nonnegative(),
  consumedRuntimeSeconds: z.number().int().nonnegative(),
  generationLimit: z.number().int().nonnegative(),
  reservedGenerations: z.number().int().nonnegative(),
  consumedGenerations: z.number().int().nonnegative(),
  concurrencyLimit: z.number().int().nonnegative(),
  activeReservations: z.number().int().nonnegative(),
});
export type Budget = z.infer<typeof BudgetSchema>;

export const BudgetReservationSchema = z.strictObject({
  subscription: SubscriptionExecutionBindingSchema.optional(),
  parentAllocationId: IdSchema.optional(),
  id: IdSchema,
  budgetId: IdSchema,
  revision: z.number().int().positive(),
  scope: ScopeSchema,
  workItemId: IdSchema,
  executionKind: z.enum(['document', 'participation', 'engineering', 'engineering-reconcile', 'delivery-build', 'delivery-integrate', 'delivery-release', 'delivery-reconcile', 'harness']),
  executionId: IdSchema,
  attemptId: IdSchema,
  fencingGeneration: z.number().int().positive(),
  workerId: IdSchema.optional(),
  costMinor: z.number().int().nonnegative(),
  runtimeSeconds: z.number().int().positive().max(3600),
  generationUnits: z.union([z.literal(0), z.literal(1)]),
  moneyStatus: z.enum(['not-applicable', 'reserved', 'unknown', 'reported']),
  status: z.enum(['reserved', 'dispatched', 'uncertain', 'reconciled', 'released']),
  observedMinor: z.number().int().nonnegative().nullable(),
  observedRuntimeSeconds: z.number().nonnegative().nullable(),
  createdAt: TimestampSchema,
  dispatchedAt: TimestampSchema.optional(),
  deadlineAt: TimestampSchema.optional(),
}).superRefine((value, context) => {
  const dispatched = ['dispatched', 'uncertain', 'reconciled'].includes(value.status);
  const issue = (message: string) => context.addIssue({ code: 'custom', message });
  if (dispatched !== Boolean(value.dispatchedAt && value.deadlineAt && value.workerId)) issue('Dispatched attempts require an immutable worker and deadline');
  if (!dispatched && (value.dispatchedAt || value.deadlineAt || value.workerId)) issue('Undispatched reservations cannot have execution authority');
  if (value.dispatchedAt && value.deadlineAt && Date.parse(value.deadlineAt) - Date.parse(value.dispatchedAt) !== value.runtimeSeconds * 1_000) issue('The deadline must equal the dispatched runtime allowance');
  if (value.dispatchedAt && Date.parse(value.dispatchedAt) < Date.parse(value.createdAt)) issue('Dispatch cannot precede its reservation');
  if (value.executionKind === 'harness' ? value.runtimeSeconds < 30 : value.runtimeSeconds > 120) issue('Harness turns require 30–3600 seconds; other execution keeps its 120-second maximum');
  const generationUnits = ['document', 'participation', 'engineering', 'delivery-build', 'harness'].includes(value.executionKind) ? 1 : 0;
  if (value.generationUnits !== generationUnits) issue('Document, engineering, build, and harness attempts consume generation allowance');
  if (value.moneyStatus === 'reported' && value.observedMinor === null) issue('Reported money requires an observation');
  if (value.moneyStatus !== 'reported' && value.observedMinor !== null) issue('Only reported money may have an observation');
  if (value.moneyStatus === 'not-applicable' && value.costMinor !== 0 && value.status !== 'released') issue('Execution without API monetary accounting cannot reserve provider money');
  if (value.subscription && (value.moneyStatus !== 'not-applicable' || value.costMinor !== 0 || value.observedMinor !== null)) issue('Subscription usage has no API monetary reservation or reported charge');
  if (value.subscription && (!['document', 'participation', 'engineering'].includes(value.executionKind) || value.runtimeSeconds > value.subscription.limits.runtimeSeconds)) issue('Subscription execution must fit its consent purpose and runtime allowance');
  if (value.subscription && (value.subscription.scope.engagementId !== value.scope.engagementId || Object.keys(value.scope).some(key => value.scope[key as keyof typeof value.scope] !== value.subscription!.scope[key as keyof typeof value.scope]))) issue('Subscription consent must belong to the exact reservation scope');
  if (value.subscription && (value.executionKind === 'document' ? !['document', 'suggestion'].includes(value.subscription.purpose) : value.executionKind !== value.subscription.purpose)) issue('Subscription consent cannot fund a different execution purpose');
  if (value.status === 'reserved' && !['reserved', 'not-applicable'].includes(value.moneyStatus)) issue('An undispatched reservation cannot report provider usage');
  if (value.status === 'dispatched' && !['reserved', 'not-applicable'].includes(value.moneyStatus)) issue('Running attempts retain their original monetary reservation');
  if (value.status === 'uncertain' && !['unknown', 'not-applicable'].includes(value.moneyStatus)) issue('Uncertain provider attempts retain unknown monetary usage');
  if (value.status === 'reconciled' && value.moneyStatus === 'reserved') issue('Stopped provider usage must be reported or explicitly unknown');
  if (value.status !== 'reconciled' && value.observedRuntimeSeconds !== null) issue('Only settled attempts report observed runtime');
  if (value.status === 'released' && value.moneyStatus !== 'not-applicable') issue('Released reservations have no provider invocation');
});
export type BudgetReservation = z.infer<typeof BudgetReservationSchema>;

/** Aggregate projection: no execution, work, actor, or reservation identifiers. */
export const BudgetProjectionSchema = z.strictObject({
  budget: BudgetSchema,
  availableRuntimeSeconds: z.number().int().nonnegative(),
  availableGenerations: z.number().int().nonnegative(),
  availableConcurrency: z.number().int().nonnegative(),
  unknownMoneyReservations: z.number().int().nonnegative(),
  subscriptionAttempts: z.number().int().nonnegative().default(0),
  activeLegacyHolds: z.number().int().nonnegative().optional(),
});
export type BudgetProjection = z.infer<typeof BudgetProjectionSchema>;

export const RuntimeCapabilitiesSchema = z.strictObject({
  structuredOutput: z.boolean(),
  interrupt: z.boolean(),
  resume: z.enum(['native', 'artifact-checkpoint', 'none']),
  toolAuthorization: z.enum(['pre-execution', 'restricted-tools', 'none']),
  usage: z.enum(['reported', 'estimated', 'unavailable']),
  isolationProfiles: z.array(z.string().min(1)),
});
export type RuntimeCapabilities = z.infer<typeof RuntimeCapabilitiesSchema>;

export const StartRunSchema = z.strictObject({
  scope: ScopeSchema,
  runId: IdSchema,
  attemptId: IdSchema,
  idempotencyKey: z.string().min(1),
  fencingGeneration: z.number().int().positive(),
  work: WorkSpecSchema,
  workspaceRef: z.string().min(1),
  contextBundleDigest: DigestSchema,
});
export type StartRun = z.infer<typeof StartRunSchema>;

export const AgentEventSchema = z.strictObject({
  runId: IdSchema,
  sequence: z.number().int().nonnegative(),
  kind: z.enum(['progress', 'artifact', 'usage', 'decision-needed', 'finished']),
  payloadRef: z.string().min(1),
});
export type AgentEvent = z.infer<typeof AgentEventSchema>;

export interface AgentRuntime {
  capabilities(): Promise<RuntimeCapabilities>;
  start(input: StartRun): Promise<{ sessionRef: string }>;
  reconcile(runId: string): Promise<{
    status: 'running' | 'stopped' | 'finished' | 'unknown';
    sessionRef?: string;
  }>;
  events(runId: string, after: number): AsyncIterable<AgentEvent>;
  interrupt(runId: string, reason: string): Promise<void>;
}

export const OperationSchema = z.strictObject({
  id: IdSchema,
  scope: ScopeSchema,
  idempotencyKey: z.string().min(1).max(200),
  type: z.string().min(1),
  targetId: IdSchema,
  status: z.enum(['prepared', 'dispatched', 'confirmed', 'uncertain']),
  receiptRef: z.string().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type Operation = z.infer<typeof OperationSchema>;
