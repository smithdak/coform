import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { DeliveryJobSchema } from '../packages/delivery/src/index.js';
import type { BudgetProjection, WorkItem } from '../packages/contracts/src/index.js';
import { openWorkspaceView } from './workspace-navigation';
import { openReleaseCandidate } from './helpers/releases';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const scopePath = '/api/engagements/eng-northstar';

// Synthetic GET projections exercise release reading and authority entry only.
// They are not build, promotion, business acceptance, or native execution proof.
// All domain writes, including preview tickets and reconciliation, are blocked.
for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`release lists preserve filters and focus while exposing exact review boundaries at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(60_000);
    const errors: string[] = []; const writes: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    expect(access?.fixture).toBe(true);
    await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toHaveText('Overview');
    const before = await budget(page);
    const response = await page.request.get(scopePath); expect(response.status()).toBe(200);
    const original = await response.json() as { scope: WorkItem['scope']; workItems: WorkItem[]; [key: string]: unknown };
    const scope = original.scope; const digest = 'a'.repeat(64); const baseCommit = 'b'.repeat(40); const candidateCommit = 'c'.repeat(40);
    const date = '2026-09-11T12:00:00.000Z';
    const binding = { schemaVersion: 1, planRevision: 1, policyVersion: 'read-only@1', requirements: [{ requirementId: 'read-only-condition', versionId: 'read-only-condition@1', artifactVersionId: 'read-only-condition-artifact', digest, acceptanceId: 'read-only-condition-acceptance' }] };
    const works = Array.from({ length: 10 }, (_, index) => ({ ...original.workItems[0]!, id: `read-only-release-work-${index}`, title: `Read-only release candidate ${index}`, revision: 7, planRevision: 1, policyVersion: 'read-only@1', businessBinding: binding, acceptanceRequirementVersions: ['read-only-condition@1'] }));
    const repository = { id: 'read-only-repository', name: 'Read-only repository', scope, revision: 1, baseCommit, candidateCommit };
    const environment = { id: 'read-only-staging', name: 'Read-only staging target', scope, revision: 1, requirementVersions: ['served-files@1'], planRevision: 1, policyVersion: 'read-only@1', verificationProfileDigest: digest, verifierActorId: 'read-only-verifier', requiredText: ['Read-only projection'], navigationPath: '/details.html' };
    const files = [{ path: 'index.html', digest, byteLength: 1 }];
    const builds = works.map((work, index) => DeliveryJobSchema.parse({ id: `read-only-build-${index}`, scope, revision: 1, kind: 'build', status: 'succeeded', summary: 'Synthetic GET projection of matching records, without execution.', workItemId: work.id, workRevision: 6, resultWorkRevision: index === 1 ? 6 : 7, requestedBy: { id: 'human-alex', kind: 'human' }, repositoryId: repository.id, repositoryRevision: 1, environmentId: environment.id, environmentRevision: 1, verificationProfileDigest: digest, requirementVersions: ['served-files@1'], planRevision: 1, policyVersion: 'read-only@1', businessBinding: binding, requirementsArtifactId: 'read-only-source', requirementsDigest: digest, baseCommit, candidateCommit, grantId: 'read-only-grant', fencingGeneration: 1, createdAt: date, updatedAt: date,
      candidate: { id: `read-only-snapshot-${index}`, scope, repositoryId: repository.id, baseCommit, candidateCommit, sourceDigest: digest, files, snapshotRef: 'read-only-snapshot' },
      output: { record: { id: `read-only-output-${index}`, scope, candidateId: `read-only-snapshot-${index}`, sourceDigest: digest, profileVersion: 'offline-node-build@1', imageDigest: digest, artifactDigest: digest, files, exitCode: 0, logDigest: digest }, files: [{ path: 'index.html', body: 'x' }], log: 'GET projection only.' },
      verification: { id: `read-only-checks-${index}`, scope, buildId: `read-only-output-${index}`, candidateId: `read-only-snapshot-${index}`, artifactDigest: digest, sourceDigest: digest, profileVersion: 'static-campaign-verifier@1', profileDigest: digest, verifier: { id: 'read-only-verifier', kind: 'service' }, checks: [{ requirementVersion: 'served-files@1', result: 'passed' }], logDigest: digest },
    }));
    const releases = Array.from({ length: 10 }, (_, index) => DeliveryJobSchema.parse({ ...builds[2]!, id: `read-only-release-${index}`, kind: 'release', status: index === 1 ? 'uncertain' : 'succeeded', summary: index === 1 ? 'Synthetic lost-confirmation record.' : 'Synthetic confirmed staging record.', sourceBuildJobId: builds[2]!.id, operationId: `read-only-promotion-${index}`, ...(index === 1 ? {} : { receipt: { operationId: `read-only-promotion-${index}`, scope, environmentId: environment.id, environmentRevision: 1, artifactDigest: digest, authorizationId: 'read-only-authorization', previousReleaseId: null, status: 'confirmed', health: 'filesystem-integrity-passed', observedAt: date } }) }));
    const projection = { ...original, workItems: [...original.workItems, ...works], requirementVersions: [{ id: 'read-only-condition@1', requirementId: 'read-only-condition', revision: 1, artifactVersionId: 'read-only-condition-artifact', digest, title: 'Read-only business condition', condition: 'This synthetic condition is browser presentation data only.', source: { artifactVersionId: 'read-only-source', artifactDigest: digest }, verification: { profileVersion: 'human-review@1' } }], requirementAcceptances: [{ id: 'read-only-condition-acceptance', requirementVersionId: 'read-only-condition@1', requirementDigest: digest, outcome: 'accepted', actor: { id: 'human-alex', kind: 'human' } }] };
    await page.route('**/api/**', async route => {
      const request = route.request(); const pathname = new URL(request.url()).pathname;
      if (request.method() !== 'GET') { writes.push(`${request.method()} ${pathname}`); await route.abort('blockedbyclient'); return; }
      if (pathname === scopePath) { await route.fulfill({ json: projection }); return; }
      if (pathname === `${scopePath}/delivery`) { await route.fulfill({ json: { repositories: [repository], environments: [environment], jobs: [...builds, ...releases], activeReleases: [{ environmentId: environment.id, releaseId: releases[0]!.operationId, jobId: releases[0]!.id, artifactDigest: digest }] } }); return; }
      await route.continue();
    });
    try {
      await page.goto('/?engagement=eng-northstar&view=releases&channel=');
      await expect(page.locator('#workspace-heading')).toHaveText('Releases');
      const sections = page.getByRole('navigation', { name: 'Release sections', exact: true });
      const current = page.getByRole('group', { name: 'Current staging records', exact: true });
      await expect(current.getByRole('button')).toHaveCount(2);
      await expect(page.locator('.release-operation')).toHaveCount(0);
      await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-current-${viewport.width}.png` });
      const first = current.locator('[data-release-id="read-only-release-0"]'); await first.click();
      const result = page.getByRole('region', { name: 'Selected release result', exact: true });
      await expect(result).toBeFocused();
      await expect(result.getByRole('button', { name: 'Create staging access link', exact: true })).toBeEnabled();
      await expect(result).toContainText('Inspect the staged result');
      const receipt = result.locator('details').filter({ hasText: 'Promotion receipt confirmed' });
      await expect(receipt).not.toHaveAttribute('open'); await receipt.locator('summary').click(); await expect(receipt).toContainText(digest);
      await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-result-${viewport.width}.png` });
      await result.getByRole('button', { name: 'Back to current staging', exact: true }).click(); await expect(first).toBeFocused();
      await current.locator('[data-release-id="read-only-release-1"]').click();
      await expect(result).toContainText('Confirm what happened');
      await expect(result.getByRole('button', { name: 'Reconcile operation', exact: true })).toBeEnabled();
      await expect(result.getByRole('button', { name: 'Create staging access link', exact: true })).toHaveCount(0);
      await sections.getByRole('button', { name: 'History', exact: true }).click();
      const history = page.getByRole('group', { name: 'History records', exact: true });
      await expect(history.getByRole('button')).toHaveCount(8);
      await page.getByRole('button', { name: 'Show more records (2 remaining)', exact: true }).click(); await expect(history.getByRole('button')).toHaveCount(10);
      await history.locator('[data-release-id="read-only-release-9"]').click(); await expect(result).toContainText('Preserved release');
      await expect(result.getByRole('button', { name: 'Create staging access link', exact: true })).toHaveCount(0);

      await openReleaseCandidate(page, builds[0]!.id, works[0]!.title);
      const candidate = page.getByRole('region', { name: 'Selected release candidate', exact: true });
      await expect(candidate).toContainText('Ready for review');
      await candidate.getByRole('button', { name: 'Review & authorize', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Authorize this staging release', exact: true });
      await expect(dialog).toContainText(candidateCommit); await expect(dialog).toContainText(digest);
      const authorize = dialog.getByRole('button', { name: 'Authorize staging release', exact: true });
      await expect(authorize).toBeDisabled(); await dialog.getByRole('textbox', { name: 'Reason for release', exact: true }).fill('Read-only review; no authorization will be sent.');
      await expect(authorize).toBeDisabled(); await dialog.getByRole('checkbox', { name: /I authorize this exact build/ }).check(); await expect(authorize).toBeEnabled();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(candidate.getByRole('button', { name: 'Review & authorize', exact: true })).toBeFocused();
      await candidate.getByRole('button', { name: 'Back to candidates', exact: true }).click();
      await expect(page.getByRole('searchbox', { name: 'Search releases', exact: true })).toHaveValue(works[0]!.title);
      await expect(page.locator(`[data-release-id="${builds[0]!.id}"]`)).toBeFocused();
      await sections.getByRole('button', { name: 'Current staging', exact: true }).click();
      await sections.getByRole('button', { name: 'Candidates', exact: true }).click();
      await expect(page.getByRole('searchbox', { name: 'Search releases', exact: true })).toHaveValue(works[0]!.title);
      await page.getByRole('searchbox', { name: 'Search releases', exact: true }).fill('');
      await page.getByRole('combobox', { name: 'Candidate status', exact: true }).selectOption('ready');
      await expect(page.getByRole('group', { name: 'Candidates records', exact: true }).getByRole('button')).toHaveCount(8);
      await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-candidates-${viewport.width}.png` });
      await openReleaseCandidate(page, builds[1]!.id, works[1]!.title);
      await expect(candidate).toContainText('Needs a fresh build'); await expect(candidate.getByRole('button', { name: 'Review & authorize', exact: true })).toBeDisabled();
      await openReleaseCandidate(page, builds[2]!.id, works[2]!.title);
      await expect(candidate).toContainText('Release recorded'); await expect(candidate.getByRole('button', { name: 'Review & authorize', exact: true })).toBeDisabled();
      await candidate.getByRole('button', { name: 'Open release result', exact: true }).click(); await expect(result).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(writes).toEqual([]); expect(errors).toEqual([]); expect(await budget(page)).toEqual(before);
    } finally { await page.unrouteAll({ behavior: 'wait' }); }
  });
}

async function budget(page: Page): Promise<BudgetProjection> {
  const response = await page.request.get(`${scopePath}/budget`); expect(response.status()).toBe(200); return response.json();
}
