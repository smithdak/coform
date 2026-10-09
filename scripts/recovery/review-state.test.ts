import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { createDatabase, getEntity, listEntities, putEntity, type Database, type Row } from '../../packages/persistence/src/index.js';
import { type Actor, type ArtifactVersion, type BudgetReservation, type ContextBundle, type DeliverableReviewAssignment, type DeliverableReviewRuntimeInput, type DocumentRun, type ReviewPolicy, type WorkItem, reviewPolicyPayload } from '../../packages/contracts/src/index.js';
import { createApp } from '../../apps/api/src/app.js';
import { selectAcceptedRequirement } from '../../apps/api/tests/fixtures/requirements.js';
import { SUGGESTION_TEST_LIMITS } from '../../apps/api/tests/fixtures/document-suggestions.js';
import { activationDigest, ActivationSnapshotSchema, applyDatabaseActivation, captureActivationSnapshot, planDatabaseActivation, type ActivationSnapshot } from './activation-state.js';
import { currentReviewState, recoveredReviewRevocations, validateReviewHistory } from './review-state.js';
import { classifyDisposalSnapshot } from './disposal-state.js';

const url = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'];
const limits = () => ({ maxEntities: 10_000, maxBytes: 10_000_000, deadline: Date.now() + 60_000 });
type Entity = ActivationSnapshot['entities'][number];
async function snapshot(database: Database, oid: string): Promise<ActivationSnapshot> {
  if (database.kind === 'postgres') return captureActivationSnapshot(database, limits());
  return ActivationSnapshotSchema.parse({ version: 1, database: { systemIdentifier: '123', oid, name: `review_${oid}`, schemaVersion: 4 },
    entities: await database.query<Entity>('SELECT kind,id,body FROM entities ORDER BY kind,id'),
    identities: (await listEntities<Actor>(database, 'actor')).filter(actor => actor.kind === 'human').map(actor => ({ issuer: 'https://synthetic.invalid', subject: actor.id, actorId: actor.id, email: `${actor.id}@synthetic.invalid`, createdAt: new Date().toISOString() })), relational: ['schema_migrations', 'sessions', 'login_transactions', 'identities', 'invitations', 'outbox', 'command_receipts', 'document_updates', 'operation_journal', 'dispatcher_consumers', 'dispatcher_pending_work'].map(table => ({ table, rows: 0, sha256: '0'.repeat(64) })), outboxFrontier: '1' });
}
async function fixture(database: Database, backup: (snapshot: ActivationSnapshot) => Promise<void> = async () => {}) {
  const origin = 'http://review-recovery.invalid', serviceToken = 'synthetic-review-service'; let cookie = '';
  const app = await createApp({ database, webOrigin: origin, serviceToken, providersConfigured: true, executionLimits: SUGGESTION_TEST_LIMITS, sessionTokens: { 'synthetic-review-owner': 'human-alex' } });
  async function request(path: string, method = 'GET', body?: unknown) { return app.request(path, { method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
  async function internal(path: string, body?: unknown) { return app.request(`/api/internal${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) }); }
  async function json<T>(response: Response, status = 200): Promise<T> { const body = await response.json(); assert.equal(response.status, status, JSON.stringify(body)); return body as T; }
  cookie = (await request('/api/auth/session', 'POST', { token: 'synthetic-review-owner' })).headers.get('set-cookie')!.split(';')[0]!;
  for (const actor of (await listEntities<Actor>(database, 'actor')).filter(value => value.kind === 'human')) await database.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', ['https://synthetic.invalid', actor.id, actor.id, `${actor.id}@synthetic.invalid`]);
  async function assign(reviewerId = 'agent-analyst') {
    const created = await json<{ workItem: WorkItem }>(await request('/api/engagements/eng-northstar/work-items', 'POST', { title: 'Recovery review fixture', assigneeId: 'human-alex' }), 201);
    const selected = await selectAcceptedRequirement(request, created.workItem);
    const target = await json<{ workItem: WorkItem; artifact: ArtifactVersion }>(await request('/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, body: 'Synthetic candidate retained for review recovery.' }), 201);
    return json<{ assignment: DeliverableReviewAssignment; work?: WorkItem }>(await request(`/api/work-items/${target.workItem.id}/reviews`, 'POST', { expectedRevision: target.workItem.revision, artifactVersionId: target.artifact.id, reviewerId, decision: 'review-and-decide' }), 201);
  }
  async function start(assigned: Awaited<ReturnType<typeof assign>>) {
    const ready = await json<{ workItem: WorkItem }>(await request(`/api/work-items/${assigned.work!.id}`, 'PATCH', { expectedRevision: assigned.work!.revision, status: 'ready' }));
    const admitted = await json<{ run: DocumentRun }>(await internal('/runs', { workItemId: ready.workItem.id, expectedRevision: ready.workItem.revision }), 201);
    const { run } = await json<{ run: DocumentRun }>(await internal(`/runs/${admitted.run.id}/dispatch`, { fencingGeneration: admitted.run.fencingGeneration, workerId: 'review-fixture-worker' }));
    const current = await json<{ bundle: ContextBundle; review: DeliverableReviewRuntimeInput }>(await internal(`/runs/${run.id}`)); return { run, ...current };
  }
  const finished = await assign(), pending = await assign(), human = await assign('human-jordan'), withdrawn = await assign('human-jordan');
  await json(await request(`/api/reviews/${withdrawn.assignment.id}/revoke`, 'POST', { expectedDigest: withdrawn.assignment.digest, reason: 'Withdraw this original review before the backup.' }));
  const pendingRun = await start(pending);
  const before = await snapshot(database, '10'); await backup(before);
  // This run is deliberately absent from the backup, while its proposed review
  // task exists there. Its retained receipt must independently forbid replay.
  const completedRun = await start(finished);
  await json(await internal(`/runs/${completedRun.run.id}/checkpoint`, {
    fencingGeneration: completedRun.run.fencingGeneration, workerId: 'review-fixture-worker', status: 'verifying',
    summary: 'Injected fixture review checkpoint; no provider invocation.',
    runtime: 'synthetic-review-protocol', usage: { inputTokens: 21, outputTokens: 13, costMinor: null },
    review: { assignmentDigest: finished.assignment.digest, contextBundleDigest: completedRun.bundle.digest,
      result: { checks: completedRun.review.conditions.map(condition => ({ requirementVersion: condition.id, result: 'passed', summary: 'Injected fixture finding; no real provider or human acceptance.' })), summary: 'Synthetic protocol review only.' } },
  }));
  const currentPolicy = await json<{ policy: ReviewPolicy }>(await request('/api/engagements/eng-northstar/review-policy'));
  const policy = (await json<{ policy: ReviewPolicy }>(await request('/api/engagements/eng-northstar/review-policy', 'POST', { expectedPolicyDigest: currentPolicy.policy.digest, mode: 'independent-human' }))).policy;
  // A post-backup scope's policy also survives globally without restoring its
  // operational engagement or granting any actor access to it.
  const outside = { ...policy, id: randomUUID(), revision: 1, scope: { ...policy.scope, engagementId: 'post-backup-engagement' } };
  outside.digest = createHash('sha256').update(reviewPolicyPayload(outside)).digest('hex');
  await putEntity(database, 'review-policy', outside, true);
  await putEntity(database, 'review-policy-current', { id: outside.scope.engagementId, scope: outside.scope, policyId: outside.id, policyDigest: outside.digest });
  const current = await snapshot(database, '10');
  async function settleForDisposal() {
    await json(await internal(`/runs/${pendingRun.run.id}/checkpoint`, { fencingGeneration: pendingRun.run.fencingGeneration, workerId: 'review-fixture-worker', status: 'blocked', executionStopped: true, summary: 'Synthetic fixture execution is confirmed stopped.', usage: { costMinor: null } }));
    for (const run of [completedRun.run, pendingRun.run]) {
      const held = (await getEntity<BudgetReservation>(database, 'budget-reservation', run.budgetReservationId!))!;
      const budget = (await getEntity<{ revision: number }>(database, 'execution-budget', held.budgetId))!;
      await json(await request(`/api/engagements/${held.scope.engagementId}/budget/provider-receipts`, 'POST', { expectedRevision: budget.revision, reservationId: held.id, observedMinor: 25, receiptRef: `synthetic-receipt-${held.id}` }));
    }
    return snapshot(database, '10');
  }
  return { current, before, finished, pending, human, withdrawn, completedRun, pendingRun, policy, outside, settleForDisposal };
}

test('review recovery preserves current policies and actual protocol findings, refuses rewinds, and explicitly withdraws pending reviews', async t => {
  const database = await createDatabase({});
  try {
    const f = await fixture(database); validateReviewHistory(f.current.entities, f.before.entities);
    const restored = { ...f.before, database: { ...f.before.database, oid: '11', name: 'review_11' } };
    const plan = planDatabaseActivation({ source: f.current, restored, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'c'.repeat(64) });
    const carried = currentReviewState(f.current.entities);
    for (const value of carried) assert.deepEqual(plan.currentSecurity.find(item => item.kind === value.kind && item.id === value.id), value);
    assert.ok(plan.currentSecurity.some(value => value.id === f.outside.id));
    assert.ok(plan.lostSourceEntities.some(value => value.id === f.finished.assignment.targetWork.id && value.kind === 'work'));
    const fences = recoveredReviewRevocations(plan.currentSecurity, { operationId: plan.operationId, planDigest: activationDigest(plan), createdAt: plan.createdAt });
    assert.deepEqual(fences.map(value => value.id).sort(), [f.pending.assignment.id, f.human.assignment.id].sort());
    assert.deepEqual(fences[0]!.body['recovery'], { operationId: plan.operationId, planDigest: activationDigest(plan) });
    assert.equal(recoveredReviewRevocations([...plan.currentSecurity, ...fences], { operationId: randomUUID(), planDigest: 'e'.repeat(64), createdAt: plan.createdAt }).length, 0);
    const retained = [...f.current.entities, ...fences]; validateReviewHistory(retained, f.current.entities);
    assert.throws(() => classifyDisposalSnapshot(f.current), /Unresolved/); // No invented cost settlement from a completed review.
    for (const kind of ['review-policy', 'deliverable-review-assignment', 'deliverable-review-revocation', 'deliverable-review-execution', 'evidence', 'decision', 'context-bundle']) {
      await t.test(`refuses missing retained ${kind}`, () => {
        const chosen = carried.find(value => value.kind === kind)!; assert.ok(chosen);
        assert.throws(() => validateReviewHistory(f.current.entities.filter(value => value !== chosen), f.current.entities));
      });
    }
    for (const mutation of ['policy-pointer', 'evidence-summary', 'execution-worker', 'context-bytes', 'reservation-fence', 'revocation-author'] as const) {
      await t.test(`refuses changed ${mutation}`, () => {
        const changed = structuredClone(f.current.entities);
        const find = (kind: string) => changed.find(value => value.kind === kind)!;
        if (mutation === 'policy-pointer') Object.assign(find('review-policy-current').body, { policyId: f.finished.assignment.policy.id, policyDigest: f.finished.assignment.policy.digest });
        if (mutation === 'evidence-summary') find('evidence').body['summary'] = 'Fabricated replacement finding';
        if (mutation === 'execution-worker') (find('deliverable-review-execution').body['execution'] as Record<string, unknown>)['workerId'] = 'different-worker';
        if (mutation === 'context-bytes') ((changed.find(value => value.id === f.completedRun.bundle.id)!.body['sources'] as Record<string, unknown>[])[0]!)['body'] = 'Altered source';
        if (mutation === 'reservation-fence') changed.find(value => value.id === f.completedRun.run.budgetReservationId)!.body['fencingGeneration'] = 9;
        if (mutation === 'revocation-author') find('deliverable-review-revocation').body['actor'] = { id: 'forged-service', kind: 'service' };
        assert.throws(() => validateReviewHistory(changed, f.before.entities));
      });
    }
    await t.test('settled protocol reviews are classified only after explicit stopped execution and synthetic monetary receipts', async () => {
      const settled = await f.settleForDisposal();
      const result = classifyDisposalSnapshot(settled);
      assert.equal(result.entities, settled.entities.length);
      assert.match(result.approvalDigest, /^[a-f0-9]{64}$/);
    });
  } finally { await database.close(); }
});

test('actual PostgreSQL activation atomically preserves findings and unknown holds, withdraws old assignments, and resumes without replay', { skip: !url }, async () => {
  assert.equal(new URL(url!).hostname, '127.0.0.1');
  const require = createRequire(new URL('../../packages/persistence/package.json', import.meta.url));
  const postgres = require('postgres') as typeof import('../../packages/persistence/node_modules/postgres');
  const admin = postgres(url!, { max: 1, onnotice: () => {} }); const owned = new Map<string, string>(); const opened: Database[] = [];
  try {
    for (const prefix of ['coform_review_source', 'coform_restore']) {
      const name = `${prefix}_${randomUUID().replaceAll('-', '')}`; await admin.unsafe(`CREATE DATABASE "${name}"`);
      owned.set(name, (await admin<{ oid: string }[]>`SELECT oid::text FROM pg_database WHERE datname=${name}`)[0]!.oid);
      const endpoint = new URL(url!); endpoint.pathname = name; opened.push(await createDatabase({ url: endpoint.href }));
    }
    const [source, target] = opened as [Database, Database];
    const f = await fixture(source, async before => {
      for (const value of before.entities) await putEntity(target, value.kind, value.body as { id: string });
      for (const identity of before.identities) await target.query('INSERT INTO identities(issuer,subject,actor_id,email) VALUES ($1,$2,$3,$4)', [identity.issuer, identity.subject, identity.actorId, identity.email]);
    });
    const restored = await captureActivationSnapshot(target, limits());
    const plan = planDatabaseActivation({ source: f.current, restored, operationId: randomUUID(), createdAt: new Date().toISOString(), archiveDigest: 'c'.repeat(64) });
    const input = { database: target, sourceDatabase: source, plan, acceptedPlanDigest: activationDigest(plan), limits: limits() };
    const failing: Database = { ...target, transaction: action => target.transaction(sql => action({ query: async <T extends Row>(statement: string, parameters?: unknown[]) => {
      if (statement === 'DELETE FROM public.sessions') throw new Error('injected interruption after review fencing'); return sql.query<T>(statement, parameters);
    } })) };
    await assert.rejects(applyDatabaseActivation({ ...input, database: failing }), /injected interruption/);
    assert.equal(await getEntity(target, 'deliverable-review-revocation', f.pending.assignment.id), undefined);
    assert.equal(await getEntity(target, 'deliverable-review-execution', f.completedRun.run.id), undefined);
    const receipt = await applyDatabaseActivation(input); assert.deepEqual(await applyDatabaseActivation(input), receipt);
    for (const value of currentReviewState(f.current.entities)) assert.deepEqual(await getEntity(target, value.kind, value.id), value.body);
    for (const assignment of [f.pending.assignment, f.human.assignment]) {
      const revocation = await getEntity<{ assignmentDigest: string; recovery: unknown }>(target, 'deliverable-review-revocation', assignment.id);
      assert.equal(revocation?.assignmentDigest, assignment.digest); assert.deepEqual(revocation?.recovery, { operationId: plan.operationId, planDigest: input.acceptedPlanDigest });
    }
    const original = f.current.entities.find(value => value.id === f.pendingRun.run.budgetReservationId)!.body;
    const held = (await getEntity<BudgetReservation>(target, 'budget-reservation', f.pendingRun.run.budgetReservationId!))!;
    assert.equal(held.status, 'uncertain'); assert.equal(held.moneyStatus, 'unknown'); assert.equal(held.observedMinor, null);
    for (const field of ['attemptId', 'workerId', 'fencingGeneration', 'dispatchedAt', 'deadlineAt', 'runtimeSeconds'] as const) assert.deepEqual(held[field], original[field]);
    assert.equal((await getEntity<DocumentRun>(target, 'run', f.pendingRun.run.id))?.status, 'cancelled');
    const activated = await captureActivationSnapshot(target, limits()); validateReviewHistory(activated.entities, f.current.entities);
    assert.throws(() => classifyDisposalSnapshot(activated), /Unresolved/);
    assert.equal(activationDigest(await captureActivationSnapshot(source, limits())), activationDigest(f.current));
    // Fresh current request on the restored API still refuses the old assigned
    // review, even before a provider or another reservation can be admitted.
    const app = await createApp({ database: target, webOrigin: 'http://review-recovery.invalid', serviceToken: 'synthetic-restored-service', providersConfigured: true, executionLimits: SUGGESTION_TEST_LIMITS, sessionTokens: { 'synthetic-restored-owner': 'human-alex' } });
    const oldWork = (await getEntity<WorkItem>(target, 'work', f.pending.assignment.reviewWorkItemId!))!;
    const origin = 'http://review-recovery.invalid';
    const login = await app.request('/api/auth/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-restored-owner' }) });
    assert.equal(login.status, 200); const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const ready = await app.request(`/api/work-items/${oldWork.id}`, { method: 'PATCH', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ expectedRevision: oldWork.revision, status: 'ready' }) });
    assert.equal(ready.status, 409); assert.equal(((await ready.json()) as { error: { code: string } }).error.code, 'REVIEW_REVOKED');
    const completedWork = (await getEntity<WorkItem>(target, 'work', f.finished.assignment.reviewWorkItemId!))!;
    assert.equal(completedWork.status, 'proposed'); assert.equal(await getEntity(target, 'run', f.completedRun.run.id), undefined);
    const repeat = await app.request(`/api/work-items/${completedWork.id}`, { method: 'PATCH', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ expectedRevision: completedWork.revision, status: 'ready' }) });
    assert.equal(repeat.status, 409); assert.equal(((await repeat.json()) as { error: { code: string } }).error.code, 'FRESH_REVIEW_REQUIRED');
    const response = await app.request('/api/internal/runs', { method: 'POST', headers: { Authorization: 'Bearer synthetic-restored-service', 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ workItemId: oldWork.id, expectedRevision: oldWork.revision }) });
    assert.notEqual(response.status, 201); assert.equal((await listEntities<DocumentRun>(target, 'run')).filter(value => value.workItemId === oldWork.id).length, 1);
    assert.deepEqual(await getEntity(target, 'budget-reservation', held.id), held);
  } finally {
    for (const database of opened) await database.close();
    for (const [name, oid] of owned) {
      const actual = await admin<{ oid: string }[]>`SELECT oid::text FROM pg_database WHERE datname=${name}`;
      assert.ok(!actual.length || actual[0]!.oid === oid, 'Owned database identity changed; retain it for inspection');
      if (actual.length) await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
      assert.equal((await admin`SELECT oid FROM pg_database WHERE datname=${name}`).length, 0);
    }
    await admin.end();
  }
});
