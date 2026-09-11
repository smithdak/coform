import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowRight, CircleHelp, Inbox as InboxIcon, LockKeyhole, Menu, PanelLeftOpen, Plus, Settings as SettingsIcon, X } from 'lucide-react';
import { AttentionInboxSchema, type AttentionItem, type WorkItem } from '@coform/contracts';
import { api, ApiError, errorMessage, type EngagementData, type Session } from './api';
import { Avatar, ErrorNotice, Loading, Logo, statusLabels } from './components';
import type { BoardStatusFilter } from './work-board';
import { Conversation } from './Conversation';
import { DocumentDiscussion } from './DocumentDiscussion';
import { resolveDocumentDiscussion } from './document-discussion';
import { createWorkspaceUpdates, snapshotWatermark, type WorkspaceConnection } from './workspace-updates';
import { Board, CreateWorkModal, WorkDetail } from './Work';
const DependencyPlans = lazy(async () => ({ default: (await import('./DependencyPlans')).DependencyPlans }));
const Documents = lazy(async () => ({ default: (await import('./Documents')).Documents }));
const CodeView = lazy(async () => ({ default: (await import('./Delivery')).CodeView }));
const ReleasesView = lazy(async () => ({ default: (await import('./Delivery')).ReleasesView }));
import { ContextPanel, Overview } from './Overview';
import { WorkspaceSearch } from './WorkspaceSearch';
import { clearConversationDrafts } from './conversation-drafts';
import { clearCreationRecoveries } from './creation-recovery';
import { ResizablePanel } from './ResizablePanel';
import { WorkspaceNavigation, type WorkspaceView } from './WorkspaceNavigation';
const Settings = lazy(async () => ({ default: (await import('./Settings')).Settings }));
const Inbox = lazy(async () => ({ default: (await import('./Inbox')).Inbox }));
const ChannelManager = lazy(async () => ({ default: (await import('./ChannelManager')).ChannelManager }));
const WorkSessions = lazy(async () => ({ default: (await import('./WorkSessions')).WorkSessions }));

export function App() {
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: ['session'], queryFn: () => api<Session>('/api/session') });
  const lastActor = useRef<string | undefined>(undefined);
  useEffect(() => {
    // Confirm the current session before ending its UI lifetime: a late 401
    // from an older request must not discard a newly authenticated draft.
    const expired = () => { void queryClient.invalidateQueries({ queryKey: ['session'] }); };
    window.addEventListener('coform:session-expired', expired);
    return () => window.removeEventListener('coform:session-expired', expired);
  }, [queryClient]);
  useEffect(() => {
    const actorId = session.data?.actor.id;
    if ((lastActor.current && actorId !== lastActor.current) || (session.error instanceof ApiError && session.error.status === 401)) { clearConversationDrafts(); clearCreationRecoveries(); }
    lastActor.current = actorId;
  }, [session.data?.actor.id, session.error]);
  if (session.isPending) return <div className="app-loading"><Logo /><Loading /></div>;
  if (session.error instanceof ApiError && session.error.status === 401) return <SignIn onSuccess={() => { void queryClient.invalidateQueries({ queryKey: ['session'] }); }} />;
  if (session.error) return <div className="app-loading"><Logo /><ErrorNotice message={`Coform couldn’t connect to the workspace. ${errorMessage(session.error)}`} retry={() => { void session.refetch(); }} /></div>;
  if (!session.data) return null;
  return <WorkspaceSession key={session.data.actor.id} session={session.data} onSessionEnded={async () => { await queryClient.resetQueries({ queryKey: ['session'] }); }} />;
}

// Private query data belongs to one authenticated UI lifetime. A 401 unmounts
// this provider; signing back in (even as the same actor) starts with an empty
// cache before any workspace surface or search result can render.
function WorkspaceSession({ session, onSessionEnded }: { session: Session; onSessionEnded: () => Promise<void> }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: false, refetchOnWindowFocus: true } } }));
  useEffect(() => () => { void client.cancelQueries(); client.clear(); }, [client]);
  return <QueryClientProvider client={client}><Workspace session={session} onSessionEnded={onSessionEnded} /></QueryClientProvider>;
}

function SignIn({ onSuccess }: { onSuccess: () => void }) {
  const [token, setToken] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    setPending(true); setError('');
    try { await api('/api/auth/session', { method: 'POST', body: { token: token.trim() } }); setToken(''); onSuccess(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <main className="sign-in-page">
    <section className="sign-in-story"><Logo /><div className="sign-in-intro"><h1>Good work.<br />Great company.</h1><p>A place for your team and your agents to think together, make decisions, and deliver work that matters.</p></div><footer>Human direction. Shared context. Meaningful outcomes.</footer></section>
    <section className="sign-in-form"><span className="private-label"><LockKeyhole size={13} /> YOUR PRIVATE WORKSPACE</span><div><h2>Welcome to Coform</h2><p className="muted sign-in-description">Bring your people, agents, and projects into one shared workspace.</p><form onSubmit={(event) => { void signIn(event); }}><label htmlFor="access-token">Workspace access token</label><input id="access-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="current-password" placeholder="Enter your access token" required /><p className="field-help">Use the token provided by your workspace administrator.</p>{error ? <ErrorNotice message={error} /> : null}<button className="button primary sign-in-submit" disabled={pending || !token.trim()}>{pending ? 'Signing in…' : 'Enter workspace'}<ArrowRight size={17} /></button></form><div className="setup-note"><CircleHelp size={17} /><p>Need access? Ask your workspace administrator for your personal access token.</p></div></div><span className="sign-in-bottom"><LockKeyhole size={12} /> Access is limited to your workspace memberships.</span></section>
  </main>;
}

type View = WorkspaceView;
const viewLabels: Record<View, string> = { overview: 'Overview', inbox: 'Inbox', conversation: 'Conversation', board: 'Tasks', documents: 'Documents', releases: 'Releases', work: 'My work', code: 'Engineering & builds' };

function Workspace({ session, onSessionEnded }: { session: Session; onSessionEnded: () => Promise<void> }) {
  const search = useSearch({ from: '/' });
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const spaces = session.workspaces.flatMap((workspace) => workspace.clientSpaces.map((space) => ({ ...space, workspaceName: workspace.name })));
  const selectedSpace = spaces.find((space) => space.engagementId === search.engagement) ?? spaces[0];
  const engagementId = selectedSpace?.engagementId ?? '';
  const spaceInboxes = useQueries({ queries: spaces.map(space => ({ queryKey: ['inbox', session.actor.id, space.id], queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const result = AttentionInboxSchema.parse(await api(`/api/client-spaces/${encodeURIComponent(space.id)}/inbox`, { signal }));
    if (result.clientSpaceId !== space.id || result.recipientId !== session.actor.id) throw new Error('This inbox does not match the current client and account.');
    return result;
  }, refetchInterval: 30_000 })) });
  const inbox = spaceInboxes[spaces.findIndex(space => space.id === selectedSpace?.id)] ?? { data: undefined, error: null };
  const spaceAttention = Object.fromEntries(spaces.map((space, index) => [space.id, spaceInboxes[index]?.error ? 0 : spaceInboxes[index]?.data?.items.filter(item => item.actionState === 'needs-action' || item.readState === 'unread').length ?? 0]));
  const engagement = useQuery({ queryKey: ['engagement', engagementId], queryFn: async ({ signal }) => {
    const snapshot = await api<EngagementData>(`/api/engagements/${engagementId}`, { signal });
    snapshotWatermark(snapshot, engagementId);
    return snapshot;
  }, enabled: Boolean(engagementId) });
  const [mobileNav, setMobileNav] = useState(false);
  const [smallScreen, setSmallScreen] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('coform:sidebar-collapsed') === 'true'; } catch { return false; } });
  const [showSearch, setShowSearch] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showChannelManager, setShowChannelManager] = useState(false);
  const sidebar = useRef<HTMLDivElement>(null);
  const contextPanel = useRef<HTMLElement>(null);
  const mobileTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const changed = () => { setSmallScreen(media.matches); if (!media.matches) setMobileNav(false); };
    media.addEventListener('change', changed); return () => media.removeEventListener('change', changed);
  }, []);
  useEffect(() => { try { localStorage.setItem('coform:sidebar-collapsed', String(collapsed)); } catch { /* Storage may be disabled. */ } }, [collapsed]);
  useEffect(() => {
    if (!mobileNav) return;
    Array.from(sidebar.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]') ?? []).find((button) => button.getClientRects().length)?.focus();
    return () => { mobileTrigger.current?.focus(); };
  }, [mobileNav]);
  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
        event.preventDefault(); setMobileNav(false); setShowSearch(true);
      }
    };
    window.addEventListener('keydown', shortcuts); return () => window.removeEventListener('keydown', shortcuts);
  }, []);
  const [documentEngagement, setDocumentEngagement] = useState(search.view === 'documents' ? engagementId : '');
  const [showCreateWork, setShowCreateWork] = useState(false);
  const [dependencyPlans, setDependencyPlans] = useState<{ engagementId: string; workId?: string } | null>(null);
  const [sourceMessage, setSourceMessage] = useState<{ id: string; revision: number; body: string } | undefined>();
  const selectedWorkId = new URLSearchParams(location.hash).get('work');
  const selectedSessionId = new URLSearchParams(location.hash).get('session');
  const linkedStatus = new URLSearchParams(location.hash).get('status') ?? 'all';
  const boardStatus: BoardStatusFilter = linkedStatus === 'review' || Object.hasOwn(statusLabels, linkedStatus) ? linkedStatus as BoardStatusFilter : 'all';
  const changeBoardStatus = (status: BoardStatusFilter) => {
    const hash = new URLSearchParams(location.hash);
    if (status === 'all') hash.delete('status'); else hash.set('status', status);
    void navigate({ to: '/', search, hash: hash.toString() });
  };
  const setSelectedWorkId = (id: string | null) => {
    const hash = new URLSearchParams(location.hash);
    if (id) hash.set('work', id); else hash.delete('work');
    void navigate({ to: '/', search, hash: hash.toString(), resetScroll: false });
  };
  const [showPeople, setShowPeople] = useState(false);
  const [discussion, setDiscussion] = useState<{ documentId: string; workItemId: string } | null>(null);
  const discussionDirty = useRef(false);
  const onDiscussionDirtyChange = useCallback((dirty: boolean) => { discussionDirty.current = dirty; }, []);
  const [notification, setNotification] = useState('');
  const [globalError, setGlobalError] = useState('');
  const [connection, setConnection] = useState<WorkspaceConnection>('connecting');
  const updates = useRef<{ engagementId: string; controller: ReturnType<typeof createWorkspaceUpdates> } | null>(null);
  useEffect(() => { setShowSearch(false); setShowChannelManager(false); setShowPeople(false); setShowCreateWork(false); setSourceMessage(undefined); }, [engagementId]);
  useEffect(() => { if (dependencyPlans && (dependencyPlans.engagementId !== engagementId || engagement.error)) setDependencyPlans(null); }, [dependencyPlans, engagementId, engagement.error]);
  const accessError = engagement.error instanceof ApiError && [401, 403, 404].includes(engagement.error.status);
  const data = accessError ? undefined : engagement.data;
  const channel = data?.channels.find((item) => item.id === search.channel) ?? data?.channels.find(item => !item.archivedAt);
  const selectedWork = data?.workItems.find((work) => work.id === selectedWorkId);
  const mobileContext = smallScreen && Boolean(selectedWork || showPeople);
  const resolution = discussion && data ? resolveDocumentDiscussion(data, discussion.documentId) : undefined;
  const activeDiscussion = !accessError && search.view === 'documents' && resolution?.state === 'available' && resolution.binding.work.id === discussion?.workItemId ? resolution.binding : undefined;
  const closeDiscussion = useCallback((restoreFocus = false) => {
    // Conversation drafts remain in the actor-scoped memory store when closed.
    const documentId = discussion?.documentId;
    discussionDirty.current = false; setDiscussion(null);
    if (restoreFocus && documentId) requestAnimationFrame(() => document.getElementById(`document-discussion-trigger-${documentId}`)?.focus());
    return true;
  }, [discussion?.documentId]);
  const onDocumentSelectionChange = useCallback((documentId: string | null) => {
    setDiscussion((current) => current && current.documentId !== documentId ? null : current);
  }, []);
  const activeDiscussionId = activeDiscussion?.document.id;
  const panelIdentity = selectedWork?.id ?? (showPeople ? 'people' : null);
  useEffect(() => {
    if (!panelIdentity) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => contextPanel.current?.querySelector<HTMLButtonElement>('button[aria-label^="Close"]')?.focus());
    return () => {
      cancelAnimationFrame(frame);
      // Switching the task in an existing panel should keep the new opener's focus.
      // Restore the prior control only when the panel actually closes.
      if (contextPanel.current?.isConnected) return;
      if (previous?.isConnected && previous !== document.body && previous.getClientRects().length && !previous.closest('[inert]')) previous.focus();
      else if (smallScreen || collapsed) document.getElementById('workspace-heading')?.focus();
      else document.querySelector<HTMLElement>('.primary-nav [aria-current="page"], .channel-nav [aria-current="page"]')?.focus();
    };
  }, [panelIdentity]);
  useEffect(() => {
    if (discussion && !activeDiscussionId) { discussionDirty.current = false; setDiscussion(null); }
  }, [discussion, activeDiscussionId]);
  const openDiscussion = (documentId: string, workItemId: string) => {
    if (discussion?.documentId === documentId) { closeDiscussion(true); return; }
    if (!closeDiscussion()) return;
    setSelectedWorkId(null); setShowPeople(false); setDiscussion({ documentId, workItemId });
  };

  useEffect(() => {
    if (search.view === 'documents') setDocumentEngagement(engagementId);
  }, [search.view, engagementId]);

  useEffect(() => {
    if (!engagementId) return;
    const controller = createWorkspaceUpdates({ queryClient, engagementId, openStream: (url) => new EventSource(url), onConnection: setConnection });
    updates.current = { engagementId, controller };
    return () => {
      controller.dispose();
      if (updates.current?.controller === controller) updates.current = null;
    };
  }, [engagementId, queryClient]);

  useEffect(() => {
    if (!notification) return;
    const timer = setTimeout(() => setNotification(''), 5000);
    return () => clearTimeout(timer);
  }, [notification]);

  const changeView = (view: View, channelId = channel?.id ?? '') => {
    if (view !== 'documents' && !closeDiscussion()) return;
    if (view === 'documents') setDocumentEngagement(engagementId);
    void navigate({ to: '/', search: { engagement: engagementId, channel: channelId, view } });
    setMobileNav(false); setShowPeople(false);
  };
  const changeSession = (id: string | null, approvalId?: string, browseAll = false) => {
    if (!closeDiscussion()) return;
    const hash = new URLSearchParams();
    if (id) hash.set('session', id);
    if (id && approvalId) hash.set('approval', approvalId);
    if (browseAll) hash.set('sessions', 'all');
    void navigate({ to: '/', search: { engagement: engagementId, channel: '', view: 'work' }, hash: hash.toString() });
    setMobileNav(false); setShowPeople(false);
  };
  const openInboxItem = (item: AttentionItem) => {
    if (!closeDiscussion()) return;
    const destination = item.destination;
    setShowPeople(false);
    if (destination.kind === 'work') {
      const hash = new URLSearchParams(location.hash);
      hash.set('work', destination.workItemId);
      void navigate({ to: '/', search: { ...search, engagement: item.scope.engagementId, view: 'inbox' }, hash: hash.toString(), resetScroll: false });
      return;
    }
    const hash = new URLSearchParams();
    if (destination.kind === 'harness') { hash.set('session', destination.sessionId); hash.set('approval', destination.approvalId); }
    else { hash.set('thread', destination.threadId); hash.set('message', destination.messageId); }
    void navigate({ to: '/', search: { engagement: item.scope.engagementId, channel: destination.kind === 'conversation' ? destination.channelId : '', view: destination.kind === 'harness' ? 'work' : 'conversation' }, hash: hash.toString() });
  };
  const refresh = async () => {
    const current = updates.current;
    if (!current || current.engagementId !== engagementId) throw new DOMException('Workspace changed before its refresh began.', 'AbortError');
    await current.controller.refresh();
  };
  const selectWork = (work: WorkItem) => { if (!closeDiscussion()) return; setSelectedWorkId(work.id); setShowPeople(false); };
  const openDependencyPlans = (workId?: string) => setDependencyPlans({ engagementId, ...(workId ? { workId } : {}) });
  const createWork = () => { if (!closeDiscussion()) return; setSourceMessage(undefined); setShowCreateWork(true); };
  const closeSettings = () => {
    setShowSettings(false);
    // The original sidebar trigger may have been collapsed from inside Settings.
    requestAnimationFrame(() => {
      const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Open settings"]');
      if (trigger?.getClientRects().length && !trigger.closest('[inert]')) trigger.focus();
      else contextPanel.current?.querySelector<HTMLButtonElement>('button[aria-label^="Close"]')?.focus();
    });
  };
  async function signOut() {
    setGlobalError('');
    try { await api('/api/auth/session', { method: 'DELETE' }); clearConversationDrafts(); clearCreationRecoveries(); await queryClient.cancelQueries(); queryClient.clear(); await onSessionEnded(); }
    catch (cause) { setGlobalError(errorMessage(cause)); }
  }

  if (!selectedSpace) return <div className="app-loading"><Logo /><p>You do not yet have access to a client space. Ask your workspace administrator to add a membership.</p><button className="button secondary" onClick={() => { void signOut(); }}>Sign out</button>{globalError ? <ErrorNotice message={globalError} /> : null}</div>;

  return <div className={`workspace-shell ${collapsed && !smallScreen ? 'sidebar-collapsed' : ''}`}>
    <a className="skip-link" href="#workspace-view" onClick={(event) => { event.preventDefault(); document.getElementById('workspace-view')?.focus(); }}>Skip to workspace</a>
    {mobileNav ? <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileNav(false)} /> : null}
    <div ref={sidebar} className={`navigation-columns ${mobileNav ? 'navigation-open' : ''}`} aria-label="Workspace navigation" inert={(smallScreen && !mobileNav) || mobileContext} role={smallScreen && mobileNav ? 'dialog' : undefined} aria-modal={smallScreen && mobileNav ? true : undefined} onKeyDown={(event) => {
      if (!smallScreen || !mobileNav) return;
      if (event.key === 'Escape') { event.preventDefault(); setMobileNav(false); }
      if (event.key === 'Tab') {
        const items = Array.from(sidebar.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]') ?? []).filter(item => item.getClientRects().length);
        const first = items[0], last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}><WorkspaceNavigation spaceAttention={spaceAttention} session={session} spaces={spaces} selectedSpace={selectedSpace} {...(data ? { data } : {})} view={search.view} {...(channel ? { channelId: channel.id } : {})} {...(inbox.data && !inbox.error ? { unread: inbox.data.items.filter(item => item.readState === 'unread').length, attention: inbox.data.items.filter(item => item.actionState === 'needs-action').length } : {})} showPeople={showPeople}
      onSpace={id => { if (!closeDiscussion()) return; void navigate({ to: '/', search: { engagement: id, channel: '', view: 'overview' } }); setShowPeople(false); setMobileNav(false); }}
      onView={changeView} selectedSessionId={search.view === 'work' ? selectedSessionId : null} onSession={changeSession} compact={smallScreen} onBrowseSessions={() => changeSession(null, undefined, true)} onPeople={() => { if (!closeDiscussion()) return; setShowPeople(!showPeople); setSelectedWorkId(null); setMobileNav(false); }}
      onSearch={() => { setMobileNav(false); setShowSearch(true); }} onSettings={() => { setMobileNav(false); setShowSettings(true); }}
      onChannels={() => { setMobileNav(false); setShowChannelManager(true); }} onCollapse={() => setCollapsed(true)} onCloseMobile={() => setMobileNav(false)} onSignOut={() => { void signOut(); }}
    /></div>
    <div className="workspace-main" inert={smallScreen && mobileNav}>
      <header className="topbar" inert={mobileContext}><div className="breadcrumb"><button ref={mobileTrigger} className="icon-button mobile-only" aria-label="Open navigation" aria-expanded={mobileNav} onClick={() => setMobileNav(true)}><Menu size={20} /></button>{collapsed && !smallScreen ? <button className="icon-button" aria-label="Expand navigation" title="Expand navigation" onClick={() => setCollapsed(false)}><PanelLeftOpen size={19} /></button> : null}<span className="breadcrumb-client">{selectedSpace.workspaceName}</span></div><div className="topbar-right"><button type="button" className="icon-button settings-topbar" aria-label="Open settings" title="Settings" onClick={() => setShowSettings(true)}><SettingsIcon size={18} /></button><span className={`connection ${connection}`} role="status" aria-label={connection === 'live' ? 'Live updates' : connection === 'connecting' ? 'Connecting to workspace updates' : 'Reconnecting to workspace updates'} title="Connection to durable workspace updates"><span />{connection === 'live' ? 'Live updates' : connection === 'connecting' ? 'Connecting' : 'Reconnecting'}</span><Avatar actor={session.actor} small /></div></header>
      {globalError ? <ErrorNotice message={globalError} /> : null}
      {engagement.isPending ? <Loading /> : !data && engagement.error ? <ErrorNotice message={errorMessage(engagement.error)} retry={() => { void engagement.refetch(); }} /> : data ? <>
        {engagement.error ? <div className="workspace-refresh-error"><ErrorNotice message="The workspace could not refresh. Showing the last loaded version." retry={() => { void engagement.refetch(); }} /></div> : null}
        <div className="workspace-section-bar" inert={mobileContext}><h1 id="workspace-heading" tabIndex={-1}>{search.view === 'conversation' && channel ? `# ${channel.name.replace(/^#/, '')}` : search.view === 'work' ? 'My work' : viewLabels[search.view]}</h1><div className="engagement-header-actions">{search.view !== 'inbox' && inbox.data && !inbox.error && inbox.data.items.some(item => item.actionState === 'needs-action') ? <button className="client-attention-shortcut" aria-label={`Needs your attention: ${inbox.data.items.filter(item => item.actionState === 'needs-action').length} items`} onClick={() => changeView('inbox')}><InboxIcon size={16} /><span>Needs your attention</span><strong>{inbox.data.items.filter(item => item.actionState === 'needs-action').length}</strong></button> : null}{!['work', 'code', 'inbox', 'releases'].includes(search.view) ? <button className="button primary" onClick={createWork}><Plus size={16} />New task</button> : null}</div></div>
        {selectedWorkId && !selectedWork ? <div className="workspace-refresh-notice" role="status"><span>This work is not available in this engagement.</span><button className="text-button" onClick={() => setSelectedWorkId(null)}>Dismiss</button></div> : null}
        <div className={`content-layout ${selectedWork || showPeople ? 'has-open-context' : ''} ${activeDiscussion ? 'has-discussion' : ''}`}>
          <main className="work-surface" inert={smallScreen && Boolean(selectedWork || showPeople)} id="workspace-view" tabIndex={-1} aria-label={viewLabels[search.view]}>
            {search.view === 'conversation' ? channel ? <Conversation key={channel.id} channel={channel} data={data} actor={session.actor} onCreateWork={(message) => { setSourceMessage(message); setShowCreateWork(true); }} onSelectWork={selectWork} onNotice={setNotification} /> : <div className="empty-state"><h3>No channels available</h3><p>Browse this client’s channels or create a place for a new conversation.</p><button className="button secondary" onClick={() => setShowChannelManager(true)}>Manage channels</button></div> : null}
            {search.view === 'board' ? <Board data={data} status={boardStatus} onStatusChange={changeBoardStatus} onSelectWork={selectWork} onCreate={createWork} onOpenDependencyPlans={() => openDependencyPlans()} /> : null}
            {search.view === 'documents' || documentEngagement === engagementId ? <div key={engagementId} className="document-tab" hidden={search.view !== 'documents'}><Suspense fallback={<Loading text="Opening the document editor…" />}><Documents data={data} actor={session.actor} refresh={refresh} onNotice={setNotification} onSelectWork={selectWork} discussionDocumentId={activeDiscussion?.document.id ?? null} onOpenDiscussion={openDiscussion} onBeforeDocumentChange={closeDiscussion} onDocumentSelectionChange={onDocumentSelectionChange} /></Suspense></div> : null}
            {search.view === 'overview' ? <Overview data={data} onSelectWork={selectWork} onCreateWork={createWork} onViewWork={(status = 'all') => { void navigate({ to: '/', search: { engagement: engagementId, channel: channel?.id ?? '', view: 'board' }, hash: status === 'all' ? '' : `status=${status}` }); }} /> : null}
            {search.view === 'inbox' ? <Suspense fallback={<Loading text="Opening your inbox…" />}><Inbox key={selectedSpace.id} clientSpaceId={selectedSpace.id} actorId={session.actor.id} selectedWorkId={selectedWorkId} onOpen={openInboxItem} /></Suspense> : null}
            {search.view === 'work' ? <Suspense fallback={<Loading text="Opening My work…" />}><WorkSessions key={engagementId} data={data} actor={session.actor} onNotice={setNotification} onSelectWork={selectWork} selectedSessionId={selectedSessionId} selectedApprovalId={new URLSearchParams(location.hash).get('approval')} onSelectSession={changeSession} browseAll={new URLSearchParams(location.hash).get('sessions') === 'all'} onOpenSettings={() => setShowSettings(true)} /></Suspense> : null}
            {search.view === 'code' ? <Suspense fallback={<Loading text="Opening repository delivery…" />}><CodeView data={data} actor={session.actor} onNotice={setNotification} onSelectWork={selectWork} /></Suspense> : null}
            {search.view === 'releases' ? <Suspense fallback={<Loading text="Opening release history…" />}><ReleasesView data={data} actor={session.actor} onNotice={setNotification} /></Suspense> : null}
          </main>
          {activeDiscussion || selectedWork || showPeople ? <ResizablePanel id="workspace-context-panel" ref={contextPanel} role={mobileContext ? 'dialog' : undefined} aria-modal={mobileContext || undefined} onKeyDown={(event) => {
            if (event.key === 'Escape' && !document.querySelector('dialog[open]') && !activeDiscussion) {
              event.preventDefault(); contextPanel.current?.querySelector<HTMLButtonElement>('button[aria-label^="Close"]')?.click();
            }
            if (event.key === 'Tab' && mobileContext && !document.querySelector('dialog[open]')) {
              const items = Array.from(contextPanel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [tabindex]') ?? []).filter((element) => element.tabIndex >= 0 && element.getClientRects().length && !element.closest('[inert]'));
              const first = items[0]; const last = items.at(-1);
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
              else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
          }} className={`context-panel ${activeDiscussion ? 'discussion-panel context-visible' : selectedWork || showPeople ? 'context-visible' : ''}`} aria-label={activeDiscussion ? 'Document discussion' : selectedWork ? 'Work details' : showPeople ? 'People and agents' : 'Engagement context'}>{activeDiscussion ? <DocumentDiscussion key={`${activeDiscussion.document.id}:${activeDiscussion.work.id}:${activeDiscussion.origin.channelId}:${activeDiscussion.origin.threadId}`} binding={activeDiscussion} data={data} actor={session.actor} onClose={() => { closeDiscussion(true); }} onSelectWork={selectWork} onNotice={setNotification} onDirtyChange={onDiscussionDirtyChange} /> : selectedWork ? <WorkDetail key={selectedWork.id} showObjective={search.view === 'inbox'} work={selectedWork} data={data} actor={session.actor} onClose={() => setSelectedWorkId(null)} refresh={refresh} onNotice={setNotification} onOpenDependencyPlans={() => openDependencyPlans(selectedWork.id)} /> : <ContextPanel data={data} peopleOnly={showPeople} onClose={() => setShowPeople(false)} onSelectWork={selectWork} />}</ResizablePanel> : null}
        </div>
        {showSearch ? <WorkspaceSearch data={data} onClose={() => setShowSearch(false)} onWork={(work) => { if (!closeDiscussion()) return; setShowPeople(false); void navigate({ to: '/', search: { engagement: engagementId, channel: channel?.id ?? '', view: 'board' }, hash: `work=${encodeURIComponent(work.id)}` }); }} onChannel={(item) => changeView('conversation', item.id)} onDocument={(document) => {
          if (!closeDiscussion()) return;
          setShowPeople(false); setDocumentEngagement(engagementId);
          void navigate({ to: '/', search: { engagement: engagementId, channel: '', view: 'documents' }, hash: `document=${encodeURIComponent(document.id)}` });
        }} /> : null}
        {showChannelManager ? <Suspense fallback={<Loading text="Opening channel management…" />}><ChannelManager key={engagementId} engagementId={engagementId} actorId={session.actor.id} onClose={() => setShowChannelManager(false)} onChanged={refresh} onOpenChannel={item => { setShowChannelManager(false); changeView('conversation', item.id); }} /></Suspense> : null}
        {dependencyPlans?.engagementId === engagementId ? <Suspense fallback={<Loading text="Opening dependency plans…" />}><DependencyPlans key={engagementId} data={data} actor={session.actor} {...(dependencyPlans.workId ? { initialWorkId: dependencyPlans.workId } : {})} onClose={() => setDependencyPlans(null)} refresh={refresh} onNotice={setNotification} /></Suspense> : null}
        {showCreateWork ? <CreateWorkModal actorId={session.actor.id} data={data} {...(sourceMessage ? { sourceMessage } : {})} onClose={() => setShowCreateWork(false)} onCreated={async (work) => { await refresh(); setShowCreateWork(false); setSelectedWorkId(work.id); setNotification('Work item created.'); }} /> : null}
      </> : null}
      {showSettings ? <Suspense fallback={<Loading text="Opening settings…" />}><Settings session={session} {...(data ? { data } : {})} workspaceName={selectedSpace.workspaceName} collapsed={collapsed} onCollapsedChange={setCollapsed} onClose={closeSettings} onOpenPeople={() => { setShowSettings(false); if (!closeDiscussion()) return; setSelectedWorkId(null); setShowPeople(true); }} /></Suspense> : null}
      {notification ? <div className="toast" role="status" inert={mobileContext}><span className="toast-dot" />{notification}<button className="icon-button" aria-label="Dismiss notification" onClick={() => setNotification('')}><X size={14} /></button></div> : null}
    </div>
  </div>;
}
