import { expect, test } from 'vitest';
import { WorkItemSchema } from '@coform/contracts';
import { nextWorkStep } from './work-next-step';

const work = WorkItemSchema.parse({
  id: 'task', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' },
  revision: 1, title: 'Review a brief', objective: 'Prepare the actual brief for independent review.',
  accountableOwner: { id: 'alex', kind: 'human' }, assignee: { id: 'alex', kind: 'human' },
  contributors: [], dependencyIds: [], acceptanceRequirementVersions: [], planRevision: 1, policyVersion: 'policy',
  status: 'verifying', customerAcceptance: 'pending', createdAt: '2026-09-10T12:00:00.000Z', updatedAt: '2026-09-10T12:00:00.000Z',
});
const review = { work, artifact: { revision: 2, attributionComplete: true }, conditionCount: 2, passingCount: 0, canReview: true, canChooseConditions: true, canDecide: true, hasSuggestionOutput: false };

test('only an eligible independent reviewer gets the direct evidence form', () => {
  expect(nextWorkStep(review)).toMatchObject({ title: '2 conditions need your review', form: 'evidence', target: 'evidence' });
  const restricted = nextWorkStep({ ...review, canReview: false, reviewRestriction: 'You authored this deliverable. Ask another human to review it.' });
  expect(restricted).toMatchObject({ title: 'Waiting for an independent reviewer', detail: 'You authored this deliverable. Ask another human to review it.', target: 'evidence' });
  expect(restricted.form).toBeUndefined();
});

test('a customer decision appears only after all selected conditions have passing evidence', () => {
  expect(nextWorkStep({ ...review, passingCount: 1 }).form).toBe('evidence');
  expect(nextWorkStep({ ...review, passingCount: 2 }).form).toBe('decision');
  expect(nextWorkStep({ ...review, passingCount: 2, canDecide: false }).form).toBeUndefined();
  expect(nextWorkStep({ ...review, passingCount: 2, artifact: { revision: 2, attributionComplete: false } })).toMatchObject({ title: 'This deliverable needs complete attribution', target: 'review' });
});

test('closed, blocked and failed states retain recorded truth instead of offering review mutations', () => {
  for (const status of ['completed', 'cancelled', 'blocked', 'failed'] as const) {
    const step = nextWorkStep({ ...review, work: { ...work, status }, passingCount: 2, latestExecutionSummary: 'The runtime was unavailable.' });
    expect(step.form).toBeUndefined();
    if (status === 'blocked' || status === 'failed') expect(step.detail).toContain('Latest recorded execution: The runtime was unavailable.');
  }
  expect(nextWorkStep({ ...review, work: { ...work, status: 'cancelled' } }).detail).toContain('does not record customer acceptance');
});

test('condition selection opens directly only when the actor may choose conditions', () => {
  expect(nextWorkStep({ ...review, conditionCount: 0 })).toMatchObject({ target: 'conditions', form: 'conditions' });
  expect(nextWorkStep({ ...review, conditionCount: 0, canChooseConditions: false }).form).toBeUndefined();
});

test('a known condition gap takes priority over the generic blocked status', () => {
  const blocked = { ...review, work: { ...work, status: 'blocked' as const }, conditionCount: 0 };
  expect(nextWorkStep({ ...blocked, availableConditionCount: 2 })).toMatchObject({ target: 'conditions', form: 'conditions' });
  expect(nextWorkStep({ ...blocked, availableConditionCount: 0 })).toMatchObject({ target: 'documents' });
  expect(nextWorkStep({ ...blocked, work: { ...blocked.work, status: 'failed' } })).toMatchObject({ target: 'context' });
});

test('a proposed human task with selected conditions goes directly to a start review', () => {
  expect(nextWorkStep({ ...review, work: { ...work, status: 'proposed' }, artifact: undefined })).toMatchObject({ target: 'start', label: 'Review start' });
});

test('unavailable exact output never offers publishing as recovery and engineering retains its own workflow', () => {
  expect(nextWorkStep({ ...review, artifact: undefined, work: { ...work, artifactVersionId: 'hidden-output' } })).toMatchObject({ title: 'The current deliverable is unavailable', target: 'context' });
  expect(nextWorkStep({ ...review, artifact: undefined, work: { ...work, executionKind: 'engineering' } })).toMatchObject({ target: 'code' });
  expect(nextWorkStep({ ...review, artifact: undefined, work: { ...work, status: 'running' } })).toMatchObject({ target: 'review', form: 'artifact' });
});
