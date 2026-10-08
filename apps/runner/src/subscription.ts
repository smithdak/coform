import { ScopeSchema, SubscriptionExecutionBindingSchema, type ActorRef, type Scope, type SubscriptionExecutionBinding, type SubscriptionPurpose } from '@coform/contracts';
import type { SubscriptionWorker } from '@coform/subscription-worker';

export function assertRunnerSubscription(worker: SubscriptionWorker | undefined, raw: SubscriptionExecutionBinding, scope: Scope | undefined, actor: ActorRef | undefined, purpose: SubscriptionPurpose) {
  const binding = SubscriptionExecutionBindingSchema.parse(raw);
  if (!worker || !scope || actor?.kind !== 'agent' || actor.id !== binding.agentId || purpose !== binding.purpose || JSON.stringify(ScopeSchema.parse(scope)) !== JSON.stringify(binding.scope)) throw new Error('The subscription execution does not match this worker, scope, agent or purpose.');
  worker.assertBinding(binding);
}
