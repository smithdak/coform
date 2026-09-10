import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { digest, durableMkdir } from './shared.js';
import type { EnvironmentLock } from './staging.js';

/** Linux flock is released by the kernel when its pipe-owned child exits after a host crash. */
export function createLocalEnvironmentLock(directory: string, signal?: AbortSignal): EnvironmentLock {
  return async (id, action) => {
    signal?.throwIfAborted();
    await durableMkdir(directory);
    signal?.throwIfAborted();
    const child = spawn('flock', ['--exclusive', '--timeout', '30', join(directory, `${digest(id)}.lock`), process.execPath, '-e', "process.stdout.write('locked\\n'); process.stdin.resume();"], { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => undefined);
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    let stopWaiting: (() => void) | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Environment lock acquisition timed out')), 35_000);
        const abortWait = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('Environment lock acquisition aborted')); };
        stopWaiting = () => signal?.removeEventListener('abort', abortWait);
        signal?.addEventListener('abort', abortWait, { once: true });
        if (signal?.aborted) abortWait();
        child.once('error', (error) => { clearTimeout(timer); reject(error); });
        child.once('exit', () => { clearTimeout(timer); reject(new Error('The environment lock holder exited before acquisition')); });
        child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); if (output.includes('locked\n')) { clearTimeout(timer); resolve(); } });
      });
      // Once acquired, retain the lock until the protected action and its durable cleanup finish.
      stopWaiting?.();
      signal?.throwIfAborted();
      return await action();
    } finally {
      stopWaiting?.();
      child.stdin.end();
      // A waiting flock has not spawned the pipe-owned holder yet.
      if (child.exitCode === null && !child.stdout.readableEnded) child.kill('SIGTERM');
      await closed;
    }
  };
}
