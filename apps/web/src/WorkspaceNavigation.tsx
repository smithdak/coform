import { Code2, FileText, Hash, Inbox, LayoutDashboard, LayoutList, LockKeyhole, LogOut, MessageSquare, PanelLeftClose, Plus, Rocket, Search, Settings, Users, X } from 'lucide-react';
import type { EngagementData, Session } from './api';
import { Avatar } from './components';
import './workspace-navigation.css';

export type WorkspaceView = 'overview' | 'inbox' | 'conversation' | 'board' | 'documents' | 'releases' | 'work' | 'code';
export type ClientSpaceEntry = Session['workspaces'][number]['clientSpaces'][number] & { workspaceName: string };
const teamLinks = [
  { view: 'overview', label: 'Overview', icon: LayoutDashboard },
  { view: 'inbox', label: 'Inbox', icon: Inbox },
  { view: 'board', label: 'Tasks', icon: LayoutList },
  { view: 'documents', label: 'Documents', icon: FileText },
  { view: 'releases', label: 'Releases', icon: Rocket },
] as const;

function initials(name: string) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join('').toUpperCase(); }
export function WorkspaceNavigation({ session, spaces, selectedSpace, data, view, channelId, unread, attention, spaceAttention, showPeople, onSpace, onView, onPeople, onSearch, onSettings, onChannels, onCollapse, onCloseMobile, onSignOut }: {
  session: Session; spaces: ClientSpaceEntry[]; selectedSpace: ClientSpaceEntry; data?: EngagementData;
  spaceAttention: Record<string, number>; view: WorkspaceView; channelId?: string; unread?: number; attention?: number; showPeople: boolean;
  onSpace: (id: string) => void; onView: (view: WorkspaceView, channelId?: string) => void;
  onPeople: () => void; onSearch: () => void; onSettings: () => void; onChannels: () => void;
  onCollapse: () => void; onCloseMobile: () => void; onSignOut: () => void;
}) {
  const workMode = view === 'work' || view === 'code';
  const href = (next: WorkspaceView, channel = '') => `/?${new URLSearchParams({ engagement: selectedSpace.engagementId, view: next, channel })}`;
  return <>
    <nav className="client-rail" aria-label="Client spaces">
      <span className="client-rail-brand" aria-label="Coform"><span /><span /></span>
      <div className="client-rail-list">{spaces.map(space => <a key={`${space.id}:${space.engagementId}`} className={`client-rail-item ${space.id === selectedSpace.id ? 'is-current' : ''}`} href={`/?${new URLSearchParams({ engagement: space.engagementId, view: 'overview' })}`} aria-label={`${space.name} client space`} aria-current={space.id === selectedSpace.id ? 'page' : undefined} title={`${space.name} · ${space.workspaceName}${spaceAttention[space.id] ? ` · ${spaceAttention[space.id]} unread or actionable items` : ''}`} aria-description={spaceAttention[space.id] ? `${spaceAttention[space.id]} unread or actionable items` : undefined} onClick={event => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onSpace(space.engagementId); }}><span>{initials(space.name)}</span><small>{space.name}</small>{(spaceAttention[space.id] ?? 0) > 0 ? <i aria-hidden="true" /> : null}</a>)}</div>
      <span className="client-rail-caption" title="Client spaces">Clients</span>
    </nav>
    <aside className="sidebar" aria-label="Client navigation">
      <div className="client-nav-header"><div><strong>{selectedSpace.name}</strong><span>{selectedSpace.workspaceName}</span></div><button className="icon-button desktop-only" aria-label="Collapse navigation" title="Collapse navigation" onClick={onCollapse}><PanelLeftClose size={18} /></button><button className="icon-button mobile-only" aria-label="Close navigation" onClick={onCloseMobile}><X size={18} /></button></div>
      <nav className="workspace-mode-switch" aria-label="Client areas">{[{ view: 'overview' as const, label: 'Team', active: !workMode, icon: Users }, { view: 'work' as const, label: 'Work', active: workMode, icon: Code2 }].map(({ view: target, label, active, icon: Icon }) => <a key={label} href={href(target)} aria-current={active ? 'page' : undefined} onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onView(target); }}><Icon size={16} />{label}</a>)}</nav>
      <button className="workspace-search" aria-label="Search engagement" onClick={onSearch} disabled={!data}><Search size={17} /><span>Search this client</span><kbd aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K'}</kbd></button>
      <div className="client-nav-scroll">
        {workMode ? <nav className="primary-nav" aria-label="Work navigation"><a className={`nav-item ${view === 'work' ? 'active' : ''}`} id="nav-work" href={href('work')} aria-current={view === 'work' ? 'page' : undefined} onClick={event => { event.preventDefault(); onView('work'); }}><MessageSquare size={17} /><span>Sessions</span></a><a className={`nav-item ${view === 'code' ? 'active' : ''}`} id="nav-code" href={href('code')} aria-current={view === 'code' ? 'page' : undefined} onClick={event => { event.preventDefault(); onView('code'); }}><Code2 size={17} /><span>Engineering & builds</span></a><button className="nav-item" onClick={() => onView('inbox')}><Inbox size={17} /><span>My inbox</span>{(attention ?? 0) > 0 ? <span className="nav-count attention-count">{attention}</span> : null}</button></nav> : <>
          <nav className="primary-nav" aria-label="Team navigation">{teamLinks.map(({ view: target, label, icon: Icon }) => <a key={target} id={`nav-${target}`} className={`nav-item ${view === target && !showPeople ? 'active' : ''}`} href={href(target)} aria-current={view === target && !showPeople ? 'page' : undefined} onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onView(target); }}><Icon size={17} /><span>{label}</span>{target === 'inbox' && (attention ?? 0) > 0 ? <span className="nav-count attention-count" aria-label={`${attention} items need your attention`}>{attention}</span> : target === 'inbox' && (unread ?? 0) > 0 ? <span className="nav-count" aria-label={`${unread} unread items`}>{unread}</span> : null}</a>)}<button className={`nav-item ${showPeople ? 'active' : ''}`} onClick={onPeople}><Users size={17} /><span>People & agents</span></button></nav>
          <div className="nav-section-label channel-label"><span>Channels</span><button type="button" className="icon-button" aria-label="Manage channels" title="Manage channels" onClick={onChannels} disabled={!data}><Plus size={16} /></button></div>
          <nav className="channel-nav" aria-label="Channels">{data?.channels.filter(item => !item.archivedAt).map(item => <a key={item.id} className={`nav-item ${channelId === item.id && view === 'conversation' ? 'channel-selected' : ''}`} href={href('conversation', item.id)} aria-current={channelId === item.id && view === 'conversation' ? 'page' : undefined} onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onView('conversation', item.id); }}>{item.visibility === 'client' ? <LockKeyhole size={16} /> : <Hash size={17} />}<span>{item.name.replace(/^#/, '')}</span></a>)}</nav>
          {data && !data.channels.some(item => !item.archivedAt) ? <button className="text-button channel-empty-action" onClick={onChannels}>Browse or create a channel</button> : null}
        </>}
      </div>
      <div className="sidebar-bottom"><button type="button" className="nav-item settings-entry" onClick={onSettings}><Settings size={17} />Settings</button><div className="user-card"><Avatar actor={session.actor} small /><div><strong>{session.actor.name}</strong><span>{session.actor.role}</span></div><button type="button" className="icon-button" title="Sign out" aria-label="Sign out" onClick={onSignOut}><LogOut size={16} /></button></div></div>
    </aside>
  </>;
}
