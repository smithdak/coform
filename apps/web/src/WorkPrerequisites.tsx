import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArtifactVersionSchema, PrerequisiteAcceptanceBindingSchema, WorkReadinessSchema, planningDigest, prerequisiteDecisionPayload, type Decision, type PrerequisiteAcceptanceBindingRef, type PrerequisiteAcceptanceRef, type PrerequisiteObservation, type WorkItem, type WorkReadiness } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { BusinessConditions } from './Conditions';
import { dateTime, ErrorNotice, Loading, Modal } from './components';
import { mayProposeDependencies } from './dependency-plans';

export const requiresPrerequisiteReview = (work: WorkItem | undefined) => Boolean(work && (work.dependencyIds.length > 0 || work.dependencyPlanBinding));

export function readinessMatchesWork(work: WorkItem, readiness: WorkReadiness) {
  const left = work.dependencyPlanBinding, right = readiness.dependencyPlanBinding;
  return readiness.workItemId === work.id && readiness.workRevision === work.revision && readiness.requiresBinding === requiresPrerequisiteReview(work) &&
    (left ? right && left.revisionId === right.revisionId && left.revisionDigest === right.revisionDigest && left.decisionId === right.decisionId && left.decisionDigest === right.decisionDigest : !right) &&
    readiness.prerequisites.length === work.dependencyIds.length && new Set(readiness.prerequisites.map((item) => item.workItemId)).size === work.dependencyIds.length && readiness.prerequisites.every((item) => work.dependencyIds.includes(item.workItemId));
}

export function useWorkReadiness(work: WorkItem | undefined) {
  const queryClient = useQueryClient();
  const required = requiresPrerequisiteReview(work);
  const workId = work?.id, workRevision = work?.revision;
  const queryKey = ['work-readiness', workId, workRevision] as const;
  const query = useQuery({ queryKey, enabled: required, refetchOnMount: 'always',
    queryFn: async ({ signal }) => {
      if (!work) throw new Error('Select work before reviewing prerequisites.');
      const result = WorkReadinessSchema.parse(await api<unknown>(`/api/work-items/${work.id}/readiness`, { signal }));
      if (!readinessMatchesWork(work, result)) throw new Error('The prerequisite projection does not match this work revision. Refresh work before proceeding.');
      return result;
    },
  });
  // An inline observer can remain mounted while inactive. Every new activation
  // needs a successful query update beyond its existing cache, including before
  // the refetch effect runs. Retrying a failed read can satisfy the same gate.
  const activation = useMemo(() => ({ required, updateCount: queryClient.getQueryState(['work-readiness', workId, workRevision])?.dataUpdateCount ?? 0 }), [required, workId, workRevision, queryClient]);
  const { refetch } = query;
  useEffect(() => { if (activation.required) void refetch({ cancelRefetch: false }); }, [activation, refetch]);
  const authorityReady = required && (queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0) > activation.updateCount;
  return { ...query, authorityReady, activation };
}

export function usePrerequisiteReview(work: WorkItem | undefined, data: EngagementData) {
  const query = useWorkReadiness(work);
  const [viewed, setViewed] = useState<{ workId: string; revision: number; digest: string; activation: typeof query.activation } | null>(null);
  const required = requiresPrerequisiteReview(work);
  const ready = Boolean(work && query.data && readinessMatchesWork(work, query.data) && query.data.status === 'ready' && query.data.selectionDigest && query.data.prerequisites.every((item) => data.workItems.some((candidate) => candidate.id === item.workItemId)) && query.authorityReady && query.isFetchedAfterMount && !query.isFetching && !query.error);
  const confirmed = Boolean(ready && work && viewed?.workId === work.id && viewed.revision === work.revision && viewed.digest === query.data?.selectionDigest && viewed.activation === query.activation);
  const staleReview = Boolean(viewed && work && viewed.workId === work.id && query.data && (viewed.revision !== work.revision || viewed.digest !== query.data.selectionDigest));
  return { query, required, ready, confirmed, staleReview, allowed: !required || confirmed,
    digest: confirmed ? viewed?.digest : undefined,
    confirm: (checked: boolean) => setViewed(checked && ready && work && query.data?.selectionDigest ? { workId: work.id, revision: work.revision, digest: query.data.selectionDigest, activation: query.activation } : null),
  };
}
export type PrerequisiteReviewState = ReturnType<typeof usePrerequisiteReview>;
export function prerequisiteCommand(review: Pick<PrerequisiteReviewState, 'required' | 'allowed' | 'digest'>): { expectedPrerequisiteBindingDigest?: string } {
  if (!review.required) return {};
  if (!review.allowed || !review.digest) throw new Error('Review the exact current prerequisite acceptance selection before proceeding.');
  return { expectedPrerequisiteBindingDigest: review.digest };
}

export function PrerequisiteReview({ review, work, data, disabled = false }: { review: PrerequisiteReviewState; work: WorkItem | undefined; data: EngagementData; disabled?: boolean }) {
  if (!review.required || !work) return null;
  const { query } = review;
  return <section className="prerequisite-review" data-testid="prerequisite-review"><h3>Review prerequisite acceptances</h3>
    {query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : !query.authorityReady || !query.isFetchedAfterMount || query.isPending ? <Loading text="Checking prerequisite acceptance…" /> : query.data ? <>
      <p className="field-help">Work v{work.revision} · business plan v{work.planRevision}. This review concerns exact customer-accepted outcomes, not provider readiness or execution allowance.</p>
      <PrerequisiteObservations observations={query.data.prerequisites} data={data} />
      {query.data.status === 'invalid-plan' ? <p className="info-notice">These prerequisites need an accepted dependency plan before a new start or candidate submission.</p> : query.data.status === 'waiting' ? <p className="info-notice">Prerequisites are waiting for verified customer acceptance. No start is authorized by this view.</p> : query.data.status === 'ready' ? <><p className="field-help">{query.data.prerequisites.length ? 'The server verified these exact acceptance records.' : 'This accepted plan has no remaining prerequisites. Its exact empty selection still needs review.'}</p><details><summary>Exact prerequisite selection</summary><code>{query.data.selectionDigest}</code><p className="field-help">Accepted dependency plan <code>{query.data.dependencyPlanBinding?.revisionId}</code></p></details><label className="release-confirmation"><input type="checkbox" checked={review.confirmed} disabled={disabled || !review.ready} onChange={(event) => review.confirm(event.target.checked)} /><span>I reviewed this exact prerequisite acceptance selection.</span></label></> : null}
      {review.staleReview ? <p className="info-notice">The work or prerequisite selection changed since your review. Review the current exact outcomes again.</p> : null}
      {query.isFetching ? <p className="field-help" role="status">Refreshing current prerequisite authority…</p> : null}
    </> : null}
  </section>;
}

export function PrerequisiteObservations({ observations, data }: { observations: readonly PrerequisiteObservation[]; data: EngagementData }) {
  if (observations.some((item) => !data.workItems.some((work) => work.id === item.workItemId))) return <p className="info-notice">Prerequisite work is unavailable in the current authorized view. Refresh before proceeding.</p>;
  if (!observations.length) return <p className="field-help">No prerequisite edges in this selection.</p>;
  return <div className="prerequisite-list">{observations.map((item) => {
    const work = data.workItems.find((work) => work.id === item.workItemId)!;
    const acceptance = item.acceptance;
    return <article className="prerequisite-row" key={item.workItemId}><strong>{work.title}</strong><p>{item.status === 'accepted' ? 'Acceptance verified' : item.status === 'incomplete' ? 'Awaiting customer acceptance' : 'Acceptance receipt unavailable'}</p>
      {acceptance ? <details><summary>Review exact accepted outcome</summary><AcceptedOutcomeDetails key={`${acceptance.decisionId}:${acceptance.decisionDigest}`} acceptance={acceptance} data={data} /></details> : <p className="field-help">{item.status === 'incomplete' ? 'Complete independent business-condition evidence and a human customer decision on this predecessor.' : 'The server could not establish the exact accepted outcome. A completed status alone is insufficient.'}</p>}
    </article>;
  })}</div>;
}

export function exactDecisionForAcceptance(acceptance: PrerequisiteAcceptanceRef, data: EngagementData): Decision | undefined {
  const decision = data.decisions?.find((item) => item.id === acceptance.decisionId);
  const binding = acceptance.work.businessBinding;
  return decision && decision.workItemId === acceptance.work.id && decision.workRevision === acceptance.work.decisionWorkRevision && decision.artifactDigest === acceptance.artifactDigest && decision.outcome === 'accepted' && decision.actor.kind === 'human' && decision.planRevision === binding.planRevision && decision.policyVersion === binding.policyVersion && decision.requirementVersions.length === binding.requirements.length && new Set(decision.requirementVersions).size === binding.requirements.length && decision.requirementVersions.every((id) => binding.requirements.some((ref) => ref.versionId === id)) && Object.entries(data.scope).every(([key, value]) => decision.scope[key as keyof typeof data.scope] === value) ? decision : undefined;
}

function AcceptedOutcomeDetails({ acceptance, data }: { acceptance: PrerequisiteAcceptanceRef; data: EngagementData }) {
  const candidate = exactDecisionForAcceptance(acceptance, data);
  const [verified, setVerified] = useState<{ decision: Decision; digest: string } | null>(null);
  const [readContent, setReadContent] = useState(false);
  useEffect(() => {
    let current = true;
    if (candidate) void planningDigest(prerequisiteDecisionPayload(candidate)).then((digest) => { if (current && digest === acceptance.decisionDigest) setVerified({ decision: candidate, digest }); }).catch(() => undefined);
    return () => { current = false; };
  }, [candidate, acceptance.decisionDigest]);
  const decision = verified?.decision === candidate && verified?.digest === acceptance.decisionDigest ? candidate : undefined;
  const artifact = data.artifacts.find((item) => item.id === acceptance.artifactVersionId && item.digest === acceptance.artifactDigest);
  const evidence = decision?.evidenceIds.flatMap((id) => {
    const item = data.evidence.find((item) => item.id === id && item.workItemId === acceptance.work.id && item.artifactVersionId === acceptance.artifactVersionId && item.artifactDigest === acceptance.artifactDigest && Object.entries(data.scope).every(([key, value]) => item.scope[key as keyof typeof data.scope] === value));
    return item ? [item] : [];
  }) ?? [];
  return <div className="accepted-prerequisite-details">
    {decision ? <div className="prerequisite-human-decision"><strong>{data.members.find((member) => member.id === decision.actor.id)?.name ?? 'Authorized human'} · Human</strong><p>{dateTime(decision.createdAt)}</p><p>{decision.reason}</p><h4>Selected evidence</h4>{evidence.map((item) => <div className="evidence-card" key={item.id}><strong>{data.requirementVersions?.find((version) => version.id === item.requirementVersion)?.title ?? 'Selected condition'}</strong><p>{item.summary}</p><span>{data.members.find((member) => member.id === item.createdBy.id)?.name ?? 'Authorized reviewer'} · {item.createdBy.kind === 'human' ? 'Human' : 'Agent'} · {item.result}</span><p>{item.environment}</p></div>)}{evidence.length !== decision.evidenceIds.length ? <p className="field-help">Some exact selected evidence is unavailable in this view. The immutable decision references remain recorded.</p> : null}</div> : <p className="field-help">Decision narrative and selected evidence are not available here with a verified matching digest. The exact decision identity is available in the acceptance receipt below.</p>}
    <details className="accepted-prerequisite-identity"><summary>Exact acceptance receipt</summary><dl><div><dt>Completed work revision</dt><dd>{acceptance.work.completedWorkRevision}</dd></div><div><dt>Work revision at customer decision</dt><dd>{acceptance.work.decisionWorkRevision}</dd></div><div><dt>Accepted deliverable{artifact ? ` · v${artifact.revision}` : ''}</dt><dd>{acceptance.artifactVersionId}<code>{acceptance.artifactDigest}</code></dd></div><div><dt>Customer acceptance decision</dt><dd>{acceptance.decisionId}<code>{acceptance.decisionDigest}</code></dd></div></dl></details>
    <BusinessConditions binding={acceptance.work.businessBinding} data={data} /><button type="button" className="text-button" aria-expanded={readContent} onClick={() => setReadContent(!readContent)}>{readContent ? 'Hide accepted deliverable' : 'Read accepted deliverable'}</button>{readContent ? <AcceptedPrerequisiteContent key={`${acceptance.artifactVersionId}:${acceptance.artifactDigest}`} acceptance={acceptance} /> : null}<p className="field-help">The server verified this exact accepted outcome. A source document acceptance or staging result cannot substitute for this business decision.</p>
  </div>;
}

function AcceptedPrerequisiteContent({ acceptance }: { acceptance: PrerequisiteAcceptanceRef }) {
  const query = useQuery({ queryKey: ['artifact', acceptance.artifactVersionId], refetchOnMount: 'always', queryFn: async ({ signal }) => {
    const result = await api<{ artifact: unknown }>(`/api/artifacts/${acceptance.artifactVersionId}`, { signal });
    const artifact = ArtifactVersionSchema.parse(result.artifact);
    if (artifact.id !== acceptance.artifactVersionId || artifact.digest !== acceptance.artifactDigest || artifact.workItemId !== acceptance.work.id) throw new Error('The accepted deliverable does not match the exact prerequisite receipt.');
    return { artifact };
  } });
  if (query.error) return <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} />;
  if (!query.isFetchedAfterMount || !query.data) return <Loading text="Loading and verifying the accepted deliverable…" />;
  const artifact = query.data.artifact;
  const body = artifact.mediaType === 'text/html' ? new DOMParser().parseFromString(artifact.body.replace(/<\/(p|h[1-6]|li|blockquote)>/gi, '</$1>\n\n'), 'text/html').body.textContent : artifact.body;
  return <pre className="artifact-preview-body prerequisite-artifact-body">{body}</pre>;
}

export function RetainedPrerequisite({ binding, data }: { binding: PrerequisiteAcceptanceBindingRef | undefined; data: EngagementData }) {
  return binding ? <RetainedPrerequisiteRecord key={`${binding.id}:${binding.digest}`} binding={binding} data={data} /> : null;
}

function RetainedPrerequisiteRecord({ binding, data }: { binding: PrerequisiteAcceptanceBindingRef; data: EngagementData }) {
  const [open, setOpen] = useState(false);
  const query = useQuery({ queryKey: ['prerequisite-binding', binding?.id], enabled: open && Boolean(binding), refetchOnMount: 'always', queryFn: async ({ signal }) => {
    if (!binding) throw new Error('No prerequisite receipt is recorded.');
    const result = await api<{ binding: unknown }>(`/api/prerequisite-bindings/${binding.id}`, { signal });
    const parsed = PrerequisiteAcceptanceBindingSchema.parse(result.binding);
    if (parsed.id !== binding.id || parsed.digest !== binding.digest || parsed.scope.engagementId !== data.engagement.id) throw new Error('The retained prerequisite receipt does not match this source record.');
    return parsed;
  } });
  if (!binding) return null;
  return <div className="retained-prerequisite"><strong>Original prerequisite receipt</strong><p>This action retains the source candidate’s exact prerequisite selection.</p><code>{binding.id}</code><code>{binding.digest}</code><button type="button" className="text-button" aria-expanded={open} onClick={() => { setOpen(!open); if (!open) void query.refetch(); }}>{open ? 'Hide retained prerequisites' : 'Read retained prerequisites'}</button>
    {open ? query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : query.isPending || query.isFetching ? <Loading text="Checking retained prerequisite access…" /> : query.data ? <PrerequisiteObservations observations={query.data.selection.prerequisites.map((acceptance) => ({ workItemId: acceptance.work.id, status: 'accepted', acceptance }))} data={data} /> : null : null}
  </div>;
}

export function WorkPrerequisites({ work, data, onPropose }: { work: WorkItem; data: EngagementData; onPropose: () => void }) {
  const query = useWorkReadiness(work);
  const required = requiresPrerequisiteReview(work);
  return <section className="detail-section"><div className="detail-section-heading"><h3>Prerequisites</h3><button className="text-button" disabled={!mayProposeDependencies(work, data)} onClick={onPropose}>Propose dependency change</button></div>
    {!required ? <p className="section-empty">No prerequisites selected.</p> : query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : !query.authorityReady || !query.isFetchedAfterMount || !query.data ? <Loading text="Checking prerequisites…" /> : <><p className="field-help">{query.data.status === 'ready' ? 'Prerequisite acceptances verified. Starting remains explicit.' : query.data.status === 'invalid-plan' ? 'These prerequisites need an accepted dependency plan before fresh execution.' : 'Waiting for verified customer acceptance of prerequisite work.'}</p><PrerequisiteObservations observations={query.data.prerequisites} data={data} />{work.dependencyPlanBinding ? <p className="field-help">Reviewed dependency plan <code>{work.dependencyPlanBinding.revisionId}</code> · business plan v{work.planRevision}</p> : null}</>}
    {!mayProposeDependencies(work, data) ? <p className="field-help">Ordering changes require proposed, blocked, or rework status and selected accepted business conditions. Ready work first needs an explicit move to Blocked.</p> : null}
    <RetainedPrerequisite binding={work.prerequisiteBinding} data={data} />
  </section>;
}

export function WorkStartReview({ work, data, status, onClose, onRecorded, refresh }: { work: WorkItem; data: EngagementData; status: 'ready' | 'running'; onClose: () => void; onRecorded: () => void; refresh: () => Promise<void> }) {
  const [viewedRevision] = useState(work.revision);
  const [pending, setPending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const review = usePrerequisiteReview(work, data);
  const stale = work.revision !== viewedRevision;
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (pending || attempted || stale || !review.allowed) return;
    setPending(true); setAttempted(true); setError('');
    try { await api(`/api/work-items/${work.id}`, { method: 'PATCH', body: { expectedRevision: viewedRevision, status, ...prerequisiteCommand(review) } }); await refresh(); if (mounted.current) onRecorded(); }
    catch (cause) { if (mounted.current) setError(`${errorMessage(cause)} Close and refresh work before reviewing another start.`); }
    finally { if (mounted.current) setPending(false); }
  }
  return <Modal title="Review prerequisites before starting" description={status === 'ready' ? 'Make this exact work revision Ready after reviewing its accepted prerequisites. Execution still requires current authority, capacity and runtime configuration.' : 'Move this work to In progress after reviewing its prerequisites. This status action does not invoke an agent provider.'} onClose={onClose}><form className="stack-form" onSubmit={(event) => { void submit(event); }}><h3>{work.title}</h3><PrerequisiteReview review={review} work={work} data={data} disabled={pending || attempted || stale} />{stale ? <ErrorNotice message="The work changed during this review. Close and inspect its current revision." /> : null}{error ? <ErrorNotice message={error} /> : null}<div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Cancel</button><button className="button primary" disabled={pending || attempted || stale || !review.allowed}>{pending ? 'Recording…' : status === 'ready' ? 'Make Ready' : 'Mark In progress'}</button></div></form></Modal>;
}
