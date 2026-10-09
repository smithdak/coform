import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Bot, Check, ChevronDown, Download, FileInput, FolderPlus, Gauge, LayoutPanelLeft, MessageSquare, Plug, Puzzle, Search, ShieldCheck, Users, WalletCards, X } from 'lucide-react';
import { sameScope } from '@coform/domain';
import { api, type EngagementData, type Session } from './api';
import { Avatar, ErrorNotice, Modal } from './components';
import { ExecutionSettings } from './ExecutionSettings';
import { usePanelWidthPreference } from './ResizablePanel';
import { HarnessConnections } from './HarnessConnections';
import { TeamInvitations } from './TeamInvitations';
import { AgentSetup } from './AgentSetup';
import { ParticipationSettings } from './Participation';
import { SubscriptionSettings } from './SubscriptionSettings';
import { Sources } from './Sources';
import { EngagementExport } from './EngagementExport';
import { Plugins } from './Plugins';
import { ProjectSetup } from './ClientSetup';
import { ReviewPolicySettings } from './ReviewPolicy';
import { matchingSettingsSections, settingsGroups, settingsSections, type SettingsSection } from './settings-sections';
import './settings.css';

interface SettingsProps {
  session: Session; data?: EngagementData; workspaceName: string;
  initialSection?: SettingsSection;
  collapsed: boolean; onCollapsedChange: (value: boolean) => void;
  onClose: () => void; onOpenPeople: () => void;
}
const sectionIcons = { project: FolderPlus, access: Users, sources: FileInput, plugins: Puzzle, export: Download, team: Bot, models: WalletCards, limits: Gauge, review: ShieldCheck, participation: MessageSquare, connections: Plug, layout: LayoutPanelLeft };

export function Settings(props: SettingsProps) {
  // Local panel drafts and selection never cross a signed-in actor or project.
  return <ScopedSettings key={`${props.session.actor.kind}:${props.session.actor.id}:${JSON.stringify(props.data?.scope ?? null)}`} {...props} />;
}

function ScopedSettings({ session, data, workspaceName, collapsed, onCollapsedChange, onClose, onOpenPeople, initialSection = 'layout' }: SettingsProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [visited, setVisited] = useState<SettingsSection[]>(['layout', initialSection]);
  const [search, setSearch] = useState('');
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const content = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const focusFirstResult = useRef(false);
  const prefix = useId();
  const administrator = Boolean(data && session.actor.kind === 'human' && session.memberships?.some(member => member.actorId === session.actor.id && sameScope(member.scope, data.scope) && member.role === 'admin' && !member.revokedAt));
  const available = matchingSettingsSections('', administrator);
  const visible = matchingSettingsSections(search, administrator);
  const selected = available.find(item => item.id === section) ?? settingsSections.find(item => item.id === 'layout')!;
  const clientName = session.workspaces.flatMap(workspace => workspace.clientSpaces).find(space => space.engagementId === data?.engagement.id)?.name ?? workspaceName;
  const description = data ? `${clientName} · ${data.engagement.name}` : workspaceName;
  function select(id: SettingsSection) {
    setVisited(current => current.includes(id) ? current : [...current, id]);
    setSection(id); setNavigationOpen(false); setSearch(''); setFocusRequest(current => current + 1);
  }
  useLayoutEffect(() => {
    if (!focusRequest && section === selected.id) return;
    if (content.current) content.current.scrollTop = 0;
    content.current?.querySelector<HTMLElement>('[data-settings-heading]')?.focus({ preventScroll: true });
  }, [focusRequest, section, selected.id]);
  useLayoutEffect(() => {
    if (navigationOpen && focusFirstResult.current) { focusFirstResult.current = false; navigation.current?.querySelector<HTMLElement>('button')?.focus(); }
  }, [navigationOpen]);
  useEffect(() => {
    if (!search.trim()) navigation.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selected.id, navigationOpen, search]);
  function searchKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (!visible.length || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') { event.preventDefault(); select(visible[0]!.id); }
    else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (navigationOpen) navigation.current?.querySelector<HTMLElement>('button')?.focus();
      else { focusFirstResult.current = true; setNavigationOpen(true); }
    }
  }
  function panel(id: SettingsSection, children: ReactNode) {
    if (!available.some(item => item.id === id) || !visited.includes(id) && selected.id !== id) return null;
    return <div key={id} className="settings-panel" hidden={selected.id !== id}>{children}</div>;
  }
  const chooseProject = <p className="settings-empty">Choose a project to view these settings.</p>;
  return <Modal title="Settings" description={description} onClose={onClose} className="workspace-settings">
    <div className="settings-layout">
      <aside className="settings-sidebar" data-open={navigationOpen}>
        <button className="settings-mobile-toggle" type="button" aria-label="Browse settings" aria-expanded={navigationOpen} aria-controls={`${prefix}-index`} onClick={() => setNavigationOpen(current => !current)}><span><small>Browse settings</small><strong>{selected.label}</strong></span><ChevronDown size={18} aria-hidden="true" /></button>
        <div className="settings-search"><Search size={16} aria-hidden="true" /><input ref={searchInput} type="search" aria-label="Search settings" placeholder="Find a setting…" autoComplete="off" value={search} onClick={() => setNavigationOpen(true)} onChange={event => { setSearch(event.target.value); setNavigationOpen(true); }} onKeyDown={searchKeys} />{search ? <button type="button" aria-label="Clear settings search" onClick={() => { setSearch(''); searchInput.current?.focus(); }}><X size={14} /></button> : null}</div>
        <div className="settings-index" id={`${prefix}-index`}>
          <nav ref={navigation} className="settings-nav" aria-label="Settings sections">
            {settingsGroups.map(group => {
              const items = visible.filter(item => item.group === group);
              return items.length ? <div className="settings-nav-group" key={group}><p>{group}</p>{items.map(item => { const Icon = sectionIcons[item.id]; return <button type="button" key={item.id} aria-current={selected.id === item.id ? 'page' : undefined} onClick={() => select(item.id)}><Icon size={17} aria-hidden="true" /><span>{item.label}</span></button>; })}</div> : null;
            })}
            {!visible.length ? <p className="settings-no-results" role="status">No settings match “{search}”. Try a different word.</p> : null}
          </nav>
          <p className="settings-nav-help">Review changes before applying them. Layout preferences save automatically.</p>
        </div>
      </aside>
      <div ref={content} className="settings-content" role="region" aria-labelledby={`${prefix}-heading`}>
        <header className="settings-section-header"><p className="settings-scope">{selected.scope}</p><h3 id={`${prefix}-heading`} tabIndex={-1} data-settings-heading>{selected.label}</h3><p>{selected.description}</p></header>
        {panel('layout', <LayoutSettings collapsed={collapsed} onCollapsedChange={onCollapsedChange} />)}
        {panel('project', data ? <ProjectSetup data={data} actorId={session.actor.id} /> : chooseProject)}
        {panel('team', data ? <AgentSetup data={data} actorId={session.actor.id} /> : chooseProject)}
        {panel('models', <>{data ? administrator ? <SubscriptionSettings data={data} actorId={session.actor.id} /> : <p className="settings-empty">A project administrator can connect their account and authorize shared model work.</p> : chooseProject}<InstallationConnections /></>)}
        {panel('limits', data ? <ExecutionSettings engagementId={data.engagement.id} actor={session.actor} /> : chooseProject)}
        {panel('review', data ? <ReviewPolicySettings engagementId={data.engagement.id} actorId={session.actor.id} /> : chooseProject)}
        {panel('participation', data ? <ParticipationSettings data={data} /> : chooseProject)}
        {panel('connections', data ? <HarnessConnections engagementId={data.engagement.id} actorId={session.actor.id} /> : chooseProject)}
        {panel('access', <><div className="settings-account"><Avatar actor={session.actor} /><div><strong>{session.actor.name}</strong><p>{session.actor.role}</p></div><span>You</span></div>
          {data ? <><div className="settings-team-summary"><span><Users size={17} /><strong>{data.members.filter(member => member.kind === 'human').length} people</strong></span><span><Bot size={17} /><strong>{data.members.filter(member => member.kind === 'agent').length} agents</strong></span></div><button type="button" className="button secondary" onClick={onOpenPeople}>View people & agents<ArrowRight size={16} /></button></> : null}
          {data && administrator ? <TeamInvitations data={data} actorId={session.actor.id} /> : <div className="settings-access-note"><h4>Invitations and permissions</h4><p>Your workspace administrator manages invitations and access to this project.</p></div>}</>)}
        {panel('sources', data ? <Sources data={data} administrator={administrator} /> : chooseProject)}
        {panel('plugins', data ? <Plugins data={data} actorId={session.actor.id} /> : chooseProject)}
        {panel('export', data ? <EngagementExport engagementId={data.engagement.id} /> : chooseProject)}
      </div>
    </div>
  </Modal>;
}

function LayoutSettings({ collapsed, onCollapsedChange }: Pick<SettingsProps, 'collapsed' | 'onCollapsedChange'>) {
  const { preferredWidth, setPreferredWidth, resetPreferredWidth } = usePanelWidthPreference();
  return <><div className="settings-field"><div className="settings-field-heading"><label htmlFor="settings-panel-width">Right panel width</label><output htmlFor="settings-panel-width">{preferredWidth}px</output></div>
    <p id="settings-panel-width-help">Give work details and discussions more space. The panel fits smaller screens automatically.</p>
    <input id="settings-panel-width" type="range" min={360} max={720} step={1} value={preferredWidth} aria-describedby="settings-panel-width-help" onChange={event => setPreferredWidth(Number(event.target.value))} />
    <div className="settings-width-presets">{[{ width: 480, label: 'Comfortable' }, { width: 560, label: 'Wide' }, { width: 640, label: 'Extra wide' }].map(({ width, label }) => <button key={width} type="button" aria-pressed={preferredWidth === width} onClick={() => setPreferredWidth(width)}><span>{label}</span><small>{width}px</small>{preferredWidth === width ? <Check size={14} aria-hidden="true" /> : null}</button>)}</div>
    <p className="settings-tip">Drag the panel’s left edge, or focus its divider and use the arrow keys.</p></div>
    <label className="settings-toggle"><span><strong>Collapse navigation</strong><small>Keep more space available for conversation and documents.</small></span><input type="checkbox" checked={collapsed} onChange={event => onCollapsedChange(event.target.checked)} /></label>
    <button type="button" className="button secondary settings-reset" onClick={() => { resetPreferredWidth(); onCollapsedChange(false); }}>Reset layout preferences</button></>;
}

interface Readiness { providers?: { status: string }; runner?: { status: string }; workflow?: { status: string } }
function InstallationConnections() {
  const readiness = useQuery({ queryKey: ['readiness'], queryFn: () => api<Readiness>('/api/readiness') });
  return <section className="settings-installation" aria-labelledby="settings-connections-title"><h4 id="settings-connections-title">Installation connections</h4>
    {readiness.isPending ? <p role="status">Loading connection configuration…</p> : readiness.error ? <ErrorNotice message="Connection configuration could not be loaded." retry={() => { void readiness.refetch(); }} /> : <dl>{[
      { label: 'Document model provider', status: readiness.data?.providers?.status }, { label: 'Execution runner', status: readiness.data?.runner?.status }, { label: 'Workflow service', status: readiness.data?.workflow?.status },
    ].map(({ label, status }) => <div key={label}><dt>{label}</dt><dd>{status === 'configured' ? 'Configured' : status === 'unconfigured' ? 'Not configured' : 'Unavailable'}</dd></div>)}</dl>}
    <p>Shared work uses its selected subscription or installation provider. Personal agent connections are separate. Configuration does not confirm successful model execution.</p>
  </section>;
}
