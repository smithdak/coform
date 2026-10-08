import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { ArtifactVersion, BudgetReservation, DocumentRun, ParticipationJob, SubscriptionConnectionRef, SubscriptionConnectionRegistration, SubscriptionConsent, WorkItem } from '../../packages/contracts/src/index.js';
import { getEntity, listEntities, type Database } from '../../packages/persistence/src/index.js';
import { selectAcceptedRequirement } from '../../apps/api/tests/fixtures/requirements.js';
import { activationDigest, type ActivationSnapshot } from '../recovery/activation-state.js';
import type { SubscriptionInstallationRecoveryContext } from './subscription-installation.js';

const { Connection, Client } = createRequire(new URL('../../apps/workflow-worker/package.json', import.meta.url))('@temporalio/client') as typeof import('../../apps/workflow-worker/node_modules/@temporalio/client');

/** Public commands only; direct database access below is read-only evidence. */
export async function verifyRestoredSubscriptionWork(input: {
  installation: SubscriptionInstallationRecoveryContext; database: Database; sourceSnapshot: ActivationSnapshot;
  apiOrigin: string; cookie: string; connection: SubscriptionConnectionRef; temporal: { address: string; namespace: string }; switchToSyntheticRunner: () => Promise<string>;
}) {
  const { installation, database } = input, scope = installation.team.scope;
  const endpoint = `/api/engagements/${scope.engagementId}`;
  const request = (path: string, method = 'GET', body?: unknown) => fetch(input.apiOrigin + path, { method, redirect: 'error',
    headers: { Cookie: input.cookie, Origin: installation.origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    signal: AbortSignal.any([installation.signal, AbortSignal.timeout(5000)]), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  async function json<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await request(path, method, body); assert.ok(response.ok, `Restored command ${method} ${path} returned ${response.status}`);
    const bytes = await response.text(); assert.ok(Buffer.byteLength(bytes) <= 4_000_000); return JSON.parse(bytes) as T;
  }
  async function waitFor<T>(label: string, action: () => Promise<T | undefined>): Promise<T> {
    const deadline = Math.min(installation.deadline, Date.now() + 75_000);
    while (Date.now() < deadline) { installation.signal.throwIfAborted(); const value = await action(); if (value !== undefined) return value; await new Promise(done => setTimeout(done, 100)); }
    throw new Error(`Restored subscription ${label} timed out`);
  }
  const history = input.sourceSnapshot.entities.filter(value => ['subscription-admission', 'subscription-consent-version'].includes(value.kind));
  for (const original of history) assert.equal(activationDigest(await getEntity(database, original.kind, original.id)), activationDigest(original.body));
  const originalReservation = installation.source.interrupted.reservation;
  const retained = (await getEntity<BudgetReservation>(database, 'budget-reservation', originalReservation.id))!;
  assert.ok(retained); assert.equal(retained.deadlineAt, originalReservation.deadlineAt); assert.equal(retained.attemptId, originalReservation.attemptId);
  assert.equal(retained.observedMinor, null); assert.equal(retained.observedRuntimeSeconds, null); assert.deepEqual(retained.subscription, originalReservation.subscription);
  const interrupted = (await getEntity<ParticipationJob>(database, 'participation-job', installation.source.interrupted.job.id))!;
  assert.ok(['blocked', 'cancelled'].includes(interrupted.status)); assert.equal(interrupted.responseMessageId, undefined);
  const consents = await listEntities<SubscriptionConsent>(database, 'subscription-consent', scope.engagementId);
  assert.equal(consents.length, 2); assert.ok(consents.every(value => !value.enabled));
  for (const original of input.sourceSnapshot.entities.filter(value => value.kind === 'subscription-consent')) {
    const current = consents.find(value => value.id === original.id)!;
    assert.equal(current.revision, Number(original.body['revision']) + 1);
    assert.deepEqual(current.connection, original.body['connection']);
  }
  async function readyWork(title: string) {
    const created = (await json<{ workItem: WorkItem }>(endpoint + '/work-items', 'POST', { title, objective: title + '. Produce Ready for independent review.', assigneeId: installation.team.agent.id })).workItem;
    const selected = await selectAcceptedRequirement(request, created, { title: 'Restored fixture condition', condition: 'The exact immutable result contains Ready for independent review.' });
    return (await json<{ workItem: WorkItem }>(`/api/work-items/${created.id}`, 'PATCH', { expectedRevision: selected.workItem.revision, status: 'ready' })).workItem;
  }
  installation.progress('prove-disabled-restored-consent-prevents-dispatch');
  const refused = await readyWork('Fresh work must wait for restored owner consent');
  // Admission refuses before a run/work mutation. The supported workflow fails
  // its prepareRun activity; it does not turn the original ready item blocked.
  // Observe that actual terminal history before the human fences this probe.
  const temporal = await Connection.connect({ address: input.temporal.address, connectTimeout: 5000 });
  let failedAdmission: { workflowId: string; runId: string; attempts: number; scheduledActivities: string[] };
  try {
    const client = new Client({ connection: temporal, namespace: input.temporal.namespace });
    const workflowId = `prepare:${refused.id}:${refused.revision}`;
    const failed = await waitFor('disabled consent admission failure', async () => {
      try {
        const description = await temporal.withAbortSignal(installation.signal, () => temporal.withDeadline(Math.min(installation.deadline, Date.now() + 5000), () => client.workflow.getHandle(workflowId).describe()));
        return description.status.name === 'FAILED' ? description : undefined;
      } catch (error) { if (error instanceof Error && error.name === 'WorkflowNotFoundError') return undefined; throw error; }
    });
    const history = await temporal.withAbortSignal(installation.signal, () => temporal.withDeadline(Math.min(installation.deadline, Date.now() + 5000), () => client.workflow.getHandle(workflowId, failed.runId).fetchHistory()));
    const events = history.events ?? []; assert.ok(events.length > 0 && events.length <= 512);
    const scheduledActivities = events.flatMap(event => event.activityTaskScheduledEventAttributes ? [event.activityTaskScheduledEventAttributes.activityType?.name ?? ''] : []);
    assert.deepEqual(scheduledActivities, ['prepareRun'], 'Denied admission must never schedule executeRun');
    const attempts = Math.max(...events.flatMap(event => event.activityTaskStartedEventAttributes ? [event.activityTaskStartedEventAttributes.attempt ?? 0] : []));
    assert.equal(attempts, 5, 'Observe the actual bounded preparation retry policy before changing consent');
    let failure = events.find(event => event.workflowExecutionFailedEventAttributes)?.workflowExecutionFailedEventAttributes?.failure;
    const messages: string[] = [];
    for (let depth = 0; failure && depth < 8; depth++, failure = failure.cause) if (failure.message) messages.push(failure.message);
    assert.ok(messages.includes('Service request failed (403) at /api/internal/runs'), 'Terminal history must retain the actual denied API admission');
    failedAdmission = { workflowId, runId: failed.runId, attempts, scheduledActivities };
  } finally { await temporal.close(); }
  const denied = (await getEntity<WorkItem>(database, 'work', refused.id))!;
  assert.equal(denied.status, 'ready'); assert.equal(denied.revision, refused.revision); assert.equal(denied.artifactVersionId, undefined);
  assert.equal((await listEntities(database, 'subscription-admission')).length, 4);
  assert.ok(!(await listEntities<DocumentRun>(database, 'run')).some(value => value.workItemId === refused.id));
  assert.ok(!(await listEntities<BudgetReservation>(database, 'budget-reservation')).some(value => value.workItemId === refused.id));
  const blocked = (await json<{ workItem: WorkItem }>(`/api/work-items/${refused.id}`, 'PATCH', { expectedRevision: refused.revision, status: 'blocked', reason: 'Explicitly stop this denied recovery probe before authorizing different new work.' })).workItem;
  assert.equal(blocked.status, 'blocked'); assert.equal(blocked.revision, refused.revision + 1);
  const registration = (await listEntities<SubscriptionConnectionRegistration>(database, 'subscription-connection', scope.engagementId)).find(value => value.connection.ownerId === installation.team.owner.id && value.connection.id === input.connection.id)!;
  assert.ok(registration);
  const oldImport = await request(endpoint + '/subscription-connections', 'POST', { connection: installation.source.connection, label: 'Old source must refuse', models: [{ id: 'synthetic-installation-model', label: 'Synthetic model' }], expectedRevision: registration.revision });
  assert.ok(oldImport.status >= 400); await oldImport.arrayBuffer();
  const runnerId = await input.switchToSyntheticRunner();
  installation.progress('fresh-restored-owner-consent-and-new-work');
  await json(endpoint + '/subscription-connections', 'POST', { connection: input.connection, label: 'Fresh synthetic restored account', models: [{ id: 'synthetic-installation-model', label: 'Synthetic model' }], expectedRevision: registration.revision });
  const previous = consents.find(value => value.purpose === 'document')!;
  const freshConsent = (await json<{ consent: SubscriptionConsent }>(endpoint + '/subscription-consents', 'POST', { connection: input.connection, agentId: previous.agentId, purpose: previous.purpose, model: previous.model,
    limits: previous.limits, expiresAt: previous.expiresAt, enabled: true, expectedRevision: previous.revision })).consent;
  assert.equal(freshConsent.revision, previous.revision + 1);
  const fresh = await readyWork('Restored subscription creates one newly authorized result');
  const produced = await waitFor('new immutable document', async () => {
    const work = await getEntity<WorkItem>(database, 'work', fresh.id);
    if (work?.status === 'blocked') throw new Error('Fresh restored work was blocked before publication');
    if (work?.status !== 'verifying' || !work.artifactVersionId) return undefined;
    return { work, artifact: (await getEntity<ArtifactVersion>(database, 'artifact', work.artifactVersionId))! };
  });
  assert.ok(produced.artifact); assert.match(produced.artifact.body!, /Ready for independent review/);
  assert.equal(produced.work.customerAcceptance, 'pending'); assert.equal(produced.artifact.createdBy.id, installation.team.agent.id);
  const freshRuns = (await listEntities<DocumentRun>(database, 'run', scope.engagementId)).filter(value => value.workItemId === fresh.id);
  assert.equal(freshRuns.length, 1); assert.deepEqual(freshRuns[0]!.subscription?.connection, input.connection);
  const logs = await installation.docker(['logs', runnerId]);
  const calls = logs.split('\n').filter(line => line.startsWith('{')).map(line => { try { return JSON.parse(line) as { event: string; phase: string; sequence: number }; } catch { return undefined; } }).filter(value => value?.event === 'subscription.fixture.response');
  assert.deepEqual(calls.map(value => ({ phase: value!.phase, sequence: value!.sequence })), [{ phase: 'restored', sequence: 1 }]);
  assert.equal((await listEntities(database, 'subscription-admission')).length, 5);
  const stillBlocked = (await getEntity<WorkItem>(database, 'work', refused.id))!;
  assert.equal(stillBlocked.status, 'blocked'); assert.equal(stillBlocked.revision, blocked.revision);
  assert.ok(!(await listEntities<DocumentRun>(database, 'run')).some(value => value.workItemId === refused.id));
  for (const original of history) assert.equal(activationDigest(await getEntity(database, original.kind, original.id)), activationDigest(original.body));
  const oldJob = (await getEntity<ParticipationJob>(database, 'participation-job', interrupted.id))!;
  assert.equal(oldJob.responseMessageId, undefined); assert.equal(oldJob.executionDeadlineAt, interrupted.executionDeadlineAt);
  const finalHold = (await getEntity<BudgetReservation>(database, 'budget-reservation', originalReservation.id))!;
  assert.equal(finalHold.deadlineAt, originalReservation.deadlineAt); assert.equal(finalHold.observedMinor, null); assert.deepEqual(finalHold.subscription, originalReservation.subscription);
  return { immutableHistoryPreserved: history.length, disabledConsentDeniedWorkId: refused.id, failedAdmission, deniedWorkExplicitlyBlockedByHuman: true, oldSourceRegistrationRefused: true, originalAttemptReplayed: false, originalDeadlineAt: originalReservation.deadlineAt,
    freshConsentRevision: freshConsent.revision, freshWorkId: fresh.id, freshArtifactId: produced.artifact.id, freshArtifactDigest: produced.artifact.digest, freshProviderCalls: 1,
    historicalAdmissions: 4, finalAdmissions: 5, customerAcceptance: 'pending', humanCommands: 'synthetic-role-protocol-only' };
}
