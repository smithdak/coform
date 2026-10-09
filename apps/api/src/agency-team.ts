import { randomUUID } from 'node:crypto';
import { ActorSchema, AgencyTeamDefinitionSchema, ChannelSchema, MembershipSchema, type Actor, type AgencyTeamDefinition, type Channel, type Membership, type Scope } from '@coform/contracts';
import { assertHumanAdministrator, sameScope } from '@coform/domain';
import { appendEvent, getEntity, listEntities, putEntity, type SqlConnection } from '@coform/persistence';
import { WorkspaceManagementError } from './workspace-management.js';

const refuse = (code: string, message: string): never => { throw new WorkspaceManagementError(409, code, message); };

/** Caller holds its transaction and engagement write lock. No runtime, policy, budget or mandate is created. */
export async function provisionAgencyTeam(sql: SqlConnection, input: { scope: Scope; owner: Actor; definition: AgencyTeamDefinition; channels?: Channel[]; channelMembersChanged(sql: SqlConnection, channel: Channel, owner: Actor, added: Actor[]): Promise<void> }) {
  const { scope, owner } = input;
  const definition = AgencyTeamDefinitionSchema.parse(input.definition);
  const permissions = (await listEntities<Membership>(sql, 'membership', scope.engagementId)).filter(value => sameScope(value.scope, scope)).map(value => MembershipSchema.parse(value));
  let ownerPermission = permissions.find(value => value.actorId === owner.id && !value.revokedAt);
  if (!ownerPermission) throw new WorkspaceManagementError(403, 'ADMIN_REQUIRED', 'A current human administrator must add this client’s team.');
  assertHumanAdministrator(owner, ownerPermission);
  const allChannels = (await listEntities<Channel>(sql, 'channel', scope.engagementId)).map(value => ChannelSchema.parse(value));
  const originalChannels = new Map(allChannels.map(room => [room.id, room]));
  if (input.channels?.some(value => !sameScope(value.scope, scope) || !allChannels.some(current => current.id === value.id))) refuse('TEAM_CHANNEL_CHANGED', 'The selected team channels changed. Refresh and review them.');
  const retained = permissions.filter(value => value.agencyTeam?.definitionId === definition.id);
  const byRole = new Map<string, Membership>();
  for (const permission of retained) {
    const assignment = permission.agencyTeam!;
    if (byRole.has(assignment.roleId)) refuse('TEAM_ROLE_CONFLICT', 'This team has conflicting retained role assignments. Review them before adding defaults.');
    byRole.set(assignment.roleId, permission);
  }
  const activeActors = new Map<string, Actor>();
  for (const permission of permissions.filter(value => value.role === 'agent' && !value.revokedAt)) {
    const actor = ActorSchema.parse(await getEntity(sql, 'actor', permission.actorId));
    if (actor.kind !== 'agent') refuse('TEAM_ACTOR_INVALID', 'An agent membership has a conflicting identity.');
    activeActors.set(actor.id, actor);
  }
  const missing = definition.roles.filter(role => !byRole.has(role.id));
  if (activeActors.size + missing.length > 100) refuse('AGENT_LIMIT', 'This team would exceed the engagement’s limit of 100 active agents.');
  for (const role of missing) if ([...activeActors.values()].some(actor => actor.name.toLowerCase() === role.name.toLowerCase())) refuse('AGENT_NAME_TAKEN', `An existing agent already uses ${role.name}. Rename it before adding this team; existing agents are never adopted automatically.`);
  // Retained assignments and revoked memberships are historical authority. Never repair/re-enable them through provisioning.
  for (const role of definition.roles) {
    const permission = byRole.get(role.id); if (!permission) continue;
    const assignment = permission.agencyTeam!;
    if (permission.role !== 'agent' || assignment.department !== role.department || assignment.level !== role.level || assignment.platform !== role.platform) refuse('TEAM_ROLE_CHANGED', 'An existing role differs from this definition. Add a distinct reviewed team instead of overwriting it.');
    if (role.level === 'specialist' && assignment.leadActorId !== byRole.get(role.leadRoleId!)?.actorId) refuse('TEAM_LEAD_CHANGED', 'A retained specialist has a different department lead. Review its team assignment.');
  }
  const rooms = new Map<string, Channel>();
  const neededNames = [...new Set(missing.flatMap(role => role.channelNames))];
  for (const name of neededNames) {
    const matches = allChannels.filter(room => room.name.toLowerCase() === name.toLowerCase());
    if (matches.length > 1) refuse('TEAM_CHANNEL_CONFLICT', `More than one channel is named ${name}. Review the channels first.`);
    let room = matches[0];
    if (room && (!sameScope(room.scope, scope) || room.archivedAt || room.visibility !== 'internal' || !room.memberIds.includes(owner.id) || !ownerPermission.channelIds.includes(room.id))) throw new WorkspaceManagementError(403, 'TEAM_CHANNEL_UNAVAILABLE', `The ${name} channel must be active, internal and accessible to you before adding this team.`);
    if (!room) {
      room = ChannelSchema.parse({ id: `channel-${randomUUID()}`, scope, name, description: 'Internal agency team collaboration', visibility: 'internal', memberIds: [owner.id], revision: 1, createdAt: new Date().toISOString() });
      await putEntity(sql, 'channel', room, true); allChannels.push(room);
      ownerPermission = MembershipSchema.parse({ ...ownerPermission, revision: ownerPermission.revision + 1, channelIds: [...ownerPermission.channelIds, room.id] });
      await putEntity(sql, 'membership', ownerPermission);
      await appendEvent(sql, { type: 'channel.created', scope, aggregateId: room.id, payload: { channelId: room.id } });
    }
    rooms.set(name.toLowerCase(), room);
  }
  const created: Actor[] = []; const memberships: Membership[] = [];
  for (const role of [...missing.filter(role => role.level === 'lead'), ...missing.filter(role => role.level === 'specialist')]) {
    const lead = role.leadRoleId ? byRole.get(role.leadRoleId) : undefined;
    if (role.level === 'specialist' && (!lead || lead.revokedAt || !activeActors.has(lead.actorId))) refuse('TEAM_LEAD_UNAVAILABLE', 'A department lead is inactive. Adding defaults cannot restore its access; review that team first.');
    const agent = ActorSchema.parse({ id: `agent-${randomUUID()}`, kind: 'agent', name: role.name, role: role.responsibility, availability: 'idle' });
    const channelIds = role.channelNames.map(name => rooms.get(name.toLowerCase())!.id);
    const permission = MembershipSchema.parse({ id: `membership-${randomUUID()}`, scope, actorId: agent.id, role: 'agent', channelIds, revision: 1,
      agencyTeam: { definitionId: definition.id, definitionVersion: definition.version, roleId: role.id, department: role.department, level: role.level, ...(lead ? { leadActorId: lead.actorId } : {}), ...(role.platform ? { platform: role.platform } : {}) } });
    await putEntity(sql, 'actor', agent, true); await putEntity(sql, 'membership', permission, true);
    for (const name of role.channelNames) {
      const room = rooms.get(name.toLowerCase())!;
      const changed = ChannelSchema.parse({ ...room, memberIds: [...room.memberIds, agent.id], revision: (room.revision ?? 1) + 1, updatedAt: new Date().toISOString() });
      await putEntity(sql, 'channel', changed); rooms.set(name.toLowerCase(), changed);
    }
    await appendEvent(sql, { type: 'membership.created', scope, aggregateId: permission.id, payload: { actorId: agent.id, role: 'agent', department: role.department, teamDefinitionId: definition.id, teamRoleId: role.id } });
    activeActors.set(agent.id, agent); byRole.set(role.id, permission); created.push(agent); memberships.push(permission);
  }
  for (const room of rooms.values()) {
    const original = originalChannels.get(room.id);
    if (original) await input.channelMembersChanged(sql, original, owner, created.filter(actor => room.memberIds.includes(actor.id)));
  }
  return { created, memberships, channels: [...rooms.values()], preservedRoleIds: retained.map(value => value.agencyTeam!.roleId), unavailableRoleIds: retained.filter(value => value.revokedAt || !activeActors.has(value.actorId)).map(value => value.agencyTeam!.roleId) };
}
