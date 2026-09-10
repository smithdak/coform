import { expect, test } from 'vitest';
import { WorkItemSchema, WorkStatusSchema } from '@coform/contracts';
import { filterBoardWork, workBoardGroups } from './work-board';

test('represents every work status exactly once without implying blocked execution or cancelled acceptance', () => {
  expect(workBoardGroups.flatMap((group) => group.statuses).sort()).toEqual([...WorkStatusSchema.options].sort());
  expect(workBoardGroups.find((group) => group.name === 'In progress')?.statuses).toEqual(['running']);
  expect(workBoardGroups.find((group) => group.name === 'Completed')?.statuses).toEqual(['completed']);
  expect(workBoardGroups.find((group) => group.name === 'Needs attention')?.statuses).toEqual(['rework', 'blocked', 'failed']);
  expect(workBoardGroups.find((group) => group.name === 'Cancelled')?.statuses).toEqual(['cancelled']);
});

test('combines status, assignee and multiword search, with newest work first and a real empty result', () => {
  const time = '2026-09-10T12:00:00.000Z';
  const actor = { id: 'alex', kind: 'human' };
  const template = WorkItemSchema.parse({ id: 'a', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, revision: 1, title: 'Campaign brief', objective: 'Explain approval steps', accountableOwner: actor, assignee: actor, contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: 'policy', status: 'blocked', customerAcceptance: 'pending', createdAt: time, updatedAt: time });
  const newer = { ...template, id: 'b', updatedAt: '2026-09-10T13:00:00.000Z' };
  const other = { ...template, id: 'c', status: 'completed' as const, assignee: { ...template.assignee, id: 'jordan' } };
  const input = [template, other, newer];
  expect(filterBoardWork(input, { query: ' APPROVAL campaign ', assignee: 'alex', status: 'blocked' }).map((work) => work.id)).toEqual(['b', 'a']);
  expect(filterBoardWork(input, { query: 'unmatched', assignee: 'all', status: 'all' })).toEqual([]);
  expect(filterBoardWork(input, { query: '', assignee: 'jordan', status: 'completed' })).toEqual([other]);
  expect(input.map((work) => work.id)).toEqual(['a', 'c', 'b']);
});
