import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DisciplineCitationSourceSchema, type ArtifactVersion, type DisciplineCitation, type DisciplineCitationAddress, type DisciplineCitationSource, type Scope } from '@coform/contracts';
import { api, errorMessage } from './api';
import { dateTime, ErrorNotice } from './components';

const normalized = (value: string) => value.replace(/^sha256:/, '');
export async function verifiedCitationSource(value: unknown, parent: Pick<ArtifactVersion, 'id' | 'digest'>, citation: DisciplineCitation, scope: Scope) {
  const source = DisciplineCitationSourceSchema.parse(value);
  if (source.parentArtifactId !== parent.id || normalized(source.parentArtifactDigest) !== normalized(parent.digest) || Object.keys(scope).some(key => source.scope[key as keyof Scope] !== scope[key as keyof Scope]) || source.citation.kind !== citation.kind || source.citation.id !== citation.id || source.citation.revision !== citation.revision || normalized(source.citation.digest) !== normalized(citation.digest)) throw new Error('The returned source does not match this exact citation. Close it and refresh the deliverable.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source.body));
  const actual = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
  if (actual !== normalized(citation.digest)) throw new Error('The cited source bytes could not be verified. Close it and refresh the deliverable.');
  return source;
}

export function DisciplineCitationReader({ parent, citation, address, scope, onBack, renderContent }: {
  parent: Pick<ArtifactVersion, 'id' | 'digest'>; citation: DisciplineCitation; address: DisciplineCitationAddress; scope: Scope;
  onBack: () => void; renderContent: (source: DisciplineCitationSource) => ReactNode;
}) {
  const query = useQuery({
    queryKey: ['discipline-citation', scope, parent.id, parent.digest, address, citation],
    queryFn: async ({ signal }) => verifiedCitationSource(await api<unknown>(`/api/artifacts/${encodeURIComponent(parent.id)}/citations/${address.section}/${address.claim}/${address.citation}?digest=${encodeURIComponent(parent.digest)}`, { signal }), parent, citation, scope),
    gcTime: 0, retry: false, refetchOnMount: 'always', refetchInterval: 10_000,
  });
  const source = !query.isFetching && !query.error ? query.data : undefined;
  return <section className="discipline-citation-reader" aria-label="Cited source">
    <button autoFocus type="button" className="button secondary" onClick={onBack}>Back to deliverable</button>
    {query.isPending || query.isFetching ? <p role="status">Checking access to this exact source…</p> : query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : source ? <>
      <h3>{source.label}</h3><p className="field-help">{source.citation.kind === 'message' ? 'Recorded message' : 'Immutable artifact'} · revision {source.citation.revision} · <time dateTime={source.createdAt}>{dateTime(source.createdAt)}</time></p>
      <p className="field-help">These are the bytes cited by this deliverable. Reading them does not accept the claim.</p>
      <div className="discipline-citation-content">{renderContent(source)}</div>
      <details className="artifact-reader-details"><summary>Exact citation & original source</summary><dl><dt>Source</dt><dd><code>{source.citation.id}</code></dd><dt>SHA-256 fingerprint</dt><dd><code>{source.citation.digest}</code></dd><dt>Format</dt><dd>{source.mediaType}</dd></dl><pre className="deliverable-code"><code>{source.body}</code></pre></details>
      <button type="button" className="text-button" onClick={() => { void query.refetch(); }}>Check source access again</button>
    </> : null}
  </section>;
}
