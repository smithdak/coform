import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { ContainerRestartPlanSchema, containerEpochPath, proveContainerStartHistory, proveContainerRestartHistory, readContainerExecutionHistory, timestampNanoseconds } from './activation-container-epochs.js';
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

test('restart chain refuses gaps, unsupported workers, stale readiness and mismatched accepted windows', async () => {
  assert.throws(() => plan({ service: 'runner' })); assert.throws(() => plan({ epoch: 65 }));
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

test('complete lifecycle proof preserves nanoseconds and refuses missing creation, extra starts and unrelated events', () => {
  const createdAt = '2026-10-07T01:00:00.123456789Z', create = timestampNanoseconds(createdAt) + 1_000_000n;
  const event = (action: string, timeNano: bigint) => ({ action, id, timeNano: timeNano.toString() });
  const events = [event('create', create), event('start', timestampNanoseconds(first) + 1_000_000n), event('die', timestampNanoseconds(first) + 2_000_000n), event('start', timestampNanoseconds(next) + 1_000_000n)];
  assert.equal(timestampNanoseconds(first) % 1_000_000_000n, 123456789n);
  assert.equal(proveContainerStartHistory(id, [first, next], { createdAt, startedAt: next, events }).startTimesNano.length, 2);
  assert.throws(() => proveContainerStartHistory(id, [first, next], { createdAt, startedAt: next, events: events.slice(1) }), /creation history/);
  assert.throws(() => proveContainerStartHistory(id, [next], { createdAt, startedAt: next, events }), /execution count/);
  assert.throws(() => proveContainerStartHistory(id, [first, next], { createdAt, startedAt: next, events: [...events, event('restart', timestampNanoseconds(next) + 2_000_000n)] }), /ambiguous/);
  assert.throws(() => proveContainerStartHistory(id, [first, next], { createdAt, startedAt: next, events: events.map(value => ({ ...value, id: 'f'.repeat(64) })) }), /malformed/);
  const finishedAt = '2026-10-07T01:02:30Z', acceptedAt = '2026-10-07T01:03:00Z';
  const stoppedEvents = [event('die', timestampNanoseconds(finishedAt) + 1n), event('start', timestampNanoseconds(next) + 1n)];
  const proof = proveContainerRestartHistory(id, { startedAt: first, finishedAt }, { createdAt, startedAt: next, events: stoppedEvents }, acceptedAt);
  const later = proveContainerRestartHistory(id, { startedAt: first, finishedAt }, { createdAt, startedAt: next, events: [...stoppedEvents, event('die', timestampNanoseconds(next) + 100n)] }, acceptedAt);
  assert.deepEqual(later, proof, 'Later process exit cannot change an already published observation of the same start');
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

test('actual Docker event history distinguishes one lost response from an intervening manual restart', { skip: process.env['COFORM_CONTAINER_EPOCH_TEST'] !== '1', timeout: 45_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coform-container-events-')), name = 'coform-container-events-' + randomUUID();
  const execute = promisify(execFile), docker = (...args: string[]) => execute('docker', ['--host', 'unix:///var/run/docker.sock', '--config', directory, ...args], { timeout: 20_000, maxBuffer: 1_000_000 });
  let containerId: string | undefined;
  try {
    containerId = (await docker('create', '--pull', 'never', '--name', name, 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e', 'node', '-e', 'setInterval(() => {}, 1000)')).stdout.trim();
    await docker('start', containerId);
    async function observe() {
      const actual = JSON.parse((await docker('inspect', containerId!)).stdout)[0] as { Created: string; State: { StartedAt: string } };
      const text = (await docker('events', '--since', actual.Created, '--until', new Date().toISOString(), '--filter', 'type=container', `--filter`, `container=${containerId}`, '--format', '{{.Action}}\t{{.Actor.ID}}\t{{.TimeNano}}')).stdout;
      const events = text.trim().split('\n').map(line => { const [action, id, timeNano] = line.split('\t'); return { action: action!, id: id!, timeNano: timeNano! }; });
      return { createdAt: actual.Created, startedAt: actual.State.StartedAt, events };
    }
    const first = await observe(); proveContainerStartHistory(containerId, [first.startedAt], first);
    await docker('stop', '--time', '1', containerId);
    const stoppedAt = JSON.parse((await docker('inspect', containerId)).stdout)[0].State.FinishedAt as string;
    const acceptedAt = new Date().toISOString();
    await docker('start', containerId);
    const second = await observe(); assert.notEqual(first.startedAt, second.startedAt);
    assert.throws(() => proveContainerStartHistory(containerId!, [second.startedAt], second), /execution count/);
    proveContainerStartHistory(containerId, [first.startedAt, second.startedAt], second);
    const interval = { ...second, events: second.events.filter(event => BigInt(event.timeNano) >= timestampNanoseconds(stoppedAt)) };
    proveContainerRestartHistory(containerId, { startedAt: first.startedAt, finishedAt: stoppedAt }, interval, acceptedAt);
    assert.throws(() => proveContainerRestartHistory(containerId!, { startedAt: first.startedAt, finishedAt: stoppedAt }, { ...interval, events: interval.events.filter(event => event.action !== 'die') }, acceptedAt), /missing or extra/);
    await docker('stop', '--time', '1', containerId); await docker('start', containerId);
    const third = await observe(), thirdInterval = { ...third, events: third.events.filter(event => BigInt(event.timeNano) >= timestampNanoseconds(stoppedAt)) };
    assert.throws(() => proveContainerRestartHistory(containerId!, { startedAt: first.startedAt, finishedAt: stoppedAt }, thirdInterval, acceptedAt), /missing or extra/);
  } finally { if (containerId) await docker('rm', '--force', containerId); await rm(directory, { recursive: true, force: true }); }
});
