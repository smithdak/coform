import { PrerequisiteReview, prerequisiteCommand, requiresPrerequisiteReview, RetainedPrerequisite, usePrerequisiteReview } from './WorkPrerequisites';
import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from '@tanstack/react-router';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronRight, Circle, Clock3, Code2, ExternalLink, FileCheck2, FileText, GitBranch, GitCommitHorizontal, LockKeyhole, Play, RefreshCw, Rocket, ShieldCheck, Terminal, XCircle } from 'lucide-react';
import type { Actor, EngineeringJob, WorkItem } from '@coform/contracts';
import type { DeliveryJob, EnvironmentRegistration, RepositoryRegistration } from '@coform/delivery';
import { api, ApiError, errorMessage, type EngagementData } from './api';
import { dateTime, EmptyState, ErrorNotice, Loading, Modal } from './components';
import { availableSources } from './Work';
import { bindingMatchesWork, BusinessConditions, currentConditions, sameBusinessBinding } from './Conditions';
import { readEngineeringCandidate, useEngineering } from './engineering-api';
const EngineeringPanel = lazy(() => import('./Engineering').then((module) => ({ default: module.EngineeringPanel })));

interface ActiveRelease { environmentId: string; releaseId: string; jobId: string; artifactDigest: string }
export interface DeliverySnapshot {
  repositories: RepositoryRegistration[];
  environments: EnvironmentRegistration[];
  jobs: DeliveryJob[];
  activeReleases: ActiveRelease[];
}
interface DeliveryViewProps { data: EngagementData; actor: Actor; onNotice: (message: string) => void }
const pendingStatuses = new Set<DeliveryJob['status']>(['queued', 'running', 'dispatched']);
const exactCommit = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

export function useDelivery(engagementId: string) {
  return useQuery({
    queryKey: ['delivery', engagementId],
    queryFn: () => api<DeliverySnapshot>(`/api/engagements/${engagementId}/delivery`),
    refetchInterval: (query) => query.state.data?.jobs.some((job) => pendingStatuses.has(job.status)) ? 2500 : false,
  });
}

function useDeliveryRefresh(engagementId: string) {
  const client = useQueryClient();
  return async () => { await Promise.all([
    client.invalidateQueries({ queryKey: ['delivery', engagementId] }),
    client.invalidateQueries({ queryKey: ['engagement', engagementId] }),
    client.invalidateQueries({ queryKey: ['delivery-job'] }),
  ]); };
}

function completeBuild(job: DeliveryJob): boolean {
  return job.kind === 'build' && job.status === 'succeeded' && Boolean(
    job.candidate && job.output && job.verification &&
    job.output.record.candidateId === job.candidate.id &&
    job.output.record.sourceDigest === job.candidate.sourceDigest &&
    job.verification.candidateId === job.candidate.id &&
    job.verification.buildId === job.output.record.id &&
    job.verification.sourceDigest === job.candidate.sourceDigest &&
    job.verification.artifactDigest === job.output.record.artifactDigest,
  );
}

export const isIntegrationOperation = (job: DeliveryJob): boolean => job.kind === 'integrate' || Boolean(job.sourceIntegrationJobId);
export function requiredDeliveryWorkRevision(workId: string, jobs: readonly DeliveryJob[]): number {
  return jobs.reduce((revision, job) => job.workItemId === workId ? Math.max(revision, job.workRevision, job.resultWorkRevision ?? 0) : revision, 0);
}
export function engineeringBuildCandidateIsCurrent(job: EngineeringJob, work: WorkItem | undefined, delivery: Pick<DeliverySnapshot, 'jobs' | 'repositories'>, environment: EnvironmentRegistration | undefined): boolean {
  if (!work || !bindingMatchesWork(work) || !sameBusinessBinding(job.businessBinding, work.businessBinding) || work.executionKind !== 'engineering' || job.workItemId !== work.id || job.status !== 'verifying' ||
    job.candidateOutcome !== 'confirmed' || !job.candidateReceiptId || !job.candidateCommit || !job.artifactVersionId ||
    job.artifactVersionId !== work.artifactVersionId || !work.inputArtifactIds?.includes(job.requirementsArtifactId)) return false;
  if (job.resultWorkRevision === work.revision) return true;
  if (work.status !== 'blocked' || !environment) return false;
  const previous = delivery.jobs.filter((item) => item.kind === 'build' && item.workItemId === work.id)
    .sort((left, right) => right.workRevision - left.workRevision || right.createdAt.localeCompare(left.createdAt))[0];
  const receipt = previous?.engineeringCandidate;
  const repository = delivery.repositories.find((item) => item.id === job.repositoryId);
  return Boolean(previous && previous.status === 'blocked' && previous.resultWorkRevision === work.revision && receipt && repository &&
    previous.engineeringSourceJobId === job.id && previous.engineeringPatchArtifactId === job.artifactVersionId &&
    receipt.id === job.candidateReceiptId && receipt.runId === job.id && receipt.workItemId === work.id &&
    receipt.checkpointId === job.checkpointId && receipt.checkpointDigest === job.checkpointDigest && receipt.candidateCommit === job.candidateCommit &&
    JSON.stringify(receipt.scope) === JSON.stringify(work.scope) &&
    previous.repositoryId === job.repositoryId && previous.repositoryRevision === repository.revision && receipt.repositoryId === repository.id && receipt.repositoryRevision === repository.revision &&
    previous.baseCommit === receipt.baseCommit && previous.candidateCommit === receipt.candidateCommit &&
    previous.requirementsArtifactId === job.requirementsArtifactId && previous.requirementsDigest === job.requirementsDigest &&
    previous.environmentId === environment.id && previous.environmentRevision === environment.revision && previous.verificationProfileDigest === environment.verificationProfileDigest &&
    sameBusinessBinding(previous.businessBinding, work.businessBinding) &&
    previous.planRevision === environment.planRevision && previous.policyVersion === environment.policyVersion &&
    JSON.stringify(previous.requirementVersions) === JSON.stringify(environment.requirementVersions));
}
export function hasIntegrationReceipt(job: DeliveryJob): boolean {
  const receipt = job.integrationReceipt;
  return Boolean(receipt && job.engineeringCandidate && job.candidate && job.output && job.verification &&
    JSON.stringify(receipt.scope) === JSON.stringify(job.scope) &&
    receipt.status === 'confirmed' && receipt.repositoryId === job.repositoryId && receipt.repositoryRevision === job.repositoryRevision &&
    receipt.candidateReceiptId === job.engineeringCandidate.id && receipt.checkpointDigest === job.engineeringCandidate.checkpointDigest &&
    receipt.baseCommit === job.baseCommit && receipt.candidateCommit === job.candidateCommit && receipt.sourceDigest === job.candidate.sourceDigest &&
    receipt.buildId === job.output.record.id && receipt.verificationId === job.verification.id && receipt.artifactDigest === job.output.record.artifactDigest &&
    (!job.integrationAuthorization || receipt.authorizationId === job.integrationAuthorization.id) && (!job.operationId || receipt.operationId === job.operationId));
}

function sourceName(artifactId: string, data: EngagementData) {
  const artifact = data.artifacts.find((item) => item.id === artifactId);
  const title = artifact?.workItemId
    ? data.workItems.find((work) => work.id === artifact.workItemId)?.title
    : data.documents.find((document) => document.id === artifact?.documentId)?.title;
  return { artifact, title: title ?? 'Accepted requirements' };
}

export function CodeView({ data, actor, onNotice, onSelectWork, sessionWorkId, initialJobId }: DeliveryViewProps & { onSelectWork: (work: WorkItem) => void; sessionWorkId?: string; initialJobId?: string }) {
  const delivery = useDelivery(data.engagement.id);
  const refresh = useDeliveryRefresh(data.engagement.id);
  const [requestOpen, setRequestOpen] = useState<boolean>();
  const [selectedJobId, setSelectedJobId] = useState<string | null>(initialJobId ?? null);
  const [integrating, setIntegrating] = useState<DeliveryJob | null>(null);
  const resultId = useId();
  const historyId = useId();
  const resultRegion = useRef<HTMLDivElement>(null);
  const historyList = useRef<HTMLDivElement>(null);
  const readSelectedBuild = () => focusDeliverySection(resultRegion.current);
  const backToHistory = () => {
    const selectedButton = historyList.current?.querySelector<HTMLButtonElement>('[aria-current="true"]');
    if (selectedButton) { selectedButton.focus({ preventScroll: true }); selectedButton.scrollIntoView({ block: 'nearest' }); }
  };
  const hash = useLocation({ select: (location) => location.hash });
  const initialWorkId = sessionWorkId ?? new URLSearchParams(hash.replace(/^#/, '')).get('engineering') ?? undefined;
  const [activity, setActivity] = useState<'build' | 'engineering'>(!sessionWorkId && initialWorkId ? 'engineering' : 'build');
  useEffect(() => { if (!sessionWorkId && initialWorkId) setActivity('engineering'); }, [initialWorkId, sessionWorkId]);
  const builds = (delivery.data?.jobs ?? []).filter((job) => job.kind === 'build' && (!sessionWorkId || job.workItemId === sessionWorkId)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const selected = builds.find((job) => job.id === selectedJobId) ?? builds[0];
  const requestIsOpen = requestOpen ?? !builds.length;
  const integrations = (delivery.data?.jobs ?? []).filter((job) => isIntegrationOperation(job) && (!sessionWorkId || job.workItemId === sessionWorkId)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  return <div className="delivery-view">
    {!sessionWorkId ? <div className="surface-header"><div className="surface-title"><Code2 size={18} /><h2>Builds & verification</h2><span className="surface-description">Build results and source candidates</span></div><button className="icon-button" aria-label="Refresh delivery records" onClick={() => { void refresh(); }}><RefreshCw size={15} /></button></div> : null}
    {!sessionWorkId ? <div className="code-activities" role="group" aria-label="Code activities"><button type="button" aria-pressed={activity === 'build'} onClick={() => setActivity('build')}><ShieldCheck size={14} />Build & verification</button><button type="button" aria-pressed={activity === 'engineering'} onClick={() => setActivity('engineering')}><Code2 size={14} />Engineering fixture</button></div> : null}
    {activity === 'engineering' ? <Suspense fallback={<Loading text="Opening engineering…" />}><EngineeringPanel key={`${data.engagement.id}:${initialWorkId ?? ''}`} data={data} actor={actor} onNotice={onNotice} onSelectWork={onSelectWork} initialWorkId={initialWorkId} /></Suspense> : delivery.isPending ? <Loading text="Loading repository connections…" /> : delivery.error ? <div className="delivery-content"><ErrorNotice message={errorMessage(delivery.error)} retry={() => { void delivery.refetch(); }} /></div> : delivery.data ? <div className="delivery-content">
      {!delivery.data.repositories.length || !delivery.data.environments.length ? <EmptyState icon={<GitBranch size={25} />} title="Connect the work to a real environment" description="An operator must register a scoped repository and staging environment before you can request a build. Their names, exact revisions, and protected checks will appear here." /> : <details className="delivery-request-disclosure" open={requestIsOpen} onToggle={(event) => setRequestOpen(event.currentTarget.open)}><summary><Play size={15} />Request a build</summary><BuildRequest {...(sessionWorkId ? { sessionWorkId } : {})} isOpen={requestIsOpen} data={data} actor={actor} delivery={delivery.data} onSelectWork={onSelectWork} onProblem={() => setRequestOpen(true)} onCreated={async (job) => { setSelectedJobId(job.id); await refresh(); onNotice('Build request recorded. Verification results will appear when the supervisor completes the work.'); }} /></details>}
      <section className="delivery-section"><div className="delivery-section-heading delivery-history-heading"><h3>Build history</h3><span>{builds.length} {builds.length === 1 ? 'request' : 'requests'}</span>{selected ? <button type="button" className="text-button delivery-history-jump" aria-controls={resultId} onClick={readSelectedBuild}>Read selected build<ArrowRight size={14} /></button> : null}</div>
        {builds.length ? <div className="build-history-layout"><div id={historyId} ref={historyList} className="build-history-list" role="group" aria-label="Build requests">{builds.map((job) => <button type="button" key={job.id} className={`build-history-item ${selected?.id === job.id ? 'selected' : ''}`} onClick={() => { setSelectedJobId(job.id); requestAnimationFrame(readSelectedBuild); }} aria-current={selected?.id === job.id ? 'true' : undefined} aria-pressed={selected?.id === job.id}><div><GitCommitHorizontal size={14} /><code>{job.candidateCommit.slice(0, 12)}</code><JobStatus job={job} /></div><strong>{data.workItems.find((work) => work.id === job.workItemId)?.title ?? 'Delivery work'}</strong><span>{dateTime(job.createdAt)}</span></button>)}</div>{selected ? <div id={resultId} ref={resultRegion} className="delivery-result-region" role="region" aria-label="Selected build result" tabIndex={-1}><button type="button" className="text-button delivery-result-back" aria-controls={historyId} onClick={backToHistory}><ArrowLeft size={14} />Back to history</button><BuildDetail job={selected} data={data} delivery={delivery.data} actor={actor} onIntegrate={() => setIntegrating(selected)} /></div> : null}</div> : <div className="delivery-quiet"><GitCommitHorizontal size={20} /><div><strong>No builds have been requested.</strong><p>A request records the exact commits, accepted requirements, and target environment.</p></div></div>}
      </section>
      {integrations.length ? <section className="delivery-section"><div className="delivery-section-heading"><h3>Development integration</h3><span>{integrations.length} recorded operations</span></div><div className="release-operations">{integrations.map((job) => <IntegrationOperation key={job.id} job={job} data={data} delivery={delivery.data!} actor={actor} refresh={refresh} onNotice={onNotice} />)}</div></section> : null}
    </div> : null}
    {integrating && delivery.data ? <IntegrationAuthorizationDialog job={integrating} data={data} delivery={delivery.data} onClose={() => setIntegrating(null)} onAuthorized={async () => { await refresh(); setIntegrating(null); onNotice('Human development integration authority recorded for the exact verified candidate.'); }} /> : null}
  </div>;
}

function focusDeliverySection(element: HTMLElement | null) {
  if (!element) return;
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: 'start' });
}

function BuildRequest({ data, actor, delivery, onCreated, onSelectWork, onProblem, isOpen, sessionWorkId }: { sessionWorkId?: string; isOpen: boolean; data: EngagementData; actor: Actor; delivery: DeliverySnapshot; onCreated: (job: DeliveryJob) => Promise<void>; onSelectWork: (work: WorkItem) => void; onProblem: () => void }) {
  const requestHintId = useId();
  const engineering = useEngineering(data.engagement.id);
  const client = useQueryClient();
  const [repositoryId, setRepositoryId] = useState(delivery.repositories[0]?.id ?? '');
  const [environmentId, setEnvironmentId] = useState(delivery.environments[0]?.id ?? '');
  const [workId, setWorkId] = useState(sessionWorkId ?? '');
  const [requirementsId, setRequirementsId] = useState('');
  const [baseCommit, setBaseCommit] = useState(delivery.repositories[0]?.baseCommit ?? '');
  const [candidateCommit, setCandidateCommit] = useState(delivery.repositories[0]?.candidateCommit ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [engineeringJobId, setEngineeringJobId] = useState('');
  const environment = delivery.environments.find((item) => item.id === environmentId);
  const work = data.workItems.find((item) => item.id === workId);
  const prerequisiteReview = usePrerequisiteReview(isOpen ? work : undefined, data);
  const requiredWorkRevision = requiredDeliveryWorkRevision(workId, delivery.jobs);
  const awaitingWorkRevision = Boolean(work && work.revision < requiredWorkRevision);
  useEffect(() => {
    if (awaitingWorkRevision) void client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }, { cancelRefetch: false });
  }, [awaitingWorkRevision, requiredWorkRevision, client, data.engagement.id]);
  const isEngineering = work?.executionKind === 'engineering';
  const candidateJobs = (engineering.data?.jobs ?? []).filter((job) => engineeringBuildCandidateIsCurrent(job, work, delivery, environment));
  const candidateJob = isEngineering ? candidateJobs.find((job) => job.id === engineeringJobId) : undefined;
  const candidateQuery = useQuery({ queryKey: ['engineering-candidate', candidateJob?.candidateReceiptId], enabled: Boolean(candidateJob), queryFn: async () => readEngineeringCandidate(await api<unknown>(`/api/engineering/candidates/${encodeURIComponent(candidateJob!.candidateReceiptId!)}`), candidateJob!), staleTime: 0, retry: false });
  const candidateReceipt = candidateJob && !candidateQuery.error ? candidateQuery.data?.record : undefined;
  const selectedRepositoryId = isEngineering ? candidateReceipt?.repositoryId ?? '' : repositoryId;
  const selectedBaseCommit = isEngineering ? candidateReceipt?.baseCommit ?? '' : baseCommit.trim();
  const selectedCandidateCommit = isEngineering ? candidateReceipt?.candidateCommit ?? '' : candidateCommit.trim();
  const selectedRequirementsId = isEngineering ? candidateJob?.requirementsArtifactId ?? '' : requirementsId;
  const repository = delivery.repositories.find((item) => item.id === selectedRepositoryId);
  const sources = availableSources(data);
  const source = sources.find((item) => item.artifact.id === selectedRequirementsId);
  const activeRequest = work && delivery.jobs.some((job) => job.workItemId === work.id && (pendingStatuses.has(job.status) || job.status === 'uncertain'));
  const missingPlannedInput = Boolean(work && requiresPrerequisiteReview(work) && selectedRequirementsId && !work.inputArtifactIds?.includes(selectedRequirementsId));
  const valid = isOpen && prerequisiteReview.allowed && !missingPlannedInput && actor.kind === 'human' && work && currentConditions(work, data).length > 0 && !awaitingWorkRevision && !['running', 'completed', 'cancelled', 'failed'].includes(work.status) && repository && environment && source && exactCommit.test(selectedBaseCommit) && exactCommit.test(selectedCandidateCommit) && !activeRequest && (!isEngineering || (candidateReceipt && !engineering.error && repository.revision === candidateReceipt.repositoryRevision));

  const requestHint = actor.kind !== 'human' ? 'Sign in as a human member to request a build.'
    : !work ? 'Select delivery work to begin.'
    : !currentConditions(work, data).length ? 'Open work details and select accepted business conditions before continuing.'
    : awaitingWorkRevision ? 'Wait for the current work revision to load.'
    : ['running', 'completed', 'cancelled', 'failed'].includes(work.status) ? 'This work cannot start a build in its current status. Review its work details.'
    : activeRequest ? 'Wait for the existing delivery operation to finish or be reconciled.'
    : isEngineering && (engineering.error || candidateQuery.error) ? 'Refresh the engineering records or candidate receipt before continuing.'
    : isEngineering && !candidateReceipt ? 'Select a current confirmed engineering candidate.'
    : !repository || !environment ? 'Select a registered repository and staging environment.'
    : !source ? 'Select an accepted requirements version.'
    : !exactCommit.test(selectedBaseCommit) || !exactCommit.test(selectedCandidateCommit) ? 'Enter complete base and candidate commit hashes (40 or 64 characters).'
    : missingPlannedInput ? 'This accepted version must already be one of the planned work’s inputs.'
    : !prerequisiteReview.allowed ? 'Review the prerequisite outcomes above before requesting a build.'
    : !valid ? 'Review the current repository configuration and candidate before requesting a build.'
    : 'Ready to build this exact candidate and run its protected checks.';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || !work) return;
    setPending(true); setError('');
    try {
      const result = await api<{ job: DeliveryJob; workItem: WorkItem }>(`/api/work-items/${work.id}/delivery/build`, { method: 'POST', body: {
        expectedRevision: work.revision, ...prerequisiteCommand(prerequisiteReview), repositoryId: selectedRepositoryId, environmentId, requirementsArtifactId: selectedRequirementsId,
        baseCommit: selectedBaseCommit, candidateCommit: selectedCandidateCommit, ...(candidateReceipt ? { candidateReceiptId: candidateReceipt.id } : {}),
      } });
      await onCreated(result.job);
    } catch (cause) {
      onProblem(); setError(errorMessage(cause));
      if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') await Promise.all([
        client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }, { cancelRefetch: false }),
        client.invalidateQueries({ queryKey: ['delivery', data.engagement.id] }, { cancelRefetch: false }),
      ]);
    }
    finally { setPending(false); }
  }

  return <section className="build-request"><div className="delivery-intro"><h2>Build an exact source revision</h2><p>Select work, accepted requirements, and commits. Repositories and staging environments are registered by your operator.</p></div>
    <form onSubmit={(event) => { void submit(event); }}><div className="delivery-form-grid">
      <label>Repository<select value={selectedRepositoryId} disabled={pending || isEngineering} onChange={(event) => { const next = delivery.repositories.find((item) => item.id === event.target.value); setRepositoryId(event.target.value); setBaseCommit(next?.baseCommit ?? ''); setCandidateCommit(next?.candidateCommit ?? ''); }}><option value="" disabled>Select a repository</option>{delivery.repositories.map((item) => <option key={item.id} value={item.id}>{item.name} · binding v{item.revision}</option>)}</select></label>
      <label>Staging environment<select value={environmentId} disabled={pending} onChange={(event) => setEnvironmentId(event.target.value)}><option value="" disabled>Select an environment</option>{delivery.environments.map((item) => <option key={item.id} value={item.id}>{item.name} · revision {item.revision}</option>)}</select></label>
      <label>Delivery work<select value={workId} disabled={pending || Boolean(sessionWorkId)} onChange={(event) => { setWorkId(event.target.value); setEngineeringJobId(''); const next = data.workItems.find((item) => item.id === event.target.value); if (next) onSelectWork(next); }} required><option value="">Select a work item</option>{data.workItems.filter((item) => sessionWorkId ? item.id === sessionWorkId : !['running', 'completed', 'cancelled', 'failed'].includes(item.status)).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <label>Accepted requirements<select value={selectedRequirementsId} disabled={pending || isEngineering} onChange={(event) => setRequirementsId(event.target.value)} required><option value="">Select an accepted version</option>{sources.map((item) => <option key={item.artifact.id} value={item.artifact.id}>{item.title} · {item.artifact.workItemId ? 'deliverable' : 'document'} v{item.artifact.sourceRevision}{item.historical ? ' · earlier accepted' : ''}</option>)}</select></label>
      <label>Base commit<input className="commit-input" value={selectedBaseCommit} readOnly={isEngineering} onChange={(event) => setBaseCommit(event.target.value.toLowerCase())} required pattern="[a-f0-9]{40}([a-f0-9]{24})?" maxLength={64} placeholder="Full commit SHA" spellCheck={false} autoComplete="off" disabled={pending} /><span className="field-help">The exact revision to compare against.</span></label>
      <label>Candidate commit<input className="commit-input" value={selectedCandidateCommit} readOnly={isEngineering} onChange={(event) => setCandidateCommit(event.target.value.toLowerCase())} required pattern="[a-f0-9]{40}([a-f0-9]{24})?" maxLength={64} placeholder="Full commit SHA" spellCheck={false} autoComplete="off" disabled={pending} /><span className="field-help">The exact source revision to build and verify.</span></label>
    </div>
      {isEngineering ? <div className="engineering-build-source"><label>Confirmed engineering candidate<select value={engineeringJobId} disabled={pending || engineering.isPending} required onChange={(event) => setEngineeringJobId(event.target.value)}><option value="">Select this work's recorded candidate</option>{candidateJobs.map((job) => <option key={job.id} value={job.id}>{job.candidateCommit?.slice(0, 12)} · {dateTime(job.createdAt)}</option>)}</select></label><p className="field-help">The fixture candidate pins its original repository, commits, and accepted requirements. Selecting it does not integrate or release the source.</p>{candidateJob && candidateQuery.isPending ? <p role="status" className="field-help">Loading the authorized candidate receipt…</p> : null}{engineering.error || candidateQuery.error ? <ErrorNotice message={errorMessage(engineering.error ?? candidateQuery.error)} /> : null}{!engineering.isPending && !candidateJobs.length ? <p className="field-help">This work has no current confirmed candidate. <Link to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }} hash={`engineering=${encodeURIComponent(work!.id)}`}>Open engineering activity</Link> to inspect its checkpoint or blocker.</p> : null}</div> : null}
      {repository && environment ? <div className="binding-identifiers"><span><GitBranch size={12} />{repository.id} · v{repository.revision}</span><span><LockKeyhole size={12} />{environment.id} · v{environment.revision}</span></div> : null}
      {work ? <BusinessConditions binding={work.businessBinding} data={data} /> : null}{environment ? <VerificationScope environment={environment} /> : null}
      <PrerequisiteReview review={prerequisiteReview} work={isOpen ? work : undefined} data={data} disabled={pending || missingPlannedInput} />
      {missingPlannedInput ? <p className="info-notice">Planned work must already include this accepted requirements version as an input. Select the needed version when creating work, before proposing its dependency plan. Existing work inputs cannot be changed here.</p> : null}
      {!sources.length ? <div className="info-notice"><FileText size={15} /><span>Accept a requirements document or complete reviewed work before requesting a build.</span></div> : null}
      {source ? <p className="delivery-source-note"><FileCheck2 size={13} /><span><strong>{source.title}</strong> stays pinned at revision {source.artifact.sourceRevision}. Its prose is context; only the declared protected checks establish automated verification.</span></p> : null}
      {activeRequest ? <div className="info-notice"><Clock3 size={15} /><span>This work already has an active delivery request. Its durable result will appear below.</span></div> : null}
      {awaitingWorkRevision ? <div className="info-notice" role="status"><RefreshCw size={15} /><span>Delivery recorded work revision {requiredWorkRevision}. Waiting for current work details before another request.</span></div> : null}
      {error ? <ErrorNotice message={error} /> : null}
      <div className="delivery-form-footer"><div className="delivery-form-help"><p id={requestHintId}>{pending ? 'Recording the build request…' : requestHint}</p><p className="field-help">Requesting a build does not authorize a release or accept the customer outcome.</p></div><button type="submit" className="button primary" aria-describedby={requestHintId} disabled={pending || !valid}><Play size={14} />{pending ? 'Recording request…' : 'Request build & verification'}</button></div>
    </form>
  </section>;
}

function VerificationScope({ environment, expanded = false }: { environment: EnvironmentRegistration; expanded?: boolean }) {
  return <details className="verification-scope" open={expanded || undefined}><summary><ShieldCheck size={14} /><span>Protected verification scope</span><ChevronRight size={13} /></summary><div><p>Automated checks cover served static files, these declared text requirements, and local navigation. They do not establish every prose requirement or business outcome.</p><ul>{environment.requiredText.map((text, index) => <li key={`${index}:${text}`}>Required text: <span>{text}</span></li>)}<li>Local navigation: <code>{environment.navigationPath}</code></li></ul><div className="verification-versions">{environment.requirementVersions.map((version) => <code key={version}>{version}</code>)}</div><p className="verification-policy">Policy {environment.policyVersion} · plan v{environment.planRevision}<br />Profile <code title={environment.verificationProfileDigest}>{environment.verificationProfileDigest.slice(0, 24)}…</code></p></div></details>;
}

export function deliveryStatus(job: DeliveryJob) {
  const expired = pendingStatuses.has(job.status) && job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) < Date.now();
  const integration = isIntegrationOperation(job);
  const incomplete = job.status === 'succeeded' && (job.kind === 'build' ? !completeBuild(job) : integration ? !hasIntegrationReceipt(job) && job.reconciliation !== 'not-integrated' : !job.receipt && job.reconciliation !== 'not-promoted');
  const label = expired ? 'Lease expired' : job.status === 'succeeded' ? job.kind === 'build' ? completeBuild(job) ? 'Checks passed' : 'Result incomplete' : integration ? hasIntegrationReceipt(job) ? 'Integration confirmed' : job.reconciliation === 'not-integrated' ? 'Not integrated' : 'Result incomplete' : job.receipt?.status === 'confirmed' ? 'Promotion confirmed' : job.reconciliation === 'not-promoted' ? 'Not promoted' : 'Result incomplete' : job.status === 'dispatched' ? integration ? 'Integrating' : 'Promoting' : job.status === 'running' ? 'In progress' : job.status === 'uncertain' ? 'Needs reconciliation' : job.status.charAt(0).toUpperCase() + job.status.slice(1);
  return { expired, incomplete, label };
}
function JobStatus({ job }: { job: DeliveryJob }) {
  const { expired, incomplete, label } = deliveryStatus(job);
  return <span className={`delivery-status delivery-status-${expired || incomplete ? 'uncertain' : job.status}`}>{job.status === 'succeeded' && !expired && !incomplete ? <Check size={11} /> : job.status === 'blocked' ? <XCircle size={11} /> : pendingStatuses.has(job.status) ? <Clock3 size={11} /> : <Circle size={9} />}{label}</span>;
}

function BuildDetail({ job, data, delivery, actor, onIntegrate }: { job: DeliveryJob; data: EngagementData; delivery: DeliverySnapshot; actor: Actor; onIntegrate: () => void }) {
  const environment = delivery.environments.find((item) => item.id === job.environmentId);
  const source = sourceName(job.requirementsArtifactId, data);
  const integrationActive = delivery.jobs.some((operation) => operation.repositoryId === job.repositoryId && (pendingStatuses.has(operation.status) || operation.status === 'uncertain'));
  const work = data.workItems.find((item) => item.id === job.workItemId);
  const integrationCurrent = sameBusinessBinding(job.businessBinding, work?.businessBinding) && Boolean(work && currentConditions(work, data).length) && work?.status === 'verifying' && work.revision === job.resultWorkRevision && work.artifactVersionId === job.artifactVersionId && delivery.repositories.some((repository) => repository.id === job.repositoryId && repository.revision === job.repositoryRevision);
  return <article className="build-detail"><div className="build-detail-heading"><div><h3>{data.workItems.find((work) => work.id === job.workItemId)?.title ?? 'Delivery work'}</h3></div><JobStatus job={job} /></div>{!job.failureCode ? <p className="delivery-summary">{job.summary}</p> : null}
    {job.failureCode ? <div className="delivery-failure" role="status"><XCircle size={16} /><div><strong>{job.phase ? `${humanLabel(job.phase)} failed` : 'Delivery request blocked'}</strong><code>{job.failureCode}</code><p>{job.summary}</p></div></div> : null}
    <dl className="delivery-metadata"><div><dt>Repository</dt><dd>{delivery.repositories.find((item) => item.id === job.repositoryId)?.name ?? job.repositoryId} · v{job.repositoryRevision}</dd></div><div><dt>Environment</dt><dd>{environment?.name ?? job.environmentId} · v{job.environmentRevision}</dd></div><div><dt>Base commit</dt><dd><code>{job.baseCommit}</code></dd></div><div><dt>Candidate commit</dt><dd><code>{job.candidateCommit}</code></dd></div><div><dt>Requirements</dt><dd>{source.title}{source.artifact ? ` · revision ${source.artifact.sourceRevision}` : ''}<code title={job.requirementsDigest}>{job.requirementsDigest}</code></dd></div><div><dt>Requested</dt><dd>{dateTime(job.createdAt)}</dd></div></dl>
    <RetainedPrerequisite binding={job.prerequisiteBinding} data={data} /><BusinessConditions binding={job.businessBinding} data={data} /><div className="delivery-stage-list"><Stage title="Exact source snapshot" complete={Boolean(job.candidate)} description={job.candidate ? `${job.candidate.files.length} source files captured` : 'No completed source snapshot recorded.'} />
      <Stage title="Offline build" complete={Boolean(job.output)} description={job.output ? `Exit ${job.output.record.exitCode} · ${job.output.record.files.length} built files` : 'No successful build record yet.'} />
      <Stage title="Independent protected checks" complete={Boolean(job.verification)} description={job.verification ? `${job.verification.checks.length} protected checks passed` : 'No passing independent verification recorded.'} />
    </div>
    {job.verification ? <div className="verified-checks"><h4>Protected delivery evidence</h4>{job.verification.checks.map((check) => <div key={check.requirementVersion}><CheckCircle2 size={13} /><span>{check.requirementVersion}</span><strong>{check.result}</strong></div>)}<p>These checks do not satisfy business conditions. Independent human observations and customer acceptance are still required.</p><p>Verifier: {data.members.find((member) => member.id === job.verification?.verifier.id)?.name ?? job.verification.verifier.id}</p><code title={job.verification.profileDigest}>Profile {job.verification.profileDigest.slice(0, 24)}…</code></div> : null}
    {job.output ? <details className="build-log"><summary><Terminal size={14} />Build log</summary><pre>{job.output.log || 'The build recorded no console output.'}</pre></details> : null}
    {job.candidate || job.output ? <details className="delivery-digests"><summary>Immutable record digests</summary>{job.candidate ? <p>Source <code>{job.candidate.sourceDigest}</code></p> : null}{job.output ? <p>Build output <code>{job.output.record.artifactDigest}</code></p> : null}{job.verification ? <p>Verification log <code>{job.verification.logDigest}</code></p> : null}</details> : null}
    {job.engineeringCandidate ? <div className="engineering-build-note"><p className="field-help">Source prepared by the deterministic engineering fixture. No model call produced this candidate.</p>{job.engineeringCandidate.checkpointDigest ? <details className="delivery-digests"><summary>Source checkpoint</summary><p><code>{job.engineeringCandidate.checkpointDigest}</code></p></details> : null}{hasIntegrationReceipt(job) ? <IntegrationReceipt job={job} /> : completeBuild(job) ? <><p className="field-help">The build passed its protected checks. Advancing the registered development branch requires a separate human decision.</p><button type="button" className="button secondary full-width" disabled={actor.kind !== 'human' || !integrationCurrent || integrationActive} onClick={onIntegrate}><GitBranch size={14} />Integrate verified candidate</button>{integrationActive ? <p className="field-help">A repository operation is active or uncertain. Its result must be recorded before another integration.</p> : !integrationCurrent ? <p className="field-help">The work or repository changed after this build. Review the current records before integration.</p> : null}</> : null}</div> : null}
    {completeBuild(job) && (!job.engineeringCandidate || hasIntegrationReceipt(job)) ? <Link to="/" search={{ engagement: job.scope.engagementId, channel: '', view: 'releases' }} className="button secondary full-width release-next-step">Review release authority<ArrowRight size={14} /></Link> : null}
  </article>;
}

function Stage({ title, complete, description }: { title: string; complete: boolean; description: string }) {
  return <div className={`delivery-stage ${complete ? 'complete' : ''}`}><span>{complete ? <Check size={13} /> : <Circle size={11} />}</span><div><strong>{title}</strong><p>{description}</p></div></div>;
}

function IntegrationAuthorizationDialog({ job, data, delivery, onClose, onAuthorized }: { job: DeliveryJob; data: EngagementData; delivery: DeliverySnapshot; onClose: () => void; onAuthorized: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const work = data.workItems.find((item) => item.id === job.workItemId);
  const repository = delivery.repositories.find((item) => item.id === job.repositoryId);
  const environment = delivery.environments.find((item) => item.id === job.environmentId);
  const latest = delivery.jobs.find((item) => item.id === job.id);
  const active = delivery.jobs.some((item) => item.repositoryId === job.repositoryId && (pendingStatuses.has(item.status) || item.status === 'uncertain'));
  const current = sameBusinessBinding(job.businessBinding, work?.businessBinding) && Boolean(work && currentConditions(work, data).length) && completeBuild(job) && job.engineeringCandidate && work?.status === 'verifying' && work.revision === job.resultWorkRevision && work.artifactVersionId === job.artifactVersionId && repository?.revision === job.repositoryRevision && latest?.revision === job.revision && !latest.integrationReceipt && !active && environment?.revision === job.environmentRevision && environment.verificationProfileDigest === job.verification?.profileDigest;
  async function submit(event: FormEvent) {
    event.preventDefault(); if (!current || !work || !confirmed || !reason.trim()) return;
    setPending(true); setError('');
    try { await api(`/api/delivery/jobs/${encodeURIComponent(job.id)}/authorize-integration`, { method: 'POST', body: { expectedWorkRevision: work.revision, reason: reason.trim() } }); await onAuthorized(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <Modal title="Integrate this verified candidate" description="This decision authorizes the registered development branch to advance from the exact base commit to the reviewed candidate." onClose={onClose}><form className="stack-form release-authorization-form" onSubmit={(event) => { void submit(event); }}>
    <dl className="delivery-metadata authorization-bindings"><div><dt>Engineering work</dt><dd>{work?.title ?? 'Unavailable'} · revision {job.resultWorkRevision}</dd></div><div><dt>Repository</dt><dd>{repository?.name ?? job.repositoryId} · binding v{job.repositoryRevision}</dd></div><div><dt>Base commit</dt><dd><code>{job.baseCommit}</code></dd></div><div><dt>Candidate commit</dt><dd><code>{job.candidateCommit}</code></dd></div><div><dt>Checkpoint</dt><dd><code>{job.engineeringCandidate?.checkpointDigest}</code></dd></div><div><dt>Source digest</dt><dd><code>{job.candidate?.sourceDigest}</code></dd></div><div><dt>Build output</dt><dd><code>{job.output?.record.artifactDigest}</code></dd></div><div><dt>Evidence</dt><dd><code>{job.verification?.id}</code><code>{job.verification?.profileDigest}</code></dd></div><div><dt>Requirements</dt><dd>{sourceName(job.requirementsArtifactId, data).title}<code>{job.requirementsDigest}</code></dd></div></dl>
    <RetainedPrerequisite binding={job.prerequisiteBinding} data={data} /><BusinessConditions binding={job.businessBinding} data={data} />{environment ? <VerificationScope environment={environment} expanded /> : null}
    <p className="field-help">The source was prepared by a deterministic fixture. Integration does not authorize staging or record customer acceptance. Its 30-second runtime allowance is charged at dispatch; no additional attempt is consumed.</p>
    <label>Reason for development integration<textarea required maxLength={20_000} rows={3} value={reason} disabled={pending} onChange={(event) => setReason(event.target.value)} placeholder="Record why this exact verified source may advance the development branch." /></label>
    <label className="release-confirmation"><input type="checkbox" checked={confirmed} disabled={pending} onChange={(event) => setConfirmed(event.target.checked)} /><span>I authorize this exact base-to-candidate change to the registered development branch and have reviewed its protected evidence.</span></label>
    {!current ? <ErrorNotice message="The work, repository, verified build, or pending operations changed. Close this dialog and review the current records." /> : null}{error ? <ErrorNotice message={error} /> : null}
    <div className="form-actions"><button type="button" className="button secondary" disabled={pending} onClick={onClose}>Cancel</button><button type="submit" className="button primary" disabled={pending || !confirmed || !reason.trim() || !current}><GitBranch size={14} />{pending ? 'Recording authorization…' : 'Authorize development integration'}</button></div>
  </form></Modal>;
}

export function IntegrationReceipt({ job }: { job: DeliveryJob }) {
  if (!hasIntegrationReceipt(job)) return null;
  return <div className="release-receipt"><CheckCircle2 size={16} /><div><strong>Development integration confirmed</strong><p>The registered branch advanced to the exact verified candidate at {dateTime(job.integrationReceipt!.observedAt)}.</p><code>{job.integrationReceipt!.candidateCommit}</code><p>Staging release and customer acceptance remain separate decisions.</p></div></div>;
}

function IntegrationOperation({ job, data, delivery, actor, refresh, onNotice }: { job: DeliveryJob; data: EngagementData; delivery: DeliverySnapshot; actor: Actor; refresh: () => Promise<void>; onNotice: (message: string) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const reconciling = delivery.jobs.some((item) => item.sourceIntegrationJobId === job.id && (pendingStatuses.has(item.status) || item.status === 'uncertain'));
  async function reconcile() {
    setPending(true); setError('');
    try { await api(`/api/delivery/jobs/${encodeURIComponent(job.id)}/reconcile-integration`, { method: 'POST', body: { expectedRevision: job.revision } }); await refresh(); onNotice('Development integration reconciliation requested for the original Git operation.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <article className="release-operation"><div className="release-operation-heading"><div><span className="eyebrow">{job.sourceIntegrationJobId ? 'INTEGRATION RECONCILIATION' : 'DEVELOPMENT INTEGRATION'}</span><h3>{delivery.repositories.find((item) => item.id === job.repositoryId)?.name ?? job.repositoryId}</h3><span>{data.workItems.find((work) => work.id === job.workItemId)?.title ?? 'Engineering work'}</span></div><JobStatus job={job} /></div><p className="delivery-summary">{job.summary}</p><dl className="delivery-metadata"><div><dt>Base commit</dt><dd><code>{job.baseCommit}</code></dd></div><div><dt>Candidate commit</dt><dd><code>{job.candidateCommit}</code></dd></div><div><dt>Repository binding</dt><dd>Revision {job.repositoryRevision}</dd></div></dl>
    {job.integrationAuthorization ? <p className="release-author"><ShieldCheck size={13} />Authorized by {data.members.find((member) => member.id === job.integrationAuthorization?.actor.id)?.name ?? 'a human member'} · policy {job.integrationAuthorization.policyVersion}</p> : null}
    <IntegrationReceipt job={job} />
    {job.failureCode ? <div className="delivery-failure"><XCircle size={15} /><div><strong>Development integration needs attention</strong><code>{job.failureCode}</code><p>{job.summary}</p></div></div> : null}
    {job.kind === 'integrate' && job.status === 'uncertain' ? <div className="reconciliation-action"><p>The branch may already have advanced. Reconciliation inspects the original operation and does not repeat integration.</p><button type="button" className="button secondary small" disabled={pending || reconciling || actor.kind !== 'human'} onClick={() => { void reconcile(); }}><RefreshCw size={13} />{pending ? 'Recording…' : reconciling ? 'Reconciliation active' : 'Reconcile development integration'}</button></div> : null}
    {job.reconciliation === 'not-integrated' ? <p className="field-help">The original operation did not advance the branch. Another integration requires a new human decision.</p> : null}
    {error ? <ErrorNotice message={error} /> : null}
  </article>;
}

export function ReleasesView({ data, actor, onNotice }: DeliveryViewProps) {
  const delivery = useDelivery(data.engagement.id);
  const refresh = useDeliveryRefresh(data.engagement.id);
  const [authorizing, setAuthorizing] = useState<DeliveryJob | null>(null);
  const currentId = useId();
  const candidatesId = useId();
  const currentSection = useRef<HTMLElement>(null);
  const candidatesSection = useRef<HTMLElement>(null);
  const builds = (delivery.data?.jobs ?? []).filter(completeBuild).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const releases = (delivery.data?.jobs ?? []).filter((job) => job.kind === 'release' || (job.kind === 'reconcile' && !job.sourceIntegrationJobId)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const activeOperations = releases.filter((job) => pendingStatuses.has(job.status) || job.status === 'uncertain' || delivery.data?.activeReleases.some((active) => active.environmentId === job.environmentId && (active.jobId === job.id || active.releaseId === job.operationId)));
  const earlierOperations = releases.filter((job) => !activeOperations.includes(job));
  return <div className="delivery-view"><div className="surface-header"><div className="surface-title"><Rocket size={17} /><h2>Releases</h2><span className="surface-description">Staging status and release decisions</span></div><button className="icon-button" aria-label="Refresh releases" onClick={() => { void refresh(); }}><RefreshCw size={15} /></button></div>
    {delivery.isPending ? <Loading text="Loading release records…" /> : delivery.error ? <div className="delivery-content"><ErrorNotice message={errorMessage(delivery.error)} retry={() => { void delivery.refetch(); }} /></div> : delivery.data ? <div className="delivery-content">
      <div className="release-intro"><span className="release-intro-icon"><ShieldCheck size={27} strokeWidth={1.5} /></span><div><h2>Staging releases</h2><p>Review the exact build before authorizing a staging change. Customer acceptance is a separate decision.</p></div></div>
      <nav className="releases-section-nav" aria-label="Release sections"><button type="button" aria-controls={currentId} onClick={() => focusDeliverySection(currentSection.current)}>Current releases<span>{activeOperations.length}</span></button><button type="button" aria-controls={candidatesId} onClick={() => focusDeliverySection(candidatesSection.current)}>Verified candidates<span>{builds.length}</span></button></nav>
      <section id={currentId} ref={currentSection} className="delivery-section releases-section" tabIndex={-1} aria-labelledby={`${currentId}-title`}><div className="delivery-section-heading"><h3 id={`${currentId}-title`}>Current releases</h3><span>{releases.length} recorded</span></div>{activeOperations.length ? <div className="release-operations">{activeOperations.map((job) => <ReleaseOperation key={job.id} job={job} data={data} delivery={delivery.data!} actor={actor} refresh={refresh} onNotice={onNotice} />)}</div> : <p className="section-empty">No active or unfinished staging releases. Review a verified candidate below to authorize the next release.</p>}{earlierOperations.length ? <details className="delivery-history-disclosure"><summary>Earlier release operations ({earlierOperations.length})</summary><div className="release-operations">{earlierOperations.map((job) => <ReleaseOperation key={job.id} job={job} data={data} delivery={delivery.data!} actor={actor} refresh={refresh} onNotice={onNotice} />)}</div></details> : null}</section>
      <section id={candidatesId} ref={candidatesSection} className="delivery-section releases-section" tabIndex={-1} aria-labelledby={`${candidatesId}-title`}><div className="delivery-section-heading"><h3 id={`${candidatesId}-title`}>Verified candidates</h3><span>{builds.length} with passing protected checks</span></div>
        {builds.length ? <div className="release-candidates">{builds.map((build) => {
          const work = data.workItems.find((item) => item.id === build.workItemId);
          const environment = delivery.data?.environments.find((item) => item.id === build.environmentId);
          const hasRelease = releases.some((job) => job.sourceBuildJobId === build.id && (pendingStatuses.has(job.status) || job.status === 'succeeded' || job.status === 'uncertain'));
          const stale = !sameBusinessBinding(build.businessBinding, work?.businessBinding) || !work || !currentConditions(work, data).length || work.revision !== build.resultWorkRevision || !environment || environment.revision !== build.environmentRevision || environment.verificationProfileDigest !== build.verification?.profileDigest;
          const needsIntegration = Boolean(build.engineeringCandidate && !hasIntegrationReceipt(build));
          return <article className="release-candidate" key={build.id}><div className="release-candidate-top"><span><GitCommitHorizontal size={14} /><code>{build.candidateCommit.slice(0, 12)}</code></span><JobStatus job={build} /></div><h3>{work?.title ?? 'Delivery work'}</h3><p>{environment?.name ?? build.environmentId} · target v{build.environmentRevision}</p><details className="delivery-condition-summary"><summary>Review business acceptance conditions</summary><BusinessConditions binding={build.businessBinding} data={data} /></details><div className="release-candidate-evidence"><FileCheck2 size={13} />{build.verification?.checks.length} protected checks · {build.output?.record.files.length} built files</div>{needsIntegration ? <p className="field-help">This engineering candidate needs confirmed development integration in Code before staging can be authorized.</p> : hasRelease ? <p className="field-help">A release operation is already recorded for this build. Its result appears in current releases or earlier operations above.</p> : stale ? <p className="field-help">The work or environment changed after verification. Request a fresh build before release.</p> : <p className="field-help">Customer acceptance remains a separate decision.</p>}<button className="button secondary full-width" disabled={actor.kind !== 'human' || stale || hasRelease || needsIntegration} onClick={() => setAuthorizing(build)}><ShieldCheck size={14} />Review & authorize</button>{needsIntegration ? <Link className="text-button release-next-step" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }}>Review development integration<ArrowRight size={13} /></Link> : null}</article>;
        })}</div> : <div className="delivery-quiet"><ShieldCheck size={22} /><div><strong>No verified build is ready for release.</strong><p>Request a candidate build in Code. A successful build and its protected checks appear here together.</p><Link to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }} className="text-button">Open Code<ArrowRight size={13} /></Link></div></div>}
      </section>
      {authorizing ? <ReleaseAuthorizationDialog job={authorizing} data={data} delivery={delivery.data} onClose={() => setAuthorizing(null)} onAuthorized={async () => { await refresh(); setAuthorizing(null); onNotice('Release authorization recorded for this exact build and environment.'); }} /> : null}
    </div> : null}
  </div>;
}

function ReleaseAuthorizationDialog({ job, data, delivery, onClose, onAuthorized }: { job: DeliveryJob; data: EngagementData; delivery: DeliverySnapshot; onClose: () => void; onAuthorized: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [expectedPreviousReleaseId] = useState(() => delivery.activeReleases.find((item) => item.environmentId === job.environmentId)?.releaseId ?? null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const environment = delivery.environments.find((item) => item.id === job.environmentId);
  const previous = delivery.activeReleases.find((item) => item.environmentId === job.environmentId);
  const work = data.workItems.find((item) => item.id === job.workItemId);
  const requirements = sourceName(job.requirementsArtifactId, data);
  const currentBuild = delivery.jobs.find((item) => item.id === job.id);
  const current = sameBusinessBinding(job.businessBinding, work?.businessBinding) && Boolean(work && currentConditions(work, data).length) && currentBuild && completeBuild(currentBuild) && (!currentBuild.engineeringCandidate || hasIntegrationReceipt(currentBuild)) && environment && work && work.revision === job.resultWorkRevision && environment.revision === job.environmentRevision && environment.verificationProfileDigest === job.verification?.profileDigest && (previous?.releaseId ?? null) === expectedPreviousReleaseId;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmed || !current || !environment || !work || !reason.trim()) return;
    setPending(true); setError('');
    try { await api(`/api/delivery/jobs/${job.id}/authorize-release`, { method: 'POST', body: {
      expectedWorkRevision: work.revision, environmentId: environment.id, expectedEnvironmentRevision: environment.revision,
      expectedPreviousReleaseId, reason: reason.trim(),
    } }); await onAuthorized(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <Modal title="Authorize this staging release" description="This decision authorizes a real promotion to the registered staging environment." onClose={onClose}><form className="stack-form release-authorization-form" onSubmit={(event) => { void submit(event); }}>
    <dl className="delivery-metadata authorization-bindings"><div><dt>Delivery work</dt><dd>{work?.title ?? 'Unavailable'} · revision {job.resultWorkRevision ?? job.workRevision}</dd></div><div><dt>Candidate commit</dt><dd><code>{job.candidateCommit}</code></dd></div><div><dt>Build output</dt><dd><code>{job.output?.record.artifactDigest}</code></dd></div><div><dt>Requirements</dt><dd>{requirements.title}{requirements.artifact ? ` · v${requirements.artifact.sourceRevision}` : ''}<code>{job.requirementsDigest}</code></dd></div><div><dt>Staging target</dt><dd>{environment?.name ?? job.environmentId} · revision {job.environmentRevision}</dd></div><div><dt>Current release</dt><dd>{expectedPreviousReleaseId ? <code>{expectedPreviousReleaseId}</code> : 'No previous release'}</dd></div></dl>
    <RetainedPrerequisite binding={job.prerequisiteBinding} data={data} /><BusinessConditions binding={job.businessBinding} data={data} />{environment ? <VerificationScope environment={environment} expanded /> : null}
    <label>Reason for release<textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} required maxLength={20_000} placeholder="Record why this candidate is authorized for staging." disabled={pending} /></label>
    <label className="release-confirmation"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={pending} /><span>I authorize this exact build to replace the recorded staging release. I have reviewed the protected verification scope.</span></label>
    {!current ? <ErrorNotice message="The work or target changed while this decision was open. Close this dialog and review the current records." /> : null}{error ? <ErrorNotice message={error} /> : null}
    <div className="form-actions"><button type="button" className="button secondary" disabled={pending} onClick={onClose}>Cancel</button><button type="submit" className="button primary" disabled={pending || !confirmed || !reason.trim() || !current}><Rocket size={14} />{pending ? 'Recording authorization…' : 'Authorize staging release'}</button></div>
  </form></Modal>;
}

function ReleaseOperation({ job, data, delivery, actor, refresh, onNotice }: { job: DeliveryJob; data: EngagementData; delivery: DeliverySnapshot; actor: Actor; refresh: () => Promise<void>; onNotice: (message: string) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ url: string; expiresAt: string } | null>(null);
  const environment = delivery.environments.find((item) => item.id === job.environmentId);
  const active = delivery.activeReleases.some((item) => item.environmentId === job.environmentId && (item.jobId === job.id || item.releaseId === job.operationId));
  const confirmed = job.status === 'succeeded' && job.receipt?.status === 'confirmed';
  async function requestPreview() {
    setPending(true); setError('');
    try {
      const link = await api<{ url: string; expiresAt: string }>(`/api/delivery/jobs/${job.kind === 'reconcile' ? job.sourceReleaseJobId : job.id}/preview`, { method: 'POST', body: {} });
      const url = new URL(link.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin === location.origin || url.hostname === location.hostname) throw new Error('The staging server must use a separate host from the workspace.');
      setPreview(link);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  async function reconcile() {
    setPending(true); setError('');
    try { await api(`/api/delivery/jobs/${job.id}/reconcile`, { method: 'POST', body: { expectedRevision: job.revision } }); await refresh(); onNotice('Reconciliation requested. The supervisor will inspect the existing operation before any further action.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <article className="release-operation"><div className="release-operation-heading"><div><span className="eyebrow">{job.kind === 'reconcile' ? 'RECONCILIATION' : 'STAGING RELEASE'}{active && confirmed ? ' · ACTIVE' : ''}</span><h3>{environment?.name ?? job.environmentId}</h3><span>{data.workItems.find((work) => work.id === job.workItemId)?.title ?? 'Delivery work'}</span></div><JobStatus job={job} /></div><p className="delivery-summary">{job.summary}</p>
    {confirmed && active && (job.kind === 'release' || job.sourceReleaseJobId) ? <div className="staging-preview-action release-access-action">{preview ? <><a className="button primary small" href={preview.url} target="_blank" rel="noopener noreferrer">Open staged result<ExternalLink size={13} /></a><span>Access link expires {dateTime(preview.expiresAt)}.</span><button className="icon-button" aria-label="Refresh staging access link" disabled={pending} onClick={() => { void requestPreview(); }}><RefreshCw size={14} /></button></> : <><button className="button secondary small" disabled={pending} onClick={() => { void requestPreview(); }}><ExternalLink size={13} />{pending ? 'Creating access link…' : 'Create staging access link'}</button><span>The preview opens in a new tab on its own host.</span></>}</div> : null}
    <div className="release-operation-facts"><span><GitCommitHorizontal size={13} /><code>{job.candidateCommit.slice(0, 12)}</code></span><span>Target v{job.environmentRevision}</span><span>{dateTime(job.updatedAt)}</span></div>
    {job.failureCode ? <div className="delivery-failure"><XCircle size={15} /><div><strong>Staging release needs attention</strong><code>{job.failureCode}</code><p>{job.phase ? humanLabel(job.phase) : 'Release operation'} · {job.summary}</p></div></div> : null}
    {job.authorization ? <p className="release-author"><ShieldCheck size={13} />Authorized by {data.members.find((member) => member.id === job.authorization?.actor.id)?.name ?? 'a human member'} · policy {job.authorization.policyVersion}</p> : null}
    {job.receipt ? <details className="release-receipt-disclosure"><summary><CheckCircle2 size={15} /><span>Promotion receipt confirmed</span></summary><div className="release-receipt"><div><p>Staged file integrity passed at {dateTime(job.receipt.observedAt)}.</p><code title={job.receipt.artifactDigest}>{job.receipt.artifactDigest}</code></div></div></details> : null}
    {job.status === 'uncertain' ? <div className="reconciliation-action"><p>The promotion may already have happened. Reconciliation inspects the recorded operation and target before another action is considered.</p><button className="button secondary small" disabled={pending || actor.kind !== 'human'} onClick={() => { void reconcile(); }}><RefreshCw size={13} />{pending ? 'Recording…' : 'Reconcile operation'}</button></div> : null}
    {confirmed && !active ? <p className="field-help">This release is preserved in history; it is not the active staging target.</p> : null}{error ? <ErrorNotice message={error} /> : null}
  </article>;
}

function humanLabel(value: string) { return value.replace(/[._-]/g, ' ').replace(/^./, (character) => character.toUpperCase()); }
