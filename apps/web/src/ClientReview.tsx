import { useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { LogOut } from 'lucide-react';
import type { Actor, MessageRevision } from '@coform/contracts';
import { api, errorMessage, type EngagementData, type MessageData, type Session } from './api';
import { Avatar, dateTime, ErrorNotice, Loading, Logo } from './components';
import { createWorkspaceUpdates, snapshotWatermark, type WorkspaceConnection } from './workspace-updates';
import './client-review.css';

type ClientSpace = Session['workspaces'][number]['clientSpaces'][number];
/** Guest routing happens before team queries or private-session controls mount. */
export function ClientReviewBoundary({ session, onSessionEnded, children }: { session: Session; onSessionEnded: () => Promise<void>; children: ReactNode }) {
  const search = useSearch({ from: '/' });
  const spaces = session.workspaces.flatMap(workspace => workspace.clientSpaces);
  const selected = spaces.find(space => space.engagementId === search.engagement) ?? spaces[0];
  const permission = session.memberships?.find(member => member.scope.engagementId === selected?.engagementId && !member.revokedAt);
  return selected && permission?.role === 'guest' ? <ClientReviewWorkspace key={selected.engagementId} session={session} spaces={spaces} selected={selected} onSessionEnded={onSessionEnded} /> : children;
}

function ClientMessage({ message, members }: { message: MessageRevision; members: Actor[] }) {
  const author = members.find(member => member.id === message.author.id) ?? { ...message.author, name: 'Former participant', role: '', availability: 'offline' as const };
  return <div className="client-message"><Avatar actor={author} small /><div><div className="client-message-meta"><strong>{author.name}</strong><time dateTime={message.createdAt}>{dateTime(message.createdAt)}</time>{message.editedAt ? <span>Edited</span> : null}</div><p>{message.body}</p></div></div>;
}

export function ClientReviewWorkspace({ session, spaces, selected, onSessionEnded }: { session: Session; spaces: ClientSpace[]; selected: ClientSpace; onSessionEnded: () => Promise<void> }) {
  const search = useSearch({ from: '/' }); const navigate = useNavigate(); const queryClient = useQueryClient();
  const [connection, setConnection] = useState<WorkspaceConnection>('connecting'); const [error, setError] = useState(''); const [signingOut, setSigningOut] = useState(false);
  const engagement = useQuery({ queryKey: ['engagement', selected.engagementId], queryFn: async ({ signal }) => { const result = await api<EngagementData>(`/api/engagements/${encodeURIComponent(selected.engagementId)}`, { signal }); snapshotWatermark(result, selected.engagementId); return result; } });
  const data = engagement.error ? undefined : engagement.data;
  const channels = data?.channels.filter(channel => channel.visibility === 'client') ?? [];
  const channel = channels.find(item => item.id === search.channel) ?? channels[0];
  const messages = useQuery({ queryKey: ['messages', channel?.id ?? ''], queryFn: ({ signal }) => api<MessageData>(`/api/channels/${encodeURIComponent(channel!.id)}/messages`, { signal }), enabled: Boolean(channel && data) });
  useEffect(() => { const controller = createWorkspaceUpdates({ queryClient, engagementId: selected.engagementId, openStream: url => new EventSource(url), onConnection: setConnection }); return () => controller.dispose(); }, [queryClient, selected.engagementId]);
  const readableMessages = !messages.error && data ? messages.data?.messages ?? [] : [];
  async function signOut() { setSigningOut(true); setError(''); try { await api('/api/auth/session', { method: 'DELETE' }); await onSessionEnded(); } catch (cause) { setError(errorMessage(cause)); } finally { setSigningOut(false); } }
  return <div className="client-review-workspace">
    <header className="client-review-header"><Logo /><div className="client-review-account"><Avatar actor={session.actor} small /><span>{session.actor.name}</span><button type="button" className="button secondary" disabled={signingOut} onClick={() => { void signOut(); }}><LogOut size={16} aria-hidden="true" />Sign out</button></div></header>
    <div className="client-review-layout"><aside className="client-review-navigation" aria-label="Client review navigation"><p className="client-review-eyebrow">Client review</p><label>Project<select value={selected.engagementId} onChange={event => { void navigate({ to: '/', search: { engagement: event.target.value, channel: '', view: 'overview' }, hash: '' }); }}>{spaces.map(space => <option key={`${space.id}:${space.engagementId}`} value={space.engagementId}>{space.engagementName ? `${space.engagementName} · ${space.name}` : space.name}</option>)}</select></label>
      <nav aria-label="Client channels">{channels.map(room => <a key={room.id} href={`/?${new URLSearchParams({ engagement: selected.engagementId, channel: room.id, view: 'conversation' })}`} aria-current={room.id === channel?.id ? 'page' : undefined} onClick={event => { if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return; event.preventDefault(); void navigate({ to: '/', search: { engagement: selected.engagementId, channel: room.id, view: 'conversation' }, hash: '' }); }}>#{room.name}{room.archivedAt ? ' · Archived' : ''}</a>)}</nav>
    </aside><main className="client-review-content"><p className="client-review-eyebrow">{selected.engagementName ? `${selected.name} · ${selected.engagementName}` : selected.name}</p><h1 id="workspace-heading" tabIndex={-1}>{channel ? `#${channel.name}` : 'Shared client updates'}</h1>
      <p className="client-review-description">Read the updates your team has shared in these client channels. This view is read-only; formal deliverable decisions are not available here.</p>
      <p className="client-review-connection" role="status">{connection === 'live' ? 'Live updates' : connection === 'reconnecting' ? 'Reconnecting to shared updates…' : 'Connecting to shared updates…'}</p>
      {error ? <ErrorNotice message={error} /> : null}
      {engagement.isPending ? <Loading text="Loading client access…" /> : engagement.error ? <div><ErrorNotice message={`Client access could not be confirmed. ${errorMessage(engagement.error)}`} retry={() => { void engagement.refetch(); }} /><button type="button" className="button secondary" onClick={() => { void onSessionEnded(); }}>Refresh my access</button></div> : !channel ? <p>No client channels are currently shared with you. Ask your engagement contact to check your access.</p> : <section aria-label={`Shared updates in ${channel.name}`}>
        {channel.description ? <p className="client-channel-description">{channel.description}</p> : null}
        {messages.isPending ? <Loading text="Loading shared updates…" /> : messages.error ? <ErrorNotice message={`Shared updates could not be refreshed. ${errorMessage(messages.error)}`} retry={() => { void messages.refetch(); }} /> : !readableMessages.length ? <p>Your team has not posted any updates in this channel yet.</p> : readableMessages.filter(message => message.id === message.threadId).map(root => {
          const replies = readableMessages.filter(message => message.threadId === root.id && message.id !== root.id);
          return <article className="client-thread" key={root.id}><ClientMessage message={root} members={data!.members} />{replies.length ? <details><summary>{replies.length} {replies.length === 1 ? 'reply' : 'replies'}</summary><div className="client-thread-replies">{replies.map(reply => <ClientMessage key={reply.id} message={reply} members={data!.members} />)}</div></details> : null}</article>;
        })}
      </section>}
    </main></div>
  </div>;
}
