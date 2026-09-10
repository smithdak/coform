import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Check, ChevronDown, CornerDownRight, Hash, LockKeyhole, MessageSquare, Plus, X } from 'lucide-react';
import type { Actor, Channel, MessageRevision, WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData, type MessageData } from './api';
import { Avatar, EmptyState, ErrorNotice, Loading, StatusBadge } from './components';
import { Composer, MessageBody } from './conversation-components';

interface ConversationProps {
  channel: Channel;
  data: EngagementData;
  actor: Actor;
  onCreateWork: (message: MessageRevision) => void;
  onSelectWork: (work: WorkItem) => void;
  onNotice: (message: string) => void;
}

export function Conversation({ channel, data, actor, onCreateWork, onSelectWork, onNotice }: ConversationProps) {
  const queryClient = useQueryClient();
  const messages = useQuery({ queryKey: ['messages', channel.id], queryFn: ({ signal }) => api<MessageData>(`/api/channels/${channel.id}/messages`, { signal }) });
  const [openThread, setOpenThread] = useState<string | null>(null);
  const rootMessages = messages.data?.messages.filter((message) => message.id === message.threadId) ?? [];
  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ['messages', channel.id] }); };
  const channelMembers = data.members.filter((member) => channel.memberIds.includes(member.id));

  return <div className="conversation">
    <div className="surface-header"><div className="surface-title"><Hash size={19} /><h2>{channel.name.replace(/^#/, '')}</h2><span className="surface-description">{channel.description}</span></div><span className="room-visibility"><LockKeyhole size={12} />{channel.visibility === 'client' ? 'Client room' : 'Internal'}</span></div>
    <div className="conversation-scroll">
      <div className="channel-welcome"><span className="channel-welcome-icon"><Hash size={27} strokeWidth={1.5} /></span><div><h2>Ideas become work here.</h2><p>Share a thought, bring someone in, move things forward.<br />This is your team’s <strong>#{channel.name.replace(/^#/, '')}</strong> room.</p></div></div>
      <div className="conversation-divider"><span>THE CONVERSATION</span><span>{channelMembers.length} participants</span></div>
      {messages.isPending ? <Loading text="Loading the conversation…" /> : messages.error ? <ErrorNotice message={errorMessage(messages.error)} retry={() => { void messages.refetch(); }} /> : rootMessages.length === 0 ? <EmptyState icon={<MessageSquare size={24} />} title="Start something together" description="Share an update or a question. Your message will be saved for everyone in this channel." /> : <div className="message-list">{rootMessages.map((message) => {
        const author = data.members.find((member) => member.id === message.author.id) ?? { ...message.author, name: 'Former member', role: '', availability: 'offline' as const };
        const replies = messages.data?.messages.filter((reply) => reply.threadId === message.id && reply.id !== message.id) ?? [];
        const linkedWork = data.workItems.filter((work) => work.origin?.messageId === message.id);
        return <article className="message" key={message.id}><Avatar actor={author} /><div className="message-content"><MessageBody message={message} author={author} actor={actor} refresh={refresh} onNotice={onNotice} /><div className="message-linked-work">{linkedWork.map((work) => <button key={work.id} className="linked-work-card" onClick={() => onSelectWork(work)}><span className="linked-work-icon"><Check size={15} /></span><span><span className="eyebrow">LINKED WORK</span><strong>{work.title}</strong></span><StatusBadge status={work.status} /><ArrowUpRight size={15} /></button>)}</div><div className="message-actions"><button type="button" onClick={() => setOpenThread(openThread === message.id ? null : message.id)}><MessageSquare size={13} />{replies.length ? `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}` : 'Reply'}{openThread === message.id ? <ChevronDown size={12} /> : null}</button><button type="button" onClick={() => onCreateWork(message)}><Plus size={13} />Create work</button></div>{openThread === message.id ? <div className="thread"><div className="thread-heading"><CornerDownRight size={14} /><span>Thread</span><button className="icon-button" aria-label="Close thread" onClick={() => setOpenThread(null)}><X size={13} /></button></div>{replies.map((reply) => { const replyAuthor = data.members.find((member) => member.id === reply.author.id) ?? { ...reply.author, name: 'Former member', role: '', availability: 'offline' as const }; return <div className="thread-message" key={reply.id}><Avatar actor={replyAuthor} small /><div><MessageBody message={reply} author={replyAuthor} actor={actor} refresh={refresh} onNotice={onNotice} /></div></div>; })}<Composer channel={channel} members={channelMembers} threadId={message.id} onSent={refresh} compact /></div> : null}</div></article>;
      })}</div>}
    </div>
    <div className="composer-container"><Composer channel={channel} members={channelMembers} onSent={refresh} /><div className="composer-footnote"><span><LockKeyhole size={10} /> Only members of this room can read this conversation</span><span>⌘ / Ctrl + Enter to send</span></div></div>
  </div>;
}
