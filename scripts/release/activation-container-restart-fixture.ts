import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectContainerActivation, observeContainerStart, prepareContainerRestart, readContainerActivationVerification, restartContainerActivation, stopContainerActivation, verifyContainerActivation } from './activation-container.js';
import { readContainerExecutionHistory } from './activation-container-epochs.js';
import type { assertNoOpenSourceFiles } from '../recovery/postgres.js';

/** Composes with the actual restored topology fixture. No process/database
 * authority is replaced here; only the caller's documented /proc fixture
 * boundary is passed through. Domain assertions run after these restarts. */
export async function verifyContainerRestartFixture(input: { launchDirectories: { api: string; runner: string; realtime: string; workflow: string }; inspectProcesses: typeof assertNoOpenSourceFiles }) {
  const options = () => ({ limits: { deadline: Date.now() + 120_000 }, inspectProcesses: input.inspectProcesses });
  async function ready(directory: string) {
    const deadline = Date.now() + 120_000;
    for (;;) {
      try { return await verifyContainerActivation(directory, { deadline }); }
      catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
    }
  }
  const directory = input.launchDirectories.api, first = await readContainerActivationVerification(directory, options().limits);
  const initialBytes = await readFile(join(directory, 'CONTAINER-LAUNCHED.json'));
  await assert.rejects(prepareContainerRestart({ directory: input.launchDirectories.runner, reviewer: 'fixture operator' }, options()), /separate verified/);
  await assert.rejects(prepareContainerRestart({ directory: input.launchDirectories.workflow, reviewer: 'fixture operator' }, options()), /separate verified/);
  await stopContainerActivation(directory, options().limits);
  const attempts = await Promise.allSettled([prepareContainerRestart({ directory, reviewer: 'fixture operator' }, options()), prepareContainerRestart({ directory, reviewer: 'fixture operator' }, options())]);
  const accepted = attempts.filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof prepareContainerRestart>>> => result.status === 'fulfilled');
  assert.ok(accepted.length > 0, 'At least one simultaneous planner must select the next immutable epoch');
  for (const result of attempts) if (result.status === 'rejected') {
    // Full image/source validation may outlast the existing 30-second kernel
    // lock acquisition bound. Await both callers before any fixture cleanup;
    // contention is a refusal, never permission to weaken the held fence.
    assert.match(result.reason instanceof Error ? result.reason.message : String(result.reason), /^Source effect lock (ended before acquisition|acquisition timed out)$/);
  }
  const review = accepted[0]!.value;
  for (const result of accepted) assert.equal(result.value.digest, review.digest, 'Concurrent accepted plans must converge');
  const same = await prepareContainerRestart({ directory, reviewer: 'fixture operator' }, options());
  assert.equal(review.digest, same.digest, 'An explicit later planning retry selects the same immutable epoch');
  await stopContainerActivation(directory, options().limits); // A pending unstarted epoch cannot fabricate a new execution receipt.
  await assert.rejects(readContainerActivationVerification(directory, options().limits), /fully verified/);
  await assert.rejects(restartContainerActivation({ directory, acceptedRestartDigest: '0'.repeat(64) }, options()), /Explicit acceptance/);
  await assert.rejects(restartContainerActivation({ directory, acceptedRestartDigest: review.digest }, { ...options(), afterStarted: async () => { throw new Error('fixture lost accepted restart response'); } }), /fixture lost accepted/);
  await assert.rejects(restartContainerActivation({ directory, acceptedRestartDigest: review.digest }, options()), /already exists/);
  await assert.rejects(readContainerActivationVerification(directory, options().limits), /outside its recorded execution|fully verified/);
  await assert.rejects(observeContainerStart({ directory, acceptedDigest: review.digest }, options().limits, { afterObserved: async () => { throw new Error('fixture interrupted observed record publication'); } }), /fixture interrupted observed/);
  const observed = await observeContainerStart({ directory, acceptedDigest: review.digest }, options().limits);
  assert.equal(observed.effect, 'observed-without-starting'); assert.equal(observed.containerId, first.containerId);
  const resumed = await ready(directory); assert.notEqual(resumed.startedAt, first.startedAt); assert.equal(resumed.containerId, first.containerId);
  await assert.rejects(observeContainerStart({ directory, acceptedDigest: review.digest }, options().limits), /exact pending/);
  await stopContainerActivation(directory, options().limits);
  const second = await prepareContainerRestart({ directory, reviewer: 'fixture operator' }, options()); assert.equal(second.epoch, 2);
  await assert.rejects(restartContainerActivation({ directory, acceptedRestartDigest: second.digest }, { ...options(), afterIntent: async () => { throw new Error('fixture stopped before restart effect'); } }), /fixture stopped before/);
  await stopContainerActivation(directory, options().limits);
  await assert.rejects(observeContainerStart({ directory, acceptedDigest: second.digest }, options().limits), /no provable new execution/);
  await restartContainerActivation({ directory, acceptedRestartDigest: second.digest, continueUnstarted: true }, options());
  const again = await ready(directory); assert.notEqual(again.startedAt, resumed.startedAt);
  await assert.rejects(restartContainerActivation({ directory, acceptedRestartDigest: review.digest }, options()), /Explicit acceptance/);
  assert.deepEqual(await readFile(join(directory, 'CONTAINER-LAUNCHED.json')), initialBytes, 'Original first-start truth is immutable');
  const history = await readContainerExecutionHistory(directory, first.planDigest, options().limits); assert.equal(history.epochs.length, 2); assert.equal(history.pending, undefined);
  const realtime = input.launchDirectories.realtime, originalRealtime = await readContainerActivationVerification(realtime, options().limits);
  await stopContainerActivation(realtime, options().limits);
  const realtimePlan = await prepareContainerRestart({ directory: realtime, reviewer: 'fixture operator' }, options());
  await restartContainerActivation({ directory: realtime, acceptedRestartDigest: realtimePlan.digest }, options());
  const realtimeRestarted = await ready(realtime);
  assert.equal(realtimeRestarted.containerId, originalRealtime.containerId); assert.notEqual(realtimeRestarted.startedAt, originalRealtime.startedAt);
  assert.equal((await inspectContainerActivation(directory, options().limits)).state, 'running');
}
