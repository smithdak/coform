import { describe, expect, it, vi } from 'vitest';
import { runDispatcherWorker } from './lifecycle.js';

function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
describe('worker and dispatcher lifecycle', () => {
  it('aborts dispatcher I/O and requests worker shutdown once on a process signal', async () => {
    const active = deferred(); const abort = new AbortController(); let state = 'INITIALIZED';
    const worker = { run: vi.fn(async () => { state = 'RUNNING'; await active.promise; state = 'STOPPED'; }), getState: () => state, shutdown: vi.fn(() => active.resolve()) };
    let dispatcherSignal: AbortSignal | undefined;
    const dispatcher = { run: vi.fn(async (signal: AbortSignal) => { dispatcherSignal = signal; await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true })); }) };
    const running = runDispatcherWorker({ worker, dispatcher, abort }); await Promise.resolve();
    abort.abort(); await running;
    expect(dispatcherSignal?.aborted).toBe(true); expect(worker.shutdown).toHaveBeenCalledTimes(1); expect(state).toBe('STOPPED');
  });

  it('settles an aborted dispatcher before surfacing a failed worker', async () => {
    const abort = new AbortController(); const failure = new Error('Synthetic worker failure'); let dispatcherSettled = false;
    const worker = { run: vi.fn(async () => { throw failure; }), getState: () => 'FAILED', shutdown: vi.fn() };
    const dispatcher = { run: vi.fn(async (signal: AbortSignal) => { await new Promise<void>((resolve) => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); }); dispatcherSettled = true; }) };
    await expect(runDispatcherWorker({ worker, dispatcher, abort })).rejects.toBe(failure);
    expect(dispatcherSettled).toBe(true); expect(worker.shutdown).not.toHaveBeenCalled();
    expect(worker.run).toHaveBeenCalledTimes(1); expect(dispatcher.run).toHaveBeenCalledTimes(1);
  });
  it('releases an initialized worker after startup cancellation without beginning dispatch', async () => {
    const active = deferred(); const abort = new AbortController(); abort.abort(); let state = 'INITIALIZED';
    const worker = { run: vi.fn(async () => { state = 'RUNNING'; await active.promise; state = 'STOPPED'; }), getState: () => state, shutdown: vi.fn(() => active.resolve()) };
    const dispatcher = { run: vi.fn(async () => undefined) };
    await runDispatcherWorker({ worker, dispatcher, abort });
    expect(worker.shutdown).toHaveBeenCalledTimes(1); expect(state).toBe('STOPPED'); expect(dispatcher.run).not.toHaveBeenCalled();
  });
});
