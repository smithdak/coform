import { expect, test } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntegrationConflictSchema, type DeliveryJob } from '@coform/delivery';
import { IntegrationConflictDetails, IntegrationQueueEvidence } from './IntegrationReview';

test('queued review states fixed expiry, earlier-operation blocking and unused allowance release', () => {
  const job = { status: 'queued', integrationQueue: { sequence: 7, admittedAt: '2026-10-07T12:00:00.000Z', authorizationId: 'decision' }, integrationAuthorization: { expiresAt: '2026-10-07T12:05:00.000Z' } } as DeliveryJob;
  const html = renderToStaticMarkup(<IntegrationQueueEvidence job={job} />);
  expect(html).toContain('Integration decision #7'); expect(html).toContain('Waiting does not extend it');
  expect(html).toContain('uncertain repository operations'); expect(html).toContain('unused allowance is released');
});
test('conflict display preserves exact observed identities and requires fresh verification even for nonoverlapping edits', () => {
  const conflict = IntegrationConflictSchema.parse({ version: 'git-integration-conflict@1', scope: { organizationId: 'org', workspaceId: 'workspace', clientId: 'client', clientSpaceId: 'space', engagementId: 'engagement' }, repositoryId: 'repository', repositoryRevision: 1, candidateReceiptId: 'candidate-receipt', expectedBase: 'a'.repeat(40), currentHead: 'b'.repeat(40), candidateCommit: 'c'.repeat(40), sourceDigest: 'd'.repeat(64), candidateChangedPaths: ['index.html'], headChangedPaths: ['build.mjs'], overlappingPaths: [], conflictingPaths: [], observedAt: '2026-10-07T12:00:00.000Z', digest: 'e'.repeat(64) });
  const html = renderToStaticMarkup(<IntegrationConflictDetails conflict={conflict} />);
  for (const value of [conflict.expectedBase, conflict.currentHead, conflict.candidateCommit, conflict.digest]) expect(html).toContain(value);
  expect(html).toContain('may have changed since'); expect(html).toContain('fresh verification'); expect(html).toContain('did not dispatch an integration effect');
  expect(renderToStaticMarkup(<IntegrationConflictDetails conflict={{ ...conflict, headChangedPaths: ['index.html'], overlappingPaths: ['index.html'], conflictingPaths: ['index.html'] }} />)).toContain('Both changes modified these files differently');
});
