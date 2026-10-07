import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Actor, EngineeringConfiguration, Membership } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { ErrorNotice, Loading } from './components';

type AgentConfiguration = { agents: { actor: Actor; membership: Membership }[]; repositories: EngineeringConfiguration['repositories']; runtimes: EngineeringConfiguration['runtimes'] };
export function AgentSetup({ data }: { data: EngagementData }) {
  const client = useQueryClient();
  const path = `/api/engagements/${encodeURIComponent(data.engagement.id)}`;
  const configuration = useQuery({ queryKey: ['agent-configuration', data.engagement.id], queryFn: () => api<AgentConfiguration>(`${path}/agent-configuration`) });
  const [name, setName] = useState(''); const [role, setRole] = useState(''); const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  async function create(event: React.FormEvent) {
    event.preventDefault(); setPending(true); setError(''); setNotice('');
    try {
      const result = await api<{ agent: Actor }>(`${path}/agents`, { method: 'POST', body: { name, role, channelIds: selected } });
      setName(''); setRole(''); setSelected([]); setNotice(`${result.agent.name} is ready to receive tasks in this engagement.`);
      await Promise.all([configuration.refetch(), client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] })]);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <section className="team-invitations agent-setup" aria-labelledby="agent-setup-title"><h4 id="agent-setup-title">Your engagement agents</h4>
    {configuration.isPending ? <Loading text="Loading engagement agents…" /> : configuration.error ? <ErrorNotice message={errorMessage(configuration.error)} retry={() => { void configuration.refetch(); }} /> : <>
      <p>Create an agent identity, describe its responsibility, and choose the channels it can join. Assigning a task and approving execution remain separate decisions.</p>
      <ul className="invitation-list">{configuration.data.agents.map(({ actor, membership }) => <li key={actor.id}><div><strong>{actor.name}</strong><span>{actor.role}</span><span>{membership.channelIds.map(id => `#${data.channels.find(channel => channel.id === id)?.name ?? 'Unavailable channel'}`).join(', ')}</span></div></li>)}</ul>
      <form onSubmit={event => { void create(event); }}>
        <label htmlFor="agent-setup-name">Agent name<input id="agent-setup-name" required maxLength={120} disabled={pending} value={name} onChange={event => setName(event.target.value)} /></label>
        <label htmlFor="agent-setup-role">Responsibility<input id="agent-setup-role" required maxLength={200} disabled={pending} value={role} placeholder="For example, implement and explain application changes" onChange={event => setRole(event.target.value)} /></label>
        <fieldset disabled={pending}><legend>Agent channels</legend>{data.channels.filter(channel => !channel.archivedAt).map(channel => <label className="invitation-channel" key={channel.id}><input type="checkbox" checked={selected.includes(channel.id)} onChange={event => setSelected(current => event.target.checked ? [...current, channel.id] : current.filter(id => id !== channel.id))} />#{channel.name}</label>)}</fieldset>
        <button className="button primary" disabled={pending || !name.trim() || !role.trim() || !selected.length}>{pending ? 'Creating agent…' : 'Create agent'}</button>
      </form>
      {notice ? <p role="status">{notice}</p> : null}
      <h4>Engineering connections</h4>
      <p>Your installation administrator connects repositories and coding providers for this engagement. Creating an agent does not grant it provider credentials.</p>
      {configuration.data.repositories.length ? <ul className="invitation-list">{configuration.data.repositories.map(repository => <li key={repository.id}><div><strong>{repository.name}</strong><span>Repository available for engineering tasks</span></div></li>)}</ul> : <p>No engineering repository is configured for this engagement.</p>}
      {configuration.data.runtimes.length ? <ul className="invitation-list">{configuration.data.runtimes.map(runtime => <li key={runtime.id}><div><strong>{runtime.mode === 'provider' ? `${runtime.provider!.provider} · ${runtime.provider!.model}` : runtime.mode === 'fixture' ? 'Deterministic fixture' : 'Native account (unavailable in this profile)'}</strong><span>{runtime.enabled ? 'Enabled' : 'Disabled'} · {runtime.id}</span></div></li>)}</ul> : <p>No coding provider is configured for this engagement.</p>}
      <p className="field-help">Configuration does not confirm a working connection. Engineering tasks require the configured runtime’s verification evidence and the engagement’s execution allowance.</p>
    </>}{error ? <ErrorNotice message={error} /> : null}
  </section>;
}
