import { useId, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import type { Actor, ArtifactVersion, WorkItem } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { ArtifactReadingContent } from './ArtifactPreview';
import { verifiedArtifact } from './artifact-content';
import { dateTime, ErrorNotice, Modal } from './components';
import './artifact-comparison.css';

export interface CandidateSelection { expectedRevision: number; artifactVersionId: string; expectedArtifactDigest: string; reason: string }

/** Both panes resolve their own authorized immutable bytes; opening a comparison never changes work. */
export function ArtifactComparison({ work, data, actor, locked, onClose, onSelect }: {
  work: WorkItem; data: EngagementData; actor: Actor; locked: boolean;
  onClose: () => void; onSelect: (selection: CandidateSelection) => void;
}) {
  const versions = data.artifacts.filter(artifact => artifact.workItemId === work.id).sort((a, b) => b.revision - a.revision || b.createdAt.localeCompare(a.createdAt));
  const [leftId, setLeft] = useState(work.artifactVersionId ?? versions[0]?.id ?? '');
  const [rightId, setRight] = useState(versions.find(artifact => artifact.id !== leftId)?.id ?? '');
  const [reviewedRevision, setReviewedRevision] = useState(work.revision);
  const [selectedId, setSelected] = useState(''); const [reason, setReason] = useState(''); const [confirmed, setConfirmed] = useState(false);
  const prefix = useId();
  const stale = reviewedRevision !== work.revision;
  const selected = [leftId, rightId].map(id => versions.find(artifact => artifact.id === id));
  const queries = useQueries({ queries: selected.map(expected => ({
    queryKey: ['artifact-comparison', actor.id, data.scope, expected?.id, expected?.digest],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      if (!expected) throw new Error('This version is no longer available.');
      const response = await api<{ artifact: unknown }>(`/api/artifacts/${encodeURIComponent(expected.id)}`, { signal });
      return verifiedArtifact(response.artifact, expected.id, data.scope, expected);
    }, enabled: Boolean(expected), gcTime: 0, retry: false as const, refetchOnMount: 'always' as const, refetchInterval: 10_000,
  })) });
  const ready = queries.map((query, index) => selected[index] && !query.error && !query.isPending ? query.data : undefined);
  const canChoose = actor.kind === 'human' && !['completed', 'cancelled'].includes(work.status);
  const choice = ready.find(artifact => artifact?.id === selectedId);
  const available = ready.every(Boolean) && leftId !== rightId && !queries.some(query => query.isFetching);
  function change(side: number, value: string) { if (side === 0) setLeft(value); else setRight(value); setSelected(''); setConfirmed(false); }
  return <Modal title={`Compare versions · ${work.title}`} onClose={onClose} className="artifact-comparison-modal">
    <p className="comparison-introduction">Review the exact recorded alternatives. Choosing a version starts its review; independent evidence and a human acceptance decision remain required.</p>
    <div className="artifact-comparison-grid">{[leftId, rightId].map((id, index) => {
      const query = queries[index]!; const artifact = ready[index];
      return <section className="artifact-comparison-pane" key={index} aria-label={index === 0 ? 'First version' : 'Second version'}>
        <label htmlFor={`${prefix}-${index}`}>{index === 0 ? 'First version' : 'Second version'}<select id={`${prefix}-${index}`} value={id} disabled={locked} onChange={event => change(index, event.target.value)}><option value="">Select a version</option>{versions.map(version => <option key={version.id} value={version.id}>Version {version.revision}{version.id === work.artifactVersionId ? ' · Current candidate' : ''} · {dateTime(version.createdAt)}</option>)}</select></label>
        {!selected[index] ? <p role="status">Choose an available version.</p> : query.isPending ? <p role="status">Loading this version…</p> : query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : artifact ? <>
          <p className="comparison-author">{data.members.find(member => member.id === artifact.createdBy.id)?.name ?? 'Former member'} · {artifact.createdBy.kind} · v{artifact.revision}</p>
          <div className="comparison-content"><ArtifactReadingContent key={`${artifact.id}:${artifact.digest}`} artifact={artifact} title={work.title} scope={data.scope} /></div>
          <details className="comparison-identity"><summary>Exact version & review history</summary><p>Artifact <code>{artifact.id}</code></p><p>SHA-256 <code>{artifact.digest}</code></p><p>{data.evidence.filter(evidence => evidence.workItemId === work.id && evidence.artifactVersionId === artifact.id && evidence.artifactDigest === artifact.digest).length} evidence records for these bytes. Only evidence matching the current selected conditions can support acceptance.</p>{(data.decisions ?? []).filter(decision => decision.workItemId === work.id && decision.artifactDigest === artifact.digest).map(decision => <p key={decision.id}>{decision.outcome === 'accepted' ? 'Accepted' : 'Changes requested'} at task revision {decision.workRevision}: {decision.reason}</p>)}</details>
        </> : null}
      </section>;
    })}</div>
    {leftId === rightId && leftId ? <p role="status">Choose two different versions to compare.</p> : ready[0] && ready[1] && ready[0].digest === ready[1].digest ? <p role="status">These versions contain identical bytes. Their original attribution and history are retained separately.</p> : null}
    {stale ? <div className="info-notice" role="status"><p>The task changed while you compared versions. Review its current candidate before choosing.</p><button type="button" className="button secondary" disabled={locked} onClick={() => { setReviewedRevision(work.revision); setSelected(''); setConfirmed(false); }}>Review task revision {work.revision}</button></div> : null}
    {canChoose ? <form className="comparison-selection" onSubmit={event => { event.preventDefault(); if (!available || !choice || stale || locked || !confirmed || !reason.trim() || choice.id === work.artifactVersionId) return; onSelect({ expectedRevision: reviewedRevision, artifactVersionId: choice.id, expectedArtifactDigest: choice.digest, reason: reason.trim() }); }}>
      <fieldset disabled={locked || stale || !available}><legend>Choose the candidate for review</legend><div className="comparison-choices">{[...new Map(ready.filter((artifact): artifact is ArtifactVersion => Boolean(artifact)).map(artifact => [artifact.id, artifact])).values()].map(artifact => <label key={artifact.id}><input type="radio" name={`${prefix}-candidate`} checked={selectedId === artifact.id} disabled={artifact.id === work.artifactVersionId} onChange={() => { setSelected(artifact.id); setConfirmed(false); }} />Version {artifact.revision}{artifact.id === work.artifactVersionId ? ' · Already selected' : ''}</label>)}</div>
        <label htmlFor={`${prefix}-reason`}>Why choose this version?<textarea id={`${prefix}-reason`} required maxLength={20_000} rows={3} value={reason} onChange={event => setReason(event.target.value)} /></label>
        <label className="comparison-confirmation"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />I choose this version for review. Acceptance and release require separate decisions.</label>
        <button className="button primary" disabled={!choice || choice.id === work.artifactVersionId || !reason.trim() || !confirmed}>Select version for review</button>
      </fieldset>
    </form> : <p>Version history is available for review. This task cannot select another candidate in its current state.</p>}
    <div className="form-actions"><button type="button" className="button secondary" onClick={onClose}>Close comparison</button></div>
  </Modal>;
}
