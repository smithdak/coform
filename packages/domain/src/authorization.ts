import type {
  ActorRef, Channel, ExecutionGrant, Membership, Scope, ToolInvocation,
} from '@coform/contracts';
import { instant, invariant } from './errors.js';

const scopeKeys = ['organizationId', 'workspaceId', 'clientId', 'clientSpaceId', 'engagementId'] as const;

export function sameScope(left: Scope, right: Scope): boolean {
  return scopeKeys.every((key) => left[key] === right[key]);
}

export function assertScope(expected: Scope, actual: Scope): void {
  invariant(sameScope(expected, actual), 'SCOPE_MISMATCH', 'The resource belongs to a different engagement or client');
}

export function sameActor(left: ActorRef, right: ActorRef): boolean {
  return left.id === right.id && left.kind === right.kind;
}

export function assertMembership(
  actor: ActorRef,
  memberships: readonly Membership[],
  scope: Scope,
  channelId?: string,
): Membership {
  const member = memberships.find((candidate) =>
    candidate.actorId === actor.id && sameScope(candidate.scope, scope) &&
    candidate.revokedAt === undefined &&
    (channelId === undefined || candidate.channelIds.includes(channelId)),
  );
  invariant(member, 'ACCESS_DENIED', 'Current membership in this resource scope is required');
  invariant(
    (actor.kind === 'human' && ['admin', 'member', 'guest'].includes(member.role)) ||
    (actor.kind === 'agent' && member.role === 'agent') ||
    (actor.kind === 'service' && member.role === 'service'),
    'ACCESS_DENIED',
    'The membership role does not authorize this actor kind',
  );
  return member;
}

export function assertChannelAccess(
  actor: ActorRef,
  memberships: readonly Membership[],
  channel: Channel,
): Membership {
  const member = assertMembership(actor, memberships, channel.scope, channel.id);
  invariant(channel.memberIds.includes(actor.id), 'ACCESS_DENIED', 'Channel membership is required');
  invariant(
    member.role !== 'guest' || channel.visibility === 'client',
    'ACCESS_DENIED',
    'Client guests cannot access an internal channel',
  );
  return member;
}

export function assertHumanAdministrator(actor: ActorRef, membership: Membership): void {
  invariant(
    actor.kind === 'human' && membership.actorId === actor.id &&
    membership.role === 'admin' && membership.revokedAt === undefined,
    'ACCESS_DENIED',
    'A current human administrator must authorize membership changes',
  );
}

export function assertGrant(grant: ExecutionGrant, request: ToolInvocation, now: string): void {
  assertScope(grant.scope, request.scope);
  invariant(sameActor(grant.actor, request.actor), 'GRANT_DENIED', 'This grant belongs to another actor');
  invariant(grant.revokedAt === undefined, 'GRANT_DENIED', 'The execution grant was revoked');
  invariant(instant(grant.expiresAt) > instant(now), 'GRANT_DENIED', 'The execution grant expired');
  invariant(
    grant.revocationGeneration === request.grantGeneration,
    'GRANT_DENIED', 'The execution grant generation is stale',
  );
  invariant(grant.operations.includes(request.operation), 'GRANT_DENIED', 'This operation is outside the grant');
  invariant(grant.targetIds.includes(request.targetId), 'GRANT_DENIED', 'This target is outside the grant');
  invariant(grant.environments.includes(request.environment), 'GRANT_DENIED', 'This environment is outside the grant');
  invariant(
    Number.isSafeInteger(request.estimatedCostMinor) && request.estimatedCostMinor >= 0 &&
    request.estimatedCostMinor <= grant.maxCostMinor &&
    Number.isSafeInteger(request.estimatedRuntimeSeconds) && request.estimatedRuntimeSeconds >= 0 &&
    request.estimatedRuntimeSeconds <= grant.maxRuntimeSeconds,
    'GRANT_DENIED', 'The requested operation exceeds the grant resource limits',
  );
}

/** Only the control plane can issue a child grant; an agent cannot create one by mentioning a peer. */
export function assertDelegatedGrant(parent: ExecutionGrant, child: ExecutionGrant, issuer: ActorRef, now: string): void {
  assertScope(parent.scope, child.scope);
  invariant(sameActor(issuer, parent.issuedBy) && issuer.kind !== 'agent', 'GRANT_DENIED', 'Delegation requires the mandate issuer');
  invariant(sameActor(child.issuedBy, issuer), 'GRANT_DENIED', 'Child grant must retain issuer attribution');
  invariant(parent.revokedAt === undefined && child.revokedAt === undefined, 'GRANT_DENIED', 'Revoked grants cannot delegate');
  invariant(instant(parent.expiresAt) > instant(now), 'GRANT_DENIED', 'An expired parent grant cannot delegate');
  invariant(
    child.parentGrantId === parent.id && child.delegationDepth === parent.delegationDepth + 1 &&
    child.delegationDepth <= parent.maxDelegationDepth && child.maxDelegationDepth <= parent.maxDelegationDepth,
    'GRANT_DENIED', 'Delegation exceeds the allowed tree depth',
  );
  invariant(
    child.operations.every((operation) => parent.operations.includes(operation)) &&
    child.targetIds.every((target) => parent.targetIds.includes(target)) &&
    child.environments.every((environment) => parent.environments.includes(environment)),
    'GRANT_DENIED', 'Delegation cannot expand targets, environments, or operations',
  );
  invariant(
    child.maxCostMinor <= parent.maxCostMinor && child.maxRuntimeSeconds <= parent.maxRuntimeSeconds &&
    instant(child.expiresAt) <= instant(parent.expiresAt) && instant(child.expiresAt) > instant(now),
    'GRANT_DENIED', 'Delegation cannot expand the parent resource or expiry limits',
  );
}

export interface AudienceSource {
  scope: Scope;
  audience: readonly string[];
}

export function assertPublishAudience(scope: Scope, recipientIds: readonly string[], sources: readonly AudienceSource[]): void {
  invariant(recipientIds.length > 0, 'AUDIENCE_MISMATCH', 'The publication audience must be explicit');
  for (const source of sources) {
    assertScope(scope, source.scope);
    invariant(
      recipientIds.every((recipient) => source.audience.includes(recipient)),
      'AUDIENCE_MISMATCH',
      'A source is restricted from one or more publication recipients',
    );
  }
}
