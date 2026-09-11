import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, CornerDownLeft, FileText, Hash, LayoutList, Search } from 'lucide-react';
import type { Channel, SharedDocument, WorkItem } from '@coform/contracts';
import type { EngagementData } from './api';
import { Modal, statusLabels } from './components';

type Result = { id: string; label: string; detail: string; kind: 'work' | 'document' | 'channel'; select: () => void };

export function WorkspaceSearch({ data, onClose, onWork, onDocument, onChannel }: {
  data: EngagementData;
  onClose: () => void;
  onWork: (work: WorkItem) => void;
  onDocument: (document: SharedDocument) => void;
  onChannel: (channel: Channel) => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const results = useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const matches = (value: string) => words.every((word) => value.toLocaleLowerCase().includes(word));
    const channels: Result[] = data.channels.filter((channel) => matches(`${channel.name} ${channel.description}`)).map((channel) => ({ id: channel.id, label: channel.name.replace(/^#/, ''), detail: channel.archivedAt ? 'Channel · archived' : 'Channel', kind: 'channel', select: () => onChannel(channel) }));
    const documents: Result[] = data.documents.filter((document) => matches(document.title)).map((document) => ({ id: document.id, label: document.title, detail: document.acceptedArtifactId ? 'Document · accepted version available' : 'Document · working draft', kind: 'document', select: () => onDocument(document) }));
    const work: Result[] = data.workItems.filter((item) => matches(`${item.title} ${item.id} ${statusLabels[item.status]}`)).map((item) => ({ id: item.id, label: item.title, detail: `Task · ${statusLabels[item.status]}`, kind: 'work', select: () => onWork(item) }));
    return words.length ? [...work, ...documents, ...channels].slice(0, 40) : [...channels, ...documents.slice(0, 5), ...work.slice(0, 5)];
  }, [data, query, onWork, onDocument, onChannel]);
  const activeIndex = Math.min(active, Math.max(0, results.length - 1));
  useEffect(() => { document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' }); }, [activeIndex, listId]);
  const choose = (result: Result) => { onClose(); result.select(); };

  return <Modal title="Search this client" onClose={onClose} className="command-modal">
    <div className="command-search"><Search size={20} /><input autoFocus type="search" role="combobox" aria-label="Search tasks, documents, and channels" aria-expanded="true" aria-autocomplete="list" aria-controls={listId} aria-activedescendant={results.length ? `${listId}-${activeIndex}` : undefined} placeholder="Search tasks, documents, and channels…" value={query} onChange={(event) => { setQuery(event.target.value); setActive(0); }} onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive((value) => results.length ? (Math.min(value, results.length - 1) + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length : 0); }
      if (event.key === 'Enter' && results[activeIndex]) { event.preventDefault(); choose(results[activeIndex]); }
    }} /></div>
    <p className="command-scope">{data.engagement.name}<span role="status">{query.trim() ? `${results.length}${results.length === 40 ? '+' : ''} results` : 'Quick navigation'}</span></p>
    <div id={listId} role="listbox" aria-label="Search results" className="command-results">
      {results.map((result, index) => {
        const Icon = result.kind === 'channel' ? Hash : result.kind === 'document' ? FileText : LayoutList;
        return <div key={`${result.kind}-${result.id}`} id={`${listId}-${index}`} role="option" aria-selected={activeIndex === index} className={`command-result ${activeIndex === index ? 'command-result-active' : ''}`} onPointerMove={() => setActive(index)} onClick={() => choose(result)}><span className="command-result-icon"><Icon size={18} /></span><span className="command-result-copy"><strong>{result.label}</strong><span>{result.detail}</span></span>{activeIndex === index ? <CornerDownLeft size={15} /> : null}</div>;
      })}
      {!results.length ? <div className="empty-state"><h3>No matches found</h3><p>Try a different title or channel name. Search covers items you can access in this client space.</p></div> : null}
    </div>
    <div className="command-footer"><span><kbd><ArrowUp size={12} /></kbd><kbd><ArrowDown size={12} /></kbd> Navigate</span><span><kbd>Enter</kbd> Open</span><span><kbd>Esc</kbd> Close</span></div>
  </Modal>;
}
