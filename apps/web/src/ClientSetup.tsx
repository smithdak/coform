import { useId, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ProjectCreatedSchema, type ProjectCreated } from '@coform/contracts';
import { api, type EngagementData, type Session } from './api';
import { sameScope } from '@coform/domain';
import { ErrorNotice } from './components';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';
import './agency-team.css';

type Draft = { engagementName: string };
type Receipt = ProjectCreated;
const empty: Draft = { engagementName: '' };
export function ProjectSetup({ data, actorId }: { data: EngagementData; actorId: string }) {
  const client = useQueryClient(); const id = useId();
  const key = { actorId, engagementId: data.engagement.id, form: 'project-create' };
  const [command] = useState(() => creationRecovery(key, () => workspaceCommand<Draft, Receipt>(empty)));
  const state = useSyncExternalStore(command.subscribe, command.read, command.read);
  const [created, setCreated] = useState<Receipt | null>(null);
  function edit(patch: Partial<Draft>) { creationRecovery(key, () => command); command.edit({ ...state.draft, ...patch }); setCreated(null); }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const done = await command.run({ path: `/api/engagements/${encodeURIComponent(data.engagement.id)}/projects`, method: 'POST', body: state.draft,
      parse: value => {
        const result = ProjectCreatedSchema.parse(value);
        const { scope } = result;
        if (scope.organizationId !== data.scope.organizationId || scope.workspaceId !== data.scope.workspaceId || scope.clientId !== data.scope.clientId || scope.clientSpaceId !== data.scope.clientSpaceId || scope.engagementId === data.scope.engagementId || result.engagementName !== state.draft.engagementName.trim()) throw new Error('The project receipt differs from the selected client or requested project.');
        return result;
      }, refresh: async () => {
        const session = await client.fetchQuery<Session>({ queryKey: ['session'], queryFn: () => api('/api/session'), staleTime: 0 });
        const saved = command.read().intent?.saved;
        if (!saved || session.actor.id !== actorId || !session.memberships?.some(member => member.actorId === actorId && !member.revokedAt && member.role === 'admin' && sameScope(member.scope, saved.scope))) throw new Error('Current access to the created project could not be confirmed.');
      } });
    if (done) { setCreated(command.read().intent!.saved!); command.clear(empty); releaseCreationRecovery(key, command); window.dispatchEvent(new Event('coform:session-updated')); }
  }
  const locked = state.pending || Boolean(state.intent);
  return <section className="team-invitations project-setup" aria-labelledby={`${id}-title`}><h4 id={`${id}-title`}>Add a project</h4>
    <p>Keep this workspace’s existing client and create another project with its own Digital Strategy, Design and Engineering team.</p>
    <p>You start as its only human member, with twelve idle agents. Invite people separately; messages, permissions, credentials, execution allowances and consent are not copied.</p>
    <form onSubmit={event => { void save(event); }}>
      <label htmlFor={`${id}-name`}>Project name<input id={`${id}-name`} name="engagementName" required maxLength={120} disabled={locked} value={state.draft.engagementName} onChange={event => edit({ engagementName: event.target.value })} /></label>
      <button className="button primary" disabled={state.pending || !state.draft.engagementName.trim()}>{state.pending ? 'Creating project…' : state.intent ? 'Retry project request' : 'Create project and team'}</button>
    </form>
    {state.error ? <ErrorNotice message={state.error} /> : null}
    {created ? <p role="status">{created.engagementName} is ready for {created.clientName} with {created.createdAgentCount} idle agents. <a href={`/?engagement=${encodeURIComponent(created.scope.engagementId)}&view=overview`}>Open {created.engagementName}</a></p> : null}
  </section>;
}
