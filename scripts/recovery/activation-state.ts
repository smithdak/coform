import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ActorSchema, BudgetReservationSchema, BudgetSchema, ChannelSchema, DocumentRunSchema,
  EngineeringAttemptSchema, EngineeringJobSchema, EngineeringObservationSchema, MembershipSchema, ParticipationJobSchema, ScopeSchema,
  SharedParticipationPolicySchema, WorkItemSchema,
  SubscriptionAdmissionSchema, SubscriptionConnectionRegistrationSchema, SubscriptionConsentSchema, SubscriptionConsentVersionSchema, SubscriptionExecutionBindingSchema, subscriptionConsentPayload, type SubscriptionConsent,
  SourceRevocationSchema, SourceBindingRevocationSchema, DelegationRevocationSchema,
  PluginInstallationSchema, PluginVersionSchema,
  DelegationProposalSchema, DelegationDecisionSchema, DelegationMandateSchema, DelegationAllocationSchema, DelegationExecutionSchema,
} from '../../packages/contracts/src/index.js';
import { DeliveryJobSchema } from '../../packages/delivery/src/index.js';
import { getEntity, putEntity, type Database, type SqlConnection } from '../../packages/persistence/src/index.js';
import { createExecutionBudgets } from '../../apps/api/src/budgets.js';
import { validatePluginHistory } from './plugin-state.js';
import { currentReviewState, recoveredReviewRevocations, validateReviewHistory } from './review-state.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const entitySchema = z.strictObject({ kind: z.string().min(1), id: z.string().min(1), body: z.record(z.string(), z.unknown()) }).refine(value => value.body['id'] === value.id, 'Entity index and immutable identity differ');
type Entity = z.infer<typeof entitySchema>;
const identitySchema = z.strictObject({ issuer: z.string(), subject: z.string(), actorId: z.string(), email: z.string(), createdAt: z.string().min(1) });
const databaseSchema = z.strictObject({ systemIdentifier: z.string().regex(/^\d+$/), oid: z.string().regex(/^\d+$/), name: z.string().min(1), schemaVersion: z.literal(4) });
const relationalSchema = z.strictObject({ table: z.string(), rows: z.number().int().nonnegative(), sha256: hash });
const relationalTables = ['schema_migrations', 'sessions', 'login_transactions', 'identities', 'invitations', 'outbox', 'command_receipts', 'document_updates', 'operation_journal', 'dispatcher_consumers', 'dispatcher_pending_work'] as const;
export const ActivationSnapshotSchema = z.strictObject({
  version: z.literal(1), database: databaseSchema,
  entities: z.array(entitySchema).max(100_000), identities: z.array(identitySchema).max(100_000),
  relational: z.array(relationalSchema).length(relationalTables.length),
  // Never decrease the source sequence frontier or reuse an old dispatch identity.
  outboxFrontier: z.string().regex(/^\d+$/),
});
export type ActivationSnapshot = z.infer<typeof ActivationSnapshotSchema>;
export type ActivationLimits = { maxEntities: number; maxBytes: number; deadline: number; signal?: AbortSignal };
const delegationHistory = { 'delegation-proposal': DelegationProposalSchema, 'delegation-decision': DelegationDecisionSchema, 'delegation-mandate': DelegationMandateSchema, 'delegation-allocation': DelegationAllocationSchema, 'delegation-execution': DelegationExecutionSchema };
const subscriptionHistory = { 'subscription-admission': SubscriptionAdmissionSchema, 'subscription-consent-version': SubscriptionConsentVersionSchema };
const subscriptionSecurityKinds = new Set(['subscription-connection', 'subscription-consent']);
const accountingKinds = new Set([...Object.keys(subscriptionHistory), ...Object.keys(delegationHistory), 'execution-budget', 'budget-reservation', 'budget-ledger-entry', 'budget-provider-receipt', 'budget-legacy-hold']);
const immutableAccounting = new Set([...Object.keys(subscriptionHistory), ...Object.keys(delegationHistory), 'budget-ledger-entry', 'budget-provider-receipt', 'budget-legacy-hold']);
const securityKinds = new Set(['membership', 'channel', 'participation-policy', 'plugin-installation', 'plugin-version']);
const revocationKinds = new Set(['source-revocation', 'source-binding-revocation', 'delegation-revocation']);
const grantKinds = new Set(['grant', 'delivery-grant', 'engineering-grant', 'engineering-publication-grant', 'engineering-observation-grant']);

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, sorted(child)]));
  return value;
}
export const activationDigest = (value: unknown): string => createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
const key = (value: Entity) => `${value.kind}:${value.id}`;
const scopeKey = (value: unknown) => activationDigest(ScopeSchema.parse(value));
function bounded(limits: ActivationLimits) {
  limits.signal?.throwIfAborted();
  if (Date.now() >= limits.deadline) throw new Error('Installation activation exceeded its overall deadline');
}

export async function captureActivationTransactionSnapshot(sql: SqlConnection, limits: ActivationLimits): Promise<ActivationSnapshot> {
  bounded(limits);
  const identity = (await sql.query<{ systemIdentifier: string; oid: string; name: string; schemaVersion: number; serverVersion: string }>(`SELECT (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier", (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid, current_database() AS name, (SELECT max(version)::int FROM public.schema_migrations) AS "schemaVersion", current_setting('server_version_num') AS "serverVersion"`))[0];
  if (!identity || !/^18\d{4}$/.test(identity.serverVersion)) throw new Error('Activation requires the supported PostgreSQL 18 database');
  const { serverVersion: _, ...database } = identity;
  const size = (await sql.query<{ count: number; bytes: string }>("SELECT count(*)::int AS count, COALESCE(sum(octet_length(body::text)),0)::text AS bytes FROM public.entities WHERE kind NOT IN ('recovery-activation','recovery-dispatcher')"))[0]!;
  if (size.count > limits.maxEntities || Number(size.bytes) > limits.maxBytes) throw new Error('Activation database snapshot exceeds its declared bound');
  const entities = await sql.query<Entity>("SELECT kind,id,body FROM public.entities WHERE kind NOT IN ('recovery-activation','recovery-dispatcher') ORDER BY kind,id LIMIT $1", [limits.maxEntities + 1]);
  const malformed = await sql.query("SELECT id FROM public.entities WHERE kind NOT IN ('recovery-activation','recovery-dispatcher') AND (client_id <> COALESCE(body->'scope'->>'clientId','') OR engagement_id <> COALESCE(body->'scope'->>'engagementId','') OR revision <> COALESCE((body->>'revision')::int,1)) LIMIT 1");
  if (malformed.length) throw new Error('Entity indexes disagree with their retained identities');
  const identities = await sql.query<z.infer<typeof identitySchema>>('SELECT issuer,subject,actor_id AS "actorId",email,created_at::text AS "createdAt" FROM public.identities ORDER BY issuer,subject LIMIT $1', [limits.maxEntities + 1]);
  const sequence = (await sql.query<{ value: string }>('SELECT GREATEST(last_value, (SELECT COALESCE(max(sequence),0) FROM public.outbox))::text AS value FROM public.outbox_sequence_seq'))[0]!.value;
  if (entities.length + identities.length > limits.maxEntities) throw new Error('Activation database snapshot exceeds its entry bound');
  let entries = entities.length, bytes = Number(size.bytes);
  const relational: z.infer<typeof relationalSchema>[] = [];
  for (const table of relationalTables) {
    bounded(limits);
    const size = (await sql.query<{ rows: number; bytes: string }>(`SELECT count(*)::int AS rows,COALESCE(sum(octet_length(to_jsonb(t)::text)),0)::text AS bytes FROM public.${table} t`))[0]!;
    entries += size.rows; bytes += Number(size.bytes);
    if (entries > limits.maxEntities || bytes > limits.maxBytes) throw new Error('Relational activation state exceeds its declared bound');
    // Hash JSON text, including timestamps, binary document updates, receipt and
    // authority columns. Ordering by complete text gives every table a stable
    // inventory without interpreting or rewriting its original records.
    const rows = await sql.query<{ body: string }>(`SELECT to_jsonb(t)::text AS body FROM public.${table} t ORDER BY to_jsonb(t)::text LIMIT $1`, [limits.maxEntities + 1]);
    relational.push({ table, rows: size.rows, sha256: activationDigest(rows.map(row => row.body)) });
  }
  const snapshot = ActivationSnapshotSchema.parse({ version: 1, database, entities, identities, relational, outboxFrontier: sequence });
  if (Buffer.byteLength(JSON.stringify(snapshot)) > limits.maxBytes) throw new Error('Activation database snapshot exceeds its byte bound');
  bounded(limits); return snapshot;
}

/** Read-only: this never runs schema migrations against the stopped source. */
export async function captureActivationSnapshot(database: Database, limits: ActivationLimits): Promise<ActivationSnapshot> {
  if (database.kind !== 'postgres') throw new Error('Supported installation activation requires PostgreSQL');
  return database.transaction(async sql => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await sql.query("SET LOCAL statement_timeout='10s'"); await sql.query("SET LOCAL lock_timeout='2s'");
    return captureActivationTransactionSnapshot(sql, limits);
  });
}

export const DatabaseActivationPlanSchema = z.strictObject({
  version: z.literal(1), operationId: z.string().uuid(), createdAt: z.iso.datetime(), archiveDigest: hash,
  sourceDatabase: databaseSchema, targetDatabase: databaseSchema,
  sourceSnapshotDigest: hash, targetSnapshotDigest: hash,
  // Current authorities and accounting are private review data, never public evidence.
  currentSecurity: z.array(entitySchema), currentIdentities: z.array(identitySchema), currentAccounting: z.array(entitySchema),
  restoredScopeDigests: z.array(hash), lostSourceEntities: z.array(z.strictObject({ kind: z.string(), id: z.string(), digest: hash })),
  changedSourceTables: z.array(relationalSchema),
  outboxFrontier: z.string().regex(/^\d+$/),
  originalTargetFrontier: z.string().regex(/^\d+$/),
});
export type DatabaseActivationPlan = z.infer<typeof DatabaseActivationPlanSchema>;

export function validateSubscriptionHistory(entities: readonly Entity[]) {
  const versions = new Map<string, SubscriptionConsent>();
  const grouped = new Map<string, SubscriptionConsent[]>();
  for (const value of entities.filter(value => value.kind === 'subscription-consent-version')) {
    const version = SubscriptionConsentVersionSchema.parse(value.body), consent = version.consent;
    if (version.id !== `${consent.id}:${consent.revision}` || version.consentId !== consent.id || scopeKey(version.scope) !== scopeKey(consent.scope) || createHash('sha256').update(subscriptionConsentPayload(consent)).digest('hex') !== consent.digest) throw new Error('Subscription consent history lost its exact immutable identity or digest');
    if (versions.has(version.id)) throw new Error('Subscription consent history contains duplicate versions');
    versions.set(version.id, consent);
    const history = grouped.get(consent.id) ?? []; history.push(consent); grouped.set(consent.id, history);
  }
  const declarations = entities.filter(value => value.kind === 'subscription-connection').map(value => SubscriptionConnectionRegistrationSchema.parse(value.body));
  const declarationKeys = new Set(declarations.map(value => JSON.stringify([scopeKey(value.scope), value.connection.ownerId, value.connection.id])));
  const current = new Map(entities.filter(value => value.kind === 'subscription-consent').map(value => { const consent = SubscriptionConsentSchema.parse(value.body); return [consent.id, consent] as const; }));
  for (const [id, history] of grouped) {
    history.sort((a, b) => a.revision - b.revision);
    const first = history[0]!, latest = history.at(-1)!;
    if (history.some((consent, index) => consent.revision !== index + 1 || scopeKey(consent.scope) !== scopeKey(first.scope) || consent.agentId !== first.agentId || consent.purpose !== first.purpose || consent.createdAt !== first.createdAt) || activationDigest(current.get(id) ?? null) !== activationDigest(latest)) throw new Error('Subscription consent history or current pointer is incomplete or changed');
  }
  for (const consent of current.values()) {
    if (!versions.has(`${consent.id}:${consent.revision}`) || !declarationKeys.has(JSON.stringify([scopeKey(consent.scope), consent.connection.ownerId, consent.connection.id]))) throw new Error('Subscription consent lost its retained version or connection declaration');
  }
  const admissions = new Map(entities.filter(value => value.kind === 'subscription-admission').map(value => { const admission = SubscriptionAdmissionSchema.parse(value.body); return [admission.id, admission] as const; }));
  for (const admission of admissions.values()) {
    const binding = admission.binding, consent = versions.get(`${binding.consentId}:${binding.consentRevision}`);
    if (!consent || !consent.enabled || scopeKey(admission.scope) !== scopeKey(binding.scope)) throw new Error('Subscription admission lost its original consent authority');
    const expected = SubscriptionExecutionBindingSchema.parse({ version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection: consent.connection, consentId: consent.id, consentRevision: consent.revision, consentDigest: consent.digest, scope: consent.scope, agentId: consent.agentId, purpose: consent.purpose, model: consent.model, limits: consent.limits, expiresAt: consent.expiresAt });
    if (activationDigest(binding) !== activationDigest(expected)) throw new Error('Subscription admission changed its original consent binding');
  }
  for (const value of entities.filter(value => value.kind === 'budget-reservation')) {
    const reservation = BudgetReservationSchema.parse(value.body);
    if (reservation.subscription && activationDigest(admissions.get(reservation.executionId)?.binding ?? null) !== activationDigest(reservation.subscription)) throw new Error('Subscription reservation lost its immutable admission binding');
  }
}

/** Prepare exact current-authority and lost-work evidence before any restored mutation. */
export function planDatabaseActivation(input: { source: ActivationSnapshot; restored: ActivationSnapshot; operationId: string; createdAt: string; archiveDigest: string }): DatabaseActivationPlan {
  const source = ActivationSnapshotSchema.parse(input.source), restored = ActivationSnapshotSchema.parse(input.restored);
  validatePluginHistory(source.entities, restored.entities);
  validateReviewHistory(source.entities, restored.entities);
  if (source.database.systemIdentifier === restored.database.systemIdentifier && source.database.oid === restored.database.oid) throw new Error('Restored activation must use a distinct database');
  const old = new Map(restored.entities.map(value => [key(value), value]));
  const current = new Map(source.entities.map(value => [key(value), value]));
  const scopes = new Set(restored.entities.filter(value => value.kind === 'engagement').map(value => scopeKey(value.body['scope'])));
  const inScope = (value: Entity) => value.body['scope'] && scopes.has(scopeKey(value.body['scope']));
  const security = source.entities.filter(value => subscriptionSecurityKinds.has(value.kind) || (securityKinds.has(value.kind) || revocationKinds.has(value.kind)) && inScope(value));
  // Immutable findings and withdrawals are global current history, like
  // accounting. They grant neither source access nor permission to run a task.
  security.push(...currentReviewState(source.entities));
  // Subscription history crosses engagement backup boundaries: deleting a
  // post-backup admission would reset the owner's account attempt allowance.
  validateSubscriptionHistory(source.entities);
  validateSubscriptionHistory(restored.entities);
  for (const value of restored.entities.filter(value => subscriptionSecurityKinds.has(value.kind))) {
    const latest = current.get(key(value));
    if (!latest || scopeKey(latest.body['scope']) !== scopeKey(value.body['scope']) || Number(latest.body['revision']) < Number(value.body['revision'])) throw new Error('Current subscription authority cannot omit, rescope or rewind a restored declaration');
    if (latest.body['revision'] === value.body['revision'] && activationDigest(latest) !== activationDigest(value)) throw new Error('The same subscription authority revision changed after the backup');
    if (value.kind === 'subscription-connection') {
      const before = SubscriptionConnectionRegistrationSchema.parse(value.body), after = SubscriptionConnectionRegistrationSchema.parse(latest.body);
      if (before.connection.id !== after.connection.id || before.connection.ownerId !== after.connection.ownerId || after.connection.revision < before.connection.revision || after.connection.revision === before.connection.revision && after.connection.digest !== before.connection.digest || before.createdAt !== after.createdAt) throw new Error('Current subscription connection changed its retained ownership or authority');
    }
  }
  for (const value of restored.entities.filter(value => revocationKinds.has(value.kind))) {
    const latest = current.get(key(value));
    if (!latest || activationDigest(latest) !== activationDigest(value)) throw new Error('Current source cannot remove or alter an immutable source revocation');
  }
  for (const value of security) {
    if (value.kind === 'delegation-revocation') DelegationRevocationSchema.parse(value.body);
    if (value.kind === 'source-revocation') SourceRevocationSchema.parse(value.body);
    if (value.kind === 'source-binding-revocation') SourceBindingRevocationSchema.parse(value.body);
    if (value.kind === 'plugin-installation') PluginInstallationSchema.parse(value.body);
    if (value.kind === 'plugin-version') PluginVersionSchema.parse(value.body);
  }
  for (const value of security) {
    const previous = old.get(key(value));
    if (previous && scopeKey(previous.body['scope']) !== scopeKey(value.body['scope'])) throw new Error('A retained security identity changed scope after the backup');
  }
  const members = security.filter(value => value.kind === 'membership').map(value => MembershipSchema.parse(value.body));
  const channels = new Map(security.filter(value => value.kind === 'channel').map(value => [value.id, ChannelSchema.parse(value.body)]));
  for (const scope of scopes) {
    if (!members.some(member => scopeKey(member.scope) === scope && member.role === 'admin' && !member.revokedAt && current.get(`actor:${member.actorId}`)?.body['kind'] === 'human' && source.identities.some(identity => identity.actorId === member.actorId))) throw new Error('Every restored engagement requires a current source administrator with a retained identity');
  }
  const actors = new Set(members.map(member => member.actorId));
  for (const member of members.filter(value => !value.revokedAt)) {
    if (member.channelIds.some(id => !channels.has(id) || scopeKey(channels.get(id)!.scope) !== scopeKey(member.scope))) throw new Error('Current source membership references a missing or differently scoped channel');
  }
  for (const channel of channels.values()) for (const actor of channel.memberIds) actors.add(actor);
  for (const actorId of actors) {
    const actor = current.get(`actor:${actorId}`);
    if (!actor) throw new Error('Current security authority references a missing actor');
    ActorSchema.parse(actor.body); security.push(actor);
  }
  for (const policy of security.filter(value => value.kind === 'participation-policy')) SharedParticipationPolicySchema.parse(policy.body);
  const identities = source.identities.filter(identity => actors.has(identity.actorId));
  for (const identity of restored.identities) {
    const present = source.identities.find(value => value.issuer === identity.issuer && value.subject === identity.subject);
    if (present && present.actorId !== identity.actorId || source.identities.some(value => value.actorId === identity.actorId && (value.issuer !== identity.issuer || value.subject !== identity.subject))) throw new Error('Identity provenance conflicts between source and restored state');
  }
  const accounting = source.entities.filter(value => accountingKinds.has(value.kind));
  for (const value of restored.entities.filter(value => accountingKinds.has(value.kind))) {
    const latest = current.get(key(value));
    if (!latest) throw new Error('Current source accounting cannot omit a restored ledger record');
    if (immutableAccounting.has(value.kind) && activationDigest(latest) !== activationDigest(value)) throw new Error('Immutable accounting provenance changed after the backup');
    if (value.kind === 'execution-budget') {
      const before = BudgetSchema.parse(value.body), after = BudgetSchema.parse(latest.body);
      if (scopeKey(before.scope) !== scopeKey(after.scope) || before.currency !== after.currency || before.accountingStartedAt !== after.accountingStartedAt || before.historicalUsage !== after.historicalUsage || after.revision < before.revision || after.consumedGenerations < before.consumedGenerations || after.consumedRuntimeSeconds < before.consumedRuntimeSeconds || after.observedMinor < before.observedMinor) throw new Error('Current source accounting would regress restored usage or change its provenance');
    }
    if (value.kind === 'budget-reservation') {
      const before = BudgetReservationSchema.parse(value.body), after = BudgetReservationSchema.parse(latest.body);
      const immutable = ['id', 'budgetId', 'scope', 'workItemId', 'executionKind', 'executionId', 'attemptId', 'fencingGeneration', 'parentAllocationId', 'subscription', 'costMinor', 'runtimeSeconds', 'generationUnits', 'createdAt'] as const;
      if (immutable.some(field => activationDigest(before[field] ?? null) !== activationDigest(after[field] ?? null)) || after.revision < before.revision || before.workerId && (before.workerId !== after.workerId || before.dispatchedAt !== after.dispatchedAt || before.deadlineAt !== after.deadlineAt)) throw new Error('Current source reservation changed its original execution authority');
    }
  }
  for (const value of accounting) { if (Object.hasOwn(subscriptionHistory, value.kind)) subscriptionHistory[value.kind as keyof typeof subscriptionHistory].parse(value.body); if (Object.hasOwn(delegationHistory, value.kind)) delegationHistory[value.kind as keyof typeof delegationHistory].parse(value.body); if (value.kind === 'execution-budget') BudgetSchema.parse(value.body); if (value.kind === 'budget-reservation') BudgetReservationSchema.parse(value.body); }
  const budgets = accounting.filter(value => value.kind === 'execution-budget').map(value => BudgetSchema.parse(value.body));
  const reservations = accounting.filter(value => value.kind === 'budget-reservation').map(value => BudgetReservationSchema.parse(value.body));
  for (const reservation of reservations) if (!budgets.some(budget => budget.id === reservation.budgetId && scopeKey(budget.scope) === scopeKey(reservation.scope))) throw new Error('A current reservation has no matching budget authority');
  for (const reservation of reservations.filter(value => value.parentAllocationId)) {
    const allocation = accounting.find(value => value.kind === 'delegation-allocation' && value.id === reservation.parentAllocationId);
    const execution = accounting.find(value => value.kind === 'delegation-execution' && value.body['reservationId'] === reservation.id);
    if (!allocation || scopeKey(allocation.body['scope']) !== scopeKey(reservation.scope) || !execution || scopeKey(execution.body['scope']) !== scopeKey(reservation.scope) || execution.body['attemptId'] !== reservation.attemptId || execution.body['runId'] !== reservation.executionId || execution.body['workItemId'] !== reservation.workItemId || (execution.body['binding'] as { allocationId?: string }).allocationId !== reservation.parentAllocationId) throw new Error('A delegated reservation lost its immutable parent allocation or invocation lineage');
  }
  for (const budget of budgets) {
    const held = reservations.filter(value => value.budgetId === budget.id);
    const undispatched = held.filter(value => value.status === 'reserved');
    const dispatched = held.filter(value => ['dispatched', 'uncertain', 'reconciled'].includes(value.status));
    const sum = (values: typeof held, field: 'costMinor' | 'runtimeSeconds' | 'generationUnits' | 'observedMinor') => values.reduce((total, value) => total + (value[field] ?? 0), 0);
    if (budget.reservedMinor !== sum(held.filter(value => ['reserved', 'unknown'].includes(value.moneyStatus)), 'costMinor') || budget.observedMinor !== sum(held, 'observedMinor') || budget.activeReservations !== held.filter(value => ['reserved', 'dispatched', 'uncertain'].includes(value.status)).length || budget.reservedRuntimeSeconds !== sum(undispatched, 'runtimeSeconds') || budget.reservedGenerations !== sum(undispatched, 'generationUnits') || budget.consumedRuntimeSeconds !== sum(dispatched, 'runtimeSeconds') || budget.consumedGenerations !== sum(dispatched, 'generationUnits') || budget.unknownUsage !== held.some(value => value.moneyStatus === 'unknown')) throw new Error('Current accounting totals disagree with retained reservation holds');
  }
  return DatabaseActivationPlanSchema.parse({
    version: 1, operationId: input.operationId, createdAt: input.createdAt, archiveDigest: input.archiveDigest,
    sourceDatabase: source.database, targetDatabase: restored.database, sourceSnapshotDigest: activationDigest(source), targetSnapshotDigest: activationDigest(restored),
    currentSecurity: security.sort((a, b) => key(a).localeCompare(key(b))), currentIdentities: identities, currentAccounting: accounting,
    restoredScopeDigests: [...scopes].sort(), outboxFrontier: String(BigInt(source.outboxFrontier) > BigInt(restored.outboxFrontier) ? BigInt(source.outboxFrontier) : BigInt(restored.outboxFrontier)),
    originalTargetFrontier: restored.outboxFrontier,
    lostSourceEntities: source.entities.filter(value => !old.has(key(value)) || activationDigest(old.get(key(value))) !== activationDigest(value)).map(value => ({ kind: value.kind, id: value.id, digest: activationDigest(value) })),
    changedSourceTables: source.relational.filter(value => activationDigest(restored.relational.find(previous => previous.table === value.table)) !== activationDigest(value)),
  });
}

const message = 'Stopped by installation recovery. Review the restored work before requesting another attempt.';
function fenceEntity(value: Entity, at: string): Entity | undefined {
  const body = value.body;
  if (grantKinds.has(value.kind) && !body['revokedAt']) return { ...value, body: { ...body, revokedAt: at } };
  if (value.kind === 'work' && ['ready', 'running'].includes(String(body['status']))) return { ...value, body: WorkItemSchema.parse({ ...body, status: 'blocked', revision: Number(body['revision']) + 1, updatedAt: at }) };
  if (value.kind === 'run' && body['status'] === 'running') return { ...value, body: DocumentRunSchema.parse({ ...body, status: 'cancelled', summary: message, updatedAt: at }) };
  if (value.kind === 'engineering-job' && ['queued', 'running'].includes(String(body['status']))) return { ...value, body: EngineeringJobSchema.parse({ ...body, status: 'cancelled', summary: message, revision: Number(body['revision']) + 1, updatedAt: at }) };
  if (value.kind === 'engineering-attempt' && body['status'] === 'dispatched') return { ...value, body: EngineeringAttemptSchema.parse({ ...body, status: 'uncertain' }) };
  if (value.kind === 'engineering-observation' && body['status'] === 'running') return { ...value, body: EngineeringObservationSchema.parse({ ...body, status: 'blocked', revision: Number(body['revision']) + 1, updatedAt: at }) };
  if (value.kind === 'delivery-job' && ['queued', 'running', 'dispatched'].includes(String(body['status']))) return { ...value, body: DeliveryJobSchema.parse({ ...body, status: body['status'] === 'dispatched' ? 'uncertain' : 'cancelled', summary: message, revision: Number(body['revision']) + 1, updatedAt: at }) };
  if (value.kind === 'participation-job' && ['queued', 'running'].includes(String(body['status']))) return { ...value, body: ParticipationJobSchema.parse({ ...body, status: 'cancelled', summary: message, updatedAt: at }) };
  if (value.kind === 'harness-turn' && body['status'] === 'dispatched') return { ...value, body: { ...body, status: 'uncertain' } };
  return undefined;
}

/** Mutate only the verified replacement, atomically; original attempts/intents remain unchanged. */
export async function applyDatabaseActivation(input: { database: Database; sourceDatabase: Database; plan: DatabaseActivationPlan; acceptedPlanDigest: string; limits: ActivationLimits }): Promise<{ planDigest: string; fenced: number; accountingRecords: number; postStateDigest: string }> {
  const plan = DatabaseActivationPlanSchema.parse(input.plan);
  const planDigest = activationDigest(plan);
  if (input.acceptedPlanDigest !== planDigest) throw new Error('Operator acceptance must match the exact private activation plan');
  if (input.database.kind !== 'postgres') throw new Error('Activation requires PostgreSQL');
  const source = await captureActivationSnapshot(input.sourceDatabase, input.limits);
  if (activationDigest(source) !== plan.sourceSnapshotDigest) throw new Error('Source authority or accounting changed after the reviewed activation plan');
  return input.database.transaction(async sql => {
    bounded(input.limits);
    await sql.query("SET LOCAL lock_timeout='2s'"); await sql.query("SET LOCAL statement_timeout='10s'");
    await sql.query('SELECT pg_advisory_xact_lock(782818)');
    const currentDatabase = (await sql.query<{ oid: string; name: string; systemIdentifier: string }>('SELECT (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,current_database() AS name,(SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier"'))[0]!;
    if (currentDatabase.oid !== plan.targetDatabase.oid || currentDatabase.name !== plan.targetDatabase.name || currentDatabase.systemIdentifier !== plan.targetDatabase.systemIdentifier) throw new Error('Activation database physical identity differs from the reviewed replacement');
    const completed = await getEntity<{ id: string; planDigest: string; fenced: number; accountingRecords: number; postStateDigest: string }>(sql, 'recovery-activation', plan.operationId);
    if (completed) {
      if (completed.planDigest !== planDigest) throw new Error('This activation operation already records a different immutable plan');
      if (!await getEntity(sql, 'recovery-dispatcher', `dispatcher:${plan.operationId}`) && activationDigest(await captureActivationTransactionSnapshot(sql, input.limits)) !== completed.postStateDigest) throw new Error('Prepared replacement database changed before dispatcher isolation');
      return { planDigest, fenced: completed.fenced, accountingRecords: completed.accountingRecords, postStateDigest: completed.postStateDigest };
    }
    await sql.query('LOCK TABLE public.entities,public.identities,public.invitations,public.sessions,public.login_transactions,public.dispatcher_consumers,public.dispatcher_pending_work,public.outbox IN EXCLUSIVE MODE');
    const snapshot = await captureActivationTransactionSnapshot(sql, input.limits);
    // Sequence allocation is nontransactional; interrupted attempts may have
    // advanced it without committing any data. Such advances are never undone.
    if (BigInt(snapshot.outboxFrontier) < BigInt(plan.originalTargetFrontier)) throw new Error('Replacement sequence frontier regressed');
    const originalSnapshot = { ...snapshot, outboxFrontier: plan.originalTargetFrontier };
    if (activationDigest(originalSnapshot) !== plan.targetSnapshotDigest || activationDigest(snapshot.database) !== activationDigest(plan.targetDatabase)) throw new Error('Replacement database changed after the reviewed activation plan');
    const regenerated = planDatabaseActivation({ source, restored: originalSnapshot, operationId: plan.operationId, createdAt: plan.createdAt, archiveDigest: plan.archiveDigest });
    if (activationDigest(regenerated) !== planDigest) throw new Error('Activation plan differs from its verified source and replacement snapshots');
    const put = async (value: Entity) => {
      bounded(input.limits);
      await putEntity(sql, value.kind, value.body as { id: string });
    };
    const sourceSecurity = new Map(plan.currentSecurity.map(value => [key(value), value]));
    for (const value of snapshot.entities.filter(value => securityKinds.has(value.kind))) {
      if (sourceSecurity.has(key(value))) continue;
      if (value.kind === 'membership') await put({ ...value, body: MembershipSchema.parse({ ...value.body, revokedAt: plan.createdAt, revision: Number(value.body['revision']) + 1 }) });
      else if (value.kind === 'channel') await put({ ...value, body: ChannelSchema.parse({ ...value.body, memberIds: [], archivedAt: plan.createdAt }) });
      else await put({ ...value, body: SharedParticipationPolicySchema.parse({ ...value.body, enabled: false, revision: Number(value.body['revision']) + 1, updatedAt: plan.createdAt }) });
    }
    for (const value of plan.currentSecurity) await put(value);
    // Login authority is exactly the current source projection. The original
    // identities remain preserved in the private archive, never reactivated by
    // leaving a deleted issuer/subject row behind on the replacement.
    await sql.query('DELETE FROM public.identities');
    // Bind as text before PostgreSQL parses the timestamp. A timestamp-typed
    // driver parameter would pass through JavaScript Date and lose microseconds.
    for (const identity of plan.currentIdentities) await sql.query('INSERT INTO public.identities(issuer,subject,actor_id,email,created_at) VALUES ($1,$2,$3,$4,$5::text::timestamptz)', [identity.issuer, identity.subject, identity.actorId, identity.email, identity.createdAt]);
    for (const value of plan.currentAccounting) await put(value);
    // Allocate all new recovery events above both pre-restore histories.
    await sql.query("SELECT setval('public.outbox_sequence_seq',GREATEST($1::bigint,(SELECT last_value FROM public.outbox_sequence_seq)),true)", [plan.outboxFrontier]);
    const budgets = createExecutionBudgets(input.database);
    for (const value of plan.currentAccounting.filter(value => value.kind === 'budget-reservation')) {
      const held = BudgetReservationSchema.parse(value.body);
      await budgets.fence(sql, { id: held.executionId, scope: held.scope, budgetReservationId: held.id, attemptId: held.attemptId, fencingGeneration: held.fencingGeneration, ...(held.subscription ? { subscription: held.subscription } : {}), ...(held.workerId ? { workerId: held.workerId } : {}) });
    }
    let fenced = 0;
    for (const value of snapshot.entities) { const changed = fenceEntity(value, plan.createdAt); if (changed) { await put(changed); fenced++; } }
    for (const value of recoveredReviewRevocations(plan.currentSecurity, { operationId: plan.operationId, planDigest, createdAt: plan.createdAt })) {
      bounded(input.limits);
      await putEntity(sql, value.kind, value.body as { id: string }, true);
      fenced++;
    }
    // A retained disabled pointer deliberately prevents legacy paid-provider
    // fallback. Recovery does not infer new account consent from restored bytes.
    for (const value of plan.currentSecurity.filter(value => value.kind === 'subscription-consent')) {
      const previous = SubscriptionConsentSchema.parse(value.body);
      const body = { ...previous, enabled: false, revision: previous.revision + 1, updatedAt: plan.createdAt };
      const consent = SubscriptionConsentSchema.parse({ ...body, digest: createHash('sha256').update(subscriptionConsentPayload(body)).digest('hex') });
      await putEntity(sql, 'subscription-consent-version', SubscriptionConsentVersionSchema.parse({ id: `${consent.id}:${consent.revision}`, scope: consent.scope, consentId: consent.id, consent }), true);
      await putEntity(sql, 'subscription-consent', consent);
      fenced++;
    }
    // A restored child requires a fresh human mandate: immutable delegation
    // history and leaf holds survive, but no old parent pointer can admit work.
    await sql.query("DELETE FROM public.entities WHERE kind='delegation-parent'");
    await sql.query('DELETE FROM public.sessions'); await sql.query('DELETE FROM public.login_transactions');
    await sql.query('UPDATE public.invitations SET revoked_at=$1 WHERE accepted_at IS NULL AND revoked_at IS NULL', [plan.createdAt]);
    await sql.query('DELETE FROM public.dispatcher_pending_work');
    await sql.query('UPDATE public.dispatcher_consumers SET cursor=GREATEST(cursor,$1::bigint),updated_at=$2', [plan.outboxFrontier, plan.createdAt]);
    const postStateDigest = activationDigest(await captureActivationTransactionSnapshot(sql, input.limits));
    const receipt = { id: plan.operationId, planDigest, postStateDigest, fenced, accountingRecords: plan.currentAccounting.length, createdAt: plan.createdAt, sourceSnapshotDigest: plan.sourceSnapshotDigest, targetSnapshotDigest: plan.targetSnapshotDigest, authorityReview: 'explicit-operator-accepted', dispatch: 'fenced-no-replay', sourceAccounting: 'current-preserved' };
    await putEntity(sql, 'recovery-activation', receipt, true);
    bounded(input.limits);
    return { planDigest, fenced, accountingRecords: plan.currentAccounting.length, postStateDigest };
  });
}
