import { Fragment, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { ArrowDown, ArrowUpRight, Check, ChevronDown, CornerDownRight, LockKeyhole, MessageSquare, Plus, X } from 'lucide-react';
import type { Actor, Channel, MessageRevision, WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData, type MessageData } from './api';
import { Avatar, EmptyState, ErrorNotice, Loading, StatusBadge } from './components';
import { Composer, MessageBody } from './conversation-components';
import { SharedReplyStatus } from './Participation';

interface ConversationProps {
  channel: Channel;
  data: EngagementData;
  actor: Actor;
  onCreateWork: (message: MessageRevision) => void;
  onSelectWork: (work: WorkItem) => void;
  onNotice: (message: string) => void;
}

function localDay(value: string) { return new Date(value).toDateString(); }
function dayLabel(value: string) {
  const date = new Date(value);
  if (date.toDateString() === new Date().toDateString()) return 'Today';
  return date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}

export function Conversation({ channel, data, actor, onCreateWork, onSelectWork, onNotice }: ConversationProps) {
  const queryClient = useQueryClient();
  const messages = useQuery({ queryKey: ['messages', channel.id], queryFn: ({ signal }) => api<MessageData>(`/api/channels/${channel.id}/messages`, { signal }) });
  const location = useLocation();
  const navigate = useNavigate();
  const openThread = new URLSearchParams(location.hash).get('thread');
  const focusedThread = useRef<string | null>(null);
  const setOpenThread = (id: string | null) => {
    if (id) followLatest.current = false;
    const hash = new URLSearchParams(location.hash);
    if (id) hash.set('thread', id); else hash.delete('thread');
    void navigate({ to: '/', search: { engagement: data.engagement.id, channel: channel.id, view: 'conversation' }, hash: hash.toString() });
  };
  const [showJump, setShowJump] = useState(false);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const scrollContent = useRef<HTMLDivElement>(null);
  const previousLayout = useRef<{ width: number; height: number; contentHeight: number } | null>(null);
  const followLatest = useRef(true);
  const initialized = useRef(false);
  const previousLatest = useRef<string | undefined>(undefined);
  const rootMessages = messages.data?.messages.filter((message) => message.id === message.threadId) ?? [];
  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ['messages', channel.id] }, { throwOnError: true }); };
  const channelMembers = data.members.filter((member) => channel.memberIds.includes(member.id));
  const synchronizeLayout = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    // Keep the pre-resize reading intent: geometry changes are not user scrolls.
    // Observe both the viewport and its content (wrapping, open threads, fonts).
    if (followLatest.current) element.scrollTop = element.scrollHeight;
    const nearLatest = element.scrollHeight - element.clientHeight - element.scrollTop < 96;
    setShowJump(!nearLatest);
    if (nearLatest) setHasNewMessages(false);
    previousLayout.current = { width: element.clientWidth, height: element.clientHeight, contentHeight: element.scrollHeight };
  }, []);
  const jumpToLatest = useCallback(() => {
    followLatest.current = true;
    synchronizeLayout();
  }, [synchronizeLayout]);
  useLayoutEffect(() => {
    const element = scroll.current; const content = scrollContent.current;
    if (!element || !content) return;
    synchronizeLayout();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(synchronizeLayout);
    observer.observe(element); observer.observe(content);
    return () => observer.disconnect();
  }, [synchronizeLayout]);
  useLayoutEffect(() => {
    if (!messages.data || messages.error) return;
    const latest = messages.data.messages.at(-1)?.id;
    if (!initialized.current || followLatest.current) jumpToLatest();
    else if (latest !== previousLatest.current) { setShowJump(true); setHasNewMessages(true); }
    initialized.current = true; previousLatest.current = latest;
  }, [messages.data, messages.error, jumpToLatest]);
  useLayoutEffect(() => {
    if (!openThread) {
      const previous = focusedThread.current;
      focusedThread.current = null;
      if (previous) document.getElementById(`message-${previous}`)?.querySelector<HTMLButtonElement>('.message-actions > button')?.focus();
      return;
    }
    if (focusedThread.current === openThread || !rootMessages.some((message) => message.id === openThread)) return;
    followLatest.current = false;
    const frame = requestAnimationFrame(() => {
      focusedThread.current = openThread;
      document.getElementById(`message-${openThread}`)?.scrollIntoView({ block: 'start' });
      synchronizeLayout();
    });
    return () => cancelAnimationFrame(frame);
  }, [openThread, messages.data, synchronizeLayout]);
  const refreshAfterSend = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ['messages', channel.id] }, { throwOnError: true }), queryClient.invalidateQueries({ queryKey: ['participation', channel.id] })]); };
  const onSent = async () => { await refreshAfterSend(); jumpToLatest(); };

  return <div className="conversation">
    <div className="surface-header"><p className="surface-summary">{channel.description}</p><span className="room-visibility"><LockKeyhole size={12} />{channel.archivedAt ? 'Archived · read-only' : channel.visibility === 'client' ? 'Client room' : 'Internal'}</span></div>
    {openThread && messages.data && !messages.error && !rootMessages.some((message) => message.id === openThread) ? <div className="workspace-refresh-notice" role="status"><span>This thread is not available in this channel.</span><button className="text-button" onClick={() => setOpenThread(null)}>Dismiss</button></div> : null}
    <div className="conversation-scroll" ref={scroll} tabIndex={0} aria-label={`Messages in ${channel.name}`} onScroll={() => {
      const element = scroll.current;
      if (!element) return;
      const layout = previousLayout.current;
      if (layout && (layout.width !== element.clientWidth || layout.height !== element.clientHeight || layout.contentHeight !== element.scrollHeight)) {
        // A resize-triggered scroll can arrive before ResizeObserver. Do not
        // mistake that event for a reader intentionally leaving the latest end.
        synchronizeLayout(); return;
      }
      const nearLatest = element.scrollHeight - element.clientHeight - element.scrollTop < 96;
      followLatest.current = nearLatest; setShowJump(!nearLatest);
      if (nearLatest) setHasNewMessages(false);
    }}>
      <div ref={scrollContent} className="conversation-scroll-content"><SharedReplyStatus channelId={channel.id} actor={actor} members={data.members} />{messages.isPending ? <Loading text="Loading the conversation…" /> : messages.error ? <ErrorNotice message={errorMessage(messages.error)} retry={() => { void messages.refetch(); }} /> : rootMessages.length === 0 ? <EmptyState icon={<MessageSquare size={24} />} title={channel.archivedAt ? "No messages in this archived channel" : "Start the conversation"} description={channel.archivedAt ? "An engagement admin can restore the channel in Channels." : `Share an update or ask a question in #${channel.name.replace(/^#/, '')}. Channel members can reply here and turn a message into work.`} /> : <div className="message-list">{rootMessages.map((message, index) => {
        const author = data.members.find((member) => member.id === message.author.id) ?? { ...message.author, name: 'Former member', role: '', availability: 'offline' as const };
        const replies = messages.data?.messages.filter((reply) => reply.threadId === message.id && reply.id !== message.id) ?? [];
        const linkedWork = data.workItems.filter((work) => work.origin?.messageId === message.id);
        const previous = rootMessages[index - 1];
        return <Fragment key={message.id}>
          {!previous || localDay(previous.createdAt) !== localDay(message.createdAt) ? <div className="message-day-separator"><time dateTime={message.createdAt}>{dayLabel(message.createdAt)}</time></div> : null}
          <article className="message" id={`message-${message.id}`}><Avatar actor={author} /><div className="message-content"><MessageBody message={message} author={author} actor={actor} refresh={refresh} onNotice={onNotice} readOnly={Boolean(channel.archivedAt)} /><div className="message-linked-work">{linkedWork.map((work) => <button key={work.id} className="linked-work-card" onClick={() => onSelectWork(work)}><span className="linked-work-icon"><Check size={15} /></span><span><strong>{work.title}</strong></span><StatusBadge status={work.status} /><ArrowUpRight size={15} /></button>)}</div><div className="message-actions"><button type="button" onClick={() => setOpenThread(openThread === message.id ? null : message.id)}><MessageSquare size={13} />{replies.length ? `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}` : channel.archivedAt ? 'Read thread' : 'Reply'}{openThread === message.id ? <ChevronDown size={12} /> : null}</button><button type="button" onClick={() => onCreateWork(message)}><Plus size={13} />Create task</button></div>{openThread === message.id ? <div className="thread"><div className="thread-heading"><CornerDownRight size={14} /><span>Thread</span><button className="icon-button" aria-label="Close thread" onClick={() => setOpenThread(null)}><X size={13} /></button></div>{replies.map((reply) => { const replyAuthor = data.members.find((member) => member.id === reply.author.id) ?? { ...reply.author, name: 'Former member', role: '', availability: 'offline' as const }; return <div className="thread-message" key={reply.id}><Avatar actor={replyAuthor} small /><div><MessageBody message={reply} author={replyAuthor} actor={actor} refresh={refresh} onNotice={onNotice} readOnly={Boolean(channel.archivedAt)} /></div></div>; })}<Composer channel={channel} members={channelMembers} actorId={actor.id} threadId={message.id} onSent={refreshAfterSend} compact /></div> : null}</div></article>
        </Fragment>;
      })}</div>}</div>
    </div>
    {showJump && !messages.error ? <div className="conversation-jump-wrap"><button type="button" className="conversation-jump" onClick={jumpToLatest}><ArrowDown size={15} />{hasNewMessages ? 'New messages · Jump to latest' : 'Jump to latest'}</button></div> : null}
    <div className="composer-container"><Composer channel={channel} members={channelMembers} actorId={actor.id} onSent={onSent} /><div className="composer-footnote"><span><LockKeyhole size={10} /> Only members of this room can read this conversation</span>{!channel.archivedAt ? <span>⌘ / Ctrl + Enter to send</span> : null}</div></div>
  </div>;
}
