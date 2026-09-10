import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HarnessError } from './types.js';

/** No application tokens or API-key fallbacks are inherited by subscription clients. */
export function nativeEnvironment(profilePath: string, provider: 'codex' | 'claude'): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SYSTEMROOT', 'WINDIR', 'XDG_RUNTIME_DIR']) if (process.env[key]) environment[key] = process.env[key];
  if (provider === 'codex') environment['CODEX_HOME'] = profilePath;
  else { environment['CLAUDE_CONFIG_DIR'] = profilePath; environment['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'] = '1'; environment['CLAUDE_CODE_AUTO_CONNECT_IDE'] = '0'; environment['ENABLE_CLAUDEAI_MCP_SERVERS'] = 'false'; }
  environment['BROWSER'] = 'false';
  return environment;
}

type Guard = { stopped: boolean; unconfirmed: boolean; closed: Promise<void>; closeObserved: boolean; stop?: Promise<void> };
const guards = new WeakMap<ChildProcessWithoutNullStreams, Guard>();
const unconfirmed = () => new HarnessError(503, 'NATIVE_STOP_UNCONFIRMED', 'The native process group did not confirm that it stopped. Its execution capacity remains held.');

export function spawnNative(binary: string, args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv; deadlineAt?: string }): ChildProcessWithoutNullStreams {
  if (process.platform === 'win32') throw new HarnessError(503, 'NATIVE_HOST_UNSUPPORTED', 'Native sessions require a host with POSIX process groups.');
  const deadline = options.deadlineAt === undefined ? Date.now() + 10 * 60_000 : Date.parse(options.deadlineAt);
  if (!Number.isFinite(deadline) || deadline <= Date.now()) throw new HarnessError(403, 'EXECUTION_EXPIRED', 'This native invocation has no remaining execution time.');
  const child = spawn(process.execPath, [fileURLToPath(new URL('./guardian.mjs', import.meta.url)), String(deadline), binary, ...args], { ...(options.cwd ? { cwd: options.cwd } : {}), env: options.env, stdio: ['pipe', 'pipe', 'pipe', 'ipc'], detached: true, windowsHide: true }) as ChildProcessWithoutNullStreams;
  let resolveClose!: () => void;
  const guard: Guard = { stopped: false, unconfirmed: false, closeObserved: false, closed: new Promise(resolve => { resolveClose = resolve; }) };
  guards.set(child, guard);
  child.on('message', value => {
    const message = object(value);
    if (message['type'] === 'native-stopped') guard.stopped = true;
    if (message['type'] === 'native-stop-unconfirmed') guard.unconfirmed = true;
  });
  child.once('close', () => { guard.closeObserved = true; resolveClose(); });
  // An executable launch failure creates no native child. Other guardian exits
  // require its independent process-group stop proof, not a rendered exit code.
  child.once('error', () => { if (!child.pid) guard.stopped = true; });
  return child;
}

export async function stopNative(child: ChildProcessWithoutNullStreams): Promise<void> {
  const guard = guards.get(child);
  if (guard) {
    guard.stop ??= (async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!guard.closeObserved && child.connected) await new Promise<void>(resolve => {
          // A completed guardian may close IPC during this send. Its retained
          // stop proof and actual close below decide the outcome in either case.
          try { child.send({ type: 'stop' }, () => resolve()); } catch { resolve(); }
        });
        await Promise.race([guard.closed, new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(unconfirmed()), 7_000); })]);
        if (!guard.stopped || guard.unconfirmed) throw unconfirmed();
      } catch { throw unconfirmed(); }
      finally { clearTimeout(timeout); }
    })();
    return guard.stop;
  }
  // Defensive support for explicitly supplied children. Production launches all
  // use the independent guardian above; every teardown failure is uncertain.
  try {
  const pid = child.pid;
  if (!pid) return;
  const kill = (signal: NodeJS.Signals) => {
    try { if (process.platform === 'win32') child.kill(signal); else process.kill(-pid, signal); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  };
  kill('SIGTERM');
  // A terminated leader may leave children in the process group. Kill that group
  // even when the leader has already reported exit.
  await new Promise(resolve => setTimeout(resolve, 100));
  kill('SIGKILL');
  if (child.exitCode === null && child.signalCode === null) await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new HarnessError(503, 'NATIVE_STOP_UNCONFIRMED', 'The native agent process did not confirm that it stopped.')), 3000);
    child.once('close', () => { clearTimeout(timeout); resolve(); });
  });
  } catch { throw unconfirmed(); }
}

export async function captureNative(binary: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 12_000) {
  const child = spawnNative(binary, args, { env, deadlineAt: new Date(Date.now() + timeoutMs).toISOString() });
  let stdout = '', stderr = '';
  const outcome = new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', reject);
    child.stdout.on('data', (part: Buffer) => { stdout += part.toString(); if (stdout.length > 2_000_000) reject(new Error('Native status response exceeds the supported size.')); });
    child.stderr.on('data', (part: Buffer) => { stderr += part.toString(); if (stderr.length > 2_000_000) reject(new Error('Native status response exceeds the supported size.')); });
    child.once('close', code => resolve({ code: code ?? 1, stdout, stderr }));
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([outcome, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('The native client did not respond in time.')), timeoutMs); })]); }
  finally { clearTimeout(timeout); await stopNative(child); }
}

export const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const string = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;

export class JsonRpcProcess {
  readonly child: ChildProcessWithoutNullStreams;
  onNotification: (method: string, params: Record<string, unknown>) => Promise<void> = async () => {};
  onRequest: (method: string, params: Record<string, unknown>) => Promise<unknown> = async () => { throw new Error('Unsupported native request'); };
  onClosed: (error: Error) => void = () => {};
  private nextId = 1;
  private buffer = '';
  private stopped = false;
  private notifications = Promise.resolve();
  private requests = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timeout: ReturnType<typeof setTimeout> }>();
  constructor(binary: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string, deadlineAt?: string) {
    this.child = spawnNative(binary, args, { env, ...(cwd ? { cwd } : {}), ...(deadlineAt ? { deadlineAt } : {}) });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (part: string) => {
      this.buffer += part;
      if (this.buffer.length > 16_000_000) { this.fail(new Error('The native protocol exceeded the maximum event size. The run was stopped without silently discarding its trace.')); return; }
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, newline); this.buffer = this.buffer.slice(newline + 1);
        if (!line.trim()) continue;
        try { this.receive(object(JSON.parse(line))); }
        catch { this.fail(new Error('The native client sent an invalid protocol record.')); }
      }
    });
    // Drain diagnostic output without copying account paths or auth details into sessions.
    this.child.stderr.resume();
    this.child.once('error', error => this.fail(error));
    this.child.once('close', code => { if (!this.stopped) this.fail(new Error(`The native client closed before the turn completed (exit ${code ?? 'signal'}).`)); });
  }
  private receive(message: Record<string, unknown>) {
    const method = string(message['method']);
    if (method) {
      if (message['id'] !== undefined) {
        void this.onRequest(method, object(message['params'])).then(result => this.send({ id: message['id'], result }), error => this.send({ id: message['id'], error: { code: -32603, message: error instanceof Error ? error.message : 'Native request declined.' } }));
      } else {
        this.notifications = this.notifications.then(() => this.onNotification(method, object(message['params']))).catch(error => this.fail(error instanceof Error ? error : new Error('Could not retain the native event.')));
      }
      return;
    }
    const id = typeof message['id'] === 'number' ? message['id'] : -1;
    const pending = this.requests.get(id); if (!pending) return;
    this.requests.delete(id); clearTimeout(pending.timeout);
    if (message['error']) pending.reject(new Error(string(object(message['error'])['message']) ?? 'The native client rejected this request.'));
    else pending.resolve(message['result']);
  }
  private fail(error: Error) {
    if (this.stopped) return;
    this.stopped = true;
    for (const pending of this.requests.values()) { clearTimeout(pending.timeout); pending.reject(error); }
    this.requests.clear(); this.onClosed(error);
    void stopNative(this.child).catch(() => {});
  }
  send(message: unknown) { if (!this.stopped && this.child.stdin.writable) this.child.stdin.write(JSON.stringify(message) + '\n'); }
  request(method: string, params: unknown = {}, timeoutMs = 20_000): Promise<unknown> {
    if (this.stopped) return Promise.reject(new Error('The native client is not running.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { this.requests.delete(id); reject(new Error(`The native client did not answer ${method}.`)); }, timeoutMs);
      this.requests.set(id, { resolve, reject, timeout }); this.send({ id, method, params });
    });
  }
  async initialize() { await this.request('initialize', { clientInfo: { name: 'coform', title: 'Coform', version: '0.1.0' }, capabilities: { experimentalApi: true } }); this.send({ method: 'initialized', params: {} }); }
  async close() {
    this.stopped = true;
    for (const pending of this.requests.values()) { clearTimeout(pending.timeout); pending.reject(new Error('The native connection closed.')); }
    this.requests.clear(); await stopNative(this.child); await this.notifications;
  }
}
