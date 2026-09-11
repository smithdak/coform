import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { DeliveryJobSchema } from '../packages/delivery/src/index.js';
import type { WorkItem } from '../packages/contracts/src/index.js';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const scopePath = '/api/engagements/eng-northstar';

// GET-only presentation records: no build, integration, promotion, or allowance use.
for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`delivery handoffs retain the exact record and task through refresh at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(60_000);
    const writes: string[] = []; const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport);
    expect(access?.fixture).toBe(true);
    await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toHaveText('Overview');
    const before = await (await page.request.get(`${scopePath}/budget`)).json();
    const response = await page.request.get(scopePath); expect(response.status()).toBe(200);
    const original = await response.json() as { scope: WorkItem['scope']; workItems: WorkItem[]; [key: string]: unknown };
    const scope = original.scope; const digest = 'a'.repeat(64); const baseCommit = 'b'.repeat(40); const candidateCommit = 'c'.repeat(40);
    const date = '2026-09-11T12:00:00.000Z';
    const binding = { schemaVersion: 1, planRevision: 1, policyVersion: 'read-only@1', requirements: [{ requirementId: 'read-only-condition', versionId: 'read-only-condition@1', artifactVersionId: 'read-only-condition-artifact', digest, acceptanceId: 'read-only-condition-acceptance' }] };
    const works = Array.from({ length: 10 }, (_, index) => ({ ...original.workItems[0]!, id: `read-only-release-work-${index}`, title: `Read-only release candidate ${index}`, status: 'verifying', revision: 7, planRevision: 1, policyVersion: 'read-only@1', businessBinding: binding, acceptanceRequirementVersions: ['read-only-condition@1'] }));
    const repository = { id: 'read-only-repository', name: 'Read-only repository', scope, revision: 1, baseCommit, candidateCommit };
    const environment = { id: 'read-only-staging', name: 'Read-only staging target', scope, revision: 1, requirementVersions: ['served-files@1'], planRevision: 1, policyVersion: 'read-only@1', verificationProfileDigest: digest, verifierActorId: 'read-only-verifier', requiredText: ['Read-only projection'], navigationPath: '/details.html' };
    const files = [{ path: 'index.html', digest, byteLength: 1 }];
    const builds = works.map((work, index) => DeliveryJobSchema.parse({ id: `read-only-build-${index}`, scope, revision: 1, kind: 'build', status: 'succeeded', summary: 'Synthetic GET projection of matching records, without execution.', workItemId: work.id, workRevision: 6, resultWorkRevision: index === 1 ? 6 : 7, requestedBy: { id: 'human-alex', kind: 'human' }, repositoryId: repository.id, repositoryRevision: 1, environmentId: environment.id, environmentRevision: 1, verificationProfileDigest: digest, requirementVersions: ['served-files@1'], planRevision: 1, policyVersion: 'read-only@1', businessBinding: binding, requirementsArtifactId: 'read-only-source', requirementsDigest: digest, baseCommit, candidateCommit, grantId: 'read-only-grant', fencingGeneration: 1, createdAt: date, updatedAt: date,
      candidate: { id: `read-only-snapshot-${index}`, scope, repositoryId: repository.id, baseCommit, candidateCommit, sourceDigest: digest, files, snapshotRef: 'read-only-snapshot' },
      output: { record: { id: `read-only-output-${index}`, scope, candidateId: `read-only-snapshot-${index}`, sourceDigest: digest, profileVersion: 'offline-node-build@1', imageDigest: digest, artifactDigest: digest, files, exitCode: 0, logDigest: digest }, files: [{ path: 'index.html', body: 'x' }], log: 'GET projection only.' },
      verification: { id: `read-only-checks-${index}`, scope, buildId: `read-only-output-${index}`, candidateId: `read-only-snapshot-${index}`, artifactDigest: digest, sourceDigest: digest, profileVersion: 'static-campaign-verifier@1', profileDigest: digest, verifier: { id: 'read-only-verifier', kind: 'service' }, checks: [{ requirementVersion: 'served-files@1', result: 'passed' }], logDigest: digest },
    }));
    builds[3] = DeliveryJobSchema.parse({ ...builds[3], engineeringCandidate: {
      id: 'read-only-engineering-receipt', scope, specId: 'read-only-spec', specDigest: digest, workItemId: works[3]!.id, workRevision: 5,
      runId: 'read-only-run', attemptId: 'read-only-attempt', actor: { id: 'read-only-agent', kind: 'agent' },
      runtimeId: 'read-only-runtime', runtimeRevision: 1, adapterVersion: 'fixture@1', mode: 'fixture', conformanceId: 'read-only-conformance',
      repositoryId: repository.id, repositoryRevision: 1, baseCommit, contextBundleId: 'read-only-context', contextBundleDigest: digest,
      budgetReservationId: 'read-only-reservation', grantId: 'read-only-grant', grantGeneration: 1, workspaceId: 'read-only-source-workspace',
      workerId: 'read-only-worker', fencingGeneration: 1, deadlineAt: '2026-09-11T12:02:00.000Z', operationId: 'read-only-publication',
      checkpointId: 'read-only-checkpoint', checkpointDigest: digest, candidateCommit, candidateRefId: 'read-only-private-ref',
      sourceDigest: digest, files, contributors: [{ id: 'read-only-agent', kind: 'agent' }], audience: ['human-alex'], status: 'confirmed',
      createdBy: { id: 'read-only-service', kind: 'service' }, observedAt: date,
    } });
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
      await page.goto('/?engagement=eng-northstar&view=code&channel=');
      await page.getByRole('group', { name: 'Build requests', exact: true }).getByRole('button').filter({ hasText: works[0]!.title }).click();
      await expect(page).toHaveURL(/#build=read-only-build-0$/);
      const build = page.getByRole('region', { name: 'Selected build result', exact: true });
      await expect(build).toBeFocused(); await expect(build.getByRole('heading', { name: works[0]!.title, exact: true })).toBeVisible();
      const handoff = build.getByRole('link', { name: 'Review release authority', exact: true });
      await expect(handoff).toHaveAttribute('href', /#candidate=read-only-build-0$/);
      await handoff.click();
      const candidate = page.getByRole('region', { name: 'Selected release candidate', exact: true });
      await expect(candidate).toBeFocused(); await expect(candidate.getByRole('heading', { name: works[0]!.title, exact: true })).toBeVisible();
      await expect(candidate).toContainText('Ready for review'); await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-delivery-candidate-${viewport.width}.png` });
      await page.goBack(); await expect(build).toBeFocused(); await expect(build.getByRole('heading', { name: works[0]!.title, exact: true })).toBeVisible();
      await page.goForward(); await expect(candidate.getByRole('heading', { name: works[0]!.title, exact: true })).toBeVisible();
      await page.reload(); await expect(candidate).toBeFocused(); await expect(candidate.getByRole('heading', { name: works[0]!.title, exact: true })).toBeVisible();
      await candidate.getByRole('button', { name: 'Back to candidates', exact: true }).click();
      await expect(page.locator('[data-release-id="read-only-build-0"]')).toBeFocused();
      await expect(page).toHaveURL(/#releases=candidates$/);
      await page.reload(); await expect(candidate).toHaveCount(0); await expect(page.getByRole('group', { name: 'Candidates records', exact: true })).toBeVisible();
      await page.locator('[data-release-id="read-only-build-1"]').click();
      await expect(candidate).toContainText('Needs a fresh build');
      const freshBuild = candidate.getByRole('link', { name: 'Review build setup', exact: true });
      await expect(freshBuild).toHaveAttribute('href', /#build=read-only-build-1&setup=1$/); await freshBuild.click();
      const work = page.getByRole('combobox', { name: 'Delivery work', exact: true });
      await expect(work).toBeVisible(); await expect(work).toHaveValue(works[1]!.id); await expect(work).toBeFocused();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-delivery-setup-${viewport.width}.png` });
      await page.reload(); await expect(work).toHaveValue(works[1]!.id);
      await page.getByRole('button', { name: 'Back to history', exact: true }).click();
      await expect(page.getByRole('group', { name: 'Build requests', exact: true }).getByRole('button').filter({ hasText: works[1]!.title })).toBeFocused();
      expect(new URL(page.url()).hash).toBe('');
      await page.reload(); await expect(build).toHaveCount(0); await expect(work).toBeHidden();

      await page.goto('/?engagement=eng-northstar&view=releases&channel=#candidate=read-only-build-3');
      await expect(candidate).toContainText('Needs integration');
      const integration = candidate.getByRole('link', { name: 'Review development integration', exact: true });
      await expect(integration).toHaveAttribute('href', /#build=read-only-build-3$/); await integration.click();
      await expect(build).toBeFocused(); await expect(build.getByRole('heading', { name: works[3]!.title, exact: true })).toBeVisible();
      await expect(build.getByRole('button', { name: 'Integrate verified candidate', exact: true })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-delivery-integration-${viewport.width}.png` });
      await page.goBack(); await expect(candidate.getByRole('heading', { name: works[3]!.title, exact: true })).toBeVisible();

      await page.getByRole('navigation', { name: 'Release sections', exact: true }).getByRole('button', { name: 'Current staging', exact: true }).click();
      await page.locator('[data-release-id="read-only-release-0"]').click();
      await expect(page).toHaveURL(/#release=read-only-release-0$/);
      await page.reload();
      const operation = page.getByRole('region', { name: 'Selected release result', exact: true });
      await expect(operation).toBeFocused(); await expect(operation).toContainText('Inspect the staged result');
      await operation.getByRole('button', { name: 'Back to current staging', exact: true }).click();
      await expect(page.locator('[data-release-id="read-only-release-0"]')).toBeFocused();
      expect(new URL(page.url()).hash).toBe('');

      await page.goto('/?engagement=eng-northstar&view=releases&channel=#candidate=unavailable-build');
      await expect(candidate).toBeFocused(); await expect(candidate).toContainText('This record is no longer available.');
      await expect(candidate.getByRole('button', { name: 'Review & authorize', exact: true })).toHaveCount(0);
      await candidate.getByRole('button', { name: 'Back to candidates', exact: true }).click();
      await expect(page.getByRole('group', { name: 'Candidates records', exact: true })).toBeFocused();
      await page.goto('/?engagement=eng-northstar&view=code&channel=#build=unavailable-build&setup=1');
      await expect(build).toBeFocused(); await expect(build).toContainText('This build is no longer available.');
      await expect(work).toBeHidden();
      await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-delivery-unavailable-${viewport.width}.png` });
      await build.getByRole('button', { name: 'Back to history', exact: true }).click();
      await expect(page.getByRole('group', { name: 'Build requests', exact: true })).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(writes).toEqual([]); expect(errors).toEqual([]);
      expect(await (await page.request.get(`${scopePath}/budget`)).json()).toEqual(before);
    } finally { await page.unrouteAll({ behavior: 'wait' }); }
  });
}
