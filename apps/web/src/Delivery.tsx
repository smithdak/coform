import { PrerequisiteReview, prerequisiteCommand, requiresPrerequisiteReview, RetainedPrerequisite, usePrerequisiteReview } from './WorkPrerequisites';
import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronRight, Circle, Clock3, Code2, ExternalLink, FileCheck2, FileText, GitBranch, GitCommitHorizontal, LockKeyhole, Play, RefreshCw, Rocket, ShieldCheck, Terminal, XCircle } from 'lucide-react';
import type { Actor, EngineeringJob, WorkItem } from '@coform/contracts';
import type { DeliveryJob, EnvironmentRegistration, RepositoryRegistration } from '@coform/delivery';
import { api, ApiError, errorMessage, type EngagementData } from './api';
import { dateTime, EmptyState, ErrorNotice, Loading, Modal } from './components';
import { availableSources } from './Work';
import { bindingMatchesWork, BusinessConditions, currentConditions, sameBusinessBinding } from './Conditions';
import { readEngineeringCandidate, useEngineering } from './engineering-api';
import './engineering-workspace.css';
import './releases.css';
import { ResolutionGuide } from './ResolutionGuide';
import { IntegrationConflictDetails, IntegrationQueueEvidence } from './IntegrationReview';
import { RepositoryBaseReview } from './RepositoryBaseReview';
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

export function CodeView({ data, actor, onNotice, onSelectWork, sessionWorkId, initialJobId, showTitle = false }: DeliveryViewProps & { onSelectWork: (work: WorkItem) => void; sessionWorkId?: string; initialJobId?: string; showTitle?: boolean }) {
  const delivery = useDelivery(data.engagement.id);
  const refresh = useDeliveryRefresh(data.engagement.id);
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const destination = new URLSearchParams(hash.replace(/^#/, ''));
  const linkedBuildId = initialJobId ?? destination.get('build') ?? undefined;
  const linkedBuildSetup = Boolean(linkedBuildId && destination.get('setup') === '1');
  const buildDestination = linkedBuildId ? `${linkedBuildId}:${linkedBuildSetup}` : undefined;
  const openedBuildDestination = useRef<string | undefined>(undefined);
  const [page, setPage] = useState<'history' | 'request' | 'result' | 'integrations'>(linkedBuildId ? 'result' : 'history');
  const [buildWorkId, setBuildWorkId] = useState<string | undefined>(sessionWorkId);
  const [search, setSearch] = useState('');
  const [historyLimit, setHistoryLimit] = useState(8);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(linkedBuildId ?? null);
  const [integrating, setIntegrating] = useState<DeliveryJob | null>(null);
  const [focusedIntegrationId, setFocusedIntegrationId] = useState<string | null>(null);
  const integrationRegion = useRef<HTMLElement>(null);
  const resultId = useId();
  const historyId = useId();
  const resultRegion = useRef<HTMLDivElement>(null);
  const requestRegion = useRef<HTMLElement>(null);
  const historyList = useRef<HTMLDivElement>(null);
  const readSelectedBuild = () => focusDeliverySection(resultRegion.current);
  const recordBuildDestination = (id: string | null, setup = false) => {
    const next = new URLSearchParams(hash.replace(/^#/, ''));
    next.delete('build'); next.delete('setup');
    if (id) { next.set('build', id); if (setup) next.set('setup', '1'); next.delete('engineering'); }
    else openedBuildDestination.current = undefined;
    return navigate({ to: '/', search: { engagement: data.engagement.id, channel: '', view: 'code' }, hash: next.toString(), replace: true });
  };
  const backToHistory = () => {
    setPage('history');
    void recordBuildDestination(null).then(() => requestAnimationFrame(() => {
      const selectedButton = historyList.current?.querySelector<HTMLButtonElement>('[aria-current="true"]');
      if (selectedButton) { selectedButton.focus({ preventScroll: true }); selectedButton.scrollIntoView({ block: 'nearest' }); }
      else historyList.current?.focus({ preventScroll: true });
    }));
  };
  const initialWorkId = sessionWorkId ?? destination.get('engineering') ?? undefined;
  const [activity, setActivity] = useState<'build' | 'engineering'>(!sessionWorkId && initialWorkId && !linkedBuildId ? 'engineering' : 'build');
  useEffect(() => { if (!sessionWorkId && initialWorkId && !linkedBuildId) setActivity('engineering'); }, [initialWorkId, sessionWorkId, linkedBuildId]);
  const builds = (delivery.data?.jobs ?? []).filter((job) => job.kind === 'build' && (!sessionWorkId || job.workItemId === sessionWorkId)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const selected = builds.find((job) => job.id === selectedJobId);
  const requestIsOpen = page === 'request';
  const integrations = (delivery.data?.jobs ?? []).filter((job) => isIntegrationOperation(job) && (!sessionWorkId || job.workItemId === sessionWorkId || job.id === focusedIntegrationId)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  useEffect(() => {
    if (!buildDestination) { if (openedBuildDestination.current) setPage('history'); openedBuildDestination.current = undefined; return; }
    if (!delivery.data || openedBuildDestination.current === buildDestination) return;
    openedBuildDestination.current = buildDestination;
    const build = delivery.data.jobs.find(job => job.id === linkedBuildId && job.kind === 'build' && (!sessionWorkId || job.workItemId === sessionWorkId));
    setActivity('build');
    setSelectedJobId(linkedBuildId ?? null);
    const openSetup = linkedBuildSetup && build && data.workItems.some(work => work.id === build.workItemId);
    if (openSetup) {
      setBuildWorkId(build.workItemId);
      setPage('request');
    } else setPage('result');
    requestAnimationFrame(() => openSetup ? requestRegion.current?.querySelector<HTMLElement>('select:not(:disabled), input:not(:disabled)')?.focus({ preventScroll: true }) : readSelectedBuild());
  }, [buildDestination, linkedBuildId, linkedBuildSetup, delivery.data, sessionWorkId, data.workItems]);
  useEffect(() => {
    if (page === 'request') requestRegion.current?.querySelector<HTMLElement>('select:not(:disabled), input:not(:disabled)')?.focus({ preventScroll: true });
    else if (page === 'result') resultRegion.current?.focus({ preventScroll: true });
  }, [page, delivery.isPending]);
  const matchingBuilds = builds.filter(job => `${data.workItems.find(work => work.id === job.workItemId)?.title ?? ''} ${job.candidateCommit} ${deliveryStatus(job).label}`.toLowerCase().includes(search.trim().toLowerCase()));
  const openBuildRequest = (workId?: string) => { void recordBuildDestination(null); setBuildWorkId(sessionWorkId ?? workId); setActivity('build'); setPage('request'); };
  const openOperation = (job: DeliveryJob) => {
    if (isIntegrationOperation(job)) {
      void recordBuildDestination(null); setFocusedIntegrationId(job.id); setPage('integrations');
      requestAnimationFrame(() => {
        const target = Array.from(integrationRegion.current?.querySelectorAll<HTMLDetailsElement>('details[data-operation-id]') ?? []).find(element => element.dataset['operationId'] === job.id);
        if (target) { target.open = true; focusDeliverySection(target.querySelector('summary')); }
      });
    } else if (job.kind === 'build') {
      setSelectedJobId(job.id); setPage('result'); void recordBuildDestination(job.id); requestAnimationFrame(readSelectedBuild);
    } else void navigate({ to: '/', search: { engagement: data.engagement.id, channel: '', view: 'releases' }, hash: `release=${encodeURIComponent(job.id)}` });
  };
  return <div className="delivery-view engineering-workspace">
    {!sessionWorkId ? <div className="surface-header">{showTitle ? <div className="surface-title"><h2 tabIndex={-1}>Builds & verification</h2></div> : <p className="surface-summary">Prepare a candidate, check its build, then review the next decision.</p>}<button className="icon-button" aria-label="Refresh delivery records" onClick={() => { void refresh(); }}><RefreshCw size={15} /></button></div> : null}
    {!sessionWorkId ? <div className="code-activities" role="group" aria-label="Code activities"><button type="button" aria-pressed={activity === 'build'} onClick={() => setActivity('build')}><ShieldCheck size={14} />Build & verification</button><button type="button" aria-pressed={activity === 'engineering'} onClick={() => { void recordBuildDestination(null); setActivity('engineering'); }}><Code2 size={14} />Engineering fixture</button></div> : null}
    {activity === 'engineering' ? <Suspense fallback={<Loading text="Opening engineering…" />}><EngineeringPanel key={`${data.engagement.id}:${initialWorkId ?? ''}`} data={data} actor={actor} onNotice={onNotice} onSelectWork={onSelectWork} initialWorkId={initialWorkId} onRequestBuild={openBuildRequest} /></Suspense> : delivery.isPending ? <Loading text="Loading repository connections…" /> : delivery.error ? <div className="delivery-content"><ErrorNotice message={errorMessage(delivery.error)} retry={() => { void delivery.refetch(); }} /></div> : delivery.data ? <div className="delivery-content">
      <section hidden={!requestIsOpen} className="engineering-page" ref={requestRegion}>
        <button type="button" className="text-button delivery-result-back" onClick={backToHistory}><ArrowLeft size={14} />Back to history</button>
        {delivery.data.repositories.length && delivery.data.environments.length ? <BuildRequest {...(sessionWorkId ? { sessionWorkId } : {})} initialWorkId={buildWorkId} isOpen={requestIsOpen} data={data} actor={actor} delivery={delivery.data} onSelectWork={onSelectWork} onOpenOperation={openOperation} onProblem={() => setPage('request')} onCreated={async job => { setSelectedJobId(job.id); await refresh(); setPage('result'); await recordBuildDestination(job.id); requestAnimationFrame(readSelectedBuild); onNotice('Build request recorded. Verification results will appear when the supervisor completes the work.'); }} /> : <ResolutionGuide label="Build setup next step" title="Build setup needs an operator" description="A build needs both a registered source repository and a staging environment. This form cannot register them." footer="Ask the installation operator to add the missing configuration, then check again here."><ul className="resolution-checklist"><li>{delivery.data.repositories.length ? 'Repository registered' : 'Needed: a scoped source repository'}</li><li>{delivery.data.environments.length ? 'Staging environment registered' : 'Needed: a staging environment with protected checks'}</li></ul><div className="resolution-actions"><button type="button" className="button secondary" onClick={() => { void delivery.refetch(); }}><RefreshCw size={14} />Check configuration again</button></div></ResolutionGuide>}
      </section>
      <section hidden={page !== 'history'} className="engineering-page">
        <div className="engineering-overview-heading"><div><h3>Build history</h3><p>Open a task to read its build result and next step.</p></div><button type="button" className="button primary" onClick={() => openBuildRequest()}><Play size={14} />Request a build</button></div>
        <div className="engineering-history-toolbar"><label><span className="sr-only">Search builds</span><input type="search" aria-label="Search builds" placeholder="Find a task or commit…" value={search} onChange={event => { setSearch(event.target.value); setHistoryLimit(8); }} /></label><span>{matchingBuilds.length} {matchingBuilds.length === 1 ? 'build' : 'builds'}</span>{integrations.length ? <button type="button" className="text-button" onClick={() => setPage('integrations')}>Development integration ({integrations.length})<ArrowRight size={14} /></button> : null}</div>
        <div id={historyId} ref={historyList} className="engineering-history" role="group" aria-label="Build requests" tabIndex={-1}>{matchingBuilds.slice(0, historyLimit).map(job => <button type="button" key={job.id} className="build-history-item engineering-history-row" onClick={() => { setSelectedJobId(job.id); setPage('result'); void recordBuildDestination(job.id); requestAnimationFrame(readSelectedBuild); }} aria-current={selected?.id === job.id ? 'true' : undefined}><div className="engineering-history-main"><strong>{data.workItems.find(work => work.id === job.workItemId)?.title ?? 'Delivery task'}</strong><span>{dateTime(job.createdAt)} · <code>{job.candidateCommit.slice(0, 12)}</code></span></div><JobStatus job={job} /><ArrowRight size={15} aria-hidden="true" /></button>)}</div>
        {!matchingBuilds.length ? <div className="delivery-quiet"><GitCommitHorizontal size={20} /><div><strong>{search ? 'No builds match this search.' : 'No builds have been requested.'}</strong><p>{search ? 'Try the task name or candidate commit.' : 'Request a build when a source candidate and accepted requirements are ready.'}</p>{search ? <button type="button" className="text-button" onClick={() => setSearch('')}>Clear search</button> : null}</div></div> : null}
        {matchingBuilds.length > historyLimit ? <button type="button" className="button secondary engineering-show-more" onClick={() => setHistoryLimit(limit => limit + 8)}>Show more builds ({matchingBuilds.length - historyLimit} remaining)</button> : null}
      </section>
      {page === 'result' ? <div id={resultId} ref={resultRegion} className="delivery-result-region engineering-page" role="region" aria-label="Selected build result" tabIndex={-1}><button type="button" className="text-button delivery-result-back" aria-controls={historyId} onClick={backToHistory}><ArrowLeft size={14} />Back to history</button>{selected ? <BuildDetail job={selected} data={data} delivery={delivery.data} actor={actor} onIntegrate={() => setIntegrating(selected)} onRequestBuild={() => openBuildRequest(selected.workItemId)} onOpenOperation={openOperation} onSelectWork={onSelectWork} /> : <p className="info-notice">This build is no longer available. Return to history to choose a current record.</p>}</div> : null}
      {page === 'integrations' ? <section className="engineering-page" ref={integrationRegion}><button type="button" className="text-button delivery-result-back" onClick={backToHistory}><ArrowLeft size={14} />Back to history</button><div className="engineering-overview-heading"><div><h3>Development integration</h3><p>Review recorded branch changes. Uncertain operations need reconciliation before another integration.</p></div></div><div className="engineering-operations">{integrations.map(job => <details key={job.id} data-operation-id={job.id} className="engineering-operation-disclosure" open={job.id === focusedIntegrationId || job.status === 'uncertain' || undefined}><summary><span>{data.workItems.find(work => work.id === job.workItemId)?.title ?? 'Engineering task'}</span><JobStatus job={job} /></summary><IntegrationOperation insideDisclosure job={job} data={data} delivery={delivery.data!} actor={actor} refresh={refresh} onNotice={onNotice} onOpenOperation={openOperation} /></details>)}</div></section> : null}
    </div> : null}
    {integrating && delivery.data ? <IntegrationAuthorizationDialog job={integrating} data={data} delivery={delivery.data} onClose={() => setIntegrating(null)} onAuthorized={async () => { await refresh(); setIntegrating(null); onNotice('Human development integration authority recorded for the exact verified candidate.'); }} /> : null}
  </div>;
}

function focusDeliverySection(element: HTMLElement | null) {
  if (!element) return;
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: 'start' });
}

function BuildRequest({ data, actor, delivery, onCreated, onSelectWork, onProblem, onOpenOperation, isOpen, sessionWorkId, initialWorkId }: { initialWorkId?: string | undefined; sessionWorkId?: string; isOpen: boolean; data: EngagementData; actor: Actor; delivery: DeliverySnapshot; onCreated: (job: DeliveryJob) => Promise<void>; onSelectWork: (work: WorkItem) => void; onProblem: () => void; onOpenOperation: (job: DeliveryJob) => void }) {
  const requestHintId = useId();
  const form = useRef<HTMLFormElement>(null);
  const prerequisiteRegion = useRef<HTMLDivElement>(null);
  function focusField(name: string) { const target = form.current?.querySelector<HTMLElement>(`[name="${name}"]`); target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'center' }); }
  function reviewPrerequisites() { const target = prerequisiteRegion.current?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? prerequisiteRegion.current; target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'center' }); }

  const engineering = useEngineering(data.engagement.id);
  const client = useQueryClient();
  const [repositoryId, setRepositoryId] = useState(delivery.repositories[0]?.id ?? '');
  const [environmentId, setEnvironmentId] = useState(delivery.environments[0]?.id ?? '');
  const [workId, setWorkId] = useState(sessionWorkId ?? initialWorkId ?? '');
  useEffect(() => { if (initialWorkId) { setWorkId(initialWorkId); setEngineeringJobId(''); } }, [initialWorkId]);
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
  const activeRequest = work && delivery.jobs.find((job) => job.workItemId === work.id && (pendingStatuses.has(job.status) || job.status === 'uncertain'));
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
  const choose = (label: string, field: string) => <button type="button" className="button primary" disabled={pending} onClick={() => focusField(field)}>{label}<ArrowRight size={14} /></button>;
  const reviewTask = work ? <button type="button" className="button primary" disabled={pending} onClick={() => onSelectWork(work)}>Review task<ArrowRight size={14} /></button> : null;
  const engineeringActivity = work ? <Link className="button primary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }} hash={`engineering=${encodeURIComponent(work.id)}`}>Review engineering candidate<ArrowRight size={14} /></Link> : null;
  const guide = actor.kind !== 'human' ? { title: 'A human member needs to request this build', reason: 'This session cannot authorize a build request. A human member must review the exact source and target.', action: null }
    : !work ? { title: 'Choose the task to build', reason: 'The task supplies the accepted business conditions and records who is accountable for the result.', action: choose('Choose a task', 'build-work') }
    : activeRequest ? { title: activeRequest.status === 'uncertain' ? 'Confirm the existing operation first' : 'A delivery operation is already active', reason: 'This task already has an operation in progress or awaiting confirmation. Review that exact record before another request.', action: <button type="button" className="button primary" onClick={() => onOpenOperation(activeRequest)}>Open existing operation<ArrowRight size={14} /></button> }
    : awaitingWorkRevision ? { title: 'Loading the current task state', reason: 'A delivery result recorded a newer task revision. The form will update when the current record arrives.', action: null }
    : ['running', 'completed', 'cancelled', 'failed'].includes(work.status) ? { title: 'Review the current task state', reason: 'This task cannot start a build in its current status. Open its details to review the result and available next actions.', action: reviewTask }
    : !currentConditions(work, data).length ? { title: 'Select accepted business conditions', reason: 'The task needs accepted conditions so the result can be reviewed against a clear business outcome.', action: reviewTask }
    : isEngineering && (engineering.error || candidateQuery.error) ? { title: 'Reload the engineering candidate', reason: 'The current candidate receipt could not be confirmed. Reload the original records before using this source.', action: <button type="button" className="button primary" onClick={() => { void engineering.refetch(); if (candidateJob) void candidateQuery.refetch(); }}><RefreshCw size={14} />Reload candidate records</button> }
    : isEngineering && !candidateReceipt ? { title: candidateJobs.length ? 'Choose the confirmed source candidate' : 'Prepare a current engineering candidate', reason: candidateQuery.isFetching ? 'The selected candidate receipt is loading. Its exact repository, commits, and requirements must be confirmed.' : candidateJobs.length ? 'Select this task’s confirmed candidate. It supplies the exact repository, commits, and accepted requirements.' : 'This task has no current confirmed candidate. Review its engineering result and recorded blocker before preparing another.', action: candidateQuery.isFetching ? null : candidateJobs.length ? choose('Choose engineering candidate', 'build-engineering-candidate') : engineeringActivity }
    : !repository ? { title: 'Review the registered repository', reason: isEngineering ? 'The selected candidate’s repository is no longer available in the current configuration. Review its engineering record.' : 'Choose the current repository registration for the source you intend to build.', action: isEngineering ? engineeringActivity : choose('Choose repository', 'build-repository') }
    : !environment ? { title: 'Choose the staging environment', reason: 'The target defines the protected checks and exact environment revision used by this build.', action: choose('Choose staging environment', 'build-environment') }
    : !source ? { title: isEngineering ? 'Review the candidate’s accepted source' : sources.length ? 'Choose accepted requirements' : 'Accept a requirements version first', reason: isEngineering ? 'The candidate’s pinned requirements version is unavailable. Review its original engineering record before continuing.' : sources.length ? 'Select an immutable accepted document or deliverable to pin as this build’s source context.' : 'No accepted source is available. Review a shared document and accept a saved version before returning here.', action: isEngineering ? engineeringActivity : sources.length ? choose('Choose requirements', 'build-requirements') : <Link className="button primary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'documents' }}>Review documents<ArrowRight size={14} /></Link> }
    : !exactCommit.test(selectedBaseCommit) || !exactCommit.test(selectedCandidateCommit) ? { title: 'Enter the full source revision', reason: 'Both commits need their complete 40- or 64-character hashes so the build uses an exact source identity.', action: isEngineering ? engineeringActivity : choose(!exactCommit.test(selectedBaseCommit) ? 'Complete base commit' : 'Complete candidate commit', !exactCommit.test(selectedBaseCommit) ? 'build-base' : 'build-candidate') }
    : missingPlannedInput ? { title: 'Use an input from the accepted plan', reason: 'These requirements are not one of the planned task’s accepted inputs. Existing planned inputs cannot be changed in this form.', action: <>{isEngineering ? engineeringActivity : choose('Choose another accepted input', 'build-requirements')}{reviewTask}</> }
    : !prerequisiteReview.allowed ? { title: 'Review prerequisite outcomes', reason: 'Review the accepted dependency plan and exact prerequisite acceptances before requesting a build.', action: <button type="button" className="button primary" disabled={pending} onClick={reviewPrerequisites}>Review prerequisites<ArrowRight size={14} /></button> }
    : !valid ? { title: 'Review the current candidate configuration', reason: 'The repository revision no longer matches the selected engineering receipt. Review the current record before requesting execution.', action: engineeringActivity ?? reviewTask }
    : { title: 'Build setup is ready to review', reason: 'The required selections are present. Review the source and protected checks below, then explicitly request the build when ready.', action: null };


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
    <form ref={form} onSubmit={(event) => { void submit(event); }}><ResolutionGuide label="Build setup next step" title={pending ? 'Recording the build request' : guide.title} description={pending ? 'Keep this form open while the request is confirmed.' : guide.reason} tone={valid ? 'success' : activeRequest || awaitingWorkRevision ? 'neutral' : 'attention'}>{!pending && guide.action ? <div className="resolution-actions">{guide.action}</div> : null}</ResolutionGuide><div className="delivery-form-grid">
      <label>Delivery work<select name="build-work" value={workId} disabled={pending || Boolean(sessionWorkId)} onChange={(event) => { setWorkId(event.target.value); setEngineeringJobId(''); const next = data.workItems.find((item) => item.id === event.target.value); if (next) onSelectWork(next); }} required><option value="">Select a work item</option>{data.workItems.filter((item) => sessionWorkId ? item.id === sessionWorkId : !['running', 'completed', 'cancelled', 'failed'].includes(item.status)).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <label>Repository<select name="build-repository" value={selectedRepositoryId} disabled={pending || isEngineering} onChange={(event) => { const next = delivery.repositories.find((item) => item.id === event.target.value); setRepositoryId(event.target.value); setBaseCommit(next?.baseCommit ?? ''); setCandidateCommit(next?.candidateCommit ?? ''); }}><option value="" disabled>Select a repository</option>{delivery.repositories.map((item) => <option key={item.id} value={item.id}>{item.name} · binding v{item.revision}</option>)}</select></label>
      <label>Staging environment<select name="build-environment" value={environmentId} disabled={pending} onChange={(event) => setEnvironmentId(event.target.value)}><option value="" disabled>Select an environment</option>{delivery.environments.map((item) => <option key={item.id} value={item.id}>{item.name} · revision {item.revision}</option>)}</select></label>
      <label>Accepted requirements<select name="build-requirements" value={selectedRequirementsId} disabled={pending || isEngineering} onChange={(event) => setRequirementsId(event.target.value)} required><option value="">Select an accepted version</option>{sources.map((item) => <option key={item.artifact.id} value={item.artifact.id}>{item.title} · {item.artifact.workItemId ? 'deliverable' : 'document'} v{item.artifact.sourceRevision}{item.historical ? ' · earlier accepted' : ''}</option>)}</select></label>
      <label>Base commit<input name="build-base" className="commit-input" value={selectedBaseCommit} readOnly={isEngineering} onChange={(event) => setBaseCommit(event.target.value.toLowerCase())} required pattern="[a-f0-9]{40}([a-f0-9]{24})?" maxLength={64} placeholder="Full commit SHA" spellCheck={false} autoComplete="off" disabled={pending} /><span className="field-help">The exact revision to compare against.</span></label>
      <label>Candidate commit<input name="build-candidate" className="commit-input" value={selectedCandidateCommit} readOnly={isEngineering} onChange={(event) => setCandidateCommit(event.target.value.toLowerCase())} required pattern="[a-f0-9]{40}([a-f0-9]{24})?" maxLength={64} placeholder="Full commit SHA" spellCheck={false} autoComplete="off" disabled={pending} /><span className="field-help">The exact source revision to build and verify.</span></label>
    </div>
      {isEngineering ? <div className="engineering-build-source"><label>Confirmed engineering candidate<select name="build-engineering-candidate" value={engineeringJobId} disabled={pending || engineering.isPending} required onChange={(event) => setEngineeringJobId(event.target.value)}><option value="">Select this work's recorded candidate</option>{candidateJobs.map((job) => <option key={job.id} value={job.id}>{job.candidateCommit?.slice(0, 12)} · {dateTime(job.createdAt)}</option>)}</select></label><p className="field-help">The fixture candidate pins its original repository, commits, and accepted requirements. Selecting it does not integrate or release the source.</p>{candidateJob && candidateQuery.isPending ? <p role="status" className="field-help">Loading the authorized candidate receipt…</p> : null}{engineering.error || candidateQuery.error ? <ErrorNotice message={errorMessage(engineering.error ?? candidateQuery.error)} /> : null}{!engineering.isPending && !candidateJobs.length ? <p className="field-help">This work has no current confirmed candidate. <Link to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }} hash={`engineering=${encodeURIComponent(work!.id)}`}>Open engineering activity</Link> to inspect its checkpoint or blocker.</p> : null}</div> : null}
      {repository && environment ? <div className="binding-identifiers"><span><GitBranch size={12} />{repository.id} · v{repository.revision}</span><span><LockKeyhole size={12} />{environment.id} · v{environment.revision}</span></div> : null}
      {work ? <BusinessConditions binding={work.businessBinding} data={data} /> : null}{environment ? <VerificationScope environment={environment} /> : null}
      <div ref={prerequisiteRegion} role="region" aria-label="Build prerequisite review" tabIndex={-1}><PrerequisiteReview review={prerequisiteReview} work={isOpen ? work : undefined} data={data} disabled={pending || missingPlannedInput} /></div>
      {missingPlannedInput ? <p className="info-notice">Planned work must already include this accepted requirements version as an input. Select the needed version when creating work, before proposing its dependency plan. Existing work inputs cannot be changed here.</p> : null}
      {!sources.length ? <div className="info-notice"><FileText size={15} /><span>Accept a requirements document or complete reviewed work before requesting a build.</span></div> : null}
      {source ? <p className="delivery-source-note"><FileCheck2 size={13} /><span><strong>{source.title}</strong> stays pinned at revision {source.artifact.sourceRevision}. Its prose is context; only the declared protected checks establish automated verification.</span></p> : null}

      {awaitingWorkRevision ? <div className="info-notice" role="status"><RefreshCw size={15} /><span>Delivery recorded work revision {requiredWorkRevision}. Waiting for current work details before another request.</span></div> : null}
      {error ? <ErrorNotice message={error} /> : null}
      <div className="delivery-form-footer"><div className="delivery-form-help"><p id={requestHintId}>{pending ? 'Recording the build request…' : requestHint}</p><p className="field-help">Requesting a build does not authorize a release or accept the customer outcome.</p></div><button type="submit" className="button primary" aria-describedby={requestHintId} disabled={pending || !valid}><Play size={14} />{pending ? 'Recording request…' : 'Request build & verification'}</button></div>
    </form>
  </section>;
}

export function VerificationScope({ environment, expanded = false }: { environment: EnvironmentRegistration; expanded?: boolean }) {
  const browser = environment.browserProfile;
  return <details className="verification-scope" open={expanded || undefined}><summary><ShieldCheck size={14} /><span>Protected verification scope</span><ChevronRight size={13} /></summary><div>
    {browser ? <><p>Independent browser checks exercise these declared scenarios against the built application at desktop and mobile sizes, including automated accessibility, overflow, runtime errors, and contained network requests. A passing result records observed behavior for these scenarios. Human review is still required for other requirements and accessibility checks that automation cannot decide.</p><ul>{browser.scenarios.map(scenario => <li key={scenario.requirementVersion}><code>{scenario.requirementVersion}</code> · {scenario.viewport.width} × {scenario.viewport.height} · {scenario.steps.length} steps</li>)}</ul><p>Chromium · Playwright {browser.playwrightVersion} · axe-core {browser.axeVersion}</p></> : <><p>Automated checks cover served static files, these declared text requirements, and local navigation. They do not establish every prose requirement or business outcome.</p><ul>{environment.requiredText.map((text, index) => <li key={`${index}:${text}`}>Required text: <span>{text}</span></li>)}<li>Local navigation: <code>{environment.navigationPath}</code></li></ul></>}
    <div className="verification-versions">{environment.requirementVersions.map((version) => <code key={version}>{version}</code>)}</div><p className="verification-policy">Policy {environment.policyVersion} · plan v{environment.planRevision}<br />Profile {browser?.version ?? 'static-campaign-verifier@1'} · <code title={environment.verificationProfileDigest}>{environment.verificationProfileDigest.slice(0, 24)}…</code></p>
  </div></details>;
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

export function buildNextStep(job: DeliveryJob) {
  if (job.status === 'uncertain') return { action: 'wait' as const, title: 'Wait for the original operation', description: 'The result is uncertain. Its original operation must be reconciled before another effect is requested.' };
  if (pendingStatuses.has(job.status)) return { action: 'wait' as const, title: 'Build result pending', description: 'The supervisor will record the build and its protected checks here. No new request is needed.' };
  if (completeBuild(job)) return job.engineeringCandidate && !hasIntegrationReceipt(job)
    ? { action: 'integrate' as const, title: 'Review development integration', description: 'The protected checks passed. A human must review this exact candidate before the development branch advances.' }
    : { action: 'release' as const, title: 'Review staging authority', description: 'The build is verified. Review its exact target in Releases before authorizing staging; customer acceptance remains separate.' };
  if (job.status === 'blocked') return { action: 'review' as const, title: 'Review the build blocker', description: 'Read the recorded failure below, then review the task and source selection before requesting another build.' };
  return { action: 'inspect' as const, title: 'Review the recorded result', description: 'A complete matching build and verification record is required before integration or release.' };
}

export function engineeringSourceDescription(candidate: DeliveryJob['engineeringCandidate']) {
  if (candidate?.mode === 'fixture') return 'Source prepared by the deterministic engineering fixture. No model call produced this candidate.';
  if (candidate?.mode === 'provider') return 'The retained engineering receipt identifies a provider-backed run as the source of this candidate.';
  return 'Review the retained engineering receipt for the source of this candidate.';
}

function BuildDetail({ job, data, delivery, actor, onIntegrate, onRequestBuild, onOpenOperation, onSelectWork }: { job: DeliveryJob; data: EngagementData; delivery: DeliverySnapshot; actor: Actor; onIntegrate: () => void; onRequestBuild: () => void; onOpenOperation: (job: DeliveryJob) => void; onSelectWork: (work: WorkItem) => void }) {
  const environment = delivery.environments.find((item) => item.id === job.environmentId);
  const source = sourceName(job.requirementsArtifactId, data);
  const integrationActive = delivery.jobs.find((operation) => operation.kind === 'integrate' && operation.sourceBuildJobId === job.id && (pendingStatuses.has(operation.status) || operation.status === 'uncertain'));
  const work = data.workItems.find((item) => item.id === job.workItemId);
  const integrationCurrent = sameBusinessBinding(job.businessBinding, work?.businessBinding) && Boolean(work && currentConditions(work, data).length) && work?.status === 'verifying' && work.revision === job.resultWorkRevision && work.artifactVersionId === job.artifactVersionId && delivery.repositories.some((repository) => repository.id === job.repositoryId && repository.revision === job.repositoryRevision);
  const next = buildNextStep(job);
  return <article className="build-detail"><div className="build-detail-heading"><div><h3>{work?.title ?? 'Delivery task'}</h3><p className="field-help">{dateTime(job.createdAt)} · {environment?.name ?? job.environmentId}</p></div><JobStatus job={job} /></div>
    <ResolutionGuide label="Build next step" title={next.action === 'integrate' && integrationActive ? 'Review the existing repository operation' : next.action === 'integrate' && !integrationCurrent ? 'Review what changed after this build' : next.title} description={next.action === 'integrate' && integrationActive ? 'A repository operation is active or uncertain. Open its exact record to confirm what happened before another integration.' : next.action === 'integrate' && !integrationCurrent ? 'The task or repository no longer matches the verified build. Review the current setup before making a new integration decision.' : next.action === 'review' ? job.summary : next.description} tone={next.action === 'wait' ? 'neutral' : next.action === 'release' ? 'success' : 'attention'} footer={next.action === 'integrate' && actor.kind !== 'human' ? 'A human member must make the integration decision.' : next.action === 'review' ? 'Reviewing setup keeps this result intact. A new build requires a separate explicit request.' : undefined}>
      <div className="resolution-actions">{next.action === 'integrate' ? <>{integrationActive ? <button type="button" className="button primary" onClick={() => onOpenOperation(integrationActive)}>Open existing operation<ArrowRight size={14} /></button> : !integrationCurrent ? <button type="button" className="button primary" onClick={onRequestBuild}>Review build setup<ArrowRight size={14} /></button> : null}<button type="button" className={`button ${integrationActive || !integrationCurrent ? 'secondary' : 'primary'}`} disabled={actor.kind !== 'human' || !integrationCurrent || Boolean(integrationActive)} onClick={onIntegrate}><GitBranch size={14} />Integrate verified candidate</button></> : next.action === 'release' ? <Link to="/" search={{ engagement: job.scope.engagementId, channel: '', view: 'releases' }} hash={`candidate=${encodeURIComponent(job.id)}`} className="button primary">Review release authority<ArrowRight size={14} /></Link> : next.action === 'review' ? <><button type="button" className="button primary" onClick={onRequestBuild}>Review build setup<ArrowRight size={14} /></button>{work ? <button type="button" className="button secondary" onClick={() => onSelectWork(work)}>Review task</button> : null}</> : null}</div>
    </ResolutionGuide>{!job.failureCode ? <p className="delivery-summary">{job.summary}</p> : null}
    {job.failureCode ? <div className="delivery-failure" role="status"><XCircle size={16} /><div><strong>{job.phase ? `${humanLabel(job.phase)} failed` : 'Delivery request blocked'}</strong><code>{job.failureCode}</code><p>{job.summary}</p></div></div> : null}
    <div className="delivery-stage-list"><Stage title="Exact source snapshot" complete={Boolean(job.candidate)} description={job.candidate ? `${job.candidate.files.length} source files captured` : 'No completed source snapshot recorded.'} />
      <Stage title="Offline build" complete={Boolean(job.output)} description={job.output ? `Exit ${job.output.record.exitCode} · ${job.output.record.files.length} built files` : 'No successful build record yet.'} />
      <Stage title="Independent protected checks" complete={Boolean(job.verification)} description={job.verification ? `${job.verification.checks.length} protected checks passed` : 'No passing independent verification recorded.'} />
    </div>
    {job.verification ? <details className="engineering-detail-disclosure"><summary>Protected delivery evidence ({job.verification.checks.length} checks)</summary><div className="verified-checks"><h4>Protected delivery evidence</h4>{job.verification.checks.map((check) => <div key={check.requirementVersion}><CheckCircle2 size={13} /><span>{check.requirementVersion}</span><strong>{check.result}</strong></div>)}<p>These checks do not satisfy business conditions. Independent human observations and customer acceptance are still required.</p><p>Verifier: {data.members.find((member) => member.id === job.verification?.verifier.id)?.name ?? job.verification.verifier.id}</p><code title={job.verification.profileDigest}>Profile {job.verification.profileDigest.slice(0, 24)}…</code></div></details> : null}
    <details className="engineering-detail-disclosure"><summary>Accepted conditions & prerequisites</summary><RetainedPrerequisite binding={job.prerequisiteBinding} data={data} /><BusinessConditions binding={job.businessBinding} data={data} /></details>
    <details className="engineering-detail-disclosure"><summary>Exact source & request</summary><dl className="delivery-metadata"><div><dt>Repository</dt><dd>{delivery.repositories.find((item) => item.id === job.repositoryId)?.name ?? job.repositoryId} · v{job.repositoryRevision}</dd></div><div><dt>Environment</dt><dd>{environment?.name ?? job.environmentId} · v{job.environmentRevision}</dd></div><div><dt>Base commit</dt><dd><code>{job.baseCommit}</code></dd></div><div><dt>Candidate commit</dt><dd><code>{job.candidateCommit}</code></dd></div><div><dt>Requirements</dt><dd>{source.title}{source.artifact ? ` · revision ${source.artifact.sourceRevision}` : ''}<code title={job.requirementsDigest}>{job.requirementsDigest}</code></dd></div><div><dt>Requested</dt><dd>{dateTime(job.createdAt)}</dd></div></dl></details>
    {job.output ? <details className="build-log"><summary><Terminal size={14} />Build log</summary><pre>{job.output.log || 'The build recorded no console output.'}</pre></details> : null}
    {job.verification?.protectedLog ? <details className="build-log"><summary><ShieldCheck size={14} />Independent browser observations</summary><pre>{job.verification.protectedLog}</pre></details> : null}
    {job.candidate || job.output ? <details className="delivery-digests"><summary>Immutable record digests</summary>{job.candidate ? <p>Source <code>{job.candidate.sourceDigest}</code></p> : null}{job.output ? <p>Build output <code>{job.output.record.artifactDigest}</code></p> : null}{job.verification ? <p>Verification log <code>{job.verification.logDigest}</code></p> : null}</details> : null}
    {job.engineeringCandidate ? <details className="engineering-detail-disclosure"><summary>Engineering source & integration receipt</summary><p className="field-help">{engineeringSourceDescription(job.engineeringCandidate)}</p>{job.engineeringCandidate.checkpointDigest ? <p><code>{job.engineeringCandidate.checkpointDigest}</code></p> : null}{hasIntegrationReceipt(job) ? <IntegrationReceipt job={job} /> : <p className="field-help">No matching development integration receipt is recorded.</p>}</details> : null}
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
  const active = delivery.jobs.some((item) => item.kind === 'integrate' && item.sourceBuildJobId === job.id && (pendingStatuses.has(item.status) || item.status === 'uncertain'));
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
    <p className="field-help">{engineeringSourceDescription(job.engineeringCandidate)} This decision enters the repository integration queue and expires after five minutes without renewal. Integration does not authorize staging or record customer acceptance. Its 30-second runtime allowance is charged at dispatch; no additional attempt is consumed.</p>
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

function IntegrationOperation({ job, data, delivery, actor, refresh, onNotice, onOpenOperation, insideDisclosure = false }: { insideDisclosure?: boolean; job: DeliveryJob; data: EngagementData; delivery: DeliverySnapshot; actor: Actor; refresh: () => Promise<void>; onNotice: (message: string) => void; onOpenOperation: (job: DeliveryJob) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [withdrawing, setWithdrawing] = useState(false); const [withdrawalReason, setWithdrawalReason] = useState(''); const withdrawalId = useId();
  const reconciling = delivery.jobs.find((item) => item.sourceIntegrationJobId === job.id && (pendingStatuses.has(item.status) || item.status === 'uncertain'));
  async function withdraw(event: FormEvent) {
    event.preventDefault(); if (pending || job.kind !== 'integrate' || job.status !== 'queued' || actor.kind !== 'human' || !withdrawalReason.trim()) return;
    setPending(true); setError('');
    try { await api(`/api/delivery/jobs/${encodeURIComponent(job.id)}/cancel-integration`, { method: 'POST', body: { expectedRevision: job.revision, reason: withdrawalReason.trim() } }); setWithdrawing(false); await refresh(); onNotice('The queued integration was withdrawn before execution. Its unused allowance was released.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }

  async function reconcile() {
    if (job.kind !== 'integrate' || job.status !== 'uncertain' || reconciling || actor.kind !== 'human' || pending) return;
    setPending(true); setError('');
    try { await api(`/api/delivery/jobs/${encodeURIComponent(job.id)}/reconcile-integration`, { method: 'POST', body: { expectedRevision: job.revision } }); await refresh(); onNotice('Development integration reconciliation requested for the original Git operation.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <article className="release-operation"><div className="release-operation-heading"><div>{!insideDisclosure ? <span className="field-help">{job.sourceIntegrationJobId ? 'Integration reconciliation' : 'Development integration'}</span> : null}<h3>{delivery.repositories.find((item) => item.id === job.repositoryId)?.name ?? job.repositoryId}</h3>{!insideDisclosure ? <span>{data.workItems.find((work) => work.id === job.workItemId)?.title ?? 'Engineering work'}</span> : null}</div>{!insideDisclosure ? <JobStatus job={job} /> : null}</div>
    {job.status === 'uncertain' || pendingStatuses.has(job.status) || job.reconciliation === 'not-integrated' || job.status === 'blocked' ? <ResolutionGuide label="Integration next step" title={reconciling ? 'Review the existing reconciliation' : job.status === 'uncertain' ? job.kind === 'integrate' ? 'Confirm whether the branch advanced' : 'Reconciliation needs an operator' : pendingStatuses.has(job.status) ? 'Wait for the recorded integration' : job.reconciliation === 'not-integrated' ? 'The branch was not changed' : 'Review the integration outcome'} description={reconciling ? 'A reconciliation already owns the original operation. Open its record to follow the result.' : job.status === 'uncertain' ? job.kind === 'integrate' ? 'The branch may already have advanced. Reconciliation inspects the original operation without repeating integration.' : 'The reconciliation itself has an uncertain result. Ask the installation operator to inspect this original operation before another request.' : pendingStatuses.has(job.status) ? 'The supervisor will record the branch outcome here. No additional request is needed while it is active.' : job.summary} tone={pendingStatuses.has(job.status) || reconciling ? 'neutral' : 'attention'} footer={actor.kind !== 'human' && job.status === 'uncertain' ? 'A human member must request reconciliation.' : job.reconciliation === 'not-integrated' ? 'Another integration requires a new review and explicit human decision.' : undefined}><div className="resolution-actions">{reconciling ? <button type="button" className="button primary" onClick={() => onOpenOperation(reconciling)}>Open reconciliation<ArrowRight size={14} /></button> : job.kind === 'integrate' && job.status === 'uncertain' ? <button type="button" className="button primary" disabled={pending || actor.kind !== 'human'} onClick={() => { void reconcile(); }}><RefreshCw size={14} />{pending ? 'Recording…' : 'Reconcile development integration'}</button> : null}{!pendingStatuses.has(job.status) && job.status !== 'uncertain' && delivery.jobs.some(item => item.id === job.sourceBuildJobId && item.kind === 'build') ? <Link className="button secondary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }} hash={`build=${encodeURIComponent(job.sourceBuildJobId!)}`}>Review source build<ArrowRight size={14} /></Link> : null}</div></ResolutionGuide> : null}
    <IntegrationQueueEvidence job={job} />
    {job.kind === 'integrate' && job.status === 'queued' && actor.kind === 'human' ? withdrawing ? <form className="stack-form integration-withdrawal" onSubmit={event => { void withdraw(event); }}><label htmlFor={withdrawalId}>Reason for withdrawing integration<textarea id={withdrawalId} required maxLength={2000} disabled={pending} value={withdrawalReason} onChange={event => setWithdrawalReason(event.target.value)} /></label><div className="form-actions"><button className="button secondary" type="button" disabled={pending} onClick={() => setWithdrawing(false)}>Keep queued decision</button><button className="button primary" disabled={pending || !withdrawalReason.trim()}>Withdraw before execution</button></div></form> : <button className="button secondary" type="button" onClick={() => setWithdrawing(true)}>Withdraw queued integration</button> : null}
    {job.integrationConflict ? <IntegrationConflictDetails conflict={job.integrationConflict} /> : null}
    <p className="delivery-summary">{job.summary}</p><dl className="delivery-metadata"><div><dt>Base commit</dt><dd><code>{job.baseCommit}</code></dd></div><div><dt>Candidate commit</dt><dd><code>{job.candidateCommit}</code></dd></div><div><dt>Repository binding</dt><dd>Revision {job.repositoryRevision}</dd></div></dl>
    {job.integrationAuthorization ? <p className="release-author"><ShieldCheck size={13} />Authorized by {data.members.find((member) => member.id === job.integrationAuthorization?.actor.id)?.name ?? 'a human member'} · policy {job.integrationAuthorization.policyVersion}</p> : null}
    <IntegrationReceipt job={job} />
    {job.kind === 'integrate' && (hasIntegrationReceipt(job) || job.integrationConflict) ? <RepositoryBaseReview key={`${job.id}:${job.revision}`} job={job} work={data.workItems.find(item => item.id === job.workItemId)} actor={actor} refresh={refresh} onNotice={onNotice} /> : null}
    {job.failureCode ? <div className="delivery-failure"><XCircle size={15} /><div><strong>Development integration needs attention</strong><code>{job.failureCode}</code><p>{job.summary}</p></div></div> : null}
    {error ? <ErrorNotice message={error} /> : null}
  </article>;
}

export function releaseCandidateState(build: DeliveryJob, data: EngagementData, delivery: DeliverySnapshot) {
  const work = data.workItems.find(item => item.id === build.workItemId);
  const environment = delivery.environments.find(item => item.id === build.environmentId);
  const hasRelease = delivery.jobs.some(job => (job.kind === 'release' || (job.kind === 'reconcile' && !job.sourceIntegrationJobId)) && job.sourceBuildJobId === build.id && (pendingStatuses.has(job.status) || job.status === 'succeeded' || job.status === 'uncertain'));
  const stale = !completeBuild(build) || !sameBusinessBinding(build.businessBinding, work?.businessBinding) || !work || !currentConditions(work, data).length || work.revision !== build.resultWorkRevision || !environment || environment.revision !== build.environmentRevision || environment.verificationProfileDigest !== build.verification?.profileDigest;
  const needsIntegration = Boolean(build.engineeringCandidate && !hasIntegrationReceipt(build));
  const kind = needsIntegration ? 'integration' : hasRelease ? 'recorded' : stale ? 'changed' : 'ready';
  const label = { integration: 'Needs integration', recorded: 'Release recorded', changed: 'Needs a fresh build', ready: 'Ready for review' }[kind];
  const description = {
    integration: 'This engineering candidate needs confirmed development integration in Engineering & builds before staging can be authorized.',
    recorded: 'A release operation is already recorded for this build. Open its result to inspect what happened.',
    changed: 'The work or environment changed after verification, or its required records are unavailable. Request a fresh build before release.',
    ready: 'Review this exact build and staging target before authorizing the change. Customer acceptance remains a separate decision.',
  }[kind];
  return { kind, label, description, ready: !stale && !hasRelease && !needsIntegration };
}

export function releaseReconciliationState(job: DeliveryJob, delivery: DeliverySnapshot) {
  const existing = delivery.jobs.find(item => item.sourceReleaseJobId === job.id && (pendingStatuses.has(item.status) || item.status === 'uncertain'));
  return { existing, allowed: job.kind === 'release' && job.status === 'uncertain' && !existing };
}

export function releaseOperationState(job: DeliveryJob, delivery: DeliverySnapshot) {
  const active = delivery.activeReleases.some(item => item.environmentId === job.environmentId && (item.jobId === job.id || item.releaseId === job.operationId));
  const confirmed = job.status === 'succeeded' && job.receipt?.status === 'confirmed';
  if (job.status === 'uncertain') return job.kind === 'release' ? { active, confirmed, action: 'reconcile', title: 'Confirm what happened', description: 'The promotion may already have happened. Reconciliation inspects the recorded operation and target before another action is considered.' } : { active, confirmed, action: 'wait', title: 'Reconciliation needs an operator', description: 'This reconciliation has an uncertain result. Ask the installation operator to inspect the original promotion before considering another release.' };
  if (pendingStatuses.has(job.status)) return { active, confirmed, action: 'wait', title: 'Wait for the recorded operation', description: deliveryStatus(job).expired ? 'The execution lease expired. Wait for the supervisor to reconcile this operation before considering another release.' : 'The supervisor is processing this release. Its recorded result will update here.' };
  if (confirmed && active) return { active, confirmed, action: 'preview', title: 'Inspect the staged result', description: 'This is the active staging release. Create a temporary access link to review it on its separate host.' };
  if (confirmed) return { active, confirmed, action: 'history', title: 'Preserved release', description: 'This release is preserved in history; it is not the active staging target.' };
  return { active, confirmed, action: 'review', title: job.reconciliation === 'not-promoted' ? 'The target was not changed' : 'Review the recorded outcome', description: job.summary };
}

type ReleaseCollection = 'current' | 'candidates' | 'history';
const releaseCollectionNames: Record<ReleaseCollection, string> = { current: 'Current staging', candidates: 'Candidates', history: 'History' };
export function ReleasesView({ data, actor, onNotice }: DeliveryViewProps) {
  const delivery = useDelivery(data.engagement.id);
  const refresh = useDeliveryRefresh(data.engagement.id);
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const destination = new URLSearchParams(hash.replace(/^#/, ''));
  const linkedCandidateId = destination.get('candidate');
  const linkedReleaseId = destination.get('release');
  const linkedCollection = destination.get('releases');
  const collection: ReleaseCollection = linkedCandidateId ? 'candidates' : linkedCollection === 'candidates' || linkedCollection === 'history' ? linkedCollection : 'current';
  const selection = linkedCandidateId ? { id: linkedCandidateId, kind: 'candidate' as const } : linkedReleaseId ? { id: linkedReleaseId, kind: 'operation' as const } : null;
  const selectionKey = selection ? `${selection.kind}:${selection.id}` : null;
  const openedSelection = useRef<string | null>(null);
  const [authorizing, setAuthorizing] = useState<DeliveryJob | null>(null);
  const [searches, setSearches] = useState<Record<ReleaseCollection, string>>({ current: '', candidates: '', history: '' });
  const [limits, setLimits] = useState<Record<ReleaseCollection, number>>({ current: 8, candidates: 8, history: 8 });
  const [candidateFilter, setCandidateFilter] = useState('all');
  const list = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!selectionKey) { openedSelection.current = null; return; }
    if (!delivery.data || openedSelection.current === selectionKey) return;
    openedSelection.current = selectionKey;
    requestAnimationFrame(() => focusDeliverySection(result.current));
  }, [selectionKey, delivery.data]);
  const builds = (delivery.data?.jobs ?? []).filter(completeBuild).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const releases = (delivery.data?.jobs ?? []).filter(job => job.kind === 'release' || (job.kind === 'reconcile' && !job.sourceIntegrationJobId)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const current = releases.filter(job => pendingStatuses.has(job.status) || job.status === 'uncertain' || delivery.data?.activeReleases.some(active => active.environmentId === job.environmentId && (active.jobId === job.id || active.releaseId === job.operationId)));
  const selected = selection ? (selection.kind === 'candidate' ? builds : releases).find(job => job.id === selection.id) : undefined;
  const records = collection === 'candidates' ? builds : collection === 'current' ? current : releases;
  const search = searches[collection];
  const matching = records.filter(job => {
    const state = collection === 'candidates' && delivery.data ? releaseCandidateState(job, data, delivery.data) : undefined;
    return (!state || candidateFilter === 'all' || (candidateFilter === 'ready' ? state.ready : !state.ready)) &&
      `${data.workItems.find(work => work.id === job.workItemId)?.title ?? ''} ${delivery.data?.environments.find(environment => environment.id === job.environmentId)?.name ?? job.environmentId} ${job.candidateCommit} ${state?.label ?? deliveryStatus(job).label}`.toLowerCase().includes(search.trim().toLowerCase());
  });
  function changeDestination(nextCollection: ReleaseCollection, selected?: { id: string; kind: 'candidate' | 'operation' }) {
    const next = new URLSearchParams(hash.replace(/^#/, ''));
    next.delete('candidate'); next.delete('release'); next.delete('releases');
    if (nextCollection !== 'current') next.set('releases', nextCollection);
    if (selected) next.set(selected.kind === 'candidate' ? 'candidate' : 'release', selected.id);
    return navigate({ to: '/', search: { engagement: data.engagement.id, channel: '', view: 'releases' }, hash: next.toString(), replace: true });
  }
  function open(job: DeliveryJob, kind: 'candidate' | 'operation', nextCollection = collection) { void changeDestination(kind === 'candidate' ? 'candidates' : nextCollection, { id: job.id, kind }); }
  function back() { void changeDestination(collection).then(() => requestAnimationFrame(() => { const row = list.current?.querySelector<HTMLButtonElement>(`[data-release-id="${CSS.escape(selection?.id ?? '')}"]`); (row ?? list.current)?.focus({ preventScroll: true }); row?.scrollIntoView({ block: 'nearest' }); })); }
  const count = { current: current.length, candidates: builds.length, history: releases.length };
  return <div className="delivery-view releases-workspace"><div className="surface-header"><p className="surface-summary">Review staging changes and their recorded results.</p><button className="icon-button" aria-label="Refresh releases" onClick={() => { void refresh(); }}><RefreshCw size={15} /></button></div>
    {delivery.isPending ? <Loading text="Loading release records…" /> : delivery.error ? <div className="delivery-content"><ErrorNotice message={errorMessage(delivery.error)} retry={() => { void delivery.refetch(); }} /></div> : delivery.data ? <div className="delivery-content">
      <nav className="release-collections" aria-label="Release sections">{(['current', 'candidates', 'history'] as const).map(value => <button type="button" key={value} aria-label={releaseCollectionNames[value]} aria-pressed={collection === value} onClick={() => { void changeDestination(value); }}>{releaseCollectionNames[value]}<span aria-hidden="true">{count[value]}</span></button>)}</nav>
      <section className="releases-list-view" hidden={Boolean(selection)} aria-label={`${releaseCollectionNames[collection]} list`}>
        <p className="release-collection-description">{collection === 'current' ? 'Active staging targets and operations still in progress. Open a record to inspect its result.' : collection === 'candidates' ? 'Builds with matching protected checks. Each record explains what is needed before release.' : 'All recorded staging and reconciliation operations, including earlier releases.'}</p>
        <div className="release-list-toolbar"><label><span className="sr-only">Search releases</span><input type="search" aria-label="Search releases" placeholder="Find a task, target, or commit…" value={search} onChange={event => { setSearches(values => ({ ...values, [collection]: event.target.value })); setLimits(values => ({ ...values, [collection]: 8 })); }} /></label>{collection === 'candidates' ? <label><span className="sr-only">Candidate status</span><select aria-label="Candidate status" value={candidateFilter} onChange={event => { setCandidateFilter(event.target.value); setLimits(values => ({ ...values, candidates: 8 })); }}><option value="all">All candidates</option><option value="ready">Ready for review</option><option value="other">Not ready</option></select></label> : null}<span role="status">{matching.length} {matching.length === 1 ? 'record' : 'records'}</span></div>
        <div ref={list} className="release-list" role="group" aria-label={`${releaseCollectionNames[collection]} records`} tabIndex={-1}>{matching.slice(0, limits[collection]).map(job => {
          const environment = delivery.data!.environments.find(item => item.id === job.environmentId);
          const task = data.workItems.find(item => item.id === job.workItemId)?.title ?? 'Delivery task';
          const state = collection === 'candidates' ? releaseCandidateState(job, data, delivery.data!) : undefined;
          return <button type="button" className="release-list-row" data-release-id={job.id} key={job.id} onClick={() => open(job, collection === 'candidates' ? 'candidate' : 'operation')}><span className="release-row-copy"><strong>{collection === 'current' ? environment?.name ?? job.environmentId : task}</strong><span>{collection === 'current' ? task : environment?.name ?? job.environmentId}</span><small><code>{job.candidateCommit.slice(0, 12)}</code> · {dateTime(job.updatedAt)}</small></span>{state ? <span className={`release-readiness ${state.ready ? 'is-ready' : ''}`}>{state.label}</span> : <JobStatus job={job} />}<ArrowRight size={15} aria-hidden="true" /></button>;
        })}</div>
        {!matching.length ? <div className="release-empty"><h3>{search || (collection === 'candidates' && candidateFilter !== 'all') ? 'No matching records' : collection === 'current' ? 'No current staging release' : collection === 'candidates' ? 'No verified candidates yet' : 'No release history yet'}</h3><p>{search || (collection === 'candidates' && candidateFilter !== 'all') ? 'Try another task, target, or status.' : collection === 'current' ? 'Review a candidate when you are ready to authorize a staging change.' : 'A successful build and its protected checks are the first step toward staging.'}</p>{search || (collection === 'candidates' && candidateFilter !== 'all') ? <button type="button" className="text-button" onClick={() => { setSearches(values => ({ ...values, [collection]: '' })); setCandidateFilter('all'); }}>Clear filters</button> : collection === 'current' ? <button type="button" className="button secondary" onClick={() => { void changeDestination('candidates'); }}>Review candidates<ArrowRight size={14} /></button> : <Link to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }} className="text-button">Open Engineering &amp; builds<ArrowRight size={13} /></Link>}</div> : null}
        {matching.length > limits[collection] ? <button type="button" className="button secondary release-show-more" onClick={() => setLimits(values => ({ ...values, [collection]: values[collection] + 8 }))}>Show more records ({matching.length - limits[collection]} remaining)</button> : null}
      </section>
      {selection ? <section ref={result} className="release-result-view" role="region" aria-label={selection.kind === 'candidate' ? 'Selected release candidate' : 'Selected release result'} tabIndex={-1}><button type="button" className="text-button release-back" onClick={back}><ArrowLeft size={14} />Back to {releaseCollectionNames[collection].toLowerCase()}</button>{selected ? selection.kind === 'candidate' ? <ReleaseCandidateDetail build={selected} data={data} delivery={delivery.data} actor={actor} onAuthorize={() => setAuthorizing(selected)} onOpenOperation={job => open(job, 'operation', 'history')} /> : <ReleaseOperation key={selected.id} job={selected} data={data} delivery={delivery.data} actor={actor} refresh={refresh} onNotice={onNotice} /> : <p className="info-notice">This record is no longer available. Return to the list to review the current records.</p>}</section> : null}
      {authorizing ? <ReleaseAuthorizationDialog job={authorizing} data={data} delivery={delivery.data} onClose={() => setAuthorizing(null)} onAuthorized={async () => { await refresh(); setAuthorizing(null); onNotice('Release authorization recorded for this exact build and environment.'); }} /> : null}
    </div> : null}
  </div>;
}

function ReleaseCandidateDetail({ build, data, delivery, actor, onAuthorize, onOpenOperation }: { build: DeliveryJob; data: EngagementData; delivery: DeliverySnapshot; actor: Actor; onAuthorize: () => void; onOpenOperation: (job: DeliveryJob) => void }) {
  const state = releaseCandidateState(build, data, delivery);
  const environment = delivery.environments.find(item => item.id === build.environmentId);
  const operation = delivery.jobs.filter(job => !isIntegrationOperation(job) && job.sourceBuildJobId === build.id && job.kind !== 'build').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return <article className="release-candidate"><div className="release-detail-heading"><div><h3>{data.workItems.find(work => work.id === build.workItemId)?.title ?? 'Delivery task'}</h3><p>{environment?.name ?? build.environmentId} · target v{build.environmentRevision}</p></div><JobStatus job={build} /></div>
    <ResolutionGuide label="Release next step" title={state.label} description={state.description} tone={state.ready ? 'success' : state.kind === 'recorded' ? 'neutral' : 'attention'} footer={actor.kind !== 'human' && state.ready ? 'A human member must review and authorize a staging change.' : undefined}><div className="resolution-actions">{state.ready ? <button type="button" className="button primary" disabled={actor.kind !== 'human'} onClick={onAuthorize}><ShieldCheck size={14} />Review &amp; authorize</button> : state.kind === 'integration' || state.kind === 'changed' ? <Link className="button primary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }} hash={`build=${encodeURIComponent(build.id)}${state.kind === 'changed' ? '&setup=1' : ''}`}>{state.kind === 'integration' ? 'Review development integration' : 'Review build setup'}<ArrowRight size={14} /></Link> : state.kind === 'recorded' && operation ? <button type="button" className="button primary" onClick={() => onOpenOperation(operation)}>Open release result<ArrowRight size={14} /></button> : null}</div></ResolutionGuide>
    <div className="release-detail-evidence"><span><FileCheck2 size={15} />{build.verification?.checks.length} protected checks</span><span>{build.output?.record.files.length} built files</span><span>{dateTime(build.createdAt)}</span></div>
    <details className="release-detail-disclosure"><summary>Business conditions &amp; prerequisites</summary><RetainedPrerequisite binding={build.prerequisiteBinding} data={data} /><BusinessConditions binding={build.businessBinding} data={data} /></details>
    <details className="release-detail-disclosure"><summary>Exact build &amp; verification</summary><dl className="delivery-metadata"><div><dt>Candidate commit</dt><dd><code>{build.candidateCommit}</code></dd></div><div><dt>Build output</dt><dd><code>{build.output?.record.artifactDigest}</code></dd></div><div><dt>Verification</dt><dd><code>{build.verification?.id}</code></dd></div><div><dt>Requirements</dt><dd><code>{build.requirementsDigest}</code></dd></div><div><dt>Work revision</dt><dd>{build.resultWorkRevision ?? build.workRevision}</dd></div></dl>{environment ? <VerificationScope environment={environment} /> : null}</details>
  </article>;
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
  const next = releaseOperationState(job, delivery);
  const { active, confirmed } = next;
  const reconciliation = releaseReconciliationState(job, delivery);
  const sourceBuild = delivery.jobs.find(item => item.kind === 'build' && item.id === job.sourceBuildJobId);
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
    if (!reconciliation.allowed || actor.kind !== 'human' || pending) return;
    setPending(true); setError('');
    try { await api(`/api/delivery/jobs/${job.id}/reconcile`, { method: 'POST', body: { expectedRevision: job.revision } }); await refresh(); onNotice('Reconciliation requested. The supervisor will inspect the existing operation before any further action.'); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <article className="release-operation"><div className="release-operation-heading"><div><h3>{environment?.name ?? job.environmentId}</h3><span>{data.workItems.find(work => work.id === job.workItemId)?.title ?? 'Delivery task'}</span><p className="field-help">{job.kind === 'reconcile' ? 'Reconciliation record' : 'Staging release'}{active && confirmed ? ' · Active target' : ''}</p></div><JobStatus job={job} /></div>
    <ResolutionGuide label="Release next step" title={reconciliation.existing ? 'Review the existing reconciliation' : next.title} description={reconciliation.existing ? 'A reconciliation is already inspecting this original release. Follow that record before requesting another action.' : next.description} tone={next.action === 'preview' ? 'success' : next.action === 'wait' || reconciliation.existing ? 'neutral' : 'attention'} footer={job.status === 'uncertain' && actor.kind !== 'human' ? 'A human member must request reconciliation.' : undefined}>
    {confirmed && active && (job.kind === 'release' || job.sourceReleaseJobId) ? <div className="staging-preview-action release-access-action">{preview ? <><a className="button primary" href={preview.url} target="_blank" rel="noopener noreferrer">Open staged result<ExternalLink size={13} /></a><span>Access link expires {dateTime(preview.expiresAt)}.</span><button className="icon-button" aria-label="Refresh staging access link" disabled={pending} onClick={() => { void requestPreview(); }}><RefreshCw size={14} /></button></> : <><button className="button primary" disabled={pending} onClick={() => { void requestPreview(); }}><ExternalLink size={13} />{pending ? 'Creating access link…' : 'Create staging access link'}</button><span>The preview opens in a new tab on its own host.</span></>}</div> : null}
    <div className="resolution-actions">{reconciliation.existing ? <Link className="button primary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'releases' }} hash={`release=${encodeURIComponent(reconciliation.existing.id)}`}>Open reconciliation<ArrowRight size={14} /></Link> : reconciliation.allowed ? <button type="button" className="button primary" disabled={pending || actor.kind !== 'human'} onClick={() => { void reconcile(); }}><RefreshCw size={14} />{pending ? 'Recording…' : 'Reconcile operation'}</button> : null}{next.action === 'review' && sourceBuild ? <Link className="button primary" to="/" search={{ engagement: data.engagement.id, channel: '', view: 'code' }} hash={`build=${encodeURIComponent(sourceBuild.id)}`}>Review source build<ArrowRight size={14} /></Link> : null}</div></ResolutionGuide>
    {job.summary !== next.description ? <p className="delivery-summary">{job.summary}</p> : null}
    <div className="release-operation-facts"><span><GitCommitHorizontal size={13} /><code>{job.candidateCommit.slice(0, 12)}</code></span><span>Target v{job.environmentRevision}</span><span>{dateTime(job.updatedAt)}</span></div>
    {job.failureCode ? <div className="delivery-failure"><XCircle size={15} /><div><strong>Staging release needs attention</strong><code>{job.failureCode}</code><p>{job.phase ? humanLabel(job.phase) : 'Release operation'} · {job.summary}</p></div></div> : null}
    {job.authorization ? <p className="release-author"><ShieldCheck size={13} />Authorized by {data.members.find((member) => member.id === job.authorization?.actor.id)?.name ?? 'a human member'} · policy {job.authorization.policyVersion}</p> : null}
    {job.receipt ? <details className="release-receipt-disclosure"><summary><CheckCircle2 size={15} /><span>Promotion receipt confirmed</span></summary><div className="release-receipt"><div><p>Staged file integrity passed at {dateTime(job.receipt.observedAt)}.</p><code title={job.receipt.artifactDigest}>{job.receipt.artifactDigest}</code></div></div></details> : null}
    <details className="release-detail-disclosure"><summary>Exact release identity</summary><dl className="delivery-metadata"><div><dt>Candidate commit</dt><dd><code>{job.candidateCommit}</code></dd></div><div><dt>Operation</dt><dd><code>{job.operationId ?? 'Not dispatched'}</code></dd></div><div><dt>Source build</dt><dd><code>{job.sourceBuildJobId ?? 'Not recorded'}</code></dd></div><div><dt>Requirements</dt><dd><code>{job.requirementsDigest}</code></dd></div></dl></details>
    {error ? <ErrorNotice message={error} /> : null}
  </article>;
}

function humanLabel(value: string) { return value.replace(/[._-]/g, ' ').replace(/^./, (character) => character.toUpperCase()); }
