export interface ConversationDraftBinding {
  actorId: string;
  engagementId: string;
  channelId: string;
  threadId?: string;
}
export interface ConversationDraft {
  readonly body: string;
  readonly mentions: readonly string[];
  readonly pending: boolean;
  readonly unconfirmed: boolean;
}
export interface ConversationMessageRequest { body: string; mentions: readonly string[]; threadId?: string }
const emptyDraft: ConversationDraft = Object.freeze({ body: '', mentions: [], pending: false, unconfirmed: false });

export function conversationDraftKey(binding: ConversationDraftBinding): string {
  return JSON.stringify([binding.actorId, binding.engagementId, binding.channelId, binding.threadId ?? null]);
}

// This store lives only for the current browser session. It never writes private
// message text to localStorage, sessionStorage, a URL, or a server draft endpoint.
export function createConversationDraftStore(newCommandId: () => string = () => crypto.randomUUID()) {
  const drafts = new Map<string, ConversationDraft>();
  const sends = new Map<string, symbol>();
  const commands = new Map<string, { idempotencyKey: string; payload: ConversationMessageRequest }>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const read = (key: string) => drafts.get(key) ?? emptyDraft;
  return {
    read,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    write(key: string, draft: { body: string; mentions: readonly string[] }) {
      if (read(key).pending || read(key).unconfirmed) return;
      if (!draft.body) drafts.delete(key);
      else drafts.set(key, { body: draft.body, mentions: [...draft.mentions], pending: false, unconfirmed: false });
      notify();
    },
    beginSend(key: string, payload?: ConversationMessageRequest) {
      const draft = read(key);
      if (draft.pending || !draft.body.trim()) return undefined;
      const command = commands.get(key) ?? { idempotencyKey: newCommandId(), payload: payload ? { ...payload, mentions: [...payload.mentions] } : { body: draft.body.trim(), mentions: [...draft.mentions] } };
      commands.set(key, command);
      const token = Symbol('conversation-send');
      sends.set(key, token);
      drafts.set(key, { ...draft, pending: true });
      notify();
      return { draft, command, isCurrent: () => sends.get(key) === token, finish(outcome: 'sent' | 'rejected' | 'unconfirmed') {
        // Logout clears outstanding identities too. An old completion cannot
        // delete a draft written after signing back in as the same actor.
        if (sends.get(key) !== token) return false;
        sends.delete(key);
        if (outcome !== 'unconfirmed') commands.delete(key);
        if (outcome === 'sent') drafts.delete(key);
        else drafts.set(key, { ...draft, pending: false, unconfirmed: outcome === 'unconfirmed' });
        notify();
        return true;
      } };
    },
    clear() { drafts.clear(); sends.clear(); commands.clear(); notify(); },
  };
}

// A later denial can be a permission check before an already committed receipt.
// It cannot settle an earlier lost response as an unsent message.
export function conversationSendFailure(input: { wasUnconfirmed: boolean; status?: number; code?: string }): 'rejected' | 'unconfirmed' {
  if (input.wasUnconfirmed) return 'unconfirmed';
  return input.status !== undefined && input.status >= 400 && input.status < 500
    && ![408, 425, 429].includes(input.status) && input.code !== undefined && input.code !== 'request_failed'
    ? 'rejected' : 'unconfirmed';
}

export const conversationDrafts = createConversationDraftStore();
export function clearConversationDrafts() { conversationDrafts.clear(); }
