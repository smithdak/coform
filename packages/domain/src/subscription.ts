import {
  SubscriptionConnectionObservationSchema, SubscriptionConsentSchema, SubscriptionExecutionBindingSchema,
  subscriptionConsentPayload, type ActorRef, type Scope, type SubscriptionConnectionObservation,
  type SubscriptionConsent, type SubscriptionExecutionBinding, type SubscriptionPurpose,
} from '@coform/contracts';
import { assertScope } from './authorization.js';
import { engineeringDigest } from './engineering.js';
import { instant, invariant } from './errors.js';

export async function bindSubscription(consent: SubscriptionConsent, observation: SubscriptionConnectionObservation, scope: Scope, agent: ActorRef, purpose: SubscriptionPurpose, now: string): Promise<SubscriptionExecutionBinding> {
  const current = SubscriptionConsentSchema.parse(consent);
  const connection = SubscriptionConnectionObservationSchema.parse(observation);
  assertScope(scope, current.scope);
  invariant(current.digest.replace(/^sha256:/, '') === await engineeringDigest(subscriptionConsentPayload(current)), 'IMMUTABLE_VERSION', 'The subscription consent digest does not match its retained authority');
  invariant(current.enabled && instant(current.expiresAt) > instant(now), 'GRANT_DENIED', 'The subscription owner consent is disabled or expired');
  invariant(agent.kind === 'agent' && agent.id === current.agentId && purpose === current.purpose, 'GRANT_DENIED', 'The subscription consent belongs to another agent or purpose');
  invariant(connection.status === 'ready' && connection.planUsageEnabled && JSON.stringify(connection.connection) === JSON.stringify(current.connection), 'GRANT_DENIED', 'The selected subscription connection is unavailable or its authority changed');
  return SubscriptionExecutionBindingSchema.parse({
    version: 1, provider: 'openai', authentication: 'chatgpt-plan', connection: current.connection,
    consentId: current.id, consentRevision: current.revision, consentDigest: current.digest,
    scope: current.scope, agentId: current.agentId, purpose: current.purpose, model: current.model,
    limits: current.limits, expiresAt: current.expiresAt,
  });
}

export async function assertSubscriptionBinding(consent: SubscriptionConsent, observation: SubscriptionConnectionObservation, binding: SubscriptionExecutionBinding, scope: Scope, agent: ActorRef, purpose: SubscriptionPurpose, now: string): Promise<void> {
  const expected = await bindSubscription(consent, observation, scope, agent, purpose, now);
  invariant(JSON.stringify(SubscriptionExecutionBindingSchema.parse(binding)) === JSON.stringify(expected), 'GRANT_DENIED', 'This execution no longer has the exact admitted subscription consent and connection authority');
}
