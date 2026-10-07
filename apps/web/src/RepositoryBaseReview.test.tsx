import { beforeEach, expect, test, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Actor, WorkItem } from '@coform/contracts';
import type { DeliveryJob } from '@coform/delivery';
import { RepositoryBaseReview } from './RepositoryBaseReview';

const state = vi.hoisted(() => ({ baseCommit: 'a'.repeat(40), adopted: false }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: async () => undefined }) }));
vi.mock('./engineering-api', () => ({ useEngineering: () => ({ data: { repositories: [{ id: 'repository', revision: 1, baseCommit: state.baseCommit,
  ...(state.adopted ? { baseAdoption: { id: 'human-base-decision', digest: 'a'.repeat(64) } } : {}) }] } }) }));
const actor = { id: 'human', kind: 'human' } as Actor;
const work = { id: 'work', status: 'verifying', objective: 'Preserve both requested outcomes' } as WorkItem;
const original = { id: 'job', kind: 'integrate', status: 'succeeded', scope: { engagementId: 'engagement' }, repositoryId: 'repository', repositoryRevision: 1, baseCommit: 'a'.repeat(40),
  integrationReceipt: { baseCommit: 'a'.repeat(40), candidateCommit: 'b'.repeat(40) } } as DeliveryJob;
const render = (job = original, principal = actor) => renderToStaticMarkup(<RepositoryBaseReview job={job} work={work} actor={principal} refresh={async () => undefined} onNotice={() => undefined} />);
beforeEach(() => { state.baseCommit = 'a'.repeat(40); state.adopted = false; });

test('offers an explicit human base review only while the confirmed integration advances the current base', () => {
  expect(render()).toContain('Review as next engineering base');
  expect(render(original, { ...actor, kind: 'agent' })).not.toContain('Review as next engineering base');
  state.baseCommit = 'b'.repeat(40); state.adopted = true;
  expect(render()).not.toContain('Review as next engineering base');
  expect(render()).toContain('New attempts retain that exact decision');
});

test('conflict rework requires a new reviewed base and current verifying work', () => {
  const conflict = { ...original, status: 'blocked', integrationConflict: { digest: 'a'.repeat(64) } } as DeliveryJob;
  expect(render(conflict)).toContain('review it as the next engineering base');
  expect(render(conflict)).not.toContain('Review conflict rework');
  state.baseCommit = 'b'.repeat(40); state.adopted = true;
  expect(render(conflict)).toContain('Review conflict rework');
});
