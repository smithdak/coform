import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { getEntity, listEntities } from '../packages/persistence/src/index.js';
import type { ArtifactVersion, BudgetReservation, DispatcherBinding, DocumentRun, MessageRevision, ParticipationJob } from '../packages/contracts/src/index.js';
import { createRestartFixture, labels, sourceHashes, stopProcess, until as waitFor, type Label } from './worker-restarts/fixture.js';
import { createSchedulingTemporal, schedulingTemporalImage } from './verify-scheduling-temporal.js';

const databaseUrl = process.env['COFORM_WORKER_RESTART_TEST_DATABASE_URL'];
const limits = { totalMs: 240_000, startupMs: 30_000, workflowRetryMs: 45_000, modelCallsPerAttempt: 1, monetaryReservationMinor: 50 };
test('actual production runner and workflow processes preserve uncertain attempts across causal interruption', { skip: !databaseUrl, timeout: limits.totalMs }, async context => {
  const url = new URL(databaseUrl!); assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.search && !url.hash, 'Use only explicit disposable loopback PostgreSQL.');
  const hashes = await sourceHashes(), started = Date.now();
  const directory = await mkdtemp('/tmp/coform-scheduling-worker-restarts-');
  const binding: DispatcherBinding = { schemaVersion: 1, consumerId: `restart-${randomUUID()}`, installationId: randomUUID(), logicalTemporalTargetId: randomUUID(), namespace: 'default', taskQueue: 'coform-delivery-v1', workflowType: 'prepareDeliverable', workflowIdentityVersion: 'prepare-v1', profileVersion: 'document-ready-v1' };
  let fixture: Awaited<ReturnType<typeof createRestartFixture>> | undefined;
  let temporal: Awaited<ReturnType<typeof createSchedulingTemporal>> | undefined;
  const interruption = new AbortController(), signal = AbortSignal.any([interruption.signal, context.signal]);
  const interrupt = () => interruption.abort(new Error('Synthetic worker restart rehearsal interrupted.'));
  for (const name of ['SIGTERM', 'SIGINT'] as const) process.on(name, interrupt);
  const until = <T>(label: string, read: () => Promise<T | undefined>, timeout = 20_000) => waitFor(label, read, timeout, signal);
  const checks: Record<string, unknown>[] = [], cleanup: Record<string, boolean> = {};
  let failed: unknown;
  function stableMoney(before: BudgetReservation, after: BudgetReservation) {
    for (const key of ['id', 'attemptId', 'fencingGeneration', 'generationUnits', 'runtimeSeconds', 'costMinor', 'dispatchedAt', 'deadlineAt'] as const) assert.deepEqual(after[key], before[key], `Restart cannot replace reservation ${key}`);
    assert.equal(after.observedMinor, null); assert.equal(after.moneyStatus, 'unknown');
  }
  try {
    fixture = await createRestartFixture({ url: databaseUrl!, directory, binding, signal }); const f = fixture;
    for (const label of labels.filter(value => value.startsWith('document-'))) {
      f.activate(label, label.endsWith('-mid')); const runner = await f.runner(label);
      const { prepared } = await f.work(label); assert.ok(prepared);
      const gate = label.endsWith('-mid') ? undefined : f.gate(`/api/internal/runs/${prepared.run.id}/checkpoint`, label.endsWith('-local') ? 'before' : 'after');
      const pending = f.execute(runner.url, prepared).catch(() => undefined);
      await until('document provider call', async () => f.providerRequests.find(row => row.label === label));
      if (gate) await until('causal document result gate', async () => gate.seen || undefined);
      const run = await getEntity<DocumentRun>(f.database, 'run', prepared.run.id); assert.ok(run);
      const before = await f.state(label); const journal = await f.journal(runner.directory, `${run.id}:${run.fencingGeneration}`);
      assert.equal(journal.state, label.endsWith('-mid') ? 'dispatched' : 'confirmed');
      if (gate?.stage === 'after') assert.equal(gate.status, 200);
      await stopProcess(runner); await pending; gate?.release(true); f.releaseModels();
      const restarted = await f.runner(label, runner.directory, runner.port); assert.notEqual(restarted.workerId, runner.workerId);
      const replay = await f.execute(restarted.url, prepared); assert.equal(replay.status, label.endsWith('-committed') ? 'verifying' : 'blocked');
      assert.deepEqual(await f.state(label), before, 'A new process cannot renew an old deadline or alter its accounting.');
      assert.deepEqual(await f.journal(runner.directory, `${run.id}:${run.fencingGeneration}`), journal);
      assert.equal(f.providerRequests.filter(row => row.label === label).length, 1);
      const artifacts = (await listEntities<ArtifactVersion>(f.database, 'artifact')).filter(row => row.workItemId === run.workItemId);
      assert.equal(artifacts.length, label.endsWith('-committed') ? 1 : 0);
      if (!label.endsWith('-committed')) await f.block(run);
      const after = await f.state(label); stableMoney(before.reservation, after.reservation);
      assert.equal(after.budget.reservedMinor, 50); assert.equal(after.budget.unknownUsage, true); assert.equal(after.budget.consumedGenerations, 1); assert.equal(after.budget.consumedRuntimeSeconds, before.reservation.runtimeSeconds);
      checks.push({ label, runId: run.id, oldWorkerId: runner.workerId, newWorkerId: restarted.workerId, localJournalState: journal.state, localJournalDigest: createHash('sha256').update(JSON.stringify(journal)).digest('hex'), replayStatus: replay.status, generatedArtifacts: artifacts.length, retainedArtifactIds: artifacts.map(row => row.id), providerRequests: 1, reservationId: after.reservation.id, executionDeadlineAt: after.reservation.deadlineAt, unknownMinorHeld: after.budget.reservedMinor, observedMinor: after.reservation.observedMinor, consumedGenerations: after.budget.consumedGenerations });
      await stopProcess(restarted);
    }
    for (const label of labels.filter(value => value.startsWith('shared-'))) {
      f.activate(label, label.endsWith('-mid'));
      // Queue before starting the process, then exercise its actual background poll loop.
      const initial = await f.shared(label);
      const gate = label.endsWith('-mid') ? undefined : f.gate(`/api/internal/participation/${initial.id}/result`, label.endsWith('-local') ? 'before' : 'after');
      const runner = await f.runner(label);
      await until('shared provider call', async () => f.providerRequests.find(row => row.label === label));
      if (gate) await until('causal shared result gate', async () => gate.seen || undefined);
      const job = await getEntity<ParticipationJob>(f.database, 'participation-job', initial.id); assert.ok(job?.attemptId);
      const before = await f.state(label); const journal = await f.journal(runner.directory, `shared:${job.id}:${job.attemptId}`);
      assert.equal(journal.state, label.endsWith('-mid') ? 'dispatched' : 'confirmed');
      if (gate?.stage === 'after') assert.equal(gate.status, 200);
      await stopProcess(runner); gate?.release(true); f.releaseModels();
      const restarted = await f.runner(label, runner.directory, runner.port); assert.notEqual(restarted.workerId, runner.workerId);
      const poll = await f.value<{ jobs: { id: string }[] }>('/api/internal/participation/poll', 'POST', { workerId: restarted.workerId }, true);
      assert.ok(!poll.jobs.some(row => row.id === job.id), 'The new process cannot reclaim a dispatched old-worker reply.');
      const dispatch = await f.request(`/api/internal/participation/${job.id}/dispatch`, 'POST', { workerId: restarted.workerId }, true); assert.equal(dispatch.status, 409); await dispatch.arrayBuffer();
      assert.deepEqual(await f.state(label), before);
      if (!label.endsWith('-committed')) {
        await f.value(`/api/participation/${job.id}/cancel`, 'POST', {});
        const stale = await f.request(`/api/internal/participation/${job.id}/result`, 'POST', gate?.body ?? { workerId: runner.workerId, contextDigest: job.contextDigest, result: { body: 'Synthetic stale result', runtime: 'openai:coform-synthetic-restart-model', usage: { inputTokens: 123, outputTokens: 45, costMinor: null } } }, true);
        assert.equal(stale.status, 409); await stale.arrayBuffer();
      }
      const retained = await getEntity<ParticipationJob>(f.database, 'participation-job', job.id); assert.equal(retained?.status, label.endsWith('-committed') ? 'replied' : 'cancelled');
      const messages = (await listEntities<MessageRevision>(f.database, 'message')).filter(row => row.runId === job.id); assert.equal(messages.length, label.endsWith('-committed') ? 1 : 0);
      const after = await f.state(label); stableMoney(before.reservation, after.reservation);
      assert.equal(after.budget.reservedMinor, 50); assert.equal(after.budget.unknownUsage, true); assert.equal(after.budget.consumedGenerations, 1); assert.equal(after.budget.consumedRuntimeSeconds, 60);
      assert.equal(f.providerRequests.filter(row => row.label === label).length, 1);
      checks.push({ label, jobId: job.id, oldWorkerId: runner.workerId, newWorkerId: restarted.workerId, localJournalState: journal.state, localJournalDigest: createHash('sha256').update(JSON.stringify(journal)).digest('hex'), retainedStatus: retained.status, messages: messages.length, retainedMessageIds: messages.map(row => row.id), providerRequests: 1, newWorkerDispatchStatus: dispatch.status, reservationId: after.reservation.id, executionDeadlineAt: after.reservation.deadlineAt, unknownMinorHeld: after.budget.reservedMinor, observedMinor: after.reservation.observedMinor });
      await stopProcess(restarted);
    }
    // One real server and the production worker process, including its durable dispatcher.
    temporal = await createSchedulingTemporal({ directory, binding });
    const label: Label = 'workflow-live'; f.activate(label, true);
    const runner = await f.runner(label), proxy = await f.runnerProxy(runner.url);
    const worker = await f.workflow(temporal.address, proxy.url);
    const { work } = await f.work(label, false); const workflowId = `prepare:${work.id}:${work.revision}`;
    await until('workflow provider invocation', async () => f.providerRequests.find(row => row.label === label), 30_000);
    assert.equal(proxy.calls.length, 1);
    const before = await f.state(label), historyBefore = await temporal.history(workflowId);
    const dispatcherBefore = await f.value<{ consumer: { bindingDigest: string; cursor: string } }>(`/api/internal/dispatchers/${binding.consumerId}`, 'GET', undefined, true);
    await stopProcess(worker);
    const resumedWorker = await f.workflow(temporal.address, proxy.url);
    await until('Temporal retries live runner invocation', async () => proxy.calls.length >= 2 || undefined, limits.workflowRetryMs);
    assert.equal(f.providerRequests.filter(row => row.label === label).length, 1, 'The live runner must deduplicate a second real Temporal activity request.');
    assert.deepEqual(await f.state(label), before, 'Workflow restart cannot renew the attempt or its fixed execution deadline.');
    const dispatcherAfter = await f.value<{ consumer: { bindingDigest: string; cursor: string } }>(`/api/internal/dispatchers/${binding.consumerId}`, 'GET', undefined, true);
    assert.equal(dispatcherAfter.consumer.bindingDigest, dispatcherBefore.consumer.bindingDigest); assert.ok(BigInt(dispatcherAfter.consumer.cursor) >= BigInt(dispatcherBefore.consumer.cursor));
    f.releaseModels();
    const historyAfter = await until('original workflow completion', async () => { const state = await temporal!.history(workflowId); return state.status === 'COMPLETED' ? state : undefined; }, 30_000);
    assert.equal(historyAfter.runId, historyBefore.runId);
    const runs = (await listEntities<DocumentRun>(f.database, 'run')).filter(row => row.workItemId === work.id); assert.equal(runs.length, 1); assert.equal(runs[0]!.status, 'verifying');
    for (const call of proxy.calls) assert.deepEqual({ runId: call.runId, attemptId: call.attemptId, fencingGeneration: call.fencingGeneration }, { runId: runs[0]!.id, attemptId: before.reservation.attemptId, fencingGeneration: before.reservation.fencingGeneration }, 'Every actual HTTP retry must retain the one admitted run, attempt and fence.');
    assert.equal((await listEntities<ArtifactVersion>(f.database, 'artifact')).filter(row => row.workItemId === work.id).length, 1);
    const after = await f.state(label); stableMoney(before.reservation, after.reservation); assert.equal(after.budget.consumedGenerations, 1); assert.equal(after.budget.reservedMinor, 50); assert.equal(after.budget.activeReservations, 0); assert.equal(after.budget.unknownUsage, true);
    assert.equal(f.providerRequests.filter(row => row.label === label).length, 1);
    checks.push({ label, historyBefore, historyAfter, runnerWorkerId: runner.workerId, workflowProcessIds: [worker.child.pid, resumedWorker.child.pid], actualExecuteRequests: proxy.calls.length, executeRequests: proxy.calls, providerRequests: 1, retainedRuns: 1, generatedArtifacts: 1, reservationId: after.reservation.id, executionDeadlineAt: after.reservation.deadlineAt, unknownMinorHeld: after.budget.reservedMinor, observedMinor: null, bindingPreserved: true, cursorNotRewound: true });
    await stopProcess(resumedWorker); await stopProcess(runner);
    assert.equal(f.providerRequests.length, labels.length); assert.equal(checks.length, labels.length);
    assert.deepEqual(await sourceHashes(), hashes, 'Measured sources changed during the causal rehearsal.');
  } catch (error) { failed = error; }
  finally {
    for (const [name, action] of [['processesListenersSchema', () => fixture?.close()], ['ownedTemporal', () => temporal?.close()], ['temporaryDirectory', () => rm(directory, { recursive: true, force: true })]] as const) {
      try { await action(); cleanup[name] = true; } catch (error) { cleanup[name] = false; failed ??= error; }
    }
    for (const name of ['SIGTERM', 'SIGINT'] as const) process.off(name, interrupt);
    const versions = Object.fromEntries(await Promise.all(['ai', '@ai-sdk/openai'].map(async name => [name, (JSON.parse(await readFile(`packages/runtime-api/node_modules/${name}/package.json`, 'utf8')) as { version: string }).version])));
    const report = { schemaVersion: 1, profile: 'production-worker-causal-restart@1', observedAt: new Date().toISOString(), nodeVersion: process.version, sdkVersions: versions, syntheticProvider: true, providerRequests: fixture?.providerRequests ?? [], paidProviderCalls: 0, temporalImage: schedulingTemporalImage, limits, durationMs: Date.now() - started, checks, sourceHashes: hashes, sourcesUnchanged: JSON.stringify(await sourceHashes()) === JSON.stringify(hashes), cleanup, passed: !failed && checks.length === labels.length, limitations: ['Synthetic protocol responses and human API fixtures are not live provider or business acceptance evidence.', 'The fetch preload is an explicit fixture transport seam, not operating-system network isolation.', 'Process crashes preserve the existing installation generation; no container epoch authorization is exercised.', 'New runner identities do not resume old locally confirmed results; uncertain attempts remain fenced for human review.', 'The fixed deadline is compared exactly; this profile does not accelerate time or claim deadline-expiry rehearsal.'] };
    const output = resolve(process.env['COFORM_WORKER_RESTART_REPORT'] ?? 'artifacts/worker-restart-report.json'); await mkdir(join(output, '..'), { recursive: true }); await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  }
  if (failed) throw failed;
});
