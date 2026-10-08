import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  SubscriptionAdmissionSchema, SubscriptionConnectionObservationSchema, SubscriptionConnectionRefSchema,
  SubscriptionConnectionRegistrationSchema, SubscriptionConsentSchema, SubscriptionExecutionBindingSchema,
  SubscriptionLimitsSchema, SubscriptionModelChoiceSchema, SubscriptionModelSchema, SubscriptionPurposeSchema,
  subscriptionConsentPayload, type Actor, type ActorRef, type Membership, type Scope,
  type SubscriptionConnectionRef, type SubscriptionConsent, type SubscriptionExecutionBinding, type SubscriptionPurpose,
} from '@coform/contracts';
import { assertHumanAdministrator, assertRevision, assertScope, assertSubscriptionBinding, bindSubscription, DomainError, engineeringDigest } from '@coform/domain';
import { appendEvent, getEntity, putEntity, type Database, type SqlConnection } from '@coform/persistence';

type Environment = { Variables: { actor: Actor } };
type ApiContext = Context<Environment>;
type Execution = { id: string; scope: Scope; subscription?: SubscriptionExecutionBinding | undefined; documentProvider?: unknown };
type MembershipReader = (sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean) => Promise<Membership>;
const fail = (message: string): never => { throw new DomainError('GRANT_DENIED', message); };
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scopeKey = (scope: Scope) => [scope.organizationId, scope.workspaceId, scope.clientId, scope.clientSpaceId, scope.engagementId];
export const subscriptionConsentId = (scope: Scope, agentId: string, purpose: SubscriptionPurpose) => `subscription-${fingerprint([scopeKey(scope), agentId, purpose])}`;
const registrationId = (scope: Scope, connection: SubscriptionConnectionRef) => `subscription-connection-${fingerprint([scopeKey(scope), connection.ownerId, connection.id])}`;

/** A nonsecret observer on the configured runner, never a credential import. */
export function createSubscriptionObserver(configuration: { runnerUrl: string; token: string }) {
  return async (connection: SubscriptionConnectionRef) => {
    const response = await fetch(`${configuration.runnerUrl}/internal/subscription/observe`, {
      method: 'POST', headers: { Authorization: `Bearer ${configuration.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(connection), signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return fail('The subscription connection cannot be verified by its configured runtime.');
    return SubscriptionConnectionObservationSchema.parse(await response.json());
  };
}
export function createSubscriptionPolicy(services: {
  membership: MembershipReader;
  observeConnection?: ((connection: SubscriptionConnectionRef) => Promise<unknown>) | undefined;
  now?: (() => string) | undefined;
}) {
  const now = services.now ?? (() => new Date().toISOString());
  async function observe(connection: SubscriptionConnectionRef) {
    if (!services.observeConnection) return fail('Subscription execution is not configured in this installation.');
    let observation: z.infer<typeof SubscriptionConnectionObservationSchema>;
    try { observation = SubscriptionConnectionObservationSchema.parse(await services.observeConnection(connection)); }
    catch { return fail('The subscription connection cannot be verified by its configured runtime.'); }
    if (observation.status !== 'ready' || !observation.planUsageEnabled || JSON.stringify(observation.connection) !== JSON.stringify(connection)) return fail('The subscription connection is unavailable or its authority changed.');
    return observation;
  }
  async function people(sql: SqlConnection, consent: SubscriptionConsent) {
    const owner = { id: consent.connection.ownerId, kind: 'human' } as const;
    assertHumanAdministrator(owner, await services.membership(sql, owner, consent.scope, true));
    const agent = { id: consent.agentId, kind: 'agent' } as const;
    const permission = await services.membership(sql, agent, consent.scope);
    if (permission.revokedAt || permission.role !== 'agent') return fail('The consent requires an active agent in this engagement.');
    assertScope(consent.scope, permission.scope);
  }
  async function current(sql: SqlConnection, scope: Scope, agent: ActorRef, purpose: SubscriptionPurpose, binding?: SubscriptionExecutionBinding) {
    if (agent.kind !== 'agent') return fail('Shared subscription execution requires the assigned agent.');
    const id = subscriptionConsentId(scope, agent.id, purpose);
    const raw = await getEntity(sql, 'subscription-consent', id);
    if (!raw) { if (binding) return fail('The admitted subscription consent is unavailable.'); return; }
    const consent = SubscriptionConsentSchema.parse(raw);
    assertScope(scope, consent.scope);
    await people(sql, consent);
    const registration = SubscriptionConnectionRegistrationSchema.safeParse(await getEntity(sql, 'subscription-connection', registrationId(scope, consent.connection)));
    if (!registration.success || JSON.stringify(registration.data.connection) !== JSON.stringify(consent.connection) || !registration.data.models.some(model => model.id === consent.model)) return fail('The registered subscription account or declared model changed.');
    assertScope(scope, registration.data.scope);
    // The observer is an external authority read. It must happen after the SQL
    // reads and again at each effect/publication boundary; SQL is not its lock.
    const observation = await observe(consent.connection);
    if (binding) await assertSubscriptionBinding(consent, observation, binding, scope, agent, purpose, now());
    return bindSubscription(consent, observation, scope, agent, purpose, now());
  }
  async function validate(sql: SqlConnection, execution: Execution, agent: ActorRef, purpose: SubscriptionPurpose) {
    if (execution.subscription && execution.documentProvider) return fail('An execution cannot combine API-key and subscription billing authority.');
    if (!execution.subscription) return;
    return current(sql, execution.scope, agent, purpose, execution.subscription);
  }
  return {
    observe,
    binding: current,
    async admit(sql: SqlConnection, execution: Execution, agent: ActorRef, purpose: SubscriptionPurpose) {
      if (!execution.subscription) return;
      const binding = await validate(sql, execution, agent, purpose);
      if (!binding) return fail('The subscription admission is unavailable.');
      // All admissions for the same owner account serialize across engagements.
      // Counts only govern that owner's connection; no hidden identifiers leave.
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`subscription-connection:${binding.connection.ownerId}:${binding.connection.id}`]);
      const [counts] = await sql.query<{ attempts: string; active: string }>(`SELECT
        (SELECT count(*) FROM entities WHERE kind='subscription-admission' AND body->'binding'->>'consentId'=$1 AND id<>$3)::text AS attempts,
        (SELECT count(*) FROM entities WHERE kind='budget-reservation' AND body->'subscription'->'connection'->>'id'=$2 AND body->'subscription'->'connection'->>'ownerId'=$4 AND body->>'executionId'<>$3 AND body->>'status' IN ('reserved','dispatched','uncertain'))::text AS active`, [binding.consentId, binding.connection.id, execution.id, binding.connection.ownerId]);
      if (!counts || Number(counts.attempts) >= binding.limits.attempts || Number(counts.active) >= binding.limits.concurrency) throw new DomainError('BUDGET_EXHAUSTED', 'The subscription owner consent attempt or concurrent execution allowance is exhausted.');
      // Waiting for the global connection lock may outlive revocation/expiry.
      await validate(sql, execution, agent, purpose);
      await putEntity(sql, 'subscription-admission', SubscriptionAdmissionSchema.parse({ id: execution.id, scope: execution.scope, binding, createdAt: now() }), true);
    },
    async authorize(sql: SqlConnection, execution: Execution, agent: ActorRef, purpose: SubscriptionPurpose) {
      const raw = await getEntity(sql, 'subscription-admission', execution.id);
      if (!execution.subscription && !raw) return;
      if (!execution.subscription) return fail('The execution lost its admitted subscription authority.');
      const admitted = SubscriptionAdmissionSchema.safeParse(raw);
      if (!admitted.success || admitted.data.id !== execution.id || JSON.stringify(admitted.data.binding) !== JSON.stringify(SubscriptionExecutionBindingSchema.parse(execution.subscription))) return fail('The immutable subscription admission does not match this execution.');
      assertScope(execution.scope, admitted.data.scope);
      await validate(sql, execution, agent, purpose);
    },
    async reserve(sql: SqlConnection, execution: Execution) {
      const binding = execution.subscription;
      if (!binding) return;
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`subscription-connection:${binding.connection.ownerId}:${binding.connection.id}`]);
      const [count] = await sql.query<{ active: string }>(`SELECT count(*)::text AS active FROM entities WHERE kind='budget-reservation' AND body->'subscription'->'connection'->>'ownerId'=$1 AND body->'subscription'->'connection'->>'id'=$2 AND body->>'executionId'<>$3 AND body->>'status' IN ('reserved','dispatched','uncertain')`, [binding.connection.ownerId, binding.connection.id, execution.id]);
      if (!count || Number(count.active) >= binding.limits.concurrency) throw new DomainError('BUDGET_EXHAUSTED', 'The subscription account already has its allowed concurrent executions.');
      await validate(sql, execution, { kind: 'agent', id: binding.agentId }, binding.purpose);
    },
  };
}
export type SubscriptionPolicy = ReturnType<typeof createSubscriptionPolicy>;

export function registerSubscriptionRoutes(app: Hono<Environment>, services: {
  database: Database; policy: SubscriptionPolicy; membership: MembershipReader;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean): Promise<T>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  session(sql: SqlConnection, context: ApiContext): Promise<void>;
}) {
  const { database, policy, entity, membership, command, parse } = services;
  async function administrator(sql: SqlConnection, context: ApiContext, scope: Scope) {
    const actor = context.get('actor');
    assertHumanAdministrator(actor, await membership(sql, actor, scope, true));
    await services.session(sql, context);
    return actor;
  }
  app.get('/api/engagements/:id/subscriptions', async context => {
    context.header('Cache-Control', 'private, no-store');
    return context.json(await database.transaction(async sql => {
      const engagement = await entity(sql, 'engagement', context.req.param('id'), context.get('actor'));
      await sql.query('SELECT pg_advisory_xact_lock_shared(hashtext($1))', [engagement.scope.engagementId]);
      const actor = await administrator(sql, context, engagement.scope);
      const rows = await sql.query<{ kind: string; body: unknown }>(`SELECT kind,body FROM entities WHERE engagement_id=$1 AND kind IN ('subscription-connection','subscription-consent') AND body->'connection'->>'ownerId'=$2 ORDER BY kind,id LIMIT 201`, [engagement.scope.engagementId, actor.id]);
      if (rows.length > 200) return fail('The subscription settings exceed the supported bounded inventory.');
      const connections = rows.filter(row => row.kind === 'subscription-connection').map(row => SubscriptionConnectionRegistrationSchema.parse(row.body));
      const consents = rows.filter(row => row.kind === 'subscription-consent').map(row => SubscriptionConsentSchema.parse(row.body));
      for (const record of [...connections, ...consents]) assertScope(engagement.scope, record.scope);
      await services.session(sql, context);
      return { scope: engagement.scope, connections, consents, measurement: { monetary: 'unmeasured', planAllowance: 'external', localLimits: ['runtime', 'attempts', 'concurrency'] } };
    }));
  });
  app.post('/api/engagements/:id/subscription-connections', async context => {
    const actor = context.get('actor');
    const engagement = await entity(database, 'engagement', context.req.param('id'), actor, true);
    const input = await parse(context, z.strictObject({ connection: SubscriptionConnectionRefSchema, label: z.string().min(1).max(200), models: z.array(SubscriptionModelChoiceSchema).min(1).max(100).refine(values => new Set(values.map(value => value.id)).size === values.length), expectedRevision: z.number().int().nonnegative() }), 30_000);
    async function authority(sql: SqlConnection) {
      await administrator(sql, context, engagement.scope);
      if (input.connection.ownerId !== actor.id) return fail('Only the subscription account owner can register its connection.');
      await policy.observe(input.connection);
      await services.session(sql, context);
    }
    return context.json(await command(context, engagement.scope, input, async sql => {
      await authority(sql);
      const id = registrationId(engagement.scope, input.connection);
      const previous = await getEntity(sql, 'subscription-connection', id, true);
      const old = previous ? SubscriptionConnectionRegistrationSchema.parse(previous) : undefined;
      if ((old?.revision ?? 0) !== input.expectedRevision) throw new DomainError('REVISION_CONFLICT', 'Refresh the subscription connection before changing its declaration.');
      if (old && (old.connection.ownerId !== actor.id || input.connection.revision < old.connection.revision || input.connection.revision === old.connection.revision && input.connection.digest !== old.connection.digest)) return fail('A connection declaration cannot replace or rewind its authority.');
      const now = new Date().toISOString();
      const registered = SubscriptionConnectionRegistrationSchema.parse({ id, scope: engagement.scope, connection: input.connection, label: input.label, models: input.models, revision: (old?.revision ?? 0) + 1, createdAt: old?.createdAt ?? now, updatedAt: now });
      await putEntity(sql, 'subscription-connection', registered);
      await appendEvent(sql, { type: 'subscription.updated', scope: engagement.scope, aggregateId: id, payload: { ownerId: actor.id, revision: registered.revision } });
      return { connection: registered };
    }, authority), 201);
  });
  app.post('/api/engagements/:id/subscription-consents', async context => {
    const actor = context.get('actor');
    const engagement = await entity(database, 'engagement', context.req.param('id'), actor, true);
    const input = await parse(context, z.strictObject({ connection: SubscriptionConnectionRefSchema, agentId: z.string().min(1).max(128), purpose: SubscriptionPurposeSchema, model: SubscriptionModelSchema, limits: SubscriptionLimitsSchema, expiresAt: z.iso.datetime(), enabled: z.boolean(), expectedRevision: z.number().int().nonnegative() }), 12_000);
    async function authority(sql: SqlConnection) {
      await administrator(sql, context, engagement.scope);
      if (input.connection.ownerId !== actor.id) return fail('Only the subscription owner can grant or revoke this account consent.');
      // Revocation must remain possible after disconnect or agent removal.
      if (input.enabled) {
        const agent = await membership(sql, { kind: 'agent', id: input.agentId }, engagement.scope);
        if (agent.revokedAt || agent.role !== 'agent') return fail('Select an active agent in this engagement.');
        assertScope(engagement.scope, agent.scope);
        await policy.observe(input.connection);
      } else {
        const retained = SubscriptionConsentSchema.safeParse(await getEntity(sql, 'subscription-consent', subscriptionConsentId(engagement.scope, input.agentId, input.purpose)));
        if (!retained.success || retained.data.connection.ownerId !== actor.id) return fail('Only the retained consent owner may disable it.');
      }
      await services.session(sql, context);
    }
    return context.json(await command(context, engagement.scope, input, async sql => {
      await authority(sql);
      const id = subscriptionConsentId(engagement.scope, input.agentId, input.purpose);
      const raw = await getEntity(sql, 'subscription-consent', id, true);
      const old = raw ? SubscriptionConsentSchema.parse(raw) : undefined;
      if ((old?.revision ?? 0) !== input.expectedRevision) throw new DomainError('REVISION_CONFLICT', 'Refresh the owner consent before changing it.');
      if (old?.enabled && old.connection.ownerId !== actor.id) return fail('Another account owner must revoke their consent before its authority can change.');
      if (input.enabled) {
        const registration = SubscriptionConnectionRegistrationSchema.safeParse(await getEntity(sql, 'subscription-connection', registrationId(engagement.scope, input.connection)));
        if (!registration.success || JSON.stringify(registration.data.connection) !== JSON.stringify(input.connection) || !registration.data.models.some(model => model.id === input.model)) return fail('Register the exact account connection and select its declared model first.');
      } else if (!old || JSON.stringify([input.connection, input.agentId, input.purpose, input.model, input.limits, input.expiresAt]) !== JSON.stringify([old.connection, old.agentId, old.purpose, old.model, old.limits, old.expiresAt])) return fail('Disabling consent must preserve its exact retained authority fields.');
      const now = new Date().toISOString();
      if (input.enabled && (Date.parse(input.expiresAt) <= Date.parse(now) || Date.parse(input.expiresAt) > Date.parse(now) + 30 * 86_400_000)) return fail('Consent must expire within the next 30 days.');
      const body = { id, scope: engagement.scope, revision: (old?.revision ?? 0) + 1, connection: input.connection, agentId: input.agentId, purpose: input.purpose, model: input.model, limits: input.limits, expiresAt: input.expiresAt, enabled: input.enabled, createdAt: old?.createdAt ?? now, updatedAt: now };
      const consent = SubscriptionConsentSchema.parse({ ...body, digest: await engineeringDigest(subscriptionConsentPayload(body)) });
      await putEntity(sql, 'subscription-consent', consent);
      await putEntity(sql, 'subscription-consent-version', { id: `${id}:${consent.revision}`, scope: consent.scope, consentId: id, consent }, true);
      await appendEvent(sql, { type: 'subscription.updated', scope: engagement.scope, aggregateId: id, payload: { ownerId: actor.id, revision: consent.revision } });
      return { consent };
    }, authority), 201);
  });
}
