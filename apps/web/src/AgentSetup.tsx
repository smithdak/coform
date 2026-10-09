import { useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ActorSchema, MembershipSchema, type Actor, type AgencyDepartment, type AgencyTeamDefinition, type EngineeringConfiguration, type Membership } from '@coform/contracts';
import { agencyDepartmentNames } from '@coform/domain';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';
import './agency-team.css';
import { CreateWorkModal, type WorkTemplate } from './Work';
import { api, errorMessage, type EngagementData } from './api';
import { ErrorNotice, Loading } from './components';

type AgentConfiguration = { defaultTeam: AgencyTeamDefinition; agents: { actor: Actor; membership: Membership }[]; repositories: EngineeringConfiguration['repositories']; runtimes: EngineeringConfiguration['runtimes'] };
type Draft = { name: string; role: string; selected: string[]; department: AgencyDepartment | ''; leadActorId: string; platform: string };
const emptyDraft: Draft = { name: '', role: '', selected: [], department: '', leadActorId: '', platform: '' };
export function AgentSetup({ data, actorId }: { data: EngagementData; actorId: string }) {
  const client = useQueryClient();
  const path = `/api/engagements/${encodeURIComponent(data.engagement.id)}`;
  const configuration = useQuery({ queryKey: ['agent-configuration', data.engagement.id, actorId], retry: false, queryFn: () => api<AgentConfiguration>(`${path}/agent-configuration`) });
  const recoveryKey = { actorId, engagementId: data.engagement.id, form: 'agency-agent' };
  const defaultsKey = { ...recoveryKey, form: 'agency-defaults' };
  const [command] = useState(() => creationRecovery(recoveryKey, () => workspaceCommand<Draft, { agent: Actor }>(emptyDraft)));
  const [defaults] = useState(() => creationRecovery(defaultsKey, () => workspaceCommand<null, { created: Actor[]; unavailableRoleIds: string[] }>(null)));
  const state = useSyncExternalStore(command.subscribe, command.read, command.read);
  const defaultState = useSyncExternalStore(defaults.subscribe, defaults.read, defaults.read);
  const { name, role, selected, department, leadActorId, platform } = state.draft;
  const pending = state.pending || defaultState.pending;
  const locked = pending || Boolean(state.intent);
  const [notice, setNotice] = useState('');
  const [template, setTemplate] = useState<WorkTemplate>();
  function edit(patch: Partial<Draft>) { creationRecovery(recoveryKey, () => command); command.edit({ ...state.draft, ...patch }); setNotice(''); }
  async function refresh() { await configuration.refetch({ throwOnError: true }); await client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }); }
  async function create(event: React.FormEvent) {
    event.preventDefault(); setNotice('');
    const done = await command.run({ path: `${path}/agents`, method: 'POST', body: { name, role, channelIds: selected, ...(department ? { team: { department, leadActorId, ...(platform.trim() ? { platform: platform.trim() } : {}) } } : {}) }, parse: value => {
      const receipt = value as { agent?: unknown; membership?: unknown }; const agent = ActorSchema.parse(receipt.agent); const membership = MembershipSchema.parse(receipt.membership);
      if (membership.scope.engagementId !== data.engagement.id || membership.actorId !== agent.id) throw new Error('The agent receipt does not match this engagement.');
      return { agent };
    }, refresh });
    if (done) { setNotice(`${command.read().intent!.saved!.agent.name} is ready to receive tasks in this engagement.`); command.clear(emptyDraft); releaseCreationRecovery(recoveryKey, command); }
  }
  async function addDefaults() {
    setNotice(''); creationRecovery(defaultsKey, () => defaults);
    const done = await defaults.run({ path: `${path}/agency-team/defaults`, method: 'POST', body: { definitionVersion: 1 }, parse: value => {
      const receipt = value as { created?: unknown; unavailableRoleIds?: unknown };
      if (!Array.isArray(receipt.created) || !Array.isArray(receipt.unavailableRoleIds) || receipt.unavailableRoleIds.some(id => typeof id !== 'string')) throw new Error('The team receipt is incomplete.');
      return { created: receipt.created.map(actor => ActorSchema.parse(actor)), unavailableRoleIds: receipt.unavailableRoleIds as string[] };
    }, refresh });
    if (done) { const receipt = defaults.read().intent!.saved!; setNotice(`${receipt.created.length} missing agents added. Existing assignments and access were preserved.${receipt.unavailableRoleIds.length ? ' Some retained roles remain inactive; defaults did not restore them.' : ''}`); defaults.clear(null); releaseCreationRecovery(defaultsKey, defaults); }
  }
  const agents = configuration.data?.agents ?? [];
  const leadChoices = agents.filter(entry => entry.membership.agencyTeam?.level === 'lead' && entry.membership.agencyTeam.department === department);
  function agentRow({ actor, membership }: AgentConfiguration['agents'][number]) { return <li key={actor.id}><div><strong>{actor.name}</strong><span>{actor.role}</span>{membership.agencyTeam?.platform ? <span>Platform: {membership.agencyTeam.platform}</span> : null}<span>{membership.channelIds.map(id => `#${data.channels.find(channel => channel.id === id)?.name ?? 'Unavailable channel'}`).join(', ')}</span></div></li>; }
  return <section className="team-invitations agent-setup" aria-labelledby="agent-setup-title"><h4 id="agent-setup-title">Your client’s agency team</h4>
    {configuration.isPending ? <Loading text="Loading engagement agents…" /> : configuration.error ? <ErrorNotice message={errorMessage(configuration.error)} retry={() => { void configuration.refetch(); }} /> : <>
      <p>Department leads coordinate specialist work through reviewed plans and bounded delegation. Execution and delivery keep their existing approval, allowance and permission checks. Creating a team starts no model calls.</p>
      <div className="agency-departments">{(Object.keys(agencyDepartmentNames) as AgencyDepartment[]).map(department => {
        const entries = agents.filter(entry => entry.membership.agencyTeam?.department === department);
        return <section className="agency-department" key={department} aria-label={`${agencyDepartmentNames[department]} team`}><h5>{agencyDepartmentNames[department]}</h5>{entries.length ? <>{entries.filter(entry => entry.membership.agencyTeam?.level === 'lead').map(lead => <div key={lead.actor.id}><p className="field-help">Department lead</p><ul className="invitation-list">{agentRow(lead)}</ul><button type="button" className="text-button" onClick={() => setTemplate({ id: `agency-plan:${lead.actor.id}`, title: `${agencyDepartmentNames[department]} delivery plan`, objective: `Propose a delivery plan for this client’s ${agencyDepartmentNames[department].toLowerCase()} work. Identify current specialists, responsibilities, dependencies, evidence needed and a bounded sequence. Distinguish assumptions and requests for independent review. Do not assign, start or approve other work; delegation requires a separately reviewed mandate and execution allowance.`, assigneeId: lead.actor.id })}>Propose a task for {lead.actor.name}</button><p className="field-help">Specialists reporting to {lead.actor.name}</p><ul className="invitation-list">{entries.filter(entry => entry.membership.agencyTeam?.leadActorId === lead.actor.id).map(agentRow)}</ul></div>)}{entries.some(entry => entry.membership.agencyTeam?.level === 'specialist' && !agents.some(lead => lead.actor.id === entry.membership.agencyTeam?.leadActorId)) ? <><p>These specialists’ lead is currently unavailable.</p><ul className="invitation-list">{entries.filter(entry => entry.membership.agencyTeam?.level === 'specialist' && !agents.some(lead => lead.actor.id === entry.membership.agencyTeam?.leadActorId)).map(agentRow)}</ul></> : null}</> : <p>No department team yet.</p>}</section>;
      })}</div>
      {agents.some(entry => !entry.membership.agencyTeam) ? <><h5>Other engagement agents</h5><ul className="invitation-list">{agents.filter(entry => !entry.membership.agencyTeam).map(agentRow)}</ul></> : null}
      <details className="agency-defaults"><summary>Add missing agency defaults</summary><p>Add the three department leads and nine specialists, using internal general, discovery, design, engineering and releases channels. Existing roles, revoked memberships and channel access stay as they are.</p><button type="button" className="button secondary" disabled={pending || Boolean(state.intent)} onClick={() => { void addDefaults(); }}>{defaultState.pending ? 'Adding defaults…' : defaultState.intent ? 'Retry default team request' : 'Add missing default team'}</button></details>
      <h5>Add an agent or platform specialist</h5>
      <form onSubmit={event => { void create(event); }}>
        <label htmlFor="agent-setup-name">Agent name<input id="agent-setup-name" required maxLength={120} disabled={locked} value={name} onChange={event => edit({ name: event.target.value })} /></label>
        <label htmlFor="agent-setup-role">Responsibility<input id="agent-setup-role" required maxLength={120} disabled={locked} value={role} placeholder="For example, implement and explain application changes" onChange={event => edit({ role: event.target.value })} /></label>
        <label htmlFor="agent-department">Department<select id="agent-department" value={department} disabled={locked} onChange={event => edit({ department: event.target.value as Draft['department'], leadActorId: '', platform: '' })}><option value="">Independent agent</option>{(Object.keys(agencyDepartmentNames) as AgencyDepartment[]).map(value => <option key={value} value={value}>{agencyDepartmentNames[value]}</option>)}</select></label>
        {department ? <><label htmlFor="agent-lead">Department lead<select id="agent-lead" required value={leadActorId} disabled={locked} onChange={event => edit({ leadActorId: event.target.value })}><option value="">Choose a current lead</option>{leadChoices.map(entry => <option key={entry.actor.id} value={entry.actor.id}>{entry.actor.name}</option>)}</select></label>{!leadChoices.length ? <p>Add the default team to establish a department lead first.</p> : null}<label htmlFor="agent-platform">Platform specialty (optional)<input id="agent-platform" maxLength={80} value={platform} disabled={locked} onChange={event => edit({ platform: event.target.value })} placeholder="For example, Shopify or WordPress" /></label><p className="field-help">A specialty describes responsibility. It does not install an integration or grant platform credentials.</p></> : null}
        <fieldset disabled={locked}><legend>Agent channels</legend>{data.channels.filter(channel => !channel.archivedAt).map(channel => <label className="invitation-channel" key={channel.id}><input type="checkbox" checked={selected.includes(channel.id)} onChange={event => edit({ selected: event.target.checked ? [...selected, channel.id] : selected.filter(id => id !== channel.id) })} />#{channel.name}</label>)}</fieldset>
        <button className="button primary" disabled={pending || Boolean(defaultState.intent) || !name.trim() || !role.trim() || !selected.length || Boolean(department && !leadActorId)}>{state.pending ? 'Creating agent…' : state.intent ? 'Retry agent request' : 'Create agent'}</button>
      </form>
      {notice ? <p role="status">{notice}</p> : null}
      <h4>Engineering connections</h4>
      <p>Your installation administrator connects repositories and coding providers for this engagement. Creating an agent does not grant it provider credentials.</p>
      {configuration.data.repositories.length ? <ul className="invitation-list">{configuration.data.repositories.map(repository => <li key={repository.id}><div><strong>{repository.name}</strong><span>Repository available for engineering tasks</span></div></li>)}</ul> : <p>No engineering repository is configured for this engagement.</p>}
      {configuration.data.runtimes.length ? <ul className="invitation-list">{configuration.data.runtimes.map(runtime => <li key={runtime.id}><div><strong>{runtime.mode === 'provider' ? `${runtime.provider!.provider} · ${runtime.provider!.model}` : runtime.mode === 'fixture' ? 'Deterministic fixture' : 'Native account (unavailable in this profile)'}</strong><span>{runtime.enabled ? 'Enabled' : 'Disabled'} · {runtime.id}</span></div></li>)}</ul> : <p>No coding provider is configured for this engagement.</p>}
      <p className="field-help">Configuration does not confirm a working connection. Engineering tasks require the configured runtime’s verification evidence and the engagement’s execution allowance.</p>
      {template ? <CreateWorkModal data={data} actorId={actorId} initialTemplate={template} onClose={() => setTemplate(undefined)} onCreated={async work => { await client.invalidateQueries({ queryKey: ['engagement', data.engagement.id] }); setTemplate(undefined); setNotice(`Task “${work.title}” is a proposal. Select accepted conditions and review a bounded delegation mandate before assigning specialist work.`); }} /> : null}
    </>}{state.error || defaultState.error ? <ErrorNotice message={state.error || defaultState.error} /> : null}
  </section>;
}
