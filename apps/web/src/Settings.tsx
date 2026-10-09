import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Bot, Check, Download, FileInput, LayoutPanelLeft, Puzzle, SlidersHorizontal, Users } from 'lucide-react';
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
import { ClientSetup } from './ClientSetup';
import { ReviewPolicySettings } from './ReviewPolicy';
import './settings.css';

type Section = 'layout' | 'execution' | 'access' | 'sources' | 'plugins' | 'export';
const sections = [
  { id: 'layout', label: 'Layout', icon: LayoutPanelLeft },
  { id: 'execution', label: 'Agents & execution', icon: SlidersHorizontal },
  { id: 'access', label: 'People & access', icon: Users },
  { id: 'sources', label: 'Sources', icon: FileInput },
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
  { id: 'export', label: 'Data export', icon: Download },
] as const;
interface Readiness { providers?: { status: string }; runner?: { status: string }; workflow?: { status: string } }

export function Settings({ session, data, workspaceName, collapsed, onCollapsedChange, onClose, onOpenPeople }: {
  session: Session; data?: EngagementData; workspaceName: string;
  collapsed: boolean; onCollapsedChange: (value: boolean) => void;
  onClose: () => void; onOpenPeople: () => void;
}) {
  const [section, setSection] = useState<Section>('layout');
  const { preferredWidth, setPreferredWidth, resetPreferredWidth } = usePanelWidthPreference();
  const readiness = useQuery({ queryKey: ['readiness'], queryFn: () => api<Readiness>('/api/readiness'), enabled: section === 'execution' });
  return <Modal title="Settings" description={workspaceName} onClose={onClose} className="workspace-settings">
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings sections">{sections.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}><Icon size={18} /><span>{label}</span></button>)}</nav>
      <div className="settings-content">
        <section hidden={section !== 'layout'} aria-labelledby="settings-layout-title">
          <header className="settings-section-header"><h3 id="settings-layout-title">Make room for your work</h3><p>These preferences apply to this browser and save as you change them.</p></header>
          <div className="settings-field">
            <div className="settings-field-heading"><label htmlFor="settings-panel-width">Right panel width</label><output htmlFor="settings-panel-width">{preferredWidth}px</output></div>
            <p id="settings-panel-width-help">Give work details and discussions more space. The panel fits smaller screens automatically.</p>
            <input id="settings-panel-width" type="range" min={360} max={720} step={1} value={preferredWidth} aria-describedby="settings-panel-width-help" onChange={(event) => setPreferredWidth(Number(event.target.value))} />
            <div className="settings-width-presets">{[{ width: 480, label: 'Comfortable' }, { width: 560, label: 'Wide' }, { width: 640, label: 'Extra wide' }].map(({ width, label }) => <button key={width} type="button" aria-pressed={preferredWidth === width} onClick={() => setPreferredWidth(width)}><span>{label}</span><small>{width}px</small>{preferredWidth === width ? <Check size={14} aria-hidden="true" /> : null}</button>)}</div>
            <p className="settings-tip">You can also drag the panel’s left edge, or focus the divider and use the arrow keys.</p>
          </div>
          <label className="settings-toggle"><span><strong>Collapse navigation</strong><small>Keep more space available for the conversation and documents.</small></span><input type="checkbox" checked={collapsed} onChange={(event) => onCollapsedChange(event.target.checked)} /></label>
          <button type="button" className="button secondary settings-reset" onClick={() => { resetPreferredWidth(); onCollapsedChange(false); }}>Reset layout preferences</button>
        </section>
        <section hidden={section !== 'execution'} aria-labelledby="settings-execution-title">
          <header className="settings-section-header"><h3 id="settings-execution-title">Agents & execution</h3><p>{data ? `Limits are shared by everyone working in ${data.engagement.name}.` : 'Choose an engagement to view its execution limits.'}</p></header>
          {data ? <ExecutionSettings engagementId={data.engagement.id} actor={session.actor} /> : null}
          {data && section === 'execution' ? <ReviewPolicySettings key={`review:${session.actor.id}:${data.engagement.id}`} engagementId={data.engagement.id} actorId={session.actor.id} /> : null}
          {data && section === 'execution' && session.memberships?.some(member => member.scope.engagementId === data.engagement.id && member.role === 'admin' && !member.revokedAt) ? <AgentSetup key={`${session.actor.id}:${data.engagement.id}`} data={data} actorId={session.actor.id} /> : null}
          {data && section === 'execution' && session.memberships?.some(member => member.scope.engagementId === data.engagement.id && member.role === 'admin' && !member.revokedAt) ? <SubscriptionSettings key={`subscription:${session.actor.id}:${data.engagement.id}`} data={data} actorId={session.actor.id} /> : null}
          {data && section === 'execution' && session.memberships?.some(member => member.scope.engagementId === data.engagement.id && member.role === 'admin' && !member.revokedAt) ? <ParticipationSettings key={`participation:${data.engagement.id}`} data={data} /> : null}
          {data ? <HarnessConnections engagementId={data.engagement.id} actorId={session.actor.id} /> : null}
          <section className="settings-installation" aria-labelledby="settings-connections-title"><h4 id="settings-connections-title">Installation connections</h4>
            {readiness.isPending ? <p role="status">Loading connection configuration…</p> : readiness.error ? <ErrorNotice message="Connection configuration could not be loaded." retry={() => { void readiness.refetch(); }} /> : <dl>{[
              { label: 'Document model provider', status: readiness.data?.providers?.status },
              { label: 'Execution runner', status: readiness.data?.runner?.status },
              { label: 'Workflow service', status: readiness.data?.workflow?.status },
            ].map(({ label, status }) => <div key={label}><dt>{label}</dt><dd>{status === 'configured' ? 'Configured' : status === 'unconfigured' ? 'Not configured' : 'Unavailable'}</dd></div>)}</dl>}
            <p>Shared work uses its selected subscription or installation provider. Personal Codex and Claude connections support private Work sessions. This status shows configuration; successful model execution is verified separately.</p>
          </section>
        </section>
        <section hidden={section !== 'access'} aria-labelledby="settings-access-title">
          <header className="settings-section-header"><h3 id="settings-access-title">People & access</h3><p>Your account and the team in this engagement.</p></header>
          <div className="settings-account"><Avatar actor={session.actor} /><div><strong>{session.actor.name}</strong><p>{session.actor.role}</p></div><span>You</span></div>
          {data ? <><div className="settings-team-summary"><div><Users size={19} /><strong>{data.members.filter((member) => member.kind === 'human').length} people</strong></div><div><Bot size={19} /><strong>{data.members.filter((member) => member.kind === 'agent').length} agents</strong></div></div><button type="button" className="button secondary" onClick={onOpenPeople}>View people & agents<ArrowRight size={16} /></button></> : null}
          {data && section === 'access' && session.memberships?.some(member => member.scope.engagementId === data.engagement.id && member.role === 'admin' && !member.revokedAt) ? <TeamInvitations data={data} actorId={session.actor.id} /> : <div className="settings-access-note"><h4>Invitations and permissions</h4><p>Your workspace administrator manages invitations and access to this engagement.</p></div>}
          {data && section === 'access' && session.memberships?.some(member => member.scope.engagementId === data.engagement.id && member.role === 'admin' && !member.revokedAt) ? <ClientSetup key={`${session.actor.id}:${data.engagement.id}`} data={data} actorId={session.actor.id} /> : null}
        </section>
        {section === 'sources' ? data ? <Sources key={data.engagement.id} data={data} administrator={Boolean(session.memberships?.some(member => member.scope.engagementId === data.engagement.id && member.role === 'admin' && !member.revokedAt))} /> : <p>Choose an engagement to view its sources.</p> : null}
        {section === 'plugins' ? data ? <Plugins key={`${session.actor.id}:${data.engagement.id}`} data={data} actorId={session.actor.id} /> : <p>Choose a client to manage plugins.</p> : null}
        {section === 'export' ? <section aria-labelledby="settings-export-title"><header className="settings-section-header"><h3 id="settings-export-title">Data export</h3><p>Keep a readable copy of your engagement’s shared work.</p></header>{data ? <EngagementExport key={data.engagement.id} engagementId={data.engagement.id} /> : <p>Choose an engagement to export its shared records.</p>}</section> : null}
      </div>
    </div>
  </Modal>;
}
