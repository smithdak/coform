import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { retireGeneration } from '../../packages/installation/src/index.js';
import { digest } from '../release/common.js';
import { temporalContainerBinding } from './activation.js';
import { inspectTemporalOperationContainer, temporalDocker } from './temporal-operation-container.js';
import { assertTemporalServiceLaunchAllowed, readTemporalJournal } from './temporal-operation-records.js';
import { applyTemporalOperation, initializeTemporalJournal, inspectTemporalOperationJournal, prepareTemporalOperation, resolveTemporalNoEffect, type TemporalOperationDependencies } from './temporal-operations.js';
import { Client, Connection, fixtureDocker, withTemporalOperatorFixture } from './temporal-operator-fixture.js';
import { RECOVERY_TEMPORAL_IMAGE } from './activation-temporal-container.js';

const databaseUrl = process.env['COFORM_ACTIVATION_TEST_DATABASE_URL'], container = process.env['COFORM_RECOVERY_TEST_CONTAINER'];
const enabled = process.env['COFORM_TEMPORAL_OPERATOR_TEST'] === '1' && !!databaseUrl && !!container;

test('actual recovered Temporal operator preserves nonempty history and observes interrupted effects without replay', { skip: !enabled, timeout: 300_000 }, async t => {
  const deadline = Date.now() + 280_000;
  const limits = () => ({ deadline: Math.min(deadline, Date.now() + 60_000), signal: t.signal });
  const cleanup = await withTemporalOperatorFixture(databaseUrl!, container!, async fixture => {
    const { staged, directory, authority } = fixture, { plan, planDigest, evidence } = authority;
    const id = evidence.temporal.containerId, name = `coform-recovery-${plan.replacement.generationId}`;
    const effects: ('stop' | 'reopen')[] = [];
    // There are no launched core/optional workers in this focused fixture. Full
    // foreign-/proc visibility remains a separate operator acceptance boundary.
    const dependencies: TemporalOperationDependencies = { inspectProcesses: async () => {}, effect: async (action, target, bounds) => {
      assert.equal(target, id); effects.push(action);
      await temporalDocker(action === 'stop' ? ['stop', '--time', '5', target] : ['start', target], bounds);
    } };
    const noEffects: TemporalOperationDependencies = { ...dependencies, effect: async () => { assert.fail('An existing intent must never repeat a Docker effect'); } };
    const prepare = (action: 'stop' | 'reopen') => prepareTemporalOperation({ version: 1, staged, directory, action, reviewer: 'Disposable actual operator fixture' }, limits(), dependencies);
    const input = (acceptedPlanDigest: string) => ({ directory, acceptedPlanDigest, quiesced: true });
    const observe = () => inspectTemporalOperationContainer(temporalContainerBinding(plan, planDigest), evidence.temporal, limits());
    const initial = await observe();
    const namespace = plan.configuration.dispatcher.namespace;
    const dormantId = `dormant-${randomUUID()}`, closedId = `closed-${randomUUID()}`;
    let histories: { id: string; runId: string; sha256: string; status: string }[];
    const connect = () => Connection.connect({ address: plan.request.temporalAddress, connectTimeout: 15_000 });
    const connection = await connect();
    try {
      const client = new Client({ connection, namespace });
      const dormant = await client.workflow.start('operator-history-fixture', { workflowId: dormantId, taskQueue: 'no-worker-is-started', args: [] });
      const closed = await client.workflow.start('operator-history-fixture', { workflowId: closedId, taskQueue: 'no-worker-is-started', args: [] });
      await closed.terminate('Explicit disposable fixture closure; no activity worker');
      histories = await Promise.all([dormant, closed].map(async handle => {
        const description = await handle.describe(), history = await handle.fetchHistory();
        assert.equal(history.events?.filter(event => event.activityTaskScheduledEventAttributes).length, 0);
        return { id: handle.workflowId, runId: description.runId, sha256: digest(history), status: description.status.name };
      }));
      assert.deepEqual(histories.map(history => history.status), ['RUNNING', 'TERMINATED']);
      const deadline = Date.now() + 10_000;
      while ((await connection.workflowService.countWorkflowExecutions({ namespace })).count?.toString() !== '2') { assert.ok(Date.now() < deadline, 'Both genuine histories must be visible'); await delay(100); }
    } finally { await connection.close(); }

    await t.test('initial journal captures the activated running execution without a stop or worker side effect', async () => {
      const request = { version: 1 as const, staged, directory, reviewer: 'Disposable actual operator fixture' };
      const binding = await initializeTemporalJournal(request, limits(), dependencies);
      assert.deepEqual(await initializeTemporalJournal(request, limits(), dependencies), binding);
      assert.equal(binding.namespace.workflowsObserved, '2'); assert.deepEqual(binding.initialExecution, initial.execution);
      assert.equal((await readTemporalJournal(directory, limits())).operations.length, 0);
      assert.equal((await inspectTemporalOperationJournal(staged, limits(), dependencies))!.execution.state.Status, 'running');
      await assertTemporalServiceLaunchAllowed(staged, limits()); assert.deepEqual(effects, []);
    });

    await t.test('published service authority and complete Docker host policy drift refuse before any effect', async () => {
      const file = join(staged, 'activation-configuration', plan.configuration.files[0]!.relativePath), bytes = await readFile(file);
      try { await writeFile(file, '{}\n'); await assert.rejects(prepare('stop'), /Published service credentials or bindings changed/); }
      finally { await writeFile(file, bytes); }
      await fixtureDocker('update', '--memory', '600m', id);
      try { await assert.rejects(prepare('stop'), /complete supported image, process, network or host policy/); }
      finally { await fixtureDocker('update', '--memory', '512m', id); }
      assert.deepEqual(effects, []); assert.deepEqual(await observe(), initial);
    });

    await t.test('pending stop blocks inventory and launch; lost stop response reconciles the exact same execution', async () => {
      const planned = await prepare('stop');
      await assert.rejects(inspectTemporalOperationJournal(staged, limits(), dependencies), /pending reviewed operation/);
      await assert.rejects(assertTemporalServiceLaunchAllowed(staged, limits()), /pending or stopped/);
      await assert.rejects(applyTemporalOperation(input('b'.repeat(64)), limits(), dependencies), /acceptance differs/);
      await assert.rejects(applyTemporalOperation({ ...input(planned.digest), quiesced: false }, limits(), dependencies), /stopped-writer attestation/);
      assert.deepEqual(effects, []);
      await assert.rejects(applyTemporalOperation(input(planned.digest), limits(), { ...dependencies, afterEffect: async () => { throw new Error('fixture lost stop response'); } }), /lost stop response/);
      assert.equal((await observe()).execution.state.Status, 'exited');
      await assert.rejects(inspectTemporalOperationJournal(staged, limits(), dependencies), /pending reviewed operation/);
      const receipt = await applyTemporalOperation(input(planned.digest), limits(), noEffects);
      assert.equal(receipt.execution.containerId, id); assert.equal(receipt.execution.state.StartedAt, initial.execution.state.StartedAt);
      assert.deepEqual(await applyTemporalOperation(input(planned.digest), limits(), noEffects), receipt);
      assert.equal((await inspectTemporalOperationJournal(staged, limits(), dependencies))!.execution.state.Status, 'exited');
      await assert.rejects(assertTemporalServiceLaunchAllowed(staged, limits()), /pending or stopped/);
      assert.deepEqual(effects, ['stop']);
    });

    await t.test('accepted zero-effect reopen closes without start and requires a fresh reviewed operation', async () => {
      const planned = await prepare('reopen');
      await assert.rejects(applyTemporalOperation(input(planned.digest), limits(), { ...dependencies, afterIntent: async () => { throw new Error('fixture before start'); } }), /before start/);
      await assert.rejects(applyTemporalOperation(input(planned.digest), limits(), noEffects), /effect remains uncertain/);
      await assert.rejects(inspectTemporalOperationJournal(staged, limits(), dependencies), /pending reviewed operation/);
      const resolved = await resolveTemporalNoEffect(input(planned.digest), limits(), noEffects);
      assert.equal(resolved.outcome, 'not-performed'); assert.equal(resolved.execution.state.Status, 'exited');
      assert.deepEqual(await resolveTemporalNoEffect(input(planned.digest), limits(), noEffects), resolved);
      const next = await prepare('reopen'); assert.equal(next.sequence, planned.sequence + 1); assert.notEqual(next.digest, planned.digest);
      assert.deepEqual(effects, ['stop']);
    });

    await t.test('lost reopen and observation receipts resume without another start or an empty-history requirement', async () => {
      const planned = await prepare('reopen');
      await assert.rejects(applyTemporalOperation(input(planned.digest), limits(), { ...dependencies, afterEffect: async () => { throw new Error('fixture lost start response'); } }), /lost start response/);
      const started = await observe(); assert.equal(started.execution.state.Status, 'running');
      await assert.rejects(applyTemporalOperation(input(planned.digest), limits(), { ...noEffects, afterObservation: async () => { throw new Error('fixture observation published'); } }), /observation published/);
      await assert.rejects(inspectTemporalOperationJournal(staged, limits(), dependencies), /pending reviewed operation/);
      const receipt = await applyTemporalOperation(input(planned.digest), limits(), noEffects);
      assert.equal(receipt.namespace!.workflowsObserved, '2'); assert.equal(receipt.namespace!.namespaceId, evidence.temporal.namespaceId);
      assert.equal(receipt.execution.containerId, id); assert.notEqual(receipt.execution.state.StartedAt, initial.execution.state.StartedAt);
      assert.deepEqual(await applyTemporalOperation(input(planned.digest), limits(), noEffects), receipt);
      const after = await observe(); assert.deepEqual(after.sqlite, initial.sqlite); assert.equal(after.authorityDigest, initial.authorityDigest);
      await assertTemporalServiceLaunchAllowed(staged, limits());
      assert.equal((await inspectTemporalOperationJournal(staged, limits(), dependencies))!.execution.state.Status, 'running');
      const reopened = await connect();
      try {
        const client = new Client({ connection: reopened, namespace });
        for (const retained of histories) {
          const handle = client.workflow.getHandle(retained.id, retained.runId), description = await handle.describe();
          assert.equal(description.runId, retained.runId); assert.equal(description.status.name, retained.status);
          assert.equal(digest(await handle.fetchHistory()), retained.sha256, 'Workflow history must remain byte-equivalent');
        }
      } finally { await reopened.close(); }
      assert.deepEqual(effects, ['stop', 'reopen']);
    });

    await t.test('retired current generation remains inspectable and stoppable but cannot reopen', async () => {
      await retireGeneration(plan.replacement, { version: 1, operationId: randomUUID(), evidenceDigest: 'c'.repeat(64) });
      const stop = await prepare('stop'); await applyTemporalOperation(input(stop.digest), limits(), dependencies);
      assert.equal((await inspectTemporalOperationJournal(staged, limits(), dependencies))!.execution.state.Status, 'exited');
      await assert.rejects(prepare('reopen'), /retired|fenced/i);
      assert.deepEqual(effects, ['stop', 'reopen', 'stop']);
      const journal = await readTemporalJournal(directory, limits()); assert.equal(journal.operations.length, 4);
    });

    await t.test('same-name replacement cannot replace the retained container identity', async () => {
      const renamed = `${name}-retained`; await fixtureDocker('rename', id, renamed);
      fixture.containers.delete(name); fixture.containers.set(renamed, id); fixture.containers.set(name, undefined);
      const replacement = (await fixtureDocker('create', '--pull', 'never', '--name', name, RECOVERY_TEMPORAL_IMAGE)).stdout.trim();
      assert.match(replacement, /^[a-f0-9]{64}$/); fixture.containers.set(name, replacement); assert.notEqual(replacement, id);
      await assert.rejects(inspectTemporalOperationJournal(staged, limits(), dependencies), /complete supported image, process, network or host policy/);
      assert.deepEqual(effects, ['stop', 'reopen', 'stop']);
    });
  });
  const evidencePath = process.env['COFORM_TEMPORAL_OPERATOR_EVIDENCE'];
  if (evidencePath) await writeFile(evidencePath, JSON.stringify(cleanup, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
});
