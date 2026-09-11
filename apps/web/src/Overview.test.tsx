// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WorkItemSchema, type WorkItem } from '@coform/contracts';
import { expect, test, vi } from 'vitest';
import type { EngagementData } from './api';
import { Overview, overviewOpenTasks } from './Overview';

vi.mock('./Budget', () => ({ ExecutionAllowance: () => <section aria-label="Execution allowance">Recorded execution allowance</section> }));

const time = '2026-09-11T12:00:00.000Z';
const scope = { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' };
const actor = { id: 'alex', kind: 'human' as const };
function task(id: string, status: WorkItem['status'], updatedAt = time): WorkItem {
  return WorkItemSchema.parse({ id, scope, revision: 1, title: `Task ${id}`, objective: 'A real team objective', accountableOwner: actor, assignee: actor, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: 'policy', status, customerAcceptance: 'pending', createdAt: time, updatedAt });
}

function engagement(workItems: WorkItem[]): EngagementData {
  return { scope, engagement: { id: 'engagement', name: 'Team', description: '' }, members: [{ ...actor, name: 'Alex Morgan', role: 'Member', availability: 'active' }], workItems, channels: [], documents: [], artifacts: [], evidence: [], runs: [], events: [] };
}

test('focus contains only open tasks, orders attention before other work and leaves the source intact', () => {
  const input = [task('closed', 'completed'), task('running', 'running'), task('cancelled', 'cancelled'), task('review', 'verifying'), task('old-block', 'blocked'), task('new-block', 'blocked', '2026-09-11T13:00:00.000Z'), task('failed', 'failed')];
  expect(overviewOpenTasks(input).map((work) => work.id)).toEqual(['new-block', 'old-block', 'failed', 'review', 'running']);
  expect(input.map((work) => work.id)).toEqual(['closed', 'running', 'cancelled', 'review', 'old-block', 'new-block', 'failed']);
  expect(overviewOpenTasks([task('done', 'completed'), task('cancelled', 'cancelled')])).toEqual([]);
});

test('bounded task preview preserves exact task destinations and complete status queues', async () => {
  const workItems = [task('done', 'completed'), task('waiting', 'waiting-for-decision'), task('review', 'verifying'), task('running', 'running'), ...Array.from({ length: 7 }, (_, i) => task(`blocked-${i}`, 'blocked'))];
  const onSelectWork = vi.fn();
  const onViewWork = vi.fn();
  const onCreateWork = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['readiness'], { database: { status: 'ready' }, workflow: { status: 'configured' }, runner: { status: 'unconfigured' } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Overview data={engagement(workItems)} onSelectWork={onSelectWork} onViewWork={onViewWork} onCreateWork={onCreateWork} /></QueryClientProvider>));
    const rows = [...container.querySelectorAll<HTMLButtonElement>('.overview-task')];
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.querySelector('.overview-task-owner')?.textContent?.includes('Alex Morgan'))).toBe(true);
    expect(container.querySelector('.overview-tasks')?.textContent).not.toContain('Task done');
    expect(container.querySelector('.overview-tasks')?.textContent).toContain('Showing 6 of 10 open tasks');
    await act(async () => rows[0]!.click());
    expect(onSelectWork).toHaveBeenCalledExactlyOnceWith(workItems.find((work) => work.id === 'blocked-0'));
    await act(async () => {
      container.querySelectorAll<HTMLButtonElement>('.overview-queues button').forEach((button) => button.click());
      container.querySelector<HTMLButtonElement>('.overview-link')!.click();
    });
    expect(onViewWork.mock.calls).toEqual([['running'], ['review'], ['blocked'], ['completed'], []]);
    expect(container.querySelectorAll('.overview-queues button')[1]?.textContent).toContain('2');
    const operations = container.querySelector('details.overview-operations');
    expect(operations?.hasAttribute('open')).toBe(false);
    expect(operations?.textContent).toContain('Recorded execution allowance');
    expect(operations?.textContent).toContain('Configured · unverified');
    expect(operations?.textContent).toContain('Not configured');
    expect(operations?.textContent).toContain('Workflow model providers');
    expect(operations?.textContent).toContain('Subscription connections are managed in My work.');
    expect(operations?.textContent).toContain('Unknown');
    expect(onCreateWork).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
});

test('a closed task history has an honest empty state and keeps creation and the full task list reachable', async () => {
  const onCreateWork = vi.fn();
  const onViewWork = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['readiness'], {});
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    const data = engagement([task('done', 'completed'), task('cancelled', 'cancelled')]);
    data.events = [{ id: 'first', scope, type: 'work.completed', aggregateId: 'done', payload: {}, createdAt: time }, { id: 'second', scope, type: 'message.created', aggregateId: 'message', payload: {}, createdAt: '2026-09-11T13:00:00.000Z' }];
    await act(async () => root.render(<QueryClientProvider client={client}><Overview data={data} onSelectWork={() => { throw new Error('Rendering must not select a task'); }} onViewWork={onViewWork} onCreateWork={onCreateWork} /></QueryClientProvider>));
    expect(container.querySelector('.overview-empty')?.textContent).toContain('No open tasks');
    expect(container.querySelector('.overview-empty')?.textContent).toContain('Completed and cancelled tasks');
    expect(container.querySelector('.overview-task')).toBeNull();
    expect([...container.querySelectorAll('.overview-event-list strong')].map((item) => item.textContent)).toEqual(['Message created', 'Work completed']);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.overview-empty button')!.click();
      container.querySelector<HTMLButtonElement>('.overview-link')!.click();
    });
    expect(onCreateWork).toHaveBeenCalledOnce();
    expect(onViewWork).toHaveBeenCalledExactlyOnceWith();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
