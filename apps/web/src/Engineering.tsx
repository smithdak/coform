import { PrerequisiteReview, prerequisiteCommand, requiresPrerequisiteReview, RetainedPrerequisite, usePrerequisiteReview } from './WorkPrerequisites';
import { useId, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpRight, Check, Circle, Code2, FileCheck2, GitBranch, GitCommitHorizontal, Play, RefreshCw, ShieldCheck, Terminal } from 'lucide-react';
import type { Actor, EngineeringJob, WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, EmptyState, ErrorNotice, Loading } from './components';
import { configuredFixture, engineeringStatus, engineeringWorkStatuses, readEngineeringCandidate, readEngineeringContext, useEngineering, type EngineeringSnapshot } from './engineering-api';
import { availableSources, CapturedContext, downloadArtifact } from './Work';
import { BusinessConditions, currentConditions } from './Conditions';

interface EngineeringProps { data: EngagementData; actor: Actor; onNotice: (message: string) => void; onSelectWork: (work: WorkItem) => void; initialWorkId?: string | undefined }

export function EngineeringPanel({ data, actor, onNotice, onSelectWork, initialWorkId }: EngineeringProps) {
  const query = useEngineering(data.engagement.id);
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState('');
  const jobs = [...(query.data?.jobs ?? [])].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const selected = jobs.find((job) => job.id === selectedId) ?? jobs.find((job) => job.workItemId === initialWorkId) ?? jobs[0];
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['engineering', data.engagement.id] }),
      client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }),
      client.invalidateQueries({ queryKey: ['budget', data.engagement.id] }),
    ]);
  }
  if (query.isPending) return <Loading text="Loading engineering configuration…" />;
  if (query.error) return <div className="delivery-content"><ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /></div>;
  return <div className="delivery-content engineering-content">
    <div className="delivery-intro"><h2>A bounded engineering fixture.</h2><p>Apply operator-prescribed changes to a registered repository. This fixture does not call a model or turn requirements into code on its own.</p></div>
    {configuredFixture(query.data) ? <EngineeringRequest data={data} actor={actor} configuration={query.data} initialWorkId={initialWorkId} onSelectWork={onSelectWork} onCreated={async (job) => { setSelectedId(job.id); await refresh(); onNotice('Engineering fixture request recorded. Its durable result will appear in Code.'); }} /> : <EmptyState icon={<Code2 size={24} />} title="Engineering fixture is not configured" description="An operator must register an enabled deterministic fixture and a scoped repository with an exact path policy. Native model runtimes are unavailable in this profile." />}
    <section className="delivery-section"><div className="delivery-section-heading"><h3>Engineering history</h3><button type="button" className="text-button" onClick={() => { void refresh(); }}><RefreshCw size={13} />Refresh</button></div>
      {jobs.length ? <div className="build-history-layout"><div className="build-history-list" aria-label="Engineering requests">{jobs.map((job) => <button type="button" className={`build-history-item ${selected?.id === job.id ? 'selected' : ''}`} key={job.id} onClick={() => setSelectedId(job.id)} aria-pressed={selected?.id === job.id}><div><Terminal size={13} /><span className="engineering-fixture-label">Fixture</span><EngineeringStatus job={job} /></div><strong>{data.workItems.find((work) => work.id === job.workItemId)?.title ?? 'Engineering work'}</strong><span>{dateTime(job.createdAt)}</span></button>)}</div>{selected ? <EngineeringJobDetail key={selected.id} job={selected} data={data} onSelectWork={onSelectWork} /> : null}</div> : <div className="delivery-quiet"><GitBranch size={21} /><div><strong>No engineering requests yet.</strong><p>Select engineering work and an accepted source version above to prepare its first candidate.</p></div></div>}
    </section>
  </div>;
}

export function EngineeringRequest({ data, actor, configuration, initialWorkId, onSelectWork, onCreated, sessionWorkId }: Omit<EngineeringProps, 'onNotice'> & { sessionWorkId?: string; configuration: EngineeringSnapshot; onCreated: (job: EngineeringJob) => Promise<void> }) {
  const requestHintId = useId();
  const repositories = configuration.repositories;
  const runtimes = configuration.runtimes.filter((runtime) => runtime.enabled && runtime.mode === 'fixture');
  const [workId, setWorkId] = useState(sessionWorkId ?? initialWorkId ?? '');
  const [repositoryKey, setRepositoryKey] = useState('');
  const [runtimeKey, setRuntimeKey] = useState('');
  const [requirementsId, setRequirementsId] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const repository = repositories.find((item) => `${item.id}:${item.revision}:${item.baseCommit}:${item.pathPolicy.version}` === repositoryKey);
  const runtime = runtimes.find((item) => `${item.id}:${item.revision}` === runtimeKey);
  const work = data.workItems.find((item) => item.id === workId);
  const prerequisiteReview = usePrerequisiteReview(work, data);
  const missingPlannedInput = Boolean(work && requiresPrerequisiteReview(work) && requirementsId && !work.inputArtifactIds?.includes(requirementsId));
  const sources = availableSources(data);
  const source = sources.find((item) => item.artifact.id === requirementsId);
  const eligibleWork = data.workItems.filter((item) => item.executionKind === 'engineering' && item.assignee.kind === 'agent' && engineeringWorkStatuses.has(item.status));
  const active = configuration.jobs.some((job) => job.workItemId === workId && (['queued', 'running'].includes(job.status) || (job.candidateOperationId && !job.candidateOutcome)));
  const eligible = actor.kind === 'human' && prerequisiteReview.allowed && !missingPlannedInput && work && currentConditions(work, data).length > 0 && eligibleWork.some((item) => item.id === work.id) && repository && runtime && source && !active;
  const requestHint = actor.kind !== 'human' ? 'Sign in as a human member to request this fixture.'
    : !work ? 'Choose agent-assigned engineering work to begin.'
    : !eligibleWork.some((item) => item.id === work.id) ? 'This work is no longer eligible. Choose proposed, ready, blocked, or rework engineering work.'
    : !currentConditions(work, data).length ? 'Open work details and select accepted business conditions before continuing.'
    : active ? 'Wait for the existing request or candidate reconciliation to finish.'
    : !repository ? 'Choose the registered repository revision.'
    : !runtime ? 'Choose an enabled fixture runtime.'
    : !source ? 'Choose an accepted requirements version.'
    : missingPlannedInput ? 'This accepted version must already be one of the planned work’s inputs.'
    : !prerequisiteReview.allowed ? 'Review the prerequisite outcomes above before requesting execution.'
    : 'Ready to request the configured source changes.';
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!eligible || !work || !repository || !runtime) return;
    setPending(true); setError('');
    try {
      const result = await api<{ job: EngineeringJob; workItem: WorkItem }>(`/api/work-items/${encodeURIComponent(work.id)}/engineering`, { method: 'POST', body: {
        expectedRevision: work.revision, ...prerequisiteCommand(prerequisiteReview), repositoryId: repository.id, repositoryRevision: repository.revision, baseCommit: repository.baseCommit,
        pathPolicyVersion: repository.pathPolicy.version, runtimeId: runtime.id, runtimeRevision: runtime.revision, requirementsArtifactId: requirementsId,
      } });
      onSelectWork(result.workItem); await onCreated(result.job);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <form className="engineering-request" onSubmit={(event) => { void submit(event); }}>
    <div className="delivery-form-grid">
      <label>Engineering work<select value={workId} required disabled={pending || Boolean(sessionWorkId)} onChange={(event) => { setWorkId(event.target.value); const selected = data.workItems.find((item) => item.id === event.target.value); if (selected) onSelectWork(selected); }}><option value="">Select agent-assigned engineering work</option>{(sessionWorkId ? data.workItems.filter((item) => item.id === sessionWorkId) : eligibleWork).map((item) => <option key={item.id} value={item.id}>{item.title} · v{item.revision}</option>)}</select></label>
      <label>Engineering repository<select value={repositoryKey} required disabled={pending} onChange={(event) => setRepositoryKey(event.target.value)}><option value="">Select an exact repository binding</option>{repositories.map((item) => <option key={`${item.id}:${item.revision}`} value={`${item.id}:${item.revision}:${item.baseCommit}:${item.pathPolicy.version}`}>{item.name} · binding v{item.revision}</option>)}</select></label>
      <label>Configured fixture runtime<select value={runtimeKey} required disabled={pending} onChange={(event) => setRuntimeKey(event.target.value)}><option value="">Select a deterministic fixture</option>{runtimes.map((item) => <option key={`${item.id}:${item.revision}`} value={`${item.id}:${item.revision}`}>{item.id} · {item.adapterVersion} · v{item.revision}</option>)}</select></label>
      <label>Engineering accepted requirements<select value={requirementsId} required disabled={pending} onChange={(event) => setRequirementsId(event.target.value)}><option value="">Select an accepted version</option>{sources.map((item) => <option key={item.artifact.id} value={item.artifact.id}>{item.title} · v{item.artifact.sourceRevision}{item.historical ? ' · earlier accepted' : ''}</option>)}</select></label>
    </div>
    {repository ? <div className="engineering-bindings"><dl className="delivery-metadata"><div><dt>Pinned base commit</dt><dd><code>{repository.baseCommit}</code></dd></div><div><dt>Path policy</dt><dd>{repository.pathPolicy.version}</dd></div></dl><details className="verification-scope"><summary><ShieldCheck size={14} /><span>Allowed source paths</span></summary><div><p>The fixture can request changes only to these exact files.</p><ul>{repository.pathPolicy.allowedPaths.map((path) => <li key={path}><code>{path}</code></li>)}</ul>{repository.pathPolicy.protectedPaths.length ? <><p>Protected paths</p><ul>{repository.pathPolicy.protectedPaths.map((path) => <li key={path}><code>{path}</code></li>)}</ul></> : null}</div></details></div> : null}
    {work ? <BusinessConditions binding={work.businessBinding} data={data} /> : null}{source ? <p className="delivery-source-note"><FileCheck2 size={13} /><span><strong>{source.title}</strong> is pinned at revision {source.artifact.sourceRevision}. The fixture records these requirements as context; it does not verify their business outcome.</span></p> : null}
    <PrerequisiteReview review={prerequisiteReview} work={work} data={data} disabled={pending || missingPlannedInput} />
    {missingPlannedInput ? <p className="info-notice">Planned work must already include this accepted requirements version as an input. Select the needed version when creating work, before proposing its dependency plan. Existing work inputs cannot be changed here.</p> : null}
    {!eligibleWork.length ? <div className="info-notice"><Code2 size={15} /><span>Create work with execution type Engineering and assign an agent. Proposed, ready, blocked, or rework items can be requested here.</span></div> : null}
    {!sources.length ? <p className="field-help">Accept a document version or reviewed deliverable before requesting the fixture.</p> : null}
    {active ? <p className="field-help">This work has an active request or unresolved candidate publication. Its existing operation must finish or be reconciled before retrying.</p> : null}
    {(repositoryKey && !repository) || (runtimeKey && !runtime) ? <ErrorNotice message="The selected operator configuration changed. Select its current revision before requesting execution." /> : null}
    {error ? <ErrorNotice message={error} /> : null}
    <div className="delivery-form-footer"><div className="delivery-form-help"><p id={requestHintId}>{pending ? 'Recording the engineering request…' : requestHint}</p><p className="field-help">Build checks, integration, staging, and customer acceptance remain separate steps.</p></div><button type="submit" className="button primary" aria-describedby={requestHintId} disabled={pending || !eligible}><Play size={14} />{pending ? 'Recording request…' : 'Run engineering fixture'}</button></div>
  </form>;
}

export function EngineeringStatus({ job }: { job: EngineeringJob }) {
  const status = engineeringStatus(job);
  return <span className={`delivery-status delivery-status-${status.className}`}>{status.className === 'succeeded' ? <Check size={11} /> : <Circle size={9} />}{status.label}</span>;
}

export function EngineeringJobDetail({ job, data, onSelectWork }: { job: EngineeringJob; data: EngagementData; onSelectWork: (work: WorkItem) => void }) {
  const [downloadPending, setDownloadPending] = useState(false);
  const [error, setError] = useState('');
  const [showCandidate, setShowCandidate] = useState(false);
  const work = data.workItems.find((item) => item.id === job.workItemId);
  const hasCheckpoint = Boolean(job.checkpointId && job.checkpointDigest && job.artifactVersionId);
  async function downloadPatch() {
    if (!job.artifactVersionId) return;
    setDownloadPending(true); setError('');
    try { await downloadArtifact(job.artifactVersionId, `engineering-patch-${job.id}.json`); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setDownloadPending(false); }
  }
  return <article className="build-detail engineering-job-detail"><div className="build-detail-heading"><div><h3>{work?.title ?? 'Engineering work'}</h3></div><EngineeringStatus job={job} /></div>
    <p className="delivery-summary">{job.summary}</p><p className="field-help">Deterministic fixture · operator-prescribed source changes · no model call.</p>
    <dl className="delivery-metadata"><div><dt>Work revision</dt><dd>{job.workRevision}</dd></div><div><dt>Runtime</dt><dd>{job.runtimeId}</dd></div><div><dt>Repository</dt><dd>{job.repositoryId}</dd></div><div><dt>Requirements digest</dt><dd><code>{job.requirementsDigest}</code></dd></div><div><dt>Requested</dt><dd>{dateTime(job.createdAt)}</dd></div>{job.executionDeadlineAt ? <div><dt>Execution deadline</dt><dd>{dateTime(job.executionDeadlineAt)}</dd></div> : null}</dl>
    {hasCheckpoint ? <div className="engineering-checkpoint"><GitCommitHorizontal size={17} /><div><strong>Durable checkpoint recorded</strong><code>{job.checkpointId}</code><code>{job.checkpointDigest}</code><button type="button" className="text-button" disabled={downloadPending} onClick={() => { void downloadPatch(); }}><ArrowDownToLine size={13} />{downloadPending ? 'Loading verified patch…' : 'Download immutable patch'}</button></div></div> : <div className="delivery-quiet"><GitBranch size={18} /><p>No complete durable checkpoint has been recorded for this request.</p></div>}
    {job.candidateOutcome === 'confirmed' && job.candidateReceiptId && job.candidateCommit ? <section className="engineering-candidate"><h4><GitBranch size={14} />Private Git candidate recorded</h4><code>{job.candidateCommit}</code><p>This commit is recorded in the private candidate namespace. Development integration and staging require their own verification and authority.</p><button type="button" className="text-button" aria-expanded={showCandidate} onClick={() => setShowCandidate(!showCandidate)}>{showCandidate ? 'Hide candidate receipt' : 'Inspect candidate receipt'}</button>{showCandidate ? <CandidateReceipt job={job} /> : null}</section> : job.candidateOperationId ? <div className="info-notice"><GitBranch size={15} /><span>{job.candidateOutcome === 'not-published' ? 'Reconciliation recorded that this candidate was not published.' : 'Candidate publication has no conclusive receipt yet. Its original operation must complete or be reconciled before another attempt.'}</span></div> : null}
    <RetainedPrerequisite binding={job.prerequisiteBinding} data={data} /><BusinessConditions binding={job.businessBinding} data={data} /><EngineeringContext job={job} data={data} /><p className="field-help">Build verification, development integration, staging release, and customer acceptance remain separate recorded steps.</p>
    {work ? <button type="button" className="text-button" onClick={() => onSelectWork(work)}>Open work details<ArrowUpRight size={13} /></button> : null}
    {error ? <ErrorNotice message={error} /> : null}
  </article>;
}

function CandidateReceipt({ job }: { job: EngineeringJob }) {
  const query = useQuery({ queryKey: ['engineering-candidate', job.candidateReceiptId], queryFn: async () => readEngineeringCandidate(await api<unknown>(`/api/engineering/candidates/${encodeURIComponent(job.candidateReceiptId!)}`), job), staleTime: 0, retry: false });
  if (query.isPending) return <p className="field-help" role="status">Loading the authorized candidate receipt…</p>;
  if (query.error) return <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} />;
  const receipt = query.data.record;
  return <dl className="delivery-metadata"><div><dt>Receipt</dt><dd><code>{receipt.id}</code></dd></div><div><dt>Base commit</dt><dd><code>{receipt.baseCommit}</code></dd></div><div><dt>Source digest</dt><dd><code>{receipt.sourceDigest}</code></dd></div><div><dt>Checkpoint digest</dt><dd><code>{receipt.checkpointDigest}</code></dd></div><div><dt>Source files</dt><dd>{receipt.files.length}</dd></div><div><dt>Recorded</dt><dd>{dateTime(receipt.observedAt)}</dd></div></dl>;
}

function EngineeringContext({ job, data }: { job: EngineeringJob; data: EngagementData }) {
  const [open, setOpen] = useState(false);
  return <section className="engineering-context"><button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}><FileCheck2 size={13} />{open ? 'Hide engineering context' : 'View engineering context'}</button>{open ? <EngineeringContextContent job={job} data={data} /> : null}</section>;
}

function EngineeringContextContent({ job, data }: { job: EngineeringJob; data: EngagementData }) {
  const query = useQuery({ queryKey: ['engineering-context', job.id], staleTime: 0, retry: false, queryFn: async () => readEngineeringContext(await api<unknown>(`/api/engineering/jobs/${job.id}/context`), job) });
  return query.isPending ? <p role="status" className="field-help">Loading the authorized immutable context…</p> : query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : query.data ? <CapturedContext bundle={query.data.contextBundle} data={data} /> : null;
}
