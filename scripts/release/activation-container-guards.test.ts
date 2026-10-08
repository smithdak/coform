import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { ContainerStartGuardSchema, eventNanoseconds, eventSince, guardPath, proveGuardedContainerStart, readContainerEventInterval, readRetainedContainerEventCursor, readContainerStartGuards } from './activation-container-guards.js';
import { command, digest } from './common.js';
import { verifyBuiltRelease } from './image.js';
import { writeUpgradeRecord } from './upgrade-record.js';

const id = 'a'.repeat(64), planDigest = 'b'.repeat(64), before = '2026-10-07T01:02:00Z', after = '2026-10-07T01:02:01.123456789Z';
function guard(overrides = {}) { const payload = { version: 1, sequence: 1, planDigest, containerId: id, epochPlanDigest: null, previousGuardDigest: null, previousNoEffectProof: null, stateDigest: 'c'.repeat(64), createdAt: '2026-10-07T01:00:00Z', previousStartedAt: '0001-01-01T00:00:00Z', previousFinishedAt: '0001-01-01T00:00:00Z', observedAt: before, cursor: { id: 'd'.repeat(64), action: 'destroy', timeNano: (eventNanoseconds(before) - 1n).toString() }, ...overrides }; return ContainerStartGuardSchema.parse({ ...payload, digest: digest(payload) }); }

test('a quiet daemon retains a usable old cursor without weakening bounded exact-history proof', async () => {
  const oldCursor = { id: 'd'.repeat(64), action: 'die', timeNano: (eventNanoseconds(before) - 120_000_000_000n).toString() };
  let retained = [oldCursor];
  // Simulate Docker's retained global event buffer, applying its --since filter.
  // The previous minute-only query loses the still-retained two-minute-old event.
  const execute = async (args: string[]) => {
    const since = args[args.indexOf('--since') + 1]!;
    const [seconds, fraction = ''] = since.split('.');
    const cutoff = since.includes('T') ? eventNanoseconds(since) : BigInt(seconds!) * 1_000_000_000n + BigInt(fraction.padEnd(9, '0'));
    return Buffer.from(retained.filter(event => BigInt(event.timeNano) >= cutoff).map(event => `${event.action}\t${event.id}\t${event.timeNano}`).join('\n'));
  };
  assert.deepEqual(await readContainerEventInterval(execute, '2026-10-07T01:01:00Z'), []);
  const cursor = await readRetainedContainerEventCursor(execute);
  assert.deepEqual(cursor, oldCursor);
  const reviewed = guard({ cursor }), start = { id, action: 'start', timeNano: (eventNanoseconds(after) + 1n).toString() };
  retained = [oldCursor, start];
  assert.equal(proveGuardedContainerStart(reviewed, after, await readContainerEventInterval(execute, eventSince(cursor.timeNano)), 1).targetStarts.length, 1);
  retained = [start];
  assert.throws(() => proveGuardedContainerStart(reviewed, after, retained, 1), /cursor is no longer retained/);
  retained = Array(257).fill(oldCursor);
  await assert.rejects(readRetainedContainerEventCursor(execute), /exceeds its bound/);
  retained = [];
  await assert.rejects(readRetainedContainerEventCursor(execute), /no retained event cursor/);
});

test('guarded proof requires the exact retained global cursor and one target start, with immutable zero-effect continuation', async () => {
  const first = guard(), start = { id, action: 'start', timeNano: (eventNanoseconds(after) + 1n).toString() }, other = { id: 'e'.repeat(64), action: 'start', timeNano: eventNanoseconds(after).toString() };
  const proof = proveGuardedContainerStart(first, after, [first.cursor, other, start], 1); assert.equal(proof.targetStarts.length, 1);
  assert.equal(eventNanoseconds(after) % 1_000_000_000n, 123456789n);
  assert.equal(eventSince(start.timeNano), '1791334921.123456790');
  assert.equal(proof.targetStarts[0], start.timeNano);
  assert.deepEqual(proveGuardedContainerStart(first, after, [first.cursor, other, start, { id, action: 'die', timeNano: (BigInt(start.timeNano) + 1n).toString() }], 1), proof, 'A later exit preserves the exact observation of the same start');
  assert.throws(() => proveGuardedContainerStart(first, after, [other, start], 1), /cursor is no longer retained/);
  assert.throws(() => proveGuardedContainerStart(first, after, [first.cursor, start, other], 1), /unordered/);
  assert.throws(() => proveGuardedContainerStart(first, after, Array(257).fill(first.cursor), 1), /malformed/);
  assert.throws(() => proveGuardedContainerStart(guard({ observedAt: '2026-10-07T01:01:59Z' }), after, [first.cursor, start], 1), /accepted window/);
  assert.throws(() => proveGuardedContainerStart(first, after, [first.cursor, start, { ...start, timeNano: (BigInt(start.timeNano) + 1n).toString() }], 1), /extra target/);
  const none = proveGuardedContainerStart(first, first.previousStartedAt, [first.cursor, other], 0);
  assert.throws(() => proveGuardedContainerStart(first, after, [first.cursor, other, start], 0), /extra target/);
  const directory = await mkdtemp('/tmp/coform-guard-history-');
  try {
    await writeUpgradeRecord(guardPath(directory, 1), first);
    const second = guard({ sequence: 2, previousGuardDigest: first.digest, previousNoEffectProof: none }); await writeUpgradeRecord(guardPath(directory, 2), second);
    assert.equal((await readContainerStartGuards(directory, { planDigest, containerId: id, epochPlanDigest: null }, { deadline: Date.now() + 5000 })).length, 2);
    await rm(guardPath(directory, 2)); await writeUpgradeRecord(guardPath(directory, 2), guard({ sequence: 2, previousGuardDigest: first.digest, previousNoEffectProof: proof }));
    await assert.rejects(readContainerStartGuards(directory, { planDigest, containerId: id, epochPlanDigest: null }, { deadline: Date.now() + 5000 }), /forks/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('actual guarded Docker history refuses an intervening manual start without adopting a later stop event', { skip: process.env['COFORM_CONTAINER_EPOCH_TEST'] !== '1', timeout: 45_000 }, async () => {
  const directory = await mkdtemp('/tmp/coform-container-guard-events-'), limits = { deadline: Date.now() + 35_000 };
  const docker = (args: string[]) => command('docker', ['--host', 'unix:///var/run/docker.sock', '--config', directory, ...args], limits);
  let containerId: string | undefined;
  const state = async () => JSON.parse((await docker(['inspect', containerId!])).toString())[0] as { Created: string; State: { StartedAt: string; FinishedAt: string } };
  try {
    containerId = (await docker(['create', '--pull', 'never', 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e', 'node', '-e', 'setInterval(()=>{},1000)'])).toString().trim();
    await docker(['start', containerId]); await docker(['stop', '--time', '1', containerId]);
    const stopped = await state(), cursor = (await readContainerEventInterval(docker, stopped.Created)).at(-1)!;
    const restart = guard({ containerId, stateDigest: digest(stopped.State), createdAt: stopped.Created, previousStartedAt: stopped.State.StartedAt, previousFinishedAt: stopped.State.FinishedAt, cursor, observedAt: new Date().toISOString() });
    await docker(['start', containerId]); const accepted = await state();
    const proof = proveGuardedContainerStart(restart, accepted.State.StartedAt, await readContainerEventInterval(docker, eventSince(cursor.timeNano)), 1);
    assert.equal(proof.startedAt, accepted.State.StartedAt);
    const fraction = /\.(\d+)Z$/.exec(accepted.State.StartedAt)![1]!;
    assert.equal(eventNanoseconds(accepted.State.StartedAt) % 1_000_000_000n, BigInt(fraction.padEnd(9, '0')), 'Actual Docker timestamp retains its full fractional precision');
    await docker(['stop', '--time', '1', containerId]); await docker(['start', containerId]);
    const unexpected = await state(), interval = await readContainerEventInterval(docker, eventSince(cursor.timeNano));
    assert.notEqual(unexpected.State.StartedAt, accepted.State.StartedAt);
    // Other local Docker work can evict the cursor at any point. Both complete
    // extra-start history and missing history must refuse this same execution.
    const retained = interval.some(event => digest(event) === digest(cursor));
    if (retained) assert.equal(interval.filter(event => event.id === containerId && event.action === 'start').length, 2);
    assert.throws(() => proveGuardedContainerStart(restart, unexpected.State.StartedAt, interval, 1), retained ? /extra target/ : /cursor is no longer retained/);
  } finally { if (containerId) await command('docker', ['--host', 'unix:///var/run/docker.sock', '--config', directory, 'rm', '--force', containerId], { deadline: Date.now() + 15_000 }); await rm(directory, { recursive: true, force: true }); }
});

test('actual release verification evicts old engine history but guarded capture survives, including an explicit no-effect continuation', { skip: !process.env['COFORM_CONTAINER_GUARD_PACKAGE'], timeout: 120_000 }, async () => {
  const directory = await mkdtemp('/tmp/coform-container-guard-'), limits = { deadline: Date.now() + 110_000 };
  const docker = (args: string[]) => command('docker', ['--host', 'unix:///var/run/docker.sock', '--config', directory, ...args], limits);
  let containerId: string | undefined;
  const state = async () => JSON.parse((await docker(['inspect', containerId!])).toString())[0] as { Id: string; Created: string; State: { StartedAt: string; FinishedAt: string } };
  const cursor = async () => readRetainedContainerEventCursor(docker);
  try {
    containerId = (await docker(['create', '--pull', 'never', 'node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e', 'node', '-e', 'setInterval(()=>{},1000)'])).toString().trim();
    const original = await state();
    await verifyBuiltRelease(process.env['COFORM_CONTAINER_GUARD_PACKAGE']!, limits);
    const first = guard({ containerId, stateDigest: digest(original.State), createdAt: original.Created, previousStartedAt: original.State.StartedAt, previousFinishedAt: original.State.FinishedAt, cursor: await cursor(), observedAt: new Date().toISOString() });
    const noEffect = proveGuardedContainerStart(first, original.State.StartedAt, await readContainerEventInterval(docker, eventSince(first.cursor.timeNano)), 0);
    await verifyBuiltRelease(process.env['COFORM_CONTAINER_GUARD_PACKAGE']!, limits);
    assert.deepEqual(await state(), original);
    const firstLost = await readContainerEventInterval(docker, eventSince(first.cursor.timeNano));
    assert.throws(() => proveGuardedContainerStart(first, original.State.StartedAt, firstLost, 0), /cursor is no longer retained/);
    const second = guard({ containerId, sequence: 2, previousGuardDigest: first.digest, previousNoEffectProof: noEffect, stateDigest: first.stateDigest, createdAt: first.createdAt, previousStartedAt: first.previousStartedAt, previousFinishedAt: first.previousFinishedAt, cursor: await cursor(), observedAt: new Date().toISOString() });
    await writeUpgradeRecord(guardPath(directory, 1), first); await writeUpgradeRecord(guardPath(directory, 2), second);
    assert.equal((await readContainerStartGuards(directory, { planDigest, containerId, epochPlanDigest: null }, limits)).length, 2);
    await docker(['start', containerId]); const started = await state();
    const proof = proveGuardedContainerStart(second, started.State.StartedAt, await readContainerEventInterval(docker, eventSince(second.cursor.timeNano)), 1);
    await verifyBuiltRelease(process.env['COFORM_CONTAINER_GUARD_PACKAGE']!, limits);
    const lost = await readContainerEventInterval(docker, eventSince(second.cursor.timeNano));
    assert.throws(() => proveGuardedContainerStart(second, started.State.StartedAt, lost, 1), /cursor/);
    assert.deepEqual(await state(), started); assert.equal(proof.startedAt, started.State.StartedAt);
    await writeUpgradeRecord(join(directory, 'ACCEPTED-OBSERVATION.json'), proof);
    await docker(['stop', '--time', '1', containerId]);
    const stopped = await state(), anchor = await cursor();
    const restart = guard({ containerId, stateDigest: digest(stopped.State), createdAt: stopped.Created, previousStartedAt: stopped.State.StartedAt, previousFinishedAt: stopped.State.FinishedAt, cursor: anchor, observedAt: new Date().toISOString() });
    await docker(['start', containerId]); await docker(['stop', '--time', '1', containerId]); await docker(['start', containerId]);
    const unexpected = await state();
    const extra = await readContainerEventInterval(docker, eventSince(anchor.timeNano));
    const retained = extra.some(event => digest(event) === digest(anchor));
    assert.throws(() => proveGuardedContainerStart(restart, unexpected.State.StartedAt, extra, 1), retained ? /extra target/ : /cursor is no longer retained/);
    await verifyBuiltRelease(process.env['COFORM_CONTAINER_GUARD_PACKAGE']!, limits);
    const extraLost = await readContainerEventInterval(docker, eventSince(anchor.timeNano));
    assert.throws(() => proveGuardedContainerStart(restart, unexpected.State.StartedAt, extraLost, 1), /cursor is no longer retained/);
  } finally { if (containerId) await command('docker', ['--host', 'unix:///var/run/docker.sock', '--config', directory, 'rm', '--force', containerId], { deadline: Date.now() + 15_000 }); await rm(directory, { recursive: true, force: true }); }
});
