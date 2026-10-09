import { useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, ChevronRight, CircleAlert, CirclePause, SquareTerminal } from 'lucide-react';
import { ApiError } from './api';
import { harnessNotConfigured, useHarnessSessions } from './harness-api';
import { navigationPreview } from './navigation-preview';

export function MyWorkNavigation({ engagementId, actorId, selectedSessionId, active, compact, rail = false, onOpen, onBrowse }: {
  engagementId: string; actorId: string; selectedSessionId: string | null; active: boolean;
  compact: boolean; rail?: boolean; onBrowse: () => void;
  onOpen: (sessionId: string | null, approvalId?: string) => void;
}) {
  const query = useHarnessSessions(engagementId, actorId);
  const [availability, setAvailability] = useState<{ engagementId: string; actorId: string; error: Error | null }>();
  useEffect(() => {
    if (!query.isPending) setAvailability({ engagementId, actorId, error: query.error });
  }, [engagementId, actorId, query.isPending, query.error]);
  // A no-data error becomes pending again during polling. Keep its settled
  // message until a fresh result arrives, without carrying it across owners or engagements.
  const error = query.error ?? (query.isPending && availability?.engagementId === engagementId && availability.actorId === actorId ? availability.error : null);
  const [expansion, setExpansion] = useState<boolean>();
  const expanded = expansion ?? (!compact || active);
  const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
  const unconfigured = harnessNotConfigured(error);
  const sessions = denied || unconfigured ? [] : (query.data ?? []).filter(session => session.ownerId === actorId && (session.status !== 'archived' || session.id === selectedSessionId))
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const needsAttention = (session: (typeof sessions)[number]) => (session.pendingApprovalCount ?? (session.status === 'waiting-approval' ? 1 : 0)) > 0;
  const needsYou = sessions.filter(needsAttention).length;
  const preview = navigationPreview(sessions, selectedSessionId, needsAttention);
  const href = (id: string | null, approvalId?: string) => `/?${new URLSearchParams({ engagement: engagementId, view: 'work', channel: '' })}${id ? `#${new URLSearchParams({ session: id, ...(approvalId ? { approval: approvalId } : {}) })}` : ''}`;
  if (rail) return <nav className="my-work-navigation rail-collection" aria-label="My work"><a id="nav-work" className={`nav-item ${active ? 'active' : ''}`} aria-label="My work home" data-nav-hint="My work" aria-current={active ? 'page' : undefined} href={href(null)} onClick={event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); onOpen(null);
  }}><SquareTerminal size={18} aria-hidden="true" />{needsYou > 0 && !error ? <span className="nav-count session-attention-count" aria-label={`${needsYou} sessions need you`}>{needsYou}</span> : null}</a></nav>;
  return <nav className="my-work-navigation nav-collection" aria-label="My work">
    <div className={`nav-collection-heading ${active ? 'is-active' : ''}`}>
      <button type="button" className="icon-button nav-collection-toggle" aria-label={expanded ? 'Collapse My work sessions' : 'Expand My work sessions'} aria-expanded={expanded} aria-controls="my-work-session-links" onClick={() => setExpansion(!expanded)}>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
      <a id="nav-work" className="nav-collection-home" href={href(null)} aria-label="My work home" aria-current={active && !selectedSessionId ? 'page' : undefined} onClick={event => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); onOpen(null);
      }}><span>My work</span>{needsYou > 0 && !error ? <span className="nav-count session-attention-count" aria-label={`${needsYou} sessions need you`}>{needsYou}</span> : <span className="nav-collection-count" aria-label={`${sessions.length} private sessions`}>{sessions.length}</span>}</a>
    </div>
    <div id="my-work-session-links" className="session-nav-children" hidden={!expanded}>
      {query.isPending && !error ? <p className="session-nav-message" role="status">Loading sessions…</p> : null}
      {unconfigured ? <p className="session-nav-message">Private coding sessions are not configured for this installation.</p> : error ? <div className="session-nav-message"><span>{denied ? 'Sessions unavailable.' : sessions.length ? 'Session status could not refresh. These are the last known sessions.' : 'Sessions could not load.'}</span><button type="button" className="text-button" onClick={() => { void query.refetch(); }}>Retry</button></div> : null}
      {preview.map(session => {
        const selected = active && session.id === selectedSessionId;
        const waiting = needsAttention(session);
        const status = error ? 'Last known' : waiting ? 'Needs you' : session.status === 'running' ? 'Working' : session.status === 'failed' ? 'Failed' : session.status === 'interrupted' ? 'Stopped' : session.status === 'archived' ? 'Archived' : '';
        return <a key={session.id} className={`session-nav-item ${selected ? 'is-current' : ''} ${waiting && !error ? 'needs-attention' : ''}`} href={href(session.id, waiting ? session.pendingApprovalId : undefined)} aria-current={selected ? 'page' : undefined} title={`${session.title}${status ? ` · ${status}` : ''}`} onClick={event => {
          if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault(); onOpen(session.id, waiting ? session.pendingApprovalId : undefined);
        }}>
          {waiting ? <CirclePause size={14} aria-hidden="true" /> : session.status === 'failed' ? <CircleAlert size={14} aria-hidden="true" /> : <span className={`session-nav-dot ${session.status === 'running' ? 'is-running' : ''}`} aria-hidden="true" />}
          <span className="session-nav-title">{session.title}</span>
          {status ? <small>{status}</small> : null}
        </a>;
      })}
      {!query.isPending && !error && !sessions.length ? <p className="session-nav-message">Your sessions will appear here.</p> : null}
      {sessions.length > preview.length ? <a className="nav-collection-more" href={`${href(null)}#sessions=all`} onClick={event => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onBrowse(); }}>All sessions <span>{sessions.length}</span><ArrowRight size={13} aria-hidden="true" /></a> : null}
    </div>
    <span className="sr-only" role="status" aria-live="polite">{!error && needsYou > 0 ? `${needsYou} ${needsYou === 1 ? 'session needs' : 'sessions need'} your attention in My work.` : ''}</span>
  </nav>;
}
