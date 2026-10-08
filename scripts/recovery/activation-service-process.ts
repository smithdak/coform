import type { ChildProcess } from 'node:child_process';

/** Keep ownership and completion listeners from spawn through barrier cleanup.
 * A signal received before spawn prevents the newly observed child from escaping
 * shutdown; a failed barrier never leaves an unowned service running. */
export async function superviseActivatedProcess(start: (register: (child: ChildProcess, shutdownTimeoutMs: number) => void) => Promise<void>): Promise<void> {
  let child: ChildProcess | undefined, completion: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined, stopping = false, timeout = 1000, closed = false;
  const stop = () => {
    stopping = true;
    if (child && !closed) { child.kill('SIGTERM'); timer ??= setTimeout(() => child?.kill('SIGKILL'), timeout + 1000); }
  };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  try {
    await start((spawned, shutdownTimeoutMs) => {
      if (child || !Number.isSafeInteger(shutdownTimeoutMs) || shutdownTimeoutMs < 0 || shutdownTimeoutMs > 60_000) throw new Error('Invalid activated process ownership');
      child = spawned; timeout = shutdownTimeoutMs;
      completion = new Promise<void>((resolve, reject) => {
        spawned.once('error', () => reject(new Error('Activated service could not start')));
        spawned.once('close', code => { closed = true; code === 0 ? resolve() : reject(new Error('Activated service exited; inspect its private service journal')); });
      });
      void completion.catch(() => {});
      if (stopping) stop();
    });
    if (!completion) throw new Error('Activated process was not registered');
    await completion;
  } catch (error) {
    stop();
    await completion?.catch(() => {});
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    process.off('SIGTERM', stop); process.off('SIGINT', stop);
  }
}
