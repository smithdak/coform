import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { CreationIntent } from './creation-intent';

describe('creation command recovery', () => {
  it('reuses the original key and frozen wire payload after a committed response is lost', async () => {
    const body = { title: 'Original', sources: ['accepted-v1'] };
    const intent = new CreationIntent<{ id: string }>('/work', body);
    const receipts = new Map<string, { id: string }>();
    const observed: Array<{ body: unknown; key: string }> = [];
    let loseResponse = true;
    const send = async <T>(_path: string, options: { body: unknown; idempotencyKey: string }): Promise<T> => {
      observed.push({ body: options.body, key: options.idempotencyKey });
      if (!receipts.has(options.idempotencyKey)) receipts.set(options.idempotencyKey, { id: 'one-created-work' });
      if (loseResponse) { loseResponse = false; throw new TypeError('Response lost after commit'); }
      return receipts.get(options.idempotencyKey) as T;
    };
    await expect(intent.execute(send)).rejects.toThrow('Response lost');
    body.title = 'Changed while waiting'; body.sources.push('different-source');
    expect(intent.uncertain).toBe(true);
    expect(await intent.execute(send)).toEqual({ id: 'one-created-work' });
    expect(receipts.size).toBe(1);
    expect(observed).toEqual(Array.from({ length: 2 }, () => ({ body: { title: 'Original', sources: ['accepted-v1'] }, key: intent.idempotencyKey })));
    expect(intent.uncertain).toBe(false);
  });

  it('retains the saved object through a refresh failure and deduplicates concurrent submission', async () => {
    const intent = new CreationIntent<{ id: string }>('/documents', { title: 'Brief' });
    let release!: (result: { id: string }) => void;
    const response = new Promise<{ id: string }>((resolve) => { release = resolve; });
    let sends = 0;
    const send = async <T>(): Promise<T> => { sends++; return response as Promise<T>; };
    const first = intent.execute(send);
    const second = intent.execute(send);
    expect(first).toBe(second);
    release({ id: 'saved-document' });
    expect(await first).toEqual({ id: 'saved-document' });
    const refresh = vi.fn().mockRejectedValueOnce(new Error('Snapshot unavailable')).mockResolvedValueOnce(undefined);
    await expect(refresh()).rejects.toThrow();
    expect(await intent.execute(send)).toEqual({ id: 'saved-document' });
    await refresh();
    expect(sends).toBe(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('allows correction after a definite initial refusal but keeps a prior unknown outcome unresolved', async () => {
    const denied = async <T>(): Promise<T> => { throw new ApiError('Forbidden', 'ACCESS_DENIED', 403); };
    const fresh = new CreationIntent('/work', {});
    await expect(fresh.execute(denied)).rejects.toThrow();
    expect(fresh.uncertain).toBe(false);
    const unknown = new CreationIntent('/work', {});
    await expect(unknown.execute(async () => { throw new TypeError('Disconnected'); })).rejects.toThrow();
    await expect(unknown.execute(denied)).rejects.toThrow();
    expect(unknown.uncertain).toBe(true);
  });

  it.each([
    [408, 'REQUEST_TIMEOUT'], [425, 'TOO_EARLY'], [429, 'TOO_MANY_REQUESTS'], [409, 'request_failed'],
  ])('retains the command after an ambiguous HTTP %i response with code %s', async (status, code) => {
    const intent = new CreationIntent<{ id: string }>('/documents', { title: 'One brief' });
    const receipts = new Map<string, { id: string }>();
    const keys: string[] = [];
    let loseResponse = true;
    const send = async <T>(_path: string, options: { idempotencyKey: string }): Promise<T> => {
      keys.push(options.idempotencyKey);
      if (!receipts.has(options.idempotencyKey)) receipts.set(options.idempotencyKey, { id: 'saved-brief' });
      if (loseResponse) { loseResponse = false; throw new ApiError('Unconfirmed transport response', code, status); }
      return receipts.get(options.idempotencyKey) as T;
    };
    await expect(intent.execute(send)).rejects.toThrow('Unconfirmed');
    expect(intent.uncertain).toBe(true);
    expect(await intent.execute(send)).toEqual({ id: 'saved-brief' });
    expect(keys).toEqual([intent.idempotencyKey, intent.idempotencyKey]);
    expect(receipts.size).toBe(1);
  });
});
