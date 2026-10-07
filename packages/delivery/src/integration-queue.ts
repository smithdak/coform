import { z } from 'zod';
import { IdSchema, TimestampSchema } from '@coform/contracts';
import type { DeliveryJob } from './jobs.js';

export const MAXIMUM_QUEUED_INTEGRATIONS = 20;
/** Assigned only by the scoped admission transaction; never renewed while waiting. */
export const IntegrationQueueTicketSchema = z.strictObject({
  sequence: z.number().int().positive().safe(),
  admittedAt: TimestampSchema,
  authorizationId: IdSchema,
});
export type IntegrationQueueTicket = z.infer<typeof IntegrationQueueTicketSchema>;
type QueuedJob = Pick<DeliveryJob, 'id' | 'scope' | 'repositoryId' | 'kind' | 'status' | 'createdAt'> & { integrationQueue?: IntegrationQueueTicket | undefined };
export function sameIntegrationRepository(left: QueuedJob, right: QueuedJob): boolean {
  return left.repositoryId === right.repositoryId && left.scope.organizationId === right.scope.organizationId &&
    left.scope.workspaceId === right.scope.workspaceId && left.scope.clientId === right.scope.clientId && left.scope.clientSpaceId === right.scope.clientSpaceId && left.scope.engagementId === right.scope.engagementId;
}
export function compareIntegrationQueue(left: QueuedJob, right: QueuedJob): number {
  // Pre-upgrade queued decisions precede new tickets. Their original authority still expires normally.
  if (left.integrationQueue && right.integrationQueue) return left.integrationQueue.sequence - right.integrationQueue.sequence || left.id.localeCompare(right.id);
  if (left.integrationQueue) return 1;
  if (right.integrationQueue) return -1;
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}
/** A pure projection; callers must hold the engagement mutation lock when claiming. */
export function integrationQueueBlocker(current: QueuedJob, jobs: QueuedJob[]): { jobId: string; reason: 'uncertain-effect' | 'repository-busy' | 'earlier-decision' } | undefined {
  if (current.kind !== 'integrate') return undefined;
  const repository = jobs.filter(job => job.id !== current.id && sameIntegrationRepository(job, current));
  const uncertain = repository.find(job => job.status === 'uncertain');
  if (uncertain) return { jobId: uncertain.id, reason: 'uncertain-effect' };
  const running = repository.find(job => job.status === 'running' || job.status === 'dispatched');
  if (running) return { jobId: running.id, reason: 'repository-busy' };
  const earlier = repository.filter(job => job.kind === 'integrate' && job.status === 'queued' && compareIntegrationQueue(job, current) < 0).sort(compareIntegrationQueue)[0];
  return earlier ? { jobId: earlier.id, reason: 'earlier-decision' } : undefined;
}
