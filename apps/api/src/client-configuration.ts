import { createHash, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import { CreateClientSchema, type Actor, type ActorRef, type Channel, type Membership, type Scope } from '@coform/contracts';
import { assertHumanAdministrator, defaultAgencyTeam } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type Database, type SqlConnection } from '@coform/persistence';
import { provisionAgencyTeam } from './agency-team.js';
import { WorkspaceManagementError } from './workspace-management.js';

type Environment = { Variables: { actor: Actor } };
type Services = {
  database: Database;
  entity<T extends { scope: Scope }>(sql: SqlConnection, kind: string, id: string, actor: ActorRef, write?: boolean): Promise<T>;
  membership(sql: SqlConnection, actor: ActorRef, scope: Scope, write?: boolean): Promise<Membership>;
  command<T>(context: Context<Environment>, scope: Scope, payload: unknown, action: (sql: SqlConnection, actor: Actor) => Promise<T>, precondition?: (sql: SqlConnection) => Promise<void>): Promise<T>;
  parse<T>(context: Context<Environment>, schema: z.ZodType<T>, maxBytes?: number): Promise<T>;
};

/** A client starts with its own people, channels and idle team; no execution authority is copied. */
export function registerClientConfiguration(app: Hono<Environment>, services: Services) {
  const { database, entity, membership, command, parse } = services;
  app.post('/api/engagements/:id/clients', async context => {
    const owner = context.get('actor');
    const source = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), owner, true);
    const input = await parse(context, CreateClientSchema, 4096);
    // Stable across a lost-response retry, so current destination access can be
    // checked before the command layer returns its retained receipt.
    const identity = createHash('sha256').update(JSON.stringify([source.scope, owner.id, context.req.header('Idempotency-Key')])).digest('hex');
    const scope: Scope = { organizationId: source.scope.organizationId, workspaceId: source.scope.workspaceId, clientId: `client-${identity}`, clientSpaceId: `space-${identity}`, engagementId: `eng-${identity}` };
    return context.json(await command(context, source.scope, input, async (sql, actor) => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`client-create:${scope.workspaceId}`]);
      const engagements = (await listEntities<{ id: string; scope: Scope; clientName: string }>(sql, 'engagement')).filter(value => value.scope.workspaceId === scope.workspaceId && value.scope.organizationId === scope.organizationId);
      if (engagements.some(value => value.scope.clientId === scope.clientId)) throw new WorkspaceManagementError(409, 'CLIENT_ALREADY_EXISTS', 'This client already exists. Open it from the client switcher.');
      if (new Set(engagements.map(value => value.scope.clientId)).size >= 100) throw new WorkspaceManagementError(409, 'CLIENT_LIMIT', 'This workspace has reached its limit of 100 clients.');
      if (engagements.some(value => typeof value.clientName === 'string' && value.clientName.toLowerCase() === input.clientName.toLowerCase())) throw new WorkspaceManagementError(409, 'CLIENT_NAME_TAKEN', 'A client in this workspace already uses that name.');
      await putEntity(sql, 'client', { id: scope.clientId, organizationId: scope.organizationId, name: input.clientName }, true);
      await putEntity(sql, 'engagement', { id: scope.engagementId, scope, name: input.engagementName, clientName: input.clientName, description: '' }, true);
      const createdAt = new Date().toISOString();
      const channels: Channel[] = ['general', 'discovery', 'design', 'engineering', 'releases'].map(name => ({ id: `channel-${randomUUID()}`, scope, name, description: '', visibility: 'internal', memberIds: [actor.id], revision: 1, createdAt }));
      for (const channel of channels) await putEntity(sql, 'channel', channel, true);
      await putEntity(sql, 'membership', { id: `membership-${randomUUID()}`, actorId: actor.id, scope, role: 'admin', channelIds: channels.map(value => value.id), revision: 1 } satisfies Membership, true);
      // Only this newly created empty scope bypasses existing-channel history fencing.
      const team = await provisionAgencyTeam(sql, { scope, owner: actor, definition: defaultAgencyTeam, channels, channelMembersChanged: async () => {} });
      await appendEvent(sql, { type: 'engagement.created', scope, aggregateId: scope.engagementId, payload: { actorId: actor.id } });
      return { scope, clientName: input.clientName, engagementName: input.engagementName, teamDefinitionId: defaultAgencyTeam.id, createdAgentCount: team.created.length };
    }, async sql => {
      assertHumanAdministrator(owner, await membership(sql, owner, source.scope, true));
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [scope.engagementId]);
      if (await getEntity(sql, 'engagement', scope.engagementId)) assertHumanAdministrator(owner, await membership(sql, owner, scope, true));
    }), 201);
  });
}
