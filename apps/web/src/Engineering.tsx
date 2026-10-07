import { PrerequisiteReview, prerequisiteCommand, requiresPrerequisiteReview, RetainedPrerequisite, usePrerequisiteReview } from './WorkPrerequisites';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ResolutionGuide } from './ResolutionGuide';
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, Check, Circle, Code2, FileCheck2, GitBranch, GitCommitHorizontal, Play, RefreshCw, ShieldCheck, Terminal } from 'lucide-react';
import type { Actor, EngineeringJob, WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { dateTime, EmptyState, ErrorNotice, Loading } from './components';
import { configuredEngineering, engineeringStatus, engineeringWorkStatuses, readEngineeringCandidate, readEngineeringContext, useEngineering, type EngineeringSnapshot } from './engineering-api';
import { availableSources, CapturedContext, downloadArtifact } from './Work';
import { BusinessConditions, currentConditions } from './Conditions';
import './engineering-workspace.css';

interface EngineeringProps { data: EngagementData; actor: Actor; onNotice: (message: string) => void; onSelectWork: (work: WorkItem) => void; initialWorkId?: string | undefined; onRequestBuild?: ((workId: string) => void) | undefined }

export function EngineeringPanel({ data, actor, onNotice, onSelectWork, initialWorkId, onRequestBuild }: EngineeringProps) {
  const query = useEngineering(data.engagement.id);
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState('');
  const [page, setPage] = useState<'history' | 'request' | 'result'>(initialWorkId ? 'request' : 'history');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(8);
  const history = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const request = useRef<HTMLElement>(null);
  const linkedWorkOpened = useRef(false);
  useEffect(() => {
    if (!initialWorkId || !query.data || linkedWorkOpened.current) return;
    linkedWorkOpened.current = true;
    const linked = [...query.data.jobs].sort((left, right) => right.createdAt.localeCompare(left.createdAt)).find(job => job.workItemId === initialWorkId);
    if (linked && !engineeringWorkStatuses.has(data.workItems.find(item => item.id === initialWorkId)?.status ?? '')) { setSelectedId(linked.id); setPage('result'); requestAnimationFrame(() => result.current?.focus({ preventScroll: true })); }
  }, [initialWorkId, query.data, data.workItems]);
  useEffect(() => { if (page === 'request') request.current?.querySelector<HTMLElement>('select:not(:disabled), input:not(:disabled)')?.focus({ preventScroll: true }); }, [page, query.isPending]);
  const jobs = [...(query.data?.jobs ?? [])].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const selected = jobs.find((job) => job.id === selectedId);
  const matching = jobs.filter(job => `${data.workItems.find(work => work.id === job.workItemId)?.title ?? ''} ${job.repositoryId} ${engineeringStatus(job).label}`.toLowerCase().includes(search.trim().toLowerCase()));
  const back = () => { setPage('history'); requestAnimationFrame(() => { const button = history.current?.querySelector<HTMLButtonElement>('[aria-current="true"]'); (button ?? history.current)?.focus({ preventScroll: true }); button?.scrollIntoView({ block: 'nearest' }); }); };
  const openResult = () => requestAnimationFrame(() => { result.current?.focus({ preventScroll: true }); result.current?.scrollIntoView({ block: 'start' }); });
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['engineering', data.engagement.id] }),
      client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }),
      client.invalidateQueries({ queryKey: ['budget', data.engagement.id] }),
    ]);
  }
  if (query.isPending) return <Loading text="Loading engineering configuration…" />;
  if (query.error) return <div className="delivery-content"><ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /></div>;
  return <div className="delivery-content engineering-content engineering-workspace">
    <section className="engineering-page" hidden={page !== 'request'} ref={request}><button type="button" className="text-button delivery-result-back" onClick={back}><ArrowLeft size={14} />Back to engineering history</button><div className="engineering-overview-heading"><div><h3>Prepare a source candidate</h3><p>Prepare source changes against accepted requirements with a registered engineering runtime.</p></div></div>{configuredEngineering(query.data) ? <EngineeringRequest data={data} actor={actor} configuration={query.data} initialWorkId={initialWorkId} onSelectWork={onSelectWork} onOpenJob={job => { setSelectedId(job.id); setPage('result'); openResult(); }} onCreated={async job => { setSelectedId(job.id); await refresh(); setPage('result'); openResult(); onNotice('Engineering request recorded. Its durable result will appear here.'); }} /> : <ResolutionGuide title="Engineering setup needs an operator" label="Engineering setup next step" description="Source preparation needs a registered repository and an enabled engineering runtime. This workspace cannot configure them from this form." footer="Ask the installation operator to register the missing configuration, then check again here."><ul className="resolution-checklist"><li>{query.data.repositories.length ? 'Repository registered' : 'Needed: a scoped repository with its allowed source paths'}</li><li>{query.data.runtimes.some(runtime => runtime.enabled && ['fixture', 'provider'].includes(runtime.mode)) ? 'Engineering runtime enabled' : 'Needed: an enabled provider or fixture runtime'}</li></ul><div className="resolution-actions"><button type="button" className="button secondary" onClick={() => { void query.refetch(); }}><RefreshCw size={14} />Check configuration again</button></div></ResolutionGuide>}</section>
    <section className="engineering-page" hidden={page !== 'history'}><div className="engineering-overview-heading"><div><h3>Engineering history</h3><p>Source preparation, checkpoints, and candidates from your registered engineering runtimes.</p></div><button type="button" className="button primary" onClick={() => setPage('request')}><Play size={14} />Prepare a candidate</button></div><div className="engineering-history-toolbar"><label><span className="sr-only">Search engineering requests</span><input type="search" aria-label="Search engineering requests" placeholder="Find a task or repository…" value={search} onChange={event => { setSearch(event.target.value); setLimit(8); }} /></label><span>{matching.length} requests</span><button type="button" className="text-button" onClick={() => { void refresh(); }}><RefreshCw size={13} />Refresh</button></div>
      <div className="engineering-history" aria-label="Engineering requests" role="group" tabIndex={-1} ref={history}>{matching.slice(0, limit).map(job => <button type="button" className="build-history-item engineering-history-row" key={job.id} onClick={() => { setSelectedId(job.id); setPage('result'); openResult(); }} aria-current={selected?.id === job.id ? 'true' : undefined}><div className="engineering-history-main"><strong>{data.workItems.find(work => work.id === job.workItemId)?.title ?? 'Engineering task'}</strong><span>{dateTime(job.createdAt)} · {job.repositoryId}</span></div><EngineeringStatus job={job} /><ArrowRight size={15} aria-hidden="true" /></button>)}</div>
      {!matching.length ? <div className="delivery-quiet"><GitBranch size={21} /><div><strong>{search ? 'No engineering requests match.' : 'No engineering requests yet.'}</strong><p>{search ? 'Try the task name or registered repository.' : 'Prepare a candidate from an engineering task and its accepted requirements.'}</p>{search ? <button type="button" className="text-button" onClick={() => setSearch('')}>Clear search</button> : null}</div></div> : null}
      {matching.length > limit ? <button type="button" className="button secondary engineering-show-more" onClick={() => setLimit(value => value + 8)}>Show more requests ({matching.length - limit} remaining)</button> : null}
    </section>
    {page === 'result' ? <div className="engineering-page delivery-result-region" ref={result} role="region" aria-label="Selected engineering result" tabIndex={-1}><button type="button" className="text-button delivery-result-back" onClick={back}><ArrowLeft size={14} />Back to engineering history</button>{selected ? <EngineeringJobDetail key={selected.id} job={selected} data={data} onSelectWork={onSelectWork} onRequestBuild={onRequestBuild} /> : <p className="info-notice">This request is no longer available. Return to history to select a current record.</p>}</div> : null}
  </div>;
}

export function EngineeringRequest({ data, actor, configuration, initialWorkId, onSelectWork, onCreated, onOpenJob, sessionWorkId }: Omit<EngineeringProps, 'onNotice'> & { sessionWorkId?: string; configuration: EngineeringSnapshot; onOpenJob?: (job: EngineeringJob) => void; onCreated: (job: EngineeringJob) => Promise<void> }) {
  const requestHintId = useId();
  const form = useRef<HTMLFormElement>(null);
  const prerequisiteRegion = useRef<HTMLDivElement>(null);
  function focusField(name: string) { const target = form.current?.querySelector<HTMLElement>(`[name="${name}"]`); target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'center' }); }
  function reviewPrerequisites() { const target = prerequisiteRegion.current?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? prerequisiteRegion.current; target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'center' }); }
  const repositories = configuration.repositories;
  const runtimes = configuration.runtimes.filter((runtime) => runtime.enabled && ['fixture', 'provider'].includes(runtime.mode));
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
  const active = configuration.jobs.find((job) => job.workItemId === workId && (['queued', 'running'].includes(job.status) || (job.candidateOperationId && !job.candidateOutcome)));
  const eligible = actor.kind === 'human' && prerequisiteReview.allowed && !missingPlannedInput && work && currentConditions(work, data).length > 0 && eligibleWork.some((item) => item.id === work.id) && repository && runtime && source && !active;
  const requestHint = actor.kind !== 'human' ? 'Sign in as a human member to request engineering work.'
    : !work ? 'Choose agent-assigned engineering work to begin.'
    : !eligibleWork.some((item) => item.id === work.id) ? 'This work is no longer eligible. Choose proposed, ready, blocked, or rework engineering work.'
    : !currentConditions(work, data).length ? 'Open work details and select accepted business conditions before continuing.'
    : active ? 'Wait for the existing request or candidate reconciliation to finish.'
    : !repository ? 'Choose the registered repository revision.'
    : !runtime ? 'Choose an enabled engineering runtime.'
    : !source ? 'Choose an accepted requirements version.'
    : missingPlannedInput ? 'This accepted version must already be one of the planned work’s inputs.'
    : !prerequisiteReview.allowed ? 'Review the prerequisite outcomes above before requesting execution.'
    : 'Ready to request the configured source changes.';
  const choose = (label: string, field: string) => <button type="button" className="button primary" disabled={pending} onClick={() => focusField(field)}>{label}<ArrowRight size={14} /></button>;
  const reviewTask = work ? <button type="button" className="button primary" disabled={pending} onClick={() => onSelectWork(work)}>Review task<ArrowRight size={14} /></button> : null;
  const guide = actor.kind !== 'human' ? { title: 'A human member needs to request this work', reason: 'Preparing source changes requires a human request. This session cannot authorize it.', action: null }
    : !work ? { title: eligibleWork.length ? 'Choose the engineering task' : 'Set up an engineering task first', reason: eligibleWork.length ? 'The task provides the accountable owner, agent, accepted conditions, and source context for this request.' : 'No task is currently eligible. A task needs Engineering as its execution type, an assigned agent, and a proposed, ready, blocked, or rework status.', action: eligibleWork.length ? choose('Choose a task', 'engineering-work') : <Link className="button primary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'board' }}>Review tasks<ArrowRight size={14} /></Link> }
    : active ? { title: active.candidateOperationId && !active.candidateOutcome ? 'Resolve the existing publication first' : 'An engineering request is already active', reason: 'The existing request owns this task. Its recorded outcome must finish or be reconciled before another request can start.', action: onOpenJob ? <button type="button" className="button primary" onClick={() => onOpenJob(active)}>Open existing request<ArrowRight size={14} /></button> : reviewTask }
    : !eligibleWork.some(item => item.id === work.id) ? { title: 'Review the current task state', reason: 'This task no longer has the agent assignment or status required for engineering preparation.', action: reviewTask }
    : !currentConditions(work, data).length ? { title: 'Select accepted business conditions', reason: 'The task needs accepted conditions so its result can later be reviewed against a clear outcome.', action: reviewTask }
    : !repository ? { title: 'Choose the source repository', reason: 'Select the current registered revision. It pins the base commit and limits which files the runtime may change.', action: choose('Choose repository', 'engineering-repository') }
    : !runtime ? { title: 'Choose the engineering runtime', reason: 'Choose an enabled provider or deterministic fixture registered by the installation operator. Selecting it does not start execution.', action: choose('Choose runtime', 'engineering-runtime') }
    : !source ? { title: sources.length ? 'Choose accepted requirements' : 'Accept a requirements version first', reason: sources.length ? 'The runtime needs an immutable accepted document or deliverable as its source context.' : 'No accepted source is available. Review a shared document and accept a saved version before returning here.', action: sources.length ? choose('Choose requirements', 'engineering-requirements') : <Link className="button primary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'documents' }}>Review documents<ArrowRight size={14} /></Link> }
    : missingPlannedInput ? { title: 'Use an input from the accepted plan', reason: 'This requirements version is not one of the planned task’s inputs. Existing planned inputs cannot be changed in this form.', action: <>{choose('Choose another accepted input', 'engineering-requirements')}{reviewTask}</> }
    : !prerequisiteReview.allowed ? { title: 'Review prerequisite outcomes', reason: 'The task’s accepted dependency plan and exact prerequisite acceptances need review before a new request.', action: <button type="button" className="button primary" disabled={pending} onClick={reviewPrerequisites}>Review prerequisites<ArrowRight size={14} /></button> }
    : { title: 'Engineering setup is ready to review', reason: 'The required selections are present. Review them below, then submit the explicit request when ready.', action: null };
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
  return <form ref={form} className="engineering-request" onSubmit={(event) => { void submit(event); }}>
    <ResolutionGuide label="Engineering setup next step" title={pending ? 'Recording the engineering request' : guide.title} description={pending ? 'Keep this request open while its result is confirmed.' : guide.reason} tone={eligible ? 'success' : active ? 'neutral' : 'attention'}>{guide.action && !pending ? <div className="resolution-actions">{guide.action}</div> : null}</ResolutionGuide>
    <div className="delivery-form-grid">
      <label>Engineering work<select name="engineering-work" value={workId} required disabled={pending || Boolean(sessionWorkId)} onChange={(event) => { setWorkId(event.target.value); const selected = data.workItems.find((item) => item.id === event.target.value); if (selected) onSelectWork(selected); }}><option value="">Select agent-assigned engineering work</option>{(sessionWorkId ? data.workItems.filter((item) => item.id === sessionWorkId) : eligibleWork).map((item) => <option key={item.id} value={item.id}>{item.title} · v{item.revision}</option>)}</select></label>
      <label>Engineering repository<select name="engineering-repository" value={repositoryKey} required disabled={pending} onChange={(event) => setRepositoryKey(event.target.value)}><option value="">Select an exact repository binding</option>{repositories.map((item) => <option key={`${item.id}:${item.revision}`} value={`${item.id}:${item.revision}:${item.baseCommit}:${item.pathPolicy.version}`}>{item.name} · binding v{item.revision}</option>)}</select></label>
      <label>Configured engineering runtime<select name="engineering-runtime" value={runtimeKey} required disabled={pending} onChange={(event) => setRuntimeKey(event.target.value)}><option value="">Select an engineering runtime</option>{runtimes.map((item) => <option key={`${item.id}:${item.revision}`} value={`${item.id}:${item.revision}`}>{item.id} · {item.mode === 'provider' ? item.provider?.model ?? 'Provider' : 'Deterministic fixture'} · v{item.revision}</option>)}</select></label>
      <label>Engineering accepted requirements<select name="engineering-requirements" value={requirementsId} required disabled={pending} onChange={(event) => setRequirementsId(event.target.value)}><option value="">Select an accepted version</option>{sources.map((item) => <option key={item.artifact.id} value={item.artifact.id}>{item.title} · v{item.artifact.sourceRevision}{item.historical ? ' · earlier accepted' : ''}</option>)}</select></label>
    </div>
    {repository ? <div className="engineering-bindings"><dl className="delivery-metadata"><div><dt>Reviewed base commit</dt><dd><code>{repository.baseCommit}</code>{repository.baseAdoption ? <span>Human adoption <code>{repository.baseAdoption.id}</code></span> : null}</dd></div><div><dt>Path policy</dt><dd>{repository.pathPolicy.version}</dd></div></dl><details className="verification-scope"><summary><ShieldCheck size={14} /><span>Allowed source paths</span></summary><div><p>The runtime can request changes only to these exact files.</p><ul>{repository.pathPolicy.allowedPaths.map((path) => <li key={path}><code>{path}</code></li>)}</ul>{repository.pathPolicy.protectedPaths.length ? <><p>Protected paths</p><ul>{repository.pathPolicy.protectedPaths.map((path) => <li key={path}><code>{path}</code></li>)}</ul></> : null}</div></details></div> : null}
    {runtime ? <p className="info-notice">{runtime.mode === 'provider' ? `This request sends the accepted context and permitted source files to OpenAI using ${runtime.provider?.model}. It uses the engagement's execution allowance and reserves provider spending; final cost remains pending until reconciled.` : 'This deterministic fixture applies operator-prescribed changes without calling a model.'}</p> : null}
    {work ? <BusinessConditions binding={work.businessBinding} data={data} /> : null}{source ? <p className="delivery-source-note"><FileCheck2 size={13} /><span><strong>{source.title}</strong> is pinned at revision {source.artifact.sourceRevision}. The runtime receives these requirements as context. Independent review verifies the business outcome.</span></p> : null}
    <div ref={prerequisiteRegion} tabIndex={-1} role="region" aria-label="Engineering prerequisite review"><PrerequisiteReview review={prerequisiteReview} work={work} data={data} disabled={pending || missingPlannedInput} /></div>
    {missingPlannedInput ? <p className="info-notice">Planned work must already include this accepted requirements version as an input. Select the needed version when creating work, before proposing its dependency plan. Existing work inputs cannot be changed here.</p> : null}
    {!eligibleWork.length ? <div className="info-notice"><Code2 size={15} /><span>Create a task with execution type Engineering and assign an agent. Proposed, ready, blocked, or rework items can be requested here.</span></div> : null}
    {!sources.length ? <p className="field-help">Accept a document version or reviewed deliverable before requesting engineering work.</p> : null}
    {active ? <p className="field-help">This work has an active request or unresolved candidate publication. Its existing operation must finish or be reconciled before retrying.</p> : null}
    {(repositoryKey && !repository) || (runtimeKey && !runtime) ? <ErrorNotice message="The selected operator configuration changed. Select its current revision before requesting execution." /> : null}
    {error ? <ErrorNotice message={error} /> : null}
    <div className="delivery-form-footer"><div className="delivery-form-help"><p id={requestHintId}>{pending ? 'Recording the engineering request…' : requestHint}</p><p className="field-help">Build checks, integration, staging, and customer acceptance remain separate steps.</p></div><button type="submit" className="button primary" aria-describedby={requestHintId} disabled={pending || !eligible}><Play size={14} />{pending ? 'Recording request…' : runtime?.mode === 'provider' ? 'Run engineering agent' : 'Run engineering fixture'}</button></div>
  </form>;
}

export function EngineeringStatus({ job }: { job: EngineeringJob }) {
  const status = engineeringStatus(job);
  return <span className={`delivery-status delivery-status-${status.className}`}>{status.className === 'succeeded' ? <Check size={11} /> : <Circle size={9} />}{status.label}</span>;
}

export function engineeringNextStep(job: EngineeringJob) {
  const confirmed = job.status === 'verifying' && job.candidateOutcome === 'confirmed' && Boolean(job.candidateReceiptId && job.candidateCommit && job.checkpointId && job.checkpointDigest && job.artifactVersionId);
  if (confirmed) return { title: 'Review the candidate for a build', description: 'The source candidate is recorded. An independent build is the next review step; integration, staging, and customer acceptance remain separate decisions.', canReviewBuild: true };
  if (job.candidateOperationId && !job.candidateOutcome) return { title: 'Wait for candidate confirmation', description: 'The original publication has no conclusive receipt. It must complete or be reconciled before another attempt.', canReviewBuild: false };
  if (['queued', 'running'].includes(job.status)) return { title: job.status === 'queued' ? 'Waiting to prepare source' : 'Source preparation is running', description: 'This request will update as the supervisor records its checkpoint and candidate. No new request is needed.', canReviewBuild: false };
  return { title: 'Review the recorded outcome', description: job.summary || 'Inspect the request and its captured context before deciding how to continue.', canReviewBuild: false };
}

export function EngineeringJobDetail({ job, data, onSelectWork, onRequestBuild }: { job: EngineeringJob; data: EngagementData; onSelectWork: (work: WorkItem) => void; onRequestBuild?: ((workId: string) => void) | undefined }) {
  const [downloadPending, setDownloadPending] = useState(false);
  const [error, setError] = useState('');
  const [showCandidate, setShowCandidate] = useState(false);
  const work = data.workItems.find((item) => item.id === job.workItemId);
  const hasCheckpoint = Boolean(job.checkpointId && job.checkpointDigest && job.artifactVersionId);
  const next = engineeringNextStep(job);
  async function downloadPatch() {
    if (!job.artifactVersionId) return;
    setDownloadPending(true); setError('');
    try { await downloadArtifact(job.artifactVersionId, `engineering-patch-${job.id}.json`); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setDownloadPending(false); }
  }
  return <article className="build-detail engineering-job-detail"><div className="build-detail-heading"><div><h3>{work?.title ?? 'Engineering task'}</h3><p className="field-help">{dateTime(job.createdAt)} · {job.mode === 'provider' ? `Provider execution · ${job.provider?.model ?? 'Model not recorded'}` : job.mode === 'native' ? 'Native execution' : 'Deterministic fixture · no model call'}</p></div><EngineeringStatus job={job} /></div>
    <ResolutionGuide label="Engineering next step" title={next.title} description={next.description} tone={next.canReviewBuild ? 'success' : job.status === 'blocked' ? 'attention' : 'neutral'} footer={job.candidateOperationId && !job.candidateOutcome ? 'The supervisor must record the original publication outcome. If it remains unresolved, ask the installation operator to inspect that operation; starting another request will not resolve it.' : undefined}><div className="resolution-actions">{next.canReviewBuild && onRequestBuild ? <button type="button" className="button primary" onClick={() => onRequestBuild(job.workItemId)}>Review build setup<ArrowRight size={14} /></button> : null}{work && !['queued', 'running'].includes(job.status) ? <button type="button" className="button secondary" onClick={() => onSelectWork(work)}>Review task<ArrowRight size={14} /></button> : null}</div></ResolutionGuide>
    {next.description !== job.summary && job.summary ? <p className="delivery-summary">{job.summary}</p> : null}
    {job.providerUsage ? <p className="field-help">Provider reported {job.providerUsage.steps} steps, {job.providerUsage.inputTokens ?? 'unknown'} input tokens and {job.providerUsage.outputTokens ?? 'unknown'} output tokens. Provider cost is not recorded in this result. Check the engagement allowance for its current settlement.</p> : null}
    <dl className="engineering-progress"><div><dt>Source checkpoint</dt><dd>{hasCheckpoint ? 'Recorded' : 'Not recorded'}</dd></div><div><dt>Private candidate</dt><dd>{job.candidateOutcome === 'confirmed' && job.candidateReceiptId && job.candidateCommit ? 'Confirmed' : job.candidateOutcome === 'not-published' ? 'Not published' : job.candidateOperationId ? 'Awaiting confirmation' : 'Not recorded'}</dd></div></dl>
    {hasCheckpoint ? <div className="engineering-output-actions"><button type="button" className="button secondary" disabled={downloadPending} onClick={() => { void downloadPatch(); }}><ArrowDownToLine size={14} />{downloadPending ? 'Loading verified patch…' : 'Download immutable patch'}</button><details className="engineering-detail-disclosure"><summary>Source checkpoint identity</summary><p>Durable checkpoint recorded</p><code>{job.checkpointId}</code><code>{job.checkpointDigest}</code></details></div> : null}
    {job.candidateOutcome === 'confirmed' && job.candidateReceiptId && job.candidateCommit ? <section className="engineering-candidate"><h4><GitBranch size={14} />Private Git candidate recorded</h4><p>This candidate is available for independent verification. It has not been integrated or released by this request.</p><details className="engineering-detail-disclosure"><summary>Candidate commit</summary><code>{job.candidateCommit}</code></details><button type="button" className="text-button" aria-expanded={showCandidate} onClick={() => setShowCandidate(!showCandidate)}>{showCandidate ? 'Hide candidate receipt' : 'Inspect candidate receipt'}</button>{showCandidate ? <CandidateReceipt job={job} /> : null}</section> : null}
    <details className="engineering-detail-disclosure"><summary>Accepted conditions & prerequisites</summary><RetainedPrerequisite binding={job.prerequisiteBinding} data={data} /><BusinessConditions binding={job.businessBinding} data={data} /></details>
    <details className="engineering-detail-disclosure"><summary>Exact request & execution details</summary><dl className="delivery-metadata"><div><dt>Work revision</dt><dd>{job.workRevision}</dd></div><div><dt>Runtime</dt><dd>{job.runtimeId}</dd></div><div><dt>Repository</dt><dd>{job.repositoryId}</dd></div><div><dt>Requirements digest</dt><dd><code>{job.requirementsDigest}</code></dd></div><div><dt>Requested</dt><dd>{dateTime(job.createdAt)}</dd></div>{job.executionDeadlineAt ? <div><dt>Execution deadline</dt><dd>{dateTime(job.executionDeadlineAt)}</dd></div> : null}</dl></details>
    <EngineeringContext job={job} data={data} />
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
