import { ActorSchema, AgencyContextSchema, MembershipSchema, type ActorRef, type AgencyContext, type Channel, type Membership, type Scope } from '@coform/contracts';
import { sameScope } from '@coform/domain';
import { getEntity, listEntities, type SqlConnection } from '@coform/persistence';
import { WorkspaceManagementError } from './workspace-management.js';

/** Captured once under the caller's authority transaction, then included in its immutable context digest. */
export async function agencyContextForActor(sql: SqlConnection, selected: ActorRef, scope: Scope, channelId?: string) {
  if (selected.kind !== 'agent') return undefined;
  const memberships = (await listEntities<Membership>(sql, 'membership', scope.engagementId)).filter(member => sameScope(member.scope, scope) && member.role === 'agent' && !member.revokedAt).map(member => MembershipSchema.parse(member));
  const matching = memberships.filter(member => member.actorId === selected.id);
  if (matching.length !== 1) throw new WorkspaceManagementError(403, 'AGENT_CONTEXT_UNAVAILABLE', 'The assigned agent’s current engagement membership is unavailable.');
  const permission = matching[0]!;
  const rooms = (await listEntities<Channel>(sql, 'channel', scope.engagementId)).filter(room => (!channelId || room.id === channelId) && sameScope(room.scope, scope) && !room.archivedAt && permission.channelIds.includes(room.id) && room.memberIds.includes(selected.id));
  async function describe(member: Membership) {
    const actor = ActorSchema.parse(await getEntity(sql, 'actor', member.actorId));
    if (actor.kind !== 'agent') throw new WorkspaceManagementError(403, 'AGENT_CONTEXT_UNAVAILABLE', 'The assigned team identity is unavailable.');
    return { id: actor.id, name: actor.name, responsibility: actor.role, membershipRevision: member.revision };
  }
  const visible = (member: Membership) => rooms.some(room => member.channelIds.includes(room.id) && room.memberIds.includes(member.actorId));
  const assignment = permission.agencyTeam;
  const parent = assignment?.level === 'specialist' ? memberships.find(member => member.actorId === assignment.leadActorId && member.agencyTeam?.level === 'lead' && member.agencyTeam.department === assignment.department && visible(member)) : undefined;
  const reports = assignment?.level === 'lead' ? memberships.filter(member => member.agencyTeam?.level === 'specialist' && member.agencyTeam.leadActorId === selected.id && member.agencyTeam.department === assignment.department && visible(member)) : [];
  if (reports.length > 100) throw new WorkspaceManagementError(409, 'AGENT_CONTEXT_LIMIT', 'This department exceeds the supported team context limit.');
  const selectedReports = reports.sort((a, b) => a.actorId.localeCompare(b.actorId)).slice(0, 40);
  return AgencyContextSchema.parse({ agent: await describe(permission), ...(assignment ? { assignment } : {}), ...(parent ? { lead: await describe(parent) } : {}), specialists: await Promise.all(selectedReports.map(describe)), omittedSpecialists: reports.length - selectedReports.length, coordination: 'propose-reviewed-delegation-only' });
}

/** Revalidate the captured role view without granting its reader any new access. */
export async function assertAgencyContextCurrent(sql: SqlConnection, recorded: AgencyContext | undefined, actor: ActorRef, scope: Scope, channelId?: string) {
  if (!recorded) return; // Historical contexts predating the optional role snapshot.
  if (recorded.agent.id !== actor.id || JSON.stringify(AgencyContextSchema.parse(recorded)) !== JSON.stringify(await agencyContextForActor(sql, actor, scope, channelId))) throw new WorkspaceManagementError(403, 'AGENT_CONTEXT_CHANGED', 'The captured agency role or team access changed. Review the work before a new execution.');
}

/** Historical attribution survives the author's departure. Named peers remain
 * protected by the current reader's membership and both channel ACL halves. */
export async function assertAgencyContextReadable(sql: SqlConnection, recorded: AgencyContext | undefined, actor: ActorRef, scope: Scope, reader: ActorRef = actor) {
  if (!recorded) return;
  const parsed = AgencyContextSchema.parse(recorded);
  const permissions = (await listEntities<Membership>(sql, 'membership', scope.engagementId)).filter(member => sameScope(member.scope, scope) && !member.revokedAt);
  const own = permissions.filter(member => member.actorId === reader.id && (reader.kind === 'agent' ? member.role === 'agent' : reader.kind === 'service' ? member.role === 'service' : !['agent', 'service'].includes(member.role)));
  if (actor.kind !== 'agent' || parsed.agent.id !== actor.id || own.length !== 1) throw new WorkspaceManagementError(403, 'AGENT_CONTEXT_UNAVAILABLE', 'The captured team context is no longer available.');
  const rooms = (await listEntities<Channel>(sql, 'channel', scope.engagementId)).filter(room => sameScope(room.scope, scope) && !room.archivedAt && own[0]!.channelIds.includes(room.id) && room.memberIds.includes(reader.id));
  for (const named of [...parsed.specialists, ...(parsed.lead ? [parsed.lead] : [])]) {
    if (!permissions.some(member => member.role === 'agent' && member.actorId === named.id && rooms.some(room => member.channelIds.includes(room.id) && room.memberIds.includes(member.actorId)))) throw new WorkspaceManagementError(403, 'AGENT_CONTEXT_UNAVAILABLE', 'A captured team participant is no longer in the authorized team view.');
  }
}
