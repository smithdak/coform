import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, History, LockKeyhole, MessageSquare, X } from 'lucide-react';
import { MessageRevisionSchema, type Actor, type MessageRevision, type WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData, type MessageData } from './api';
import { Avatar, ErrorNotice, Loading } from './components';
import { Composer, MessageBody } from './conversation-components';
import { discussionThread, pinnedMessageRevision, type DiscussionBinding } from './document-discussion';

export function DocumentDiscussion({ binding, data, actor, onClose, onSelectWork, onNotice, onDirtyChange }: { binding: DiscussionBinding; data: EngagementData; actor: Actor; onClose: () => void; onSelectWork: (work: WorkItem) => void; onNotice: (message: string) => void; onDirtyChange: (dirty: boolean) => void }) {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [showSource, setShowSource] = useState(false);
  const { channel, origin, document, work } = binding;
  const messages = useQuery({
    queryKey: ['messages', channel.id], refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      const result = await api<MessageData>(`/api/channels/${channel.id}/messages`, { signal });
      return { messages: MessageRevisionSchema.array().parse(result.messages) };
    },
  });
  const revisions = useQuery({
    queryKey: ['message-revisions', origin.messageId], enabled: showSource, refetchOnMount: 'always',
    queryFn: ({ signal }) => api<{ revisions: unknown }>(`/api/messages/${origin.messageId}/revisions`, { signal }),
  });
  const thread = messages.data ? discussionThread(binding, messages.data.messages) : undefined;
  let pinned: MessageRevision | undefined;
  let revisionError = '';
  if (showSource && revisions.data && !revisions.isFetching && !revisions.error) {
    try { pinned = pinnedMessageRevision(binding, revisions.data.revisions); }
    catch { revisionError = 'The source revision could not be verified.'; }
  }
  const failed = messages.error ?? (showSource ? revisions.error : undefined);
  const unavailable = Boolean(failed || revisionError);
  const members = data.members.filter((member) => channel.memberIds.includes(member.id));
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['messages', channel.id] }, { throwOnError: true }),
      queryClient.invalidateQueries({ queryKey: ['message-revisions', origin.messageId] }, { throwOnError: true }),
      queryClient.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }, { throwOnError: true }),
    ]);
  };
  useEffect(() => { heading.current?.focus(); heading.current?.scrollIntoView({ block: 'nearest' }); }, []);
  useEffect(() => { if (unavailable) onDirtyChange(false); }, [unavailable, onDirtyChange]);

  return <section className="document-discussion" data-testid="document-discussion" id={`document-discussion-${document.id}`}>
    <header className="discussion-heading"><div><span className="eyebrow">WITH THIS DRAFT</span><h2 tabIndex={-1} ref={heading}><MessageSquare size={17} />Discussion</h2></div><button type="button" className="icon-button" aria-label="Close discussion" onClick={onClose}><X size={17} /></button></header>
    {unavailable ? <div className="discussion-unavailable"><p>The linked discussion is not available.</p><ErrorNotice message={revisionError || errorMessage(failed)} /><button className="button secondary small" onClick={() => { void refresh(); }}>Refresh discussion</button></div> : !messages.isFetchedAfterMount || messages.isPending ? <Loading text="Checking discussion access…" /> : !thread ? <div className="discussion-unavailable"><p>The originating thread is not available.</p><button className="button secondary small" onClick={() => { void refresh(); }}>Refresh discussion</button></div> : <>
      <div className="discussion-context"><span className="room-visibility"><LockKeyhole size={12} />{channel.visibility === 'client' ? 'Client room' : 'Internal'} · #{channel.name.replace(/^#/, '')}</span><button className="text-button" onClick={() => onSelectWork(work)}>{work.title}<ArrowUpRight size={13} /></button><p>Work source: message v{origin.messageRevision}</p>{thread.origin.revision !== origin.messageRevision ? <p className="discussion-source-changed">The source message has changed. This work still uses v{origin.messageRevision}.</p> : null}<button type="button" className="text-button" aria-expanded={showSource} aria-controls={`discussion-revision-${document.id}`} onClick={() => { setShowSource(!showSource); if (!showSource) void revisions.refetch(); }}><History size={13} />{showSource ? 'Hide source revision' : 'View source revision'}</button></div>
      <div className="discussion-scroll">
        {showSource ? <div id={`discussion-revision-${document.id}`} className="discussion-pinned-source" data-testid="discussion-source-revision">{revisions.isPending || revisions.isFetching ? <Loading text="Checking source revision access…" /> : pinned ? <PinnedDiscussionSource message={pinned} revision={origin.messageRevision} /> : <p>The exact source revision is not available. The permitted current thread is shown below.</p>}</div> : null}
        <div className="discussion-thread" aria-label="Originating thread">{thread.messages.map((message) => {
          const author = members.find((member) => member.id === message.author.id) ?? { ...message.author, name: 'Former member', role: '', availability: 'offline' as const };
          return <article className={`discussion-message ${message.id === origin.messageId ? 'discussion-origin-message' : ''}`} data-testid={message.id === origin.messageId ? 'discussion-origin-message' : undefined} key={message.id}>
            {message.id === origin.messageId ? <span className="discussion-origin-label">WORK ORIGIN · v{origin.messageRevision}</span> : null}<div className="discussion-message-body"><Avatar actor={author} small /><div><MessageBody message={message} author={author} actor={actor} refresh={refresh} onNotice={onNotice} showKind readOnly={Boolean(channel.archivedAt)} /></div></div>
          </article>;
        })}</div>
      </div>
      <div className="discussion-composer">{actor.kind === 'human' && members.some((member) => member.id === actor.id) ? <Composer actorId={actor.id} key={`${document.id}:${work.id}:${channel.id}:${origin.threadId}`} channel={channel} members={members} threadId={origin.threadId} onSent={refresh} compact onDirtyChange={onDirtyChange} /> : <p className="field-help">Replies require a human session with access to this channel.</p>}{!channel.archivedAt ? <p className="field-help">Replies stay in this thread. Mentions do not start agent execution. Ctrl / ⌘ + Enter to send.</p> : null}</div>
    </>}
  </section>;
}

export function PinnedDiscussionSource({ message, revision }: { message: MessageRevision; revision: number }) {
  return <><strong>Source message v{revision}</strong><p className="message-text">{message.body}</p><span className="field-help">The immutable message revision used to create this work.</span></>;
}
