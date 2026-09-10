import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api';
import { CreationIntent } from './creation-intent';
import { creationRecovery } from './creation-recovery';

export function harnessCommandRecord<T>() {
  return { intent: null as CreationIntent<T> | null, method: 'POST', error: '', pending: false, listeners: new Set<() => void>() };
}
type HarnessCommandRecord<T> = ReturnType<typeof harnessCommandRecord<T>>;
type Recorded<T> = (result: T, isCurrent: () => boolean) => Promise<void | boolean>;

/** A confirmed receipt is retained if the caller left before observing its result. */
export async function performHarnessCommand<T>(record: HarnessCommandRecord<T>, onRecorded: Recorded<T>, isCurrent: () => boolean, path?: string, body?: unknown, method = 'POST') {
  if (record.pending) return;
  if (!record.intent) {
    if (!path) return;
    record.intent = new CreationIntent<T>(path, body ?? {}); record.method = method;
  }
  const intent = record.intent;
  const notify = () => { for (const listener of record.listeners) listener(); };
  record.pending = true; record.error = ''; notify();
  try {
    const result = await intent.execute((path, options) => api(path, { ...options, method: record.method }));
    if (!isCurrent()) return;
    try {
      const observed = await onRecorded(result, isCurrent);
      if (observed !== false && record.intent === intent) record.intent = null;
    } catch (cause) { record.error = `Your request is recorded. Refreshing its result failed: ${errorMessage(cause)}`; }
  } catch (cause) {
    record.error = errorMessage(cause);
    if (!intent.uncertain && record.intent === intent) record.intent = null;
  } finally { record.pending = false; notify(); }
}

/** A single explicit command survives close/reopen until its receipt is resolved. */
export function useHarnessCommand<T>(actorId: string, engagementId: string, name: string, onRecorded: Recorded<T>) {
  const [record] = useState(() => creationRecovery({ actorId, engagementId, form: `harness:command:${name}` }, harnessCommandRecord<T>));
  const [, render] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const listener = () => render(value => value + 1); record.listeners.add(listener);
    return () => { mounted.current = false; record.listeners.delete(listener); };
  }, [record]);
  const perform = (path?: string, body?: unknown, method = 'POST') => performHarnessCommand(record, onRecorded, () => mounted.current, path, body, method);
  return { perform, pending: record.pending, locked: record.pending || Boolean(record.intent), error: record.error, saved: record.intent?.saved,
    uncertain: record.intent?.uncertain ?? false, retry: () => perform() };
}
