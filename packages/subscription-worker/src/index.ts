import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { IdSchema, ScopeSchema, SubscriptionConnectionRefSchema, SubscriptionConnectionObservationSchema, SubscriptionExecutionBindingSchema, type SubscriptionConnectionRef, type SubscriptionConnectionObservation, type SubscriptionExecutionBinding } from '@coform/contracts';
import { createSubscriptionAuth } from '@coform/subscription-auth';
import { createSubscriptionRuntimes } from '@coform/runtime-subscription';

/** Independent operator selection. API consent can narrow this declaration, never expand it. */
export const SubscriptionWorkerConfigurationSchema = z.strictObject({
  version: z.literal(1),
  connections: z.array(z.strictObject({
    connection: SubscriptionConnectionRefSchema,
    bindings: z.array(z.strictObject({
      scope: ScopeSchema,
      agentIds: z.array(IdSchema).min(1).max(16),
      purposes: z.array(z.enum(['document', 'suggestion', 'participation', 'engineering'])).min(1).max(4),
      models: z.array(z.string().min(1).max(190)).min(1).max(32),
    })).min(1).max(32),
  })).min(1).max(32),
});
export type SubscriptionWorkerConfiguration = z.infer<typeof SubscriptionWorkerConfigurationSchema>;
export type SubscriptionRuntimeSet = ReturnType<typeof createSubscriptionRuntimes>;
export interface SubscriptionWorker {
  assertBinding(binding: SubscriptionExecutionBinding): void;
  observe(connection: SubscriptionConnectionRef): Promise<SubscriptionConnectionObservation>;
  runtimes(input: {
    binding: SubscriptionExecutionBinding;
    deadlineAt: string;
    authorize: () => Promise<void>;
    maxSteps?: number;
    maxResponseBytes?: number;
  }): SubscriptionRuntimeSet;
}

export function assertSubscriptionWorkerBinding(raw: SubscriptionWorkerConfiguration, value: SubscriptionExecutionBinding) {
  const config = SubscriptionWorkerConfigurationSchema.parse(raw);
  const binding = SubscriptionExecutionBindingSchema.parse(value);
  const connection = config.connections.find(entry => JSON.stringify(entry.connection) === JSON.stringify(binding.connection));
  if (!connection?.bindings.some(entry =>
    JSON.stringify(entry.scope) === JSON.stringify(binding.scope) && entry.agentIds.includes(binding.agentId) &&
    entry.purposes.includes(binding.purpose) && entry.models.includes(binding.model))) {
    throw new Error('This subscription connection, scope, agent, purpose or model is not configured on this worker.');
  }
}

/** Every execution receives its own captured authority and fixed deadline. */
export function createSubscriptionWorker(config: {
  declaration: SubscriptionWorkerConfiguration;
  directory: string;
  assertActive?: () => Promise<void>;
}): SubscriptionWorker {
  if (!isAbsolute(config.directory)) throw new Error('Subscription credential storage requires an absolute private directory.');
  const declaration = SubscriptionWorkerConfigurationSchema.parse(structuredClone(config.declaration));
  const auth = createSubscriptionAuth({ directory: config.directory, ...(config.assertActive ? { assertActive: config.assertActive } : {}) });
  return {
    assertBinding(binding) { assertSubscriptionWorkerBinding(declaration, binding); },
    async observe(value) {
      await config.assertActive?.();
      const connection = SubscriptionConnectionRefSchema.parse(value);
      if (!declaration.connections.some(entry => JSON.stringify(entry.connection) === JSON.stringify(connection))) throw new Error('The subscription connection is not configured on this worker.');
      const observation = SubscriptionConnectionObservationSchema.parse(await auth.observe({ ownerId: connection.ownerId, connectionId: connection.id }));
      if (JSON.stringify(observation.connection) !== JSON.stringify(connection)) throw new Error('The subscription connection authority changed.');
      return observation;
    },
    runtimes(input) {
      const binding = SubscriptionExecutionBindingSchema.parse(structuredClone(input.binding));
      assertSubscriptionWorkerBinding(declaration, binding);
      const authorize = async () => {
        await config.assertActive?.();
        assertSubscriptionWorkerBinding(declaration, binding);
        await input.authorize();
      };
      return createSubscriptionRuntimes({
        model: binding.model,
        expectedConnection: binding.connection,
        deadlineAt: new Date(Math.min(Date.parse(input.deadlineAt), Date.parse(binding.expiresAt), Date.now() + binding.limits.runtimeSeconds * 1000)).toISOString(),
        ...(input.maxSteps === undefined ? {} : { maxSteps: input.maxSteps }),
        ...(input.maxResponseBytes === undefined ? {} : { maxResponseBytes: input.maxResponseBytes }),
        authorize,
        credential: async signal => {
          signal.throwIfAborted();
          await authorize();
          const credential = await auth.accessToken({ expectedConnection: binding.connection, signal });
          signal.throwIfAborted();
          await authorize();
          return { ...credential, expiresAt: new Date(credential.expiresAt).toISOString() };
        },
      });
    },
  };
}

export function subscriptionWorkerEnvironment(environment: Record<string, string | undefined>, assertActive?: () => Promise<void>): SubscriptionWorker | undefined {
  const declaration = environment['COFORM_SUBSCRIPTION_CONFIG'];
  const directory = environment['COFORM_SUBSCRIPTION_DATA_DIR'];
  if (!declaration && !directory) return undefined;
  if (!declaration || !directory) throw new Error('Subscription execution requires both its reviewed declaration and private credential directory.');
  return createSubscriptionWorker({ declaration: SubscriptionWorkerConfigurationSchema.parse(JSON.parse(declaration)), directory, ...(assertActive ? { assertActive } : {}) });
}
