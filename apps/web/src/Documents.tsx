import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import Collaboration from '@tiptap/extension-collaboration';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { encodeFrontier } from '@coform/document-sync/frontier';
import { ArrowDownToLine, ArrowLeft, ArrowRight, Bold, Bot, Check, ChevronDown, FileText, GitBranch, Heading2, History, Italic, List, MessageSquare, MessageSquarePlus, Plus, Radio, Save, Search, ShieldCheck, X } from 'lucide-react';
import type { Actor, ArtifactVersion, SharedDocument, WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, EmptyState, ErrorNotice, Loading, Modal } from './components';
import { DocumentConditions } from './Conditions';
import { DocumentSuggestions } from './DocumentSuggestions';
import { PrerequisiteReview, prerequisiteCommand, requiresPrerequisiteReview, usePrerequisiteReview } from './WorkPrerequisites';
import { resolveDocumentDiscussion } from './document-discussion';
import { DocumentSuggestionRequests } from './DocumentSuggestionRequests';
import { editorSelectionAnchor, type ProposalSelection } from './document-proposals';
import { CreationIntent } from './creation-intent';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { documentStarterKit } from './document-editor';
import './document-navigation.css';

type WorkspaceDocument = SharedDocument & { collaborationEnabled?: boolean };
interface DocumentCreationRecovery {
  open: boolean;
  title: string;
  creation: { current: CreationIntent<{ document: SharedDocument }> | null };
  createdDocument: SharedDocument | null;
}

interface DiscussionNavigationProps {
  discussionDocumentId: string | null;
  onOpenDiscussion: (documentId: string, workItemId: string) => void;
  onBeforeDocumentChange: () => boolean;
  onDocumentSelectionChange: (documentId: string | null) => void;
}

export function Documents({ data, actor, refresh, onNotice, onSelectWork, discussionDocumentId, onOpenDiscussion, onBeforeDocumentChange, onDocumentSelectionChange }: { data: EngagementData; actor: Actor; refresh: () => Promise<void>; onNotice: (message: string) => void; onSelectWork: (work: WorkItem) => void } & DiscussionNavigationProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const linkedDocumentId = new URLSearchParams(location.hash.replace(/^#/, '')).get('document');
  const handledLink = useRef<string | null>(null);
  const [navigationError, setNavigationError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const recoveryKey = { actorId: actor.id, engagementId: data.engagement.id, form: 'document:new' };
  const [recovery] = useState(() => creationRecovery<DocumentCreationRecovery>(recoveryKey, () => ({ open: false, title: '', creation: { current: null }, createdDocument: null })));
  const [creating, setCreatingState] = useState(recovery.open);
  const setCreating = (value: boolean) => { recovery.open = value; setCreatingState(value); };
  const [title, setTitle] = useState(recovery.title);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(recovery.creation.current?.uncertain ? 'A previous save is unconfirmed. Retry save to check the same request.' : '');
  const [dirty, setDirty] = useState(false);
  const creation = recovery.creation;
  const [createdDocument, setCreatedDocumentState] = useState<SharedDocument | null>(recovery.createdDocument ?? recovery.creation.current?.saved?.document ?? null);
  const setCreatedDocument = (value: SharedDocument | null) => { recovery.createdDocument = value; setCreatedDocumentState(value); };
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | 'draft' | 'accepted'>('all');
  const [sort, setSort] = useState<'updated' | 'title-asc' | 'title-desc'>('updated');
  const library = useMemo(() => {
    const members = new Map(data.members.map((member) => [member.id, member]));
    const artifacts = new Map(data.artifacts.map((artifact) => [artifact.id, artifact]));
    const workItems = new Map(data.workItems.map((work) => [work.id, work]));
    const runs = new Map((data.runs ?? []).map((run) => [run.id, run]));
    return data.documents.map((document) => {
      const author = members.get(document.updatedBy.id);
      const version = document.acceptedArtifactId ? artifacts.get(document.acceptedArtifactId) : undefined;
      const linkedWork = document.workItemId ? workItems.get(document.workItemId) : undefined;
      const originatingRun = document.runId ? runs.get(document.runId) : undefined;
      const preparedBy = originatingRun ? members.get(originatingRun.actor.id) : undefined;
      const text = plainText(document.content);
      return { document, author, version, linkedWork, preparedBy, text, searchText: [document.title, text, author?.name, linkedWork?.title, preparedBy?.name].filter(Boolean).join(' ').toLocaleLowerCase() };
    });
  }, [data.documents, data.members, data.artifacts, data.workItems, data.runs]);
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const filtered = library.filter((entry) => (status === 'all' || (status === 'accepted' ? Boolean(entry.version) : !entry.version)) && terms.every((term) => entry.searchText.includes(term))).sort((a, b) => {
    const titleOrder = a.document.title.localeCompare(b.document.title, undefined, { sensitivity: 'base', numeric: true });
    if (sort !== 'updated') return (sort === 'title-asc' ? titleOrder : -titleOrder) || a.document.id.localeCompare(b.document.id);
    return Date.parse(b.document.updatedAt) - Date.parse(a.document.updatedAt) || titleOrder || a.document.id.localeCompare(b.document.id);
  });
  const hasFilters = terms.length > 0 || status !== 'all';
  const clearFilters = () => { setQuery(''); setStatus('all'); };
  const selected = data.documents.find((document) => document.id === selectedId) as WorkspaceDocument | undefined;
  const libraryRows = useRef(new Map<string, HTMLButtonElement>());
  const librarySearch = useRef<HTMLInputElement>(null);
  const previousSelection = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = previousSelection.current;
    previousSelection.current = selected?.id;
    if (previous && !selected) (libraryRows.current.get(previous) ?? librarySearch.current)?.focus();
  }, [selected?.id]);
  const select = (id: string | null) => {
    if (dirty && !window.confirm('This document has unsaved changes. Leave this draft?')) return;
    if (!onBeforeDocumentChange()) return;
    setSelectedId(id); setDirty(false); setNavigationError('');
    void navigate({ to: '/', search: { engagement: data.engagement.id, channel: '', view: 'documents' }, hash: id ? `document=${encodeURIComponent(id)}` : '' });
  };
  useEffect(() => {
    const restoreSelection = () => {
      // Suppress a second prompt while the replacement navigation commits.
      handledLink.current = linkedDocumentId;
      void navigate({ to: '/', search: { engagement: data.engagement.id, channel: '', view: 'documents' }, hash: selectedId ? `document=${encodeURIComponent(selectedId)}` : '', replace: true });
    };
    if (!linkedDocumentId) {
      if (handledLink.current && location.search.view === 'documents' && selectedId) {
        if (dirty && !window.confirm('This document has unsaved changes. Leave this draft?')) { restoreSelection(); return; }
        if (!onBeforeDocumentChange()) { restoreSelection(); return; }
        setSelectedId(null); setDirty(false); setNavigationError('');
      }
      handledLink.current = null; return;
    }
    if (handledLink.current === linkedDocumentId) return;
    if (selectedId === linkedDocumentId) { handledLink.current = linkedDocumentId; return; }
    if (dirty && !window.confirm('This document has unsaved changes. Open the linked draft?')) { restoreSelection(); return; }
    if (!onBeforeDocumentChange()) { restoreSelection(); return; }
    handledLink.current = linkedDocumentId;
    if (!data.documents.some((document) => document.id === linkedDocumentId)) {
      setSelectedId(null); setDirty(false); setNavigationError('The linked document is not available in this engagement.'); return;
    }
    setSelectedId(linkedDocumentId); setDirty(false); setNavigationError('');
  }, [linkedDocumentId, location.search.view, data.engagement.id, data.documents, dirty, selectedId, onBeforeDocumentChange, navigate]);
  useEffect(() => { onDocumentSelectionChange(selected?.id ?? null); }, [selected?.id, onDocumentSelectionChange]);
  function openCreate() {
    creationRecovery(recoveryKey, () => recovery);
    creation.current = null; setCreatedDocument(null); setTitle(''); setError(''); setCreating(true);
    recovery.title = '';
  }
  function closeCreate() {
    if (pending) return;
    if (creation.current?.uncertain && !window.confirm('This document save is still unconfirmed. It may already be recorded. Close without resolving it?')) return;
    setCreating(false);
    releaseCreationRecovery(recoveryKey, recovery);
  }
  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    const intent = creation.current ?? new CreationIntent<{ document: SharedDocument }>(`/api/engagements/${data.engagement.id}/documents`, { title: title.trim(), content: '<p></p>' });
    creation.current = intent;
    recovery.title = title;
    setPending(true); setError('');
    try {
      const result = await intent.execute();
      setCreatedDocument(result.document);
      try {
        await refresh(); setTitle(''); setCreating(false); select(result.document.id); releaseCreationRecovery(recoveryKey, recovery); onNotice('Shared document created.');
      } catch (cause) { setError(`Your document is saved. The library could not refresh: ${errorMessage(cause)}`); }
    } catch (cause) {
      if (!intent.uncertain) creation.current = null;
      setError(intent.uncertain ? `The save could not be confirmed. Retry save to check the same request. ${errorMessage(cause)}` : errorMessage(cause));
    }
    finally { setPending(false); }
  }
  return <div className="documents-view">
    {navigationError ? <ErrorNotice message={navigationError} /> : null}
    {selected ? <DocumentView key={selected.id} document={selected} data={data} actor={actor} onBack={() => select(null)} refresh={refresh} onNotice={onNotice} onDirtyChange={setDirty} onSelectWork={onSelectWork} discussionOpen={discussionDocumentId === selected.id} onOpenDiscussion={onOpenDiscussion} /> : <>
      <div className="surface-header">
        <p className="surface-summary">Shared drafts and accepted versions</p>
        <button className="button secondary small" onClick={openCreate}><Plus size={14} />New document</button>
      </div>
      <div className="documents-content">
        {library.length > 0 ? <>
          <div className="document-library-toolbar" role="search" aria-label="Document library">
            <label className="search-field"><Search size={15} aria-hidden="true" /><input ref={librarySearch} type="search" aria-label="Search documents" placeholder="Search documents…" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            <label className="document-library-filter"><span>Status</span><select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="all">All statuses</option><option value="draft">Draft only</option><option value="accepted">Has accepted version</option></select></label>
            <label className="document-library-sort"><span>Sort</span><select value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}><option value="updated">Recently updated</option><option value="title-asc">Title A–Z</option><option value="title-desc">Title Z–A</option></select></label>
          </div>
          <div className="document-library-results"><span role="status" aria-live="polite" aria-atomic="true">{hasFilters ? `${filtered.length} of ${library.length} documents` : `${library.length} ${library.length === 1 ? 'document' : 'documents'}`}</span>{hasFilters && filtered.length > 0 ? <button className="text-button" onClick={clearFilters}>Clear filters</button> : null}</div>
          {filtered.length ? <div className="document-list">{filtered.map(({ document, author, version, linkedWork, preparedBy, text }) => <button className="document-card" key={document.id} ref={(element) => { if (element) libraryRows.current.set(document.id, element); else libraryRows.current.delete(document.id); }} onClick={() => select(document.id)}>
            <FileText className="document-file-icon" size={21} strokeWidth={1.5} aria-hidden="true" />
            <div className="document-card-copy"><h3>{document.title}</h3><p>{text.slice(0, 180) || 'No content yet.'}</p>
              {linkedWork ? <span className="document-work-attribution"><GitBranch size={12} aria-hidden="true" />{linkedWork.title}</span> : null}
              {document.runId ? <span className="document-agent-attribution">Prepared by {preparedBy?.name ?? 'an agent'} · Agent</span> : null}
            </div>
            <div className="document-card-meta"><span className={`document-state ${version ? 'accepted' : ''}`}>{version ? <><ShieldCheck size={11} aria-hidden="true" />Accepted v{version.sourceRevision} · Draft v{document.revision}</> : `Draft v${document.revision}`}</span>
              <div className="document-card-footer"><span>{author?.name ?? 'Team'}</span><time dateTime={document.updatedAt} title={`Updated ${dateTime(document.updatedAt)}`}>{new Date(document.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time></div>
            </div><ArrowRight className="document-open-icon" size={15} aria-hidden="true" />
          </button>)}</div> : <EmptyState title="No documents match" description="Try a different search or clear the status filter." icon={<Search size={24} />} action={<button className="button secondary" onClick={clearFilters}>Clear filters</button>} />}
        </> : <EmptyState title="No documents yet" description="Create a shared draft for a brief, requirements, or a decision record." action={<button className="button primary" onClick={openCreate}><Plus size={14} />Create document</button>} />}
      </div>
    </>}
    {creating ? <Modal title={createdDocument ? 'Document created' : 'New document'} description={createdDocument ? `“${createdDocument.title}” is saved. Open it to continue.` : 'Create a shared draft in this engagement.'} onClose={closeCreate}>
      <form className="stack-form" onSubmit={(event) => { void create(event); }}>
        {!createdDocument ? <label>Document title<input autoFocus required disabled={pending || Boolean(creation.current?.uncertain)} maxLength={240} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Campaign requirements" /></label> : null}
        {error ? <ErrorNotice message={error} /> : null}
        <div className="form-actions"><button className="button secondary" type="button" disabled={pending} onClick={closeCreate}>{createdDocument ? 'Close' : 'Cancel'}</button><button className="button primary" disabled={pending || (!creation.current && !title.trim())}>{pending ? createdDocument ? 'Opening…' : 'Creating…' : createdDocument ? 'Open saved document' : creation.current?.uncertain ? 'Retry save' : 'Create document'}<ArrowRight size={15} /></button></div>
      </form>
    </Modal> : null}
  </div>;
}

function DocumentView({ document, data, actor, onBack, refresh, onNotice, onDirtyChange, onSelectWork, discussionOpen, onOpenDiscussion }: { document: WorkspaceDocument; data: EngagementData; actor: Actor; onBack: () => void; refresh: () => Promise<void>; onNotice: (message: string) => void; onDirtyChange: (dirty: boolean) => void; onSelectWork: (work: WorkItem) => void; discussionOpen: boolean; onOpenDiscussion: DiscussionNavigationProps['onOpenDiscussion'] }) {
  const [live, setLive] = useState(document.collaborationEnabled ?? false);
  const [showHistory, setShowHistory] = useState(false);
  const documentHeading = useRef<HTMLDivElement>(null);
  const [matchingAuthoredTitle, setMatchingAuthoredTitle] = useState(false);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const historyTrigger = useRef<HTMLButtonElement>(null);
  const historyWasOpen = useRef(false);
  const historyId = useId();
  const historyHeadingId = useId();
  // A document opens once; durable-save updates must not move editing focus.
  useLayoutEffect(() => { documentHeading.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    if (showHistory) {
      historyHeading.current?.focus({ preventScroll: true });
      historyHeading.current?.scrollIntoView({ block: 'nearest' });
    } else if (historyWasOpen.current) historyTrigger.current?.focus();
    historyWasOpen.current = showHistory;
  }, [showHistory]);
  const [reviewSubmission, setReviewSubmission] = useState(false);
  const [proposalSelection, setProposalSelection] = useState<ProposalSelection | null>(null);
  const [agentSelection, setAgentSelection] = useState<ProposalSelection | null>(null);
  const [saveState, setSaveState] = useState({ dirty: false, revision: document.durableRevision, confirmed: true });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const versions = data.artifacts.filter((artifact) => artifact.documentId === document.id && !artifact.workItemId).sort((a, b) => b.revision - a.revision);
  const accepted = versions.find((artifact) => artifact.id === document.acceptedArtifactId);
  const linkedWork = data.workItems.find((work) => work.id === document.workItemId);
  const originatingRun = (data.runs ?? []).find((run) => run.id === document.runId);
  const preparedBy = data.members.find((member) => member.id === originatingRun?.actor.id);
  const discussion = resolveDocumentDiscussion(data, document.id);
  const activeExecution = (data.runs ?? []).some((run) => run.workItemId === linkedWork?.id && run.status === 'running');
  const currentDraftAccepted = accepted?.sourceRevision === saveState.revision && document.revision === saveState.revision;
  const currentCandidate = data.artifacts.find((artifact) => artifact.id === linkedWork?.artifactVersionId);
  const alreadySubmitted = Boolean(currentCandidate && accepted && currentCandidate.documentId === document.id && currentCandidate.digest === accepted.digest && currentCandidate.sourceRevision === accepted.sourceRevision);
  const maySubmit = !alreadySubmitted && linkedWork && ['verifying', 'rework', 'blocked'].includes(linkedWork.status) && !activeExecution && currentDraftAccepted && !saveState.dirty && saveState.confirmed;
  const stateChanged = useCallback((state: { dirty: boolean; revision: number; confirmed: boolean }) => { setSaveState(state); onDirtyChange(state.dirty); }, [onDirtyChange]);

  useEffect(() => { if (document.collaborationEnabled) setLive(true); }, [document.collaborationEnabled]);
  useEffect(() => {
    if (!saveState.dirty) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [saveState.dirty]);

  async function accept() {
    setPending(true); setError('');
    try { await api(`/api/documents/${document.id}/accept`, { method: 'POST', body: { expectedRevision: saveState.revision } }); await refresh(); onNotice(`Document revision ${saveState.revision} accepted as an immutable artifact.`); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  async function submitForReview() {
    if (!linkedWork || !maySubmit) return;
    if (requiresPrerequisiteReview(linkedWork)) { setReviewSubmission(true); return; }
    setPending(true); setError('');
    try { await api(`/api/documents/${document.id}/submit`, { method: 'POST', body: { expectedRevision: saveState.revision, expectedWorkRevision: linkedWork.revision } }); await refresh(); onNotice('Document submitted as a new work candidate. Independent review is required.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <div className="document-view"><div className="surface-header"><button className="text-button" onClick={onBack}><ArrowLeft size={18} />Back to documents</button><div className="document-header-tools"><button ref={historyTrigger} className={`button secondary small ${showHistory ? 'selected-button' : ''}`} aria-expanded={showHistory} aria-controls={showHistory ? historyId : undefined} onClick={() => setShowHistory(!showHistory)}><History size={14} />Versions<span>{versions.length}</span></button>{!live ? <button className="button secondary small" disabled={saveState.dirty} title={saveState.dirty ? 'Save the draft before enabling live editing' : 'Connect to the shared document service'} onClick={() => { setSaveState({ dirty: false, confirmed: false, revision: document.durableRevision }); setLive(true); }}><Radio size={14} />Live editing</button> : <span className="live-document-label"><Radio size={13} />Shared editing</span>}</div></div><div className="document-page">{showHistory ? <section id={historyId} className="version-history document-version-history" aria-labelledby={historyHeadingId}><header className="document-version-heading"><h2 ref={historyHeading} id={historyHeadingId} tabIndex={-1}>Accepted versions</h2><button type="button" className="text-button" onClick={() => setShowHistory(false)}>Close versions</button></header>{versions.length ? versions.map((version) => <div key={version.id}><span className="version-icon"><FileText size={17} /></span><div><strong>Document revision {version.sourceRevision}</strong><span>{dateTime(version.createdAt)} · {data.members.find((member) => member.id === version.createdBy.id)?.name ?? version.createdBy.id}</span><code>{version.digest.slice(0, 24)}…</code></div><button className="icon-button" aria-label={`Download accepted revision ${version.sourceRevision}`} onClick={() => { void download(version.id, `${document.title}-v${version.sourceRevision}.html`).catch((cause) => setError(errorMessage(cause))); }}><ArrowDownToLine size={16} /></button></div>) : <p className="section-empty">Accept a saved draft to create the first immutable version.</p>}</section> : null}<div className="document-heading" ref={documentHeading} role="region" aria-label={`Document: ${document.title}`} tabIndex={-1}>{!matchingAuthoredTitle ? <h1>{document.title}</h1> : null}{linkedWork ? <div className="document-origin"><GitBranch size={13} /><span>Working draft for <button type="button" className="document-work-link" onClick={() => onSelectWork(linkedWork)}>{linkedWork.title}</button>{document.runId ? <span> · Prepared by {preparedBy?.name ?? 'an agent'} · Agent</span> : null}</span></div> : null}<div className="document-discussion-action">{discussion.state === 'available' ? <button id={`document-discussion-trigger-${document.id}`} className="button secondary small" aria-expanded={discussionOpen} aria-controls={`document-discussion-${document.id}`} onClick={() => onOpenDiscussion(document.id, discussion.binding.work.id)}><MessageSquare size={14} />{discussionOpen ? 'Discussion' : 'Open discussion'}</button> : discussion.state === 'unavailable' ? <p className="field-help">{discussion.message}</p> : null}</div><div className="document-metadata"><span>{data.members.find((member) => member.id === document.updatedBy.id)?.name ?? 'a team member'}</span><span>·</span><time dateTime={document.updatedAt}>{dateTime(document.updatedAt)}</time>{(document.contributors?.length ?? 0) > 1 ? <span className="document-contributors">Contributors: {document.contributors?.map((contributor) => `${data.members.find((member) => member.id === contributor.id)?.name ?? 'Former member'}${contributor.kind === 'agent' ? ' (Agent)' : ''}`).join(', ')}</span> : null}</div></div>{error ? <ErrorNotice message={error} /> : null}{live ? <LiveEditor document={document} onMatchingTitleChange={setMatchingAuthoredTitle} onStateChange={stateChanged} refresh={refresh} onSuggest={setProposalSelection} onAskAgent={actor.kind === 'human' ? setAgentSelection : undefined} /> : <DraftEditor document={document} onMatchingTitleChange={setMatchingAuthoredTitle} onStateChange={stateChanged} refresh={refresh} onNotice={onNotice} />}<DocumentSuggestionRequests document={document} data={data} actor={actor} live={live} saveState={saveState} selection={agentSelection} onCloseSelection={() => setAgentSelection(null)} refresh={refresh} onNotice={onNotice} onSelectWork={onSelectWork} /><DocumentSuggestions documentId={document.id} actor={actor} members={data.members} live={live} saveState={saveState} selection={proposalSelection} onCloseSelection={() => setProposalSelection(null)} refresh={refresh} onNotice={onNotice} /><div className="document-acceptance"><div><ShieldCheck size={18} /><span><strong>{accepted ? `Accepted revision ${accepted.sourceRevision}` : 'Ready for a shared decision?'}</strong><p>{accepted ? 'Accepted versions remain immutable as the draft evolves.' : 'Accept a durably saved version to preserve the agreed document.'}</p></span></div><button className="button secondary small" disabled={pending || actor.kind !== 'human' || saveState.dirty || !saveState.confirmed || accepted?.sourceRevision === saveState.revision} onClick={() => { void accept(); }}>{pending ? 'Accepting…' : <><Check size={14} />Accept v{saveState.revision}</>}</button></div>{linkedWork ? <div className="document-submit-review"><div><GitBranch size={17} /><span><strong>Return this draft to the work</strong><p>{activeExecution ? 'An execution is still active. Wait for it to finish or hand off the work before submitting.' : ['completed', 'cancelled'].includes(linkedWork.status) ? 'This work is closed. Its accepted candidate stays unchanged.' : alreadySubmitted && currentDraftAccepted && !saveState.dirty ? 'This accepted draft is the current work candidate. It is awaiting independent review.' : !currentDraftAccepted || saveState.dirty ? 'Accept the current draft before submitting it as a work candidate.' : 'Submission creates a new immutable candidate for independent review. Existing evidence stays bound to its previous candidate.'}</p></span></div><button className="button primary small" disabled={pending || !maySubmit} onClick={() => { void submitForReview(); }}>{pending ? 'Submitting…' : alreadySubmitted && currentDraftAccepted && !saveState.dirty ? 'Submitted for review' : 'Submit for review'}<ArrowRight size={14} /></button></div> : null}<DocumentConditions document={document} data={data} actor={actor} refresh={refresh} onNotice={onNotice} />{reviewSubmission && linkedWork ? <DocumentCandidateReview document={document} work={linkedWork} data={data} saveState={saveState} maySubmit={Boolean(maySubmit)} refresh={refresh} onClose={() => setReviewSubmission(false)} onSubmitted={() => { setReviewSubmission(false); onNotice('Document submitted as a new work candidate with its exact prerequisite receipt.'); }} /> : null}</div></div>;
}


function DocumentCandidateReview({ document, work, data, saveState, maySubmit, refresh, onClose, onSubmitted }: { document: WorkspaceDocument; work: WorkItem; data: EngagementData; saveState: { dirty: boolean; revision: number; confirmed: boolean }; maySubmit: boolean; refresh: () => Promise<void>; onClose: () => void; onSubmitted: () => void }) {
  const [viewed] = useState({ documentRevision: saveState.revision, workRevision: work.revision });
  const [pending, setPending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const review = usePrerequisiteReview(work, data);
  const stale = !maySubmit || saveState.dirty || !saveState.confirmed || document.revision !== viewed.documentRevision || saveState.revision !== viewed.documentRevision || work.revision !== viewed.workRevision;
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (stale || pending || attempted || !review.allowed) return;
    setPending(true); setAttempted(true); setError('');
    try { await api(`/api/documents/${document.id}/submit`, { method: 'POST', body: { expectedRevision: viewed.documentRevision, expectedWorkRevision: viewed.workRevision, ...prerequisiteCommand(review) } }); await refresh(); if (mounted.current) onSubmitted(); }
    catch (cause) { if (mounted.current) setError(`${errorMessage(cause)} Close and refresh this document before reviewing another submission.`); }
    finally { if (mounted.current) setPending(false); }
  }
  return <Modal title="Review prerequisites for this candidate" description="Submit this exact accepted draft as a new work candidate. Customer acceptance remains a separate decision." onClose={onClose}><form className="stack-form" onSubmit={(event) => { void submit(event); }}><p>{document.title} · draft v{viewed.documentRevision}<br />{work.title} · work v{viewed.workRevision}</p><PrerequisiteReview review={review} work={work} data={data} disabled={pending || attempted || stale} />{stale ? <ErrorNotice message="The draft or work changed while you reviewed it. Close and inspect the current accepted draft before submitting." /> : null}{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Cancel</button><button className="button primary" disabled={pending || attempted || stale || !review.allowed}>{pending ? 'Submitting…' : 'Submit reviewed candidate'}</button></div></form></Modal>;
}

interface EditorProps { document: WorkspaceDocument; onMatchingTitleChange: (matching: boolean) => void; onStateChange: (state: { dirty: boolean; revision: number; confirmed: boolean }) => void; refresh: () => Promise<void> }

function DraftEditor({ document, onMatchingTitleChange, onStateChange, refresh, onNotice }: EditorProps & { onNotice: (message: string) => void }) {
  const [dirty, setDirty] = useState(false);
  const [baseRevision, setBaseRevision] = useState(document.revision);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const mounted = useRef(false);
  const saving = useRef(false);
  const refreshGeneration = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const editor = useEditor({ extensions: [documentStarterKit], content: document.content, immediatelyRender: false, editorProps: { attributes: { role: 'textbox', 'aria-label': 'Document content', 'aria-multiline': 'true', class: 'rich-editor' } }, onUpdate: () => setDirty(true) });
  useMatchingDocumentTitle(editor, document.title, onMatchingTitleChange);
  useEffect(() => { onStateChange({ dirty, revision: baseRevision, confirmed: !dirty }); }, [dirty, baseRevision, onStateChange]);
  useEffect(() => {
    // A command acknowledgement can be newer than the parent's cached snapshot.
    // Only a newer snapshot may replace a clean editor, never that older cache.
    if (!dirty && !pending && editor && document.revision > baseRevision) { editor.commands.setContent(document.content, { emitUpdate: false }); setBaseRevision(document.revision); }
  }, [document.content, document.revision, dirty, pending, editor, baseRevision]);
  async function refreshSaved() {
    const generation = ++refreshGeneration.current;
    try { await refresh(); if (mounted.current && generation === refreshGeneration.current) setRefreshError(''); }
    catch (cause) { if (mounted.current && generation === refreshGeneration.current) setRefreshError(`The submitted draft was saved, but workspace details could not refresh. ${errorMessage(cause)}`); }
  }
  async function save() {
    if (!editor || saving.current) return;
    const submitted = { expectedRevision: baseRevision, content: editor.getHTML() };
    saving.current = true;
    setPending(true); setError('');
    try {
      const result = await api<{ document: SharedDocument }>(`/api/documents/${document.id}`, { method: 'PUT', body: submitted });
      if (!mounted.current) return;
      setBaseRevision(result.document.revision);
      // The acknowledgement covers only the submitted HTML. Later typing stays
      // in the editor and requires another save against this acknowledged base.
      setDirty(editor.getHTML() !== submitted.content);
      await refreshSaved();
      if (mounted.current) onNotice(`Document revision ${result.document.revision} durably saved.`);
    }
    catch (cause) { if (mounted.current) setError(errorMessage(cause)); }
    finally { saving.current = false; if (mounted.current) setPending(false); }
  }
  return <><div className="editor-bar">{editor ? <EditorToolbar editor={editor} /> : null}<span className={`document-save-state ${dirty ? 'unsaved' : ''}`}>{dirty ? 'Unsaved changes' : `Saved · v${baseRevision}`}</span><button className="button primary small" disabled={!dirty || pending} onClick={() => { void save(); }}><Save size={13} />{pending ? 'Saving…' : 'Save draft'}</button></div>{editor ? <EditorContent editor={editor} /> : <Loading text="Opening the editor…" />}{document.revision > baseRevision && dirty ? <div className="info-notice">A newer revision is available. Your draft is preserved; saving will check for conflicts.</div> : null}{error ? <ErrorNotice message={error} /> : null}{refreshError ? <div className="document-refresh-warning"><ErrorNotice message={refreshError} retry={() => { void refreshSaved(); }} /></div> : null}</>;
}

function LiveEditor({ document, onMatchingTitleChange, onStateChange, refresh, onSuggest, onAskAgent }: EditorProps & { onSuggest: (selection: ProposalSelection) => void; onAskAgent: ((selection: ProposalSelection) => void) | undefined }) {
  const [connection, setConnection] = useState('connecting');
  const [authenticated, setAuthenticated] = useState(false);
  const [initialSynced, setInitialSynced] = useState(false);
  const [writeAuthorized, setWriteAuthorized] = useState(false);
  const [error, setError] = useState('');
  const [liveDocument, setLiveDocument] = useState<Y.Doc | null>(null);
  const [revision, setRevision] = useState(document.durableRevision);
  const [saved, setSaved] = useState(false);
  const [hasLocalChanges, setHasLocalChanges] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const mounted = useRef(false);
  const refreshGeneration = useRef(0);
  const receipt = useRef<{ revision: number; stateDigest: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function refreshSaved() {
    const generation = ++refreshGeneration.current;
    try { await refresh(); if (mounted.current && generation === refreshGeneration.current) setRefreshError(''); }
    catch (cause) { if (mounted.current && generation === refreshGeneration.current) setRefreshError(`The last document revision was durably saved, but workspace details could not refresh. ${errorMessage(cause)}`); }
  }
  const callbacks = useRef({ refresh: refreshSaved });
  callbacks.current = { refresh: refreshSaved };

  useEffect(() => {
    const ydoc = new Y.Doc();
    let cancelled = false;
    let provider: HocuspocusProvider;
    let checkGeneration = 0;
    const checkSaved = async () => {
      const generation = ++checkGeneration;
      setSaved(false);
      const expected = receipt.current;
      if (!expected) return;
      const digest = await stateDigest(ydoc);
      if (cancelled || generation !== checkGeneration) return;
      const matches = expected.stateDigest.replace(/^sha256:/, '') === digest;
      setSaved(matches);
      if (matches) setHasLocalChanges(false);
    };
    const update = (_update: Uint8Array, origin: unknown) => {
      if (origin !== provider) setHasLocalChanges(true);
      void checkSaved();
    };
    provider = new HocuspocusProvider({
      url: (import.meta.env['VITE_REALTIME_URL'] as string | undefined) ?? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${import.meta.env.DEV ? location.host : `${location.hostname}:3002`}/collaboration`,
      name: document.id,
      document: ydoc,
      token: 'session',
      onStatus: ({ status }) => { if (!cancelled) { setConnection(status); if (status !== 'connected') { setAuthenticated(false); setInitialSynced(false); setWriteAuthorized(false); setSaved(false); receipt.current = null; } } },
      onAuthenticated: ({ scope }) => { if (!cancelled) { setAuthenticated(true); setWriteAuthorized(scope === 'read-write'); setError(''); } },
      onSynced: ({ state }) => { if (!cancelled && state) setInitialSynced(true); },
      onAuthenticationFailed: ({ reason }) => { if (!cancelled) { setError(`Live editing authorization failed: ${reason}`); setConnection('disconnected'); setAuthenticated(false); setInitialSynced(false); setWriteAuthorized(false); setSaved(false); receipt.current = null; } },
      onStateless: ({ payload }) => {
        if (cancelled) return;
        try {
          const message: unknown = JSON.parse(payload);
          if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'durable-save' && 'revision' in message && typeof message.revision === 'number' && 'stateDigest' in message && typeof message.stateDigest === 'string') {
            receipt.current = { revision: message.revision, stateDigest: message.stateDigest };
            setRevision(message.revision); void checkSaved(); void callbacks.current.refresh();
          } else if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'save-failed') {
            setError('The collaboration service could not confirm a durable save. Keep this document open while it reconnects.'); setSaved(false);
          }
        } catch { setError('The collaboration service sent an invalid save receipt.'); }
      },
    });
    ydoc.on('update', update);
    setLiveDocument(ydoc);
    return () => { cancelled = true; ydoc.off('update', update); provider.destroy(); ydoc.destroy(); receipt.current = null; };
  }, [document.id]);
  const ready = connection === 'connected' && authenticated && initialSynced;
  async function suggest(editor: Editor, kind: 'manual' | 'agent') {
    if (!liveDocument || !ready || !writeAuthorized || !saved || error || !receipt.current) throw new Error('Wait for a durably saved shared draft before suggesting a replacement.');
    const expected = receipt.current;
    const anchor = editorSelectionAnchor(editor, liveDocument);
    // Capture positions and frontier synchronously before the dialog takes focus.
    // Creation stays bound to this base; the API may require a fresh selection
    // if another edit commits before the suggestion is recorded.
    const frontier = encodeFrontier(liveDocument);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', frontier)), (value) => value.toString(16).padStart(2, '0')).join('');
    if (digest !== expected.stateDigest.replace(/^sha256:/, '')) throw new Error('The selection has changes awaiting durable save. Wait for confirmation and select it again.');
    const selection = { baseRevision: expected.revision, baseStateDigest: digest, anchor };
    if (kind === 'agent') onAskAgent?.(selection); else onSuggest(selection);
  }
  // Connecting or checking a remote receipt is not an unsaved local edit.
  // Acceptance still requires a matching durable receipt and authorized sync.
  useEffect(() => { onStateChange({ dirty: hasLocalChanges, revision, confirmed: saved && ready && writeAuthorized }); }, [saved, hasLocalChanges, revision, ready, writeAuthorized, onStateChange]);
  return <><div className="live-editor-status"><span className={`connection ${ready ? 'live' : 'reconnecting'}`}><span />{ready ? writeAuthorized ? 'Connected to shared document' : 'Shared document · read only' : connection === 'connected' ? authenticated ? 'Synchronizing the shared document…' : 'Authenticating document access…' : connection === 'connecting' ? 'Connecting to shared document…' : 'Connection interrupted · reconnecting'}</span><span className={`document-save-state ${!saved ? 'unsaved' : ''}`}>{saved ? `Durably saved · v${revision}` : hasLocalChanges ? 'Changes pending durable save' : 'Awaiting durable confirmation'}</span></div>{liveDocument ? <ConnectedEditor document={liveDocument} title={document.title} onMatchingTitleChange={onMatchingTitleChange} connected={ready && writeAuthorized && !error} canSuggest={saved && !hasLocalChanges} canAskAgent={Boolean(onAskAgent)} onSuggest={suggest} /> : <Loading text="Connecting to live editing…" />}{!ready ? <p className="field-help">Editing is available after authentication and initial synchronization with the collaboration service. Previously saved versions remain durable.</p> : null}{error ? <ErrorNotice message={error} /> : null}{refreshError ? <div className="document-refresh-warning"><ErrorNotice message={refreshError} retry={() => { void refreshSaved(); }} /></div> : null}</>;
}

function ConnectedEditor({ document, title, onMatchingTitleChange, connected, canSuggest, canAskAgent, onSuggest }: { document: Y.Doc; title: string; onMatchingTitleChange: (matching: boolean) => void; connected: boolean; canSuggest: boolean; canAskAgent: boolean; onSuggest: (editor: Editor, kind: 'manual' | 'agent') => Promise<void> }) {
  const [selectionError, setSelectionError] = useState('');
  const [capturing, setCapturing] = useState(false);
  const editor = useEditor({ extensions: [documentStarterKit.configure({ undoRedo: false }), Collaboration.configure({ document })], immediatelyRender: false, editable: connected, editorProps: { attributes: { role: 'textbox', 'aria-label': 'Live document content', 'aria-multiline': 'true', 'aria-readonly': String(!connected), class: 'rich-editor' } } }, [document]);
  useMatchingDocumentTitle(editor, title, onMatchingTitleChange);
  const selected = useEditorState({ editor, selector: ({ editor: current }) => current ? !current.state.selection.empty : false });
  useEffect(() => { if (editor) { editor.setEditable(connected); editor.view.dom.setAttribute('aria-readonly', String(!connected)); } }, [editor, connected]);
  async function capture(kind: 'manual' | 'agent') {
    if (!editor || capturing) return;
    setCapturing(true); setSelectionError('');
    try { await onSuggest(editor, kind); } catch (cause) { setSelectionError(errorMessage(cause)); } finally { setCapturing(false); }
  }
  return <>{editor ? <div className="editor-bar"><EditorToolbar editor={editor} disabled={!connected} /><span className="editor-selection-help">{!connected ? 'Reconnecting to the document…' : !canSuggest ? 'Waiting for saved changes…' : !selected ? 'Select text for a suggestion.' : 'Text selected for a suggestion.'}</span><div className="suggestion-toolbar-actions"><button type="button" className="button secondary small suggestion-toolbar-action" aria-label={capturing ? 'Preparing suggestion' : 'Suggest edit'} disabled={!connected || !canSuggest || !selected || capturing} title={!selected ? 'Select the saved text you want to replace' : !canSuggest ? 'Wait for durable save confirmation' : 'Preview an attributed replacement without changing the draft'} onClick={() => { void capture('manual'); }}><MessageSquarePlus size={14} />{capturing ? 'Preparing…' : 'Suggest edit'}</button>{canAskAgent ? <button type="button" className="button secondary small" aria-label="Ask agent" disabled={!connected || !canSuggest || !selected || capturing} title={!selected ? 'Select the saved text you want the assigned agent to improve' : !canSuggest ? 'Wait for durable save confirmation' : 'Request a suggestion through an assigned document work item'} onClick={() => { void capture('agent'); }}><Bot size={14} />Ask agent</button> : null}</div></div> : null}<EditorContent editor={editor} />{selectionError ? <ErrorNotice message={selectionError} /> : null}</>;
}

// Read the current editor tree, including unsaved edits and remote transactions.
// Only the duplicate app heading changes; authored nodes and selection stay intact.
function useMatchingDocumentTitle(editor: Editor | null, title: string, onChange: (matching: boolean) => void) {
  useLayoutEffect(() => {
    const normalize = (value: string) => value.trim().replace(/\s+/gu, ' ');
    const publish = () => {
      const first = editor?.state.doc.firstChild;
      onChange(Boolean(first?.type.name === 'heading' && first.attrs['level'] === 1 && normalize(first.textContent) === normalize(title)));
    };
    // The editor can mount with saved content before it emits a transaction.
    // Reading immediately avoids waiting for the user's first edit to dedupe.
    publish();
    if (!editor) return;
    editor.on('transaction', publish);
    editor.on('update', publish);
    return () => { editor.off('transaction', publish); editor.off('update', publish); };
  }, [editor, title, onChange]);
}

function EditorToolbar({ editor, disabled = false }: { editor: Editor; disabled?: boolean }) {
  const state = useEditorState({ editor, selector: ({ editor: current }) => ({ bold: current.isActive('bold'), italic: current.isActive('italic'), heading: current.isActive('heading', { level: 2 }), list: current.isActive('bulletList') }) });
  return <div className="editor-toolbar" role="toolbar" aria-label="Text formatting"><button type="button" className={`icon-button ${state.bold ? 'active' : ''}`} aria-label="Bold" disabled={disabled} aria-pressed={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={16} /></button><button type="button" className={`icon-button ${state.italic ? 'active' : ''}`} aria-label="Italic" disabled={disabled} aria-pressed={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={16} /></button><span className="toolbar-divider" /><button type="button" className={`icon-button ${state.heading ? 'active' : ''}`} aria-label="Heading" disabled={disabled} aria-pressed={state.heading} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={18} /></button><button type="button" className={`icon-button ${state.list ? 'active' : ''}`} aria-label="Bullet list" disabled={disabled} aria-pressed={state.list} onClick={() => editor.chain().focus().toggleBulletList().run()}><List size={17} /></button></div>;
}

function plainText(html: string) { return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? ''; }
async function stateDigest(document: Y.Doc) { const digest = await crypto.subtle.digest('SHA-256', encodeFrontier(document)); return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join(''); }
async function download(id: string, name: string) { const { artifact } = await api<{ artifact: ArtifactVersion }>(`/api/artifacts/${id}`); const url = URL.createObjectURL(new Blob([artifact.body], { type: artifact.mediaType })); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
