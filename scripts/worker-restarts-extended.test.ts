import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { getEntity, listEntities } from '../packages/persistence/src/index.js';
import type { ArtifactVersion, BudgetReservation, DocumentRun, MessageRevision, ParticipationJob } from '../packages/contracts/src/index.js';
import { stopProcess, until } from './worker-restarts/fixture.js';
import { cases, createAuthorityFixture, extendedSourceHashes, type Case } from './worker-restart-authority/extended-fixture.js';

const databaseUrl = process.env['COFORM_WORKER_RESTART_TEST_DATABASE_URL'];
const limits = { totalMs: 150_000, actualSharedDeadlineMs: 60_000, expiryObservationMaxMs: 5000, providerRequests: 3, modelRequestsBeforeJournal: 0 };
test('production runner refuses pre-claim replay and revoked shared authority, and reaps at the real fixed deadline', { skip: !databaseUrl, timeout: limits.totalMs }, async context => {
  const url = new URL(databaseUrl!); assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.search && !url.hash);
  const hashes = await extendedSourceHashes(), started = Date.now(), directory = await mkdtemp('/tmp/coform-worker-authority-');
  const interruption = new AbortController(), signal = AbortSignal.any([interruption.signal, context.signal]);
  const interrupt = () => interruption.abort(new Error('Extended worker authority rehearsal interrupted.'));
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.on(name, interrupt);
  let fixture: Awaited<ReturnType<typeof createAuthorityFixture>> | undefined, failed: unknown;
  const checks: Record<string, unknown>[] = [], cleanup: Record<string, boolean> = {};
  const wait = <T>(label: string, read: () => Promise<T | undefined>, timeout = 20_000) => until(label, read, timeout, signal);
  function retained(before: BudgetReservation, after: BudgetReservation) {
    for (const key of ['id', 'attemptId', 'executionId', 'workerId', 'fencingGeneration', 'costMinor', 'runtimeSeconds', 'generationUnits', 'dispatchedAt', 'deadlineAt'] as const) assert.deepEqual(after[key], before[key]);
    assert.equal(after.observedMinor, null); assert.equal(after.moneyStatus, 'unknown');
  }
  async function journalAbsent(path: string, key: string) { await assert.rejects(lstat(join(path, `${createHash('sha256').update(key).digest('hex')}.json`)), (error: NodeJS.ErrnoException) => error.code === 'ENOENT'); }
  try {
    fixture = await createAuthorityFixture({ url: databaseUrl!, directory, signal }); const f = fixture, api = f.api;
    // Begin the real deadline first; the other independent cases use its wait.
    const deadlineCase: Case = 'shared-deadline', deadlineJob = await api.shared(cases[deadlineCase]), deadlineRunner = await f.runner(deadlineCase);
    await wait('deadline case model invocation', async () => f.providerRequests.find(row => row.case === deadlineCase));
    const originalDeadlineJob = await getEntity<ParticipationJob>(api.database, 'participation-job', deadlineJob.id); assert.ok(originalDeadlineJob?.attemptId);
    const deadlineBefore = await api.state(cases[deadlineCase]);
    assert.equal(Date.parse(deadlineBefore.reservation.deadlineAt!) - Date.parse(deadlineBefore.reservation.dispatchedAt!), limits.actualSharedDeadlineMs);
    const deadlineJournal = await api.journal(deadlineRunner.directory, `shared:${deadlineJob.id}:${originalDeadlineJob.attemptId}`); assert.equal(deadlineJournal.state, 'dispatched');
    await stopProcess(deadlineRunner); f.releaseModel();
    const deadlineNew = await f.runner(deadlineCase, deadlineRunner.directory, deadlineRunner.port); assert.notEqual(deadlineNew.workerId, deadlineRunner.workerId);
    assert.deepEqual(await api.state(cases[deadlineCase]), deadlineBefore); await stopProcess(deadlineNew);

    const documentCase: Case = 'document-preclaim';
    const { prepared } = await api.work(cases[documentCase]); assert.ok(prepared);
    const documentGate = f.holdDispatch(`/api/internal/runs/${prepared.run.id}/dispatch`);
    const documentRunner = await f.runner(documentCase), pending = api.execute(documentRunner.url, prepared).catch(() => undefined);
    await wait('document dispatch committed before response/journal', async () => documentGate.seen || undefined); assert.equal(documentGate.status, 200);
    const run = await getEntity<DocumentRun>(api.database, 'run', prepared.run.id); assert.ok(run?.workerId); assert.equal(run.workerId, documentRunner.workerId);
    const documentBefore = await api.state(cases[documentCase]);
    await journalAbsent(documentRunner.directory, `${run.id}:${run.fencingGeneration}`); assert.equal(f.providerRequests.filter(row => row.case === documentCase).length, 0);
    await stopProcess(documentRunner); await pending; documentGate.release();
    const documentNew = await f.runner(documentCase, documentRunner.directory, documentRunner.port);
    assert.notEqual(documentNew.workerId, documentRunner.workerId); assert.equal((await api.execute(documentNew.url, prepared)).status, 'blocked');
    await journalAbsent(documentRunner.directory, `${run.id}:${run.fencingGeneration}`); assert.deepEqual(await api.state(cases[documentCase]), documentBefore);
    await api.block(run); const documentAfter = await api.state(cases[documentCase]); retained(documentBefore.reservation, documentAfter.reservation); assert.equal(documentAfter.budget.reservedMinor, 50); assert.equal(documentAfter.budget.consumedRuntimeSeconds, 120); assert.equal(documentAfter.budget.consumedGenerations, 1);
    assert.equal((await listEntities<ArtifactVersion>(api.database, 'artifact')).filter(row => row.workItemId === run.workItemId).length, 0);
    assert.equal(f.providerRequests.filter(row => row.case === documentCase).length, 0);
    checks.push({ case: documentCase, executionId: run.id, oldWorkerId: documentRunner.workerId, newWorkerId: documentNew.workerId, localJournal: 'absent-before-and-after', modelRequests: 0, deadlineAt: documentAfter.reservation.deadlineAt, reservationId: documentAfter.reservation.id, unknownMinorHeld: documentAfter.budget.reservedMinor, observedMinor: null }); await stopProcess(documentNew);

    const preclaimCase: Case = 'shared-preclaim', preclaimJob = await api.shared(cases[preclaimCase]);
    const sharedGate = f.holdDispatch(`/api/internal/participation/${preclaimJob.id}/dispatch`), sharedRunner = await f.runner(preclaimCase);
    await wait('shared dispatch committed before response/journal', async () => sharedGate.seen || undefined); assert.equal(sharedGate.status, 200);
    const running = await getEntity<ParticipationJob>(api.database, 'participation-job', preclaimJob.id); assert.ok(running?.attemptId); assert.equal(running.workerId, sharedRunner.workerId);
    const sharedBefore = await api.state(cases[preclaimCase]); await journalAbsent(sharedRunner.directory, `shared:${running.id}:${running.attemptId}`);
    await stopProcess(sharedRunner); sharedGate.release();
    const sharedNew = await f.runner(preclaimCase, sharedRunner.directory, sharedRunner.port); assert.notEqual(sharedNew.workerId, sharedRunner.workerId);
    const denied = await api.request(`/api/internal/participation/${running.id}/dispatch`, 'POST', { workerId: sharedNew.workerId }, true); assert.equal(denied.status, 409); await denied.arrayBuffer();
    await journalAbsent(sharedRunner.directory, `shared:${running.id}:${running.attemptId}`); assert.deepEqual(await api.state(cases[preclaimCase]), sharedBefore);
    await api.value(`/api/participation/${running.id}/cancel`, 'POST', {}); const sharedAfter = await api.state(cases[preclaimCase]); retained(sharedBefore.reservation, sharedAfter.reservation); assert.equal(sharedAfter.budget.reservedMinor, 50); assert.equal(sharedAfter.budget.consumedRuntimeSeconds, 60); assert.equal(sharedAfter.budget.consumedGenerations, 1);
    assert.equal((await listEntities<MessageRevision>(api.database, 'message')).filter(row => row.runId === running.id).length, 0);
    assert.equal(f.providerRequests.filter(row => row.case === preclaimCase).length, 0);
    checks.push({ case: preclaimCase, executionId: running.id, oldWorkerId: sharedRunner.workerId, newWorkerId: sharedNew.workerId, localJournal: 'absent-before-and-after', modelRequests: 0, newWorkerDispatchStatus: denied.status, reservationId: sharedAfter.reservation.id, deadlineAt: sharedAfter.reservation.deadlineAt, unknownMinorHeld: sharedAfter.budget.reservedMinor, observedMinor: null }); await stopProcess(sharedNew);

    for (const name of ['shared-policy', 'shared-channel'] as const) {
      const job = await api.shared(cases[name]), runner = await f.runner(name);
      await wait('revocation case model invocation', async () => f.providerRequests.find(row => row.case === name));
      const running = await getEntity<ParticipationJob>(api.database, 'participation-job', job.id); assert.ok(running?.attemptId);
      const before = await api.state(cases[name]); await stopProcess(runner); f.releaseModel();
      if (name === 'shared-policy') await api.value(`/api/channels/${job.channelId}/participation/${job.agentId}`, 'PUT', { expectedRevision: 1, enabled: false, respondToMentions: true, respondToAssignments: false });
      else await api.value(`/api/channels/${job.channelId}`, 'PATCH', { expectedRevision: 1, archived: true });
      const restarted = await f.runner(name, runner.directory, runner.port); assert.notEqual(restarted.workerId, runner.workerId);
      assert.equal((await getEntity<ParticipationJob>(api.database, 'participation-job', job.id))?.status, 'cancelled');
      const oldResult = { workerId: runner.workerId, contextDigest: job.contextDigest, result: { body: 'Synthetic stale worker result must be refused.', runtime: 'openai:coform-synthetic-restart-model', usage: { inputTokens: 123, outputTokens: 45, costMinor: null } } };
      const refused = await api.request(`/api/internal/participation/${job.id}/result`, 'POST', oldResult, true); assert.ok([403, 409].includes(refused.status)); await refused.arrayBuffer();
      // Restoring channel/policy access does not revive a cancelled trigger.
      if (name === 'shared-policy') await api.value(`/api/channels/${job.channelId}/participation/${job.agentId}`, 'PUT', { expectedRevision: 2, enabled: true, respondToMentions: true, respondToAssignments: false });
      else await api.value(`/api/channels/${job.channelId}`, 'PATCH', { expectedRevision: 2, archived: false });
      const stillRefused = await api.request(`/api/internal/participation/${job.id}/result`, 'POST', oldResult, true); assert.equal(stillRefused.status, 409); await stillRefused.arrayBuffer();
      const dispatch = await api.request(`/api/internal/participation/${job.id}/dispatch`, 'POST', { workerId: restarted.workerId }, true); assert.equal(dispatch.status, 409); await dispatch.arrayBuffer();
      const after = await api.state(cases[name]); retained(before.reservation, after.reservation); assert.equal(after.budget.reservedMinor, 50); assert.equal(after.budget.consumedRuntimeSeconds, 60); assert.equal(after.budget.consumedGenerations, 1);
      assert.equal(f.providerRequests.filter(row => row.case === name).length, 1); assert.equal((await listEntities<MessageRevision>(api.database, 'message')).filter(row => row.runId === job.id).length, 0);
      checks.push({ case: name, executionId: job.id, oldWorkerId: runner.workerId, newWorkerId: restarted.workerId, modelRequests: 1, lateResultStatus: refused.status, afterAccessRestoredStatus: stillRefused.status, newWorkerDispatchStatus: dispatch.status, reservationId: after.reservation.id, deadlineAt: after.reservation.deadlineAt, unknownMinorHeld: after.budget.reservedMinor, observedMinor: null }); await stopProcess(restarted);
    }
    // No timestamp edits: let ordinary wall-clock time reach the captured bound.
    const deadline = Date.parse(deadlineBefore.reservation.deadlineAt!);
    assert.ok(Date.now() < deadline, 'Independent cases must leave time to observe the original live deadline.');
    const waitingRunner = await f.runner(deadlineCase, deadlineRunner.directory, deadlineRunner.port); assert.notEqual(waitingRunner.workerId, deadlineRunner.workerId);
    await wait('actual sixty-second deadline and production poll reaping', async () => {
      const job = await getEntity<ParticipationJob>(api.database, 'participation-job', deadlineJob.id);
      return job?.reservationClosedAt ? job : undefined;
    }, deadline - Date.now() + limits.expiryObservationMaxMs);
    assert.ok(Date.now() >= deadline);
    const deadlineAfter = await api.state(cases[deadlineCase]); retained(deadlineBefore.reservation, deadlineAfter.reservation);
    assert.equal(deadlineAfter.reservation.status, 'reconciled'); assert.equal(deadlineAfter.budget.activeReservations, 0); assert.equal(deadlineAfter.budget.reservedMinor, 50); assert.equal(deadlineAfter.budget.unknownUsage, true); assert.equal(deadlineAfter.budget.consumedGenerations, 1); assert.equal(deadlineAfter.budget.consumedRuntimeSeconds, 60);
    const expired = await getEntity<ParticipationJob>(api.database, 'participation-job', deadlineJob.id); assert.equal(expired?.status, 'blocked');
    assert.equal(expired.executionDeadlineAt, originalDeadlineJob.executionDeadlineAt); assert.equal(expired.attemptId, originalDeadlineJob.attemptId); assert.equal(expired.workerId, originalDeadlineJob.workerId);
    assert.ok(expired.reservationClosedAt && Date.parse(expired.reservationClosedAt) >= deadline && Date.parse(expired.reservationClosedAt) - deadline <= limits.expiryObservationMaxMs);
    const oldAuthority = await api.request(`/api/internal/participation/${deadlineJob.id}/authority`, 'POST', { workerId: deadlineRunner.workerId }, true); assert.equal(oldAuthority.status, 409); await oldAuthority.arrayBuffer();
    const newDispatch = await api.request(`/api/internal/participation/${deadlineJob.id}/dispatch`, 'POST', { workerId: waitingRunner.workerId }, true); assert.equal(newDispatch.status, 409); await newDispatch.arrayBuffer();
    assert.deepEqual(await api.journal(deadlineRunner.directory, `shared:${deadlineJob.id}:${originalDeadlineJob.attemptId}`), deadlineJournal);
    assert.equal((await listEntities<MessageRevision>(api.database, 'message')).filter(row => row.runId === deadlineJob.id).length, 0);
    checks.push({ case: deadlineCase, executionId: deadlineJob.id, oldWorkerId: deadlineRunner.workerId, newWorkerId: waitingRunner.workerId, modelRequests: 1, reservationId: deadlineAfter.reservation.id, dispatchedAt: deadlineAfter.reservation.dispatchedAt, deadlineAt: deadlineAfter.reservation.deadlineAt, reapedAt: expired.reservationClosedAt, reapDelayMs: Date.parse(expired.reservationClosedAt!) - deadline, activeReservations: 0, unknownMinorHeld: 50, observedMinor: null, consumedGenerations: 1, consumedRuntimeSeconds: 60, oldWorkerAuthorityStatus: oldAuthority.status, newWorkerDispatchStatus: newDispatch.status });
    await stopProcess(waitingRunner);
    assert.equal(f.providerRequests.length, limits.providerRequests); assert.equal(checks.length, Object.keys(cases).length);
    const afterHashes = await extendedSourceHashes();
    const changed = [...new Set([...Object.keys(hashes), ...Object.keys(afterHashes)])].filter(path => hashes[path] !== afterHashes[path]);
    assert.equal(changed.length, 0, `Measured source files changed: ${changed.join(', ')}`);
  } catch (error) { failed = error; }
  finally {
    for (const [name, action] of [['processesListenersSchema', () => fixture?.close()], ['temporaryDirectory', () => rm(directory, { recursive: true, force: true })]] as const) { try { await action(); cleanup[name] = true; } catch (error) { cleanup[name] = false; failed ??= error; } }
    for (const name of ['SIGINT', 'SIGTERM'] as const) process.off(name, interrupt);
    const report = { schemaVersion: 1, profile: 'production-worker-restart-authority@1', observedAt: new Date().toISOString(), nodeVersion: process.version, syntheticProvider: true, paidProviderCalls: 0, providerRequests: fixture?.providerRequests ?? [], limits, durationMs: Date.now() - started, checks, sourceHashes: hashes, sourcesUnchanged: JSON.stringify(await extendedSourceHashes()) === JSON.stringify(hashes), cleanup, passed: !failed && checks.length === Object.keys(cases).length, limitations: ['Fetch transport injection is not operating-system network isolation or real-account cancellation evidence.', 'The existing production worker identity and reclaim semantics are unchanged.', 'Synthetic local human commands and conditions are technical fixtures, not business acceptance.', 'Container epoch authorization and installed-host recovery are separate rehearsals.'] };
    const output = resolve(process.env['COFORM_WORKER_RESTART_EXTENDED_REPORT'] ?? 'artifacts/worker-restart-authority-report.json'); await mkdir(join(output, '..'), { recursive: true }); await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (failed) throw failed;
});
