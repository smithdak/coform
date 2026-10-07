import { z } from 'zod';
import { ActorSchema, MembershipSchema, ScopeSchema } from '../../packages/contracts/src/index.js';
import { boundedResponse, type ProductTransport } from '../provider-setup/plan.js';
import { AuthoritySchema, digest, SetupReadinessSchema, type DocumentProviderSetupRequest } from './schema.js';

/** Every read uses the selected product origin and the current ordinary OIDC
 * cookie. Neither a setup file nor an aggregate allowance grants execution. */
export async function documentSetupAuthority(request: DocumentProviderSetupRequest, cookie: string, transport: ProductTransport = fetch) {
  if (!/^coform_session=[A-Za-z0-9_-]{16,256}$/.test(cookie)) throw new Error('A single current product session cookie is required');
  const get = async (path: string): Promise<unknown> => {
    const response = await transport(`${request.apiOrigin}${path}`, { method: 'GET', headers: { Cookie: cookie, Origin: request.apiOrigin }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (response.status !== 200) throw new Error('Current setup authorization could not be verified');
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(await boundedResponse(response, 1_000_000))) as unknown;
  };
  const session = z.object({ actor: ActorSchema, memberships: z.array(MembershipSchema) }).parse(await get('/api/session'));
  if (session.actor.id !== request.ownerId || session.actor.kind !== 'human') throw new Error('Setup requires the selected current human administrator');
  const authorities = [];
  for (const binding of request.bindings) {
    const base = `/api/engagements/${encodeURIComponent(binding.scope.engagementId)}`;
    const settings = z.object({ scope: ScopeSchema, agents: z.array(z.object({ actor: ActorSchema, membership: MembershipSchema })) }).parse(await get(`${base}/agent-configuration`));
    const readiness = SetupReadinessSchema.parse(await get(`${base}/document-provider-setup`));
    if (digest(settings.scope) !== digest(binding.scope) || digest(readiness.scope) !== digest(binding.scope)) throw new Error('The exact generated engagement scope must match');
    const owner = session.memberships.find(row => row.actorId === request.ownerId && row.role === 'admin' && !row.revokedAt && digest(row.scope) === digest(binding.scope));
    if (!owner) throw new Error('Current administrator membership is required in every selected engagement');
    const agents = binding.agentIds.map(id => {
      const row = settings.agents.find(row => row.actor.id === id && row.actor.kind === 'agent' && row.membership.actorId === id && row.membership.role === 'agent' && !row.membership.revokedAt && digest(row.membership.scope) === digest(binding.scope));
      if (!row || !row.membership.channelIds.some(id => owner.channelIds.includes(id))) throw new Error('Each selected agent must have current membership and a shared administrator channel');
      return row.membership;
    });
    if (!readiness.eligibleForFirstRegistration || readiness.configured || readiness.budget.currency !== request.provider.currency || readiness.budget.limitMinor !== 0 || readiness.budget.activeReservations !== 0) throw new Error('First registration requires an unconfigured, idle engagement with a zero monetary allowance in the selected currency');
    authorities.push({ owner, agents, readiness });
  }
  return AuthoritySchema.parse(authorities);
}
