import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, AtSign, Pencil } from 'lucide-react';
import { MessageRevisionSchema, type Actor, type Channel, type MessageRevision } from '@coform/contracts';
import { api, ApiError, errorMessage } from './api';
import { Avatar, clockTime, ErrorNotice } from './components';
import { MESSAGE_COMMAND_LIMIT } from './document-discussion';
import { conversationDraftKey, conversationDrafts, conversationSendFailure, createConversationDraftStore } from './conversation-drafts';
import { CreationIntent } from './creation-intent';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';

interface MessageEditState {
  source: MessageRevision;
  body: string;
  editing: boolean;
  pending: boolean;
  error: string;
  intent: CreationIntent<{ message: MessageRevision }> | null;
}

function messageEditRecovery(message: MessageRevision) {
  let state: MessageEditState = { source: message, body: message.body, editing: false, pending: false, error: '', intent: null };
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update: (patch: Partial<MessageEditState>) => { state = { ...state, ...patch }; for (const listener of listeners) listener(); },
  };
}

export function MessageBody({ message, author, actor, refresh, onNotice, showKind = false, readOnly = false }: { message: MessageRevision; author: Actor; actor: Actor; refresh: () => Promise<void>; onNotice: (message: string) => void; showKind?: boolean; readOnly?: boolean }) {
  const inputId = useId();
  const mounted = useRef(false);
  const editInput = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const editRegion = useRef<HTMLDivElement>(null);
  const focusInput = useRef(false);
  const restoreTrigger = useRef(false);
  const saveOwnsFocus = useRef(false);
  const recoveryKey = { actorId: actor.id, engagementId: message.scope.engagementId, form: `message-edit:${message.channelId}:${message.threadId}:${message.id}` };
  const [recovery] = useState(() => creationRecovery(recoveryKey, () => messageEditRecovery(message)));
  const edit = useSyncExternalStore(recovery.subscribe, recovery.read, recovery.read);
  const { editing, body, pending, error, intent } = edit;
  const saved = intent?.saved?.message;
  const locked = pending || Boolean(intent?.uncertain || saved);
  const mayEdit = !readOnly && message.author.id === actor.id && message.author.kind === actor.kind;
  useLayoutEffect(() => {
    if (editing && focusInput.current) { focusInput.current = false; editInput.current?.focus(); }
    if (!editing && restoreTrigger.current) { restoreTrigger.current = false; editButton.current?.focus({ preventScroll: true }); }
  }, [editing]);
  useLayoutEffect(() => {
    if (!pending) return;
    // Disabling Save can move focus to BODY. Remember explicit focus moves so
    // an async completion cannot reclaim it after the person leaves the editor.
    const trackFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && event.target !== document.body && !editRegion.current?.contains(event.target)) saveOwnsFocus.current = false;
    };
    document.addEventListener('focusin', trackFocus);
    return () => document.removeEventListener('focusin', trackFocus);
  }, [pending]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  function openEditor() {
    if (!mayEdit) return;
    focusInput.current = true;
    // A completed/cancelled editor can reuse its local store, but an old async
    // settlement never registers itself again after logout clears the registry.
    creationRecovery(recoveryKey, () => recovery);
    recovery.update(edit.intent || edit.editing ? { editing: true } : { editing: true, source: message, body: message.body, error: '' });
  }
  function closeEditor() {
    if (recovery.read().pending) return;
    restoreTrigger.current = Boolean(editRegion.current?.contains(document.activeElement));
    recovery.update({ editing: false });
    if (!recovery.read().intent?.uncertain && !recovery.read().intent?.saved) releaseCreationRecovery(recoveryKey, recovery);
  }
  async function save() {
    const current = recovery.read();
    if (!mayEdit || current.pending || (!current.intent && (!current.body.trim() || current.body.trim().length > MESSAGE_COMMAND_LIMIT || current.body.trim() === current.source.body))) return;
    const command = current.intent ?? new CreationIntent<{ message: MessageRevision }>(`/api/messages/${current.source.id}`, { expectedRevision: current.source.revision, body: current.body.trim() });
    saveOwnsFocus.current = Boolean(editRegion.current?.contains(document.activeElement));
    recovery.update({ intent: command, pending: true, error: '' });
    try {
      await command.execute(async <T,>(path: string, options: { method: string; body: unknown; idempotencyKey: string }): Promise<T> => {
        const result = await api<{ message: unknown }>(path, { ...options, method: 'PUT' });
        const recorded = MessageRevisionSchema.parse(result.message);
        if (recorded.id !== current.source.id || recorded.channelId !== current.source.channelId || recorded.threadId !== current.source.threadId || recorded.author.id !== current.source.author.id || recorded.author.kind !== current.source.author.kind || recorded.revision !== current.source.revision + 1 || recorded.body !== (command.body as { body: string }).body || Object.entries(current.source.scope).some(([key, value]) => recorded.scope[key as keyof typeof recorded.scope] !== value)) throw new Error('The saved revision could not be confirmed for this exact message edit. Retry the same save to resolve it.');
        return { ...result, message: recorded } as T;
      });
      recovery.update({});
      if (!mounted.current) return;
      await refresh();
      if (!mounted.current) return;
      restoreTrigger.current = Boolean(editRegion.current?.contains(document.activeElement)) || (saveOwnsFocus.current && document.activeElement === document.body);
      recovery.update({ editing: false, intent: null, error: '' });
      releaseCreationRecovery(recoveryKey, recovery);
      onNotice('Message revision saved. Existing work keeps its original requirements.');
    } catch (cause) {
      recovery.update({ error: command.saved ? `Your message revision is saved. The conversation could not refresh: ${errorMessage(cause)}` : errorMessage(cause), ...(!command.saved && !command.uncertain ? { intent: null } : {}) });
    } finally { recovery.update({ pending: false }); }
  }
  return <>
    <div className="message-meta"><strong>{author.name}</strong>{author.kind === 'agent' ? <span className="agent-label">Agent</span> : showKind ? <span className="identity-kind">{author.kind === 'human' ? 'Human' : 'Service'}</span> : null}<time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>{clockTime(message.createdAt)}</time>{message.revision > 1 ? <span className="edited-label">edited · v{message.revision}</span> : null}{mayEdit && !editing ? <button ref={editButton} className="icon-button edit-message-button" aria-label={`Edit message by ${author.name}`} onClick={openEditor}><Pencil size={12} /></button> : null}</div>
    {editing && mayEdit ? <div ref={editRegion} className="message-edit"><label className="sr-only" htmlFor={inputId}>Message text</label><textarea ref={editInput} id={inputId} value={body} onChange={(event) => { if (!locked) recovery.update({ body: event.target.value }); }} rows={3} maxLength={MESSAGE_COMMAND_LIMIT} readOnly={locked} disabled={pending} />{saved ? <p className="field-help" role="status">Revision {saved.revision} is saved. Refreshing will not save another revision.</p> : intent?.uncertain ? <p className="field-help" role="status">This edit is not confirmed. Retry save checks the same submitted text and original revision.</p> : message.revision !== edit.source.revision ? <p className="field-help">A newer message revision is available. This draft still uses v{edit.source.revision}; cancel and reopen to review the current text.</p> : null}<div className="form-actions"><button className="button secondary small" disabled={pending} onClick={closeEditor}>{intent?.uncertain || saved ? 'Close editor' : 'Cancel'}</button><button className="button primary small" disabled={pending || !mayEdit || (!intent && (!body.trim() || body.trim().length > MESSAGE_COMMAND_LIMIT || body.trim() === edit.source.body))} onClick={() => { void save(); }}>{pending ? saved ? 'Refreshing…' : 'Saving…' : saved ? 'Retry refresh' : intent?.uncertain ? 'Retry save' : 'Save revision'}</button></div>{error ? <ErrorNotice message={error} /> : null}</div> : <><p className="message-text">{message.body}</p>{!readOnly && (intent?.uncertain || saved) ? <p className="field-help">{saved ? 'A revision is saved. Reopen the editor to refresh this view.' : 'An edit is awaiting confirmation. Reopen the editor to retry the same save.'}</p> : null}</>}
  </>;
}

// Actor-bound drafts survive view navigation in memory. Callers without an actor
// retain the existing ephemeral behavior (for example isolated render fixtures).
interface ComposerProps { channel: Channel; members: Actor[]; actorId?: string; threadId?: string; onSent: () => Promise<void>; compact?: boolean; onDirtyChange?: (dirty: boolean) => void }
export function Composer(props: ComposerProps) {
  if (props.channel.archivedAt) return <p className="field-help" role="status">This channel is archived. Its history is read-only. An engagement admin can restore it in Channels.</p>;
  return <WritableComposer {...props} />;
}
function WritableComposer({ channel, members, actorId, threadId, onSent, compact = false, onDirtyChange }: ComposerProps) {
  const inputId = useId();
  const menuId = useId();
  const hintId = useId();
  const mounted = useRef(false);
  const [localDrafts] = useState(() => createConversationDraftStore());
  const store = actorId ? conversationDrafts : localDrafts;
  const draftKey = conversationDraftKey({ actorId: actorId ?? inputId, engagementId: channel.scope.engagementId, channelId: channel.id, ...(threadId ? { threadId } : {}) });
  const currentKey = useRef(draftKey); currentKey.current = draftKey;
  const draft = useSyncExternalStore(store.subscribe, () => store.read(draftKey), () => store.read(draftKey));
  const { body, mentions, pending, unconfirmed } = draft;
  const [showMentions, setShowMentions] = useState(false);
  const [menuPosition, setMenuPosition] = useState<CSSProperties>({});
  const [error, setError] = useState('');
  const textarea = useRef<HTMLTextAreaElement>(null);
  const mentionButton = useRef<HTMLButtonElement>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const mentionMenu = useRef<HTMLDivElement>(null);
  const memberButtons = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setError(''); setShowMentions(false); }, [draftKey]);
  useEffect(() => { onDirtyChange?.(Boolean(body)); }, [body, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!body) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [Boolean(body)]);
  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    const resize = () => {
      element.style.height = '0px';
      element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
      element.style.overflowY = element.scrollHeight > 200 ? 'auto' : 'hidden';
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth !== width) { width = element.clientWidth; resize(); }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [body]);
  useLayoutEffect(() => {
    if (!showMentions) return;
    const position = () => {
      const rect = mentionButton.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(300, window.innerWidth - 24);
      const above = rect.top - 16;
      const below = window.innerHeight - rect.bottom - 16;
      setMenuPosition({ position: 'fixed', width, left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        ...(above >= below ? { bottom: window.innerHeight - rect.top + 8, top: 'auto' } : { top: rect.bottom + 8, bottom: 'auto' }),
        maxHeight: Math.max(80, Math.min(320, Math.max(above, below))), overflowY: 'auto' });
    };
    position(); memberButtons.current[0]?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !mentionMenu.current?.contains(event.target) && !mentionButton.current?.contains(event.target)) setShowMentions(false);
    };
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', dismiss);
    return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); document.removeEventListener('pointerdown', dismiss); };
  }, [showMentions]);
  function mentionKeys(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = memberButtons.current.filter((button): button is HTMLButtonElement => Boolean(button));
    const active = buttons.findIndex((button) => button === document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setShowMentions(false); mentionButton.current?.focus(); }
    else if (event.key === 'Tab') { event.preventDefault(); setShowMentions(false); (event.shiftKey ? mentionButton.current : sendButton.current?.disabled ? textarea.current : sendButton.current)?.focus(); }
    else if (buttons.length && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (active + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[index]?.focus();
    }
  }
  function addMention(member: Actor) {
    const prefix = `${body}${body && !body.endsWith(' ') ? ' ' : ''}`;
    const next = `${prefix}@${member.name} `;
    if (next.length > MESSAGE_COMMAND_LIMIT) { setError('There is not enough room for that mention. Shorten your message first.'); setShowMentions(false); textarea.current?.focus(); return; }
    store.write(draftKey, { body: next, mentions: [...new Set([...mentions, member.id])] });
    setShowMentions(false); textarea.current?.focus();
  }
  async function send() {
    if (!body.trim() || body.trim().length > MESSAGE_COMMAND_LIMIT) return;
    const operation = store.beginSend(draftKey, { body: body.trim(), mentions: mentions.filter((id) => body.includes(`@${members.find((member) => member.id === id)?.name}`)), ...(threadId ? { threadId } : {}) });
    if (!operation) return;
    setError(''); setShowMentions(false);
    const isCurrent = () => mounted.current && currentKey.current === draftKey;
    let sent = false;
    try {
      await api(`/api/channels/${channel.id}/messages`, { method: 'POST', body: operation.command.payload, idempotencyKey: operation.command.idempotencyKey });
      sent = true;
      if (!operation.isCurrent()) return;
      if (!isCurrent()) { operation.finish('sent'); return; }
      await onSent();
      if (operation.finish('sent') && isCurrent()) { textarea.current?.focus(); textarea.current?.scrollIntoView({ block: 'nearest' }); }
    } catch (cause) {
      const outcome = sent ? 'sent' : conversationSendFailure({ wasUnconfirmed: operation.draft.unconfirmed, ...(cause instanceof ApiError ? { status: cause.status, code: cause.code } : {}) });
      if (operation.finish(outcome) && isCurrent()) setError(sent ? `Message sent, but the conversation could not refresh. ${errorMessage(cause)}` : outcome === 'unconfirmed' && !(cause instanceof ApiError) ? '' : errorMessage(cause));
    }
  }
  return <form className={`composer ${compact ? 'composer-compact' : ''}`} onSubmit={(event) => { event.preventDefault(); void send(); }}>
    <label className="sr-only" htmlFor={inputId}>{threadId ? 'Write a reply' : `Message ${channel.name}`}</label><textarea ref={textarea} id={inputId} value={body} onChange={(event) => store.write(draftKey, { body: event.target.value, mentions })} onKeyDown={(event) => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return; if (event.key === 'Escape' && showMentions) { event.preventDefault(); event.stopPropagation(); setShowMentions(false); } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); } }} aria-describedby={hintId} placeholder={threadId ? 'Add to the thread…' : `Message #${channel.name.replace(/^#/, '')}…`} rows={1} maxLength={MESSAGE_COMMAND_LIMIT} disabled={pending} readOnly={unconfirmed} />
    <div className="composer-tools"><div className="mention-tool"><button ref={mentionButton} type="button" className="icon-button" aria-label="Mention a person or agent" aria-haspopup="menu" aria-controls={showMentions ? menuId : undefined} aria-expanded={showMentions} disabled={pending || unconfirmed} onClick={() => setShowMentions(!showMentions)} onKeyDown={(event) => { if (event.key === 'ArrowDown') { event.preventDefault(); setShowMentions(true); } }}><AtSign size={17} /></button><span className="composer-hint" id={hintId}>Agents reply only when enabled for this channel.</span></div><button ref={sendButton} type="submit" className="send-button" disabled={!body.trim() || body.trim().length > MESSAGE_COMMAND_LIMIT || pending} aria-label={pending ? 'Sending message' : 'Send message'}>{pending ? <span className="sending-dot" /> : <ArrowUp size={18} />}</button></div>{unconfirmed ? <p className="composer-delivery-status" role="status">Delivery isn’t confirmed. Send again to retry this same message safely.</p> : null}{error ? <ErrorNotice message={error} /> : null}
    {showMentions && typeof document !== 'undefined' ? createPortal(<div ref={mentionMenu} id={menuId} className="mention-menu" role="menu" aria-label="Channel members" style={menuPosition} onKeyDown={mentionKeys}><div className="mention-menu-title" role="presentation">Mention a channel member</div>{members.map((member, index) => <button ref={(element) => { memberButtons.current[index] = element; }} role="menuitem" tabIndex={-1} type="button" key={member.id} onClick={() => addMention(member)}><Avatar actor={member} small /><span>{member.name}</span>{member.kind === 'agent' ? <span className="agent-label">Agent</span> : null}</button>)}</div>, document.body) : null}
  </form>;
}
