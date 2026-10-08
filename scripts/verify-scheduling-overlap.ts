import assert from 'node:assert/strict';

export type OverlapSelection = { workItemId: string; engagementId: string };
export type OverlapArrival = { workItemId: string; runId: string; at: string; runner: number };
export type OverlapRelease = { type: 'scheduling-overlap-release'; workItemId: string; runId: string };
export type OverlapEvent = OverlapArrival & { type: string };

/** Fixture coordination only. Neither arrival nor release supplies execution authority. */
export function createSchedulingOverlap(input: {
  selected: OverlapSelection[];
  deadlineMs: number;
  onFailure(message: string): void;
}) {
  assert.equal(input.selected.length, 2);
  assert.equal(new Set(input.selected.map(row => row.workItemId)).size, 2);
  assert.equal(new Set(input.selected.map(row => row.engagementId)).size, 2);
  assert.ok(Number.isSafeInteger(input.deadlineMs) && input.deadlineMs > 0 && input.deadlineMs <= 10_000);
  const arrivals: OverlapArrival[] = [];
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
      if (!input.selected.some(row => row.workItemId === arrival.workItemId) || failure) return;
      if (releasedAt || arrivals.some(row => row.workItemId === arrival.workItemId || row.runId === arrival.runId || row.runner === arrival.runner)) {
        fail('The overlap rendezvous did not receive two distinct selected invocations and runners.'); return;
      }
      if (firstObservedAt === undefined) {
        firstObservedAt = Date.now();
        timer = setTimeout(() => fail('The selected second provider invocation did not enter within the declared overlap deadline.'), input.deadlineMs);
      }
      if (Date.now() - firstObservedAt >= input.deadlineMs) { fail('The overlap rendezvous deadline expired before the second invocation entered.'); return; }
      arrivals.push({ ...arrival });
      releases.push(() => release({ type: 'scheduling-overlap-release', workItemId: arrival.workItemId, runId: arrival.runId }));
      if (arrivals.length === 2) {
        elapsedMs = Date.now() - firstObservedAt; releasedAt = new Date().toISOString(); clearTimeout(timer);
        try { for (const releaseSelected of releases) releaseSelected(); }
        catch { fail('A selected provider process could not receive the overlap release.'); }
      }
    },
    fail,
    snapshot: () => ({ selected: input.selected.map(row => ({ ...row })), deadlineMs: input.deadlineMs, arrivals: arrivals.map(row => ({ ...row })), releasedAt: releasedAt ?? null, elapsedMs: elapsedMs ?? null, failure: failure ?? null }),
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
  assert.ok(Number.isSafeInteger(input.deadlineMs) && input.deadlineMs > 0 && input.deadlineMs <= 10_000);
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
      if (value.type === 'scheduling-overlap-release' && value.runId === input.arrival.runId && value.workItemId === input.arrival.workItemId) {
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
