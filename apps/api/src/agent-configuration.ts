import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { ActorSchema, AgentTeamPlacementSchema, ChannelSchema, EngineeringConfigurationSchema, MembershipSchema, type Actor, type ActorRef, type Channel, type EngineeringConfiguration, type Membership, type Scope } from '@coform/contracts';
import { assertHumanAdministrator, defaultAgencyTeam, sameScope } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { WorkspaceManagementError } from './workspace-management.js';
import { provisionAgencyTeam } from './agency-team.js';

type Environment = { Variables: { actor: Actor } };
type ApiContext = Context<Environment>;
type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean): Promise<T>;
  channel(sql: SqlConnection, id: string, actor: ActorRef, write?: boolean): Promise<Channel>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  command<T>(context: ApiContext, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: ApiContext, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
  channelMembersChanged(sql: SqlConnection, channel: Channel, actor: Actor, added: Actor[]): Promise<void>;
};

/** Human-owned team configuration creates identities and access, never execution grants or provider credentials. */
export function registerAgentConfiguration(app: Hono<Environment>, services: Services, raw?: EngineeringConfiguration) {
  const { database, entity, channel, membership, command, parse } = services;
  const configuration = EngineeringConfigurationSchema.parse(raw ?? { repositories: [], runtimes: [], conformance: [] });
  async function administrator(sql: SqlConnection, actor: Actor, scope: Scope) {
    assertHumanAdministrator(actor, await membership(sql, actor, scope, true));
  }
  async function agents(sql: SqlConnection, scope: Scope) {
    const result: { actor: Actor; membership: Membership }[] = [];
    for (const permission of await listEntities<Membership>(sql, 'membership', scope.engagementId)) {
      if (permission.role !== 'agent' || permission.revokedAt || !sameScope(scope, permission.scope)) continue;
      const actor = await getEntity<Actor>(sql, 'actor', permission.actorId);
      if (actor?.kind === 'agent') result.push({ actor: ActorSchema.parse(actor), membership: MembershipSchema.parse(permission) });
    }
    return result;
  }
  app.get('/api/engagements/:id/agent-configuration', async (context) => database.transaction(async (sql) => {
    await sql.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const actor = context.get('actor');
    const engagement = await entity<{ scope: Scope }>(sql, 'engagement', context.req.param('id'), actor);
    await administrator(sql, actor, engagement.scope);
    return context.json({ scope: engagement.scope, agents: await agents(sql, engagement.scope), defaultTeam: defaultAgencyTeam,
      repositories: configuration.repositories.filter((entry) => sameScope(entry.scope, engagement.scope)),
      runtimes: configuration.runtimes.filter((entry) => sameScope(entry.scope, engagement.scope)),
    });
  }));
  app.post('/api/engagements/:id/agency-team/defaults', async context => {
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ definitionVersion: z.literal(1) }), 1024);
    return context.json(await command(context, engagement.scope, input, async (sql, owner) => provisionAgencyTeam(sql, { scope: engagement.scope, owner, definition: defaultAgencyTeam, channelMembersChanged: services.channelMembersChanged }), async sql => administrator(sql, context.get('actor'), engagement.scope)));
  });
  app.post('/api/engagements/:id/agents', async (context) => {
    const engagement = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), context.get('actor'), true);
    const input = await parse(context, z.strictObject({ name: z.string().trim().min(1).max(120), role: z.string().trim().min(1).max(120), channelIds: z.array(z.string().min(1).max(128)).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, 'Select each channel once'), team: AgentTeamPlacementSchema.optional() }), 20_000);
    return context.json(await command(context, engagement.scope, input, async (sql, owner) => {
      await administrator(sql, owner, engagement.scope);
      const existing = await agents(sql, engagement.scope);
      if (existing.length >= 100) throw new WorkspaceManagementError(409, 'AGENT_LIMIT', 'This engagement already has 100 active agents.');
      if (existing.some((entry) => entry.actor.name.toLowerCase() === input.name.toLowerCase())) throw new WorkspaceManagementError(409, 'AGENT_NAME_TAKEN', 'An active agent in this engagement already uses that name.');
      if (input.team && !existing.some(entry => entry.actor.id === input.team!.leadActorId && entry.membership.agencyTeam?.level === 'lead' && entry.membership.agencyTeam.department === input.team!.department)) throw new WorkspaceManagementError(403, 'TEAM_LEAD_UNAVAILABLE', 'Choose a current department lead in this engagement.');
      const channels: Channel[] = [];
      for (const id of input.channelIds) {
        const room = await channel(sql, id, owner, true);
        if (!sameScope(room.scope, engagement.scope) || room.archivedAt) throw new WorkspaceManagementError(403, 'CHANNEL_UNAVAILABLE', 'Select active channels in this engagement that you can access.');
        channels.push(room);
      }
      const agent = ActorSchema.parse({ id: `agent-${randomUUID()}`, kind: 'agent', name: input.name, role: input.role, availability: 'idle' });
      const permission = MembershipSchema.parse({ id: `membership-${randomUUID()}`, actorId: agent.id, scope: engagement.scope, role: 'agent', channelIds: input.channelIds, revision: 1, ...(input.team ? { agencyTeam: { definitionId: 'custom-specialists', definitionVersion: 1, roleId: agent.id, level: 'specialist', ...input.team } } : {}) });
      await putEntity(sql, 'actor', agent, true); await putEntity(sql, 'membership', permission, true);
      for (const room of channels) await putEntity(sql, 'channel', ChannelSchema.parse({ ...room, revision: (room.revision ?? 1) + 1, memberIds: [...room.memberIds, agent.id], updatedAt: new Date().toISOString() }));
      for (const room of channels) await services.channelMembersChanged(sql, room, owner, [agent]);
      await appendEvent(sql, { type: 'membership.created', scope: engagement.scope, aggregateId: permission.id, payload: { actorId: agent.id, role: 'agent' } });
      return { agent, membership: permission };
    }, async (sql) => { await administrator(sql, context.get('actor'), engagement.scope); }), 201);
  });
}
