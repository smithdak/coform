import { useState } from 'react';
import { ChevronDown, ChevronRight, Hash, LockKeyhole, Plus } from 'lucide-react';
import type { EngagementData } from './api';
import { navigationPreview } from './navigation-preview';

export function ChannelNavigation({ data, engagementId, selectedId, active, compact, onOpen, onManage }: {
  data?: EngagementData | undefined; engagementId: string; selectedId?: string | undefined; active: boolean; compact: boolean;
  onOpen: (id: string) => void; onManage: () => void;
}) {
  const [expansion, setExpansion] = useState<boolean>();
  const [showAll, setShowAll] = useState(false);
  const expanded = expansion ?? (!compact || active);
  const channels = (data?.channels ?? []).filter(item => !item.archivedAt);
  const visible = showAll ? channels : navigationPreview(channels, active ? selectedId : null);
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
