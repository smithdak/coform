import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PluginCatalogSchema, PluginManifestSchema, type PluginEntry, type PluginManifest } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { ErrorNotice, Loading, Modal } from './components';
import { CreationIntent } from './creation-intent';
import { creationRecovery } from './creation-recovery';
import { CreateWorkModal, type WorkTemplate } from './Work';
import { Sources } from './Sources';
import './plugins.css';

export async function reviewedPlugin(raw: unknown) {
  const manifest = PluginManifestSchema.parse(raw);
  const bytes = new TextEncoder().encode(JSON.stringify(manifest));
  if (bytes.length > 120_000) throw new Error('Choose a plugin package smaller than 120 KB.');
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
  return { manifest, digest };
}
type Reviewed = Awaited<ReturnType<typeof reviewedPlugin>>;
type Recovery = { reviewed?: Reviewed | undefined; command?: { intent: CreationIntent<unknown>; description: string; error: string } | undefined };

export function Plugins({ data, actorId }: { data: EngagementData; actorId: string }) {
  const client = useQueryClient(); const endpoint = `/api/engagements/${encodeURIComponent(data.engagement.id)}/plugins`;
  const list = useQuery({ queryKey: ['plugins', actorId, data.scope], queryFn: async ({ signal }) => PluginCatalogSchema.parse(await api(endpoint, { signal })), gcTime: 0 });
  const [recovery] = useState(() => creationRecovery<Recovery>({ actorId, engagementId: data.engagement.id, form: 'plugins' }, () => ({})));
  const [reviewed, setReviewed] = useState(recovery.reviewed);
  const [pending, setPending] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [template, setTemplate] = useState<WorkTemplate>(); const [sources, setSources] = useState(false);
  const locked = pending || Boolean(recovery.command);
  async function review(manifest: unknown) {
    if (locked) return; setPending(true); setError(''); setNotice('');
    try { const value = await reviewedPlugin(manifest); recovery.reviewed = value; setReviewed(value); }
    catch (cause) { setError(`This package could not be reviewed: ${errorMessage(cause)}`); }
    finally { setPending(false); }
  }
  async function loadFile(file: File | undefined) {
    if (!file || locked) return;
    if (file.size > 120_000) { setError('Choose a plugin JSON package smaller than 120 KB.'); return; }
    try { await review(JSON.parse(await file.text()) as unknown); }
    catch { setError('This file is not valid plugin JSON.'); }
  }
  async function resolve(command: NonNullable<Recovery['command']>) {
    setPending(true); setError(''); setNotice('');
    try {
      await command.intent.execute();
      const refreshed = await list.refetch(); if (refreshed.error) throw refreshed.error;
      await Promise.all([client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }), client.invalidateQueries({ queryKey: ['agent-configuration', data.engagement.id] }), client.invalidateQueries({ queryKey: ['session'] })]);
      recovery.command = undefined; recovery.reviewed = undefined; setReviewed(undefined);
      setNotice('Plugin settings saved. Existing work and agent history remain available.');
    } catch (cause) {
      command.error = errorMessage(cause);
      if (!command.intent.uncertain && command.intent.saved === undefined) recovery.command = undefined;
      setError(command.error);
    } finally { setPending(false); }
  }
  async function save(path: string, body: unknown, description: string) {
    if (locked) return;
    const command = { intent: new CreationIntent(path, body), description, error: '' }; recovery.command = command;
    await resolve(command);
  }
  async function install() {
    if (!reviewed) return;
    const current = list.data?.installed.find(item => item.installation.pluginId === reviewed.manifest.id);
    await save(endpoint, { manifest: reviewed.manifest, expectedDigest: reviewed.digest, expectedRevision: current?.installation.revision ?? 0 }, `Install ${reviewed.manifest.name} ${reviewed.manifest.version}`);
  }
  async function configure(item: PluginEntry) {
    await save(`${endpoint}/${encodeURIComponent(item.installation.pluginId)}/configuration`, { expectedRevision: item.installation.revision, enabled: !item.installation.enabled }, `${item.installation.enabled ? 'Disable' : 'Enable'} ${item.version.manifest.name}`);
  }
  function useWorkflow(item: PluginEntry, id: string) {
    const workflow = item.version.manifest.workflows.find(value => value.id === id);
    if (!workflow || !item.installation.enabled) return;
    setTemplate({ id: `${item.installation.id}:${item.version.digest}:${id}`, title: workflow.title,
      objective: `${workflow.objective}\n\nWorkflow: ${item.version.manifest.name} ${item.version.manifest.version} · ${workflow.name}`,
      ...(workflow.documentProfile ? { documentProfile: workflow.documentProfile } : {}) });
  }
  function downloadExample() {
    const manifest = list.data?.catalog[0]; if (!manifest) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'coform-plugin-example.json'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="plugins-settings" aria-labelledby="plugins-title">
    <header className="settings-section-header"><h3 id="plugins-title">Plugins</h3><p>Customize {data.engagement.name} with agency teams, reusable workflows, and connected tools.</p></header>
    {list.isPending ? <Loading text="Loading client plugins…" /> : list.error ? <ErrorNotice message={errorMessage(list.error)} retry={() => { void list.refetch(); }} /> : <>
      <p>Plugins use this client’s existing permissions and connections. Installing one adds its selected features; tasks still start explicitly.</p>
      <section aria-label="Installed plugins"><h4>Installed for this client</h4>
        {!list.data.installed.length ? <p>No plugins installed yet.</p> : <ul className="plugin-list">{list.data.installed.map(item => <li key={item.installation.id} className="plugin-card">
          <div className="plugin-card-heading"><div><h5>{item.version.manifest.name}</h5><p>{item.version.manifest.version} · {item.installation.enabled ? 'Enabled' : 'Disabled'}</p></div>{list.data.canManage ? <button type="button" className="button secondary small" disabled={locked} onClick={() => { void configure(item); }}>{item.installation.enabled ? 'Disable' : 'Enable'} {item.version.manifest.name}</button> : null}</div>
          <p>{item.version.manifest.description}</p>
          {item.installation.enabled ? <><div className="plugin-actions">{item.version.manifest.workflows.map(workflow => <button key={workflow.id} type="button" className="button secondary small" disabled={locked} onClick={() => useWorkflow(item, workflow.id)}>Use {workflow.name}</button>)}{item.version.manifest.integrations.map(integration => <button type="button" className="button secondary small" key={integration.id} disabled={locked} onClick={() => setSources(true)}>Open {integration.name}</button>)}</div>{item.version.manifest.team ? <p>{item.version.manifest.team.roles.length} agency roles supplied. Manage their membership and assignments in Settings → Agency team.</p> : null}</> : <p>Workflows and tool shortcuts are disabled. Previously created agents and tasks are retained.</p>}
          <details><summary>Installed package</summary><p>Publisher: {item.version.manifest.publisher}</p><code>{item.version.digest}</code><pre>{JSON.stringify(item.version.manifest, null, 2)}</pre></details>
        </li>)}</ul>}
      </section>
      {list.data.canManage ? <>
        <section aria-label="Plugin catalog"><h4>Add a plugin</h4><ul className="plugin-list">{list.data.catalog.map(manifest => <li key={manifest.id} className="plugin-card"><h5>{manifest.name}</h5><p>{manifest.description}</p><button type="button" className="button secondary" disabled={locked} onClick={() => { void review(manifest); }}>Review {manifest.name}</button></li>)}</ul></section>
        <section className="plugin-import" aria-label="Import a plugin"><h4>Bring your own plugin</h4><p>Choose a Coform plugin JSON package. It can define agency roles, workflow briefs, and supported tool integrations.</p><label htmlFor="plugin-file">Plugin package<input id="plugin-file" type="file" accept="application/json,.json" disabled={locked} onChange={event => { void loadFile(event.target.files?.[0]); event.target.value = ''; }} /></label><button type="button" className="text-button" onClick={downloadExample}>Download example package</button><p className="field-help">The current tool adapter supports approved GitHub Markdown references. Packages cannot install executable code, carry credentials, or grant repository access.</p></section>
      </> : <p>A client administrator can install and configure plugins.</p>}
    </>}
    {reviewed ? <section className="plugin-review" aria-label="Review plugin installation"><h4>Review {reviewed.manifest.name} {reviewed.manifest.version}</h4><p>{reviewed.manifest.description}</p><p>Publisher declared by the package: {reviewed.manifest.publisher}</p><ul><li>{reviewed.manifest.team?.roles.length ?? 0} agency roles</li><li>{reviewed.manifest.workflows.length} workflow templates</li><li>{reviewed.manifest.integrations.length} tool integrations using existing authorized connections</li></ul>{reviewed.manifest.team ? <p>Roles: {reviewed.manifest.team.roles.map(role => role.name).join(', ')}. Existing roles and revoked access are preserved.</p> : null}<details><summary>Review full package</summary><pre>{JSON.stringify(reviewed.manifest, null, 2)}</pre><code>{reviewed.digest}</code></details><div className="plugin-actions"><button type="button" className="button secondary" disabled={locked} onClick={() => { recovery.reviewed = undefined; setReviewed(undefined); }}>Cancel installation</button><button type="button" className="button primary" disabled={locked || !list.data?.canManage} onClick={() => { void install(); }}>Install reviewed plugin</button></div></section> : null}
    {recovery.command ? <div role="status" className="info-notice"><strong>{recovery.command.intent.saved !== undefined ? 'Change saved; refresh pending' : 'Plugin change unconfirmed'}</strong><p>{recovery.command.description}</p><button type="button" className="button secondary" disabled={pending} onClick={() => { if (recovery.command) void resolve(recovery.command); }}>{pending ? 'Saving…' : 'Resolve saved request'}</button></div> : null}
    {error ? <ErrorNotice message={error} /> : null}{notice ? <p role="status">{notice}</p> : null}
    {template ? <CreateWorkModal data={data} actorId={actorId} initialTemplate={template} onClose={() => setTemplate(undefined)} onCreated={async work => { await client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }); setTemplate(undefined); setNotice(`Task “${work.title}” was created as a proposal. Select accepted conditions and review it before starting.`); }} /> : null}
    {sources ? <Modal title="Plugin tool: GitHub references" onClose={() => setSources(false)}><Sources data={data} administrator={list.data?.canManage ?? false} /></Modal> : null}
  </section>;
}
