import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '../../packages/persistence/src/index.js';
import { SubscriptionConsentSchema, SubscriptionConsentVersionSchema, subscriptionConsentPayload, type Actor, type Budget, type BudgetReservation, type Membership, type Scope, type SubscriptionConsent, type SubscriptionConnectionRef, type WorkItem } from '../../packages/contracts/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import { createExecutionBudgets } from '../../apps/api/src/budgets.js';
import { createSubscriptionPolicy, subscriptionConsentId } from '../../apps/api/src/subscription.js';
import { activationDigest, applyDatabaseActivation, captureActivationSnapshot, planDatabaseActivation } from './activation-state.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'];
const limits = () => ({ maxEntities: 10_000, maxBytes: 10_000_000, deadline: Date.now() + 60_000 });
const digest = (consent: SubscriptionConsent) => createHash('sha256').update(subscriptionConsentPayload(consent)).digest('hex');

async function fixture() {
  if (!url || new URL(url).hostname !== '127.0.0.1') throw new Error('Use the explicit disposable loopback PostgreSQL fixture');
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  const suffix = randomUUID().replaceAll('-', '');
  const names = [`coform_subscription_source_${suffix}`, `coform_restore_${suffix}`];
  const owned = new Map<string, string>(); const databases: Database[] = [];
  async function cleanup() {
    for (const database of databases) await database.close();
    for (const [name, oid] of owned) {
      const current = await admin<{ oid: string }[]>`SELECT oid::text FROM pg_database WHERE datname=${name}`;
      if (current.length && current[0]!.oid !== oid) throw new Error('Fixture database identity changed; cleanup refused');
      if (current.length) await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
      assert.equal((await admin`SELECT oid FROM pg_database WHERE datname=${name}`).length, 0);
    }
    await admin.end();
  }
  try {
    for (const name of names) {
      await admin.unsafe(`CREATE DATABASE "${name}"`);
      owned.set(name, (await admin<{ oid: string }[]>`SELECT oid::text FROM pg_database WHERE datname=${name}`)[0]!.oid);
      const endpoint = new URL(url); endpoint.pathname = name;
      databases.push(await createDatabase({ url: endpoint.href }));
    }
    const [source, target] = databases as [Database, Database];
    await createApp({ database: source, sessionTokens: {}, webOrigin: 'http://localhost:5173', executionLimits: { limitMinor: 1000, providerReservationMinor: 25, concurrencyLimit: 6, generationLimit: 20, runtimeLimitSeconds: 2000 } });
    for (const actor of (await listEntities<Actor>(source, 'actor')).filter(value => value.kind === 'human')) await source.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', ['https://synthetic.invalid', actor.id, actor.id, `${actor.id}@synthetic.invalid`]);
    const work = (await getEntity<WorkItem>(source, 'work', 'work-discovery'))!;
    const connection: SubscriptionConnectionRef = { id: 'synthetic-account', ownerId: 'human-alex', revision: 1, digest: 'a'.repeat(64) };
    let observed = connection;
    function policy(_database: Database) { return createSubscriptionPolicy({
      observeConnection: async () => ({ connection: observed, status: 'ready', planUsageEnabled: true }),
      membership: async (sql, actor, scope) => {
        const value = (await listEntities<Membership>(sql, 'membership', scope.engagementId)).find(value => value.actorId === actor.id && !value.revokedAt);
        if (!value) throw new Error('Synthetic current membership unavailable'); return value;
      },
    }); }
    async function consent(scope = work.scope, revision = 1, ref = observed) {
      const id = subscriptionConsentId(scope, work.assignee.id, 'document');
      const timestamp = new Date().toISOString();
      const old = await getEntity<SubscriptionConsent>(source, 'subscription-consent', id);
      const draft = SubscriptionConsentSchema.parse({ id, scope, revision, connection: ref, agentId: work.assignee.id, purpose: 'document', model: 'synthetic-model', limits: { runtimeSeconds: 60, attempts: 2, concurrency: 4 }, expiresAt: new Date(Date.now() + 3600_000).toISOString(), enabled: true, createdAt: old?.createdAt ?? timestamp, updatedAt: timestamp, digest: '0'.repeat(64) });
      const value = { ...draft, digest: digest(draft) };
      const registrationId = `subscription-connection-${createHash('sha256').update(JSON.stringify([[scope.organizationId, scope.workspaceId, scope.clientId, scope.clientSpaceId, scope.engagementId], ref.ownerId, ref.id])).digest('hex')}`;
      const previous = await getEntity<{ createdAt: string }>(source, 'subscription-connection', registrationId);
      await putEntity(source, 'subscription-connection', { id: registrationId, scope, connection: ref, revision, label: 'Synthetic recovery account', models: [{ id: value.model, label: 'Synthetic model' }], createdAt: previous?.createdAt ?? timestamp, updatedAt: timestamp });
      await putEntity(source, 'subscription-consent', value);
      await putEntity(source, 'subscription-consent-version', { id: `${id}:${revision}`, scope, consentId: id, consent: value }, true);
      return value;
    }
    const initial = await consent();
    const subscription = policy(source), budgets = createExecutionBudgets(source, { subscription });
    async function attempt(id: string) {
      return source.transaction(async sql => {
        const binding = (await subscription.binding(sql, work.scope, work.assignee, 'document'))!;
        await subscription.admit(sql, { id, scope: work.scope, subscription: binding }, work.assignee, 'document');
        const held = await budgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: id, executionKind: 'document', fencingGeneration: 1, subscription: binding });
        return budgets.dispatch(sql, { id, scope: work.scope, budgetReservationId: held.id, attemptId: held.attemptId, fencingGeneration: 1, subscription: binding }, `worker-${id}`);
      });
    }
    const first = await attempt('before-backup');
    const backup = await captureActivationSnapshot(source, limits());
    for (const value of backup.entities) await putEntity(target, value.kind, value.body as { id: string });
    for (const identity of backup.identities) await target.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', [identity.issuer, identity.subject, identity.actorId, identity.email]);
    observed = { ...connection, revision: 2, digest: 'b'.repeat(64) };
    const currentConsent = await consent(work.scope, 2);
    const later = await attempt('after-backup');
    const outsideScope: Scope = { ...work.scope, engagementId: 'post-backup-scope', clientId: 'post-backup-client' };
    const outside = await consent(outsideScope);
    await putEntity(source, 'subscription-admission', { id: 'outside-admission', scope: outsideScope, binding: { ...later.subscription!, consentId: outside.id, consentRevision: outside.revision, consentDigest: outside.digest, scope: outsideScope, expiresAt: outside.expiresAt }, createdAt: new Date().toISOString() }, true);
    const paid = createExecutionBudgets(source, { providersConfigured: true, limits: { providerReservationMinor: 25 } });
    const paidHold = await source.transaction(async sql => {
      const reservation = await paid.admit(sql, { scope: work.scope, workItemId: work.id, executionId: 'paid-unknown', executionKind: 'document', fencingGeneration: 1 });
      const execution = { id: reservation.executionId, scope: work.scope, budgetReservationId: reservation.id, attemptId: reservation.attemptId, fencingGeneration: 1 };
      const held = await paid.dispatch(sql, execution, 'paid-worker'); await paid.fence(sql, execution); return held;
    });
    const revocation = { id: 'source-revoked-after-backup', scope: work.scope, sourceImportId: 'source-revoked-after-backup', reason: 'Current source revocation', revokedBy: { id: 'human-alex', kind: 'human' }, revokedAt: new Date().toISOString() };
    await putEntity(source, 'source-revocation', revocation, true);
    const current = await captureActivationSnapshot(source, limits()), restored = await captureActivationSnapshot(target, limits());
    const plan = planDatabaseActivation({ source: current, restored, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'c'.repeat(64) });
    return { source, target, current, restored, plan, initial, currentConsent, outside, first, later, paidHold, revocation, work, policy, cleanup };
  } catch (error) { await cleanup(); throw error; }
}

test('actual PostgreSQL recovery carries immutable subscription usage globally and disables consent atomically without replay', { skip: !url }, async () => {
  const f = await fixture();
  try {
    const input = { database: f.target, sourceDatabase: f.source, plan: f.plan, acceptedPlanDigest: activationDigest(f.plan), limits: limits() };
    assert.ok(f.plan.currentAccounting.some(value => value.id === 'outside-admission'));
    const broken: Database = { ...f.target, transaction: action => f.target.transaction(sql => action({ query: async <T extends Row>(statement: string, parameters?: unknown[]) => {
      if (statement === 'DELETE FROM public.sessions') throw new Error('injected interruption after consent fencing');
      return sql.query<T>(statement, parameters);
    } })) };
    await assert.rejects(applyDatabaseActivation({ ...input, database: broken }), /injected interruption/);
    assert.deepEqual(await getEntity(f.target, 'subscription-consent', f.initial.id), f.initial);
    assert.equal(await getEntity(f.target, 'subscription-consent-version', `${f.initial.id}:3`), undefined);
    const receipt = await applyDatabaseActivation(input);
    assert.deepEqual(await applyDatabaseActivation(input), receipt);
    const stopped = SubscriptionConsentSchema.parse(await getEntity(f.target, 'subscription-consent', f.initial.id));
    assert.deepEqual(stopped, { ...f.currentConsent, revision: 3, enabled: false, updatedAt: f.plan.createdAt, digest: stopped.digest });
    assert.equal(stopped.digest, digest(stopped));
    const version = SubscriptionConsentVersionSchema.parse(await getEntity(f.target, 'subscription-consent-version', `${stopped.id}:3`));
    assert.deepEqual(version.consent, stopped);
    assert.deepEqual(await getEntity(f.target, 'subscription-consent-version', `${f.initial.id}:1`), await getEntity(f.source, 'subscription-consent-version', `${f.initial.id}:1`));
    assert.deepEqual(await getEntity(f.target, 'subscription-admission', 'outside-admission'), await getEntity(f.source, 'subscription-admission', 'outside-admission'));
    assert.equal((await getEntity<SubscriptionConsent>(f.target, 'subscription-consent', f.outside.id))!.enabled, false);
    for (const original of [f.first, f.later]) {
      const held = (await getEntity<BudgetReservation>(f.target, 'budget-reservation', original.id))!;
      assert.equal(held.status, 'uncertain'); assert.equal(held.moneyStatus, 'not-applicable'); assert.equal(held.observedMinor, null);
      assert.deepEqual(held.subscription, original.subscription); assert.equal(held.deadlineAt, original.deadlineAt); assert.equal(held.workerId, original.workerId);
    }
    const paid = (await getEntity<BudgetReservation>(f.target, 'budget-reservation', f.paidHold.id))!;
    assert.equal(paid.status, 'uncertain'); assert.equal(paid.moneyStatus, 'unknown'); assert.equal(paid.costMinor, 25);
    const budget = (await getEntity<Budget>(f.target, 'execution-budget', f.first.budgetId))!;
    assert.equal(budget.consumedGenerations, 3); assert.equal(budget.activeReservations, 3); assert.equal(budget.reservedMinor, 25); assert.equal(budget.unknownUsage, true);
    assert.deepEqual(await getEntity(f.target, 'source-revocation', f.revocation.id), f.revocation);
    await assert.rejects(f.policy(f.target).binding(f.target, f.work.scope, f.work.assignee, 'document'), /expired|disabled|consent/i);
    assert.equal(activationDigest(await captureActivationSnapshot(f.source, limits())), activationDigest(f.current));
    // The newly appended disabled version is itself complete source history for
    // a future plan. This is validation, not a second-generation restore claim.
    const activated = await captureActivationSnapshot(f.target, limits());
    assert.doesNotThrow(() => planDatabaseActivation({ source: activated, restored: f.current, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'd'.repeat(64) }));
    // A synthetic explicit new consent does not reset the retained attempt count.
    const renewed = { ...stopped, revision: 4, enabled: true, updatedAt: new Date().toISOString() };
    renewed.digest = digest(renewed);
    await putEntity(f.target, 'subscription-consent', renewed);
    await putEntity(f.target, 'subscription-consent-version', { id: `${renewed.id}:4`, scope: renewed.scope, consentId: renewed.id, consent: renewed }, true);
    const policy = f.policy(f.target), binding = (await policy.binding(f.target, f.work.scope, f.work.assignee, 'document'))!;
    await assert.rejects(f.target.transaction(sql => policy.admit(sql, { id: 'fresh-attempt', scope: f.work.scope, subscription: binding }, f.work.assignee, 'document')), /attempt or concurrent/);
  } finally { await f.cleanup(); }
});

test('subscription restore refuses missing or altered history, rewound declarations and unlinked reservations before mutation', { skip: !url }, async () => {
  const f = await fixture();
  try {
    for (const change of ['missing-version', 'changed-version', 'missing-admission', 'changed-admission', 'changed-reservation', 'missing-pointer', 'rewound-declaration'] as const) {
      const source = structuredClone(f.current);
      const version = source.entities.find(value => value.kind === 'subscription-consent-version' && value.id === `${f.initial.id}:1`)!;
      if (change === 'missing-version') source.entities = source.entities.filter(value => value !== version);
      if (change === 'changed-version') (version.body['consent'] as Record<string, unknown>)['model'] = 'changed-model';
      if (change === 'missing-admission') source.entities = source.entities.filter(value => value.kind !== 'subscription-admission' || value.id !== 'before-backup');
      if (change === 'changed-admission') source.entities.find(value => value.kind === 'subscription-admission' && value.id === 'before-backup')!.body['createdAt'] = new Date(0).toISOString();
      if (change === 'changed-reservation') (source.entities.find(value => value.id === f.first.id)!.body['subscription'] as Record<string, unknown>)['consentDigest'] = 'e'.repeat(64);
      if (change === 'missing-pointer') source.entities = source.entities.filter(value => value.kind !== 'subscription-consent' || value.id !== f.initial.id);
      if (change === 'rewound-declaration') source.entities.find(value => value.kind === 'subscription-connection' && (value.body['scope'] as Scope).engagementId === f.work.scope.engagementId)!.body['revision'] = 0;
      assert.throws(() => planDatabaseActivation({ source, restored: f.restored, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'd'.repeat(64) }), Error, change);
    }
    assert.equal(activationDigest(await captureActivationSnapshot(f.target, limits())), activationDigest(f.restored));
  } finally { await f.cleanup(); }
});
