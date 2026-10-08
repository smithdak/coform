import assert from 'node:assert/strict';

export const schedulingRunnerReadinessMs = 15_000;
// This synthetic workload can restart the other single-slot runner twice while
// the first selected invocation waits. Those existing readiness bounds count
// inside one fixed wall-clock deadline; no restart or continuation extends it.
export const schedulingOverlapMaxMs = 10_000 + 2 * schedulingRunnerReadinessMs;

export type OverlapSelection = { workItemId: string; engagementId: string };
export type OverlapCandidate = OverlapSelection & { parentAllocationId: string };
export type OverlapArrival = { workItemId: string; runId: string; at: string; runner: number };
export type OverlapRelease = { type: 'scheduling-overlap-release'; decision: 'selected' | 'continue'; workItemId: string; runId: string };
export type OverlapEvent = OverlapArrival & { type: string };

/** Fixture coordination only. Neither arrival nor release supplies execution authority. */
export function createSchedulingOverlap(input: {
  candidates: OverlapCandidate[];
  deadlineMs: number;
  onFailure(message: string): void;
}) {
  assert.ok(input.candidates.length >= 2 && input.candidates.length <= 24);
  assert.equal(new Set(input.candidates.map(row => row.workItemId)).size, input.candidates.length);
  assert.equal(new Set(input.candidates.map(row => row.engagementId)).size, 2);
  assert.ok(Number.isSafeInteger(input.deadlineMs) && input.deadlineMs > 0 && input.deadlineMs <= schedulingOverlapMaxMs);
  const candidates = input.candidates.map(row => ({ ...row }));
  const selected: OverlapCandidate[] = [], arrivals: OverlapArrival[] = [];
  const continued: Array<OverlapCandidate & OverlapArrival> = [];
  const seenWork = new Set<string>(), seenRuns = new Set<string>();
  const releases: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstObservedAt: number | undefined;
  let releasedAt: string | undefined;
  let elapsedMs: number | undefined;
  let failure: string | undefined;
  function fail(message: string) {
    if (failure) return;
    failure = message; clearTimeout(timer); input.onFailure(message);
  }
  return {
    enter(arrival: OverlapArrival, release: (message: OverlapRelease) => void) {
      const candidate = candidates.find(row => row.workItemId === arrival.workItemId);
      if (!candidate || failure) return;
      if (seenWork.has(arrival.workItemId) || seenRuns.has(arrival.runId)) {
        fail('The overlap rendezvous received a duplicate candidate invocation.'); return;
      }
      seenWork.add(arrival.workItemId); seenRuns.add(arrival.runId);
      if (!releasedAt && firstObservedAt !== undefined && Date.now() - firstObservedAt >= input.deadlineMs) { fail('The overlap rendezvous deadline expired before the second engagement entered.'); return; }
      // Creation order is not admission order. A later same-engagement arrival
      // must continue normally, freeing its runner for the other engagement.
      if (selected.some(row => row.engagementId === candidate.engagementId)) {
        continued.push({ ...candidate, ...arrival });
        try { release({ type: 'scheduling-overlap-release', decision: 'continue', workItemId: arrival.workItemId, runId: arrival.runId }); }
        catch { fail('A candidate provider process could not receive its immediate continuation.'); }
        return;
      }
      if (arrivals.some(row => row.runner === arrival.runner)) { fail('The selected invocations did not enter on distinct runners.'); return; }
      if (firstObservedAt === undefined) {
        firstObservedAt = Date.now();
        timer = setTimeout(() => fail('The selected second provider invocation did not enter within the declared overlap deadline.'), input.deadlineMs);
      }
      selected.push({ ...candidate }); arrivals.push({ ...arrival });
      releases.push(() => release({ type: 'scheduling-overlap-release', decision: 'selected', workItemId: arrival.workItemId, runId: arrival.runId }));
      if (arrivals.length === 2) {
        elapsedMs = Date.now() - firstObservedAt; releasedAt = new Date().toISOString(); clearTimeout(timer);
        try { for (const releaseSelected of releases) releaseSelected(); }
        catch { fail('A selected provider process could not receive the overlap release.'); }
      }
    },
    fail,
    snapshot: () => ({ selectionRule: 'first-observed-actual-provider-entry-per-predeclared-healthy-engagement', candidates: candidates.map(row => ({ ...row })), selected: selected.map(row => ({ ...row })), continued: continued.map(row => ({ ...row })), deadlineMs: input.deadlineMs, arrivals: arrivals.map(row => ({ ...row })), releasedAt: releasedAt ?? null, elapsedMs: elapsedMs ?? null, failure: failure ?? null }),
    close: () => clearTimeout(timer),
  };
}

/** The child registers its waiter synchronously; IPC release cannot turn a timeout into success. */
export function waitForSchedulingOverlap(input: {
  arrival: Pick<OverlapArrival, 'workItemId' | 'runId'>;
  deadlineMs: number;
  signal: AbortSignal;
  subscribe(listener: (message: unknown) => void): () => void;
}) {
  assert.ok(Number.isSafeInteger(input.deadlineMs) && input.deadlineMs > 0 && input.deadlineMs <= schedulingOverlapMaxMs);
  input.signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + input.deadlineMs;
    let settled = false;
    let unsubscribe: () => void = () => {};
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); unsubscribe(); input.signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => finish(new Error('The selected provider invocation was aborted before overlap release.'));
    const timer = setTimeout(() => finish(new Error('The selected provider invocation timed out waiting for overlap release.')), input.deadlineMs);
    input.signal.addEventListener('abort', abort, { once: true });
    unsubscribe = input.subscribe(message => {
      if (typeof message !== 'object' || message === null) return;
      const value = message as Partial<OverlapRelease>;
      if (value.type === 'scheduling-overlap-release' && (value.decision === 'selected' || value.decision === 'continue') && value.runId === input.arrival.runId && value.workItemId === input.arrival.workItemId) {
        if (Date.now() >= deadline) finish(new Error('The selected provider invocation received a late overlap release.'));
        else finish();
      }
    });
    if (settled) unsubscribe();
    if (input.signal.aborted) abort();
  });
}

/** Count only a complete selected pair; an unmatched interrupted start cannot prove overlap. */
export function completedSelectedOverlap(selected: OverlapSelection[], events: OverlapEvent[]) {
  if (selected.length !== 2 || new Set(selected.map(row => row.engagementId)).size !== 2 || new Set(selected.map(row => row.workItemId)).size !== 2) return false;
  const intervals = selected.map(row => {
    const starts = events.filter(event => event.type === 'provider-started' && event.workItemId === row.workItemId);
    const ends = events.filter(event => event.type === 'provider-returned' && event.workItemId === row.workItemId);
    if (starts.length !== 1 || ends.length !== 1) return undefined;
    const start = starts[0]!, end = ends[0]!;
    if (start.runId !== end.runId || start.runner !== end.runner) return undefined;
    const from = Date.parse(start.at), to = Date.parse(end.at);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return undefined;
    return { from, to, runId: start.runId, runner: start.runner };
  });
  const [first, second] = intervals;
  return Boolean(first && second && first.runId !== second.runId && first.runner !== second.runner && Math.max(first.from, second.from) < Math.min(first.to, second.to));
}
