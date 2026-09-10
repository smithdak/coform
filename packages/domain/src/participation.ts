import type { ParticipationPolicy, ParticipationTrigger } from '@coform/contracts';
import { invariant } from './errors.js';

export function authorizeParticipation(policy: ParticipationPolicy, trigger: ParticipationTrigger): void {
  invariant(policy.enabled && policy.channelId === trigger.channelId, 'PARTICIPATION_DENIED', 'The agent is not subscribed to this room');
  invariant(trigger.source.id !== policy.agentId, 'PARTICIPATION_DENIED', 'An agent cannot trigger itself');
  invariant(
    trigger.designatedResponderId === undefined || trigger.designatedResponderId === policy.agentId,
    'PARTICIPATION_DENIED', 'Another agent is the designated responder',
  );
  invariant(trigger.source.kind !== 'agent' || policy.allowAgentTriggers, 'PARTICIPATION_DENIED', 'Agent replies cannot trigger this subscription');
  invariant(
    Number.isSafeInteger(trigger.causalDepth) && trigger.causalDepth >= 0 && trigger.causalDepth < policy.maxCausalDepth &&
    Number.isSafeInteger(trigger.priorResponseCount) && trigger.priorResponseCount >= 0 && trigger.priorResponseCount < policy.maxResponsesPerRun,
    'PARTICIPATION_DENIED', 'The conversation exhausted its causal depth or response budget',
  );
  invariant(
    (policy.respondToMentions && trigger.mentionedActorIds.includes(policy.agentId)) ||
    (policy.respondToAssignments && trigger.assignedActorId === policy.agentId) ||
    policy.subscribedEventTypes.includes(trigger.eventType),
    'PARTICIPATION_DENIED', 'A mention, assignment, or configured event is required',
  );
}
