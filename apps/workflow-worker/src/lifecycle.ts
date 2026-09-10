/** Keep worker and dispatcher shutdown coupled, including a failed companion. */
export async function runDispatcherWorker({ worker, dispatcher, abort }: {
  worker: { run(): Promise<void>; getState(): string; shutdown(): void };
  dispatcher: { run(signal: AbortSignal): Promise<void> };
  abort: AbortController;
}): Promise<void> {
  let shutdownRequested = false;
  function stopWorker() {
    if (!shutdownRequested && worker.getState() === 'RUNNING') {
      shutdownRequested = true;
      worker.shutdown();
    }
  }
  function stop() { abort.abort(); stopWorker(); }
  abort.signal.addEventListener('abort', stopWorker);
  const tasks = [
    Promise.resolve().then(() => {
      // An initialized Temporal Worker owns a native connection reference until
      // run settles; even cancellation during Worker.create must release it.
      const running = worker.run();
      if (abort.signal.aborted) stopWorker();
      return running;
    }).finally(stop),
    Promise.resolve().then(() => { if (!abort.signal.aborted) return dispatcher.run(abort.signal); }).finally(stop),
  ];
  try { await Promise.all(tasks); }
  finally {
    stop();
    await Promise.allSettled(tasks);
    abort.signal.removeEventListener('abort', stopWorker);
  }
}
