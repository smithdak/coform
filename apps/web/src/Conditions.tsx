import { useImperativeHandle, useState, type Ref } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Check, ClipboardCheck, FileText, Plus, ShieldCheck } from 'lucide-react';
import { businessBindingPayload, type Actor, type ArtifactVersion, type BusinessBinding, type Evidence, type RequirementAcceptance, type RequirementRef, type RequirementVersion, type SharedDocument, type WorkItem } from '@coform/contracts';
import { assertReviewEvidencePolicy } from '@coform/domain';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, ErrorNotice, Modal } from './components';

export function acceptedConditions(data: EngagementData): { version: RequirementVersion; ref: RequirementRef; acceptance: RequirementAcceptance }[] {
  return (data.requirementVersions ?? []).flatMap((version) => {
    const acceptance = data.requirementAcceptances?.find((item) => item.requirementVersionId === version.id && item.requirementDigest === version.digest && item.outcome === 'accepted' && item.actor.kind === 'human');
    return acceptance ? [{ version, acceptance, ref: { requirementId: version.requirementId, versionId: version.id, artifactVersionId: version.artifactVersionId, digest: version.digest, acceptanceId: acceptance.id } }] : [];
  }).sort((left, right) => left.version.title.localeCompare(right.version.title) || right.version.revision - left.version.revision);
}

export function currentConditions(work: WorkItem, data: EngagementData) {
  const binding = work.businessBinding;
  if (!binding || !bindingMatchesWork(work)) return [];
  const available = acceptedConditions(data);
  const selected = binding.requirements.map((ref) => available.find((item) => item.ref.versionId === ref.versionId && item.ref.requirementId === ref.requirementId && item.ref.artifactVersionId === ref.artifactVersionId && item.ref.digest === ref.digest && item.ref.acceptanceId === ref.acceptanceId && work.acceptanceRequirementVersions.includes(ref.versionId)));
  return selected.every((item) => item !== undefined) ? selected : [];
}

export function bindingMatchesWork(work: WorkItem): boolean {
  const binding = work.businessBinding;
  return Boolean(binding && binding.planRevision === work.planRevision && binding.policyVersion === work.policyVersion && binding.requirements.length > 0 && binding.requirements.length === work.acceptanceRequirementVersions.length && binding.requirements.every((ref) => work.acceptanceRequirementVersions.includes(ref.versionId)));
}

export function sameBusinessBinding(left: BusinessBinding | undefined, right: BusinessBinding | undefined): boolean {
  return Boolean(left && right && businessBindingPayload(left) === businessBindingPayload(right));
}

export function passingBusinessEvidence(work: WorkItem, artifact: ArtifactVersion | undefined, data: EngagementData): Evidence[] {
  if (!artifact) return [];
  const selected = currentConditions(work, data);
  return data.evidence.filter(item => {
    if (item.workItemId !== work.id || item.artifactVersionId !== artifact.id || item.artifactDigest !== artifact.digest || item.result !== 'passed' || item.purpose !== 'business-acceptance' || !selected.some(({ ref }) => ref.versionId === item.requirementVersion && ref.digest === item.requirementDigest && ref.acceptanceId === item.acceptanceId)) return false;
    try { assertReviewEvidencePolicy(work, artifact, item); return true; } catch { return false; }
  });
}

export function ConditionText({ version, data }: { version: RequirementVersion; data: EngagementData }) {
  const source = data.artifacts.find((artifact) => artifact.id === version.source.artifactVersionId);
  const document = data.documents.find((item) => item.id === source?.documentId);
  return <div className="condition-text"><strong>{version.title} <span>· definition v{version.revision}</span></strong><p>{version.condition}</p><div className="condition-provenance"><FileText size={12} /><span>{document?.title ?? 'Accepted source'}{source ? ` · document revision ${source.sourceRevision}` : ''}</span></div><details className="condition-binding"><summary>Exact version & source</summary><dl><dt>Condition version</dt><dd>{version.id}</dd><dt>Condition digest</dt><dd>{version.digest}</dd><dt>Source artifact</dt><dd>{version.source.artifactVersionId}</dd><dt>Source digest</dt><dd>{version.source.artifactDigest}</dd><dt>Verification method</dt><dd>Original definition profile · {version.verification.profileVersion}; the task’s selected review policy determines eligible reviewers.</dd></dl></details></div>;
}

export function ConditionSelector({ data, selected, onChange, disabled = false }: { data: EngagementData; selected: RequirementRef[]; onChange: (refs: RequirementRef[]) => void; disabled?: boolean }) {
  const options = acceptedConditions(data);
  return <fieldset className="condition-selector" disabled={disabled}><legend>Accepted business conditions</legend><p className="field-help">Select the exact human-accepted definition. Its source and full condition text become required execution context.</p>{options.length ? <div className="condition-options">{options.map(({ version, ref }) => {
    const checked = selected.some((item) => item.versionId === ref.versionId);
    return <label className={`condition-option ${checked ? 'selected' : ''}`} key={version.id}><input type="checkbox" checked={checked} disabled={!checked && selected.length >= 6 && !selected.some((item) => item.requirementId === ref.requirementId)} onChange={() => onChange(checked ? selected.filter((item) => item.versionId !== ref.versionId) : [...selected.filter((item) => item.requirementId !== ref.requirementId), ref])} /><span><strong>{version.title} · definition v{version.revision}</strong><span>{version.condition}</span><small>{ref.digest.slice(0, 18)}…</small></span></label>;
  })}</div> : <div className="section-empty"><p>No accepted conditions yet. Open a source document, accept its saved version, then write and review a business condition.</p><Link className="button secondary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'documents' }} hash="">Open source documents</Link></div>}<p className="field-help">Selecting a different version replaces that condition in this set. Up to six conditions; source-document acceptance alone is insufficient.</p></fieldset>;
}

export function BusinessConditions({ binding, data, legacy = true }: { binding: BusinessBinding | undefined; data: EngagementData; legacy?: boolean }) {
  return <section className="business-conditions"><h4><ClipboardCheck size={14} />Business acceptance conditions</h4>{binding ? <><p className="field-help">Business plan v{binding.planRevision} · {binding.policyVersion}. Protected build checks do not establish these outcomes.</p>{binding.requirements.map((ref) => { const version = data.requirementVersions?.find((item) => item.id === ref.versionId && item.digest === ref.digest && item.artifactVersionId === ref.artifactVersionId); return version ? <ConditionText key={ref.versionId} version={version} data={data} /> : <p className="info-notice" key={ref.versionId}>The exact selected condition is unavailable. Refresh or restore authorized source access before proceeding.</p>; })}</> : legacy ? <p className="condition-legacy">No explicit accepted business conditions are recorded. This historical record remains readable. Select an accepted condition in Work details before requesting a new execution or delivery.</p> : null}</section>;
}

export interface WorkConditionsHandle { openSelection: () => void }

export function WorkConditions({ work, data, actor, refresh, onNotice, selectionRef }: { work: WorkItem; data: EngagementData; actor: Actor; refresh: () => Promise<void>; onNotice: (message: string) => void; selectionRef?: Ref<WorkConditionsHandle> }) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<RequirementRef[]>([]);
  const [viewedRevision, setViewedRevision] = useState(work.revision);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const closed = ['completed', 'cancelled', 'failed'].includes(work.status) || actor.kind !== 'human' || work.documentTask?.kind === 'review-deliverable';
  const changed = viewedRevision !== work.revision;
  function openSelection() {
    if (closed) return;
    setViewedRevision(work.revision); setSelected(work.businessBinding?.requirements ?? []); setError(''); setSelecting(true);
  }
  useImperativeHandle(selectionRef, () => ({ openSelection }));
  async function select() {
    if (changed) return;
    setPending(true); setError('');
    try { await api(`/api/work-items/${work.id}/requirements`, { method: 'POST', body: { expectedRevision: viewedRevision, requirements: selected } }); await refresh(); setSelecting(false); onNotice('Accepted condition versions selected for this work. Previous results remain bound to their original conditions.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <section className="detail-section"><div className="detail-section-heading"><h3><ClipboardCheck size={14} />Business conditions</h3>{!closed ? <button className="text-button" onClick={openSelection}><Plus size={12} />{work.businessBinding ? 'Change set' : 'Select'}</button> : null}</div><BusinessConditions binding={work.businessBinding} data={data} />{!work.businessBinding ? <Link className="text-button" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'documents' }}>Open source documents</Link> : null}{selecting ? <Modal title="Select conditions for this work" description={`This explicit selection applies to work revision ${viewedRevision}. It advances the revision and makes prior execution bindings stale.`} onClose={() => setSelecting(false)}><form className="stack-form" onSubmit={(event) => { event.preventDefault(); void select(); }}><ConditionSelector data={data} selected={selected} onChange={setSelected} disabled={pending || changed} /><p className="field-help">An active or unresolved effect must be stopped or reconciled before its requirements can change. Existing receipts and charged allowance are preserved.</p>{changed ? <ErrorNotice message="The work changed while you reviewed these conditions. Close and reopen selection to review its current revision." /> : null}{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button type="button" className="button secondary" disabled={pending} onClick={() => setSelecting(false)}>Cancel</button><button className="button primary" disabled={pending || changed || !selected.length}>{pending ? 'Selecting…' : 'Select conditions for work'}</button></div></form></Modal> : null}</section>;
}

export function DocumentConditions({ document, data, actor, refresh, onNotice }: { document: SharedDocument; data: EngagementData; actor: Actor; refresh: () => Promise<void>; onNotice: (message: string) => void }) {
  const sources = data.artifacts.filter((item) => item.documentId === document.id && !item.workItemId);
  const versions = (data.requirementVersions ?? []).filter((item) => sources.some((source) => source.id === item.source.artifactVersionId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const [writing, setWriting] = useState<{ previous?: RequirementVersion } | null>(null);
  const [deciding, setDeciding] = useState<RequirementVersion | null>(null);
  return <section className="document-conditions"><div className="detail-section-heading"><div><span className="eyebrow">DEFINE THE EXPECTED OUTCOME</span><h2>Business acceptance conditions</h2></div><button className="button secondary small" disabled={!sources.length || actor.kind !== 'human'} onClick={() => setWriting({})}><Plus size={14} />Write condition</button></div><p className="field-help">Write one reviewable condition from an exact accepted source version. Accepting its wording is a separate human decision from accepting a finished deliverable.</p>{!sources.length ? <p className="section-empty">Accept a saved document version first. A mutable draft cannot be a condition's source.</p> : null}<div className="condition-history">{versions.map((version) => { const acceptance = data.requirementAcceptances?.find((item) => item.requirementVersionId === version.id && item.requirementDigest === version.digest); const latest = !versions.some((item) => item.requirementId === version.requirementId && item.revision > version.revision); return <article className="condition-card" key={version.id}><div className="condition-card-header"><span className={`document-state ${acceptance?.outcome === 'accepted' ? 'accepted' : ''}`}>{acceptance ? `Definition ${acceptance.outcome}` : 'Proposed definition'}</span><span>{dateTime(version.createdAt)}</span></div><ConditionText version={version} data={data} />{acceptance ? <p className="condition-decision"><ShieldCheck size={13} /><span>{data.members.find((member) => member.id === acceptance.actor.id)?.name ?? 'Authorized human'} · {acceptance.reason}</span></p> : null}<div className="condition-actions">{!acceptance ? <button className="button secondary small" disabled={actor.kind !== 'human'} onClick={() => setDeciding(version)}>Review condition definition</button> : null}{latest && actor.kind === 'human' ? <button className="text-button" onClick={() => setWriting({ previous: version })}>Write next version</button> : null}</div></article>; })}</div>{writing ? <WriteCondition key={writing.previous?.id ?? 'new'} document={document} sources={sources} {...(writing.previous ? { previous: writing.previous } : {})} onClose={() => setWriting(null)} onCreated={async (version) => { await refresh(); setWriting(null); onNotice(`Condition definition v${version.revision} proposed. A human must accept it before selection for work.`); setDeciding(version); }} /> : null}{deciding && versions.some((version) => version.id === deciding.id) ? <ConditionDecision version={deciding} data={data} actor={actor} onClose={() => setDeciding(null)} onDecided={async () => { await refresh(); setDeciding(null); onNotice('Condition definition decision recorded. Selecting it for work and accepting the deliverable remain separate steps.'); }} /> : null}</section>;
}

function WriteCondition({ document, sources, previous, onClose, onCreated }: { document: SharedDocument; sources: ArtifactVersion[]; previous?: RequirementVersion; onClose: () => void; onCreated: (version: RequirementVersion) => Promise<void> }) {
  const [sourceId, setSourceId] = useState(previous?.source.artifactVersionId ?? document.acceptedArtifactId ?? '');
  const [title, setTitle] = useState(previous?.title ?? '');
  const [condition, setCondition] = useState(previous?.condition ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const source = sources.find((item) => item.id === sourceId);
  async function submit() {
    setPending(true); setError('');
    try { const result = await api<{ version: RequirementVersion }>(`/api/engagements/${document.scope.engagementId}/requirements`, { method: 'POST', body: { sourceArtifactId: sourceId, title: title.trim(), condition: condition.trim(), ...(previous ? { requirementId: previous.requirementId, expectedRevision: previous.revision } : {}) } }); await onCreated(result.version); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <Modal title={previous ? `Write condition definition v${previous.revision + 1}` : 'Write a business condition'} description="State one observable outcome a person can independently review. This creates a proposed immutable definition." onClose={onClose}><form className="stack-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}><label>Accepted source version<select required value={sourceId} disabled={pending} onChange={(event) => setSourceId(event.target.value)}>{sources.map((item) => <option key={item.id} value={item.id}>{document.title} · document revision {item.sourceRevision}{item.id !== document.acceptedArtifactId ? ' · earlier accepted' : ''}</option>)}</select></label>{source ? <ConditionSourcePreview key={source.id} source={source} /> : null}<label>Condition title<input autoFocus required maxLength={240} value={title} disabled={pending} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. A visitor can inspect the launch details" /></label><label>Observable business condition<textarea required rows={5} maxLength={8000} value={condition} disabled={pending} onChange={(event) => setCondition(event.target.value)} placeholder="Describe the expected outcome and what an independent reviewer should observe." /></label><p className="field-help">Verification method: independent human review · human-review@1. No automated check is inferred from this wording.</p>{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button className="button secondary" type="button" disabled={pending} onClick={onClose}>Cancel</button><button className="button primary" disabled={pending || !title.trim() || !condition.trim() || !source}>{pending ? 'Writing…' : 'Propose condition version'}</button></div></form></Modal>;
}

function ConditionDecision({ version, data, actor, onClose, onDecided }: { version: RequirementVersion; data: EngagementData; actor: Actor; onClose: () => void; onDecided: () => Promise<void> }) {
  const [outcome, setOutcome] = useState<'accepted' | 'rejected'>('accepted');
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function decide() {
    setPending(true); setError('');
    try { await api(`/api/requirements/${version.id}/decisions`, { method: 'POST', body: { expectedDigest: version.digest, outcome, reason: reason.trim() } }); await onDecided(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <Modal title="Review the condition definition" description="This decision concerns the exact wording below. It does not accept a future implementation or select the condition for work." onClose={onClose}><form className="stack-form" onSubmit={(event) => { event.preventDefault(); void decide(); }}><ConditionText version={version} data={data} /><label>Definition decision<select value={outcome} disabled={pending} onChange={(event) => { setOutcome(event.target.value as typeof outcome); setConfirmed(false); }}><option value="accepted">Accept this condition definition</option><option value="rejected">Reject this condition definition</option></select></label><label>Definition decision reason<textarea required rows={3} value={reason} disabled={pending} onChange={(event) => setReason(event.target.value)} /></label><label className="release-confirmation"><input type="checkbox" checked={confirmed} disabled={pending} onChange={(event) => setConfirmed(event.target.checked)} /><span>I {outcome === 'accepted' ? 'accept' : 'reject'} this exact condition definition and its pinned source.</span></label>{actor.kind !== 'human' ? <p className="info-notice">An authorized human must make this decision.</p> : null}{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button type="button" className="button secondary" disabled={pending} onClick={onClose}>Close</button><button className="button primary" disabled={pending || actor.kind !== 'human' || !confirmed || !reason.trim()}><Check size={14} />{pending ? 'Recording…' : 'Record definition decision'}</button></div></form></Modal>;
}

function ConditionSourcePreview({ source }: { source: ArtifactVersion }) {
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: ['condition-source', source.id, source.digest], enabled: open, retry: false, staleTime: 0, queryFn: async () => {
    const { artifact } = await api<{ artifact: ArtifactVersion }>(`/api/artifacts/${source.id}`);
    if (artifact.id !== source.id || artifact.digest !== source.digest) throw new Error('The returned source does not match the exact selected immutable version.');
    return artifact;
  } });
  return <details className="condition-source-preview" onToggle={(event) => setOpen(event.currentTarget.open)}><summary>Read the exact accepted source</summary>{open ? query.isPending ? <p role="status">Loading the authorized source…</p> : query.error ? <ErrorNotice message={errorMessage(query.error)} /> : query.data ? <><pre>{query.data.body}</pre><code>{query.data.digest}</code></> : null : null}</details>;
}
