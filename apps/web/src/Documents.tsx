import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { encodeFrontier } from '@coform/document-sync/frontier';
import { ArrowDownToLine, ArrowLeft, ArrowRight, Bold, Bot, Check, ChevronDown, FileText, GitBranch, Heading2, History, Italic, List, MessageSquare, MessageSquarePlus, Plus, Radio, Save, ShieldCheck, X } from 'lucide-react';
import type { Actor, ArtifactVersion, SharedDocument, WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, EmptyState, ErrorNotice, Loading, Modal } from './components';
import { DocumentConditions } from './Conditions';
import { DocumentSuggestions } from './DocumentSuggestions';
import { PrerequisiteReview, prerequisiteCommand, requiresPrerequisiteReview, usePrerequisiteReview } from './WorkPrerequisites';
import { resolveDocumentDiscussion } from './document-discussion';
import { DocumentSuggestionRequests } from './DocumentSuggestionRequests';
import { editorSelectionAnchor, type ProposalSelection } from './document-proposals';

type WorkspaceDocument = SharedDocument & { collaborationEnabled?: boolean };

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
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const selected = data.documents.find((document) => document.id === selectedId) as WorkspaceDocument | undefined;
  const select = (id: string | null) => {
    if (dirty && !window.confirm('This document has unsaved changes. Leave this draft?')) return;
    if (!onBeforeDocumentChange()) return;
    setSelectedId(id); setDirty(false); setNavigationError('');
    void navigate({ to: '/', search: { engagement: data.engagement.id, channel: '', view: 'documents' }, hash: id ? `document=${encodeURIComponent(id)}` : '' });
  };
  useEffect(() => {
    if (!linkedDocumentId) { handledLink.current = null; return; }
    if (handledLink.current === linkedDocumentId) return;
    handledLink.current = linkedDocumentId;
    if (!data.documents.some((document) => document.id === linkedDocumentId)) { setNavigationError('The linked document is not available in this engagement.'); return; }
    if (selectedId === linkedDocumentId) return;
    if (dirty && !window.confirm('This document has unsaved changes. Open the linked draft?')) return;
    if (!onBeforeDocumentChange()) return;
    setSelectedId(linkedDocumentId); setDirty(false); setNavigationError('');
  }, [linkedDocumentId, data.documents, dirty, selectedId, onBeforeDocumentChange]);
  useEffect(() => { onDocumentSelectionChange(selected?.id ?? null); }, [selected?.id, onDocumentSelectionChange]);
  async function create(event: React.FormEvent) {
    event.preventDefault(); setPending(true); setError('');
    try { const result = await api<{ document: SharedDocument }>(`/api/engagements/${data.engagement.id}/documents`, { method: 'POST', body: { title: title.trim(), content: '<p></p>' } }); await refresh(); setTitle(''); setCreating(false); setSelectedId(result.document.id); onNotice('Shared document created.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <div className="documents-view">{navigationError ? <ErrorNotice message={navigationError} /> : null}{selected ? <DocumentView key={selected.id} document={selected} data={data} actor={actor} onBack={() => select(null)} refresh={refresh} onNotice={onNotice} onDirtyChange={setDirty} onSelectWork={onSelectWork} discussionOpen={discussionDocumentId === selected.id} onOpenDiscussion={onOpenDiscussion} /> : <><div className="surface-header"><div className="surface-title"><h2>The shared library</h2><span className="surface-description">Working drafts. Lasting context.</span></div><button className="button secondary small" onClick={() => setCreating(true)}><Plus size={14} />New document</button></div><div className="documents-content"><div className="documents-intro"><span className="document-intro-icon"><FileText size={29} strokeWidth={1.4} /></span><div><h2>Give your ideas a place to grow.</h2><p>Coauthor a draft, save its history, and accept the version that moves your team forward.</p></div></div>{data.documents.length ? <div className="document-grid">{data.documents.map((document) => { const author = data.members.find((member) => member.id === document.updatedBy.id); const version = data.artifacts.find((artifact) => artifact.id === document.acceptedArtifactId); const linkedWork = data.workItems.find((work) => work.id === document.workItemId); const originatingRun = (data.runs ?? []).find((run) => run.id === document.runId); const preparedBy = data.members.find((member) => member.id === originatingRun?.actor.id); return <button className="document-card" key={document.id} onClick={() => select(document.id)}><div className="document-card-top"><FileText size={23} strokeWidth={1.5} /><span className={`document-state ${version ? 'accepted' : ''}`}>{version ? <><ShieldCheck size={11} />Accepted v{version.sourceRevision}</> : 'Working draft'}</span></div><h3>{document.title}</h3>{linkedWork ? <span className="document-work-attribution"><GitBranch size={12} />{linkedWork.title}</span> : null}{document.runId ? <span className="document-agent-attribution">Prepared by {preparedBy?.name ?? 'an agent'} · Agent</span> : null}<p>{plainText(document.content).slice(0, 180) || 'A new space for your team’s ideas.'}</p><div className="document-card-footer"><span>{author?.name.split(' ')[0] ?? 'Team'} · v{document.revision}</span><ArrowRight size={15} /></div></button>; })}<button className="document-new-card" onClick={() => setCreating(true)}><span><Plus size={21} /></span><strong>Start a shared document</strong><p>A brief, a decision, a possibility.</p></button></div> : <EmptyState title="Start with a shared draft" description="Give your engagement a brief, requirements, or a decision record everyone can return to." action={<button className="button primary" onClick={() => setCreating(true)}><Plus size={14} />Create document</button>} />}</div></>}{creating ? <Modal title="A place for your thinking" description="Create a shared document in this engagement." onClose={() => setCreating(false)}><form className="stack-form" onSubmit={(event) => { void create(event); }}><label>Document title<input autoFocus required maxLength={240} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Campaign requirements" /></label>{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button className="button secondary" type="button" disabled={pending} onClick={() => setCreating(false)}>Cancel</button><button className="button primary" disabled={pending || !title.trim()}>{pending ? 'Creating…' : 'Create document'}<ArrowRight size={15} /></button></div></form></Modal> : null}</div>;
}

function DocumentView({ document, data, actor, onBack, refresh, onNotice, onDirtyChange, onSelectWork, discussionOpen, onOpenDiscussion }: { document: WorkspaceDocument; data: EngagementData; actor: Actor; onBack: () => void; refresh: () => Promise<void>; onNotice: (message: string) => void; onDirtyChange: (dirty: boolean) => void; onSelectWork: (work: WorkItem) => void; discussionOpen: boolean; onOpenDiscussion: DiscussionNavigationProps['onOpenDiscussion'] }) {
  const [live, setLive] = useState(document.collaborationEnabled ?? false);
  const [showHistory, setShowHistory] = useState(false);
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
  return <div className="document-view"><div className="surface-header"><div className="surface-title"><button className="icon-button" aria-label="Back to documents" onClick={onBack}><ArrowLeft size={18} /></button><h2>Documents</h2></div><div className="document-header-tools"><button className={`button secondary small ${showHistory ? 'selected-button' : ''}`} onClick={() => setShowHistory(!showHistory)}><History size={14} />Versions<span>{versions.length}</span></button>{!live ? <button className="button secondary small" disabled={saveState.dirty} title={saveState.dirty ? 'Save the draft before enabling live editing' : 'Connect to the shared document service'} onClick={() => { setSaveState({ dirty: false, confirmed: false, revision: document.durableRevision }); setLive(true); }}><Radio size={14} />Live editing</button> : <span className="live-document-label"><Radio size={13} />Shared editing</span>}</div></div><div className="document-page"><div className="document-heading"><span className="eyebrow">SHARED DOCUMENT</span><h1>{document.title}</h1>{linkedWork ? <div className="document-origin"><GitBranch size={13} /><span>Working draft for <strong>{linkedWork.title}</strong>{document.runId ? <span> · Prepared by {preparedBy?.name ?? 'an agent'} · Agent</span> : null}</span></div> : null}<div className="document-discussion-action">{discussion.state === 'available' ? <button id={`document-discussion-trigger-${document.id}`} className="button secondary small" aria-expanded={discussionOpen} aria-controls={`document-discussion-${document.id}`} onClick={() => onOpenDiscussion(document.id, discussion.binding.work.id)}><MessageSquare size={14} />{discussionOpen ? 'Discussion' : 'Open discussion'}</button> : <p className="field-help">{discussion.message}</p>}</div><div className="document-metadata"><span>Updated by {data.members.find((member) => member.id === document.updatedBy.id)?.name ?? 'a team member'}</span><span>·</span><time dateTime={document.updatedAt}>{dateTime(document.updatedAt)}</time>{(document.contributors?.length ?? 0) > 1 ? <span className="document-contributors">Contributors: {document.contributors?.map((contributor) => `${data.members.find((member) => member.id === contributor.id)?.name ?? 'Former member'}${contributor.kind === 'agent' ? ' (Agent)' : ''}`).join(', ')}</span> : null}</div></div>{error ? <ErrorNotice message={error} /> : null}{live ? <LiveEditor document={document} onStateChange={stateChanged} refresh={refresh} onSuggest={setProposalSelection} onAskAgent={actor.kind === 'human' ? setAgentSelection : undefined} /> : <DraftEditor document={document} onStateChange={stateChanged} refresh={refresh} onNotice={onNotice} />}<DocumentSuggestionRequests document={document} data={data} actor={actor} live={live} saveState={saveState} selection={agentSelection} onCloseSelection={() => setAgentSelection(null)} refresh={refresh} onNotice={onNotice} onSelectWork={onSelectWork} /><DocumentSuggestions documentId={document.id} actor={actor} members={data.members} live={live} saveState={saveState} selection={proposalSelection} onCloseSelection={() => setProposalSelection(null)} refresh={refresh} onNotice={onNotice} /><div className="document-acceptance"><div><ShieldCheck size={18} /><span><strong>{accepted ? `Accepted revision ${accepted.sourceRevision}` : 'Ready for a shared decision?'}</strong><p>{accepted ? 'Accepted versions remain immutable as the draft evolves.' : 'Accept a durably saved version to preserve the agreed document.'}</p></span></div><button className="button secondary small" disabled={pending || actor.kind !== 'human' || saveState.dirty || !saveState.confirmed || accepted?.sourceRevision === saveState.revision} onClick={() => { void accept(); }}>{pending ? 'Accepting…' : <><Check size={14} />Accept v{saveState.revision}</>}</button></div>{linkedWork ? <div className="document-submit-review"><div><GitBranch size={17} /><span><strong>Return this draft to the work</strong><p>{activeExecution ? 'An execution is still active. Wait for it to finish or hand off the work before submitting.' : ['completed', 'cancelled'].includes(linkedWork.status) ? 'This work is closed. Its accepted candidate stays unchanged.' : alreadySubmitted && currentDraftAccepted && !saveState.dirty ? 'This accepted draft is the current work candidate. It is awaiting independent review.' : !currentDraftAccepted || saveState.dirty ? 'Accept the current draft before submitting it as a work candidate.' : 'Submission creates a new immutable candidate for independent review. Existing evidence stays bound to its previous candidate.'}</p></span></div><button className="button primary small" disabled={pending || !maySubmit} onClick={() => { void submitForReview(); }}>{pending ? 'Submitting…' : alreadySubmitted && currentDraftAccepted && !saveState.dirty ? 'Submitted for review' : 'Submit for review'}<ArrowRight size={14} /></button></div> : null}<DocumentConditions document={document} data={data} actor={actor} refresh={refresh} onNotice={onNotice} />{reviewSubmission && linkedWork ? <DocumentCandidateReview document={document} work={linkedWork} data={data} saveState={saveState} maySubmit={Boolean(maySubmit)} refresh={refresh} onClose={() => setReviewSubmission(false)} onSubmitted={() => { setReviewSubmission(false); onNotice('Document submitted as a new work candidate with its exact prerequisite receipt.'); }} /> : null}{showHistory ? <section className="version-history"><h3>Accepted versions</h3>{versions.length ? versions.map((version) => <div key={version.id}><span className="version-icon"><FileText size={17} /></span><div><strong>Document revision {version.sourceRevision}</strong><span>{dateTime(version.createdAt)} · {data.members.find((member) => member.id === version.createdBy.id)?.name ?? version.createdBy.id}</span><code>{version.digest.slice(0, 24)}…</code></div><button className="icon-button" aria-label={`Download accepted revision ${version.sourceRevision}`} onClick={() => { void download(version.id, `${document.title}-v${version.sourceRevision}.html`).catch((cause) => setError(errorMessage(cause))); }}><ArrowDownToLine size={16} /></button></div>) : <p className="section-empty">Accept a saved draft to create the first immutable version.</p>}</section> : null}</div></div>;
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

interface EditorProps { document: WorkspaceDocument; onStateChange: (state: { dirty: boolean; revision: number; confirmed: boolean }) => void; refresh: () => Promise<void> }

function DraftEditor({ document, onStateChange, refresh, onNotice }: EditorProps & { onNotice: (message: string) => void }) {
  const [dirty, setDirty] = useState(false);
  const [baseRevision, setBaseRevision] = useState(document.revision);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const editor = useEditor({ extensions: [StarterKit], content: document.content, immediatelyRender: false, editorProps: { attributes: { role: 'textbox', 'aria-label': 'Document content', 'aria-multiline': 'true', class: 'rich-editor' } }, onUpdate: () => setDirty(true) });
  useEffect(() => { onStateChange({ dirty, revision: baseRevision, confirmed: !dirty }); }, [dirty, baseRevision, onStateChange]);
  useEffect(() => {
    if (!dirty && editor && document.revision !== baseRevision) { editor.commands.setContent(document.content, { emitUpdate: false }); setBaseRevision(document.revision); }
  }, [document.content, document.revision, dirty, editor, baseRevision]);
  async function save() {
    if (!editor) return;
    setPending(true); setError('');
    try { const result = await api<{ document: SharedDocument }>(`/api/documents/${document.id}`, { method: 'PUT', body: { expectedRevision: baseRevision, content: editor.getHTML() } }); setBaseRevision(result.document.revision); setDirty(false); await refresh(); onNotice('Document revision durably saved.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <><div className="editor-bar">{editor ? <EditorToolbar editor={editor} /> : null}<span className={`document-save-state ${dirty ? 'unsaved' : ''}`}>{dirty ? 'Unsaved changes' : `Saved · v${baseRevision}`}</span><button className="button primary small" disabled={!dirty || pending} onClick={() => { void save(); }}><Save size={13} />{pending ? 'Saving…' : 'Save draft'}</button></div>{editor ? <EditorContent editor={editor} /> : <Loading text="Opening the editor…" />}{document.revision !== baseRevision && dirty ? <div className="info-notice">A newer revision is available. Your draft is preserved; saving will check for conflicts.</div> : null}{error ? <ErrorNotice message={error} /> : null}</>;
}

function LiveEditor({ document, onStateChange, refresh, onSuggest, onAskAgent }: EditorProps & { onSuggest: (selection: ProposalSelection) => void; onAskAgent: ((selection: ProposalSelection) => void) | undefined }) {
  const [connection, setConnection] = useState('connecting');
  const [authenticated, setAuthenticated] = useState(false);
  const [initialSynced, setInitialSynced] = useState(false);
  const [writeAuthorized, setWriteAuthorized] = useState(false);
  const [error, setError] = useState('');
  const [liveDocument, setLiveDocument] = useState<Y.Doc | null>(null);
  const [revision, setRevision] = useState(document.durableRevision);
  const [saved, setSaved] = useState(false);
  const [hasLocalChanges, setHasLocalChanges] = useState(false);
  const receipt = useRef<{ revision: number; stateDigest: string } | null>(null);
  const callbacks = useRef({ refresh });
  callbacks.current = { refresh };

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
  useEffect(() => { onStateChange({ dirty: hasLocalChanges || !saved, revision, confirmed: saved && ready && writeAuthorized }); }, [saved, hasLocalChanges, revision, ready, writeAuthorized, onStateChange]);
  return <><div className="live-editor-status"><span className={`connection ${ready ? 'live' : 'reconnecting'}`}><span />{ready ? writeAuthorized ? 'Connected to shared document' : 'Shared document · read only' : connection === 'connected' ? authenticated ? 'Synchronizing the shared document…' : 'Authenticating document access…' : connection === 'connecting' ? 'Connecting to shared document…' : 'Connection interrupted · reconnecting'}</span><span className={`document-save-state ${!saved ? 'unsaved' : ''}`}>{saved ? `Durably saved · v${revision}` : hasLocalChanges ? 'Changes pending durable save' : 'Awaiting durable confirmation'}</span></div>{liveDocument ? <ConnectedEditor document={liveDocument} connected={ready && writeAuthorized && !error} canSuggest={saved && !hasLocalChanges} canAskAgent={Boolean(onAskAgent)} onSuggest={suggest} /> : <Loading text="Connecting to live editing…" />}{!ready ? <p className="field-help">Editing is available after authentication and initial synchronization with the collaboration service. Previously saved versions remain durable.</p> : null}{error ? <ErrorNotice message={error} /> : null}</>;
}

function ConnectedEditor({ document, connected, canSuggest, canAskAgent, onSuggest }: { document: Y.Doc; connected: boolean; canSuggest: boolean; canAskAgent: boolean; onSuggest: (editor: Editor, kind: 'manual' | 'agent') => Promise<void> }) {
  const [selectionError, setSelectionError] = useState('');
  const [capturing, setCapturing] = useState(false);
  const editor = useEditor({ extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document })], immediatelyRender: false, editable: connected, editorProps: { attributes: { role: 'textbox', 'aria-label': 'Live document content', 'aria-multiline': 'true', 'aria-readonly': String(!connected), class: 'rich-editor' } } }, [document]);
  const selected = useEditorState({ editor, selector: ({ editor: current }) => current ? !current.state.selection.empty : false });
  useEffect(() => { if (editor) { editor.setEditable(connected); editor.view.dom.setAttribute('aria-readonly', String(!connected)); } }, [editor, connected]);
  async function capture(kind: 'manual' | 'agent') {
    if (!editor || capturing) return;
    setCapturing(true); setSelectionError('');
    try { await onSuggest(editor, kind); } catch (cause) { setSelectionError(errorMessage(cause)); } finally { setCapturing(false); }
  }
  return <>{editor ? <div className="editor-bar"><EditorToolbar editor={editor} disabled={!connected} /><div className="suggestion-toolbar-actions"><button type="button" className="button secondary small suggestion-toolbar-action" disabled={!connected || !canSuggest || !selected || capturing} title={!selected ? 'Select the saved text you want to replace' : !canSuggest ? 'Wait for durable save confirmation' : 'Preview an attributed replacement without changing the draft'} onClick={() => { void capture('manual'); }}><MessageSquarePlus size={14} />{capturing ? 'Preparing…' : 'Suggest replacement'}</button>{canAskAgent ? <button type="button" className="button secondary small" disabled={!connected || !canSuggest || !selected || capturing} title={!selected ? 'Select the saved text you want the assigned agent to improve' : !canSuggest ? 'Wait for durable save confirmation' : 'Request a suggestion through an assigned document work item'} onClick={() => { void capture('agent'); }}><Bot size={14} />Ask assigned agent</button> : null}</div></div> : null}<EditorContent editor={editor} />{selectionError ? <ErrorNotice message={selectionError} /> : null}</>;
}

function EditorToolbar({ editor, disabled = false }: { editor: Editor; disabled?: boolean }) {
  const state = useEditorState({ editor, selector: ({ editor: current }) => ({ bold: current.isActive('bold'), italic: current.isActive('italic'), heading: current.isActive('heading', { level: 2 }), list: current.isActive('bulletList') }) });
  return <div className="editor-toolbar" role="toolbar" aria-label="Text formatting"><button type="button" className={`icon-button ${state.bold ? 'active' : ''}`} aria-label="Bold" disabled={disabled} aria-pressed={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}><Bold size={16} /></button><button type="button" className={`icon-button ${state.italic ? 'active' : ''}`} aria-label="Italic" disabled={disabled} aria-pressed={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic size={16} /></button><span className="toolbar-divider" /><button type="button" className={`icon-button ${state.heading ? 'active' : ''}`} aria-label="Heading" disabled={disabled} aria-pressed={state.heading} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={18} /></button><button type="button" className={`icon-button ${state.list ? 'active' : ''}`} aria-label="Bullet list" disabled={disabled} aria-pressed={state.list} onClick={() => editor.chain().focus().toggleBulletList().run()}><List size={17} /></button></div>;
}

function plainText(html: string) { return new DOMParser().parseFromString(html, 'text/html').body.textContent ?? ''; }
async function stateDigest(document: Y.Doc) { const digest = await crypto.subtle.digest('SHA-256', encodeFrontier(document)); return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join(''); }
async function download(id: string, name: string) { const { artifact } = await api<{ artifact: ArtifactVersion }>(`/api/artifacts/${id}`); const url = URL.createObjectURL(new Blob([artifact.body], { type: artifact.mediaType })); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
