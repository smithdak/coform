import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { appendEvent, createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '../../packages/persistence/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import { createExecutionBudgets } from '../../apps/api/src/budgets.js';
import { type Actor, type Budget, type BudgetReservation, type DispatcherBinding, type Membership, type WorkItem } from '../../packages/contracts/src/index.js';
import { activationDigest, applyDatabaseActivation, captureActivationSnapshot, planDatabaseActivation, type ActivationSnapshot } from './activation-state.js';
import { prepareRecoveryDispatcher } from './activation-dispatcher.js';
import { createDispatcherStore } from '../../apps/api/src/dispatcher.js';

const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
const url = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'];
const limits = () => ({ maxEntities: 10_000, maxBytes: 10_000_000, deadline: Date.now() + 60_000 });

async function fixture() {
  if (!url || !['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Use the explicit disposable loopback PostgreSQL fixture');
  const suffix = randomUUID().replaceAll('-', '');
  const sourceName = `coform_activation_source_${suffix}`, targetName = `coform_restore_${suffix}`;
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  let source: Database | undefined, target: Database | undefined;
  async function cleanup() {
    await source?.close(); await target?.close();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${sourceName}" WITH (FORCE)`);
    await admin.unsafe(`DROP DATABASE IF EXISTS "${targetName}" WITH (FORCE)`); await admin.end();
  }
  try {
    await admin.unsafe(`CREATE DATABASE "${sourceName}"`); await admin.unsafe(`CREATE DATABASE "${targetName}"`);
    const sourceUrl = new URL(url); sourceUrl.pathname = sourceName;
    const targetUrl = new URL(url); targetUrl.pathname = targetName;
    source = await createDatabase({ url: sourceUrl.href }); target = await createDatabase({ url: targetUrl.href });
    await createApp({ database: source, sessionTokens: {}, webOrigin: 'http://localhost:5173', executionLimits: { limitMinor: 1000, providerReservationMinor: 25 } });
    for (const actor of (await listEntities<Actor>(source, 'actor')).filter(value => value.kind === 'human')) await source.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', ['https://fixture.invalid', actor.id, actor.id, `${actor.id}@fixture.invalid`]);
    return { source, target, cleanup };
  } catch (error) { await cleanup(); throw error; }
}
async function copyEntities(snapshot: ActivationSnapshot, target: Database) {
  for (const value of snapshot.entities) await putEntity(target, value.kind, value.body as { id: string });
  for (const value of snapshot.identities) await target.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', [value.issuer, value.subject, value.actorId, value.email]);
}

test('actual PostgreSQL activation keeps current security and post-backup cost holds, fences work, and retries interrupted transactions without replay', { skip: !url }, async () => {
  const value = await fixture();
  try {
    const work = (await getEntity<WorkItem>(value.source, 'work', 'work-discovery'))!;
    await putEntity(value.source, 'work', { ...work, status: 'ready' });
    const budgets = createExecutionBudgets(value.source, { providersConfigured: true, limits: { providerReservationMinor: 25 } });
    const originalRevocation = { id: 'source-already-revoked', scope: work.scope, sourceImportId: 'source-already-revoked', reason: 'Removed source access', revokedBy: { id: 'human-alex', kind: 'human' }, revokedAt: new Date().toISOString() };
    await putEntity(value.source, 'source-revocation', originalRevocation, true);
    let first!: BudgetReservation;
    await value.source.transaction(async sql => {
      first = await budgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: 'run-before-backup', executionKind: 'document', fencingGeneration: 1 });
      first = await budgets.dispatch(sql, { id: first.executionId, scope: first.scope, budgetReservationId: first.id, attemptId: first.attemptId, fencingGeneration: 1 }, 'fixture-worker');
      await putEntity(sql, 'grant', { id: 'grant-before-backup', scope: work.scope, actor: work.assignee, operations: ['draft'], targetIds: [work.id], generation: 1, expiresAt: first.deadlineAt });
      await putEntity(sql, 'run', { id: 'run-before-backup', scope: work.scope, workItemId: work.id, workRevision: work.revision, actor: work.assignee, fencingGeneration: 1, grantId: 'grant-before-backup', status: 'running', summary: 'Provider dispatched once', createdAt: first.createdAt, updatedAt: first.createdAt, leaseExpiresAt: first.deadlineAt, budgetReservationId: first.id, attemptId: first.attemptId, workerId: first.workerId, executionDeadlineAt: first.deadlineAt });
    });
    const archivedDelegation = { id: 'delegation-parent-before-backup', scope: work.scope, mandateId: 'historical-mandate' };
    await putEntity(value.source, 'delegation-parent', archivedDelegation);
    const backup = await captureActivationSnapshot(value.source, limits());
    await copyEntities(backup, value.target);
    await appendEvent(value.target, { type: 'work.ready', scope: work.scope, aggregateId: work.id, payload: { workItem: { ...work, status: 'ready' } } });
    // Represent real post-backup authority and execution changes on the source.
    const jordan = (await getEntity<Membership>(value.source, 'membership', 'membership-jordan'))!;
    await putEntity(value.source, 'membership', { ...jordan, revision: jordan.revision + 1, revokedAt: new Date().toISOString() });
    await putEntity(value.source, 'actor', { id: 'human-current-admin', kind: 'human', name: 'Current administrator', role: 'Administrator', availability: 'active' });
    await putEntity(value.source, 'membership', { id: 'membership-current-admin', actorId: 'human-current-admin', scope: work.scope, role: 'admin', channelIds: [], revision: 1 });
    await value.source.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', ['https://fixture.invalid', 'current-admin', 'human-current-admin', 'current-admin@fixture.invalid']);
    await value.source.query("UPDATE identities SET created_at='2026-01-02 03:04:05.123456+00'::timestamptz WHERE subject='current-admin'");
    await value.source.query("DELETE FROM identities WHERE actor_id='human-alex'");
    const sourceRevocation = { ...originalRevocation, id: 'source-revoked-after-backup', sourceImportId: 'source-revoked-after-backup' };
    const bindingRevocation = { id: 'binding-revoked-after-backup', scope: work.scope, bindingId: 'github-source', bindingRevision: 1, reason: 'Current source binding access revoked', revokedBy: { id: 'human-alex', kind: 'human' }, revokedAt: new Date().toISOString() };
    await putEntity(value.source, 'source-revocation', sourceRevocation, true);
    await putEntity(value.source, 'source-binding-revocation', bindingRevocation, true);
    let postBackup!: BudgetReservation;
    await value.source.transaction(async sql => {
      postBackup = await budgets.admit(sql, { scope: work.scope, workItemId: work.id, executionId: 'run-after-backup', executionKind: 'document', fencingGeneration: 1 });
      postBackup = await budgets.dispatch(sql, { id: postBackup.executionId, scope: postBackup.scope, budgetReservationId: postBackup.id, attemptId: postBackup.attemptId, fencingGeneration: 1 }, 'later-fixture-worker');
    });
    await value.target.query("INSERT INTO sessions(token_hash,actor_id,expires_at) VALUES ('old-session','human-alex',clock_timestamp()+interval '1 hour')");
    await value.target.query("INSERT INTO login_transactions(state_hash,browser_hash,code_verifier,nonce,issuer,expires_at) VALUES ('old-state','old-browser','old-pkce','old-nonce','https://fixture.invalid',clock_timestamp()+interval '1 hour')");
    for (const accepted of [false, true]) await value.target.query('INSERT INTO invitations(id,token_hash,email,issuer,scope,role,channel_ids,invited_by,expires_at,accepted_at,accepted_by) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,clock_timestamp()+interval \'1 day\',$9,$10)', [`invite-${accepted}`, `hash-${accepted}`, 'invite@fixture.invalid', 'https://fixture.invalid', JSON.stringify(work.scope), 'member', '[]', 'human-alex', accepted ? new Date().toISOString() : null, accepted ? 'human-jordan' : null]);
    const delegationRevocation = { id: 'revoked-mandate', scope: work.scope, mandateId: 'revoked-mandate', mandateDigest: 'd'.repeat(64), actor: { id: 'human-alex', kind: 'human' }, reason: 'Human revoked after capture', createdAt: new Date().toISOString() };
    await putEntity(value.source, 'delegation-revocation', delegationRevocation, true);
    const source = await captureActivationSnapshot(value.source, limits());
    const restored = await captureActivationSnapshot(value.target, limits());
    const plan = planDatabaseActivation({ source, restored, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'a'.repeat(64) });
    const approved = activationDigest(plan);
    const previousBinding: DispatcherBinding = { schemaVersion: 1, consumerId: 'dispatcher-source', installationId: 'fixture', logicalTemporalTargetId: 'source-temporal', namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
    const dispatcherInput = { database: value.target, databasePlan: plan, previousBinding, generationId: randomUUID(), limits: limits() };
    await assert.rejects(prepareRecoveryDispatcher(dispatcherInput), /reconciliation must commit/);
    assert.ok(plan.lostSourceEntities.some(row => row.id === postBackup.id));
    for (const change of ['cost', 'currency', 'held-total', 'missing-revocation', 'parent-allocation', 'unlinked-post-backup'] as const) {
      const corrupted = structuredClone(source);
      if (change === 'cost') corrupted.entities.find(row => row.kind === 'budget-reservation' && row.id === first.id)!.body['costMinor'] = 26;
      if (change === 'unlinked-post-backup') corrupted.entities.find(row => row.kind === 'budget-reservation' && row.id === postBackup.id)!.body['parentAllocationId'] = 'missing-parent-allocation';
      if (change === 'parent-allocation') corrupted.entities.find(row => row.kind === 'budget-reservation' && row.id === first.id)!.body['parentAllocationId'] = 'forged-parent-allocation';
      if (change === 'currency') corrupted.entities.find(row => row.kind === 'execution-budget' && row.id === first.budgetId)!.body['currency'] = 'EUR';
      if (change === 'held-total') corrupted.entities.find(row => row.kind === 'execution-budget' && row.id === first.budgetId)!.body['reservedMinor'] = 0;
      if (change === 'missing-revocation') corrupted.entities = corrupted.entities.filter(row => row.id !== originalRevocation.id);
      assert.throws(() => planDatabaseActivation({ source: corrupted, restored, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'a'.repeat(64) }), /authority|provenance|holds|revocation|lineage/);
    }
    await assert.rejects(captureActivationSnapshot(value.source, { ...limits(), maxBytes: 1 }), /declared bound/);
    await assert.rejects(captureActivationSnapshot(value.source, { ...limits(), deadline: 0 }), /deadline/);
    await assert.rejects(captureActivationSnapshot(value.source, { ...limits(), signal: AbortSignal.abort() }));
    const forged = structuredClone(plan); forged.currentSecurity.find(row => row.id === 'membership-jordan')!.body['revokedAt'] = undefined;
    await assert.rejects(applyDatabaseActivation({ database: value.target, sourceDatabase: value.source, plan: forged, acceptedPlanDigest: activationDigest(forged), limits: limits() }), /differs from its verified/);
    await value.target.query("INSERT INTO document_updates(document_id,revision,actor_id,update_base64) VALUES('changed-after-plan',1,'human-alex','AQID')");
    await assert.rejects(applyDatabaseActivation({ database: value.target, sourceDatabase: value.source, plan, acceptedPlanDigest: approved, limits: limits() }), /changed after/);
    await value.target.query("DELETE FROM document_updates WHERE document_id='changed-after-plan'");
    const broken: Database = { ...value.target, transaction: action => value.target.transaction(sql => action({ query: async <T extends Row>(statement: string, parameters?: unknown[]) => {
      if (statement === 'DELETE FROM public.sessions') throw new Error('injected pre-commit interruption');
      return sql.query<T>(statement, parameters);
    } })) };
    await assert.rejects(applyDatabaseActivation({ database: broken, sourceDatabase: value.source, plan, acceptedPlanDigest: approved, limits: limits() }), /injected/);
    assert.equal(await getEntity(value.target, 'recovery-activation', plan.operationId), undefined);
    assert.equal((await getEntity<Membership>(value.target, 'membership', 'membership-jordan'))!.revokedAt, undefined);
    assert.equal(await getEntity(value.target, 'budget-reservation', postBackup.id), undefined);
    await assert.rejects(applyDatabaseActivation({ database: value.target, sourceDatabase: value.source, plan, acceptedPlanDigest: 'b'.repeat(64), limits: limits() }), /Operator acceptance/);
    await assert.rejects(applyDatabaseActivation({ database: value.source, sourceDatabase: value.source, plan, acceptedPlanDigest: approved, limits: limits() }), /physical identity/);
    const completed = await applyDatabaseActivation({ database: value.target, sourceDatabase: value.source, plan, acceptedPlanDigest: approved, limits: limits() });
    assert.ok(completed.fenced >= 3);
    assert.equal(await getEntity(value.target, 'delegation-parent', archivedDelegation.id), undefined);
    assert.deepEqual(await getEntity(value.target, 'delegation-revocation', delegationRevocation.id), delegationRevocation);
    assert.deepEqual(await applyDatabaseActivation({ database: value.target, sourceDatabase: value.source, plan, acceptedPlanDigest: approved, limits: limits() }), completed);
    assert.equal((await getEntity<{ status: string }>(value.target, 'work', work.id))!.status, 'blocked');
    assert.equal((await getEntity<{ status: string }>(value.target, 'run', first.executionId))!.status, 'cancelled');
    assert.ok((await getEntity<{ revokedAt: string }>(value.target, 'grant', 'grant-before-backup'))!.revokedAt);
    assert.ok((await getEntity<Membership>(value.target, 'membership', 'membership-jordan'))!.revokedAt);
    assert.equal((await getEntity<Membership>(value.target, 'membership', 'membership-current-admin'))!.role, 'admin');
    assert.equal((await value.target.query<{ actor_id: string }>("SELECT actor_id FROM identities WHERE subject='current-admin'"))[0]!.actor_id, 'human-current-admin');
    assert.equal((await value.target.query<{ created: string }>("SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US') AS created FROM identities WHERE subject='current-admin'"))[0]!.created, '2026-01-02 03:04:05.123456', 'Current identity provenance retains PostgreSQL microseconds exactly');
    assert.equal((await value.target.query("SELECT actor_id FROM identities WHERE actor_id='human-alex'")).length, 0, 'Deleted source identity cannot sign in to retained membership');
    assert.deepEqual(await getEntity(value.target, 'source-revocation', sourceRevocation.id), sourceRevocation);
    assert.deepEqual(await getEntity(value.target, 'source-binding-revocation', bindingRevocation.id), bindingRevocation);
    const account = (await getEntity<Budget>(value.target, 'execution-budget', first.budgetId))!;
    assert.equal(account.consumedGenerations, 2); assert.equal(account.reservedMinor, 50); assert.equal(account.unknownUsage, true);
    for (const reservation of [first, postBackup]) {
      const retained = (await getEntity<BudgetReservation>(value.target, 'budget-reservation', reservation.id))!;
      assert.equal(retained.status, 'uncertain'); assert.equal(retained.moneyStatus, 'unknown'); assert.equal(retained.attemptId, reservation.attemptId); assert.equal(retained.workerId, reservation.workerId);
    }
    for (const table of ['sessions', 'login_transactions', 'dispatcher_pending_work']) assert.equal((await value.target.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`))[0]!.count, 0);
    const invitations = await value.target.query<{ id: string; revoked: boolean; accepted: boolean }>('SELECT id,revoked_at IS NOT NULL AS revoked,accepted_at IS NOT NULL AS accepted FROM invitations ORDER BY id');
    assert.deepEqual([...invitations], [{ id: 'invite-false', revoked: true, accepted: false }, { id: 'invite-true', revoked: false, accepted: true }]);
    assert.equal(activationDigest(await captureActivationSnapshot(value.source, limits())), activationDigest(source), 'source database must remain unchanged');
    const noAdmin = structuredClone(source); noAdmin.identities = [];
    assert.throws(() => planDatabaseActivation({ source: noAdmin, restored, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'a'.repeat(64) }), /current source administrator/);
    const conflicting = structuredClone(source); conflicting.identities.find(identity => restored.identities.some(previous => previous.subject === identity.subject))!.actorId = 'different-actor';
    assert.throws(() => planDatabaseActivation({ source: conflicting, restored, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'a'.repeat(64) }));
    await value.target.query("INSERT INTO document_updates(document_id,revision,actor_id,update_base64) VALUES('changed-after-commit',1,'human-alex','AQID')");
    await assert.rejects(prepareRecoveryDispatcher(dispatcherInput), /changed after authority reconciliation/);
    await assert.rejects(applyDatabaseActivation({ database: value.target, sourceDatabase: value.source, plan, acceptedPlanDigest: approved, limits: limits() }), /changed before dispatcher isolation/);
    await value.target.query("DELETE FROM document_updates WHERE document_id='changed-after-commit'");
    const dispatcher = await prepareRecoveryDispatcher(dispatcherInput);
    assert.deepEqual(await prepareRecoveryDispatcher(dispatcherInput), dispatcher);
    await value.target.query("INSERT INTO document_updates(document_id,revision,actor_id,update_base64) VALUES('changed-after-dispatcher',1,'human-alex','AQID')");
    await assert.rejects(prepareRecoveryDispatcher(dispatcherInput), /changed before installation activation/);
    await value.target.query("DELETE FROM document_updates WHERE document_id='changed-after-dispatcher'");
    await assert.rejects(prepareRecoveryDispatcher({ ...dispatcherInput, generationId: randomUUID() }), /receipt or retained progress differs/);
    const store = await createDispatcherStore(value.target, [dispatcher.binding]);
    await assert.rejects(store.state(previousBinding.consumerId), /not configured/);
    const ingested = await store.ingest(dispatcher.binding.consumerId, { bindingDigest: dispatcher.bindingDigest, expectedCursor: dispatcher.initialCursor });
    assert.equal(ingested.scanned, 0, 'Restored ready events cannot run in the new workflow generation');
    const stopped = (await getEntity<WorkItem>(value.target, 'work', work.id))!;
    const next = { ...stopped, revision: stopped.revision + 1, status: 'ready' as const };
    await putEntity(value.target, 'work', next);
    await appendEvent(value.target, { type: 'work.ready', scope: work.scope, aggregateId: work.id, payload: { workItem: next } });
    const fresh = await store.ingest(dispatcher.binding.consumerId, { bindingDigest: dispatcher.bindingDigest, expectedCursor: dispatcher.initialCursor });
    assert.equal(fresh.readyEvents, 1, 'A new explicit readiness decision enters the new namespace normally');
    assert.ok(BigInt(fresh.cursor) > BigInt(dispatcher.initialCursor));
  } finally { await value.cleanup(); }
});
