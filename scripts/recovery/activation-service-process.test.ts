import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { superviseActivatedProcess } from './activation-service-process.js';

const environment = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', LANG: 'C' };
const require = createRequire(import.meta.url);
const liveProgram = `
  const watchdog = setTimeout(() => process.exit(9), 4000);
  process.once('SIGTERM', () => { clearTimeout(watchdog); process.stdout.write('FORWARDED\\n', () => process.exit(0)); });
  process.stdout.write('READY\\n');
`;

async function stop(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close');
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 750);
  try { await closed; } finally { clearTimeout(timer); }
}

for (const exitCode of [0, 7]) {
  test(`retains actual child exit ${exitCode} while startup lock cleanup is still pending`, { timeout: 5000 }, async () => {
    let child: ChildProcess | undefined;
    let finishedBeforeCallbackReturned = false;
    try {
      const result = superviseActivatedProcess(async register => {
        child = spawn(process.execPath, ['-e', `process.exit(${exitCode})`], { env: environment, stdio: 'ignore' });
        register(child, 200);
        const [actualCode] = await once(child, 'close');
        assert.equal(actualCode, exitCode);
        // Model asynchronous kernel-lock release after the actual child exited.
        // Its completion must remain observable after this callback returns.
        await delay(30);
        finishedBeforeCallbackReturned = true;
      });
      if (exitCode === 0) await result;
      else await assert.rejects(result, /exited|failed/i);
      assert.equal(finishedBeforeCallbackReturned, true);
    } finally { await stop(child); }
  });
}

test('failed startup cleanup terminates and awaits the actual registered child', { timeout: 5000 }, async () => {
  let child: ChildProcess | undefined;
  let closed = false, output = '';
  try {
    await assert.rejects(superviseActivatedProcess(async register => {
      const running = spawn(process.execPath, ['-e', liveProgram], { env: environment, stdio: ['ignore', 'pipe', 'ignore'] });
      child = running;
      register(running, 200);
      running.once('close', () => { closed = true; });
      running.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
      await once(running.stdout, 'data');
      assert.match(output, /READY/);
      throw new Error('Synthetic lock-release failure');
    }), /lock-release failure|startup|start/i);
    assert.equal(closed, true, 'The supervisor must wait for child closure before rejecting');
    assert.match(output, /FORWARDED/, 'The child received graceful termination');
    assert.equal(child?.exitCode, 0);
  } finally { await stop(child); }
});

test('actual SIGTERM during the post-spawn startup window reaches the supervised child', { timeout: 8000 }, async () => {
  // Signal an isolated launcher process, never the Node test runner. The child
  // has a bounded watchdog even if a defective launcher exits before forwarding.
  const wrapper = `
    import { spawn } from 'node:child_process';
    import { once } from 'node:events';
    import { setTimeout as delay } from 'node:timers/promises';
    import { superviseActivatedProcess } from ${JSON.stringify(new URL('./activation-service-process.ts', import.meta.url).href)};
    await superviseActivatedProcess(async register => {
      const child = spawn(process.execPath, ['-e', ${JSON.stringify(liveProgram)}], { env: ${JSON.stringify(environment)}, stdio: ['ignore', 'pipe', 'ignore'] });
      register(child, 200);
      child.stdout.pipe(process.stdout);
      await once(child.stdout, 'data');
      process.send({ phase: 'post-spawn', pid: child.pid });
      await delay(400);
    });
    process.stdout.write('SUPERVISION-COMPLETE\\n');
    process.disconnect();
  `;
  const launcher = spawn(process.execPath, ['--import', require.resolve('tsx'), '--input-type=module', '--eval', wrapper], { env: environment, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  assert.ok(launcher.stdout && launcher.stderr);
  let output = '', childPid: number | undefined;
  launcher.stdout.on('data', (chunk: Buffer) => { output = (output + chunk.toString()).slice(-16_384); });
  launcher.stderr.on('data', (chunk: Buffer) => { output = (output + chunk.toString()).slice(-16_384); });
  const completed = once(launcher, 'close') as Promise<[number | null, NodeJS.Signals | null]>;
  const timer = setTimeout(() => launcher.kill('SIGKILL'), 6000);
  try {
    const [message] = await Promise.race([
      once(launcher, 'message') as Promise<[{ phase: string; pid: number }]>,
      completed.then(() => { throw new Error('Synthetic launcher exited before the signal window: ' + output); }),
    ]);
    assert.equal(message.phase, 'post-spawn');
    assert.ok(Number.isInteger(message.pid) && message.pid > 0);
    childPid = message.pid;
    assert.equal(launcher.kill('SIGTERM'), true);
    const [code, signal] = await completed;
    assert.equal(signal, null, output);
    assert.equal(code, 0, output);
    assert.match(output, /FORWARDED/, 'SIGTERM must reach the child before startup callback cleanup finishes');
    assert.match(output, /SUPERVISION-COMPLETE/);
    assert.throws(() => process.kill(childPid!, 0), { code: 'ESRCH' }, 'The completed supervisor must leave no live child');
  } finally {
    clearTimeout(timer);
    await stop(launcher);
    // On a failing implementation the isolated child still self-terminates.
    // Never send a signal to a PID detached from the retained ChildProcess.
    if (childPid !== undefined) {
      const deadline = Date.now() + 4500;
      while (Date.now() < deadline) {
        try { process.kill(childPid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') break; throw error; }
        await delay(25);
      }
    }
  }
});
