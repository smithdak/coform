import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Code2, FileText, Inbox, LayoutDashboard, LayoutList, LogOut, PanelLeftClose, PanelLeftOpen, Rocket, Search, Settings, Users, X } from 'lucide-react';
import type { EngagementData, Session } from './api';
import { Avatar } from './components';
import { MyWorkNavigation } from './MyWorkNavigation';
import { ChannelNavigation } from './ChannelNavigation';
import { ProjectSwitcher } from './ProjectSwitcher';
import './workspace-navigation.css';

export type WorkspaceView = 'overview' | 'inbox' | 'conversation' | 'board' | 'documents' | 'releases' | 'work' | 'code';
export type ClientSpaceEntry = Session['workspaces'][number]['clientSpaces'][number] & { workspaceName: string; workspaceId?: string };
const workspaceLinks = [
  { view: 'overview', label: 'Overview', icon: LayoutDashboard },
  { view: 'inbox', label: 'Inbox', icon: Inbox },
  { view: 'board', label: 'Tasks', icon: LayoutList },
  { view: 'documents', label: 'Documents', icon: FileText },
  { view: 'code', label: 'Engineering & builds', icon: Code2 },
  { view: 'releases', label: 'Releases', icon: Rocket },
] as const;

export function WorkspaceNavigation({ session, spaces, selectedSpace, data, view, channelId, selectedSessionId, compact, collapsed = false, unread, attention, spaceAttention, showPeople, onSpace, onView, onSession, onBrowseSessions, onPeople, onSearch, onSettings, onProjects, onChannels, onCollapse, onCloseMobile, onSignOut }: {
  session: Session; spaces: ClientSpaceEntry[]; selectedSpace: ClientSpaceEntry; data?: EngagementData;
  spaceAttention: Record<string, number>; view: WorkspaceView; channelId?: string; unread?: number; attention?: number; showPeople: boolean;
  compact: boolean; collapsed?: boolean; onBrowseSessions: () => void; selectedSessionId: string | null; onSession: (sessionId: string | null, approvalId?: string) => void;
  onSpace: (id: string) => void; onView: (view: WorkspaceView, channelId?: string) => void;
  onPeople: () => void; onSearch: () => void; onSettings: () => void; onProjects: () => void; onChannels: () => void;
  onCollapse: () => void; onCloseMobile: () => void; onSignOut: () => void;
}) {
  const href = (next: WorkspaceView, channel = '') => `/?${new URLSearchParams({ engagement: selectedSpace.engagementId, view: next, channel })}`;
  type Hint = { text: string; x: number; y: number };
  const [hoverHint, setHoverHint] = useState<Hint | null>(null);
  const [focusHint, setFocusHint] = useState<Hint | null>(null);
  const hint = focusHint ?? hoverHint;
  const hintFor = (element: EventTarget) => {
    const target = (element as Element).closest<HTMLElement>('[data-nav-hint]');
    if (!collapsed || !target) return null;
    const box = target.getBoundingClientRect();
    return { text: target.dataset.navHint ?? '', x: box.right + 10, y: box.top + box.height / 2 };
  };
  const dismissHint = () => { setHoverHint(null); setFocusHint(null); };
  return <>
    <aside className={`sidebar ${collapsed ? 'is-collapsed' : ''}`} aria-label="Client navigation" onMouseOver={event => setHoverHint(hintFor(event.target))} onMouseLeave={() => setHoverHint(null)} onFocusCapture={event => setFocusHint(hintFor(event.target))} onBlurCapture={() => setFocusHint(null)} onClickCapture={dismissHint} onScrollCapture={dismissHint} onKeyDown={event => { if (event.key === 'Escape') dismissHint(); }}>
      <div className="client-nav-brand"><span className="nav-brand-name">coform</span><button className="icon-button desktop-only" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} data-nav-hint={collapsed ? 'Expand navigation' : undefined} onClick={onCollapse}>{collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button><button className="icon-button mobile-only" aria-label="Close navigation" onClick={onCloseMobile}><X size={18} /></button></div>
      <ProjectSwitcher key={selectedSpace.engagementId} spaces={spaces} selectedSpace={selectedSpace} collapsed={collapsed} attention={spaceAttention} onSelect={onSpace} onSettings={onProjects} />
      <button className="workspace-search" aria-label="Search this client" data-nav-hint={collapsed ? 'Search this client' : undefined} onClick={onSearch} disabled={!data}><Search size={17} /><span>Search this client</span><kbd aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K'}</kbd></button>
      <div className="client-nav-scroll">
          <nav className="primary-nav" aria-label="Workspace pages">{workspaceLinks.map(({ view: target, label, icon: Icon }) => <a key={target} id={`nav-${target}`} aria-label={label} data-nav-hint={collapsed ? label : undefined} className={`nav-item ${view === target && !showPeople ? 'active' : ''}`} href={href(target)} aria-current={view === target && !showPeople ? 'page' : undefined} onClick={event => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onView(target); }}><Icon size={17} /><span>{label}</span>{target === 'inbox' && (attention ?? 0) > 0 ? <span className="nav-count attention-count" aria-label={`${attention} items need your attention`}>{attention}</span> : target === 'inbox' && (unread ?? 0) > 0 ? <span className="nav-count" aria-label={`${unread} unread items`}>{unread}</span> : null}</a>)}</nav>
          <MyWorkNavigation key={selectedSpace.engagementId} engagementId={selectedSpace.engagementId} actorId={session.actor.id} selectedSessionId={selectedSessionId} active={view === 'work' && !showPeople} compact={compact} rail={collapsed} onOpen={onSession} onBrowse={onBrowseSessions} />
          <ChannelNavigation key={`channels:${selectedSpace.engagementId}`} data={data} engagementId={selectedSpace.engagementId} selectedId={channelId} active={view === 'conversation'} compact={compact} rail={collapsed} onOpen={id => onView('conversation', id)} onManage={onChannels} />
      </div>
      <div className="sidebar-bottom"><nav aria-label="Workspace administration"><button aria-label="People & agents" data-nav-hint={collapsed ? "People & agents" : undefined} className={`nav-item ${showPeople ? 'active' : ''}`} onClick={onPeople}><Users size={17} /><span>People & agents</span></button><button type="button" className="nav-item settings-entry" aria-label="Settings" data-nav-hint={collapsed ? "Settings" : undefined} onClick={onSettings}><Settings size={17} /><span>Settings</span></button></nav><div className="user-card"><Avatar actor={session.actor} small /><div><strong>{session.actor.name}</strong><span>{session.actor.role}</span></div><button type="button" className="icon-button" title="Sign out" aria-label="Sign out" data-nav-hint={collapsed ? "Sign out" : undefined} onClick={onSignOut}><LogOut size={16} /></button></div></div>
    </aside>
    {collapsed && hint ? createPortal(<span className="nav-icon-tooltip" style={{ left: hint.x, top: hint.y }} aria-hidden="true">{hint.text}</span>, document.body) : null}
  </>;
}
