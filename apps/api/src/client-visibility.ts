import type { Actor, ActorRef, Channel, Membership, Scope } from '@coform/contracts';
import { assertMembership, DomainError, sameScope } from '@coform/domain';
import { listEntities, type SqlConnection } from '@coform/persistence';

export async function assertInternalTeamAccess(sql: SqlConnection, actor: ActorRef, scope: Scope) {
  const permission = assertMembership(actor, await listEntities<Membership>(sql, 'membership', scope.engagementId), scope);
  if (permission.role === 'guest') throw new DomainError('ACCESS_DENIED', 'This resource is available only to the internal engagement team.');
}

/** Guests see current peers in their client rooms, never the engagement roster. */
export function clientWorkspaceProjection(actors: Actor[], memberships: Membership[], channels: Channel[], viewer: Membership) {
  const current = memberships.filter(member => !member.revokedAt && sameScope(member.scope, viewer.scope));
  if (viewer.role !== 'guest') return { members: actors.filter(actor => current.some(member => member.actorId === actor.id)), channels };
  const eligibleIds = new Set(actors.filter(actor => current.some(member => member.actorId === actor.id && (actor.kind === 'human' ? ['admin', 'member', 'guest'].includes(member.role) : actor.kind === member.role))).map(actor => actor.id));
  const visibleChannels = channels.filter(room => room.visibility === 'client' && sameScope(room.scope, viewer.scope) && room.memberIds.includes(viewer.actorId) && viewer.channelIds.includes(room.id)).map(room => ({
    ...room, memberIds: room.memberIds.filter(actorId => eligibleIds.has(actorId) && current.some(member => member.actorId === actorId && member.channelIds.includes(room.id))),
  }));
  const visibleIds = new Set(visibleChannels.flatMap(room => room.memberIds));
  return { members: actors.filter(actor => visibleIds.has(actor.id) && current.some(member => member.actorId === actor.id && (actor.kind === 'human' ? ['admin', 'member', 'guest'].includes(member.role) : actor.kind === member.role))), channels: visibleChannels };
}
