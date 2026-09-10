import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Bot, ChevronRight, Code2, FileCode2, GitBranch, ListTree, MessageSquare, Plus, Search, Settings2, ShieldCheck, Square, Terminal, X } from 'lucide-react';
import { HarnessCreateSessionSchema, HarnessSessionSchema, type Actor, type HarnessApproval, type HarnessCatalog, type HarnessEvent, type HarnessSession, type HarnessSessionDetail, type WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, ErrorNotice, Loading } from './components';
import { creationRecovery } from './creation-recovery';
import { harnessPath, harnessTranscript, harnessTrajectory, mergeHarnessDetails, readHarnessDetail, sessionPath, useHarnessCatalog, useHarnessSession, useHarnessSessions, type TrajectoryNode } from './harness-api';
import { useHarnessCommand } from './harness-command';
import { HarnessConnections, providerName } from './HarnessConnections';
import { ExecutionAllowance } from './Budget';
import { ResizablePanel } from './ResizablePanel';
import { AgentMessage } from './AgentMessage';
import './work-sessions.css';

const Delivery = lazy(() => import('./Delivery').then(module => ({ default: module.CodeView })));
const statusName: Record<HarnessSession['status'], string> = { idle: 'Ready', running: 'Working', 'waiting-approval': 'Needs your response', interrupted: 'Interrupted', failed: 'Failed', archived: 'Archived' };
interface WorkSessionsProps {
  data: EngagementData; actor: Actor; onNotice: (message: string) => void; onSelectWork: (work: WorkItem) => void;
  selectedSessionId?: string | null; selectedApprovalId?: string | null; onSelectSession: (id: string | null) => void; onOpenSettings?: () => void;
}

export function WorkSessions(props: WorkSessionsProps) {
  return <ScopedWorkSessions key={`${props.actor.id}:${props.data.engagement.id}`} {...props} />;
}
function ScopedWorkSessions({ data, actor, onNotice, onSelectWork, selectedSessionId, selectedApprovalId, onSelectSession, onOpenSettings }: WorkSessionsProps) {
  const list = useHarnessSessions(data.engagement.id, actor.id);
  const catalog = useHarnessCatalog(data.engagement.id, actor.id);
  const [filter, setFilter] = useState('');
  const [mode, setMode] = useState<'session' | 'new' | 'connections' | 'delivery'>('session');
  const [mobileList, setMobileList] = useState(!selectedSessionId);
  const sessions = list.error ? [] : [...(list.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const selected = selectedSessionId ? sessions.find(session => session.id === selectedSessionId) : sessions[0];
  const visible = sessions.filter(session => `${session.title} ${providerName(session.provider)} ${statusName[session.status]}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase().trim()));
  useEffect(() => { if (selectedSessionId) { setMode('session'); setMobileList(false); } }, [selectedSessionId]);
  function select(id: string) { onSelectSession(id); setMode('session'); setMobileList(false); }
  function create() { setMode('new'); setMobileList(false); }
  function secondary(next: 'connections' | 'delivery') { setMode(next); setMobileList(false); }
  return <div className="work-sessions" data-mobile-view={mobileList ? 'list' : 'session'}>
    <aside className="session-rail" aria-label="Work sessions"><div className="session-rail-header"><h2>Sessions</h2><button type="button" className="icon-button" aria-label="New session" title="New session" onClick={create}><Plus size={18} /></button></div>
      <label className="session-search"><Search size={15} /><input type="search" aria-label="Search sessions" placeholder="Search sessions" value={filter} onChange={event => setFilter(event.target.value)} /></label>
      <div className="session-list">{list.isPending ? <p className="session-list-empty" role="status">Loading sessions…</p> : list.error ? <ErrorNotice message={errorMessage(list.error)} retry={() => { void list.refetch(); }} /> : visible.length ? visible.map(session => <button type="button" key={session.id} className="session-list-item" aria-current={selected?.id === session.id && mode === 'session' ? 'page' : undefined} onClick={() => select(session.id)}><strong>{session.title}</strong><span><span>{providerName(session.provider)}</span><span>{statusName[session.status]}</span></span><span><time dateTime={session.updatedAt}>{dateTime(session.updatedAt)}</time></span></button>) : <p className="session-list-empty">{filter.trim() ? 'No sessions match this search.' : 'Your coding sessions will appear here.'}{filter.trim() ? <button type="button" className="text-button" onClick={() => setFilter('')}>Clear search</button> : null}</p>}</div>
      <div className="session-rail-footer"><button type="button" onClick={() => secondary('connections')}><Bot size={16} />Agent connections</button><button type="button" onClick={() => secondary('delivery')}><GitBranch size={16} />Delivery & verification</button>{onOpenSettings ? <button type="button" onClick={onOpenSettings}><Settings2 size={16} />Settings</button> : null}</div>
    </aside>
    <div className="session-main">
      {mode !== 'session' ? <header className="session-header"><button type="button" className="text-button" onClick={() => { setMode('session'); setMobileList(true); }}><ArrowLeft size={16} />Back to sessions</button></header> : null}
      {mode === 'connections' ? <div className="session-secondary session-connections-view"><HarnessConnections engagementId={data.engagement.id} actorId={actor.id} /></div>
        : mode === 'delivery' ? <div className="session-secondary"><Suspense fallback={<Loading text="Opening delivery records…" />}><Delivery data={data} actor={actor} onNotice={onNotice} onSelectWork={onSelectWork} /></Suspense></div>
        : mode === 'new' ? catalog.isPending ? <Loading text="Loading session options…" /> : catalog.error ? <ErrorNotice message={errorMessage(catalog.error)} retry={() => { void catalog.refetch(); }} /> : <NewSession key={`${data.engagement.id}:${actor.id}`} catalog={catalog.data} engagementId={data.engagement.id} actorId={actor.id} onConnected={() => secondary('connections')} onCreated={select} />
        : list.isPending ? <Loading text="Loading sessions…" /> : list.error ? <div className="session-empty"><ErrorNotice message={errorMessage(list.error)} retry={() => { void list.refetch(); }} /></div>
        : selected ? <SessionWorkspace key={`${actor.id}:${selected.id}`} sessionId={selected.id} selectedApprovalId={selectedApprovalId} engagementId={data.engagement.id} actor={actor} catalog={catalog.error ? undefined : catalog.data} onBack={() => setMobileList(true)} onConnections={() => secondary('connections')} />
        : <div className="session-empty"><h2>{selectedSessionId ? 'Session unavailable' : 'What do you want to work on?'}</h2><p>{selectedSessionId ? 'This session is not in your current authorized session list. Select another session or refresh your access.' : 'Start a session in a registered project with Codex or Claude Code. Your prompts, agent output, tools, and decisions stay together in its trajectory.'}</p><div className="session-empty-actions"><button type="button" className="button primary" onClick={create}><Plus size={16} />New session</button><button type="button" className="button secondary" onClick={() => secondary('connections')}>Connect an agent</button></div></div>}
    </div>
  </div>;
}

function NewSession({ catalog, engagementId, actorId, onConnected, onCreated }: { catalog: HarnessCatalog; engagementId: string; actorId: string; onConnected: () => void; onCreated: (id: string) => void }) {
  const client = useQueryClient();
  const [draft] = useState(() => creationRecovery({ actorId, engagementId, form: 'harness:new-session-draft' }, () => ({ title: '', connectionId: '', projectId: '', model: '' })));
  const [, redraw] = useState(0);
  const update = (key: keyof typeof draft, value: string) => { draft[key] = value; redraw(n => n + 1); };
  const connection = catalog.connections.find(item => item.id === draft.connectionId);
  const command = useHarnessCommand<{ session: HarnessSession }>(actorId, engagementId, 'new-session', async (result, isCurrent) => {
    const session = HarnessSessionSchema.parse(result.session);
    if (session.scope.engagementId !== engagementId || session.ownerId !== actorId) throw new Error('The created session does not match this account and engagement.');
    const key = ['harness-sessions', engagementId, actorId];
    await client.getQueryCache().find({ queryKey: key, exact: true })?.promise?.catch(() => undefined);
    const before = client.getQueryState(key)?.dataUpdateCount ?? 0;
    await client.invalidateQueries({ queryKey: key }, { cancelRefetch: false, throwOnError: true });
    const after = client.getQueryState(key);
    if (!after || after.status !== 'success' || after.fetchStatus !== 'idle' || after.dataUpdateCount <= before) throw new Error('A fresh authorized session list is not available yet.');
    if (!isCurrent()) return false;
    draft.title = ''; draft.connectionId = ''; draft.projectId = ''; draft.model = ''; onCreated(session.id);
  });
  const valid = catalog.available && connection && connection.status === 'ready' && catalog.projects.some(project => project.id === draft.projectId) && draft.title.trim() && (!draft.model || connection.models.some(model => model.id === draft.model));
  return <div className="session-new"><h2>New session</h2><p>Choose the project and connected agent. Creating a session does not send a prompt or start execution.</p>
    {!catalog.available ? <p className="info-notice">{catalog.message ?? 'The harness is not available. Check agent connections and the installation service.'}</p> : null}
    <form className="stack-form" onSubmit={event => { event.preventDefault(); if (!valid || command.locked) return; const body = HarnessCreateSessionSchema.parse({ title: draft.title, connectionId: draft.connectionId, projectId: draft.projectId, ...(draft.model ? { model: draft.model } : {}) }); void command.perform(`${harnessPath(engagementId)}/sessions`, body); }}>
      <fieldset disabled={command.locked}><label>Session title<input autoFocus maxLength={160} required value={draft.title} onChange={event => update('title', event.target.value)} placeholder="What are you working on?" /></label>
        <label>Project<select required value={draft.projectId} onChange={event => update('projectId', event.target.value)}><option value="">Choose a registered project</option>{catalog.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
        <label>Coding agent<select required value={draft.connectionId} onChange={event => { update('connectionId', event.target.value); update('model', ''); }}><option value="">Choose a connection</option>{catalog.connections.map(item => <option key={item.id} value={item.id} disabled={item.status !== 'ready'}>{item.name} · {providerName(item.provider)}{item.status !== 'ready' ? ' · not connected' : ''}</option>)}</select></label>
        {connection?.models.length ? <label>Model<select value={draft.model} onChange={event => update('model', event.target.value)}><option value="">Use connection default</option>{connection.models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label> : null}
      </fieldset>
      {!catalog.projects.length ? <p className="field-help">An installation operator must register a project before a session can be created.</p> : null}
      {!catalog.connections.some(item => item.status === 'ready') ? <p className="field-help">Connect a coding agent before creating the session. <button className="text-button" type="button" onClick={onConnected}>Manage agent connections</button></p> : null}
      <CommandFeedback command={command} />
      {!command.locked ? <button type="submit" className="button primary" disabled={!valid}>Create session<ArrowUp size={15} /></button> : command.pending ? <p role="status">Recording session…</p> : null}
    </form>
  </div>;
}

function SessionWorkspace({ sessionId, selectedApprovalId, engagementId, actor, catalog, onBack, onConnections }: { sessionId: string; selectedApprovalId?: string | null | undefined; engagementId: string; actor: Actor; catalog?: HarnessCatalog | undefined; onBack: () => void; onConnections: () => void }) {
  const client = useQueryClient();
  const query = useHarnessSession(engagementId, actor.id, sessionId);
  const [traceOpen, setTraceOpen] = useState(() => window.innerWidth >= 1300);
  const traceToggle = useRef<HTMLButtonElement>(null);
  const [selectedEventId, setSelectedEventId] = useState<string>();
  const [earlierPending, setEarlierPending] = useState(false);
  const [earlierError, setEarlierError] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const focusedApproval = useRef<string | null>(null);
  const [showLatest, setShowLatest] = useState(false);
  const detail = query.error ? undefined : query.data;
  const session = detail?.session;
  useEffect(() => {
    if (!session || session.ownerId !== actor.id) return;
    client.setQueryData<HarnessSession[]>(['harness-sessions', engagementId, actor.id], current => current?.map(item =>
      item.id === session.id && item.revision <= session.revision ? session : item));
  }, [client, engagementId, actor.id, session]);
  useEffect(() => {
    if (!selectedApprovalId || focusedApproval.current === selectedApprovalId) return;
    const request = scroll.current?.querySelector<HTMLElement>(`[data-approval-id="${CSS.escape(selectedApprovalId)}"]`);
    if (request) { focusedApproval.current = selectedApprovalId; request.scrollIntoView({ block: 'nearest' }); request.focus(); }
  }, [selectedApprovalId, detail?.approvals]);
  const owner = session?.ownerId === actor.id && actor.kind === 'human';
  const [draft] = useState(() => creationRecovery({ actorId: actor.id, engagementId, form: `harness:prompt:${sessionId}` }, () => ({ text: '', runtimeSeconds: 300 })));
  const [, redraw] = useState(0);
  async function refresh() {
    const key = ['harness-session', engagementId, actor.id, sessionId];
    await client.getQueryCache().find({ queryKey: key, exact: true })?.promise?.catch(() => undefined);
    const before = client.getQueryState(key)?.dataUpdateCount ?? 0;
    const result = await query.refetch({ cancelRefetch: false }); if (result.error) throw result.error;
    const after = client.getQueryState(key);
    if (!after || after.fetchStatus !== 'idle' || after.dataUpdateCount <= before) throw new Error('A fresh authorized session result is not available yet.');
    void client.invalidateQueries({ queryKey: ['harness-sessions', engagementId, actor.id] }, { cancelRefetch: false });
  }
  const prompt = useHarnessCommand<{ session: HarnessSession; turnId: string }>(actor.id, engagementId, `prompt:${sessionId}`, async (result, isCurrent) => {
    if (result.session.id !== sessionId || !result.turnId) throw new Error('The turn receipt does not match this session.');
    await refresh(); if (!isCurrent()) return false;
    draft.text = ''; redraw(n => n + 1);
  });
  const interrupt = useHarnessCommand<{ session: HarnessSession }>(actor.id, engagementId, `interrupt:${sessionId}`, async result => { if (result.session.id !== sessionId) throw new Error('The interruption receipt does not match.'); await refresh(); });
  const messages = useMemo(() => harnessTranscript(detail?.events ?? []), [detail?.events]);
  useEffect(() => {
    const element = scroll.current; if (!element) return;
    if (pinned.current) { element.scrollTop = element.scrollHeight; setShowLatest(false); }
    else setShowLatest(true);
  }, [detail?.lastSequence]);
  async function loadEarlier() {
    if (!detail || earlierPending) return;
    setEarlierPending(true); setEarlierError('');
    try {
      const page = readHarnessDetail(await api<unknown>(`${sessionPath(engagementId, sessionId)}?before=${detail.firstSequence}`), engagementId, sessionId);
      // A denied current read must not be replaced by a delayed historical page.
      const key = ['harness-session', engagementId, actor.id, sessionId];
      if (client.getQueryState(key)?.status !== 'error') client.setQueryData<HarnessSessionDetail>(key, current => mergeHarnessDetails(current, page, 'before'));
    } catch (cause) { setEarlierError(errorMessage(cause)); }
    finally { setEarlierPending(false); }
  }
  if (query.isPending) return <Loading text="Loading this session’s trajectory…" />;
  if (query.error || !detail || !session) return <div className="session-empty"><ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /><button type="button" className="text-button" onClick={onBack}><ArrowLeft size={15} />Back to sessions</button></div>;
  const connection = catalog?.connections.find(item => item.id === session.connectionId);
  const project = catalog?.projects.find(item => item.id === session.projectId);
  const canSend = owner && !['running', 'waiting-approval', 'archived'].includes(session.status) && connection?.status === 'ready' && catalog?.available;
  const selectedEvent = detail.events.find(event => event.id === selectedEventId);
  return <><header className="session-header"><button type="button" className="icon-button session-mobile-back" aria-label="Back to sessions" onClick={onBack}><ArrowLeft size={18} /></button><div className="session-header-copy"><h2>{session.title}</h2><div className="session-header-meta"><span>{providerName(session.provider)}{session.model ? ` · ${session.model}` : ''}</span><span>{project?.name ?? session.projectId}</span><strong role="status">{statusName[session.status]}</strong></div></div><div className="session-header-actions"><button type="button" ref={traceToggle} className="button secondary small" aria-pressed={traceOpen} onClick={() => setTraceOpen(!traceOpen)}><ListTree size={15} />Trajectory<span>{detail.events.length}</span></button>{owner && ['running', 'waiting-approval'].includes(session.status) ? <button type="button" className="button secondary small" disabled={interrupt.locked} onClick={() => { void interrupt.perform(`${sessionPath(engagementId, sessionId)}/interrupt`, { expectedRevision: session.revision }); }}><Square size={13} />Interrupt</button> : null}</div></header>
    {detail.approvals.some(approval => approval.status === 'pending') ? <div className="session-attention" role="status"><ShieldCheck size={17} /><span>Your response is needed to continue.</span><button type="button" className="button secondary small" onClick={() => { const request = scroll.current?.querySelector<HTMLElement>('.session-approval'); request?.scrollIntoView({ block: 'nearest' }); request?.focus(); }}>Review request</button></div> : null}
    <SessionDetails session={session} engagementId={engagementId} actor={actor} refresh={refresh} />
    <div className="session-body"><div className="session-conversation"><div ref={scroll} className="session-transcript" aria-label="Session conversation" onScroll={event => { const element = event.currentTarget; pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64; if (pinned.current) setShowLatest(false); }}>
      {detail.hasEarlier ? <button type="button" className="text-button session-earlier" disabled={earlierPending} onClick={() => { void loadEarlier(); }}>{earlierPending ? 'Loading earlier events…' : 'Load earlier events'}</button> : null}{earlierError ? <ErrorNotice message={earlierError} retry={() => { void loadEarlier(); }} /> : null}
      {detail.lastSequence < session.lastSequence ? <p className="field-help" role="status">Loading the remaining trajectory… Showing through event {detail.lastSequence} of {session.lastSequence}.</p> : null}
      {!messages.length ? <div className="session-status-note"><MessageSquare size={20} /><span>This session is ready for its first prompt. Provider output and tool activity will appear here when recorded.</span></div> : messages.map(message => message.kind === 'reasoning' ? <details className="session-message" key={message.id}><summary>{message.title || 'Recorded reasoning'}</summary><div className="session-message-content">{['assistant', 'reasoning'].includes(message.kind) ? <AgentMessage text={message.text} /> : message.text}</div></details> : <article key={message.id} className={`session-message session-message-${message.kind}`}><div className="session-message-heading"><strong>{message.kind === 'user' ? owner ? 'You' : 'Session owner' : message.kind === 'assistant' ? providerName(session.provider) : message.title}</strong><time dateTime={message.createdAt}>{dateTime(message.createdAt)}</time><button type="button" className="text-button" aria-label={`Inspect ${message.kind} event`} onClick={() => { setSelectedEventId(message.eventIds.at(-1)); setTraceOpen(true); }}>Trace</button></div><div className="session-message-content">{['assistant', 'reasoning'].includes(message.kind) ? <AgentMessage text={message.text} /> : message.text}</div></article>)}
      {session.error ? <ErrorNotice message={session.error} /> : null}<CommandFeedback command={interrupt} />
      {detail.approvals.filter(approval => approval.status === 'pending').map(approval => <SessionApproval key={approval.id} approval={approval} session={session} engagementId={engagementId} actor={actor} refresh={refresh} />)}
      {session.status === 'running' ? <p className="session-status-note" role="status"><Bot size={17} />The agent is working. Open Trajectory to inspect recorded tools and provider events.</p> : null}
    </div>
    {showLatest ? <button type="button" className="text-button session-jump" onClick={() => { pinned.current = true; if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; setShowLatest(false); }}>Jump to latest<ArrowDown size={14} /></button> : null}
    <form className="session-composer" onSubmit={event => { event.preventDefault(); if (!canSend || prompt.locked || !draft.text.trim()) return; pinned.current = true; void prompt.perform(`${sessionPath(engagementId, sessionId)}/turns`, { expectedRevision: session.revision, text: draft.text.trim(), runtimeSeconds: draft.runtimeSeconds }); }}>
      <div className="session-composer-box"><textarea aria-label="Prompt the coding agent" placeholder="Describe the next task…" rows={3} maxLength={100_000} value={draft.text} readOnly={prompt.locked} disabled={!owner || session.status === 'archived'} onChange={event => { draft.text = event.target.value; redraw(n => n + 1); }} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} /><div className="session-composer-actions"><label className="session-runtime">Maximum run time<select aria-label="Maximum run time" value={draft.runtimeSeconds} disabled={prompt.locked || !owner} onChange={event => { draft.runtimeSeconds = Number(event.target.value); redraw(n => n + 1); }}>{[{ seconds: 30, label: '30 seconds' }, { seconds: 120, label: '2 minutes' }, { seconds: 300, label: '5 minutes' }, { seconds: 600, label: '10 minutes' }, { seconds: 1800, label: '30 minutes' }, { seconds: 3600, label: '60 minutes' }].map(option => <option key={option.seconds} value={option.seconds}>{option.label}</option>)}</select></label><button type="submit" className="button primary" disabled={!canSend || prompt.locked || !draft.text.trim()}><ArrowUp size={16} />{prompt.pending ? 'Sending…' : 'Send prompt'}</button></div></div>
      <CommandFeedback command={prompt} />
      <p className="session-composer-help">{!owner ? 'Only this session’s owner can send prompts or respond to approvals.' : session.status === 'archived' ? 'This session is archived.' : session.status === 'waiting-approval' ? 'Respond to the pending request above before sending another prompt.' : session.status === 'running' ? 'Wait for this turn to finish, or interrupt it before sending another prompt.' : connection?.status !== 'ready' || !catalog?.available ? <>A ready agent connection is required. <button type="button" className="text-button" onClick={onConnections}>Check connections</button></> : 'Sending starts a bounded provider turn against shared execution limits. Continuing after its time limit requires another prompt. Ctrl/⌘ + Enter to send.'}</p>
    </form></div>
    {traceOpen ? <Trajectory events={detail.events} selected={selectedEvent} onSelect={setSelectedEventId} onClose={() => { setTraceOpen(false); traceToggle.current?.focus(); }} /> : null}</div>
  </>;
}

function CommandFeedback({ command }: { command: { error: string; pending: boolean; uncertain: boolean; saved: unknown; retry: () => Promise<void> } }) {
  return <>{command.error ? <ErrorNotice message={command.error} /> : null}{command.uncertain || command.saved ? <div className="session-command-recovery" role="status"><p>{command.saved ? 'The request is recorded. Refresh its result to continue.' : 'The result is not confirmed. Retry this same request to check its outcome; no new prompt will be created.'}</p><button type="button" className="button secondary" disabled={command.pending} onClick={() => { void command.retry(); }}>{command.saved ? 'Refresh saved result' : 'Retry exact request'}</button></div> : null}</>;
}

function SessionDetails({ session, engagementId, actor, refresh }: { session: HarnessSession; engagementId: string; actor: Actor; refresh: () => Promise<void> }) {
  const [title, setTitle] = useState(session.title);
  const [reviewedRevision] = useState(session.revision);
  const command = useHarnessCommand<{ session: HarnessSession }>(actor.id, engagementId, `update:${session.id}`, async result => { if (result.session.id !== session.id) throw new Error('The update receipt does not match this session.'); await refresh(); });
  const owner = actor.kind === 'human' && session.ownerId === actor.id;
  return <details className="session-info"><summary>Session details</summary><div><dl><dt>Created</dt><dd>{dateTime(session.createdAt)}</dd><dt>Session</dt><dd>{session.id}</dd>{session.providerSessionId ? <><dt>Provider session</dt><dd>{session.providerSessionId}</dd></> : null}<dt>Connection</dt><dd>{session.connectionId}</dd><dt>Project</dt><dd>{session.projectId}</dd></dl><ExecutionAllowance engagementId={engagementId} compact />
    {owner ? <><form onSubmit={event => { event.preventDefault(); if (title.trim() && !command.locked) void command.perform(sessionPath(engagementId, session.id), { expectedRevision: session.revision, title: title.trim() }, 'PATCH'); }}><label>Session title<input value={title} maxLength={160} disabled={command.locked} onChange={event => setTitle(event.target.value)} /></label><button className="button secondary" disabled={command.locked || !title.trim() || title.trim() === session.title}>Rename session</button></form><button type="button" className="text-button" disabled={command.locked || ['running', 'waiting-approval'].includes(session.status)} onClick={() => { void command.perform(sessionPath(engagementId, session.id), { expectedRevision: session.revision, archived: session.status !== 'archived' }, 'PATCH'); }}>{session.status === 'archived' ? 'Restore session' : 'Archive session'}</button><p className="field-help">Archiving keeps the recorded trajectory. Finish or interrupt an active turn first.</p>{reviewedRevision !== session.revision ? <p className="field-help">Current session revision {session.revision}.</p> : null}<CommandFeedback command={command} /></> : null}
  </div></details>;
}

function SessionApproval({ approval, session, engagementId, actor, refresh }: { approval: HarnessApproval; session: HarnessSession; engagementId: string; actor: Actor; refresh: () => Promise<void> }) {
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const command = useHarnessCommand<{ approval: HarnessApproval; session: HarnessSession }>(actor.id, engagementId, `approval:${session.id}:${approval.id}`, async result => { if (result.approval.id !== approval.id || result.session.id !== session.id) throw new Error('The response does not match this approval.'); await refresh(); });
  const canDecide = actor.kind === 'human' && session.ownerId === actor.id && approval.status === 'pending' && !command.locked;
  function respond(decision: 'approve' | 'deny') { if (canDecide) void command.perform(`${sessionPath(engagementId, session.id)}/approvals/${encodeURIComponent(approval.id)}`, { expectedRevision: approval.revision, decision, ...(approval.questions?.length ? { answers } : {}) }); }
  return <section className="session-approval" data-approval-id={approval.id} aria-label="Agent approval request" tabIndex={-1}><h4><ShieldCheck size={15} /> {approval.title}</h4><p>{approval.description}</p>{approval.data !== undefined ? <details><summary>Exact requested operation</summary><pre>{JSON.stringify(approval.data, null, 2)}</pre></details> : null}
    {approval.questions?.map(question => <label key={question.id}>{question.question}{question.options?.length ? <select value={answers[question.id]?.[0] ?? ''} disabled={!canDecide} onChange={event => setAnswers(value => ({ ...value, [question.id]: [event.target.value] }))}><option value="">Choose a response</option>{question.options.map(option => <option value={option} key={option}>{option}</option>)}</select> : <input value={answers[question.id]?.[0] ?? ''} disabled={!canDecide} onChange={event => setAnswers(value => ({ ...value, [question.id]: [event.target.value] }))} />}</label>)}
    <div className="session-approval-actions"><button type="button" className="button secondary" disabled={!canDecide} onClick={() => respond('deny')}>Deny request</button><button type="button" className="button primary" disabled={!canDecide || Boolean(approval.questions?.some(question => !answers[question.id]?.[0]?.trim()))} onClick={() => respond('approve')}>{approval.kind === 'input' ? 'Send response' : 'Approve request'}</button></div><CommandFeedback command={command} />
  </section>;
}

const eventIcon = (kind: HarnessEvent['kind']) => kind === 'tool' ? Terminal : kind === 'file-change' ? FileCode2 : kind === 'subagent' ? Bot : kind === 'approval' ? ShieldCheck : kind === 'user' || kind === 'assistant' ? MessageSquare : Code2;
function Trajectory({ events, selected, onSelect, onClose }: { events: HarnessEvent[]; selected: HarnessEvent | undefined; onSelect: (id: string) => void; onClose: () => void }) {
  const nodes = useMemo(() => harnessTrajectory(events), [events]);
  return <ResizablePanel className="session-trace" aria-label="Session trajectory"><header className="session-trace-header"><h3>Trajectory</h3><span>{events.length} loaded events</span><button type="button" className="icon-button" aria-label="Close trajectory" onClick={onClose}><X size={16} /></button></header><div className="session-trace-tree"><ul>{nodes.map(node => <TraceNode node={node} key={node.event.id} selectedId={selected?.id} onSelect={onSelect} />)}</ul>{!events.length ? <p className="session-list-empty">No provider events have been recorded.</p> : null}</div>{selected ? <div className="session-trace-detail"><h4>{selected.title}</h4><dl><dt>Event</dt><dd>{selected.sequence} · {selected.kind}</dd><dt>Status</dt><dd>{selected.status ?? 'Not reported'}</dd>{selected.turnId ? <><dt>Turn</dt><dd>{selected.turnId}</dd></> : null}{selected.itemId ? <><dt>Item</dt><dd>{selected.itemId}</dd></> : null}{selected.parentId ? <><dt>Parent</dt><dd>{selected.parentId}</dd></> : null}<dt>Recorded</dt><dd>{dateTime(selected.createdAt)}</dd></dl>{selected.text ? <pre>{selected.text}</pre> : null}<details><summary>Raw event record</summary><pre>{JSON.stringify(selected, null, 2)}</pre></details></div> : <p className="session-list-empty">Select an event to inspect its text, identities, and original provider data.</p>}</ResizablePanel>;
}
function TraceNode({ node, selectedId, onSelect }: { node: TrajectoryNode; selectedId: string | undefined; onSelect: (id: string) => void }) {
  const [expanded, setExpanded] = useState(true);
  const childrenId = useId();
  const Icon = eventIcon(node.event.kind);
  return <li><div className="session-trace-node-row">{node.children.length ? <button type="button" className="session-trace-expand" aria-expanded={expanded} aria-controls={childrenId} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.event.title}`} onClick={() => setExpanded(!expanded)}><ChevronRight size={13} /></button> : null}<button type="button" className="session-trace-node" aria-pressed={selectedId === node.event.id} onClick={() => onSelect(node.event.id)}><Icon size={14} /><span>{node.event.title}<small>#{node.event.sequence} · {node.event.kind}{node.event.status ? ` · ${node.event.status}` : ''}{node.unresolvedParent ? ' · parent not loaded' : ''}</small></span></button></div>{node.children.length ? <ul id={childrenId} hidden={!expanded}>{node.children.map(child => <TraceNode key={child.event.id} node={child} selectedId={selectedId} onSelect={onSelect} />)}</ul> : null}</li>;
}
