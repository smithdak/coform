import { createRequire } from 'node:module';
import { z } from 'zod';
import { bounded, digest, type Limits } from '../release/common.js';
import type { RecoveryTemporalBinding } from './activation-temporal.js';

const require = createRequire(new URL('../../apps/workflow-worker/package.json', import.meta.url));
const { Connection } = require('@temporalio/client') as typeof import('../../apps/workflow-worker/node_modules/@temporalio/client');
export const ReopenedNamespaceSchema = z.strictObject({ namespaceId: z.string().min(1), namespace: z.string().min(1), planDigest: z.string().regex(/^[a-f0-9]{64}$/), retentionSeconds: z.literal(86400), workflowsObserved: z.string().regex(/^\d+$/) });
export type ReopenedNamespace = z.infer<typeof ReopenedNamespaceSchema>;
/** Readiness only: no registration, workflow invocation, cancellation, reset,
 * schedule mutation or empty-history requirement. Existing work is preserved. */
export async function inspectReopenedNamespace(binding: RecoveryTemporalBinding, namespaceId: string, limits: Limits): Promise<ReopenedNamespace> {
  bounded(limits);
  const connection = await Connection.connect({ address: binding.address, connectTimeout: Math.min(10_000, limits.deadline - Date.now()) });
  try {
    return await connection.withAbortSignal(limits.signal ?? AbortSignal.timeout(Math.max(1, limits.deadline - Date.now())), () => connection.withDeadline(limits.deadline, async () => {
      const current = await connection.workflowService.describeNamespace({ namespace: binding.namespace }), info = current.namespaceInfo;
      if (!info || info.id !== namespaceId || info.name !== binding.namespace || info.state !== 1 || info.description !== `Coform offline recovery ${binding.operationId}` || digest(info.data) !== digest({ coformRecoveryPlan: binding.planDigest, coformInstallationGeneration: binding.generationId }) || current.isGlobalNamespace || current.config?.workflowExecutionRetentionTtl?.seconds?.toString() !== '86400' || current.config?.workflowExecutionRetentionTtl?.nanos) throw new Error('Recovered Temporal namespace identity or retained configuration changed');
      const count = await connection.workflowService.countWorkflowExecutions({ namespace: binding.namespace, query: '' });
      bounded(limits);
      return ReopenedNamespaceSchema.parse({ namespaceId, namespace: binding.namespace, planDigest: binding.planDigest, retentionSeconds: 86400, workflowsObserved: count.count?.toString() });
    }));
  } finally { await connection.close(); }
}
