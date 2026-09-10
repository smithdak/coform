import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUp, AtSign, Pencil } from 'lucide-react';
import type { Actor, Channel, MessageRevision } from '@coform/contracts';
import { api, errorMessage } from './api';
import { Avatar, clockTime, ErrorNotice } from './components';
import { MESSAGE_COMMAND_LIMIT } from './document-discussion';

export function MessageBody({ message, author, actor, refresh, onNotice, showKind = false }: { message: MessageRevision; author: Actor; actor: Actor; refresh: () => Promise<void>; onNotice: (message: string) => void; showKind?: boolean }) {
  const inputId = useId();
  const mounted = useRef(false);
  const sending = useRef(false);
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(message.body);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function save() {
    if (sending.current || !body.trim() || body.trim().length > MESSAGE_COMMAND_LIMIT) return;
    sending.current = true; setPending(true); setError('');
    try {
      await api(`/api/messages/${message.id}`, { method: 'PUT', body: { expectedRevision: message.revision, body: body.trim() } });
      if (!mounted.current) return;
      await refresh();
      if (!mounted.current) return;
      setEditing(false); onNotice('Message revision saved. Existing work keeps its original requirements.');
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { sending.current = false; if (mounted.current) setPending(false); }
  }
  return <>
    <div className="message-meta"><strong>{author.name}</strong>{author.kind === 'agent' ? <span className="agent-label">Agent</span> : showKind ? <span className="identity-kind">{author.kind === 'human' ? 'Human' : 'Service'}</span> : null}<time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>{clockTime(message.createdAt)}</time>{message.revision > 1 ? <span className="edited-label">edited · v{message.revision}</span> : null}{message.author.id === actor.id && !editing ? <button className="icon-button edit-message-button" aria-label={`Edit message by ${author.name}`} onClick={() => { setBody(message.body); setEditing(true); }}><Pencil size={12} /></button> : null}</div>
    {editing ? <div className="message-edit"><label className="sr-only" htmlFor={inputId}>Message text</label><textarea id={inputId} value={body} onChange={(event) => setBody(event.target.value)} rows={3} maxLength={MESSAGE_COMMAND_LIMIT} disabled={pending} /><div className="form-actions"><button className="button secondary small" disabled={pending} onClick={() => setEditing(false)}>Cancel</button><button className="button primary small" disabled={pending || !body.trim() || body.trim().length > MESSAGE_COMMAND_LIMIT} onClick={() => { void save(); }}>{pending ? 'Saving…' : 'Save revision'}</button></div>{error ? <ErrorNotice message={error} /> : null}</div> : <p className="message-text">{message.body}</p>}
  </>;
}

// Callers key the composer by its complete conversation binding. Pending responses
// may refresh only that mounted binding; they cannot clear a different reply draft.
export function Composer({ channel, members, threadId, onSent, compact = false, onDirtyChange }: { channel: Channel; members: Actor[]; threadId?: string; onSent: () => Promise<void>; compact?: boolean; onDirtyChange?: (dirty: boolean) => void }) {
  const inputId = useId();
  const mounted = useRef(false);
  const sending = useRef(false);
  const [body, setBody] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [showMentions, setShowMentions] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(Boolean(body)); }, [body, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!body) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [Boolean(body)]);
  async function send() {
    if (!body.trim() || body.trim().length > MESSAGE_COMMAND_LIMIT || sending.current) return;
    sending.current = true; setPending(true); setError('');
    try {
      await api(`/api/channels/${channel.id}/messages`, { method: 'POST', body: { body: body.trim(), mentions: mentions.filter((id) => body.includes(`@${members.find((member) => member.id === id)?.name}`)), ...(threadId ? { threadId } : {}) } });
      if (!mounted.current) return;
      await onSent();
      if (!mounted.current) return;
      setBody(''); setMentions([]); setShowMentions(false); textarea.current?.focus();
    } catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { sending.current = false; if (mounted.current) setPending(false); }
  }
  return <form className={`composer ${compact ? 'composer-compact' : ''}`} onSubmit={(event) => { event.preventDefault(); void send(); }}>
    <label className="sr-only" htmlFor={inputId}>{threadId ? 'Write a reply' : `Message ${channel.name}`}</label><textarea ref={textarea} id={inputId} value={body} onChange={(event) => setBody(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); } }} placeholder={threadId ? 'Add to the thread…' : `Message #${channel.name.replace(/^#/, '')}…`} rows={compact ? 2 : 3} maxLength={MESSAGE_COMMAND_LIMIT} disabled={pending} />
    <div className="composer-tools"><div className="mention-tool"><button type="button" className="icon-button" aria-label="Mention a person or agent" aria-expanded={showMentions} disabled={pending} onClick={() => setShowMentions(!showMentions)}><AtSign size={17} /></button>{showMentions ? <div className="mention-menu"><div className="eyebrow">BRING SOMEONE IN</div>{members.map((member) => <button type="button" key={member.id} onClick={() => { setBody((current) => `${current}${current && !current.endsWith(' ') ? ' ' : ''}@${member.name} `.slice(0, MESSAGE_COMMAND_LIMIT)); setMentions((current) => [...new Set([...current, member.id])]); setShowMentions(false); textarea.current?.focus(); }}><Avatar actor={member} small /><span>{member.name}</span>{member.kind === 'agent' ? <span className="agent-label">Agent</span> : null}</button>)}</div> : null}<span className="composer-hint">People and agents, in one conversation.</span></div><button type="submit" className="send-button" disabled={!body.trim() || body.trim().length > MESSAGE_COMMAND_LIMIT || pending} aria-label={pending ? 'Sending message' : 'Send message'}>{pending ? <span className="sending-dot" /> : <ArrowUp size={18} />}</button></div>{error ? <ErrorNotice message={error} /> : null}
  </form>;
}
