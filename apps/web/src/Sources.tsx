import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SourceImportSchema, type ArtifactVersion, type GitHubSourceBinding, type SourceImport } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { ArtifactContent } from './ArtifactPreview';
import { verifiedArtifact } from './artifact-content';
import { dateTime, ErrorNotice, Loading } from './components';
import './sources.css';

export type PublicSourceBinding = Omit<GitHubSourceBinding, 'credentialEnv' | 'audience'> & { credentialConfigured: boolean; revoked: boolean };
type SourceSnapshot = { bindings: PublicSourceBinding[]; sources: SourceImport[] };
type Search = { matches: Array<{ source: SourceImport; artifactVersionId: string; digest: string; excerpt: string }> };
export const sourceBindingReady = (binding: PublicSourceBinding) => binding.enabled && !binding.revoked && binding.credentialConfigured;

export function SourceIdentity({ source }: { source: SourceImport }) {
  return <div className="source-identity"><strong>{source.path}</strong><span>{source.owner}/{source.repository}</span><code title={source.commit}>Commit {source.commit.slice(0, 12)}</code><time dateTime={source.importedAt}>Imported {dateTime(source.importedAt)}</time></div>;
}

function SourceReader({ id, data, onClose }: { id: string; data: EngagementData; onClose: () => void }) {
  const query = useQuery({ queryKey: ['source-reader', data.scope, id], gcTime: 0, queryFn: async ({ signal }) => {
    const response = await api<{ source: unknown; artifact: unknown }>(`/api/sources/${encodeURIComponent(id)}`, { signal });
    const source = SourceImportSchema.parse(response.source);
    const artifact = await verifiedArtifact(response.artifact, source.artifactVersionId, data.scope);
    if (source.id !== id || artifact.sourceImportId !== id || source.digest !== artifact.digest) throw new Error('This source differs from the selected immutable version. Refresh the source list.');
    return { source, artifact };
  } });
  return <section className="source-reader" aria-label="Imported source reader"><div className="source-reader-heading"><h4>Imported reference</h4><button type="button" className="button secondary" onClick={onClose}>Close reference</button></div>
    {query.isPending ? <Loading text="Checking source access…" /> : query.error ? <ErrorNotice message={errorMessage(query.error)} retry={() => { void query.refetch(); }} /> : <>
      <SourceIdentity source={query.data.source} /><p className="field-help">Reference material. Importing it does not accept requirements, execute instructions, or establish external authorship.</p>
      <ArtifactContent artifact={query.data.artifact} />
      <details><summary>Exact source identity</summary><dl><dt>Repository ID</dt><dd>{query.data.source.repositoryId}</dd><dt>Commit</dt><dd><code>{query.data.source.commit}</code></dd><dt>Git blob</dt><dd><code>{query.data.source.blob}</code></dd><dt>Content fingerprint</dt><dd><code>{query.data.source.digest}</code></dd></dl></details>
    </>}
  </section>;
}

export function Sources({ data, administrator }: { data: EngagementData; administrator: boolean }) {
  const client = useQueryClient(); const endpoint = `/api/engagements/${encodeURIComponent(data.engagement.id)}/sources`;
  const list = useQuery({ queryKey: ['sources', data.scope], queryFn: ({ signal }) => api<SourceSnapshot>(endpoint, { signal }), gcTime: 0 });
  const [bindingId, setBindingId] = useState(''); const [path, setPath] = useState(''); const [commit, setCommit] = useState('');
  const [query, setQuery] = useState(''); const [searched, setSearched] = useState(''); const [opened, setOpened] = useState('');
  const [pending, setPending] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [revoking, setRevoking] = useState<{ kind: 'source' | 'binding'; id: string; label: string }>(); const [reason, setReason] = useState('');
  const binding = list.data?.bindings.find(value => value.id === bindingId);
  const search = useQuery({ queryKey: ['source-search', data.scope, searched], queryFn: ({ signal }) => api<Search>(`${endpoint}/search?q=${encodeURIComponent(searched)}`, { signal }), enabled: searched.length >= 2, gcTime: 0 });
  async function refresh() { await Promise.all([list.refetch(), client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }), client.invalidateQueries({ queryKey: ['source-search'] }), client.invalidateQueries({ queryKey: ['artifact-preview'] })]); }
  async function importSource(event: React.FormEvent) {
    event.preventDefault(); setPending(true); setError(''); setNotice('');
    try {
      const result = await api<{ source: SourceImport; artifact: ArtifactVersion }>(`${endpoint}/github`, { method: 'POST', body: { bindingId, path, commit } });
      await refresh(); setOpened(result.source.id); setNotice('The exact reference is available in task inputs. Requirements and delivery decisions remain separate.');
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  async function revoke(event: React.FormEvent) {
    event.preventDefault(); if (!revoking) return;
    setPending(true); setError(''); setNotice('');
    try {
      await api(`/api/${revoking.kind === 'source' ? 'sources' : 'source-bindings'}/${encodeURIComponent(revoking.id)}/revoke`, { method: 'POST', body: { reason } });
      setOpened(''); setSearched(''); setRevoking(undefined); setReason(''); await refresh(); setNotice('Source access was revoked. Dependent results require current source access before they can be read or published.');
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <div className="sources-settings">
    <header className="settings-section-header"><h3>Sources</h3><p>Bring an exact Markdown reference from an approved GitHub repository into {data.engagement.name}.</p></header>
    <p className="field-help">Your installation administrator configures repository access and allowed files. Credentials stay in the private installation. GitHub must be available to confirm access when a source is read or used.</p>
    {list.isPending ? <Loading text="Loading authorized sources…" /> : list.error ? <ErrorNotice message={errorMessage(list.error)} retry={() => { void list.refetch(); }} /> : <>
      {list.data.bindings.length ? <><form className="source-import-form" onSubmit={event => { void importSource(event); }}>
        <label htmlFor="source-binding">Repository<select id="source-binding" required disabled={pending} value={bindingId} onChange={event => { setBindingId(event.target.value); setPath(''); }}><option value="">Choose an approved repository</option>{list.data.bindings.map(item => <option key={item.id} value={item.id} disabled={!sourceBindingReady(item)}>{item.name}{!item.enabled || item.revoked ? ' · Access revoked' : !item.credentialConfigured ? ' · Credential needed' : ''}</option>)}</select></label>
        <label htmlFor="source-path">Markdown file<select id="source-path" required disabled={pending || !binding} value={path} onChange={event => setPath(event.target.value)}><option value="">Choose an allowed file</option>{binding?.paths.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <label htmlFor="source-commit">Full Git commit<input id="source-commit" required minLength={40} maxLength={40} pattern="[a-f0-9]{40}" spellCheck={false} autoCapitalize="none" autoComplete="off" disabled={pending} value={commit} onChange={event => setCommit(event.target.value)} aria-describedby="source-commit-help" /></label><p id="source-commit-help" className="field-help">Use the exact 40-character commit ID. Each selected version is retained; importing a newer commit preserves earlier references.</p>
        <button className="button primary" disabled={pending || !binding || !sourceBindingReady(binding) || !path || !/^[a-f0-9]{40}$/.test(commit)}>{pending ? 'Working…' : 'Import reference'}</button>
      </form>{administrator ? <details className="source-binding-controls"><summary>Manage repository source access</summary><ul>{list.data.bindings.map(item => <li key={item.id}><span>{item.name}</span>{item.revoked || !item.enabled ? <span>Access revoked</span> : <button type="button" className="button secondary" disabled={pending} onClick={() => { setReason(''); setRevoking({ kind: 'binding', id: item.id, label: item.name }); }}>Revoke repository access</button>}</li>)}</ul></details> : null}</> : <p>No GitHub source is configured for your audience. Ask your installation administrator to connect a repository and select allowed Markdown files.</p>}
      <section aria-label="Imported reference list"><h4>Imported references</h4><p>Only versions you can currently access appear here.</p><ul className="source-list">{list.data.sources.map(source => <li key={source.id}><SourceIdentity source={source} /><div className="source-actions"><button type="button" className="button secondary" onClick={() => setOpened(source.id)}>Read reference</button>{administrator ? <button type="button" className="button secondary" disabled={pending} onClick={() => { setReason(''); setRevoking({ kind: 'source', id: source.id, label: `${source.path} at ${source.commit.slice(0, 12)}` }); }}>Revoke this version</button> : null}</div></li>)}</ul>{!list.data.sources.length ? <p>No imported references are currently available.</p> : null}</section>
      <form className="source-search-form" onSubmit={event => { event.preventDefault(); setSearched(query.trim()); }}><label htmlFor="source-search">Search imported references<input id="source-search" type="search" required minLength={2} maxLength={200} value={query} onChange={event => setQuery(event.target.value)} /></label><button className="button secondary" disabled={query.trim().length < 2}>Search references</button></form>
      {searched ? search.isPending ? <Loading text="Checking source access and searching…" /> : search.error ? <ErrorNotice message={errorMessage(search.error)} retry={() => { void search.refetch(); }} /> : <section aria-label="Source search results"><h4>Matching references</h4>{search.data?.matches.length ? <ul className="source-list">{search.data.matches.map(match => <li key={match.source.id}><SourceIdentity source={match.source} /><p>{match.excerpt}</p><button className="button secondary" type="button" onClick={() => setOpened(match.source.id)}>Read matching reference</button></li>)}</ul> : <p>No currently authorized reference matches this search.</p>}</section> : null}
    </>}
    {revoking ? <form className="source-revocation" onSubmit={event => { void revoke(event); }}><h4>Revoke access to {revoking.label}</h4><p>This preserves immutable history and blocks future access through dependent results. Reimporting the same version cannot undo this decision.</p><label htmlFor="source-revoke-reason">Reason for revocation<textarea id="source-revoke-reason" required maxLength={1000} value={reason} disabled={pending} onChange={event => setReason(event.target.value)} /></label><div className="source-actions"><button className="button secondary" type="button" disabled={pending} onClick={() => setRevoking(undefined)}>Keep access</button><button className="button primary" disabled={pending || !reason.trim()}>Revoke source access</button></div></form> : null}
    {error ? <ErrorNotice message={error} /> : null}{notice ? <p role="status">{notice}</p> : null}
    {opened ? <SourceReader key={opened} id={opened} data={data} onClose={() => setOpened('')} /> : null}
  </div>;
}
