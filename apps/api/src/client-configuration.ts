import { createHash, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import { CreateClientSchema, CreateProjectSchema, ProjectCreatedSchema, type Actor, type ActorRef, type Channel, type Membership, type Scope } from '@coform/contracts';
import { assertHumanAdministrator, assertScope, defaultAgencyTeam } from '@coform/domain';
import { appendEvent, getEntity, putEntity, type Database, type SqlConnection } from '@coform/persistence';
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

/** One client per new workspace; projects have separate membership and execution authority. */
export function registerClientConfiguration(app: Hono<Environment>, services: Services) {
  const { database, entity, membership, command, parse } = services;
  app.post('/api/engagements/:id/clients', async context => {
    const owner = context.get('actor');
    const source = await entity<{ scope: Scope }>(database, 'engagement', context.req.param('id'), owner, true);
    await parse(context, CreateClientSchema, 4096);
    assertHumanAdministrator(owner, await membership(database, owner, source.scope, true));
    throw new WorkspaceManagementError(409, 'WORKSPACE_CLIENT_FIXED', 'This workspace keeps its existing client. Add a project for that client instead. Existing client history is unchanged.');
  });
  app.post('/api/engagements/:id/projects', async context => {
    const owner = context.get('actor');
    const source = await entity<{ scope: Scope; clientName: string }>(database, 'engagement', context.req.param('id'), owner, true);
    const input = await parse(context, CreateProjectSchema, 4096);
    // Stable across a lost-response retry, so current destination access can be
    // checked before the command layer returns its retained receipt.
    const identity = createHash('sha256').update(JSON.stringify(['project-create', source.scope, owner.id, context.req.header('Idempotency-Key')])).digest('hex');
    const scope: Scope = { ...source.scope, engagementId: `eng-${identity}` };
    return context.json(await command(context, source.scope, input, async (sql, actor) => {
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`project-create:${scope.organizationId}:${scope.workspaceId}:${scope.clientId}`]);
      const current = await entity<{ scope: Scope; clientName: string }>(sql, 'engagement', source.scope.engagementId, actor, true);
      assertScope(source.scope, current.scope);
      // Bounded by the declared 100-project creation profile. Legacy extra client
      // scopes remain untouched and do not grant access to their projects.
      const engagements = await sql.query<{ id: string; name: string }>("SELECT id,body->>'name' AS name FROM entities WHERE kind='engagement' AND body->'scope'->>'organizationId'=$1 AND body->'scope'->>'workspaceId'=$2 AND body->'scope'->>'clientId'=$3 LIMIT 100", [scope.organizationId, scope.workspaceId, scope.clientId]);
      if (engagements.length >= 100) throw new WorkspaceManagementError(409, 'PROJECT_LIMIT', 'This client has reached its limit of 100 projects.');
      if (engagements.some(value => value.name?.toLowerCase() === input.engagementName.toLowerCase())) throw new WorkspaceManagementError(409, 'PROJECT_NAME_TAKEN', 'A project for this client already uses that name.');
      await putEntity(sql, 'engagement', { id: scope.engagementId, scope, name: input.engagementName, clientName: current.clientName, description: '' }, true);
      const createdAt = new Date().toISOString();
      const channels: Channel[] = ['general', 'discovery', 'design', 'engineering', 'releases'].map(name => ({ id: `channel-${randomUUID()}`, scope, name, description: '', visibility: 'internal', memberIds: [actor.id], revision: 1, createdAt }));
      for (const channel of channels) await putEntity(sql, 'channel', channel, true);
      await putEntity(sql, 'membership', { id: `membership-${randomUUID()}`, actorId: actor.id, scope, role: 'admin', channelIds: channels.map(value => value.id), revision: 1 } satisfies Membership, true);
      // Only this newly created empty scope bypasses existing-channel history fencing.
      const team = await provisionAgencyTeam(sql, { scope, owner: actor, definition: defaultAgencyTeam, channels, channelMembersChanged: async () => {} });
      await appendEvent(sql, { type: 'engagement.created', scope, aggregateId: scope.engagementId, payload: { actorId: actor.id } });
      return ProjectCreatedSchema.parse({ scope, clientName: current.clientName, engagementName: input.engagementName, teamDefinitionId: defaultAgencyTeam.id, createdAgentCount: team.created.length });
    }, async sql => {
      const current = await entity<{ scope: Scope }>(sql, 'engagement', source.scope.engagementId, owner, true); assertScope(source.scope, current.scope);
      assertHumanAdministrator(owner, await membership(sql, owner, source.scope, true));
      await sql.query('SELECT pg_advisory_xact_lock(hashtext($1))', [scope.engagementId]);
      if (await getEntity(sql, 'engagement', scope.engagementId)) assertHumanAdministrator(owner, await membership(sql, owner, scope, true));
    }), 201);
  });
}
