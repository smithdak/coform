import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile, readlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { activatedService } from '../recovery/activation-service.js';
import type { HostSupervisorSelection } from '../recovery/inventory-host.js';

/** Exact disposable process ownership. Clean restored starts use the ordinary
 * operator service command; inference substitution is a separately named run. */
export function subscriptionEngineeringHost(input: { checkout: string; signal: AbortSignal; deadline: number }) {
  type Owned = { child: ChildProcess; done: Promise<void>; output: string; injected: boolean; pid?: number; started?: string };
  const owned: Owned[] = [];
  const identity = async (pid: number) => {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]!;
  };
  async function stop() {
    const failures: unknown[] = [];
    for (const record of [...owned].reverse()) {
      try {
        if (record.child.exitCode === null && record.child.signalCode === null) {
          record.child.kill('SIGTERM'); const force = setTimeout(() => record.child.kill('SIGKILL'), 8000);
          try { await record.done; } finally { clearTimeout(force); }
        } else await record.done;
        if (record.pid && record.started) {
          const current = await identity(record.pid).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; });
          if (current !== undefined && current !== record.started) throw new Error('Owned engineering process PID was replaced; retain files for inspection');
          if (current === record.started) {
            // Only our exact retained server process can be left after a killed
            // wrapper. Refuse cleanup if the PID has since been replaced.
            process.kill(record.pid, 'SIGKILL');
            const until = Date.now() + 5000;
            while (await identity(record.pid).catch(() => undefined) === record.started) { assert.ok(Date.now() < until, 'Owned engineering child did not stop'); await new Promise(done => setTimeout(done, 25)); }
          }
        }
      } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Owned engineering process cleanup failed');
  }
  async function start(values: { executable: string; args: string[]; cwd: string; environment: NodeJS.ProcessEnv; environmentFile: string; entrypoint: string; injected: boolean; wrapper: boolean }) {
    assert.ok(owned.every(record => record.child.exitCode !== null || record.child.signalCode !== null), 'Stop every prior engineering process before starting another');
    input.signal.throwIfAborted(); assert.ok(Date.now() < input.deadline);
    const child = spawn(values.executable, values.args, { cwd: values.cwd, env: values.environment, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const done = new Promise<void>((resolveDone, reject) => { child.once('error', reject); child.once('close', () => resolveDone()); });
    const record: Owned = { child, done, output: '', injected: values.injected }; owned.push(record);
    void done.catch(() => {});
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (bytes: Buffer) => { record.output += bytes.toString('utf8'); if (record.output.length > 100_000) { child.kill('SIGTERM'); record.output = record.output.slice(-100_000); } });
    try {
      const until = Math.min(input.deadline, Date.now() + 60_000);
      while (!record.output.split('\n').some(line => { try { return JSON.parse(line).event === 'engineering.supervisor.ready'; } catch { return false; } })) {
        input.signal.throwIfAborted(); assert.equal(child.exitCode, null, 'Engineering process exited before readiness'); assert.equal(child.signalCode, null);
        assert.ok(Date.now() < until, 'Engineering process readiness expired'); await new Promise(done => setTimeout(done, 50));
      }
      assert.ok(child.pid);
      const pids = values.wrapper ? (await readFile(`/proc/${child.pid}/task/${child.pid}/children`, 'utf8')).trim().split(/\s+/).filter(Boolean).map(Number) : [child.pid];
      const matches: number[] = [];
      for (const pid of pids) { const args = (await readFile(`/proc/${pid}/cmdline`).catch(() => Buffer.alloc(0))).toString().split('\0'); if (args.includes(values.entrypoint)) matches.push(pid); }
      assert.equal(matches.length, 1, 'The actual engineering server must be one exact owned child');
      record.pid = matches[0]!; record.started = await identity(record.pid); assert.equal(await readlink(`/proc/${record.pid}/cwd`), input.checkout);
      const selection: HostSupervisorSelection = { service: 'engineering', pid: record.pid, checkoutDirectory: input.checkout, environmentFiles: [values.environmentFile] };
      return { selection, output: () => record.output, identity: { pid: record.pid, started: record.started, wrapperPid: child.pid, injected: values.injected } };
    } catch (error) { await stop(); throw error; }
  }
  return {
    stop,
    async source(environment: Record<string, string>, environmentFile: string) {
      const loader = createRequire(join(input.checkout, 'package.json')).resolve('tsx'), entrypoint = join(input.checkout, 'apps/engineering-worker/src/server.ts');
      return start({ executable: process.execPath, args: ['--import', loader, entrypoint], cwd: input.checkout, environment: { PATH: process.env['PATH'], LANG: 'C', ...environment }, environmentFile, entrypoint, injected: false, wrapper: false });
    },
    async restored(staged: string, fixtureProfile?: string) {
      const selected = await activatedService(staged, 'engineering'); assert.equal(selected.plan.application.directory, input.checkout);
      const environmentFile = join(staged, 'activation-configuration/engineering.environment.json');
      if (fixtureProfile) return start({ executable: selected.plan.application.runtime.path, args: ['--import', selected.loader, '--import', resolve('scripts/verification/subscription-engineering-recovery-preload.ts'), selected.entrypoint], cwd: input.checkout,
        environment: { ...selected.environment, COFORM_SYNTHETIC_ENGINEERING_PROFILE: fixtureProfile }, environmentFile, entrypoint: selected.entrypoint, injected: true, wrapper: false });
      const loader = createRequire(new URL('../../package.json', import.meta.url)).resolve('tsx');
      return start({ executable: process.execPath, args: ['--import', loader, resolve('scripts/recovery/activation-cli.ts'), 'service', '--staged', staged, '--service', 'engineering'], cwd: process.cwd(),
        environment: { PATH: process.env['PATH'], LANG: 'C' }, environmentFile, entrypoint: selected.entrypoint, injected: false, wrapper: true });
    },
    observations: () => owned.map(record => ({ pid: record.pid, started: record.started, wrapperPid: record.child.pid, injected: record.injected, exited: record.child.exitCode !== null || record.child.signalCode !== null })),
  };
}
