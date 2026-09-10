import { beforeEach, expect, test, vi } from 'vitest';
import { api, ApiError } from './api';
import { clearCreationRecoveries, creationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';

vi.mock('./api', async (original) => ({ ...await original<typeof import('./api')>(), api: vi.fn() }));
beforeEach(() => { vi.mocked(api).mockReset(); clearCreationRecoveries(); });
const key = { actorId: 'alex', engagementId: 'one', form: 'channels' };
const parse = (value: unknown) => value as { id: string };
const request = { path: '/channel', method: 'PATCH' as const, body: { expectedRevision: 3, name: 'Team' }, parse, refresh: async () => {} };

test('closing and reopening preserves an uncertain channel command, exact method/body/key, and fixed draft', async () => {
  const receipts = new Map<string, { id: string }>();
  let first = true;
  vi.mocked(api).mockImplementation(async <T>(_path: string, options?: { idempotencyKey?: string }) => {
    if (!receipts.has(options!.idempotencyKey!)) receipts.set(options!.idempotencyKey!, { id: 'one-channel' });
    if (first) { first = false; throw new TypeError('Lost response after commit'); }
    return receipts.get(options!.idempotencyKey!) as T;
  });
  const initial = creationRecovery(key, () => workspaceCommand<string, { id: string }>('Team'));
  expect(await initial.run(request)).toBe(false);
  initial.edit('Changed after response loss');
  expect(initial.read().draft).toBe('Team');
  const reopened = creationRecovery(key, () => workspaceCommand<string, { id: string }>('Fresh'));
  expect(reopened).toBe(initial);
  expect(await reopened.run({ ...request, path: '/wrong', method: 'POST', body: { name: 'Wrong' } })).toBe(true);
  expect(receipts.size).toBe(1);
  const calls = vi.mocked(api).mock.calls;
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[1]?.[0]).toBe('/channel');
  expect(calls[1]?.[1]).toMatchObject({ method: 'PATCH', body: request.body });
});

test('a saved change with failed refresh retries only the refresh and reaches a reopened subscriber', async () => {
  vi.mocked(api).mockResolvedValue({ id: 'saved-channel' });
  const command = workspaceCommand<string, { id: string }>('Team');
  const refresh = vi.fn().mockRejectedValueOnce(new Error('Snapshot unavailable')).mockResolvedValueOnce(undefined);
  expect(await command.run({ ...request, refresh })).toBe(false);
  expect(command.read().error).toMatch(/^Saved\./);
  expect(command.read().intent?.saved).toEqual({ id: 'saved-channel' });
  const listener = vi.fn(); const unsubscribe = command.subscribe(listener);
  expect(await command.run({ ...request, refresh })).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
});

test('pending commands reject edits and second submissions; an old session completion cannot re-register private recovery', async () => {
  let finish!: (value: { id: string }) => void;
  vi.mocked(api).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const command = creationRecovery(key, () => workspaceCommand<string, { id: string }>('Private draft'));
  const running = command.run(request);
  const reopened = creationRecovery(key, () => workspaceCommand<string, { id: string }>('Replacement'));
  const listener = vi.fn(); reopened.subscribe(listener);
  command.edit('Lost edit');
  expect(command.read().draft).toBe('Private draft');
  expect(await command.run(request)).toBe(false);
  clearCreationRecoveries();
  const nextSession = creationRecovery(key, () => workspaceCommand<string, { id: string }>(''));
  finish({ id: 'saved-after-close' }); await running;
  expect(listener).toHaveBeenCalled();
  expect(creationRecovery(key, () => ({}))).toBe(nextSession);
  expect(nextSession.read().intent).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
});

test('a first definite refusal allows correction, while denial after an unknown result retains the original intent', async () => {
  const denied = new ApiError('Access denied', 'ACCESS_DENIED', 403);
  const fresh = workspaceCommand<string, { id: string }>('Original');
  vi.mocked(api).mockRejectedValueOnce(denied);
  expect(await fresh.run(request)).toBe(false);
  fresh.edit('Corrected'); expect(fresh.read().draft).toBe('Corrected');
  const uncertain = workspaceCommand<string, { id: string }>('Frozen');
  vi.mocked(api).mockRejectedValueOnce(new TypeError('Disconnected')).mockRejectedValueOnce(denied);
  await uncertain.run(request); await uncertain.run(request);
  uncertain.edit('Do not replace');
  expect(uncertain.read().draft).toBe('Frozen');
  expect(uncertain.read().intent?.uncertain).toBe(true);
});
