import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { DeliveryJobSchema, IntegrationConflictSchema, digest, integrationConflictPayload } from '../packages/delivery/src/index';
import type { WorkItem } from '../packages/contracts/src/index';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`review a retained integration conflict and withdraw a queued decision at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/'); expect(access?.fixture).toBe(true); expect(new URL(page.url()).origin).toBe(access!.url);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex); await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();
    const scopePath = '/api/engagements/eng-northstar';
    const original = await (await page.request.get(scopePath)).json() as { scope: WorkItem['scope']; workItems: WorkItem[] };
    const scope = original.scope; const date = new Date().toISOString(); const fingerprint = 'a'.repeat(64); const baseCommit = 'b'.repeat(40); const candidateCommit = 'c'.repeat(40);
    const works = [0, 1].map(index => ({ ...original.workItems[0]!, id: `queue-ui-work-${index}`, title: index ? 'Pending reviewed candidate' : 'Candidate requiring rework', executionKind: 'engineering' as const, status: 'verifying' as const }));
    const authorization = { id: 'queue-ui-human-decision', scope, actor: { id: 'human-alex', kind: 'human' }, authorityKind: 'human-decision', repositoryId: 'queue-ui-repository', repositoryRevision: 1, candidateReceiptId: 'queue-ui-candidate', baseCommit, candidateCommit, checkpointDigest: fingerprint, sourceDigest: fingerprint, buildId: 'queue-ui-build', artifactDigest: fingerprint, verificationId: 'queue-ui-verification', verificationProfileDigest: fingerprint, requirementVersions: ['scenario@1'], planRevision: 1, policyVersion: 'queue-ui@1', expiresAt: new Date(Date.now() + 300_000).toISOString() };
    let conflict = IntegrationConflictSchema.parse({ version: 'git-integration-conflict@1', scope, repositoryId: authorization.repositoryId, repositoryRevision: 1, candidateReceiptId: authorization.candidateReceiptId, expectedBase: baseCommit, currentHead: 'd'.repeat(40), candidateCommit, sourceDigest: fingerprint, candidateChangedPaths: ['src/issues.js'], headChangedPaths: ['src/issues.js'], overlappingPaths: ['src/issues.js'], conflictingPaths: ['src/issues.js'], observedAt: date, digest: fingerprint });
    conflict = { ...conflict, digest: digest(integrationConflictPayload(conflict)) };
    let jobs = works.map((work, index) => DeliveryJobSchema.parse({ id: `queue-ui-job-${index}`, scope, revision: 1, kind: 'integrate', status: index ? 'queued' : 'blocked', summary: 'Synthetic browser presentation record; actual queue and Git effects are tested separately.', workItemId: work.id, workRevision: 1, requestedBy: authorization.actor, repositoryId: authorization.repositoryId, repositoryRevision: 1, environmentId: 'queue-ui-environment', environmentRevision: 1, verificationProfileDigest: fingerprint, requirementVersions: ['scenario@1'], planRevision: 1, policyVersion: 'queue-ui@1', requirementsArtifactId: 'queue-ui-requirements', requirementsDigest: fingerprint, baseCommit, candidateCommit, grantId: 'queue-ui-grant', fencingGeneration: 1, integrationAuthorization: authorization, integrationQueue: { sequence: index + 1, admittedAt: date, authorizationId: authorization.id }, ...(index ? {} : { integrationConflict: conflict, failureCode: 'STALE_HEAD' }), createdAt: date, updatedAt: date }));
    const writes: unknown[] = []; const reworks: unknown[] = [];
    const baseAdoption = { id: 'browser-reviewed-base', digest: fingerprint };
    await page.route('**/api/**', async route => {
      const request = route.request(); const path = new URL(request.url()).pathname;
      if (path === '/api/delivery/jobs/queue-ui-job-1/cancel-integration' && request.method() === 'POST') {
        writes.push(request.postDataJSON()); jobs = jobs.map(job => job.id === 'queue-ui-job-1' ? { ...job, revision: 2, status: 'cancelled', summary: 'Synthetic queued decision withdrawn.' } : job);
        await route.fulfill({ json: { job: jobs[1] } }); return;
      }
      if (path === '/api/delivery/jobs/queue-ui-job-0/rework-integration' && request.method() === 'POST') {
        reworks.push(request.postDataJSON()); works[0] = { ...works[0]!, status: 'rework', revision: works[0]!.revision + 1, objective: request.postDataJSON().objective } as typeof works[number];
        await route.fulfill({ json: { workItem: works[0], rework: { id: 'browser-rework' } } }); return;
      }
      if (path === `${scopePath}/engineering` && request.method() === 'GET') { await route.fulfill({ json: { repositories: [{ id: authorization.repositoryId, name: 'Reviewed project repository', scope, revision: 1, baseCommit: conflict.currentHead, baseAdoption, pathPolicy: { version: 'browser@1', allowedPaths: ['src/issues.js'], protectedPaths: [] } }], runtimes: [], jobs: [] } }); return; }
      if (request.method() !== 'GET') { await route.abort('blockedbyclient'); throw new Error('Unexpected browser mutation in presentation-only fixture'); }
      if (path === scopePath) { await route.fulfill({ json: { ...original, workItems: [...original.workItems, ...works] } }); return; }
      if (path === `${scopePath}/delivery`) { await route.fulfill({ json: { repositories: [{ id: authorization.repositoryId, name: 'Reviewed project repository', scope, revision: 1 }], environments: [], jobs, activeReleases: [] } }); return; }
      await route.continue();
    });
    await page.goto('/?engagement=eng-northstar&view=code&channel='); await page.getByRole('button', { name: 'Development integration (2)', exact: true }).click();
    const failed = page.locator('[data-operation-id="queue-ui-job-0"]'); const waiting = page.locator('[data-operation-id="queue-ui-job-1"]');
    await failed.locator('summary').first().click(); await waiting.locator('summary').first().click();
    await expect(failed.getByRole('region', { name: 'Recorded integration conflict' })).toContainText('src/issues.js');
    await expect(failed).toContainText(conflict.currentHead); await expect(waiting).toContainText('Waiting does not extend it');
    await waiting.getByRole('button', { name: 'Withdraw queued integration', exact: true }).click();
    const reason = waiting.getByRole('textbox', { name: 'Reason for withdrawing integration', exact: true });
    await reason.fill('Rework the candidate after reviewing the advanced branch.');
    await page.addScriptTag({ path: axePath });
    expect(await page.evaluate(async () => {
      const axe = (window as unknown as { axe: { run: (context: Element, options: unknown) => Promise<{ violations: unknown[] }> } }).axe;
      return (await axe.run(document.querySelector('.engineering-operations')!, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations;
    })).toEqual([]);
    expect(await page.locator('.engineering-operations').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await waiting.locator('.form-actions button').evaluateAll(buttons => buttons.every(button => { const bounds = button.getBoundingClientRect(); return bounds.left >= 0 && bounds.right <= window.innerWidth; }))).toBe(true);
    await page.screenshot({ path: `artifacts/screenshots/integration-queue-${viewport.width}.png`, fullPage: true });
    const withdrawal = waiting.getByRole('button', { name: 'Withdraw before execution', exact: true }); await withdrawal.focus(); await page.keyboard.press('Enter');
    await expect(waiting).toContainText('Cancelled'); expect(writes).toEqual([{ expectedRevision: 1, reason: 'Rework the candidate after reviewing the advanced branch.' }]);
    // Hold the next app animation frame so a slow frame can arrive after the
    // user has selected the objective. Opening a form must not later steal
    // that focus and send the edit into the reason field instead.
    await page.evaluate(() => {
      const originalFrame = window.requestAnimationFrame.bind(window);
      const frames: FrameRequestCallback[] = [];
      window.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
      (window as unknown as { releaseReviewFrames: () => void }).releaseReviewFrames = () => {
        window.requestAnimationFrame = originalFrame;
        for (const callback of frames) callback(performance.now());
      };
    });
    await failed.getByRole('button', { name: 'Review conflict rework', exact: true }).click();
    const objective = failed.getByRole('textbox', { name: 'Updated engineering objective' });
    await objective.focus();
    await page.evaluate(() => (window as unknown as { releaseReviewFrames: () => void }).releaseReviewFrames());
    await expect(objective).toBeFocused();
    await objective.fill('Keep the integrated issue workflow and resolve the conflicting priority changes.');
    await failed.getByRole('textbox', { name: 'Reason for this base review' }).fill('Reviewed both candidates and the adopted development base.');
    await expect(objective).toHaveValue('Keep the integrated issue workflow and resolve the conflicting priority changes.');
    expect(await failed.locator('.repository-base-review').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await failed.locator('.repository-base-review .form-actions button').evaluateAll(buttons => buttons.every(button => { const bounds = button.getBoundingClientRect(); return bounds.left >= 0 && bounds.right <= window.innerWidth; }))).toBe(true);
    await page.screenshot({ path: `artifacts/screenshots/integration-rework-${viewport.width}.png`, fullPage: true });
    const reworkButton = failed.getByRole('button', { name: 'Record conflict rework', exact: true }); await reworkButton.focus(); await page.keyboard.press('Enter');
    await expect(failed.getByRole('link', { name: 'Prepare a fresh engineering candidate' })).toBeVisible();
    expect(reworks).toEqual([{ expectedRevision: 1, expectedWorkRevision: original.workItems[0]!.revision, expectedAdoption: baseAdoption, objective: 'Keep the integrated issue workflow and resolve the conflicting priority changes.', reason: 'Reviewed both candidates and the adopted development base.' }]);
    expect(errors).toEqual([]);
  });
}
