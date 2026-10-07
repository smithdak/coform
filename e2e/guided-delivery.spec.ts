import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { DeliveryJobSchema } from '../packages/delivery/src/index.js';
import { EngineeringConfigurationSchema, EngineeringJobSchema, type WorkItem } from '../packages/contracts/src/index.js';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const scopePath = '/api/engagements/eng-northstar';

// GET-only presentation records: no build, integration, promotion, or allowance use.
for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`guided delivery resolves prerequisites and follows the existing operation without new authority at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(90_000);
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
    const binding = { schemaVersion: 1 as const, planRevision: 1, policyVersion: 'read-only@1', requirements: [{ requirementId: 'read-only-condition', versionId: 'read-only-condition@1', artifactVersionId: 'read-only-condition-artifact', digest, acceptanceId: 'read-only-condition-acceptance' }] };
    const { dependencyPlanBinding: _planBinding, prerequisiteBinding: _prerequisiteBinding, ...workTemplate } = original.workItems[0]!;
    const works: WorkItem[] = Array.from({ length: 10 }, (_, index): WorkItem => ({ ...workTemplate, id: `read-only-release-work-${index}`, title: `Guided delivery task ${index}`, executionKind: 'document', dependencyIds: [], status: 'verifying', revision: 7, planRevision: 1, policyVersion: 'read-only@1', businessBinding: binding, acceptanceRequirementVersions: ['read-only-condition@1'] }));
    const { businessBinding: _businessBinding, ...unboundWork } = works[4]!;
    works[4] = { ...unboundWork, acceptanceRequirementVersions: [] };
    works[5] = { ...works[5]!, executionKind: 'engineering', status: 'blocked', assignee: { id: 'agent-lumen', kind: 'agent' } };
    works[6] = { ...works[6]!, executionKind: 'engineering', status: 'blocked', assignee: { id: 'agent-lumen', kind: 'agent' } };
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
    const reconciliation = DeliveryJobSchema.parse({ ...releases[1], id: 'read-only-release-reconciliation', kind: 'reconcile', status: 'uncertain', sourceReleaseJobId: releases[1]!.id, summary: 'Synthetic reconciliation with unresolved outcome.' });
    let includeReconciliation = false;
    const integration = DeliveryJobSchema.parse({ ...builds[3], id: 'read-only-integration', kind: 'integrate', status: 'uncertain', sourceBuildJobId: builds[3]!.id, summary: 'Synthetic integration awaiting original operation inspection.' });
    let includeIntegration = false;
    const runtime = { id: 'read-only-runtime', scope, revision: 1, adapterId: 'fixture-adapter', adapterVersion: 'fixture@1', mode: 'fixture', enabled: true,
      capabilities: { structuredOutput: true, interrupt: true, resume: 'artifact-checkpoint', toolAuthorization: 'pre-execution', usage: 'unavailable', isolationProfiles: ['brokered-files@1'] }, conformanceId: 'read-only-conformance', profileVersion: 'brokered-files@1' };
    const configuration = EngineeringConfigurationSchema.omit({ conformance: true }).parse({ repositories: [{ id: repository.id, name: repository.name, scope, revision: 1, baseCommit, pathPolicy: { version: 'read-only@1', allowedPaths: ['index.html'], protectedPaths: ['build.mjs'] } }], runtimes: [runtime] });
    const engineering = EngineeringJobSchema.parse({ id: 'read-only-engineering', scope, revision: 1, workItemId: works[6]!.id, workRevision: 7, requestedBy: { id: 'human-alex', kind: 'human' },
      specId: 'read-only-spec', runtimeId: runtime.id, repositoryId: repository.id, requirementsArtifactId: 'read-only-source', requirementsDigest: digest,
      status: 'blocked', summary: 'Synthetic original source publication needs confirmation.', candidateOperationId: 'read-only-publication',
      budgetReservationId: 'read-only-reservation', attemptId: 'read-only-attempt', grantId: 'read-only-grant', workspaceId: 'read-only-workspace', fencingGeneration: 1, createdAt: date, updatedAt: date });
    const projection = { ...original, workItems: [...original.workItems, ...works], requirementVersions: [{ id: 'read-only-condition@1', requirementId: 'read-only-condition', revision: 1, artifactVersionId: 'read-only-condition-artifact', digest, title: 'Read-only business condition', condition: 'This synthetic condition is browser presentation data only.', source: { artifactVersionId: 'read-only-source', artifactDigest: digest }, verification: { profileVersion: 'human-review@1' } }], requirementAcceptances: [{ id: 'read-only-condition-acceptance', requirementVersionId: 'read-only-condition@1', requirementDigest: digest, outcome: 'accepted', actor: { id: 'human-alex', kind: 'human' } }] };
    await page.route('**/api/**', async route => {
      const request = route.request(); const pathname = new URL(request.url()).pathname;
      if (request.method() !== 'GET') { writes.push(`${request.method()} ${pathname}`); await route.abort('blockedbyclient'); return; }
      if (pathname === scopePath) { await route.fulfill({ json: projection }); return; }
      if (pathname === `${scopePath}/delivery`) { await route.fulfill({ json: { repositories: [repository], environments: [environment], jobs: [...builds, ...(includeIntegration ? [integration] : releases), ...(includeReconciliation ? [reconciliation] : [])], activeReleases: [{ environmentId: environment.id, releaseId: releases[0]!.operationId, jobId: releases[0]!.id, artifactDigest: digest }] } }); return; }
      if (pathname === `${scopePath}/engineering`) { await route.fulfill({ json: { ...configuration, jobs: [engineering] } }); return; }
      await route.continue();
    });
    try {
      const openSetup = async (index: number) => {
        await page.goto(`/?engagement=eng-northstar&view=code&channel=#build=read-only-build-${index}&setup=1`);
        await expect(page.getByRole('combobox', { name: 'Delivery work', exact: true })).toHaveValue(works[index]!.id);
      };
      const setup = page.getByRole('region', { name: 'Build setup next step', exact: true });
      await openSetup(0);
      await expect(setup.getByRole('heading', { name: 'Choose accepted requirements', exact: true })).toBeVisible();
      const submit = page.getByRole('button', { name: 'Request build & verification', exact: true });
      await expect(submit).toBeDisabled();
      await setup.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-build-requirements-${viewport.width}.png` });
      const chooseRequirements = setup.getByRole('button', { name: 'Choose requirements', exact: true });
      await chooseRequirements.focus(); await page.keyboard.press('Enter');
      const requirements = page.getByRole('combobox', { name: 'Accepted requirements', exact: true });
      await expect(requirements).toBeFocused();
      const acceptedSource = await requirements.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).find(Boolean));
      expect(acceptedSource, 'The isolated fixture includes an accepted source.').toBeTruthy();
      await requirements.selectOption(acceptedSource!);
      await expect(setup).toContainText('Build setup is ready to review'); await expect(submit).toBeEnabled();
      const candidateCommitInput = page.locator('input[name="build-candidate"]');
      await candidateCommitInput.fill('c');
      await expect(setup).toContainText('Enter the full source revision'); await expect(submit).toBeDisabled();
      await setup.getByRole('button', { name: 'Complete candidate commit', exact: true }).click();
      await expect(candidateCommitInput).toBeFocused(); await candidateCommitInput.fill(candidateCommit);
      await expect(submit).toBeEnabled();
      await setup.scrollIntoViewIfNeeded(); await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-build-ready-${viewport.width}.png` });

      await openSetup(4);
      await expect(setup).toContainText('Select accepted business conditions');
      await setup.getByRole('button', { name: 'Review task', exact: true }).click();
      const task = page.getByRole(viewport.width <= 760 ? 'dialog' : 'complementary', { name: 'Work details', exact: true });
      await expect(task.getByRole('heading', { name: works[4]!.title, exact: true })).toBeVisible();
      await task.getByRole('button', { name: 'Close work details', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await page.goto('/?engagement=eng-northstar&view=code&channel=#build=read-only-build-3');
      const build = page.getByRole('region', { name: 'Selected build result', exact: true });
      const buildGuide = build.getByRole('region', { name: 'Build next step', exact: true });
      await expect(buildGuide).toContainText('Review the existing repository operation');
      await expect(buildGuide.getByRole('button', { name: 'Integrate verified candidate', exact: true })).toBeDisabled();
      await buildGuide.getByRole('button', { name: 'Open existing operation', exact: true }).click();
      await expect(page).toHaveURL(/#release=read-only-release-1$/);
      const release = page.getByRole('region', { name: 'Selected release result', exact: true });
      await expect(release).toBeFocused();
      await expect(release.getByRole('button', { name: 'Reconcile operation', exact: true })).toBeEnabled();
      await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-release-uncertain-${viewport.width}.png` });
      includeReconciliation = true; await page.reload();
      await expect(release.getByRole('button', { name: 'Reconcile operation', exact: true })).toHaveCount(0);
      await release.getByRole('link', { name: 'Open reconciliation', exact: true }).click();
      await expect(page).toHaveURL(/#release=read-only-release-reconciliation$/);
      await expect(release).toBeFocused(); await expect(release).toContainText('Reconciliation needs an operator');
      await expect(release.getByRole('button', { name: 'Reconcile operation', exact: true })).toHaveCount(0);
      await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-release-reconciliation-${viewport.width}.png` });

      includeReconciliation = false; includeIntegration = true;
      await page.goto('/?engagement=eng-northstar&view=code&channel=#build=read-only-build-3');
      await buildGuide.getByRole('button', { name: 'Open existing operation', exact: true }).click();
      const operation = page.locator('[data-operation-id="read-only-integration"]');
      await expect(operation.locator('summary')).toBeFocused();
      await expect(operation.getByText(works[3]!.title, { exact: true })).toHaveCount(1);
      await expect(operation.getByText('Needs reconciliation', { exact: true })).toHaveCount(1);
      await expect(operation.getByRole('heading', { name: repository.name, exact: true })).toBeVisible();
      await expect(operation.getByRole('button', { name: 'Reconcile development integration', exact: true })).toBeEnabled();
      await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-integration-uncertain-${viewport.width}.png` });
      await page.getByRole('button', { name: 'Back to history', exact: true }).click();

      await page.goto('/?engagement=eng-northstar&view=releases&channel=#candidate=read-only-build-1');
      const candidate = page.getByRole('region', { name: 'Selected release candidate', exact: true });
      await expect(candidate).toContainText('Needs a fresh build');
      await expect(candidate.getByRole('button', { name: 'Review & authorize', exact: true })).toHaveCount(0);
      await candidate.getByRole('link', { name: 'Review build setup', exact: true }).click();
      await expect(page.getByRole('combobox', { name: 'Delivery work', exact: true })).toHaveValue(works[1]!.id);
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await page.goto('/?engagement=eng-northstar&view=code&channel=#engineering=read-only-release-work-5');
      const engineeringForm = page.locator('.engineering-request');
      const engineeringGuide = page.getByRole('region', { name: 'Engineering setup next step', exact: true });
      await expect(engineeringGuide).toContainText('Choose the source repository');
      await engineeringGuide.getByRole('button', { name: 'Choose repository', exact: true }).click();
      const sourceRepository = engineeringForm.getByRole('combobox', { name: 'Engineering repository', exact: true });
      await expect(sourceRepository).toBeFocused();
      await sourceRepository.selectOption(`${repository.id}:1:${baseCommit}:read-only@1`);
      await expect(engineeringGuide).toContainText('Choose the engineering runtime');
      await engineeringGuide.getByRole('button', { name: 'Choose runtime', exact: true }).click();
      const fixture = engineeringForm.getByRole('combobox', { name: 'Configured engineering runtime', exact: true });
      await expect(fixture).toBeFocused(); await fixture.selectOption(`${runtime.id}:1`);
      await expect(engineeringGuide).toContainText('Choose accepted requirements');
      await engineeringGuide.scrollIntoViewIfNeeded(); await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-engineering-requirements-${viewport.width}.png` });
      await engineeringForm.getByRole('combobox', { name: 'Engineering accepted requirements', exact: true }).selectOption(acceptedSource!);
      await expect(engineeringGuide).toContainText('Engineering setup is ready to review');
      await expect(engineeringForm.getByRole('button', { name: 'Run engineering fixture', exact: true })).toBeEnabled();
      await engineeringForm.getByRole('combobox', { name: 'Engineering work', exact: true }).selectOption(works[6]!.id);
      await page.getByRole('button', { name: 'Close work details', exact: true }).click();
      await expect(engineeringGuide).toContainText('Resolve the existing publication first');
      await expect(engineeringForm.getByRole('button', { name: 'Run engineering fixture', exact: true })).toBeDisabled();
      await engineeringGuide.getByRole('button', { name: 'Open existing request', exact: true }).click();
      const engineeringResult = page.getByRole('region', { name: 'Selected engineering result', exact: true });
      await expect(engineeringResult).toBeFocused();
      await expect(engineeringResult).toContainText('Wait for candidate confirmation');
      await expect(engineeringResult).toContainText('ask the installation operator');
      await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-engineering-publication-${viewport.width}.png` });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(writes).toEqual([]); expect(errors).toEqual([]);
      expect(await (await page.request.get(`${scopePath}/budget`)).json()).toEqual(before);
      expect(await (await page.request.get(scopePath)).json()).toEqual(original);
    } finally { await page.unrouteAll({ behavior: 'wait' }); }
  });
}
