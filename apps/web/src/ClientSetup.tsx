import { useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ScopeSchema, type Scope } from '@coform/contracts';
import { api, type EngagementData, type Session } from './api';
import { sameScope } from '@coform/domain';
import { ErrorNotice } from './components';
import { creationRecovery, releaseCreationRecovery } from './creation-recovery';
import { workspaceCommand } from './workspace-command';
import './agency-team.css';

type Draft = { clientName: string; engagementName: string };
type Receipt = Draft & { scope: Scope; createdAgentCount: number };
const empty: Draft = { clientName: '', engagementName: '' };
export function ClientSetup({ data, actorId }: { data: EngagementData; actorId: string }) {
  const client = useQueryClient();
  const key = { actorId, engagementId: data.engagement.id, form: 'client-create' };
  const [command] = useState(() => creationRecovery(key, () => workspaceCommand<Draft, Receipt>(empty)));
  const state = useSyncExternalStore(command.subscribe, command.read, command.read);
  const [created, setCreated] = useState<Receipt | null>(null);
  function edit(patch: Partial<Draft>) { creationRecovery(key, () => command); command.edit({ ...state.draft, ...patch }); setCreated(null); }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const done = await command.run({ path: `/api/engagements/${encodeURIComponent(data.engagement.id)}/clients`, method: 'POST', body: state.draft,
      parse: value => {
        const result = value as Partial<Receipt>;
        const scope = ScopeSchema.parse(result.scope);
        if (scope.organizationId !== data.scope.organizationId || scope.workspaceId !== data.scope.workspaceId || scope.clientId === data.scope.clientId || typeof result.clientName !== 'string' || typeof result.engagementName !== 'string' || !Number.isInteger(result.createdAgentCount)) throw new Error('The new client receipt is incomplete or belongs to another workspace.');
        return { scope, clientName: result.clientName, engagementName: result.engagementName, createdAgentCount: result.createdAgentCount! };
      }, refresh: async () => {
        const session = await client.fetchQuery<Session>({ queryKey: ['session'], queryFn: () => api('/api/session'), staleTime: 0 });
        const saved = command.read().intent?.saved;
        if (!saved || session.actor.id !== actorId || !session.memberships?.some(member => member.actorId === actorId && !member.revokedAt && member.role === 'admin' && sameScope(member.scope, saved.scope))) throw new Error('Current access to the created client could not be confirmed.');
      } });
    if (done) { setCreated(command.read().intent!.saved!); command.clear(empty); releaseCreationRecovery(key, command); }
  }
  const locked = state.pending || Boolean(state.intent);
  return <section className="team-invitations client-setup" aria-labelledby="client-setup-title"><h4 id="client-setup-title">Add a client</h4>
    <p>Create a separate client with Digital Strategy, Design and Engineering leads and their specialist teams. You start as its only human member; invite its people separately.</p>
    <p>No messages, credentials, execution allowances or consent are copied from this client.</p>
    <form onSubmit={event => { void save(event); }}>
      <label htmlFor="new-client-name">New client name<input id="new-client-name" required maxLength={120} disabled={locked} value={state.draft.clientName} onChange={event => edit({ clientName: event.target.value })} /></label>
      <label htmlFor="new-client-engagement">First engagement name<input id="new-client-engagement" required maxLength={120} disabled={locked} value={state.draft.engagementName} onChange={event => edit({ engagementName: event.target.value })} /></label>
      <button className="button primary" disabled={state.pending || !state.draft.clientName.trim() || !state.draft.engagementName.trim()}>{state.pending ? 'Creating client…' : state.intent ? 'Retry client request' : 'Create client and team'}</button>
    </form>
    {state.error ? <ErrorNotice message={state.error} /> : null}
    {created ? <p role="status">{created.clientName} is ready with {created.createdAgentCount} idle agents. <a href={`/?engagement=${encodeURIComponent(created.scope.engagementId)}&view=overview`}>Open {created.clientName}</a></p> : null}
  </section>;
}
