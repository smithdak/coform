import { describe, expect, it } from 'vitest';
import { conversationDraftKey, conversationSendFailure, createConversationDraftStore } from './conversation-drafts';

const binding = { actorId: 'alex', engagementId: 'engagement', channelId: 'channel' };
describe('private conversation drafts', () => {
  it('keeps channel and thread drafts separate across actors and engagements', () => {
    const store = createConversationDraftStore();
    const variants = [binding, { ...binding, actorId: 'jordan' }, { ...binding, engagementId: 'other' }, { ...binding, channelId: 'other' }, { ...binding, threadId: 'thread' }];
    variants.forEach((value, index) => store.write(conversationDraftKey(value), { body: `Private draft ${index}`, mentions: ['alex'] }));
    variants.forEach((value, index) => expect(store.read(conversationDraftKey(value)).body).toBe(`Private draft ${index}`));
    expect(new Set(variants.map(conversationDraftKey)).size).toBe(5);
  });
  it('preserves an in-flight send through navigation and rejects a duplicate send', () => {
    const store = createConversationDraftStore(); const key = conversationDraftKey(binding);
    store.write(key, { body: 'Pending private message', mentions: ['alex'] });
    const send = store.beginSend(key)!;
    expect(store.read(key).pending).toBe(true); expect(store.beginSend(key)).toBeUndefined();
    store.write(key, { body: 'Cannot replace a pending message', mentions: [] });
    expect(store.read(key).body).toBe('Pending private message');
    send.finish('rejected');
    expect(store.read(key)).toEqual({ body: 'Pending private message', mentions: ['alex'], pending: false, unconfirmed: false });
    expect(store.beginSend(key)?.finish('sent')).toBe(true);
    expect(store.read(key).body).toBe('');
  });
  it('clears all private drafts on logout and ignores late responses after the same actor signs back in', () => {
    const store = createConversationDraftStore(); const key = conversationDraftKey(binding);
    store.write(key, { body: 'Old session secret', mentions: ['alex'] });
    const send = store.beginSend(key)!;
    store.clear();
    expect(store.read(key)).toEqual({ body: '', mentions: [], pending: false, unconfirmed: false });
    store.write(key, { body: 'New session draft', mentions: [] });
    expect(send.finish('sent')).toBe(false);
    expect(store.read(key).body).toBe('New session draft');
  });
  it('retains an immutable command across an unknown HTTP result and navigation retry', () => {
    let ids = 0; const store = createConversationDraftStore(() => `command-${++ids}`); const key = conversationDraftKey(binding);
    store.write(key, { body: 'Maybe already sent', mentions: ['alex'] });
    const first = store.beginSend(key, { body: 'Maybe already sent', mentions: ['alex'], threadId: 'thread' })!;
    first.finish('unconfirmed');
    expect(store.read(key).unconfirmed).toBe(true);
    store.write(key, { body: 'Must not silently replace an unconfirmed command', mentions: [] });
    const retry = store.beginSend(key, { body: 'A changed caller payload', mentions: [] })!;
    expect(retry.command).toEqual(first.command); expect(ids).toBe(1);
    expect(retry.command.payload).toEqual({ body: 'Maybe already sent', mentions: ['alex'], threadId: 'thread' });
    retry.finish('sent'); expect(store.read(key).body).toBe('');
    store.write(key, { body: 'Next intentional message', mentions: [] });
    expect(store.beginSend(key)?.command.idempotencyKey).toBe('command-2');
  });
  it('never treats a later authority denial as proof an earlier unconfirmed message was unsent', () => {
    for (const status of [400, 401, 403, 409, 422]) {
      expect(conversationSendFailure({ wasUnconfirmed: true, status, code: 'ACCESS_DENIED' })).toBe('unconfirmed');
      expect(conversationSendFailure({ wasUnconfirmed: false, status, code: 'ACCESS_DENIED' })).toBe('rejected');
    }
    for (const status of [408, 425, 429, 500, 503]) expect(conversationSendFailure({ wasUnconfirmed: false, status, code: 'failure' })).toBe('unconfirmed');
    expect(conversationSendFailure({ wasUnconfirmed: false, status: 403, code: 'request_failed' })).toBe('unconfirmed');
  });
  it('notifies mounted composers of reset and preserves spaces in a draft', () => {
    const store = createConversationDraftStore(); const key = conversationDraftKey(binding); let updates = 0;
    const unsubscribe = store.subscribe(() => { updates++; });
    store.write(key, { body: '  Draft with spaces\n', mentions: [] });
    expect(store.read(key).body).toBe('  Draft with spaces\n');
    store.clear(); expect(updates).toBe(2);
    unsubscribe(); store.write(key, { body: 'Next', mentions: [] }); expect(updates).toBe(2);
  });
});
