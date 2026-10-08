import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onlineManager, QueryClient, QueryObserver, type QueryKey } from '@tanstack/react-query';
import { createWorkspaceUpdates, snapshotWatermark, type WorkspaceEventStream } from './workspace-updates';

type Snapshot = { scope: { engagementId: string }; watermark: string; items: string[] };
const snapshot = (watermark: string, ...items: string[]): Snapshot => ({ scope: { engagementId: 'eng' }, watermark, items });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
class Stream implements WorkspaceEventStream {
  onopen: WorkspaceEventStream['onopen'] = null;
  onerror: WorkspaceEventStream['onerror'] = null;
  onmessage: WorkspaceEventStream['onmessage'] = null;
  closed = false;
  listeners = new Map<string, (() => void)[]>();
  addEventListener(name: string, listener: () => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]); }
  close() { this.closed = true; }
  open() { this.onopen?.(new Event('open')); }
  error() { this.onerror?.(new Event('error')); }
  message() { this.onmessage?.(new MessageEvent('message', { data: '{}' })); }
  change() { for (const listener of this.listeners.get('change') ?? []) listener(); }
}
const cleanups: (() => void)[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); onlineManager.setOnline(true); vi.useRealTimers(); });
async function advance(ms = 0) { await vi.advanceTimersByTimeAsync(ms); }
function fixture(initial: Snapshot | undefined = snapshot('10', 'initial')) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  client.mount();
  const key = ['engagement', 'eng'] as const;
  if (initial) client.setQueryData(key, initial);
  const requests: ReturnType<typeof deferred<Snapshot>>[] = [];
  const published: string[][] = [];
  let aborts = 0;
  const observer = new QueryObserver(client, { queryKey: key, queryFn: ({ signal }) => {
    signal.addEventListener('abort', () => { aborts++; });
    const request = deferred<Snapshot>(); requests.push(request); return request.promise;
  } });
  const stop = observer.subscribe((result) => { if (result.data) published.push(result.data.items); });
  const streams: { url: string; stream: Stream }[] = [];
  const connections: string[] = [];
  const controller = createWorkspaceUpdates({ queryClient: client, engagementId: 'eng', openStream: (url) => { const stream = new Stream(); streams.push({ url, stream }); return stream; }, onConnection: (state) => connections.push(state) });
  cleanups.push(() => { controller.dispose(); stop(); observer.destroy(); client.unmount(); client.clear(); });
  return { client, key, requests, published, observer, controller, streams, connections, get aborts() { return aborts; } };
}

describe('workspace snapshot and live event coordination', () => {
  it('keeps the exact decimal watermark and rejects missing or foreign snapshot authority', () => {
    expect(snapshotWatermark(snapshot('9007199254740993'), 'eng')).toBe('9007199254740993');
    expect(snapshotWatermark(snapshot('9223372036854775807'), 'eng')).toBe('9223372036854775807');
    expect(snapshotWatermark(snapshot('0'), 'eng')).toBe('0');
    for (const value of [{ scope: { engagementId: 'other' }, watermark: '9' }, { scope: { engagementId: 'eng' }, watermark: 9 }, snapshot('-1'), snapshot('00'), snapshot('9223372036854775808'), null]) expect(() => snapshotWatermark(value, 'eng')).toThrow('watermark');
  });

  it('waits for the authorized snapshot and subscribes at its boundary, retaining the stream across refreshes and reconnects', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const streams: { url: string; stream: Stream }[] = [];
    const controller = createWorkspaceUpdates({ queryClient: client, engagementId: 'eng', openStream: (url) => { const stream = new Stream(); streams.push({ url, stream }); return stream; }, onConnection: () => undefined });
    cleanups.push(() => { controller.dispose(); client.clear(); });
    expect(streams).toHaveLength(0);
    // A change can commit after this captured snapshot, before stream creation;
    // the API's exclusive cursor replays it instead of consulting a newer tail.
    client.setQueryData(['engagement', 'eng'], snapshot('9007199254740993', 'captured'));
    expect(streams[0]?.url).toBe('/api/events?engagementId=eng&cursor=9007199254740993');
    client.setQueryData(['engagement', 'eng'], snapshot('9007199254740999', 'later'));
    expect(streams).toHaveLength(1);
    streams[0]!.stream.error(); streams[0]!.stream.open();
    expect(streams).toHaveLength(1); expect(streams[0]!.stream.closed).toBe(false);
  });

  it('publishes slow successful reads without cancellation and retains events and mutation refreshes received during them', async () => {
    const f = fixture(); const stream = f.streams[0]!.stream;
    stream.message(); await advance(100);
    expect(f.requests).toHaveLength(1);
    let mutationRefreshed = false;
    const refreshed = f.controller.refresh().then(() => { mutationRefreshed = true; });
    for (let index = 0; index < 20; index++) stream.message();
    await advance(1_000); expect(f.requests).toHaveLength(1); expect(f.aborts).toBe(0);
    f.requests[0]!.resolve(snapshot('11', 'first successful snapshot')); await advance();
    expect(f.published).toContainEqual(['first successful snapshot']);
    expect(mutationRefreshed).toBe(false); expect(f.requests).toHaveLength(2);
    f.requests[1]!.resolve(snapshot('12', 'post-mutation source')); await refreshed;
    expect(f.client.getQueryData<Snapshot>(f.key)?.items).toEqual(['post-mutation source']);
    expect(f.requests).toHaveLength(2); expect(f.aborts).toBe(0);
    // A new event just after settlement still schedules its own bounded pass.
    stream.change(); await advance(100); expect(f.requests).toHaveLength(3);
    f.requests[2]!.resolve(snapshot('13', 'latest source')); await advance();
  });

  it('waits for preexisting reads, then performs a post-request read instead of resolving a mutation from old cached data', async () => {
    const f = fixture();
    const preexisting = f.observer.refetch(); expect(f.requests).toHaveLength(1);
    let completed = false; const refreshed = f.controller.refresh().then(() => { completed = true; });
    await advance(100); expect(f.requests).toHaveLength(1);
    f.requests[0]!.resolve(snapshot('10', 'pre-mutation')); await preexisting; await advance();
    expect(completed).toBe(false); expect(f.requests).toHaveLength(2);
    f.requests[1]!.resolve(snapshot('11', 'created record')); await refreshed;
    expect(f.client.getQueryData<Snapshot>(f.key)?.items).toEqual(['created record']); expect(f.aborts).toBe(0);
  });

  it.each(['artifact', 'discipline-citation'])('keeps %s trailing refreshes independent from explicit mutation completion', async prefix => {
    const f = fixture();
    const artifactKey: QueryKey = [prefix, 'accepted-input'];
    f.client.setQueryData(artifactKey, 'initial');
    const artifactRequests: ReturnType<typeof deferred<string>>[] = [];
    const artifact = new QueryObserver(f.client, { queryKey: artifactKey, queryFn: () => { const request = deferred<string>(); artifactRequests.push(request); return request.promise; } });
    const stop = artifact.subscribe(() => undefined); cleanups.push(() => { stop(); artifact.destroy(); });
    const oldRead = f.observer.refetch();
    f.streams[0]!.stream.message(); await advance(100);
    expect(artifactRequests).toHaveLength(1);
    let completed = false; const refreshed = f.controller.refresh().then(() => { completed = true; });
    f.requests[0]!.resolve(snapshot('10', 'old')); await oldRead; await advance();
    expect(f.requests).toHaveLength(2);
    f.requests[1]!.resolve(snapshot('11', 'new snapshot')); await advance();
    expect(completed).toBe(false); expect(f.requests).toHaveLength(3);
    f.requests[2]!.resolve(snapshot('12', 'post-mutation snapshot')); await refreshed;
    expect(completed).toBe(true); expect(artifactRequests).toHaveLength(1);
    // The held detail still gets its own post-mutation pass, without cancelling
    // its existing response or preventing the current workspace from publishing.
    artifactRequests[0]!.resolve('pre-mutation artifact access'); await advance();
    expect(artifactRequests).toHaveLength(2);
    artifactRequests[1]!.reject(new Error('Artifact access revoked')); await advance();
    expect(f.client.getQueryState(artifactKey)?.status).toBe('error');
    expect(f.client.getQueryData<Snapshot>(f.key)?.items).toEqual(['post-mutation snapshot']);
  });

  it('publishes workspace revocation before a held private detail releases and refreshes unrelated details independently', async () => {
    const f = fixture();
    const heldKey = ['dependency-plan', 'held-plan'];
    const otherKey = ['dependency-plan', 'another-plan'];
    f.client.setQueryData(heldKey, 'previously authorized private plan');
    f.client.setQueryData(otherKey, 'previous other plan');
    f.client.setQueryData(['artifact', 'inactive-history'], 'retained history');
    const detailRequests: ReturnType<typeof deferred<string>>[] = []; let detailAborts = 0;
    const detail = new QueryObserver(f.client, { queryKey: heldKey, queryFn: ({ signal }) => { signal.addEventListener('abort', () => detailAborts++); const request = deferred<string>(); detailRequests.push(request); return request.promise; } });
    const other = new QueryObserver(f.client, { queryKey: otherKey, queryFn: async () => 'current other plan' });
    const stopDetail = detail.subscribe(() => undefined), stopOther = other.subscribe(() => undefined);
    cleanups.push(() => { stopDetail(); stopOther(); detail.destroy(); other.destroy(); });
    const pendingDetail = detail.refetch();
    f.streams[0]!.stream.change(); await advance(100);
    expect(f.requests).toHaveLength(1);
    expect(f.client.getQueryData(otherKey)).toBe('current other plan');
    expect(f.client.getQueryState(['artifact', 'inactive-history'])?.isInvalidated).toBe(true);
    f.requests[0]!.resolve(snapshot('11', 'before revocation')); await advance();
    // A subsequent authority change must not get stuck behind the original
    // detail queue, even after the earlier workspace pass has already settled.
    const denied = new Error('403: Current engagement access denied');
    const refreshed = f.controller.refresh().catch((error: unknown) => error);
    f.streams[0]!.stream.error(); await advance(100);
    expect(f.requests).toHaveLength(2); f.requests[1]!.reject(denied);
    expect(await refreshed).toBe(denied);
    expect(f.client.getQueryState(f.key)).toMatchObject({ status: 'error', error: denied });
    expect(f.client.getQueryState(heldKey)?.fetchStatus).toBe('fetching');
    expect(detailAborts).toBe(0);
    detailRequests[0]!.resolve('late originally authorized response'); await pendingDetail; await advance();
    expect(detailRequests).toHaveLength(2);
    detailRequests[1]!.reject(new Error('403: Current plan source access denied')); await advance();
    expect(f.client.getQueryState(heldKey)?.status).toBe('error');
  });

  it('refreshes on reconnect without requiring a visible event and recovers after an authorization read fails', async () => {
    const f = fixture(); const stream = f.streams[0]!.stream;
    stream.open(); await advance(100); expect(f.requests).toHaveLength(1);
    f.requests[0]!.resolve(snapshot('10', 'current')); await advance();
    const denied = new Error('Current source access denied');
    const failure = f.controller.refresh().catch((error: unknown) => error);
    stream.error(); await advance(100); f.requests[1]!.reject(denied);
    expect(await failure).toBe(denied); expect(f.client.getQueryState(f.key)?.status).toBe('error');
    stream.open(); await advance(100); expect(f.requests).toHaveLength(3);
    f.requests[2]!.resolve(snapshot('11', 'authorized again')); await advance();
    expect(f.client.getQueryState(f.key)?.status).toBe('success'); expect(f.connections).toEqual(['connecting', 'live', 'reconnecting', 'live']);
    expect(f.streams).toHaveLength(1);
  });

  it('refreshes shared response completion from live events before the fallback polling interval', async () => {
    const f = fixture(); const key = ['participation', 'shared'];
    f.client.setQueryData(key, { jobs: [{ id: 'first', status: 'queued' }] });
    const query = vi.fn(async () => ({ jobs: [{ id: 'first', status: 'replied' }, { id: 'second', status: 'queued' }] }));
    const observer = new QueryObserver(f.client, { queryKey: key, queryFn: query });
    const stop = observer.subscribe(() => undefined); cleanups.push(() => { stop(); observer.destroy(); });
    f.streams[0]!.stream.message(); await advance(100);
    expect(query).toHaveBeenCalledTimes(1);
    expect(f.client.getQueryData(key)).toEqual({ jobs: [{ id: 'first', status: 'replied' }, { id: 'second', status: 'queued' }] });
    f.requests[0]!.resolve(snapshot('11', 'response posted')); await advance();
  });

  it('does not report cached success as a completed mutation refresh while the query is paused offline', async () => {
    const f = fixture(); onlineManager.setOnline(false);
    const outcome = f.controller.refresh().catch((error: unknown) => error);
    await advance(100);
    expect(await outcome).toBeInstanceOf(Error);
    expect(f.client.getQueryState(f.key)).toMatchObject({ status: 'success', fetchStatus: 'paused' });
    expect(f.requests).toHaveLength(0);
    onlineManager.setOnline(true); await advance(); expect(f.requests).toHaveLength(1);
    f.requests[0]!.resolve(snapshot('11', 'reconnected')); await advance();
    const refreshed = f.controller.refresh(); await advance(100);
    expect(f.requests).toHaveLength(2); f.requests[1]!.resolve(snapshot('12', 'fresh after explicit request')); await refreshed;
  });

  it('stops old engagement callbacks and rejects pending mutation refreshes on disposal', async () => {
    const f = fixture(); const stream = f.streams[0]!.stream;
    const refreshed = f.controller.refresh().catch((error: unknown) => error);
    await advance(100); expect(f.requests).toHaveLength(1);
    const savedMessage = stream.onmessage;
    f.controller.dispose(); const error = await refreshed;
    expect(error).toBeInstanceOf(DOMException); expect((error as DOMException).name).toBe('AbortError'); expect(stream.closed).toBe(true);
    savedMessage?.(new MessageEvent('message')); stream.change(); await advance(100);
    f.requests[0]!.resolve(snapshot('12', 'old engagement completion')); await advance();
    expect(f.requests).toHaveLength(1); expect(f.connections).toEqual(['connecting']);
  });
});
