import { useState } from 'react';
import { Check, ChevronDown, FolderKanban, Search } from 'lucide-react';
import { Modal } from './components';
import type { ClientSpaceEntry } from './WorkspaceNavigation';

const groupKey = (space: ClientSpaceEntry) => `${space.workspaceId ?? space.workspaceName}:${space.clientId ?? space.id}`;
export const projectName = (space: ClientSpaceEntry) => space.engagementName ?? space.name;

export function ProjectSwitcher({ spaces, selectedSpace, collapsed, attention, onSelect, onSettings }: {
  spaces: ClientSpaceEntry[]; selectedSpace: ClientSpaceEntry; collapsed: boolean; attention: Record<string, number>;
  onSelect: (id: string) => void; onSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="project-switcher" aria-label="Switch project" aria-haspopup="dialog" aria-expanded={open} title={`${selectedSpace.name} · ${projectName(selectedSpace)}`} data-nav-hint={collapsed ? 'Switch project' : undefined} onClick={() => setOpen(true)}>
      <span className="project-switcher-mark" aria-hidden="true"><FolderKanban size={19} /></span>
      {!collapsed ? <><span className="project-switcher-label"><strong>{selectedSpace.name}</strong><span>{projectName(selectedSpace)}</span></span><ChevronDown size={14} /></> : null}
    </button>
    {open ? <ProjectPicker key={selectedSpace.engagementId} spaces={spaces} selectedSpace={selectedSpace} attention={attention} onClose={() => setOpen(false)} onSelect={id => { setOpen(false); onSelect(id); }} onSettings={() => { setOpen(false); onSettings(); }} /> : null}
  </>;
}

function ProjectPicker({ spaces, selectedSpace, attention, onClose, onSelect, onSettings }: {
  spaces: ClientSpaceEntry[]; selectedSpace: ClientSpaceEntry; attention: Record<string, number>;
  onClose: () => void; onSelect: (id: string) => void; onSettings: () => void;
}) {
  const [group, setGroup] = useState(groupKey(selectedSpace));
  const [search, setSearch] = useState('');
  const groups = [...new Map(spaces.map(space => [groupKey(space), space])).values()];
  const client = groups.find(space => groupKey(space) === group);
  const projects = spaces.filter(space => groupKey(space) === group && projectName(space).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  return <Modal title="Projects" description="Choose a project in your client workspace." className="project-picker-modal" onClose={onClose}>
    <div className="project-picker-controls">
      {groups.length > 1 ? <label className="field-label">Client workspace<select aria-label="Client workspace" value={group} onChange={event => { setGroup(event.target.value); setSearch(''); }}>{groups.map(space => <option key={groupKey(space)} value={groupKey(space)}>{space.name} · {space.workspaceName}</option>)}</select></label> : <p className="project-picker-scope"><strong>{client?.name}</strong><span>{client?.workspaceName}</span></p>}
      <label className="project-picker-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Search projects" placeholder="Find a project…" value={search} onChange={event => setSearch(event.target.value)} /></label>
    </div>
    <nav className="project-picker-list" aria-label="Projects">{projects.map(space => <a key={space.engagementId} aria-label={`${projectName(space)} project`} aria-current={space.engagementId === selectedSpace.engagementId ? 'page' : undefined} href={`/?${new URLSearchParams({ engagement: space.engagementId, view: 'overview' })}`} onClick={event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); onSelect(space.engagementId);
    }}><FolderKanban size={18} aria-hidden="true" /><span><strong>{projectName(space)}</strong><small>{space.engagementId === selectedSpace.engagementId ? 'Current project' : space.name}</small></span>{space.engagementId === selectedSpace.engagementId ? <Check size={17} aria-label="Selected" /> : null}</a>)}</nav>
    {!projects.length ? <p className="project-picker-empty" role="status">No projects match “{search}”.</p> : null}
    <div className="project-picker-footer"><span>{client && attention[client.id] ? `${attention[client.id]} unread or actionable items in this client workspace` : 'Access is managed separately for each project.'}</span><button type="button" className="button secondary" onClick={onSettings}>Manage projects</button></div>
  </Modal>;
}
