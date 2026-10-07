import { createRequire } from 'node:module';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import type { createDispatcherTemporal } from '../../apps/workflow-worker/src/temporal.js';
import { activationDigest, type ActivationLimits } from './activation-state.js';

const require = createRequire(new URL('../../apps/workflow-worker/package.json', import.meta.url));
const { Connection } = require('@temporalio/client') as typeof import('../../apps/workflow-worker/node_modules/@temporalio/client');
type TemporalConnection = Parameters<typeof createDispatcherTemporal>[0]['connection'];
type NamespaceRetention = NonNullable<Parameters<TemporalConnection['workflowService']['registerNamespace']>[0]['workflowExecutionRetentionPeriod']>;
const Long: { fromNumber(value: number): NonNullable<NamespaceRetention['seconds']> } = createRequire(require.resolve('@temporalio/client'))('long');
export const RecoveryTemporalBindingSchema = z.strictObject({
  address: z.string().regex(/^127\.0\.0\.1:[1-9]\d{0,4}$/).refine(value => Number(value.split(':')[1]) <= 65535),
  previousNamespace: z.string().min(1).max(255),
  namespace: z.string().regex(/^coform-recovery-[a-f0-9-]{36}$/),
  generationId: z.string().uuid(), operationId: z.string().uuid(), planDigest: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(value => value.namespace === `coform-recovery-${value.generationId}` && value.namespace !== value.previousNamespace, 'Recovery requires its own generation namespace');
export type RecoveryTemporalBinding = z.infer<typeof RecoveryTemporalBindingSchema>;
export type RecoveryTemporalReceipt = { namespaceId: string; namespace: string; planDigest: string; workflows: 0; schedules: 0 };

/** The outer operator must bind this loopback endpoint to the verified restored
 * filesystem. This RPC substep never starts workers, alters old histories, or
 * resumes executions. A namespaced receipt alone is not an installation fence. */
export async function prepareRestoredTemporalNamespace(input: RecoveryTemporalBinding, limits: ActivationLimits, options: { inspectOnly?: boolean } = {}): Promise<RecoveryTemporalReceipt> {
  const binding = RecoveryTemporalBindingSchema.parse(input);
  limits.signal?.throwIfAborted();
  if (Date.now() >= limits.deadline) throw new Error('Temporal recovery deadline expired');
  const connection = await Connection.connect({ address: binding.address, connectTimeout: Math.min(10_000, limits.deadline - Date.now()) });
  try {
    return await connection.withAbortSignal(limits.signal ?? AbortSignal.timeout(Math.max(1, limits.deadline - Date.now())), () => connection.withDeadline(limits.deadline, async () => {
      const service = connection.workflowService;
      const previous = await service.describeNamespace({ namespace: binding.previousNamespace });
      if (!previous.namespaceInfo?.id || previous.namespaceInfo.state !== 1) throw new Error('Restored workflow history namespace is unavailable');
      const description = `Coform offline recovery ${binding.operationId}`;
      const data = { coformRecoveryPlan: binding.planDigest, coformInstallationGeneration: binding.generationId };
      let namespace;
      try { namespace = await service.describeNamespace({ namespace: binding.namespace }); }
      catch (error) {
        if ((error as { code?: number }).code !== 5 || options.inspectOnly) throw error;
        try { await service.registerNamespace({ namespace: binding.namespace, description, data, workflowExecutionRetentionPeriod: { seconds: Long.fromNumber(86400) }, isGlobalNamespace: false }); }
        catch (error) { if ((error as { code?: number }).code !== 6) throw error; }
        namespace = await service.describeNamespace({ namespace: binding.namespace });
      }
      const info = namespace.namespaceInfo;
      if (!info?.id || info.id === previous.namespaceInfo.id || info.state !== 1 || info.description !== description || activationDigest(info.data) !== activationDigest(data) || namespace.isGlobalNamespace) throw new Error('Workflow namespace does not match the immutable recovery plan');
      // Check all states, not just running workflows; a completed or cancelled
      // invocation must never be mistaken for an unused generation.
      const ready = async <T>(action: () => Promise<T>): Promise<T> => {
        for (;;) {
          limits.signal?.throwIfAborted();
          if (Date.now() >= limits.deadline) throw new Error('Temporal namespace readiness exceeded the activation deadline');
          try { return await action(); }
          catch (error) {
            // Registration is durable before every frontend/history namespace
            // cache observes it. Retry only NOT_FOUND within the same deadline.
            if ((error as { code?: number }).code !== 5) throw error;
            await setTimeout(Math.min(100, Math.max(1, limits.deadline - Date.now())), undefined, { ...(limits.signal ? { signal: limits.signal } : {}) });
          }
        }
      };
      const workflows = await ready<{ count?: { toString(): string } }>(() => service.countWorkflowExecutions({ namespace: binding.namespace, query: '' }));
      const schedules = await ready<{ schedules?: unknown[]; nextPageToken?: Uint8Array }>(() => service.listSchedules({ namespace: binding.namespace, maximumPageSize: 1 }));
      if (workflows.count?.toString() !== '0' || schedules.schedules?.length || schedules.nextPageToken?.length) throw new Error('Replacement workflow namespace already contains execution or schedules');
      return { namespaceId: info.id, namespace: binding.namespace, planDigest: binding.planDigest, workflows: 0, schedules: 0 };
    }));
  } finally { await connection.close(); }
}
