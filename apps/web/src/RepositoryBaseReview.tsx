import { useId, useRef, useState, type FormEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Actor, WorkItem } from '@coform/contracts';
import type { DeliveryJob } from '@coform/delivery';
import { api, errorMessage } from './api';
import { ErrorNotice } from './components';
import { useEngineering } from './engineering-api';

export function RepositoryBaseReview({ job, work, actor, refresh, onNotice }: {
  job: DeliveryJob; work: WorkItem | undefined; actor: Actor; refresh: () => Promise<void>; onNotice: (value: string) => void;
}) {
  const query = useEngineering(job.scope.engagementId); const client = useQueryClient();
  const [reviewing, setReviewing] = useState(false); const [reason, setReason] = useState('');
  const [reviewedKey, setReviewedKey] = useState('');
  const [objective, setObjective] = useState(work?.objective ?? ''); const [pending, setPending] = useState(false); const [error, setError] = useState('');
  const reasonId = useId(); const objectiveId = useId(); const reasonField = useRef<HTMLTextAreaElement>(null);
  const region = useRef<HTMLElement>(null);
  const repository = query.data?.repositories.find(value => value.id === job.repositoryId && value.revision === job.repositoryRevision);
  const canAdopt = job.kind === 'integrate' && job.status === 'succeeded' && job.integrationReceipt && repository?.baseCommit === job.integrationReceipt.baseCommit;
  const canRework = job.status === 'blocked' && job.integrationConflict && repository?.baseAdoption && repository.baseCommit !== job.baseCommit && work?.status === 'verifying';
  const selectionKey = JSON.stringify([job.revision, work?.revision, repository?.baseCommit, repository?.baseAdoption]);
  const stale = reviewing && reviewedKey !== selectionKey;
  async function submit(event: FormEvent) {
    event.preventDefault(); if (pending || stale || !repository || actor.kind !== 'human' || !reason.trim() || (!canAdopt && !canRework)) return;
    setPending(true); setError('');
    try {
      if (canAdopt) await api(`/api/engineering/repositories/${encodeURIComponent(repository.id)}/adopt-base`, { method: 'POST', body: {
        repositoryRevision: repository.revision, expectedBaseCommit: repository.baseCommit, expectedAdoption: repository.baseAdoption ?? null, integrationJobId: job.id, reason: reason.trim(),
      } });
      else if (canRework && work) await api(`/api/delivery/jobs/${encodeURIComponent(job.id)}/rework-integration`, { method: 'POST', body: {
        expectedRevision: job.revision, expectedWorkRevision: work.revision, expectedAdoption: repository.baseAdoption, objective: objective.trim(), reason: reason.trim(),
      } });
      setReviewing(false); await Promise.all([client.invalidateQueries({ queryKey: ['engineering', job.scope.engagementId] }), refresh()]);
      onNotice(canAdopt ? 'The reviewed integration is now the base for new engineering requests.' : 'Conflict rework recorded. Review and request a fresh engineering attempt.');
      requestAnimationFrame(() => (region.current?.querySelector<HTMLElement>('a') ?? region.current)?.focus());
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  if (query.isPending) return <p role="status">Checking the reviewed engineering base…</p>;
  if (query.error) return <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} />;
  if (!repository) return <p className="field-help">The current engineering base is unavailable under your repository and source access.</p>;
  return <section ref={region} tabIndex={-1} className="repository-base-review" aria-label="Reviewed engineering base">
    <h4>Base for new engineering work</h4><code>{repository.baseCommit}</code>
    {repository.baseAdoption ? <p>A human adopted a confirmed integration as this base. New attempts retain that exact decision.</p> : <p>This base comes from the operator’s repository registration.</p>}
    {job.integrationConflict && !repository.baseAdoption ? <p>Open the confirmed integration that advanced this branch and review it as the next engineering base before requesting conflict rework.</p> : null}
    {actor.kind === 'human' && (canAdopt || canRework) ? reviewing ? <form className="stack-form integration-withdrawal" onSubmit={event => { void submit(event); }}>
      {canRework ? <label htmlFor={objectiveId}>Updated engineering objective<textarea id={objectiveId} required maxLength={20_000} disabled={pending} value={objective} onChange={event => setObjective(event.target.value)} /><span className="field-help">Describe the intended result on the reviewed base, including how conflicting changes should be handled.</span></label> : <p>Adopt the confirmed candidate <code>{job.integrationReceipt!.candidateCommit}</code> for future engineering requests. Existing attempts and delivery decisions retain their original base.</p>}
      <label htmlFor={reasonId}>Reason for this base review<textarea ref={reasonField} id={reasonId} required maxLength={2000} disabled={pending} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <p>{canRework ? 'This creates a new work revision. A fresh engineering request, build, verification and integration decision are still required.' : 'This records the next source base. It does not start execution or accept the business outcome.'}</p>
      <div className="form-actions"><button type="button" className="button secondary" disabled={pending} onClick={() => setReviewing(false)}>Cancel review</button><button className="button primary" disabled={pending || stale || !reason.trim() || Boolean(canRework && !objective.trim())}>{pending ? 'Recording…' : canAdopt ? 'Adopt confirmed integration' : 'Record conflict rework'}</button></div>
    </form> : <button type="button" className="button secondary" onClick={() => { setReviewedKey(selectionKey); setReviewing(true); requestAnimationFrame(() => reasonField.current?.focus()); }}>{canAdopt ? 'Review as next engineering base' : 'Review conflict rework'}</button> : null}
    {stale ? <><ErrorNotice message="The work or reviewed repository base changed while this review was open. Close this review and inspect the current version before submitting." />{!canAdopt && !canRework ? <button type="button" className="button secondary" onClick={() => setReviewing(false)}>Close review</button> : null}</> : null}
    {work?.status === 'rework' ? <p><Link to="/" search={{ engagement: job.scope.engagementId, channel: '', view: 'code' }} hash={`engineering=${encodeURIComponent(work.id)}`}>Prepare a fresh engineering candidate</Link></p> : null}
    {error ? <ErrorNotice message={error} /> : null}
  </section>;
}
