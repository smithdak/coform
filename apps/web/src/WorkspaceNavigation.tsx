import { Code2, FileText, Inbox, LayoutDashboard, LayoutList, LogOut, PanelLeftClose, Rocket, Search, Settings, Users, X } from 'lucide-react';
import type { EngagementData, Session } from './api';
import { Avatar } from './components';
import { MyWorkNavigation } from './MyWorkNavigation';
import { ChannelNavigation } from './ChannelNavigation';
import './workspace-navigation.css';

export type WorkspaceView = 'overview' | 'inbox' | 'conversation' | 'board' | 'documents' | 'releases' | 'work' | 'code';
export type ClientSpaceEntry = Session['workspaces'][number]['clientSpaces'][number] & { workspaceName: string };
const workspaceLinks = [
  { view: 'overview', label: 'Overview', icon: LayoutDashboard },
  { view: 'inbox', label: 'Inbox', icon: Inbox },
  { view: 'board', label: 'Tasks', icon: LayoutList },
  { view: 'documents', label: 'Documents', icon: FileText },
  { view: 'code', label: 'Engineering & builds', icon: Code2 },
  { view: 'releases', label: 'Releases', icon: Rocket },
] as const;

function initials(name: string) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join('').toUpperCase(); }
export function WorkspaceNavigation({ session, spaces, selectedSpace, data, view, channelId, selectedSessionId, compact, unread, attention, spaceAttention, showPeople, onSpace, onView, onSession, onBrowseSessions, onPeople, onSearch, onSettings, onChannels, onCollapse, onCloseMobile, onSignOut }: {
  session: Session; spaces: ClientSpaceEntry[]; selectedSpace: ClientSpaceEntry; data?: EngagementData;
  spaceAttention: Record<string, number>; view: WorkspaceView; channelId?: string; unread?: number; attention?: number; showPeople: boolean;
  compact: boolean; onBrowseSessions: () => void; selectedSessionId: string | null; onSession: (sessionId: string | null, approvalId?: string) => void;
  onSpace: (id: string) => void; onView: (view: WorkspaceView, channelId?: string) => void;
  onPeople: () => void; onSearch: () => void; onSettings: () => void; onChannels: () => void;
  onCollapse: () => void; onCloseMobile: () => void; onSignOut: () => void;
}) {
  const href = (next: WorkspaceView, channel = '') => `/?${new URLSearchParams({ engagement: selectedSpace.engagementId, view: next, channel })}`;
  return <>
    <nav className="client-rail" aria-label="Client spaces">
      <span className="client-rail-brand" aria-label="Coform"><span /><span /></span>
      <div className="client-rail-list">{spaces.map(space => <a key={`${space.id}:${space.engagementId}`} className={`client-rail-item ${space.id === selectedSpace.id ? 'is-current' : ''}`} href={`/?${new URLSearchParams({ engagement: space.engagementId, view: 'overview' })}`} aria-label={`${space.name} client space`} aria-current={space.id === selectedSpace.id ? 'page' : undefined} title={`${space.name} · ${space.workspaceName}${spaceAttention[space.id] ? ` · ${spaceAttention[space.id]} unread or actionable items` : ''}`} aria-description={spaceAttention[space.id] ? `${spaceAttention[space.id]} unread or actionable items` : undefined} onClick={event => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onSpace(space.engagementId); }}><span>{initials(space.name)}</span><small>{space.name}</small>{(spaceAttention[space.id] ?? 0) > 0 ? <i aria-hidden="true" /> : null}</a>)}</div>
      <span className="client-rail-caption" title="Client spaces">Clients</span>
    </nav>
    <aside className="sidebar" aria-label="Client navigation">
      <div className="client-nav-header"><div><strong>{selectedSpace.name}</strong><span>{selectedSpace.workspaceName}</span></div><button className="icon-button desktop-only" aria-label="Collapse navigation" title="Collapse navigation" onClick={onCollapse}><PanelLeftClose size={18} /></button><button className="icon-button mobile-only" aria-label="Close navigation" onClick={onCloseMobile}><X size={18} /></button></div>
      <button className="workspace-search" aria-label="Search this client" onClick={onSearch} disabled={!data}><Search size={17} /><span>Search this client</span><kbd aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K'}</kbd></button>
      <div className="client-nav-scroll">
          <nav className="primary-nav" aria-label="Workspace pages">{workspaceLinks.map(({ view: target, label, icon: Icon }) => <a key={target} id={`nav-${target}`} className={`nav-item ${view === target && !showPeople ? 'active' : ''}`} href={href(target)} aria-current={view === target && !showPeople ? 'page' : undefined} onClick={event => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onView(target); }}><Icon size={17} /><span>{label}</span>{target === 'inbox' && (attention ?? 0) > 0 ? <span className="nav-count attention-count" aria-label={`${attention} items need your attention`}>{attention}</span> : target === 'inbox' && (unread ?? 0) > 0 ? <span className="nav-count" aria-label={`${unread} unread items`}>{unread}</span> : null}</a>)}</nav>
          <MyWorkNavigation key={selectedSpace.engagementId} engagementId={selectedSpace.engagementId} actorId={session.actor.id} selectedSessionId={selectedSessionId} active={view === 'work' && !showPeople} compact={compact} onOpen={onSession} onBrowse={onBrowseSessions} />
          <ChannelNavigation key={`channels:${selectedSpace.engagementId}`} data={data} engagementId={selectedSpace.engagementId} selectedId={channelId} active={view === 'conversation'} compact={compact} onOpen={id => onView('conversation', id)} onManage={onChannels} />
      </div>
      <div className="sidebar-bottom"><nav aria-label="Workspace administration"><button className={`nav-item ${showPeople ? 'active' : ''}`} onClick={onPeople}><Users size={17} /><span>People & agents</span></button><button type="button" className="nav-item settings-entry" onClick={onSettings}><Settings size={17} />Settings</button></nav><div className="user-card"><Avatar actor={session.actor} small /><div><strong>{session.actor.name}</strong><span>{session.actor.role}</span></div><button type="button" className="icon-button" title="Sign out" aria-label="Sign out" onClick={onSignOut}><LogOut size={16} /></button></div></div>
    </aside>
  </>;
}
