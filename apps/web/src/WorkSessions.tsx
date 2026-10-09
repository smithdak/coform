import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Bot, ChevronRight, Clock3, Code2, FileCode2, GitBranch, Folder, ListTree, MessageSquare, Plus, ShieldCheck, Square, Terminal, X } from 'lucide-react';
import { HarnessBranchesSchema, HarnessCreateSessionSchema, HarnessSessionSchema, HarnessWorkLinkUpdateSchema, type Actor, type HarnessApproval, type HarnessCatalog, type HarnessEvent, type HarnessSession, type HarnessSessionDetail, type WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, ErrorNotice, Loading } from './components';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { harnessNotConfigured, harnessPath, harnessTranscript, harnessTrajectory, mergeHarnessDetails, readHarnessDetail, sessionPath, useHarnessCatalog, useHarnessSession, useHarnessSessions, type TrajectoryNode } from './harness-api';
import { useHarnessCommand } from './harness-command';
import { HarnessConnections, providerName } from './HarnessConnections';
import { ExecutionAllowance } from './Budget';
import { ResizablePanel } from './ResizablePanel';
import { AgentMessage } from './AgentMessage';
import { SessionRunControls, sessionControlsAvailable } from './SessionRunControls';
import { newSessionHistory, SessionLanding } from './SessionLanding';
import { ResolutionGuide } from './ResolutionGuide';
import { approvalInstruction, SessionApprovalFields } from './SessionApprovalFields';
import './work-sessions.css';
import './session-approval.css';

const statusName: Record<HarnessSession['status'], string> = { idle: 'Ready', running: 'Working', 'waiting-approval': 'Needs your response', interrupted: 'Interrupted', failed: 'Failed', archived: 'Archived' };
interface WorkSessionsProps {
  data: EngagementData; actor: Actor; onNotice: (message: string) => void; onSelectWork: (work: WorkItem) => void;
  browseAll?: boolean; onBrowseSessions?: () => void; selectedSessionId?: string | null; selectedApprovalId?: string | null; onSelectSession: (id: string | null) => void; onOpenSettings?: () => void;
}

export function WorkSessions(props: WorkSessionsProps) {
  return <ScopedWorkSessions key={`${props.actor.id}:${props.data.engagement.id}`} {...props} />;
}
function ScopedWorkSessions({ data, actor, onSelectWork, selectedSessionId, selectedApprovalId, onSelectSession, browseAll, onBrowseSessions }: WorkSessionsProps) {
  const list = useHarnessSessions(data.engagement.id, actor.id);
  const catalog = useHarnessCatalog(data.engagement.id, actor.id);
  const [history] = useState(() => creationRecovery({ actorId: actor.id, engagementId: data.engagement.id, form: 'harness:session-history' }, newSessionHistory));
  const [mode, setMode] = useState<'session' | 'connections'>('session');
  const main = useRef<HTMLDivElement>(null);
  const focusView = useRef<'view' | 'new-session' | null>(null);
  const [focusRequest, refocus] = useState(0);
  function requestFocus(target: 'view' | 'new-session' = 'view') { focusView.current = target; refocus(value => value + 1); }
  const sessions = list.error ? [] : [...(list.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const selected = selectedSessionId ? sessions.find(session => session.id === selectedSessionId) : undefined;
  useEffect(() => { setMode('session'); }, [selectedSessionId, browseAll]);
  useEffect(() => {
    const cancelDeferredCreateFocus = () => { if (focusView.current === 'new-session') focusView.current = null; };
    document.addEventListener('pointerdown', cancelDeferredCreateFocus);
    document.addEventListener('keydown', cancelDeferredCreateFocus);
    return () => { document.removeEventListener('pointerdown', cancelDeferredCreateFocus); document.removeEventListener('keydown', cancelDeferredCreateFocus); };
  }, []);
  useEffect(() => {
    if (!focusView.current) return;
    const creating = focusView.current === 'new-session';
    if (creating && (mode !== 'session' || selectedSessionId || browseAll || catalog.isPending || list.isPending)) return;
    const openingPrompt = main.current?.querySelector<HTMLElement>('textarea[name="opening-prompt"]:not(:disabled)');
    const target = creating ? openingPrompt ?? main.current?.querySelector<HTMLElement>('.session-new h2[tabindex]') : openingPrompt ?? main.current?.querySelector<HTMLElement>('h2[tabindex], h3[tabindex]') ?? main.current;
    focusView.current = null;
    if (target) target.focus({ preventScroll: !creating });
  }, [mode, selectedSessionId, selected?.id, browseAll, catalog.isPending, list.isPending, focusRequest]);
  function select(id: string) { requestFocus(); onSelectSession(id); setMode('session'); }
  function create() { history.returnToHistory = false; history.selectedId = null; requestFocus('new-session'); onSelectSession(null); setMode('session'); }
  function back() {
    history.selectedId ??= selectedSessionId ?? null;
    if (history.returnToHistory && onBrowseSessions) onBrowseSessions();
    else onSelectSession(null);
    setMode('session');
  }
  function connections() { requestFocus(); setMode('connections'); }
  return <div className="work-sessions" data-session-view={Boolean(selectedSessionId) && mode === 'session'}>
    <div className="session-channel-toolbar" aria-label="Session controls">
      <div className="session-channel-actions">{selectedSessionId ? <button type="button" className="text-button session-compact-action" aria-label={history.returnToHistory ? 'All sessions' : 'My work'} title={history.returnToHistory ? 'All sessions' : 'My work'} onClick={back}><ArrowLeft size={16} /><span className="session-action-label">{history.returnToHistory ? 'All sessions' : 'My work'}</span></button> : null}<button type="button" className="button secondary small" onClick={create}><Plus size={16} />New session</button></div>
      <button type="button" className="text-button session-connections-button session-compact-action" aria-label="Agent connections" title="Agent connections" onClick={connections} disabled={mode === 'connections'}><Bot size={16} /><span className="session-action-label">Agent connections</span></button>
    </div>
    <div ref={main} className="session-main" tabIndex={-1}>
      {mode === 'connections' ? <><header className="session-header"><button type="button" className="text-button" onClick={() => { requestFocus(); setMode('session'); }}><ArrowLeft size={16} />{selectedSessionId ? 'Back to session' : 'Back to My work'}</button></header><div className="session-secondary session-connections-view"><HarnessConnections engagementId={data.engagement.id} actorId={actor.id} /></div></>
        : !selectedSessionId ? <SessionLanding historyState={history} browseAll={browseAll} sessions={sessions} loading={list.isPending} error={list.error && !harnessNotConfigured(list.error) ? errorMessage(list.error) : undefined} onRetry={() => { void list.refetch(); }} onSelect={select}>
          {catalog.isPending ? <Loading text="Loading session options…" /> : catalog.error ? <ErrorNotice message={errorMessage(catalog.error)} retry={() => { void catalog.refetch(); }} /> : <NewSession key={`${data.engagement.id}:${actor.id}`} catalog={catalog.data} workItems={data.workItems} engagementId={data.engagement.id} actorId={actor.id} onConnected={connections} onCreated={select} />}
        </SessionLanding>
        : list.isPending ? <Loading text="Loading sessions…" /> : list.error ? <div className="session-empty"><ErrorNotice message={errorMessage(list.error)} retry={() => { void list.refetch(); }} /></div>
        : selected ? <SessionWorkspace key={`${actor.id}:${selected.id}`} sessionId={selected.id} selectedApprovalId={selectedApprovalId} engagementId={data.engagement.id} actor={actor} catalog={catalog.error ? undefined : catalog.data} catalogLoading={catalog.isPending} catalogError={catalog.error ? errorMessage(catalog.error) : undefined} onRetryCatalog={() => { void catalog.refetch(); }} workItems={data.workItems} onSelectWork={onSelectWork} onBack={back} onNewSession={create} onConnections={connections} />
        : <div className="session-empty"><h2 tabIndex={-1}>Session unavailable</h2><p>This session is not in your current authorized session list. Return to My work to choose another session.</p><button type="button" className="button secondary" onClick={create}>Back to My work</button></div>}
    </div>
  </div>;
}

function newSessionDraft(catalog: HarnessCatalog) {
  const ready = catalog.connections.filter(connection => connection.status === 'ready');
  return { title: '', openingPrompt: '', connectionId: ready.length === 1 ? ready[0]!.id : '', projectId: catalog.projects.length === 1 ? catalog.projects[0]!.id : '', branch: '', model: 'default', reasoningEffort: 'default', approvalPolicy: 'default', workItemId: '', shareResults: false };
}

function NewSession({ catalog, workItems, engagementId, actorId, onConnected, onCreated }: { catalog: HarnessCatalog; workItems: WorkItem[]; engagementId: string; actorId: string; onConnected: () => void; onCreated: (id: string) => void }) {
  const client = useQueryClient();
  const [draft] = useState(() => creationRecovery({ actorId, engagementId, form: 'harness:new-session-draft' }, () => newSessionDraft(catalog)));
  const [, redraw] = useState(0);
  function update<Key extends keyof typeof draft>(key: Key, value: typeof draft[Key]) { draft[key] = value; redraw(n => n + 1); }
  const sharingHelpId = useId();
  const linkedWork = workItems.find(work => work.id === draft.workItemId);
  const connection = catalog.connections.find(item => item.id === draft.connectionId);
  const branches = useQuery({ queryKey: ['harness-branches', engagementId, actorId, draft.projectId], enabled: Boolean(draft.projectId), queryFn: async () => {
    const result = HarnessBranchesSchema.parse(await api(`${harnessPath(engagementId)}/projects/${encodeURIComponent(draft.projectId)}/branches`));
    if (result.projectId !== draft.projectId) throw new Error('The branch list does not match this project.');
    return result;
  } });
  const branch = branches.data?.branches.find(item => item.name === (draft.branch || branches.data.currentBranch));
  const controls = { model: draft.model, reasoningEffort: draft.reasoningEffort, approvalPolicy: draft.approvalPolicy };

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
    const promptDraft = creationRecovery({ actorId, engagementId, form: `harness:prompt:${session.id}` }, () => ({ text: '', runtimeSeconds: 300 }));
    if (!promptDraft.text) promptDraft.text = draft.openingPrompt;
    Object.assign(draft, newSessionDraft(catalog)); onCreated(session.id);
  });
  const title = draft.title.trim() || draft.openingPrompt.trim().split('\n')[0]?.slice(0, 160) || '';
  const valid = catalog.available && connection && connection.status === 'ready' && catalog.projects.some(project => project.id === draft.projectId) && title && (!draft.workItemId || linkedWork) && sessionControlsAvailable(connection, controls) && !branches.isPending && !branches.error && (!draft.branch || branch);
  return <div className="session-new"><h2 tabIndex={-1}>What do you want to work on?</h2><p>Prepare a private session, then review and send your opening prompt.</p>
    {!catalog.available ? <p className="info-notice">{catalog.message ?? 'The harness is not available. Check agent connections and the installation service.'}</p> : null}
    <form className="stack-form" onSubmit={event => { event.preventDefault(); if (!valid || command.locked) return; const body = HarnessCreateSessionSchema.parse({ title, connectionId: draft.connectionId, projectId: draft.projectId, ...controls, ...(branch ? { branch: branch.name, baseCommit: branch.commit } : {}), ...(linkedWork ? { workItemId: linkedWork.id, expectedWorkRevision: linkedWork.revision, shareResults: draft.shareResults } : {}) }); void command.perform(`${harnessPath(engagementId)}/sessions`, body); }}>
      <fieldset disabled={command.locked}>
        <div className="session-composer-box session-new-composer">
        <label className="session-opening-label"><span className="sr-only">Opening prompt</span><textarea name="opening-prompt" rows={3} maxLength={100_000} value={draft.openingPrompt} onChange={event => update('openingPrompt', event.target.value)} placeholder="Describe what you want to build, investigate, or change…" /></label>
        <div className="session-new-controls"><div className="session-setup-controls">
          <label><Folder size={15} /><span className="sr-only">Project</span><select aria-label="Project" required value={draft.projectId} onChange={event => { update('projectId', event.target.value); update('branch', ''); }}><option value="">Choose a project</option>{catalog.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
          <label><Bot size={15} /><span className="sr-only">Coding agent</span><select aria-label="Coding agent" required value={draft.connectionId} onChange={event => { update('connectionId', event.target.value); update('model', 'default'); update('reasoningEffort', 'default'); update('approvalPolicy', 'default'); }}><option value="">Choose an agent</option>{catalog.connections.map(item => <option key={item.id} value={item.id} disabled={item.status !== 'ready'}>{providerName(item.provider)}{item.status !== 'ready' ? ' · not connected' : ''}</option>)}</select></label>
          <label><GitBranch size={15} /><span className="sr-only">Branch</span><select aria-label="Branch" disabled={!branches.data || branches.isPending} value={draft.branch} onChange={event => update('branch', event.target.value)}><option value="">{branches.data?.currentBranch ?? (branches.data ? 'Detached project HEAD' : 'Choose a project first')}</option>{branches.data?.branches.map(item => <option key={item.name} value={item.name}>{item.name} · {item.commit.slice(0, 7)}</option>)}</select></label>
        </div>
        {draft.projectId && branches.isPending ? <p className="field-help" role="status">Loading project branches…</p> : branches.error ? <ErrorNotice message={errorMessage(branches.error)} retry={() => { void branches.refetch(); }} /> : null}
        <SessionRunControls connection={connection} value={controls} disabled={command.locked} onChange={value => { Object.assign(draft, value); redraw(n => n + 1); }} />
        <div className="session-new-submit">{!command.locked ? <button type="submit" className="button primary" disabled={!valid}>Create session<ArrowUp size={15} /></button> : command.pending ? <span role="status">Recording session…</span> : null}</div>
        </div></div>
        <details className="session-new-sharing session-new-options"><summary>Session options <span>{draft.title || (linkedWork ? linkedWork.title : 'Name & task sharing')}</span></summary>
        <label className="session-title-label">Session title <span className="field-help">Optional when an opening prompt is provided</span><input name="session-title" aria-label="Session title" maxLength={160} value={draft.title} onChange={event => update('title', event.target.value)} placeholder="Name this work" /></label>

        <label>Linked task <span className="field-help">Optional</span><select aria-label="Linked task" value={draft.workItemId} aria-describedby={sharingHelpId} onChange={event => { update('workItemId', event.target.value); update('shareResults', false); }}><option value="">No linked task · private session</option>{draft.workItemId && !linkedWork ? <option value={draft.workItemId}>Linked task unavailable</option> : null}{workItems.map(work => <option key={work.id} value={work.id}>{work.title}</option>)}</select></label>
        <div id={sharingHelpId} className="session-sharing-help">{linkedWork ? <><p><strong>Share progress with this task</strong><br />Teammates who can access the task will see session progress. Prompts, tool details, and approval decisions stay private.</p><label className="session-share-results"><input type="checkbox" aria-label="Also share final responses" checked={draft.shareResults} onChange={event => update('shareResults', event.target.checked)} /><span>Also share final responses<span className="field-help">Each final agent response will be visible to teammates who can access the task.</span></span></label></> : <p>{draft.workItemId ? 'This task is no longer available. Choose another task or no linked task to continue.' : 'Nothing from this session is shared with teammates unless you link a task.'}</p>}</div>
        </details>
      </fieldset>
      {!catalog.projects.length ? <p className="field-help">An installation operator must register a project before a session can be created.</p> : null}
      {!catalog.connections.some(item => item.status === 'ready') ? <p className="field-help">Connect an agent to create a session. <button className="text-button" type="button" onClick={onConnected}>Manage agent connections</button></p> : null}
      <CommandFeedback command={command} />
    </form>
  </div>;
}

function SessionWorkspace({ sessionId, selectedApprovalId, engagementId, actor, catalog, catalogLoading, catalogError, onRetryCatalog, workItems, onSelectWork, onBack, onNewSession, onConnections }: { sessionId: string; selectedApprovalId?: string | null | undefined; engagementId: string; actor: Actor; catalog?: HarnessCatalog | undefined; catalogLoading: boolean; catalogError?: string | undefined; onRetryCatalog: () => void; workItems: WorkItem[]; onSelectWork: (work: WorkItem) => void; onBack: () => void; onNewSession: () => void; onConnections: () => void }) {
  const client = useQueryClient();
  const query = useHarnessSession(engagementId, actor.id, sessionId);
  const [traceOpen, setTraceOpen] = useState(false);
  const traceToggle = useRef<HTMLButtonElement>(null);
  const [selectedEventId, setSelectedEventId] = useState<string>();
  const [earlierPending, setEarlierPending] = useState(false);
  const [earlierError, setEarlierError] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const earlierAnchor = useRef<{ id: string; offset: number; restoreFocus: boolean; firstSequence: number } | null>(null);
  const focusedApproval = useRef<string | null>(null);
  const [showLatest, setShowLatest] = useState(false);
  const [draftNextOpen, setDraftNextOpen] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const detail = query.error ? undefined : query.data;
  const session = detail?.session;
  const awaitingApproval = detail?.approvals.some(approval => approval.status === 'pending') ?? false;
  useEffect(() => { if (awaitingApproval && composerFocused) setDraftNextOpen(true); }, [awaitingApproval, composerFocused]);
  useEffect(() => {
    if (!session || session.ownerId !== actor.id) return;
    client.setQueryData<HarnessSession[]>(['harness-sessions', engagementId, actor.id], current => current?.map(item =>
      item.id === session.id && item.revision <= session.revision ? session : item));
  }, [client, engagementId, actor.id, session]);
  const owner = session?.ownerId === actor.id && actor.kind === 'human';
  const [draft] = useState(() => creationRecovery({ actorId: actor.id, engagementId, form: `harness:prompt:${sessionId}` }, () => ({ text: '', runtimeSeconds: 300, model: undefined as string | undefined, reasoningEffort: undefined as string | undefined, approvalPolicy: undefined as string | undefined })));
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
  function reviewRequest(request: HTMLElement) {
    const element = scroll.current;
    if (!element) return;
    pinned.current = false;
    element.scrollTop += request.getBoundingClientRect().top - element.getBoundingClientRect().top - 16;
    request.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!selectedApprovalId || focusedApproval.current === selectedApprovalId) return;
    const request = scroll.current?.querySelector<HTMLElement>(`[data-approval-id="${CSS.escape(selectedApprovalId)}"]`);
    if (request) { focusedApproval.current = selectedApprovalId; reviewRequest(request); }
  }, [selectedApprovalId, detail?.approvals]);
  useLayoutEffect(() => {
    const anchor = earlierAnchor.current;
    const element = scroll.current;
    if (!anchor || !element || !detail || detail.firstSequence > anchor.firstSequence) return;
    const message = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.id)}"]`);
    if (!message) { earlierAnchor.current = null; return; }
    element.scrollTop += message.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.offset;
    if (anchor.restoreFocus) message.focus({ preventScroll: true });
    if (earlierError) setEarlierError('');
    else earlierAnchor.current = null;
  }, [detail?.events, earlierError]);
  async function loadEarlier() {
    if (!detail || earlierPending) return;
    const opener = document.activeElement;
    setEarlierPending(true);
    try {
      const page = readHarnessDetail(await api<unknown>(`${sessionPath(engagementId, sessionId)}?before=${detail.firstSequence}`), engagementId, sessionId);
      // A denied current read must not be replaced by a delayed historical page.
      const key = ['harness-session', engagementId, actor.id, sessionId];
      if (client.getQueryState(key)?.status !== 'error') {
        const element = scroll.current;
        const top = element?.getBoundingClientRect().top;
        const anchor = element && top !== undefined ? [...element.querySelectorAll<HTMLElement>('[data-message-id]')].find(message => message.getBoundingClientRect().bottom > top) : undefined;
        if (anchor && top !== undefined) { earlierAnchor.current = { id: anchor.dataset['messageId']!, offset: anchor.getBoundingClientRect().top - top, restoreFocus: document.activeElement === opener || document.activeElement === document.body, firstSequence: page.firstSequence }; pinned.current = false; }
        client.setQueryData<HarnessSessionDetail>(key, current => mergeHarnessDetails(current, page, 'before'));
        if (!anchor) setEarlierError('');
      }
    } catch (cause) { earlierAnchor.current = null; setEarlierError(errorMessage(cause)); }
    finally { setEarlierPending(false); }
  }
  if (query.isPending) return <Loading text="Loading this session’s trajectory…" />;
  if (query.error || !detail || !session) return <div className="session-empty"><ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /><button type="button" className="text-button" onClick={onBack}><ArrowLeft size={15} />Back to sessions</button></div>;
  const connection = catalog?.connections.find(item => item.id === session.connectionId);
  const project = catalog?.projects.find(item => item.id === session.projectId);
  const controls = { model: draft.model ?? session.model ?? 'default', reasoningEffort: draft.reasoningEffort ?? session.reasoningEffort ?? 'default', approvalPolicy: draft.approvalPolicy ?? session.approvalPolicy ?? 'default' };
  const controlsAvailable = sessionControlsAvailable(connection, controls);
  const canSend = controlsAvailable && owner && !['running', 'waiting-approval', 'archived'].includes(session.status) && connection?.status === 'ready' && catalog?.available;
  const linkedWork = workItems.find(work => work.id === session.workLink?.workItemId);
  const selectedEvent = detail.events.find(event => event.id === selectedEventId);
  const interruptionRecorded = session.status === 'interrupted' && messages.some(message => message.text.trim() === session.error?.trim());
  const pendingApprovals = detail.approvals.filter(approval => approval.status === 'pending');
  return <><header className="session-header session-chat-header"><div className="session-header-copy"><h2 tabIndex={-1} title={session.title}>{session.title}</h2><div className="session-header-meta"><strong role="status">{statusName[session.status]}</strong></div></div><div className="session-header-actions"><button type="button" ref={traceToggle} className="button secondary small session-compact-action" aria-label={`Trajectory ${detail.events.length}`} title="Trajectory" aria-pressed={traceOpen} onClick={() => setTraceOpen(!traceOpen)}><ListTree size={15} /><span className="session-action-label">Trajectory</span><span className="session-action-count">{detail.events.length}</span></button>{owner && ['running', 'waiting-approval'].includes(session.status) ? <button type="button" className="button secondary small session-compact-action" aria-label="Interrupt" title="Interrupt" disabled={interrupt.locked} onClick={() => { void interrupt.perform(`${sessionPath(engagementId, sessionId)}/interrupt`, { expectedRevision: session.revision }); }}><Square size={13} /><span className="session-action-label">Interrupt</span></button> : null}</div></header>
    <div className="session-sharing-status">{session.workLink?.workItemId ? <><span>{linkedWork ? <>{session.workLink.shareResults ? 'Progress and final responses shared with' : 'Progress shared with'} <button type="button" className="text-button" onClick={() => onSelectWork(linkedWork)}>{linkedWork.title}</button>.</> : 'Task sharing is unavailable. Choose another task or unlink this session in Session details.'}</span><span>Prompts, tools, and approvals stay private.</span></> : <span>Private session · no task updates shared.</span>}</div>
    {pendingApprovals.length ? <div className="session-attention" role="status"><ShieldCheck size={17} /><span>{pendingApprovals.length > 1 ? `${pendingApprovals.length} requests need your response.` : pendingApprovals[0]?.kind === 'input' ? 'The agent needs your answer to continue.' : 'The agent is waiting for your decision.'}</span><button type="button" className="button secondary small" onClick={() => { const request = scroll.current?.querySelector<HTMLElement>('.session-approval'); if (request) reviewRequest(request); }}>Review request</button></div> : null}
    <SessionDetails session={session} engagementId={engagementId} actor={actor} workItems={workItems} executionPending={detail.executionReceipts?.some(receipt => receipt.status === 'running' || receipt.status === 'uncertain') ?? false} refresh={refresh} />
    <div className="session-body"><div className="session-conversation"><div ref={scroll} className="session-transcript" aria-label="Session conversation" onScroll={event => { const element = event.currentTarget; pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 64; if (pinned.current) setShowLatest(false); }}>
      {detail.hasEarlier ? <button type="button" className="text-button session-earlier" disabled={earlierPending} onClick={() => { void loadEarlier(); }}>{earlierPending ? 'Loading earlier events…' : 'Load earlier events'}</button> : null}{earlierError ? <ErrorNotice message={earlierError} retry={() => { void loadEarlier(); }} /> : null}
      {detail.lastSequence < session.lastSequence ? <p className="field-help" role="status">Loading the remaining trajectory… Showing through event {detail.lastSequence} of {session.lastSequence}.</p> : null}
      {!messages.length ? <div className="session-status-note"><MessageSquare size={20} /><span>No prompts or agent messages have been recorded in this session.</span></div> : messages.map(message => message.kind === 'reasoning' ? <details className="session-message" key={message.id} data-message-id={message.id} tabIndex={-1}><summary>{message.title || 'Recorded reasoning'}</summary><div className="session-message-content">{['assistant', 'reasoning'].includes(message.kind) ? <AgentMessage text={message.text} /> : message.text}</div></details> : <article key={message.id} data-message-id={message.id} tabIndex={-1} className={`session-message session-message-${message.kind}`}><div className="session-message-heading"><strong>{message.kind === 'user' ? owner ? 'You' : 'Session owner' : message.kind === 'assistant' ? providerName(session.provider) : message.title}</strong><time dateTime={message.createdAt}>{dateTime(message.createdAt)}</time><button type="button" className="text-button" aria-label={`Inspect ${message.kind} event`} onClick={() => { setSelectedEventId(message.eventIds.at(-1)); setTraceOpen(true); }}>Trace</button></div><div className="session-message-content">{['assistant', 'reasoning'].includes(message.kind) ? <AgentMessage text={message.text} /> : message.text}</div></article>)}
      {session.error && !interruptionRecorded ? session.status === 'interrupted' ? <p className="session-status-note" role="status">{session.error}</p> : <ErrorNotice message={session.error} /> : null}<CommandFeedback command={interrupt} />
      {pendingApprovals.map(approval => <SessionApproval key={approval.id} approval={approval} session={session} engagementId={engagementId} actor={actor} refresh={refresh} />)}
      {session.status === 'running' ? <p className="session-status-note" role="status"><Bot size={17} />The agent is working. Open Trajectory to inspect recorded tools and provider events.</p> : null}
    </div>
    {showLatest ? <button type="button" className="text-button session-jump" onClick={() => { pinned.current = true; if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; setShowLatest(false); }}>Jump to latest<ArrowDown size={14} /></button> : null}
    <details className="session-draft-disclosure" data-waiting={Boolean(pendingApprovals.length)} open={!pendingApprovals.length || draftNextOpen || prompt.locked || composerFocused} onToggle={event => { if (pendingApprovals.length) setDraftNextOpen(event.currentTarget.open); }}><summary>Draft next prompt{draft.text.trim() ? ' · Draft saved' : ''}</summary>
    <form className="session-composer" onFocusCapture={() => setComposerFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setComposerFocused(false); }} onSubmit={event => { event.preventDefault(); if (!canSend || prompt.locked || !draft.text.trim()) return; pinned.current = true; void prompt.perform(`${sessionPath(engagementId, sessionId)}/turns`, { expectedRevision: session.revision, text: draft.text.trim(), runtimeSeconds: draft.runtimeSeconds, ...controls }); }}>
      <div className="session-composer-box"><textarea aria-label="Prompt the coding agent" placeholder="Describe the next task…" rows={3} maxLength={100_000} value={draft.text} readOnly={prompt.locked} disabled={!owner || session.status === 'archived'} onChange={event => { draft.text = event.target.value; redraw(n => n + 1); }} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} /><div className="session-composer-footer"><div className="session-agent-options">{catalogLoading ? <p className="field-help" role="status">Loading agent options…</p> : catalogError ? <ErrorNotice message={`Agent options could not be loaded. ${catalogError}`} retry={onRetryCatalog} /> : <SessionRunControls connection={connection} value={controls} disabled={prompt.locked || !owner || ['running', 'waiting-approval', 'archived'].includes(session.status)} onChange={value => { Object.assign(draft, value); redraw(n => n + 1); }} />}</div><div className="session-composer-actions"><label className="session-runtime" title="Maximum run time"><Clock3 size={14} aria-hidden="true" /><span className="sr-only">Maximum run time</span><select aria-label="Maximum run time" value={draft.runtimeSeconds} disabled={prompt.locked || !owner} onChange={event => { draft.runtimeSeconds = Number(event.target.value); redraw(n => n + 1); }}>{[{ seconds: 30, label: '30 seconds' }, { seconds: 120, label: '2 minutes' }, { seconds: 300, label: '5 minutes' }, { seconds: 600, label: '10 minutes' }, { seconds: 1800, label: '30 minutes' }, { seconds: 3600, label: '60 minutes' }].map(option => <option key={option.seconds} value={option.seconds}>{option.label}</option>)}</select></label><button type="submit" className="button primary session-send" aria-label={prompt.pending ? 'Sending…' : 'Send prompt'} disabled={!canSend || prompt.locked || !draft.text.trim()}><ArrowUp size={16} /><span>{prompt.pending ? 'Sending…' : 'Send'}</span></button></div></div></div>
      <details className="session-workspace-context"><summary><span><Bot size={14} />{providerName(session.provider)}</span><span><GitBranch size={14} />{session.branch ?? 'Branch not recorded'}</span><ChevronRight className="session-context-chevron" size={14} /></summary><div><span><Folder size={14} />{project?.name ?? session.projectId}</span><span>Isolated workspace</span><button type="button" className="text-button" onClick={onNewSession}>Change agent or branch in a new session</button></div></details>
      {catalog && connection && !controlsAvailable ? <p className="field-help" role="status">A selected model or permission is no longer available. Review the controls before sending.</p> : null}
      <CommandFeedback command={prompt} />
      <p className="session-composer-help">{!owner ? 'Only this session’s owner can send prompts or respond to approvals.' : session.status === 'archived' ? 'This session is archived.' : session.status === 'waiting-approval' ? 'Respond to the pending request above before sending another prompt.' : session.status === 'running' ? 'Wait for this turn to finish, or interrupt it before sending another prompt.' : !catalog ? 'You can keep drafting while agent options are checked.' : connection?.status !== 'ready' || !catalog.available ? <>A ready agent connection is required. <button type="button" className="text-button" onClick={onConnections}>Check connections</button></> : session.status === 'interrupted' ? 'This turn was interrupted. Review its output, then send a new prompt to continue within the selected run time.' : session.status === 'failed' ? 'Review the error above, then send a new prompt when you’re ready to try again.' : 'Ctrl/⌘ + Enter to send within the selected run time.'}</p>
    </form></details></div>
    {traceOpen ? <Trajectory events={detail.events} selected={selectedEvent} onSelect={setSelectedEventId} onClose={() => { setTraceOpen(false); traceToggle.current?.focus(); }} /> : null}</div>
  </>;
}

function CommandFeedback({ command, recoveryFirst = false }: { command: { error: string; pending: boolean; uncertain: boolean; saved: unknown; retry: () => Promise<void> }; recoveryFirst?: boolean }) {
  const error = command.error ? <ErrorNotice message={command.error} /> : null;
  const recovery = command.uncertain || command.saved ? <div className="session-command-recovery" role="status"><p>{command.saved ? 'The request is recorded. Refresh its result to continue.' : 'The result is not confirmed. Retry the exact request to check its outcome.'}</p><button type="button" className="button secondary" disabled={command.pending} onClick={() => { void command.retry(); }}>{command.saved ? 'Refresh saved result' : 'Retry exact request'}</button></div> : null;
  return recoveryFirst ? <>{recovery}{error}</> : <>{error}{recovery}</>;
}

function SessionDetails({ session, engagementId, actor, workItems, executionPending, refresh }: { session: HarnessSession; engagementId: string; actor: Actor; workItems: WorkItem[]; executionPending: boolean; refresh: () => Promise<void> }) {
  const [title, setTitle] = useState(session.title);
  const [reviewedRevision] = useState(session.revision);
  const command = useHarnessCommand<{ session: HarnessSession }>(actor.id, engagementId, `update:${session.id}`, async result => { if (result.session.id !== session.id) throw new Error('The update receipt does not match this session.'); await refresh(); });
  const owner = actor.kind === 'human' && session.ownerId === actor.id;
  return <details className="session-info"><summary>Session details</summary><div><dl><dt>Created</dt><dd>{dateTime(session.createdAt)}</dd><dt>Session</dt><dd>{session.id}</dd>{session.providerSessionId ? <><dt>Provider session</dt><dd>{session.providerSessionId}</dd></> : null}<dt>Connection</dt><dd>{session.connectionId}</dd><dt>Project</dt><dd>{session.projectId}</dd></dl><ExecutionAllowance engagementId={engagementId} compact />
    {owner ? <><SessionWorkLink session={session} engagementId={engagementId} actorId={actor.id} workItems={workItems} executionPending={executionPending} refresh={refresh} /><form onSubmit={event => { event.preventDefault(); if (title.trim() && !command.locked) void command.perform(sessionPath(engagementId, session.id), { expectedRevision: session.revision, title: title.trim() }, 'PATCH'); }}><label>Session title<input value={title} maxLength={160} disabled={command.locked} onChange={event => setTitle(event.target.value)} /></label><button className="button secondary" disabled={command.locked || !title.trim() || title.trim() === session.title}>Rename session</button></form><button type="button" className="text-button" disabled={command.locked || ['running', 'waiting-approval'].includes(session.status)} onClick={() => { void command.perform(sessionPath(engagementId, session.id), { expectedRevision: session.revision, archived: session.status !== 'archived' }, 'PATCH'); }}>{session.status === 'archived' ? 'Restore session' : 'Archive session'}</button><p className="field-help">Archiving keeps the recorded trajectory. Finish or interrupt an active turn first.</p>{reviewedRevision !== session.revision ? <p className="field-help">Current session revision {session.revision}.</p> : null}<CommandFeedback command={command} /></> : null}
  </div></details>;
}

function SessionWorkLink({ session, engagementId, actorId, workItems, executionPending, refresh }: { session: HarnessSession; engagementId: string; actorId: string; workItems: WorkItem[]; executionPending: boolean; refresh: () => Promise<void> }) {
  const [draft] = useState(() => creationRecovery({ actorId, engagementId, form: `harness:work-link-draft:${session.id}` }, () => ({ workItemId: session.workLink?.workItemId ?? '', shareResults: session.workLink?.shareResults ?? false, reviewedLinkRevision: session.workLink?.revision ?? 0 })));
  const [, redraw] = useState(0);
  const [saved, setSaved] = useState(false);
  const helpId = useId();
  const selectedWork = workItems.find(work => work.id === draft.workItemId);
  const command = useHarnessCommand<{ session: HarnessSession }>(actorId, engagementId, `work-link:${session.id}`, async (result, isCurrent) => {
    const returned = HarnessSessionSchema.parse(result.session);
    if (returned.id !== session.id || returned.ownerId !== actorId || returned.scope.engagementId !== engagementId) throw new Error('The sharing receipt does not match this session.');
    await refresh();
    if (!isCurrent()) return false;
    draft.workItemId = returned.workLink?.workItemId ?? ''; draft.shareResults = returned.workLink?.shareResults ?? false; draft.reviewedLinkRevision = returned.workLink?.revision ?? 0;
    setSaved(true); redraw(n => n + 1);
  });
  const active = ['running', 'waiting-approval'].includes(session.status) || executionPending;
  const stale = draft.reviewedLinkRevision !== (session.workLink?.revision ?? 0);
  const changed = draft.workItemId !== (session.workLink?.workItemId ?? '') || draft.shareResults !== (session.workLink?.shareResults ?? false);
  return <form className="session-work-link" onSubmit={event => {
    event.preventDefault(); if (command.locked || active || stale || !changed || (draft.workItemId && !selectedWork)) return;
    const body = HarnessWorkLinkUpdateSchema.parse({ expectedSessionRevision: session.revision, expectedLinkRevision: draft.reviewedLinkRevision, workItemId: selectedWork?.id ?? null, ...(selectedWork ? { expectedWorkRevision: selectedWork.revision } : {}), shareResults: Boolean(selectedWork && draft.shareResults) });
    setSaved(false); void command.perform(`${sessionPath(engagementId, session.id)}/work-link`, body, 'PATCH');
  }}>
    <fieldset disabled={command.locked || active}><legend>Task sharing</legend><label>Linked task<select aria-label="Linked task" aria-describedby={helpId} value={draft.workItemId} onChange={event => { draft.workItemId = event.target.value; draft.shareResults = false; setSaved(false); redraw(n => n + 1); }}><option value="">No linked task · private session</option>{draft.workItemId && !selectedWork ? <option value={draft.workItemId}>Linked task unavailable</option> : null}{workItems.map(work => <option key={work.id} value={work.id}>{work.title}</option>)}</select></label>
      <p id={helpId} className="field-help">{selectedWork ? 'Progress is shared with teammates who can access this task. Prompts, tools, and approval decisions stay private.' : 'Without a linked task, this session does not share task updates.'}</p>
      {selectedWork ? <label className="session-share-results"><input type="checkbox" aria-label="Also share final responses" checked={draft.shareResults} onChange={event => { draft.shareResults = event.target.checked; setSaved(false); redraw(n => n + 1); }} /><span>Also share final responses<span className="field-help">Each final agent response will be visible to teammates who can access the task.</span></span></label> : null}
    </fieldset>
    <p className="field-help">Changes apply to future turns. Updates already shared stay on their tasks.</p>
    {active ? <p className="field-help">Finish or interrupt the current turn and confirm it has stopped before changing task sharing.</p> : null}
    {stale && !command.locked ? <div role="status"><p>Task sharing changed elsewhere. Review the current settings before saving.</p><button type="button" className="button secondary" onClick={() => { draft.workItemId = session.workLink?.workItemId ?? ''; draft.shareResults = session.workLink?.shareResults ?? false; draft.reviewedLinkRevision = session.workLink?.revision ?? 0; setSaved(false); redraw(n => n + 1); }}>Review current task sharing</button></div> : null}
    <button type="submit" className="button secondary" disabled={command.locked || active || stale || !changed || Boolean(draft.workItemId && !selectedWork)}>Save task sharing</button>
    {saved && !stale ? <p role="status">Task sharing saved.</p> : null}<CommandFeedback command={command} />
  </form>;
}

function SessionApproval({ approval, session, engagementId, actor, refresh }: { approval: HarnessApproval; session: HarnessSession; engagementId: string; actor: Actor; refresh: () => Promise<void> }) {
  const recoveryKey = { actorId: actor.id, engagementId, form: `harness:approval-draft:${session.id}:${approval.id}` };
  const [draft] = useState(() => creationRecovery(recoveryKey, () => ({ answers: {} as Record<string, string[]> })));
  const [, redraw] = useState(0);
  const answers = draft.answers;
  const recoveryRegion = useRef<HTMLDivElement>(null);
  const decisionControl = useRef<HTMLButtonElement | null>(null);
  function answer(questionId: string, value: string) { draft.answers = { ...draft.answers, [questionId]: [value] }; redraw(n => n + 1); }
  const command = useHarnessCommand<{ approval: HarnessApproval; session: HarnessSession }>(actor.id, engagementId, `approval:${session.id}:${approval.id}`, async result => {
    if (result.approval.id !== approval.id || result.session.id !== session.id) throw new Error('The response does not match this approval.');
    // The confirmed response owns the locked draft; the command retains its exact body if refreshing fails.
    releaseCreationRecovery(recoveryKey, draft);
    await refresh();
  });
  const canDecide = actor.kind === 'human' && session.ownerId === actor.id && approval.status === 'pending' && !command.locked;
  const unanswered = approval.questions?.filter(question => !answers[question.id]?.[0]?.trim()).length ?? 0;
  const recovering = Boolean(command.uncertain || command.saved);
  useEffect(() => {
    if (!recovering || command.pending || !decisionControl.current) return;
    const active = document.activeElement;
    if (active === decisionControl.current || active === document.body) {
      const retry = recoveryRegion.current?.querySelector<HTMLButtonElement>('button');
      recoveryRegion.current?.scrollIntoView({ block: 'nearest' });
      retry?.focus({ preventScroll: true });
    }
    decisionControl.current = null;
  }, [recovering, command.pending]);
  function respond(decision: 'approve' | 'deny', control: HTMLButtonElement) {
    if (!canDecide) return;
    decisionControl.current = control;
    void command.perform(`${sessionPath(engagementId, session.id)}/approvals/${encodeURIComponent(approval.id)}`, { expectedRevision: approval.revision, decision, ...(approval.questions?.length ? { answers } : {}) });
  }
  return <section className="session-approval" data-approval-id={approval.id} aria-label="Agent approval request" tabIndex={-1}>
    <ResolutionGuide title={approval.title} description={approval.description} label="Agent request guidance">
      {recovering ? <div ref={recoveryRegion} className="session-approval-recovery"><CommandFeedback command={command} recoveryFirst /></div> : <p className="session-approval-instruction">{approvalInstruction(approval)}</p>}
      <SessionApprovalFields approval={approval} answers={answers} disabled={!canDecide} onAnswer={answer} />
      {approval.data !== undefined ? <details className="session-approval-record"><summary>Exact requested operation</summary><pre>{JSON.stringify(approval.data, null, 2)}</pre></details> : null}
      {!recovering ? <><p className="session-approval-progress" role="status">{!canDecide && !command.locked ? 'Only this session’s owner can respond to this request.' : command.pending ? 'Sending your decision…' : unanswered ? `${unanswered === 1 ? '1 question needs an answer' : `${unanswered} questions need answers`} before you can ${approval.kind === 'input' ? 'send your response' : 'approve this request'}. You can still deny the request.` : approval.questions?.length ? 'Your answers are ready. Send them when you’re ready to continue.' : 'Your decision applies to this request.'}</p>
        <div className="resolution-actions session-approval-actions"><button type="button" className="button primary" disabled={!canDecide || unanswered > 0} onClick={event => respond('approve', event.currentTarget)}>{approval.kind === 'input' ? 'Send response' : 'Approve request'}</button><button type="button" className="button secondary" disabled={!canDecide} onClick={event => respond('deny', event.currentTarget)}>Deny request</button></div><CommandFeedback command={command} /></> : null}
    </ResolutionGuide>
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
