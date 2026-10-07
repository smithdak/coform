import { expect, test } from 'vitest';
import { compareIntegrationQueue, integrationQueueBlocker } from './integration-queue.js';

const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'client-space', engagementId: 'engagement' };
const first = { id: 'first', scope, repositoryId: 'repository', kind: 'integrate' as const, status: 'queued' as const, createdAt: '2026-10-07T12:00:00.000Z', integrationQueue: { sequence: 1, admittedAt: '2026-10-07T12:00:00.000Z', authorizationId: 'first-human-decision' } };
const second = { ...first, id: 'second', integrationQueue: { ...first.integrationQueue, sequence: 2, authorizationId: 'second-human-decision' } };

test('FIFO survives unordered persistence reads and identical timestamps without changing human authority', () => {
  expect([second, first].sort(compareIntegrationQueue).map(job => job.id)).toEqual(['first', 'second']);
  expect(integrationQueueBlocker(first, [second, first])).toBeUndefined();
  expect(integrationQueueBlocker(second, [second, first])).toEqual({ jobId: 'first', reason: 'earlier-decision' });
  expect(integrationQueueBlocker(second, [{ ...first, status: 'succeeded' }, second])).toBeUndefined();
});
test('uncertain outcomes block later effects even after the original worker or authorization stops', () => {
  expect(integrationQueueBlocker(second, [{ ...first, status: 'uncertain' }])).toEqual({ jobId: 'first', reason: 'uncertain-effect' });
  expect(integrationQueueBlocker(second, [{ ...first, kind: 'reconcile', status: 'running' }])).toEqual({ jobId: 'first', reason: 'repository-busy' });
  expect(integrationQueueBlocker(second, [{ ...first, status: 'dispatched' }])).toEqual({ jobId: 'first', reason: 'repository-busy' });
  expect(integrationQueueBlocker(second, [{ ...first, status: 'cancelled' }])).toBeUndefined();
});
test('scope and repository boundaries do not serialize unrelated engagements', () => {
  expect(integrationQueueBlocker(second, [{ ...first, scope: { ...scope, engagementId: 'another' }, status: 'uncertain' }])).toBeUndefined();
  expect(integrationQueueBlocker(second, [{ ...first, repositoryId: 'another', status: 'running' }])).toBeUndefined();
});
test('an original queued decision remains ahead after upgrade; observation jobs can reconcile it', () => {
  const { integrationQueue: _ticket, ...legacy } = first;
  expect(integrationQueueBlocker(second, [legacy])).toEqual({ jobId: 'first', reason: 'earlier-decision' });
  expect(integrationQueueBlocker({ ...second, kind: 'reconcile' }, [{ ...legacy, status: 'uncertain' }])).toBeUndefined();
});
