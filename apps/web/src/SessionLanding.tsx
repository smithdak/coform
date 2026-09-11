import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, MessageSquare, Search, ShieldCheck } from 'lucide-react';
import type { HarnessSession } from '@coform/contracts';
import { dateTime, ErrorNotice } from './components';
import { providerName } from './HarnessConnections';
import './session-history.css';

const statusName: Record<HarnessSession['status'], string> = { idle: 'Ready', running: 'Working', 'waiting-approval': 'Needs your response', interrupted: 'Interrupted', failed: 'Failed', archived: 'Archived' };

export interface SessionHistoryState { search: string; limit: number; selectedId: string | null; returnToHistory: boolean; archivedOpen: boolean }
export const newSessionHistory = (): SessionHistoryState => ({ search: '', limit: 8, selectedId: null, returnToHistory: false, archivedOpen: false });

const needsResponse = (session: HarnessSession) => (session.pendingApprovalCount ?? 0) > 0 || session.status === 'waiting-approval';

export function SessionLanding({ sessions, loading, error, onRetry, onSelect, children, browseAll = false, historyState }: { sessions: HarnessSession[]; loading: boolean; error?: string | undefined; onRetry: () => void; onSelect: (id: string) => void; children: ReactNode; browseAll?: boolean | undefined; historyState?: SessionHistoryState }) {
  const [history] = useState(() => historyState ?? newSessionHistory());
  const [search, setSearch] = useState(history.search);
  const [limit, setLimit] = useState(history.limit);
  const landing = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const wasBrowsing = useRef(false);
  const focusHistory = useRef(false);
  const firstAddedRow = useRef<number | null>(null);
  useEffect(() => {
    if (browseAll && !wasBrowsing.current) focusHistory.current = true;
    if (!browseAll) focusHistory.current = false;
    wasBrowsing.current = browseAll;
    if (!loading && !error && history.selectedId) {
      const selected = landing.current?.querySelector<HTMLButtonElement>(`[data-session-id="${CSS.escape(history.selectedId)}"]`);
      history.selectedId = null;
      if (selected) {
        focusHistory.current = false;
        const archive = selected.closest<HTMLDetailsElement>('details.session-archived');
        if (archive) { history.archivedOpen = true; archive.open = true; }
        selected.focus({ preventScroll: true });
        selected.scrollIntoView({ block: 'nearest' });
      } else if (!browseAll) {
        landing.current?.querySelector<HTMLElement>('h2[tabindex]')?.focus({ preventScroll: true });
      }
    }
    if (focusHistory.current && !loading && !error && heading.current) {
      focusHistory.current = false;
      heading.current.focus({ preventScroll: true });
      heading.current.scrollIntoView({ block: 'start' });
    }
  }, [browseAll, loading, error, history]);
  useEffect(() => {
    if (firstAddedRow.current === null) return;
    rows.current?.querySelectorAll<HTMLButtonElement>('.session-recent-row')[firstAddedRow.current]?.focus();
    firstAddedRow.current = null;
  }, [limit]);
  const visible = sessions.filter(session => session.status !== 'archived');
  const archived = sessions.filter(session => session.status === 'archived');
  const attention = visible.filter(needsResponse);
  const recent = visible.filter(session => !needsResponse(session)).slice(0, 6);
  const query = search.trim().toLocaleLowerCase();
  const matching = visible.filter(session => query === 'needs you' ? needsResponse(session) : `${session.title} ${session.provider} ${providerName(session.provider)} ${session.status} ${needsResponse(session) ? 'Needs you Needs your response' : statusName[session.status]}`.toLocaleLowerCase().includes(query));
  function changeSearch(value: string) { history.search = value; history.limit = 8; setSearch(value); setLimit(8); firstAddedRow.current = null; }
  function row(session: HarnessSession) {
    return <button type="button" className="session-recent-row" key={session.id} data-session-id={session.id} onClick={() => { history.selectedId = session.id; history.returnToHistory = browseAll; onSelect(session.id); }} aria-label={`Open session ${session.title}`}>
      {needsResponse(session) ? <ShieldCheck size={17} /> : <MessageSquare size={17} />}
      <span className="session-recent-copy"><strong>{session.title}</strong><span>{providerName(session.provider)} · {needsResponse(session) ? 'Needs your response' : statusName[session.status]}</span></span>
      <time dateTime={session.updatedAt}>{dateTime(session.updatedAt)}</time><ArrowUpRight size={15} />
    </button>;
  }
  return <div ref={landing} className="session-landing">
    {!browseAll ? children : null}
    <div className="session-landing-history">
      {browseAll ? <h2 id="session-history-heading" className="session-history-heading" ref={heading} tabIndex={-1}>All sessions</h2> : null}
      {loading ? <p className="field-help" role="status">Loading your sessions…</p> : error ? <ErrorNotice message={error} retry={onRetry} /> : <>
        {attention.length ? <section aria-label="Sessions needing your response" className={browseAll ? 'session-history-attention' : undefined}><h2>Needs you <span>{attention.length}</span></h2>{browseAll ? <button type="button" className="text-button" aria-label="Show sessions needing your response" onClick={() => { changeSearch('needs you'); input.current?.focus(); }}>Show sessions<ArrowUpRight size={14} aria-hidden="true" /></button> : attention.map(row)}</section> : null}
        {browseAll ? <section className="session-history-results" aria-label="Session history">
          <div className="session-history-toolbar"><label className="session-history-search"><Search size={16} aria-hidden="true" /><span className="sr-only">Search sessions</span><input ref={input} type="search" value={search} onChange={event => changeSearch(event.target.value)} placeholder="Search title, agent, or status" /></label>{search ? <button type="button" className="text-button" onClick={() => { changeSearch(''); input.current?.focus(); }}>Clear search</button> : null}</div>
          <p className="session-history-count" role="status">{query ? `${matching.length} matching ${matching.length === 1 ? 'session' : 'sessions'}` : `${visible.length} ${visible.length === 1 ? 'session' : 'sessions'}`} · {Math.min(limit, matching.length)} shown</p>
          <div ref={rows}>{matching.slice(0, limit).map(row)}</div>
          {!matching.length ? <p className="field-help">{query ? 'No sessions match this search.' : archived.length ? 'Your sessions are archived. Open one below to review or restore it.' : 'Your sessions stay private. Choose New session to begin.'}</p> : null}
          {matching.length > limit ? <button type="button" className="button secondary session-history-more" onClick={() => { firstAddedRow.current = limit; history.limit = limit + 8; setLimit(history.limit); }}>Show more sessions <span>({matching.length - limit} remaining)</span></button> : null}
        </section> : <section aria-label="Recent sessions"><h2>Recent sessions</h2>{recent.length ? recent.map(row) : <p className="field-help">{attention.length ? 'Your other sessions will appear here.' : 'Your sessions stay private. Start one above, then return to it from the workspace sidebar.'}</p>}</section>}
        {archived.length ? <details className="session-archived" open={history.archivedOpen} onToggle={event => { history.archivedOpen = event.currentTarget.open; }}><summary>Archived sessions <span>{archived.length}</span></summary>{archived.map(row)}</details> : null}
      </>}
    </div>
  </div>;
}
