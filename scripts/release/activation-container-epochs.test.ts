import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ContainerRestartPlanSchema, containerEpochPath, readContainerExecutionHistory, timestampNanoseconds } from './activation-container-epochs.js';
import { digest } from './common.js';
import { writeUpgradeRecord } from './upgrade-record.js';
import { ContainerStartGuardSchema, guardPath, proveGuardedContainerStart } from './activation-container-guards.js';

const id = 'a'.repeat(64), planDigest = 'b'.repeat(64), first = '2026-10-07T01:02:03.123456789Z', next = '2026-10-07T01:03:03.987654321Z';
const execution = { version: 1, planDigest, containerId: id, startedAt: first };
const verification = { ...execution, imageId: 'sha256:' + 'c'.repeat(64), activationPlanDigest: 'd'.repeat(64), activeGenerationId: 'd7d82a12-35e6-4c87-985b-8d2e4aa46b17', service: 'api', health: 'active-health-and-new-service-authority', scope: 'core-container-launch; current-inventory-required-for-repeat-recovery' };
const limits = () => ({ deadline: Date.now() + 10_000 });
function plan(overrides = {}) {
  const payload = { version: 1, epoch: 1, planDigest, containerId: id, service: 'api', previousExecutionDigest: digest(execution), previousVerificationDigest: digest(verification), previousStartedAt: first, previousFinishedAt: '2026-10-07T01:02:30Z', stoppedStateDigest: 'e'.repeat(64), reviewer: 'fixture operator', decision: 'restart-exact-stopped-service; preserve-data-and-authority; no-worker-replay', ...overrides };
  return ContainerRestartPlanSchema.parse({ ...payload, digest: digest(payload) });
}
async function guard(directory: string, epoch: ReturnType<typeof plan>) {
  const payload = { version: 1, sequence: 1, planDigest, containerId: id, epochPlanDigest: epoch.digest, previousGuardDigest: null, previousNoEffectProof: null, stateDigest: epoch.stoppedStateDigest, createdAt: '2026-10-07T01:00:00Z', previousStartedAt: first, previousFinishedAt: epoch.previousFinishedAt, observedAt: '2026-10-07T01:03:00.100Z', cursor: { id: 'f'.repeat(64), action: 'destroy', timeNano: timestampNanoseconds('2026-10-07T01:03:00Z').toString() } };
  const result = ContainerStartGuardSchema.parse({ ...payload, digest: digest(payload) }); await writeUpgradeRecord(guardPath(directory, 1, epoch.epoch), result); return result;
}
async function observation(directory: string, epoch: ReturnType<typeof plan>, startGuard: Awaited<ReturnType<typeof guard>>) {
  const proof = proveGuardedContainerStart(startGuard, next, [startGuard.cursor, { id, action: 'start', timeNano: (timestampNanoseconds(next) + 1n).toString() }], 1);
  await writeUpgradeRecord(containerEpochPath(directory, epoch.epoch, 'OBSERVED'), { version: 1, planDigest, containerId: id, epochPlanDigest: epoch.digest, proof });
}

test('pending and observed restart epochs cannot reuse prior readiness, and verified history remains immutable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-container-epochs-'));
  try {
    await writeUpgradeRecord(join(directory, 'CONTAINER-LAUNCHED.json'), execution);
    await writeUpgradeRecord(join(directory, 'CONTAINER-VERIFIED.json'), verification);
    const epoch = plan(); await writeUpgradeRecord(containerEpochPath(directory, 1, 'PLAN'), epoch);
    assert.equal((await readContainerExecutionHistory(directory, planDigest, limits())).verification, undefined);
    await writeUpgradeRecord(containerEpochPath(directory, 1, 'INTENT'), { version: 1, epochPlanDigest: epoch.digest, acceptedAt: '2026-10-07T01:03:00.000Z', action: 'start-exact-container-once' });
    const startGuard = await guard(directory, epoch);
    await writeUpgradeRecord(containerEpochPath(directory, 1, 'LAUNCHED'), { version: 1, epochPlanDigest: epoch.digest, execution: { ...execution, startedAt: next, guardDigest: startGuard.digest } });
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /missing its immutable observation/);
    await observation(directory, epoch, startGuard);
    const pending = await readContainerExecutionHistory(directory, planDigest, limits()); assert.equal(pending.current.startedAt, next); assert.ok(pending.pending); assert.equal(pending.verification, undefined);
    await writeUpgradeRecord(containerEpochPath(directory, 1, 'VERIFIED'), { version: 1, epochPlanDigest: epoch.digest, verification: { ...verification, startedAt: next } });
    const complete = await readContainerExecutionHistory(directory, planDigest, limits()); assert.equal(complete.pending, undefined); assert.equal(complete.verification?.startedAt, next); assert.equal(complete.initial.startedAt, first);
    await assert.rejects(writeUpgradeRecord(join(directory, 'CONTAINER-LAUNCHED.json'), { ...execution, startedAt: next }), /cannot be replaced/i);
    await writeUpgradeRecord(containerEpochPath(directory, 2, 'PLAN'), plan({ epoch: 2 }));
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /forks/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('runner and workflow epochs preserve their service and cannot borrow another role readiness', async () => {
  for (const service of ['runner', 'workflow'] as const) {
    const directory = await mkdtemp(join(tmpdir(), `coform-${service}-epochs-`));
    try {
      const original = { ...verification, service, health: service === 'runner' ? 'active-health-and-new-service-authority' : 'bound-ready-event-and-new-service-authority' };
      await writeUpgradeRecord(join(directory, 'CONTAINER-LAUNCHED.json'), execution);
      await writeUpgradeRecord(join(directory, 'CONTAINER-VERIFIED.json'), original);
      const epoch = plan({ service, previousVerificationDigest: digest(original) });
      await writeUpgradeRecord(containerEpochPath(directory, 1, 'PLAN'), epoch);
      const pending = await readContainerExecutionHistory(directory, planDigest, limits());
      assert.equal(pending.pending?.plan.service, service); assert.equal(pending.verification, undefined);
      await rm(containerEpochPath(directory, 1, 'PLAN'));
      const other = service === 'runner' ? 'workflow' : 'runner';
      await writeUpgradeRecord(containerEpochPath(directory, 1, 'PLAN'), plan({ service: other, previousVerificationDigest: digest(original) }));
      await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /forks or changes/);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
});

test('restart chain refuses gaps, unsupported services, stale readiness and mismatched accepted windows', async () => {
  assert.throws(() => plan({ service: 'harness' })); assert.throws(() => plan({ epoch: 65 }));
  const directory = await mkdtemp(join(tmpdir(), 'coform-container-epochs-'));
  try {
    await writeUpgradeRecord(join(directory, 'CONTAINER-LAUNCHED.json'), execution); await writeUpgradeRecord(join(directory, 'CONTAINER-VERIFIED.json'), verification);
    await writeUpgradeRecord(containerEpochPath(directory, 2, 'PLAN'), plan({ epoch: 2 }));
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /gap/); await rm(containerEpochPath(directory, 2, 'PLAN'));
    const epoch = plan(); await writeUpgradeRecord(containerEpochPath(directory, 1, 'PLAN'), epoch);
    await writeUpgradeRecord(containerEpochPath(directory, 1, 'INTENT'), { version: 1, epochPlanDigest: epoch.digest, acceptedAt: '2026-10-07T01:04:00Z', action: 'start-exact-container-once' });
    const startGuard = await guard(directory, epoch);
    await writeUpgradeRecord(containerEpochPath(directory, 1, 'LAUNCHED'), { version: 1, epochPlanDigest: epoch.digest, execution: { ...execution, startedAt: next, guardDigest: startGuard.digest } });
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /accepted epoch/);
    await rm(containerEpochPath(directory, 1, 'INTENT'));
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /accepted epoch/);
    await writeUpgradeRecord(containerEpochPath(directory, 1, 'INTENT'), { version: 1, epochPlanDigest: epoch.digest, acceptedAt: '2026-10-07T01:03:00Z', action: 'start-exact-container-once' });
    await observation(directory, epoch, startGuard);
    await writeUpgradeRecord(containerEpochPath(directory, 1, 'VERIFIED'), { version: 1, epochPlanDigest: epoch.digest, verification });
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /readiness differs/);
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, { deadline: 0 }), /deadline/i);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('execution timestamps preserve nanoseconds without millisecond rounding', () => {
  assert.equal(timestampNanoseconds(first) % 1_000_000_000n, 123456789n);
  assert.equal(timestampNanoseconds('2026-10-07T01:02:03.123456790Z') - timestampNanoseconds(first), 1n);
  assert.throws(() => timestampNanoseconds('0001-01-01T00:00:00Z'));
});

test('legacy first-launch receipts cannot adopt a later unguarded observation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-container-legacy-'));
  try {
    await writeUpgradeRecord(join(directory, 'CONTAINER-LAUNCHED.json'), execution);
    await writeUpgradeRecord(join(directory, 'CONTAINER-VERIFIED.json'), verification);
    await writeUpgradeRecord(join(directory, 'CONTAINER-OBSERVED.json'), { version: 1, planDigest, containerId: id, proof: { version: 1, guardDigest: 'e'.repeat(64), cursor: { id, action: 'create', timeNano: '1' }, startedAt: first, targetStarts: [timestampNanoseconds(first).toString()] } });
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /lacks a pre-start guard/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('guard-backed first-launch receipts require their exact immutable observation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-container-initial-guard-'));
  try {
    const epochGuard = await guard(directory, plan());
    await rm(guardPath(directory, 1, 1));
    const { digest: _oldDigest, ...body } = epochGuard, payload = { ...body, epochPlanDigest: null };
    const initialGuard = ContainerStartGuardSchema.parse({ ...payload, digest: digest(payload) });
    await writeUpgradeRecord(guardPath(directory, 1), initialGuard);
    await writeUpgradeRecord(join(directory, 'CONTAINER-LAUNCHED.json'), { ...execution, startedAt: next, guardDigest: initialGuard.digest });
    await assert.rejects(readContainerExecutionHistory(directory, planDigest, limits()), /missing its immutable observation/);
    const proof = proveGuardedContainerStart(initialGuard, next, [initialGuard.cursor, { id, action: 'start', timeNano: (timestampNanoseconds(next) + 1n).toString() }], 1);
    await writeUpgradeRecord(join(directory, 'CONTAINER-OBSERVED.json'), { version: 1, planDigest, containerId: id, proof });
    assert.equal((await readContainerExecutionHistory(directory, planDigest, limits())).initial.startedAt, next);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
