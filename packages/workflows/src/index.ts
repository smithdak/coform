import { proxyActivities } from '@temporalio/workflow';
export { deliveryWorkflowId } from './identity.js';

export interface DeliveryRequest { workItemId: string; expectedRevision: number }
export interface PreparedRun {
  run: { id: string; fencingGeneration: number; status: string };
  work: { id: string; revision: number; title: string; objective: string };
}
export interface DeliveryActivities {
  prepareRun(input: DeliveryRequest): Promise<PreparedRun>;
  executeRun(input: PreparedRun): Promise<{ status: 'verifying' | 'blocked' | 'cancelled' }>;
}

const activities = proxyActivities<DeliveryActivities>({
  startToCloseTimeout: '10 minutes',
  scheduleToCloseTimeout: '30 minutes',
  heartbeatTimeout: '15 seconds',
  retry: { initialInterval: '2 seconds', maximumInterval: '30 seconds', maximumAttempts: 5 },
});

/** Stable workflow IDs deduplicate outbox replay. All I/O lives in activities. */
export async function prepareDeliverable(input: DeliveryRequest): Promise<{ status: string }> {
  const prepared = await activities.prepareRun(input);
  if (prepared.run.status !== 'running') return { status: prepared.run.status };
  return activities.executeRun(prepared);
}
