import { expect, test, vi } from 'vitest';

const activities = vi.hoisted(() => ({ prepareRun: vi.fn(), executeRun: vi.fn() }));
vi.mock('@temporalio/workflow', () => ({ proxyActivities: () => activities }));
import { deliveryWorkflowId, prepareDeliverable } from './index.js';

test('outbox retries use the same logical workflow; amendments use a new one', () => {
  expect(deliveryWorkflowId('work-1', 1)).toBe(deliveryWorkflowId('work-1', 1));
  expect(deliveryWorkflowId('work-1', 2)).not.toBe(deliveryWorkflowId('work-1', 1));
});

test('reconciled terminal run cannot launch another runtime', async () => {
  activities.prepareRun.mockResolvedValue({ run: { id: 'run-1', status: 'verifying', fencingGeneration: 1 }, work: { id: 'work-1' } });
  activities.executeRun.mockClear();
  expect(await prepareDeliverable({ workItemId: 'work-1', expectedRevision: 1 })).toEqual({ status: 'verifying' });
  expect(activities.executeRun).not.toHaveBeenCalled();
});
