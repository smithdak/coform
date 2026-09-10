import { beforeEach, expect, test, vi } from 'vitest';
import { api, ApiError } from './api';
import { harnessCommandRecord, performHarnessCommand } from './harness-command';

vi.mock('./api', async original => ({ ...await original<typeof import('./api')>(), api: vi.fn() }));
beforeEach(() => { vi.mocked(api).mockReset(); });
const current = () => true;
const recorded = async () => {};
const path = '/api/engagements/one/harness/sessions/session/turns';

test('a lost prompt response retains the original body and key even after a later source refusal', async () => {
  const command = harnessCommandRecord<{ turnId: string }>();
  vi.mocked(api).mockRejectedValueOnce(new TypeError('Lost response')).mockRejectedValueOnce(new ApiError('Denied', 'ACCESS_DENIED', 403)).mockResolvedValueOnce({ turnId: 'turn' });
  const body = { expectedRevision: 3, text: 'Exact prompt', runtimeSeconds: 300 };
  await performHarnessCommand(command, recorded, current, path, body);
  body.text = 'Edited after send';
  await performHarnessCommand(command, recorded, current, '/wrong', { text: 'Wrong' }, 'PATCH');
  expect(command.intent?.uncertain).toBe(true);
  await performHarnessCommand(command, recorded, current);
  const calls = vi.mocked(api).mock.calls;
  expect(calls[1]).toEqual(calls[0]); expect(calls[2]).toEqual(calls[0]);
  expect(calls[0]?.[1]).toMatchObject({ method: 'POST', body: { expectedRevision: 3, text: 'Exact prompt', runtimeSeconds: 300 } });
  expect(command.intent).toBeNull();
});

test('a recorded prompt with a failed refresh retries only the read', async () => {
  const command = harnessCommandRecord<{ turnId: string }>();
  vi.mocked(api).mockResolvedValue({ turnId: 'turn' });
  const refresh = vi.fn().mockRejectedValueOnce(new Error('Read unavailable')).mockResolvedValueOnce(undefined);
  await performHarnessCommand(command, refresh, current, path, { text: 'Prompt', expectedRevision: 1 });
  expect(command.intent?.saved).toEqual({ turnId: 'turn' });
  expect(command.error).toContain('request is recorded');
  await performHarnessCommand(command, refresh, current);
  expect(api).toHaveBeenCalledTimes(1); expect(refresh).toHaveBeenCalledTimes(2);
});

test('reopened observers settle a held command without sending again or navigating after unmount', async () => {
  const command = harnessCommandRecord<{ turnId: string }>();
  let resolve!: (value: { turnId: string }) => void;
  vi.mocked(api).mockImplementation(() => new Promise(done => { resolve = done; }));
  let mounted = true;
  const navigate = vi.fn();
  const pending = performHarnessCommand(command, async result => { navigate(result); }, () => mounted, path, { text: 'Prompt', expectedRevision: 1 });
  const listener = vi.fn(); command.listeners.add(listener);
  await performHarnessCommand(command, recorded, current, '/duplicate', {});
  mounted = false; resolve({ turnId: 'turn' }); await pending;
  expect(navigate).not.toHaveBeenCalled(); expect(listener).toHaveBeenCalled();
  expect(command.pending).toBe(false); expect(command.intent?.saved).toEqual({ turnId: 'turn' });
  await performHarnessCommand(command, async result => { navigate(result); }, current);
  expect(navigate).toHaveBeenCalledTimes(1); expect(api).toHaveBeenCalledTimes(1);
});

test('leaving while the creation refresh is held preserves its saved receipt for explicit reopening', async () => {
  const command = harnessCommandRecord<{ id: string }>();
  vi.mocked(api).mockResolvedValue({ id: 'session' });
  let finish!: () => void;
  const refresh = new Promise<void>(resolve => { finish = resolve; });
  let mounted = true;
  const navigate = vi.fn();
  const onRecorded = async (_result: { id: string }, isCurrent: () => boolean) => { await refresh; if (!isCurrent()) return false; navigate(); };
  const pending = performHarnessCommand(command, onRecorded, () => mounted, '/sessions', { title: 'First' });
  await vi.waitFor(() => expect(command.intent?.saved).toBeDefined());
  mounted = false; finish(); await pending;
  expect(navigate).not.toHaveBeenCalled(); expect(command.intent?.saved).toEqual({ id: 'session' });
  await performHarnessCommand(command, onRecorded, current);
  expect(navigate).toHaveBeenCalledTimes(1); expect(api).toHaveBeenCalledTimes(1);
});

test('login cancellation preserves DELETE across retries', async () => {
  const command = harnessCommandRecord<{ status: string }>();
  vi.mocked(api).mockRejectedValueOnce(new TypeError('Lost cancellation response')).mockResolvedValueOnce({ status: 'cancelled' });
  await performHarnessCommand(command, recorded, current, '/login', {}, 'DELETE');
  await performHarnessCommand(command, recorded, current, '/login/code', { code: 'ignored' }, 'POST');
  expect(vi.mocked(api).mock.calls[0]).toEqual(vi.mocked(api).mock.calls[1]);
  expect(vi.mocked(api).mock.calls[1]?.[1]?.method).toBe('DELETE');
});
