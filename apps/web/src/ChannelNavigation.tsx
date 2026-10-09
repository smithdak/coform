import { useState } from 'react';
import { ChevronDown, ChevronRight, Hash, LockKeyhole, Plus } from 'lucide-react';
import type { EngagementData } from './api';
import { Modal } from './components';
import { navigationPreview } from './navigation-preview';

export function ChannelNavigation({ data, engagementId, selectedId, active, compact, rail = false, onOpen, onManage }: {
  data?: EngagementData | undefined; engagementId: string; selectedId?: string | undefined; active: boolean; compact: boolean; rail?: boolean;
  onOpen: (id: string) => void; onManage: () => void;
}) {
  const [picker, setPicker] = useState(false);
  const [expansion, setExpansion] = useState<boolean>();
  const [showAll, setShowAll] = useState(false);
  const expanded = expansion ?? (!compact || active);
  const channels = (data?.channels ?? []).filter(item => !item.archivedAt);
  const visible = showAll ? channels : navigationPreview(channels, active ? selectedId : null);
  if (rail) return <nav className="channel-navigation rail-collection" aria-label="Channels"><button type="button" className={`nav-item ${active ? 'active' : ''}`} aria-label="Browse channels" data-nav-hint="Channels" aria-haspopup="dialog" aria-expanded={picker} onClick={() => setPicker(true)} disabled={!data}><Hash size={18} aria-hidden="true" /></button>
    {picker ? <Modal title="Channels" className="channel-picker-modal" onClose={() => setPicker(false)}><nav className="channel-picker-list" aria-label="Project channels">{channels.map(item => <a key={item.id} className="nav-item" href={`/?${new URLSearchParams({ engagement: engagementId, view: 'conversation', channel: item.id })}`} aria-current={active && selectedId === item.id ? 'page' : undefined} onClick={event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); setPicker(false); onOpen(item.id);
    }}>{item.visibility === 'client' ? <LockKeyhole size={16} /> : <Hash size={17} />}<span>{item.name.replace(/^#/, '')}</span></a>)}</nav>{!channels.length ? <p className="project-picker-empty">No channels available.</p> : null}<div className="project-picker-footer"><button className="button secondary" onClick={() => { setPicker(false); onManage(); }}>Manage channels</button></div></Modal> : null}
  </nav>;
  return <nav className="channel-navigation nav-collection" aria-label="Channels">
    <div className={`nav-collection-heading ${active ? 'is-active' : ''}`}>
      <button type="button" className="nav-collection-home channel-collection-toggle" aria-label={expanded ? 'Collapse channels' : 'Expand channels'} aria-expanded={expanded} aria-controls="shared-channel-links" onClick={() => setExpansion(!expanded)}>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<span>Channels</span><span className="nav-collection-count">{channels.length}</span>
      </button>
      <button type="button" className="icon-button nav-collection-toggle" aria-label="Manage channels" title="Manage channels" onClick={onManage} disabled={!data}><Plus size={15} /></button>
    </div>
    <div id="shared-channel-links" className="channel-nav" hidden={!expanded}>
      {visible.map(item => <a key={item.id} className={`nav-item ${active && selectedId === item.id ? 'channel-selected' : ''}`} href={`/?${new URLSearchParams({ engagement: engagementId, view: 'conversation', channel: item.id })}`} title={item.name.replace(/^#/, '')} aria-current={active && selectedId === item.id ? 'page' : undefined} onClick={event => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); onOpen(item.id);
      }}>{item.visibility === 'client' ? <LockKeyhole size={16} /> : <Hash size={17} />}<span>{item.name.replace(/^#/, '')}</span></a>)}
      {channels.length > 3 ? <button type="button" className="nav-collection-more" onClick={() => setShowAll(value => !value)}>{showAll ? 'Show fewer channels' : `Show all ${channels.length} channels`}</button> : null}
      {data && !channels.length ? <button type="button" className="nav-collection-more" onClick={onManage}>Browse or create a channel</button> : null}
    </div>
  </nav>;
}
