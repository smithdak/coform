import { useId, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { z } from 'zod';
import { DEFAULT_REVIEW_POLICY_MODE, ReviewPolicySchema, ReviewPolicyModeSchema, reviewPolicyLabels, DeliverableReviewAssignmentSchema, WorkItemSchema, canonicalReviewPayload, type Actor, type ArtifactVersion, type WorkItem, type ReviewPolicyMode } from '@coform/contracts';
import { assertReviewActor } from '@coform/domain';
import { api, errorMessage, type EngagementData } from './api';
import { ErrorNotice, Loading, dateTime } from './components';
import { creationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';
import './review-policy.css';

const PolicyResponse = z.strictObject({ policy: ReviewPolicySchema.nullable(), defaultMode: ReviewPolicyModeSchema, canConfigure: z.boolean() });
const ReviewsResponse = z.strictObject({ reviews: z.array(z.strictObject({ assignment: DeliverableReviewAssignmentSchema, revoked: z.boolean(), work: WorkItemSchema.optional() })).max(64) });
export function useReviewPolicy(engagementId: string, actorId: string) {
  return useQuery({ queryKey: ['review-policy', engagementId, actorId], queryFn: async () => PolicyResponse.parse(await api(`/api/engagements/${engagementId}/review-policy`)), retry: false, staleTime: 0, refetchOnMount: 'always', refetchInterval: 10_000 });
}
export function useWorkReviews(work: WorkItem, actorId: string) {
  return useQuery({ queryKey: ['work-reviews', work.id, actorId, work.revision], queryFn: async () => ReviewsResponse.parse(await api(`/api/work-items/${work.id}/reviews`)), enabled: Boolean(work.reviewPolicy), retry: false, staleTime: 0, refetchOnMount: 'always', refetchInterval: 10_000 });
}
export function reviewActorAllowed(work: WorkItem, artifact: ArtifactVersion, actor: Pick<Actor, 'id' | 'kind'>): boolean {
  try { assertReviewActor(work, artifact, actor); return actor.kind !== 'service' && artifact.audience.includes(actor.id); } catch { return false; }
}
export function currentReviewAssignment(work: WorkItem, reviews: z.infer<typeof ReviewsResponse> | undefined, actorId?: string) {
  return reviews?.reviews.find(item => !item.revoked && (!actorId || item.assignment.reviewer.id === actorId) && canonicalReviewPayload(item.assignment.targetWork) === canonicalReviewPayload(work));
}
const explanations: Record<ReviewPolicyMode, string> = {
  'independent-agent-or-human': 'An agent or person who did not author, contribute to, or own the implementation reviews the selected conditions.',
  'independent-human': 'A person independent of the author, contributors, and assignee reviews the selected conditions.',
  'any-assigned-reviewer': 'An explicitly assigned agent or person may review, including the author or assignee.',
  none: 'No additional evidence review is required. An authorized person still records an explicit acceptance decision.',
};
function useReviewCommand(actorId: string, engagementId: string, form: string) {
  const [command] = useState(() => creationRecovery({ actorId, engagementId, form }, () => workspaceCommand<null, unknown>(null)));
  return { command, state: useSyncExternalStore(command.subscribe, command.read, command.read) };
}
export function ReviewPolicySettings({ engagementId, actorId }: { engagementId: string; actorId: string }) {
  const query = useReviewPolicy(engagementId, actorId); const id = useId();
  const [draft, setDraft] = useState<{ mode: ReviewPolicyMode; digest: string | null }>(); const [confirmed, setConfirmed] = useState(false); const [notice, setNotice] = useState('');
  const { command, state } = useReviewCommand(actorId, engagementId, 'review-policy');
  const ready = Boolean(query.data && !query.error && !query.isFetching); const data = !query.error ? query.data : undefined;
  const mode = draft?.mode ?? data?.policy?.mode ?? DEFAULT_REVIEW_POLICY_MODE;
  const stale = draft !== undefined && draft.digest !== (data?.policy?.digest ?? null);
  const locked = state.pending || Boolean(state.intent);
  async function save() {
    if (!state.intent && (!ready || !data?.canConfigure || !confirmed || stale)) return;
    const succeeded = await command.run({ path: `/api/engagements/${engagementId}/review-policy`, method: 'POST', body: { mode, expectedPolicyDigest: draft?.digest ?? data?.policy?.digest ?? null }, parse: value => value, refresh: async () => { const result = await query.refetch(); if (result.error) throw result.error; } });
    if (succeeded) { command.clear(null); setDraft(undefined); setConfirmed(false); setNotice('Review policy saved. Existing tasks keep their selected policy until explicitly updated.'); }
  }
  return <section className="review-policy-settings" aria-labelledby={`${id}-title`}><h4 id={`${id}-title`}>Deliverable review policy</h4><p>Choose who may review deliverables in this engagement. Requirement definitions and deployment authorization remain separate human decisions.</p>
    {query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : !data ? <Loading text="Checking review policy…" /> : <>
      <p>Current policy: <strong>{reviewPolicyLabels[data.policy?.mode ?? data.defaultMode]}</strong>{data.policy ? ` · version ${data.policy.revision}` : ' · default for new tasks'}</p>
      <label htmlFor={`${id}-mode`}>Reviewer requirement</label><select id={`${id}-mode`} value={mode} disabled={locked || !data.canConfigure} onChange={event => { setDraft({ mode: ReviewPolicyModeSchema.parse(event.target.value), digest: data.policy?.digest ?? null }); setConfirmed(false); setNotice(''); }}>{ReviewPolicyModeSchema.options.map(value => <option key={value} value={value}>{reviewPolicyLabels[value]}</option>)}</select><p className="field-help">{explanations[mode]}</p>
      {data.canConfigure ? <><label className="review-policy-confirm"><input type="checkbox" checked={confirmed && !stale} disabled={locked || stale} onChange={event => { if (!draft) setDraft({ mode, digest: data.policy?.digest ?? null }); setConfirmed(event.target.checked); }} /><span>Apply this policy to new tasks. Existing decisions keep their original policy.</span></label>{stale ? <p role="status">The policy changed while you were reviewing it. Choose the setting again.</p> : null}<button type="button" className="button primary small" disabled={state.pending || (!state.intent && (!confirmed || stale))} aria-disabled={!ready || undefined} onClick={() => { void save(); }}>{state.pending ? 'Saving…' : state.intent ? 'Retry policy change' : 'Save review policy'}</button></> : <p>Only an engagement administrator can change the default.</p>}
    </>}{state.error ? <ErrorNotice message={state.error} /> : null}{state.intent && !data ? <button className="button secondary small" disabled={state.pending} onClick={() => { void save(); }}>Retry policy change</button> : null}{notice ? <p role="status">{notice}</p> : null}</section>;
}

export function WorkReviewAssignments({ work, data, actor, artifact, refresh, locked = false, query }: { work: WorkItem; data: EngagementData; actor: Actor; artifact?: ArtifactVersion; refresh: () => Promise<void>; locked?: boolean; query: ReturnType<typeof useWorkReviews> }) {
  const policy = useReviewPolicy(work.scope.engagementId, actor.id);
  const { command, state } = useReviewCommand(actor.id, work.scope.engagementId, `review-assignment-command:${work.id}`);
  const [reviewerId, setReviewerId] = useState(''); const [decision, setDecision] = useState<'evidence-only' | 'review-and-decide'>('review-and-decide');
  const [confirmed, setConfirmed] = useState<string>(); const [notice, setNotice] = useState('');
  if (work.documentTask?.kind === 'review-deliverable') return <section className="detail-section"><h3>Assigned deliverable review</h3><p>This task reviews the exact assigned candidate and its accepted conditions. Start explicitly; the normal runtime and allowance checks apply. It records observations, not a new deliverable.</p><p>Each assignment permits one execution. A failed or withdrawn review needs a fresh assignment on the original task.</p>{query.error ? <ErrorNotice message={errorMessage(query.error)} /> : query.data?.reviews.map(({ assignment }) => <Link key={assignment.id} className="button secondary small" to="/" search={{ engagement: work.scope.engagementId, channel: '', view: 'board' }} hash={`work=${encodeURIComponent(assignment.targetWork.id)}`}>Open reviewed task</Link>)}</section>;

  const ready = !query.isFetching && !query.error; const visible = !query.error && query.data !== undefined; const rows = !query.error ? query.data?.reviews ?? [] : [];
  const selected = rows.find(item => item.assignment.reviewer.id === actor.id && !item.revoked && canonicalReviewPayload(item.assignment.targetWork) === canonicalReviewPayload(work));
  const candidates = artifact ? data.members.filter(member => reviewActorAllowed(work, artifact, member)) : [];
  const selection = canonicalReviewPayload({ revision: work.revision, artifact: artifact?.id, policy: work.reviewPolicy?.digest, reviewerId, decision });
  const canAssign = actor.kind === 'human' && artifact && work.reviewPolicy && work.reviewPolicy.mode !== 'none' && ['verifying', 'waiting-for-decision'].includes(work.status);
  const disabled = locked || state.pending || Boolean(state.intent);
  async function run(path: string, body: unknown, message: string) {
    if (!state.intent && (!ready || locked)) return;
    if (await command.run({ path, body, method: 'POST', parse: value => value, refresh: async () => { await refresh(); const result = await query.refetch(); if (result.error) throw result.error; } })) { command.clear(null); setConfirmed(undefined); setNotice(message); }
  }
  return <section className="detail-section work-review-assignments"><h3>Review policy & assignments</h3><p><strong>{work.reviewPolicy ? reviewPolicyLabels[work.reviewPolicy.mode] : 'Historical independent human review'}</strong>{work.reviewPolicy ? ` · version ${work.reviewPolicy.revision}` : ''}</p><p className="field-help">{work.reviewPolicy ? explanations[work.reviewPolicy.mode] : 'This task retains its original review rules. Select the current engagement policy to allow agent review.'}</p>
    {actor.kind === 'human' && !['running', 'completed', 'cancelled'].includes(work.status) && policy.data && !policy.error && (!work.reviewPolicy || policy.data.policy?.digest !== work.reviewPolicy.digest) ? <button className="button secondary small" disabled={disabled} aria-disabled={policy.isFetching || !ready || undefined} onClick={() => { if (policy.isFetching) return; void run(`/api/work-items/${work.id}/review-policy`, { expectedRevision: work.revision, expectedPolicyDigest: policy.data!.policy?.digest ?? null }, 'Current review policy selected. Earlier evidence keeps its original policy.'); }}>Use current engagement policy: {reviewPolicyLabels[policy.data.policy?.mode ?? policy.data.defaultMode]}</button> : null}
    {query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : !visible && work.reviewPolicy ? <Loading text="Checking review assignments…" /> : <>
      {rows.map(({ assignment, revoked, work: child }) => <div className="review-assignment" key={assignment.id}><strong>{data.members.find(member => member.id === assignment.reviewer.id)?.name ?? assignment.reviewer.id} · {assignment.reviewer.kind === 'agent' ? 'Agent' : 'Person'}</strong><p>{revoked ? 'Withdrawn' : child ? child.status.replaceAll('-', ' ') : 'Assigned'} · {assignment.decision === 'review-and-decide' ? 'Review and decide' : 'Evidence only'} · {dateTime(assignment.createdAt)}</p>{canonicalReviewPayload(assignment.targetWork) !== canonicalReviewPayload(work) ? <p className="field-help">Retained for the original task revision and candidate.</p> : null}{child ? <Link className="button secondary small" to="/" search={{ engagement: work.scope.engagementId, channel: '', view: 'board' }} hash={`work=${encodeURIComponent(child.id)}`}>Open review task</Link> : null}{!revoked && actor.kind === 'human' && (!child || !['completed', 'cancelled', 'verifying'].includes(child.status)) ? <button type="button" className="text-button" disabled={disabled} aria-disabled={!ready || undefined} onClick={() => { void run(`/api/reviews/${assignment.id}/revoke`, { expectedDigest: assignment.digest, reason: 'Reviewer assignment withdrawn by the authorized task operator.' }, 'Review withdrawn. Any dispatched attempt is fenced; its accounting remains retained.'); }}>Withdraw review</button> : null}</div>)}
      {selected && selected.assignment.reviewer.kind === 'human' ? <p className="field-help">You are assigned to review this exact candidate. Use Record evidence below.</p> : null}
      {canAssign ? <form className="inline-form" onSubmit={event => { event.preventDefault(); if (!ready || locked || confirmed !== selection || !candidates.some(member => member.id === reviewerId)) return; void run(`/api/work-items/${work.id}/reviews`, { expectedRevision: work.revision, artifactVersionId: artifact!.id, reviewerId, decision }, 'Reviewer assigned. Open an agent review task and explicitly Start when ready.'); }}><fieldset className="work-command-fields" disabled={disabled}><label>Assign reviewer<select required value={reviewerId} onChange={event => { setReviewerId(event.target.value); setConfirmed(undefined); }}><option value="">Choose a person or agent</option>{candidates.map(member => <option value={member.id} key={member.id}>{member.name} · {member.kind === 'agent' ? 'Agent' : 'Person'}</option>)}</select></label><label>Review authority<select value={decision} onChange={event => { setDecision(event.target.value as typeof decision); setConfirmed(undefined); }}><option value="review-and-decide">Review and decide acceptance</option><option value="evidence-only">Record evidence only</option></select></label><p className="field-help">Agent review uses a separate budgeted task. It may accept only after every condition passes, request changes on failed checks, or report inconclusive. It cannot authorize a release or deployment.</p><label className="review-policy-confirm"><input type="checkbox" checked={confirmed === selection} onChange={event => setConfirmed(event.target.checked ? selection : undefined)} /><span>Assign this reviewer to this exact candidate, task revision and review authority.</span></label><button className="button primary small" disabled={!reviewerId || confirmed !== selection} aria-disabled={!ready || undefined}>Assign review</button></fieldset></form> : null}
    </>}{state.error ? <ErrorNotice message={state.error} /> : null}{state.intent ? <button className="button secondary small" disabled={state.pending} onClick={() => { void run('', {}, 'Review change saved.'); }}>{state.pending ? 'Checking…' : 'Retry review change'}</button> : null}{notice ? <p role="status">{notice}</p> : null}
  </section>;
}
