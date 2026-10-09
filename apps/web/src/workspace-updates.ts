import type { QueryClient, QueryKey } from '@tanstack/react-query';

export type WorkspaceConnection = 'connecting' | 'live' | 'reconnecting';
export interface WorkspaceEventStream {
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  addEventListener(type: string, listener: () => void): void;
  close(): void;
}

export function snapshotWatermark(value: unknown, engagementId: string): string {
  const snapshot = value as { scope?: { engagementId?: unknown }; watermark?: unknown } | null;
  if (!snapshot || snapshot.scope?.engagementId !== engagementId || typeof snapshot.watermark !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(snapshot.watermark) || BigInt(snapshot.watermark) > 9223372036854775807n) throw new Error('The authorized workspace snapshot has no valid event watermark. Refresh the workspace before connecting live updates.');
  return snapshot.watermark;
}

/** One lifecycle per engagement. Stream cursor and snapshot refreshes are independent. */
export function createWorkspaceUpdates({ queryClient, engagementId, openStream, onConnection, delayMs = 100 }: {
  queryClient: QueryClient;
  engagementId: string;
  openStream: (url: string) => WorkspaceEventStream;
  onConnection: (state: WorkspaceConnection) => void;
  delayMs?: number;
}) {
  const engagementKey = ['engagement', engagementId] as const;
  const keys: QueryKey[] = [engagementKey, ['messages'], ['participation'], ['inbox'], ['channel-management', engagementId], ['dependency-plans', engagementId], ['dependency-plan'], ['work-readiness'], ['prerequisite-binding'], ['message-revisions'], ['delivery', engagementId], ['delivery-job'], ['budget', engagementId], ['engineering', engagementId], ['engineering-candidate'], ['engineering-context'], ['run-context'], ['artifact'], ['discipline-citation'], ['review-policy', engagementId], ['work-reviews'], ['condition-source'], ['document-proposals'], ['document-proposal'], ['document-suggestion-requests'], ['document-suggestion-request']];
  let disposed = false;
  let stream: WorkspaceEventStream | undefined;
  // Each exact query has an independent queue. In particular, a held private
  // detail read must never delay the engagement's current authority response.
  function createQueue(queryKey: QueryKey, primary = false) {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let draining = false;
    let requested = 0;
    let completed = 0;
    const waiters: { epoch: number; resolve: () => void; reject: (error: unknown) => void }[] = [];

    function settle(epoch: number, error?: unknown) {
      for (let index = waiters.length - 1; index >= 0; index--) {
        const waiter = waiters[index]!;
        if (waiter.epoch <= epoch) { waiters.splice(index, 1); if (error) waiter.reject(error); else waiter.resolve(); }
      }
    }
    async function drain() {
      timer = undefined;
      if (disposed || stopped || draining) return;
      draining = true;
      try {
        while (!disposed && !stopped && completed < requested) {
          const epoch = requested;
          // Capture the epoch before waiting. Events received while an older
          // read completes must retain their own fresh trailing pass.
          const query = queryClient.getQueryCache().find({ queryKey, exact: true, fetchStatus: 'fetching' });
          if (query?.promise) await Promise.allSettled([query.promise]);
          if (disposed || stopped) break;
          const updateCount = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
          await queryClient.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false });
          if (disposed || stopped) break;
          completed = epoch;
          const snapshot = queryClient.getQueryState(queryKey);
          const error = primary ? snapshot?.status === 'error' ? snapshot.error : !snapshot || snapshot.fetchStatus !== 'idle' || snapshot.dataUpdateCount <= updateCount ? new Error('The current workspace snapshot could not be refreshed. Restore the connection and review the recorded result before continuing.') : undefined : undefined;
          settle(epoch, error);
        }
      } finally {
        draining = false;
        if (!disposed && !stopped && completed < requested) schedule();
      }
    }
    function schedule() {
      if (disposed || stopped || draining || timer !== undefined) return;
      // Continuous events cannot extend this delay and starve a successful read.
      timer = setTimeout(() => { void drain(); }, delayMs);
    }
    return {
      nudge() { if (!disposed && !stopped) { requested++; schedule(); } },
      refresh(): Promise<void> {
        if (disposed || stopped) return Promise.reject(new DOMException('Workspace changed before its refresh completed.', 'AbortError'));
        requested++;
        const result = new Promise<void>((resolve, reject) => waiters.push({ epoch: requested, resolve, reject }));
        schedule();
        return result;
      },
      dispose() {
        stopped = true; clearTimeout(timer);
        settle(Infinity, new DOMException('Workspace changed before its refresh completed.', 'AbortError'));
      },
    };
  }
  const primary = createQueue(engagementKey, true);
  const secondary = new Map<string, ReturnType<typeof createQueue>>();
  function nudgeSecondary() {
    const queries = new Set(keys.slice(1).flatMap((queryKey) => queryClient.getQueryCache().findAll({ queryKey })));
    for (const query of queries) {
      let queue = secondary.get(query.queryHash);
      if (!queue) { queue = createQueue(query.queryKey); secondary.set(query.queryHash, queue); }
      queue.nudge();
    }
  }
  function nudge() { if (!disposed) { primary.nudge(); nudgeSecondary(); } }
  function connectFromSnapshot() {
    if (disposed || stream) return;
    const snapshot = queryClient.getQueryState(engagementKey);
    if (snapshot?.status !== 'success') return;
    let cursor: string;
    try { cursor = snapshotWatermark(snapshot.data, engagementId); } catch { return; }
    // The API returns this cursor in the snapshot's repeatable-read transaction.
    // It includes the subscription gap without replaying all retained history.
    stream = openStream(`/api/events?engagementId=${encodeURIComponent(engagementId)}&cursor=${encodeURIComponent(cursor)}`);
    stream.onopen = () => { if (!disposed) { onConnection('live'); nudge(); } };
    stream.onerror = () => { if (!disposed) { onConnection('reconnecting'); nudge(); } };
    stream.onmessage = nudge;
    for (const name of ['workspace', 'change', 'domain']) stream.addEventListener(name, nudge);
  }
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'removed') { secondary.get(event.query.queryHash)?.dispose(); secondary.delete(event.query.queryHash); }
    if (event.query.queryKey[0] === 'engagement' && event.query.queryKey[1] === engagementId) connectFromSnapshot();
  });
  onConnection('connecting');
  connectFromSnapshot();
  return {
    refresh(): Promise<void> {
      if (disposed) return Promise.reject(new DOMException('Workspace changed before its refresh completed.', 'AbortError'));
      nudgeSecondary();
      // A mutation needs the post-command workspace snapshot. Secondary detail
      // failures or slow reads must neither block nor falsely fail that result.
      return primary.refresh();
    },
    dispose() {
      if (disposed) return;
      disposed = true; unsubscribe(); primary.dispose();
      for (const queue of secondary.values()) queue.dispose();
      secondary.clear();
      if (stream) { stream.onopen = null; stream.onerror = null; stream.onmessage = null; stream.close(); }
    },
  };
}
