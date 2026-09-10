import { api, errorMessage } from './api';
import { CreationIntent } from './creation-intent';

export interface WorkspaceCommandState<D, T> {
  draft: D;
  pending: boolean;
  error: string;
  intent: CreationIntent<T> | null;
}

/** A memory-only command. The owning session recovery registry controls its lifetime. */
export function workspaceCommand<D, T>(draft: D) {
  let state: WorkspaceCommandState<D, T> = { draft, pending: false, error: '', intent: null };
  let operation: { method: 'POST' | 'PATCH'; parse: (value: unknown) => T } | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: WorkspaceCommandState<D, T>) => { state = next; listeners.forEach((listener) => listener()); };
  return {
    read: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    edit: (next: D) => { if (!state.pending && !state.intent) publish({ ...state, draft: next, error: '' }); },
    clear: (next: D) => { if (!state.pending) { operation = null; publish({ draft: next, pending: false, error: '', intent: null }); } },
    async run(input: { path: string; body: unknown; method: 'POST' | 'PATCH'; parse: (value: unknown) => T; refresh: () => Promise<void> }): Promise<boolean> {
      if (state.pending) return false;
      if (!state.intent) operation = { method: input.method, parse: input.parse };
      const retainedOperation = operation!;
      const intent = state.intent ?? new CreationIntent<T>(input.path, input.body);
      publish({ ...state, intent, pending: true, error: '' });
      try {
        await intent.execute(async <Result>(path: string, options: { method: string; body: unknown; idempotencyKey: string }) => retainedOperation.parse(await api<unknown>(path, { ...options, method: retainedOperation.method })) as unknown as Result);
        await input.refresh();
        publish({ ...state, pending: false });
        return true;
      } catch (cause) {
        const saved = intent.saved !== undefined;
        publish({ ...state, pending: false, intent: saved || intent.uncertain ? intent : null,
          error: saved ? `Saved. The view could not refresh: ${errorMessage(cause)}`
            : intent.uncertain ? `The result is unconfirmed. Retry the same request to check it. ${errorMessage(cause)}` : errorMessage(cause),
        });
        return false;
      }
    },
  };
}
