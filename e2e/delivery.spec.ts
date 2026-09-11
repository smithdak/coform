import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { acceptedConditionFixture, selectFixtureCondition } from './helpers/conditions';
import { openWorkspaceView } from './workspace-navigation';
import { openReleaseCandidate, openReleaseResult } from './helpers/releases';
import type { ArtifactVersion, SharedDocument, WorkItem } from '../packages/contracts/src/index.js';
import type { DeliveryJob } from '../packages/delivery/src/index.js';

// This opt-in story uses the installed real API, Git fixture, Docker builder,
// protected verifier, filesystem release adapter and separate preview server.
// It creates its own synthetic work; no model execution or client release is implied.
test('exact committed source is built, verified, human-authorized and usable on the separate staging host', async ({ page, context }) => {
  test.skip(process.env['COFORM_TEST_DELIVERY'] !== '1', 'Requires the configured local delivery supervisor and synthetic Git fixture.');
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  const fixture = JSON.parse(await readFile(new URL('../data/delivery/fixture.json', import.meta.url), 'utf8')) as {
    scope: { engagementId: string }; repositoryId: string; environmentId: string;
    baseCommit: string; candidateCommit: string; requirementsContent: string;
  };
  const access = JSON.parse(await readFile(new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string } };
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto('/');
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Conversation');
  const appOrigin = new URL(page.url()).origin;
  const engagementPath = `/api/engagements/${fixture.scope.engagementId}`;
  const title = `Synthetic staging browser ${randomUUID().slice(0, 8)}`;
  const requirementsTitle = `Protected staging requirements ${randomUUID().slice(0, 8)}`;
  const { document } = await command<{ document: SharedDocument }>(page, `${engagementPath}/documents`, {
    title: requirementsTitle, content: fixture.requirementsContent,
  });
  const { artifact: requirements } = await command<{ artifact: ArtifactVersion }>(page, `/api/documents/${document.id}/accept`, { expectedRevision: document.revision });

  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const workDialog = page.getByRole('dialog');
  await workDialog.getByLabel('Task title').fill(title);
  await workDialog.getByLabel('Objective', { exact: true }).fill('Synthetic local acceptance: build the exact committed campaign, inspect protected checks, explicitly authorize staging, then exercise the actual served website. Customer acceptance is a separate decision.');
  await workDialog.getByLabel('Assign to').selectOption('human-alex');
  await workDialog.getByRole('checkbox', { name: new RegExp(`${requirementsTitle}.*revision 1`) }).check();
  await workDialog.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  const initialState = await get<{ workItems: WorkItem[] }>(page, engagementPath);
  let work = initialState.workItems.find((item) => item.title === title)!;
  const condition = await acceptedConditionFixture(page, fixture.scope.engagementId, requirements, `Delivery condition ${title}`, 'A visitor can read the campaign heading, activate the preview check, and navigate to launch details and back.');
  work = await selectFixtureCondition(page, work, condition.ref);
  expect(work.inputArtifactIds).toContain(requirements.id);

  await openWorkspaceView(page, 'Code');
  await page.getByRole('button', { name: 'Request a build', exact: true }).click();
  const buildRequest = page.locator('.build-request');
  await expect(buildRequest).toBeVisible();
  await page.getByRole('combobox', { name: 'Repository', exact: true }).selectOption(fixture.repositoryId);
  await page.getByRole('combobox', { name: 'Staging environment', exact: true }).selectOption(fixture.environmentId);
  await page.getByRole('combobox', { name: 'Delivery work', exact: true }).selectOption(work.id);
  await page.getByRole('combobox', { name: 'Accepted requirements', exact: true }).selectOption(requirements.id);
  await expect(page.getByRole('textbox', { name: /^Base commit/ })).toHaveValue(fixture.baseCommit);
  await expect(page.getByRole('textbox', { name: /^Candidate commit/ })).toHaveValue(fixture.candidateCommit);
  await page.getByRole('button', { name: 'Back to history', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Delivery work', exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Request a build', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Delivery work', exact: true })).toHaveValue(work.id);
  await expect(page.getByRole('combobox', { name: 'Accepted requirements', exact: true })).toHaveValue(requirements.id);
  await page.locator('.build-request').getByText('Protected verification scope', { exact: true }).click();
  await expect(page.locator('.verification-scope')).toContainText('They do not establish every prose requirement or business outcome.');
  await expect(page.locator('.verification-scope')).toContainText('/details.html');

  // An actual stale Git revision must block before verification, with no fabricated pass.
  await page.getByRole('textbox', { name: /^Candidate commit/ }).fill(fixture.baseCommit);
  const firstResponse = page.waitForResponse((response) => response.url().endsWith(`/api/work-items/${work.id}/delivery/build`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Request build & verification' }).click();
  const firstReply = await firstResponse;
  expect(firstReply.ok(), await firstReply.text()).toBe(true);
  const first = await firstReply.json() as { job: DeliveryJob };
  let blocked: DeliveryJob | undefined;
  await expect.poll(async () => { blocked = (await get<{ job: DeliveryJob }>(page, `/api/delivery/jobs/${first.job.id}`)).job; return blocked.status; }, { timeout: 60_000 }).toBe('blocked');
  expect(blocked?.failureCode).toBe('STALE_HEAD');
  expect(blocked?.verification).toBeUndefined();
  await expect(page.locator('.build-detail .delivery-failure')).toContainText('STALE_HEAD');
  await expect(page.locator('.build-detail')).toContainText('No passing independent verification recorded.');
  await expect(page.locator('.build-detail')).not.toContainText('Checks passed');

  await page.getByRole('button', { name: 'Review build setup', exact: true }).click();
  await page.getByRole('combobox', { name: 'Delivery work', exact: true }).selectOption(work.id);
  await page.getByRole('textbox', { name: /^Candidate commit/ }).fill(fixture.candidateCommit);
  await expect(page.getByRole('button', { name: 'Request build & verification' })).toBeEnabled();
  const buildResponse = page.waitForResponse((response) => response.url().endsWith(`/api/work-items/${work.id}/delivery/build`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Request build & verification' }).click();
  const buildReply = await buildResponse;
  expect(buildReply.ok(), await buildReply.text()).toBe(true);
  const requested = await buildReply.json() as { job: DeliveryJob };
  let build: DeliveryJob | undefined;
  await expect.poll(async () => { build = (await get<{ job: DeliveryJob }>(page, `/api/delivery/jobs/${requested.job.id}`)).job; return build.status; }, { timeout: 60_000 }).toBe('succeeded');
  expect(build?.candidate?.candidateCommit).toBe(fixture.candidateCommit);
  expect(build?.output?.record.candidateId).toBe(build?.candidate?.id);
  expect(build?.verification?.buildId).toBe(build?.output?.record.id);
  expect(build?.verification?.artifactDigest).toBe(build?.output?.record.artifactDigest);
  expect(build?.verification?.checks.length).toBeGreaterThan(0);
  expect(build?.requirementsArtifactId).toBe(requirements.id);
  expect(build?.requirementsDigest).toBe(requirements.digest);
  expect(build?.businessBinding?.requirements).toEqual([condition.ref]);
  expect(build?.requirementVersions).not.toContain(condition.version.id);
  await expect(page.locator('.build-detail .business-conditions')).toContainText(condition.version.condition);
  expect(build?.verification?.verifier.kind).toBe('service');
  await expect(page.locator('.build-detail')).toContainText('Checks passed');
  await page.locator('.build-detail').getByText('Build log', { exact: true }).click();
  await expect(page.locator('.build-log pre')).toContainText('Built the committed synthetic campaign website');
  await page.getByRole('button', { name: 'Close work details' }).click();
  await page.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-delivery-code.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-delivery-code-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1050 });

  await openWorkspaceView(page, 'Releases');
  await openReleaseCandidate(page, build!.id, title);
  const candidate = page.locator('.release-candidate').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await expect(candidate).toContainText('Customer acceptance remains a separate decision.');
  await expect(candidate.getByRole('button', { name: 'Review & authorize' })).toBeEnabled();
  const before = await get<{ jobs: DeliveryJob[]; activeReleases: Array<{ environmentId: string; releaseId: string }> }>(page, `${engagementPath}/delivery`);
  expect(before.jobs.filter((job) => job.sourceBuildJobId === build!.id && job.kind === 'release')).toEqual([]);
  const expectedPrevious = before.activeReleases.find((item) => item.environmentId === fixture.environmentId)?.releaseId ?? null;
  await candidate.getByRole('button', { name: 'Review & authorize' }).click();
  const approval = page.getByRole('dialog', { name: 'Authorize this staging release' });
  await expect(approval).toContainText(fixture.candidateCommit);
  await expect(approval).toContainText(build!.output!.record.artifactDigest);
  await expect(approval.getByRole('button', { name: 'Authorize staging release', exact: true })).toBeDisabled();
  await approval.getByLabel('Reason for release').fill('Authorize this synthetic, independently checked candidate for private staging inspection only. Customer outcome acceptance remains pending.');
  await expect(approval.getByRole('button', { name: 'Authorize staging release', exact: true })).toBeDisabled();
  await approval.getByRole('checkbox', { name: /I authorize this exact build/ }).check();
  await page.screenshot({ path: 'artifacts/screenshots/ux-overview-releases-delivery-authorization.png', fullPage: true });
  const releaseResponse = page.waitForResponse((response) => response.url().endsWith(`/api/delivery/jobs/${build!.id}/authorize-release`) && response.request().method() === 'POST');
  await approval.getByRole('button', { name: 'Authorize staging release', exact: true }).click();
  const response = await releaseResponse;
  expect(response.ok(), await response.text()).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({ expectedWorkRevision: build!.resultWorkRevision, environmentId: fixture.environmentId, expectedEnvironmentRevision: build!.environmentRevision, expectedPreviousReleaseId: expectedPrevious });
  const { job: release } = await response.json() as { job: DeliveryJob };
  let promoted: DeliveryJob | undefined;
  await expect.poll(async () => { promoted = (await get<{ job: DeliveryJob }>(page, `/api/delivery/jobs/${release.id}`)).job; return promoted.status; }, { timeout: 60_000 }).toBe('succeeded');
  expect(promoted?.receipt?.status).toBe('confirmed');
  expect(promoted?.receipt?.artifactDigest).toBe(build!.output!.record.artifactDigest);
  expect(promoted?.authorization?.actor.kind).toBe('human');
  const after = await get<{ workItems: WorkItem[] }>(page, engagementPath);
  expect(after.workItems.find((item) => item.id === work.id)).toMatchObject({ status: 'verifying', customerAcceptance: 'pending' });

  await openReleaseResult(page, release.id, title);
  const operation = page.locator('.release-operation').filter({ hasText: title }).filter({ has: page.getByText('Promotion receipt confirmed', { exact: true }) });
  await expect(operation).toContainText('Promotion confirmed');
  await operation.getByRole('button', { name: 'Create staging access link', exact: true }).click();
  const previewLink = operation.getByRole('link', { name: 'Open staged result' });
  await expect(previewLink).toBeVisible();
  const previewURL = new URL((await previewLink.getAttribute('href'))!);
  expect(previewURL.origin).not.toBe(appOrigin);
  expect(previewURL.hostname).not.toBe(new URL(appOrigin).hostname);
  await page.screenshot({ path: 'artifacts/screenshots/ux-overview-releases-delivery-release.png', fullPage: true });
  const newPage = context.waitForEvent('page');
  await previewLink.click();
  const staged = await newPage;
  staged.on('pageerror', (error) => errors.push(error.message));
  await expect(staged.getByRole('heading', { name: 'Campaign ready for review', exact: true })).toBeVisible();
  const previewCookies = await context.cookies(staged.url());
  expect(previewCookies.some((cookie) => cookie.name === 'coform_session')).toBe(false);
  await staged.getByRole('button', { name: 'Check the preview' }).click();
  await expect(staged.getByRole('status')).toHaveText('Preview interaction passed.');
  await staged.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-staged-result.png', fullPage: true });
  await staged.getByRole('link', { name: 'Read launch details' }).click();
  await expect(staged.getByRole('heading', { name: 'Launch details', exact: true })).toBeVisible();
  await staged.getByRole('link', { name: 'Back to campaign' }).click();
  await expect(staged.getByRole('heading', { name: 'Campaign ready for review', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

async function get<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(new URL(path, page.url()).href);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}
async function command<T>(page: Page, path: string, body: unknown): Promise<T> {
  const response = await page.request.post(new URL(path, page.url()).href, { headers: { Origin: new URL(page.url()).origin, 'Idempotency-Key': randomUUID() }, data: body });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}
