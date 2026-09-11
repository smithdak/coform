import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { EngineeringConfigurationSchema, EngineeringJobSchema, type BudgetProjection, type WorkItem } from '../packages/contracts/src/index.js';
import { DeliveryJobSchema } from '../packages/delivery/src/index.js';
import { openWorkspaceNavigation, openWorkspaceView } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const path = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !path, 'Requires the explicit isolated client fixture.');
const access = enabled && path ? JSON.parse(await readFile(path, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const engagementPath = '/api/engagements/eng-northstar';

// GET-only browser projections exercise compact histories and original blocker
// details. They do not represent actual builds, candidate publication or evidence.
// Every domain mutation is rejected and the real fixture allowance is unchanged.
for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`engineering overview opens only the requested form or result and retains review context at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(60_000);
    const errors: string[] = []; const writes: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    expect(access?.fixture).toBe(true);
    await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toHaveText('Overview');
    await openWorkspaceNavigation(page);
    await page.getByRole('navigation', { name: 'Client spaces', exact: true }).getByRole('link', { name: /Northstar.*client space/i }).click();
    await expect(page).toHaveURL(/engagement=eng-northstar(?:&|$)/);
    const before = await budget(page);
    const response = await page.request.get(engagementPath); expect(response.status()).toBe(200);
    const data = await response.json() as { scope: WorkItem['scope']; workItems: WorkItem[] };
    const work = data.workItems.find(item => item.assignee.kind === 'agent') ?? data.workItems[0]!;
    const scope = data.scope; const digest = 'a'.repeat(64); const baseCommit = 'b'.repeat(40); const candidateCommit = 'c'.repeat(40);
    const repository = { id: 'browser-read-only-repository', name: 'Read-only fixture repository', scope, revision: 1, baseCommit, candidateCommit, pathPolicy: { version: 'browser-read-only@1', allowedPaths: ['index.html'], protectedPaths: ['build.mjs'] } };
    const environment = { id: 'browser-read-only-environment', scope, name: 'Read-only fixture staging', revision: 1, requiredText: ['Read-only browser projection'], navigationPath: '/details.html', requirementVersions: ['served-files@1'], planRevision: 1, policyVersion: 'browser-read-only@1', verificationProfileDigest: digest };
    const builds = Array.from({ length: 10 }, (_, index) => DeliveryJobSchema.parse({
      id: `browser-read-only-build-${index}`, scope, revision: 1, kind: 'build', status: 'blocked', summary: 'The recorded candidate does not match the repository head. Read-only browser projection.',
      failureCode: 'STALE_HEAD', workItemId: work.id, workRevision: work.revision, requestedBy: { id: 'human-alex', kind: 'human' }, repositoryId: repository.id, repositoryRevision: 1,
      environmentId: environment.id, environmentRevision: 1, verificationProfileDigest: digest, requirementVersions: ['served-files@1'], planRevision: 1, policyVersion: 'browser-read-only@1',
      requirementsArtifactId: 'browser-read-only-requirements', requirementsDigest: digest, baseCommit, candidateCommit, grantId: 'browser-read-only-grant', fencingGeneration: 1,
      createdAt: `2026-09-10T12:${String(index).padStart(2, '0')}:00.000Z`, updatedAt: '2026-09-10T13:00:00.000Z',
    }));
    const engineering = EngineeringJobSchema.parse({ id: 'browser-read-only-engineering', scope, revision: 1, workItemId: work.id, workRevision: work.revision, requestedBy: { id: 'human-alex', kind: 'human' },
      specId: 'browser-read-only-spec', runtimeId: 'browser-read-only-runtime', repositoryId: repository.id, requirementsArtifactId: 'browser-read-only-requirements', requirementsDigest: digest,
      status: 'blocked', summary: 'The original candidate publication needs reconciliation. Read-only browser projection.', candidateOperationId: 'browser-read-only-publication',
      budgetReservationId: 'browser-read-only-reservation', attemptId: 'browser-read-only-attempt', grantId: 'browser-read-only-grant', workspaceId: 'browser-read-only-workspace', fencingGeneration: 1,
      createdAt: '2026-09-10T12:00:00.000Z', updatedAt: '2026-09-10T13:00:00.000Z' });
    const runtime = { id: 'browser-read-only-runtime', scope, revision: 1, adapterId: 'fixture-adapter', adapterVersion: 'fixture@1', mode: 'fixture', enabled: true,
      capabilities: { structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint', toolAuthorization: 'pre-execution', usage: 'unavailable', isolationProfiles: ['brokered-files@1'] }, conformanceId: 'browser-read-only-conformance', profileVersion: 'brokered-files@1' };
    const { candidateCommit: _candidateCommit, ...engineeringRepository } = repository;
    const engineeringConfiguration = EngineeringConfigurationSchema.omit({ conformance: true }).parse({ repositories: [engineeringRepository], runtimes: [runtime] });
    await page.route('**/api/**', async route => {
      const request = route.request(); const pathname = new URL(request.url()).pathname;
      if (request.method() !== 'GET') { writes.push(`${request.method()} ${pathname}`); await route.abort('blockedbyclient'); return; }
      if (pathname === `${engagementPath}/delivery`) { await route.fulfill({ json: { repositories: [repository], environments: [environment], jobs: builds, activeReleases: [] } }); return; }
      if (pathname === `${engagementPath}/engineering`) { await route.fulfill({ json: { ...engineeringConfiguration, jobs: [engineering] } }); return; }
      await route.continue();
    });
    try {
      await openWorkspaceView(page, 'Code');
      const rows = page.getByRole('group', { name: 'Build requests', exact: true });
      await expect(rows.getByRole('button')).toHaveCount(8);
      await expect(page.getByRole('region', { name: 'Selected build result', exact: true })).toHaveCount(0);
      await expect(page.getByRole('combobox', { name: 'Delivery work', exact: true })).toBeHidden();
      await page.getByRole('button', { name: 'Show more builds (2 remaining)', exact: true }).click();
      await expect(rows.getByRole('button')).toHaveCount(10);
      const search = page.getByRole('searchbox', { name: 'Search builds', exact: true });
      await search.fill('no matching task'); await expect(page.getByText('No builds match this search.', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Clear search', exact: true }).click();
      const first = rows.getByRole('button').first(); await first.click();
      const result = page.getByRole('region', { name: 'Selected build result', exact: true });
      await expect(result).toBeFocused();
      await expect(result.getByRole('region', { name: 'Build next step', exact: true })).toContainText('Review the build blocker');
      await expect(result).toContainText('STALE_HEAD');
      await expect(result.getByRole('link', { name: 'Review release authority', exact: true })).toHaveCount(0);
      await expect(result.getByRole('button', { name: 'Integrate verified candidate', exact: true })).toHaveCount(0);
      const exact = result.locator('details').filter({ has: page.getByText('Exact source & request', { exact: true }) });
      await expect(exact).not.toHaveAttribute('open');
      await exact.locator('summary').click(); await expect(exact).toContainText(candidateCommit);
      await page.screenshot({ path: `artifacts/screenshots/ux-session-workspace-build-result-${viewport.width}.png` });
      await result.getByRole('button', { name: 'Back to history', exact: true }).click(); await expect(first).toBeFocused();
      await page.getByRole('button', { name: 'Request a build', exact: true }).click();
      const form = page.locator('.build-request');
      await expect(form.getByRole('combobox', { name: 'Delivery work', exact: true })).toBeFocused();
      await form.getByRole('textbox', { name: /^Candidate commit/ }).fill('d'.repeat(40));
      await expect(form.getByRole('button', { name: 'Request build & verification', exact: true })).toBeDisabled();
      await page.getByRole('button', { name: 'Back to history', exact: true }).click();
      await page.getByRole('button', { name: 'Request a build', exact: true }).click();
      await expect(form.getByRole('textbox', { name: /^Candidate commit/ })).toHaveValue('d'.repeat(40));
      await page.getByRole('button', { name: 'Back to history', exact: true }).click();
      await page.screenshot({ path: `artifacts/screenshots/ux-session-workspace-build-overview-${viewport.width}.png` });

      await page.getByRole('button', { name: 'Engineering fixture', exact: true }).click();
      const requests = page.getByRole('group', { name: 'Engineering requests', exact: true });
      await expect(requests.getByRole('button')).toHaveCount(1);
      await expect(page.getByRole('combobox', { name: 'Engineering work', exact: true })).toBeHidden();
      await requests.getByRole('button').click();
      const engineeringResult = page.getByRole('region', { name: 'Selected engineering result', exact: true });
      await expect(engineeringResult).toBeFocused();
      await expect(engineeringResult.getByRole('region', { name: 'Engineering next step', exact: true })).toContainText('Wait for candidate confirmation');
      await expect(engineeringResult.getByRole('button', { name: 'Review build setup', exact: true })).toHaveCount(0);
      await page.screenshot({ path: `artifacts/screenshots/ux-session-workspace-engineering-result-${viewport.width}.png` });
      await engineeringResult.getByRole('button', { name: 'Back to engineering history', exact: true }).click();
      await expect(requests.getByRole('button')).toBeFocused();
      await page.getByRole('button', { name: 'Prepare a candidate', exact: true }).click();
      const engineeringForm = page.locator('.engineering-request');
      await expect(engineeringForm.getByRole('combobox', { name: 'Engineering work', exact: true })).toBeFocused();
      await engineeringForm.getByRole('combobox', { name: 'Engineering repository', exact: true }).selectOption(`${repository.id}:1:${baseCommit}:browser-read-only@1`);
      await expect(engineeringForm.getByRole('button', { name: 'Run engineering fixture', exact: true })).toBeDisabled();
      await page.getByRole('button', { name: 'Back to engineering history', exact: true }).click();
      await page.getByRole('button', { name: 'Prepare a candidate', exact: true }).click();
      await expect(engineeringForm.getByRole('combobox', { name: 'Engineering repository', exact: true })).toHaveValue(`${repository.id}:1:${baseCommit}:browser-read-only@1`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(writes).toEqual([]); expect(errors).toEqual([]); expect(await budget(page)).toEqual(before);
    } finally { await page.unrouteAll({ behavior: 'wait' }); }
  });
}

async function budget(page: Page): Promise<BudgetProjection> {
  const response = await page.request.get(`${engagementPath}/budget`); expect(response.status()).toBe(200); return response.json();
}
