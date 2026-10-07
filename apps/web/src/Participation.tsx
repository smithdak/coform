import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Actor, ParticipationJob, SharedParticipationPolicy } from '@coform/contracts';
import { api, errorMessage, type EngagementData } from './api';
import { ErrorNotice, Loading } from './components';
import './participation.css';

type SharedJob = Pick<ParticipationJob, 'id' | 'agentId' | 'threadId' | 'source' | 'status' | 'summary' | 'createdAt' | 'updatedAt' | 'requestedBy' | 'responseMessageId'>;
type ChannelParticipation = { policies: SharedParticipationPolicy[]; jobs: SharedJob[]; canConfigure: boolean };
function useParticipation(channelId: string) {
  return useQuery({ queryKey: ['participation', channelId], queryFn: () => api<ChannelParticipation>(`/api/channels/${encodeURIComponent(channelId)}/participation`), enabled: Boolean(channelId), refetchInterval: 5000 });
}
function PolicyEditor({ channelId, agent, policy, refresh }: { channelId: string; agent: Actor; policy?: SharedParticipationPolicy; refresh: () => Promise<unknown> }) {
  const [enabled, setEnabled] = useState(policy?.enabled ?? false);
  const [mentions, setMentions] = useState(policy?.respondToMentions ?? true); const [assignments, setAssignments] = useState(policy?.respondToAssignments ?? true);
  const [pending, setPending] = useState(false); const [error, setError] = useState('');
  async function save(event: React.FormEvent) {
    event.preventDefault(); setPending(true); setError('');
    try { await api(`/api/channels/${encodeURIComponent(channelId)}/participation/${encodeURIComponent(agent.id)}`, { method: 'PUT', body: { expectedRevision: policy?.revision ?? 0, enabled, respondToMentions: mentions, respondToAssignments: assignments } }); await refresh(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }
  return <form className="participation-policy" aria-label={`Shared replies from ${agent.name}`} onSubmit={event => { void save(event); }}><h5>{agent.name}</h5><p>{agent.role}</p>
    <label><input type="checkbox" checked={enabled} disabled={pending} onChange={event => setEnabled(event.target.checked)} />Allow automatic shared replies</label>
    <label><input type="checkbox" checked={mentions} disabled={pending} onChange={event => setMentions(event.target.checked)} />When a person mentions this agent</label>
    <label><input type="checkbox" checked={assignments} disabled={pending} onChange={event => setAssignments(event.target.checked)} />When a person assigns a task from this channel</label>
    <button className="button secondary" disabled={pending || enabled && !mentions && !assignments}>{pending ? 'Saving…' : 'Save shared replies'}</button>{error ? <ErrorNotice message={error} /> : null}
  </form>;
}
export function ParticipationSettings({ data }: { data: EngagementData }) {
  const channels = data.channels.filter(channel => !channel.archivedAt && channel.visibility === 'internal');
  const [selected, setSelected] = useState(channels[0]?.id ?? '');
  const channel = channels.find(room => room.id === selected) ?? channels[0];
  const participation = useParticipation(channel?.id ?? '');
  return <section className="participation-settings" aria-labelledby="shared-replies-title"><h4 id="shared-replies-title">Shared agent replies</h4>
    <p>Choose which agents may respond in an internal channel. Each human mention or channel task assignment can produce one response, using the engagement’s provider allowance. Replies discuss work; they do not approve or deliver it.</p>
    <p className="field-help">The shared thread and task description are sent to the configured model provider. Private Work sessions are not included. Changing a policy cancels its pending replies. Provider charges must be reconciled before further spending when their cost is unknown.</p>
    {!channel ? <p>Create an internal channel before enabling shared replies.</p> : <><label htmlFor="participation-channel">Channel<select id="participation-channel" value={channel.id} onChange={event => setSelected(event.target.value)}>{channels.map(room => <option key={room.id} value={room.id}>#{room.name}</option>)}</select></label>
      {participation.isPending ? <Loading text="Loading shared reply policies…" /> : participation.error ? <ErrorNotice message={errorMessage(participation.error)} retry={() => { void participation.refetch(); }} /> : participation.data?.canConfigure ? <>
        {data.members.filter(actor => actor.kind === 'agent' && channel.memberIds.includes(actor.id)).map(agent => { const policy = participation.data.policies.find(entry => entry.agentId === agent.id); return <PolicyEditor key={`${channel.id}:${agent.id}:${policy?.revision ?? 0}`} channelId={channel.id} agent={agent} {...(policy ? { policy } : {})} refresh={() => participation.refetch()} />; })}
        {!data.members.some(actor => actor.kind === 'agent' && channel.memberIds.includes(actor.id)) ? <p>Add an engagement agent to this channel first.</p> : null}
      </> : <p>Your engagement administrator manages shared replies.</p>}
    </>}
  </section>;
}
export function SharedReplyStatus({ channelId, actor, members }: { channelId: string; actor: Actor; members: Actor[] }) {
  const participation = useParticipation(channelId); const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [pending, setPending] = useState<string | null>(null);
  const jobs = participation.data?.jobs.filter(job => job.status !== 'replied').slice(-3) ?? [];
  async function cancel(id: string) { setPending(id); setError(''); setNotice(''); try { const result = await api<{ job: SharedJob }>(`/api/participation/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }); if (result.job.status === 'replied') setNotice('This response was already posted. Any other pending response is a separate request.'); await participation.refetch(); } catch (cause) { setError(errorMessage(cause)); } finally { setPending(null); } }
  if (participation.error) return <aside className="shared-reply-status" aria-label="Shared agent replies"><ErrorNotice message="Shared reply status could not be refreshed." retry={() => { void participation.refetch(); }} /></aside>;
  if (!jobs.length && !error && !notice) return null;
  return <aside className="shared-reply-status" aria-label="Shared agent replies">{jobs.map(job => <div key={job.id}><p><strong>{members.find(member => member.id === job.agentId)?.name ?? 'Agent'}</strong> · {job.status === 'queued' ? 'Waiting' : job.status === 'running' ? 'Responding' : job.status === 'blocked' ? 'Needs attention' : 'Cancelled'}<span>{job.summary}</span></p>{['queued', 'running'].includes(job.status) && (participation.data?.canConfigure || job.requestedBy.id === actor.id) ? <button type="button" className="button secondary" disabled={pending !== null || participation.isFetching} onClick={() => { void cancel(job.id); }} aria-label={`Cancel response from ${members.find(member => member.id === job.agentId)?.name ?? 'agent'}`}>{pending === job.id ? 'Cancelling…' : 'Cancel reply'}</button> : null}</div>)}{notice ? <p role="status">{notice}</p> : null}{error ? <ErrorNotice message={error} /> : null}</aside>;
}
