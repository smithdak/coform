import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { HarnessLogin } from '@coform/contracts';
import { codexProvider } from '../src/codex.js';
import { claudeProvider } from '../src/claude.js';
import { spawnNative, stopNative } from '../src/process.js';

type FixtureRpc = {
  onNotification: (method: string, params: Record<string, unknown>) => Promise<void>;
  onClosed: () => void;
  request: ReturnType<typeof vi.fn>;
};
const native = vi.hoisted(() => ({ client: undefined as FixtureRpc | undefined }));

// Only injected streams and JSON-RPC methods are used. These tests cannot spawn
// a provider, access an account, or open a browser sign-in flow.
vi.mock('../src/process.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/process.js')>(),
  spawnNative: vi.fn(),
  stopNative: vi.fn(),
  JsonRpcProcess: class {
    onNotification = async (_method: string, _params: Record<string, unknown>) => {};
    onClosed = () => {};
    request = vi.fn(async (method: string) => method === 'account/login/start' ? { loginId: 'fixture-native-login', verificationUrl: 'https://auth.openai.com/fixture', userCode: 'fixture-code' } : {});
    constructor() { native.client = this; }
    async initialize() {}
    async close() {}
  },
}));
afterEach(() => { vi.resetAllMocks(); native.client = undefined; });

describe.each(['codex', 'claude'] as const)('%s sign-in lifecycle without native processes', provider => {
  async function login() {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
    vi.mocked(spawnNative).mockImplementation(() => {
      queueMicrotask(() => child.stdout.write('https://claude.ai/fixture\n'));
      return child as unknown as ReturnType<typeof spawnNative>;
    });
    vi.mocked(stopNative).mockImplementation(async () => { child.emit('close', null); });
    const updates: HarnessLogin[] = [];
    const run = await (provider === 'codex' ? codexProvider : claudeProvider).login({ binary: '/never-execute-provider', profilePath: '/never-read-profile', onUpdate: state => { updates.push(state); } });
    const complete = async (success: boolean) => {
      if (provider === 'codex') await native.client!.onNotification('account/login/completed', { success: success });
      else child.emit('close', success ? 0 : 1);
    };
    return { run, updates, complete, child };
  }

  test.each(['complete', 'failed'] as const)('a %s result stays terminal after cancellation and late native output', async status => {
    const f = await login(); expect(f.run.initial.status).toBe('waiting');
    await f.complete(status === 'complete');
    const result = f.updates.at(-1)!;
    expect(result).toMatchObject({ status });
    expect(result.url).toBeUndefined(); expect(result.userCode).toBeUndefined(); expect(result.acceptsCode).toBeUndefined();
    const updateCount = f.updates.length;
    await f.run.cancel(); await f.complete(status !== 'complete');
    f.child.stderr.write('https://claude.ai/stale-link\n');
    expect(f.updates).toHaveLength(updateCount); expect(f.updates.at(-1)).toEqual(result);
    if (provider === 'codex') expect(native.client!.request.mock.calls.filter(([method]) => method === 'account/login/cancel')).toHaveLength(0);
  });

  test('cancelling a waiting flow clears its credentials and ignores late completion', async () => {
    const f = await login(); expect(f.run.initial.url).toBeDefined();
    await f.run.cancel();
    expect(f.updates.at(-1)).toEqual({ id: f.run.initial.id, provider, status: 'cancelled', message: expect.stringContaining('Start provider sign-in again') });
    const updateCount = f.updates.length;
    await f.run.cancel(); await f.complete(true);
    f.child.stdout.write('https://claude.ai/stale-link\n');
    expect(f.updates).toHaveLength(updateCount);
    if (provider === 'codex') expect(native.client!.request.mock.calls.filter(([method]) => method === 'account/login/cancel')).toHaveLength(1);
  });

  test('completion during the native cancellation acknowledgement stays successful', async () => {
    const f = await login();
    if (provider === 'codex') native.client!.request.mockImplementation(async () => { await f.complete(true); return {}; });
    else vi.mocked(stopNative).mockImplementation(async () => { await f.complete(true); });
    await f.run.cancel();
    expect(f.updates.at(-1)).toMatchObject({ status: 'complete' });
    expect(f.updates.some(state => state.status === 'cancelled')).toBe(false);
  });
});
