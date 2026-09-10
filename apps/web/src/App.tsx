import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowDownToLine, ArrowRight, Bell, ChevronsUpDown, CircleHelp, Code2, FileText, Hash, LayoutDashboard, LayoutList, LockKeyhole, LogOut, Menu, MessageSquare, Plus, Rocket, Search, Users, X } from 'lucide-react';
import type { WorkItem } from '@coform/contracts';
import { api, ApiError, errorMessage, type EngagementData, type Session } from './api';
import { Avatar, ErrorNotice, Loading, Logo } from './components';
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

export function App() {
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: ['session'], queryFn: () => api<Session>('/api/session') });
  if (session.isPending) return <div className="app-loading"><Logo /><Loading /></div>;
  if (session.error instanceof ApiError && session.error.status === 401) return <SignIn onSuccess={() => { void queryClient.invalidateQueries({ queryKey: ['session'] }); }} />;
  if (session.error) return <div className="app-loading"><Logo /><ErrorNotice message={`Coform couldn’t connect to the workspace. ${errorMessage(session.error)}`} retry={() => { void session.refetch(); }} /></div>;
  if (!session.data) return null;
  return <Workspace session={session.data} />;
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
    <section className="sign-in-story"><Logo /><div className="sign-in-intro"><span className="section-kicker"><span className="tiny-square" /> A SHARED WAY FORWARD</span><h1>Good work.<br />Great company.</h1><p>A place for your team and your agents to think together, make decisions, and deliver work that matters.</p><div className="story-illustration" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit orbit-three" /><span className="orbit-center"><span className="brand-mark"><i /><i /><i /></span></span><span className="orbit-node node-one"><Users size={25} /></span><span className="orbit-node node-two"><FileText size={24} /></span><span className="orbit-node node-three"><MessageSquare size={22} /></span><span className="orbit-node node-four"><LayoutList size={22} /></span></div></div><footer>Human direction. Shared context. Meaningful outcomes.</footer></section>
    <section className="sign-in-form"><span className="private-label"><LockKeyhole size={13} /> YOUR PRIVATE WORKSPACE</span><div><h2>Welcome to Coform</h2><p className="muted sign-in-description">Bring your people, agents, and projects into one shared workspace.</p><form onSubmit={(event) => { void signIn(event); }}><label htmlFor="access-token">Workspace access token</label><input id="access-token" type="password" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="current-password" placeholder="Enter your access token" required /><p className="field-help">Use the token provided by your workspace administrator.</p>{error ? <ErrorNotice message={error} /> : null}<button className="button primary sign-in-submit" disabled={pending || !token.trim()}>{pending ? 'Signing in…' : 'Enter workspace'}<ArrowRight size={17} /></button></form><div className="setup-note"><CircleHelp size={17} /><p>Setting up a private installation? Configure human access tokens on the server to get started. Your identity and workspace permissions are checked when you sign in.</p></div></div><span className="sign-in-bottom">Built for teams. Open to possibility.</span></section>
  </main>;
}

type View = 'conversation' | 'board' | 'documents' | 'overview' | 'code' | 'releases';
const tabs: { value: View; label: string; icon: typeof MessageSquare }[] = [
  { value: 'conversation', label: 'Conversation', icon: MessageSquare },
  { value: 'board', label: 'Board', icon: LayoutList },
  { value: 'documents', label: 'Documents', icon: FileText },
  { value: 'overview', label: 'Overview', icon: LayoutDashboard },
  { value: 'code', label: 'Code', icon: Code2 },
  { value: 'releases', label: 'Releases', icon: Rocket },
];

function Workspace({ session }: { session: Session }) {
  const search = useSearch({ from: '/' });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const spaces = session.workspaces.flatMap((workspace) => workspace.clientSpaces);
  const selectedSpace = spaces.find((space) => space.engagementId === search.engagement) ?? spaces[0];
  const engagementId = selectedSpace?.engagementId ?? '';
  const engagement = useQuery({ queryKey: ['engagement', engagementId], queryFn: async ({ signal }) => {
    const snapshot = await api<EngagementData>(`/api/engagements/${engagementId}`, { signal });
    snapshotWatermark(snapshot, engagementId);
    return snapshot;
  }, enabled: Boolean(engagementId) });
  const [mobileNav, setMobileNav] = useState(false);
  const [documentEngagement, setDocumentEngagement] = useState(search.view === 'documents' ? engagementId : '');
  const [showCreateWork, setShowCreateWork] = useState(false);
  const [dependencyPlans, setDependencyPlans] = useState<{ engagementId: string; workId?: string } | null>(null);
  const [sourceMessage, setSourceMessage] = useState<{ id: string; revision: number; body: string } | undefined>();
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [showPeople, setShowPeople] = useState(false);
  const [discussion, setDiscussion] = useState<{ documentId: string; workItemId: string } | null>(null);
  const discussionDirty = useRef(false);
  const onDiscussionDirtyChange = useCallback((dirty: boolean) => { discussionDirty.current = dirty; }, []);
  const [notification, setNotification] = useState('');
  const [globalError, setGlobalError] = useState('');
  const [connection, setConnection] = useState<WorkspaceConnection>('connecting');
  const updates = useRef<{ engagementId: string; controller: ReturnType<typeof createWorkspaceUpdates> } | null>(null);
  useEffect(() => { if (dependencyPlans && (dependencyPlans.engagementId !== engagementId || engagement.error)) setDependencyPlans(null); }, [dependencyPlans, engagementId, engagement.error]);
  const data = engagement.error ? undefined : engagement.data;
  const channel = data?.channels.find((item) => item.id === search.channel) ?? data?.channels[0];
  const selectedWork = data?.workItems.find((work) => work.id === selectedWorkId);
  const resolution = discussion && data ? resolveDocumentDiscussion(data, discussion.documentId) : undefined;
  const activeDiscussion = !engagement.error && search.view === 'documents' && resolution?.state === 'available' && resolution.binding.work.id === discussion?.workItemId ? resolution.binding : undefined;
  const closeDiscussion = useCallback((restoreFocus = false) => {
    if (discussionDirty.current && !window.confirm('This discussion has an unsent reply. Discard it?')) return false;
    const documentId = discussion?.documentId;
    discussionDirty.current = false; setDiscussion(null);
    if (restoreFocus && documentId) requestAnimationFrame(() => document.getElementById(`document-discussion-trigger-${documentId}`)?.focus());
    return true;
  }, [discussion?.documentId]);
  const onDocumentSelectionChange = useCallback((documentId: string | null) => {
    setDiscussion((current) => current && current.documentId !== documentId ? null : current);
  }, []);
  const activeDiscussionId = activeDiscussion?.document.id;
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
    setMobileNav(false);
  };
  const refresh = async () => {
    const current = updates.current;
    if (!current || current.engagementId !== engagementId) throw new DOMException('Workspace changed before its refresh began.', 'AbortError');
    await current.controller.refresh();
  };
  const selectWork = (work: WorkItem) => { if (!closeDiscussion()) return; setSelectedWorkId(work.id); setShowPeople(false); };
  const openDependencyPlans = (workId?: string) => setDependencyPlans({ engagementId, ...(workId ? { workId } : {}) });
  const createWork = () => { if (!closeDiscussion()) return; setSourceMessage(undefined); setShowCreateWork(true); };
  async function signOut() {
    setGlobalError('');
    try { await api('/api/auth/session', { method: 'DELETE' }); queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' }); await queryClient.resetQueries({ queryKey: ['session'] }); }
    catch (cause) { setGlobalError(errorMessage(cause)); }
  }

  if (!selectedSpace) return <div className="app-loading"><Logo /><p>You do not yet have access to a client space. Ask your workspace administrator to add a membership.</p><button className="button secondary" onClick={() => { void signOut(); }}>Sign out</button>{globalError ? <ErrorNotice message={globalError} /> : null}</div>;

  return <div className="workspace-shell">
    {mobileNav ? <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileNav(false)} /> : null}
    <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`} aria-label="Workspace navigation">
      <div className="sidebar-brand"><Logo /><button className="icon-button mobile-only" aria-label="Close navigation" onClick={() => setMobileNav(false)}><X size={18} /></button></div>
      <div className="workspace-picker"><span className="workspace-initial">{session.workspaces[0]?.name.slice(0, 1) ?? 'C'}</span><div><strong>{session.workspaces[0]?.name ?? 'Your workspace'}</strong><span>Team workspace</span></div><ChevronsUpDown size={14} className="muted" /></div>
      <nav className="primary-nav"><button className={search.view === 'overview' ? 'nav-item active' : 'nav-item'} onClick={() => changeView('overview')}><LayoutDashboard size={17} />Engagement overview</button><button className={showPeople ? 'nav-item active' : 'nav-item'} onClick={() => { if (!closeDiscussion()) return; setShowPeople(!showPeople); setSelectedWorkId(null); setMobileNav(false); }}><Users size={17} />People & agents{data ? <span className="nav-count">{data.members.length}</span> : null}</button></nav>
      <div className="nav-section-label">CLIENT SPACES <span>{spaces.length.toString().padStart(2, '0')}</span></div>
      <nav className="space-nav">{spaces.map((space) => <button className={`space-item ${space.id === selectedSpace.id ? 'space-selected' : ''}`} key={space.id} onClick={() => { if (!closeDiscussion()) return; void navigate({ to: '/', search: { engagement: space.engagementId, channel: '', view: 'conversation' } }); setSelectedWorkId(null); setShowPeople(false); setMobileNav(false); }}><span className="client-symbol">{space.name.slice(0, 1)}</span><span>{space.name}</span>{space.id === selectedSpace.id ? <span className="selected-dot" /> : null}</button>)}</nav>
      <div className="nav-section-label channel-label">CHANNELS <span>{data?.channels.length.toString().padStart(2, '0') ?? '—'}</span></div>
      <nav className="channel-nav">{data?.channels.map((item) => <button key={item.id} className={`nav-item ${channel?.id === item.id && search.view === 'conversation' ? 'channel-selected' : ''}`} onClick={() => changeView('conversation', item.id)}>{item.visibility === 'client' ? <LockKeyhole size={16} /> : <Hash size={17} />}<span>{item.name.replace(/^#/, '')}</span></button>)}</nav>
      <div className="sidebar-bottom"><div className="workspace-note"><span className="note-mark">✳</span><div><strong>Better, together.</strong><p>A shared space for people,<br />agents, and possibilities.</p></div></div><div className="user-card"><Avatar actor={session.actor} small /><div><strong>{session.actor.name}</strong><span>{session.actor.role}</span></div><button type="button" className="icon-button" title="Sign out" aria-label="Sign out" onClick={() => { void signOut(); }}><LogOut size={16} /></button></div></div>
    </aside>
    <div className="workspace-main">
      <header className="topbar"><div className="breadcrumb"><button className="icon-button mobile-only" aria-label="Open navigation" onClick={() => setMobileNav(true)}><Menu size={20} /></button><span className="breadcrumb-client">{selectedSpace.name}</span><span className="breadcrumb-slash">/</span><span>{data?.engagement.name ?? 'Engagement'}</span><span className="private-pill"><LockKeyhole size={11} />Private</span></div><div className="topbar-right"><span className={`connection ${connection}`} title="Connection to durable workspace updates"><span />{connection === 'live' ? 'Live updates' : connection === 'connecting' ? 'Connecting' : 'Reconnecting'}</span><Avatar actor={session.actor} small /></div></header>
      {globalError ? <ErrorNotice message={globalError} /> : null}
      {engagement.isPending ? <Loading /> : engagement.error ? <ErrorNotice message={errorMessage(engagement.error)} retry={() => { void engagement.refetch(); }} /> : data ? <>
        <div className="engagement-header"><div><div className="section-kicker"><span className="tiny-square" /> THE SHARED WORKSPACE</div><h1>{data.engagement.name}</h1><p>{data.engagement.description}</p></div><div className="engagement-header-actions"><button className="member-cluster" aria-label="View engagement members" onClick={() => { if (!closeDiscussion()) return; setShowPeople(!showPeople); setSelectedWorkId(null); }}><span className="avatar-stack">{data.members.slice(0, 3).map((member) => <Avatar key={member.id} actor={member} small />)}</span><span>{data.members.length} members</span></button><button className="button primary" onClick={createWork}><Plus size={16} />New work</button></div></div>
        <div className="workspace-tabs" role="tablist" aria-label="Engagement views" onKeyDown={(event) => { if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return; const current = tabs.findIndex((tab) => tab.value === search.view); const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length; const next = tabs[index]; if (next) { event.preventDefault(); changeView(next.value); document.getElementById(`tab-${next.value}`)?.focus(); } }}>{tabs.map(({ value, label, icon: Icon }) => <button key={value} role="tab" id={`tab-${value}`} aria-selected={search.view === value} tabIndex={search.view === value ? 0 : -1} aria-controls="workspace-view" className={search.view === value ? 'tab active' : 'tab'} onClick={() => changeView(value)}><Icon size={16} />{label}{value === 'board' ? <span className="tab-count">{data.workItems.length}</span> : value === 'documents' ? <span className="tab-count">{data.documents.length}</span> : null}</button>)}<span className="tabs-note">A little context. A lot of possibility.</span></div>
        <div className={`content-layout ${selectedWork || showPeople ? 'has-open-context' : ''} ${activeDiscussion ? 'has-discussion' : ''}`}>
          <main className="work-surface" id="workspace-view" role="tabpanel" aria-labelledby={`tab-${search.view}`}>
            {search.view === 'conversation' ? channel ? <Conversation key={channel.id} channel={channel} data={data} actor={session.actor} onCreateWork={(message) => { setSourceMessage(message); setShowCreateWork(true); }} onSelectWork={selectWork} onNotice={setNotification} /> : <div className="empty-state"><h3>No channels available</h3><p>Your administrator can add you to a channel.</p></div> : null}
            {search.view === 'board' ? <Board data={data} onSelectWork={selectWork} onCreate={createWork} onOpenDependencyPlans={() => openDependencyPlans()} /> : null}
            {search.view === 'documents' || documentEngagement === engagementId ? <div key={engagementId} className="document-tab" hidden={search.view !== 'documents'}><Suspense fallback={<Loading text="Opening the document editor…" />}><Documents data={data} actor={session.actor} refresh={refresh} onNotice={setNotification} onSelectWork={selectWork} discussionDocumentId={activeDiscussion?.document.id ?? null} onOpenDiscussion={openDiscussion} onBeforeDocumentChange={closeDiscussion} onDocumentSelectionChange={onDocumentSelectionChange} /></Suspense></div> : null}
            {search.view === 'overview' ? <Overview data={data} onSelectWork={selectWork} onCreateWork={createWork} /> : null}
            {search.view === 'code' ? <Suspense fallback={<Loading text="Opening repository delivery…" />}><CodeView data={data} actor={session.actor} onNotice={setNotification} onSelectWork={selectWork} /></Suspense> : null}
            {search.view === 'releases' ? <Suspense fallback={<Loading text="Opening release history…" />}><ReleasesView data={data} actor={session.actor} onNotice={setNotification} /></Suspense> : null}
          </main>
          <aside className={`context-panel ${activeDiscussion ? 'discussion-panel context-visible' : selectedWork || showPeople ? 'context-visible' : ''}`} aria-label={activeDiscussion ? 'Document discussion' : selectedWork ? 'Work details' : showPeople ? 'People and agents' : 'Engagement context'}>{activeDiscussion ? <DocumentDiscussion key={`${activeDiscussion.document.id}:${activeDiscussion.work.id}:${activeDiscussion.origin.channelId}:${activeDiscussion.origin.threadId}`} binding={activeDiscussion} data={data} actor={session.actor} onClose={() => { closeDiscussion(true); }} onSelectWork={selectWork} onNotice={setNotification} onDirtyChange={onDiscussionDirtyChange} /> : selectedWork ? <WorkDetail key={selectedWork.id} work={selectedWork} data={data} actor={session.actor} onClose={() => setSelectedWorkId(null)} refresh={refresh} onNotice={setNotification} onOpenDependencyPlans={() => openDependencyPlans(selectedWork.id)} /> : <ContextPanel data={data} peopleOnly={showPeople} onClose={() => setShowPeople(false)} onSelectWork={selectWork} />}</aside>
        </div>
        {dependencyPlans?.engagementId === engagementId ? <Suspense fallback={<Loading text="Opening dependency plans…" />}><DependencyPlans key={engagementId} data={data} actor={session.actor} {...(dependencyPlans.workId ? { initialWorkId: dependencyPlans.workId } : {})} onClose={() => setDependencyPlans(null)} refresh={refresh} onNotice={setNotification} /></Suspense> : null}
        {showCreateWork ? <CreateWorkModal data={data} {...(sourceMessage ? { sourceMessage } : {})} onClose={() => setShowCreateWork(false)} onCreated={async (work) => { await refresh(); setShowCreateWork(false); setSelectedWorkId(work.id); setNotification('Work item created.'); }} /> : null}
      </> : null}
      {notification ? <div className="toast" role="status"><span className="toast-dot" />{notification}<button className="icon-button" aria-label="Dismiss notification" onClick={() => setNotification('')}><X size={14} /></button></div> : null}
    </div>
  </div>;
}
