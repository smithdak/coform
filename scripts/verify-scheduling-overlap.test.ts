import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { completedSelectedOverlap, createSchedulingOverlap, schedulingOverlapMaxMs, waitForSchedulingOverlap, type OverlapArrival, type OverlapEvent } from './verify-scheduling-overlap.js';

const selected = [{ workItemId: 'work-a', engagementId: 'eng-a' }, { workItemId: 'work-b', engagementId: 'eng-b' }];
const candidates = selected.map(row => ({ ...row, parentAllocationId: `parent-${row.engagementId}` }));
const arrival = (index: number): OverlapArrival => ({ workItemId: selected[index]!.workItemId, runId: `run-${index}`, runner: index, at: new Date().toISOString() });

test('the revised fixed deadline accommodates two readiness windows and still refuses a late cohort', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const failures: string[] = [], releases: unknown[] = [];
  const gate = createSchedulingOverlap({ candidates, deadlineMs: schedulingOverlapMaxMs, onFailure: message => failures.push(message) });
  try {
    gate.enter(arrival(0), value => releases.push(value));
    t.mock.timers.tick(15_000); t.mock.timers.tick(15_000);
    assert.equal(gate.snapshot().releasedAt, null); assert.equal(failures.length, 0);
    gate.enter(arrival(1), value => releases.push(value));
    assert.equal(gate.snapshot().elapsedMs, 30_000); assert.equal(releases.length, 2);
  } finally { gate.close(); }
  const late = createSchedulingOverlap({ candidates, deadlineMs: schedulingOverlapMaxMs, onFailure: message => failures.push(message) });
  try {
    late.enter(arrival(0), () => assert.fail('An expired invocation was released'));
    t.mock.timers.tick(40_000);
    late.enter(arrival(1), () => assert.fail('A late cohort was released'));
    assert.equal(failures.length, 1); assert.equal(late.snapshot().releasedAt, null);
  } finally { late.close(); }
  assert.throws(() => createSchedulingOverlap({ candidates, deadlineMs: 40_001, onFailure() {} }));
});

test('both actual entered callbacks stay pending until two exact distinct arrivals release them', async () => {
  const failures: string[] = [], events: OverlapEvent[] = [];
  const gate = createSchedulingOverlap({ candidates, deadlineMs: 1000, onFailure: message => failures.push(message) });
  const buses = [new EventEmitter(), new EventEmitter()];
  let completed = 0;
  const invoke = async (index: number) => {
    const entry = arrival(index), bus = buses[index]!;
    events.push({ ...entry, type: 'provider-started' });
    const held = waitForSchedulingOverlap({ arrival: entry, deadlineMs: 1000, signal: new AbortController().signal,
      subscribe(listener) { bus.on('message', listener); return () => bus.removeListener('message', listener); },
    });
    gate.enter(entry, release => bus.emit('message', release));
    await held; await pause(5);
    events.push({ ...entry, at: new Date().toISOString(), type: 'provider-returned' }); completed++;
  };
  try {
    const first = invoke(0); await pause(10);
    assert.equal(completed, 0); assert.equal(gate.snapshot().releasedAt, null);
    await Promise.all([first, invoke(1)]);
    assert.equal(completed, 2); assert.deepEqual(failures, []);
    assert.equal(completedSelectedOverlap(selected, events), true);
    assert.ok(gate.snapshot().elapsedMs! < 1000);
    assert.deepEqual(buses.map(bus => bus.listenerCount('message')), [0, 0]);
  } finally { gate.close(); }
});

test('a serialized invocation cannot satisfy the rendezvous and cannot recover through a late entry', async () => {
  const failures: string[] = [], releases: unknown[] = [];
  const gate = createSchedulingOverlap({ candidates, deadlineMs: 20, onFailure: message => failures.push(message) });
  try {
    gate.enter(arrival(0), value => releases.push(value)); await pause(40);
    gate.enter(arrival(1), value => releases.push(value));
    assert.equal(failures.length, 1); assert.equal(gate.snapshot().releasedAt, null); assert.deepEqual(releases, []);
  } finally { gate.close(); }
});

test('first actual cohort entrants select the pair regardless of creation order and same-cohort callers continue immediately', () => {
  const cohort = [...candidates, ...candidates.map(row => ({ ...row, workItemId: `${row.workItemId}-created-later` }))];
  const failures: string[] = [], decisions: Array<{ workItemId: string; decision: string }> = [];
  const gate = createSchedulingOverlap({ candidates: cohort, deadlineMs: 1000, onFailure: message => failures.push(message) });
  const release = (message: { workItemId: string; decision: string }) => decisions.push(message);
  try {
    gate.enter({ ...arrival(0), workItemId: 'work-a-created-later', runId: 'actual-first-a' }, release);
    assert.equal(decisions.length, 0);
    gate.enter({ ...arrival(0), runner: 1 }, release);
    assert.deepEqual(decisions.map(row => [row.workItemId, row.decision]), [['work-a', 'continue']]);
    assert.deepEqual(gate.snapshot().selected.map(row => row.workItemId), ['work-a-created-later']);
    gate.enter({ ...arrival(1), workItemId: 'work-b-created-later', runId: 'actual-first-b' }, release);
    gate.enter(arrival(1), release);
    assert.deepEqual(gate.snapshot().selected.map(row => row.workItemId), ['work-a-created-later', 'work-b-created-later']);
    assert.deepEqual(decisions.map(row => [row.workItemId, row.decision]), [['work-a', 'continue'], ['work-a-created-later', 'selected'], ['work-b-created-later', 'selected'], ['work-b', 'continue']]);
    assert.deepEqual(failures, []);
  } finally { gate.close(); }
});

test('a same-cohort continuation cannot reset the original rendezvous deadline', async () => {
  const failures: string[] = [], decisions: unknown[] = [];
  const gate = createSchedulingOverlap({ candidates: [...candidates, { ...candidates[0]!, workItemId: 'later-a' }], deadlineMs: 30, onFailure: message => failures.push(message) });
  try {
    gate.enter(arrival(0), value => decisions.push(value)); await pause(10);
    gate.enter({ ...arrival(0), workItemId: 'later-a', runId: 'later-run', runner: 1 }, value => decisions.push(value));
    assert.equal(decisions.length, 1); await pause(35);
    assert.equal(failures.length, 1); assert.equal(gate.snapshot().releasedAt, null);
  } finally { gate.close(); }
});

test('duplicate work, run, or runner identity cannot impersonate a second provider invocation', () => {
  for (const second of [arrival(0), { ...arrival(1), runId: 'run-0' }, { ...arrival(1), runner: 0 }]) {
    const failures: string[] = [], releases: unknown[] = [];
    const gate = createSchedulingOverlap({ candidates, deadlineMs: 1000, onFailure: message => failures.push(message) });
    try {
      gate.enter(arrival(0), value => releases.push(value)); gate.enter(second, value => releases.push(value));
      assert.equal(failures.length, 1); assert.deepEqual(releases, []); assert.equal(gate.snapshot().releasedAt, null);
    } finally { gate.close(); }
  }
});

test('unrelated work does not open the gate and a failed release remains failed', () => {
  const failures: string[] = [];
  const gate = createSchedulingOverlap({ candidates, deadlineMs: 1000, onFailure: message => failures.push(message) });
  try {
    gate.enter({ ...arrival(0), workItemId: 'unrelated' }, () => assert.fail('Unrelated work was released'));
    assert.equal(gate.snapshot().arrivals.length, 0);
    gate.enter(arrival(0), () => { throw new Error('Disconnected child'); }); gate.enter(arrival(1), () => {});
    assert.equal(failures.length, 1); assert.notEqual(gate.snapshot().failure, null);
  } finally { gate.close(); }
});

test('child waits ignore wrong identity and remove listeners on timeout or abort', async () => {
  for (const action of ['timeout', 'abort'] as const) {
    const bus = new EventEmitter(), controller = new AbortController(), entry = arrival(0);
    const held = waitForSchedulingOverlap({ arrival: entry, deadlineMs: 20, signal: controller.signal,
      subscribe(listener) { bus.on('message', listener); return () => bus.removeListener('message', listener); },
    });
    const refused = assert.rejects(held, action === 'timeout' ? /timed out/ : /aborted/);
    bus.emit('message', { type: 'scheduling-overlap-release', decision: 'selected', runId: 'wrong-run', workItemId: entry.workItemId });
    bus.emit('message', { type: 'scheduling-overlap-release', decision: 'selected', runId: entry.runId, workItemId: 'wrong-work' });
    if (action === 'abort') controller.abort();
    await refused; assert.equal(bus.listenerCount('message'), 0);
    bus.emit('message', { type: 'scheduling-overlap-release', decision: 'selected', runId: entry.runId, workItemId: entry.workItemId });
  }
});

test('a child failure remains fatal after parent release publication', () => {
  const failures: string[] = [];
  const gate = createSchedulingOverlap({ candidates, deadlineMs: 1000, onFailure: message => failures.push(message) });
  try {
    gate.enter(arrival(0), () => {}); gate.enter(arrival(1), () => {});
    assert.notEqual(gate.snapshot().releasedAt, null);
    gate.fail('Selected child rejected its late release'); gate.fail('Duplicate failure');
    assert.deepEqual(failures, ['Selected child rejected its late release']);
    assert.equal(gate.snapshot().failure, failures[0]);
  } finally { gate.close(); }
});

test('a late IPC release is refused even if it beats a delayed timer callback', async () => {
  const bus = new EventEmitter(), entry = arrival(0);
  const held = waitForSchedulingOverlap({ arrival: entry, deadlineMs: 10, signal: new AbortController().signal,
    subscribe(listener) { bus.on('message', listener); return () => bus.removeListener('message', listener); },
  });
  const until = Date.now() + 20; while (Date.now() < until) { /* Deliberately block this fixture event loop past its deadline. */ }
  bus.emit('message', { type: 'scheduling-overlap-release', decision: 'selected', runId: entry.runId, workItemId: entry.workItemId });
  await assert.rejects(held, /late overlap release/); assert.equal(bus.listenerCount('message'), 0);
});

test('overlap evidence requires two complete distinct intervals and refuses boundary-only, duplicate or missing returns', () => {
  const event = (index: number, type: string, milliseconds: number): OverlapEvent => ({ ...arrival(index), type, at: new Date(milliseconds).toISOString() });
  const complete = [event(0, 'provider-started', 100), event(1, 'provider-started', 120), event(0, 'provider-returned', 150), event(1, 'provider-returned', 200)];
  assert.equal(completedSelectedOverlap(selected, complete), true);
  for (const events of [complete.slice(0, 3), [...complete, complete[0]!], [complete[0]!, event(0, 'provider-returned', 120), ...complete.filter(row => row.runner === 1)], complete.map(row => ({ ...row, runner: 0 })), complete.map(row => ({ ...row, runId: 'same-run' }))]) assert.equal(completedSelectedOverlap(selected, events), false);
});
