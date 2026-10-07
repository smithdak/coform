import { test, expect, type Page, type Response } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { acceptedConditionFixture, selectFixtureCondition } from './helpers/conditions';
import { openWorkspaceView } from './workspace-navigation';
import { openReleaseCandidate, openReleaseResult } from './helpers/releases';
import type { ArtifactVersion, ContextBundle, Decision, Evidence, EngineeringSpec, EngineeringJob, RepositoryCandidateReceipt, SharedDocument, WorkItem } from '../packages/contracts/src/index.js';
import type { DeliveryJob } from '../packages/delivery/src/index.js';

type Fixture = {
  scope: { engagementId: string }; repositoryId: string; repositoryRevision: number; environmentId: string;
  runtimeId: string; runtimeRevision: number; baseCommit: string; pathPolicy: { version: string };
  requirementsContent: string; replacements: Array<{ path: string; content: string }>;
  expectedHeading: string; expectedInteraction: string;
};
type Engagement = { workItems: WorkItem[]; documents: SharedDocument[]; artifacts: ArtifactVersion[]; runs: Array<{ workItemId: string }>; evidence?: Evidence[]; decisions?: Decision[] };
type Delivery = { jobs: DeliveryJob[]; activeReleases: Array<{ environmentId: string; releaseId: string }> };

// Real installed API/broker/Git/Docker/verifier/integration/preview, using a dedicated
// operator-configured browser repository. The source edits are a deterministic
// synthetic fixture; no native account, model call, or customer acceptance is implied.
// The stable work identity resumes completed stages after a partial browser failure.
// Uncertain/blocked stages require operator recovery; this test never resets Git.
test('engineering fixture reaches a verified candidate, separate human integration and usable staged source', async ({ page, context }) => {
  test.skip(process.env['COFORM_TEST_ENGINEERING'] !== '1', 'Requires the separate engineering browser fixture and both local supervisors.');
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  const businessMode = Boolean(process.env['COFORM_ENGINEERING_FIXTURE_PATH']);
  const metadata = JSON.parse(await readFile(process.env['COFORM_ENGINEERING_FIXTURE_PATH'] ?? new URL('../data/engineering/fixture.json', import.meta.url), 'utf8')) as { browser?: Fixture };
  expect(metadata.browser, 'Provision a separate fixture.browser binding; the smoke repository must not be reused or reset.').toBeDefined();
  const fixture = metadata.browser!;
  const access = JSON.parse(await readFile(new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string; jordan: string } };
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto('/');
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Conversation');
  const appOrigin = new URL(page.url()).origin;
  const engagementPath = `/api/engagements/${fixture.scope.engagementId}`;
  const identity = `${fixture.repositoryId} ${fixture.baseCommit.slice(0, 12)}`;
  const title = `Synthetic engineering browser ${identity}`;
  const requirementsTitle = `Engineering browser requirements ${identity}`;
  let state = await get<Engagement>(page, engagementPath);
  const documents = state.documents.filter((document) => document.title === requirementsTitle);
  expect(documents.length, 'The stable fixture requirements must be unambiguous.').toBeLessThanOrEqual(1);
  let document = documents[0];
  if (!document) { expect(businessMode, 'Historical mode requires its original source document.').toBe(true); ({ document } = await command<{ document: SharedDocument }>(page, `${engagementPath}/documents`, { title: requirementsTitle, content: fixture.requirementsContent })); }
  expect(document.content).toBe(fixture.requirementsContent);
  let requirements = state.artifacts.find((artifact) => artifact.id === document.acceptedArtifactId && artifact.sourceRevision === document.revision);
  if (!requirements) { expect(businessMode, 'Historical mode requires its original accepted source artifact.').toBe(true); ({ artifact: requirements } = await command<{ artifact: ArtifactVersion }>(page, `/api/documents/${document.id}/accept`, { expectedRevision: document.revision })); }
  const matching = state.workItems.filter((item) => item.title === title);
  expect(matching.length, 'The pinned browser binding has more than one named work item; reconcile the records without resetting its branch.').toBeLessThanOrEqual(1);
  let work = matching[0];
  if (!work) {
    expect(businessMode, 'The original engineering fixture is historical. Set COFORM_ENGINEERING_FIXTURE_PATH to a fresh business-acceptance binding before new effects.').toBe(true);
    await page.getByRole('button', { name: 'New task', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Task title').fill(title);
    await dialog.getByLabel('Objective', { exact: true }).fill('Synthetic local engineering fixture: apply operator-prescribed source changes, preserve the protected build, inspect the immutable patch and real Git candidate, then separately authorize development integration and staging. Customer acceptance remains pending.');
    await expect(dialog.getByRole('combobox', { name: 'Execution type', exact: true }).locator('option[value="engineering"]')).toBeEnabled();
    await dialog.getByRole('combobox', { name: 'Execution type', exact: true }).selectOption('engineering');
    await dialog.getByLabel('Assign to').selectOption('agent-analyst');
    await dialog.getByRole('checkbox', { name: new RegExp(`${requirementsTitle}.*revision 1`) }).check();
    const created = page.waitForResponse((response) => response.url().endsWith(`${engagementPath}/work-items`) && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Create task', exact: true }).click();
    work = (await reply<{ workItem: WorkItem }>(await created)).workItem;
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
  const condition = businessMode ? await acceptedConditionFixture(page, fixture.scope.engagementId, requirements, `Engineering condition ${identity}`, `A visitor can read “${fixture.expectedHeading}”, activate the preview check to see “${fixture.expectedInteraction}”, and navigate to launch details and back.`) : undefined;
  if (condition) work = await selectFixtureCondition(page, work, condition.ref);
  const alreadyAccepted = work.customerAcceptance === 'accepted';
  expect(work.executionKind).toBe('engineering');
  expect(work.assignee).toMatchObject({ id: 'agent-analyst', kind: 'agent' });
  expect(work.inputArtifactIds).toContain(requirements.id);
  await closeWorkDetails(page);

  await openWorkspaceView(page, 'Code');
  await page.getByRole('button', { name: 'Engineering fixture', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Engineering history', exact: true })).toBeVisible();
  await expect(page.locator('.engineering-content')).toContainText('Recorded source changes from the deterministic fixture. No model call.');
  let engineering = latest((await get<{ jobs: EngineeringJob[] }>(page, `${engagementPath}/engineering`)).jobs.filter((job) => job.workItemId === work.id));
  if (!engineering) {
    expect(businessMode, 'Historical mode cannot admit another engineering attempt.').toBe(true);
    await page.getByRole('button', { name: 'Prepare a candidate', exact: true }).click();
    await page.getByRole('combobox', { name: 'Engineering work', exact: true }).selectOption(work.id);
    await page.getByRole('combobox', { name: 'Engineering repository', exact: true }).selectOption(`${fixture.repositoryId}:${fixture.repositoryRevision}:${fixture.baseCommit}:${fixture.pathPolicy.version}`);
    await page.getByRole('combobox', { name: 'Configured engineering runtime', exact: true }).selectOption(`${fixture.runtimeId}:${fixture.runtimeRevision}`);
    await page.getByRole('combobox', { name: 'Engineering accepted requirements', exact: true }).selectOption(requirements.id);
    await expect(page.locator('.engineering-bindings')).toContainText(fixture.baseCommit);
    const requested = page.waitForResponse((response) => response.url().endsWith(`/api/work-items/${work.id}/engineering`) && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Run engineering fixture', exact: true }).click();
    const response = await requested;
    expect(response.request().postDataJSON()).toMatchObject({ expectedRevision: work.revision, repositoryId: fixture.repositoryId, repositoryRevision: fixture.repositoryRevision, baseCommit: fixture.baseCommit, pathPolicyVersion: fixture.pathPolicy.version, runtimeId: fixture.runtimeId, runtimeRevision: fixture.runtimeRevision, requirementsArtifactId: requirements.id });
    engineering = (await reply<{ job: EngineeringJob }>(response)).job;
  }
  await expect.poll(async () => {
    engineering = (await get<{ jobs: EngineeringJob[] }>(page, `${engagementPath}/engineering`)).jobs.find((job) => job.id === engineering!.id)!;
    return ['queued', 'running'].includes(engineering.status) ? 'pending' : engineering.status;
  }, { timeout: 125_000, message: 'Wait for the existing admitted fixture, without starting another attempt.' }).not.toBe('pending');
  expect(engineering.status, recoveryMessage(engineering.summary)).toBe('verifying');
  if (condition) {
  expect(engineering.businessBinding?.requirements).toEqual([condition.ref]);
  const captured = await get<{ spec: EngineeringSpec; contextBundle: ContextBundle }>(page, `/api/engineering/jobs/${engineering.id}/context`);
  expect(captured.spec.work.businessBinding?.requirements).toEqual([condition.ref]);
  const capturedDefinition = captured.contextBundle.sources.find((source) => source.id === condition.version.artifactVersionId)!;
  const capturedSource = captured.contextBundle.sources.find((source) => source.id === requirements.id)!;
  expect(capturedDefinition.digest).toBe(condition.version.digest);
  expect(JSON.parse(capturedDefinition.body)).toMatchObject({ condition: condition.version.condition, source: { artifactVersionId: requirements.id, artifactDigest: requirements.digest } });
  expect(capturedSource.digest).toBe(requirements.digest);
  expect(capturedSource.body).toBe(requirements.body);
  }
  expect(engineering.candidateOutcome).toBe('confirmed');
  expect(engineering.checkpointId).toBeTruthy();
  expect(engineering.checkpointDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(engineering.candidateCommit).toMatch(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
  expect(engineering.candidateCommit).not.toBe(fixture.baseCommit);
  const candidate = (await get<{ candidate: { record: RepositoryCandidateReceipt } }>(page, `/api/engineering/candidates/${engineering.candidateReceiptId}`)).candidate.record;
  expect(candidate).toMatchObject({ mode: 'fixture', repositoryId: fixture.repositoryId, repositoryRevision: fixture.repositoryRevision, baseCommit: fixture.baseCommit, runId: engineering.id, checkpointDigest: engineering.checkpointDigest, candidateCommit: engineering.candidateCommit });
  await openEngineeringResult(page, title);
  await expect(page.locator('.engineering-job-detail')).toContainText('Durable checkpoint recorded');
  await expect(page.locator('.engineering-job-detail')).toContainText('Private Git candidate recorded');
  await expect(page.locator('.engineering-job-detail')).not.toContainText('Checks passed');
  if (condition) {
  await expect(page.locator('.engineering-job-detail .business-conditions')).toContainText(condition.version.condition);
  await page.getByRole('button', { name: 'View engineering context', exact: true }).click();
  await expect(page.locator('.engineering-context')).toContainText(condition.version.title);
  await page.locator('.engineering-context .context-source').filter({ hasText: condition.version.title }).getByText('Read captured source', { exact: true }).click();
  await expect(page.locator('.engineering-context .captured-source-body:visible')).toContainText(condition.version.condition);
  }
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download immutable patch', exact: true }).click();
  const download = await downloading;
  const patch = JSON.parse(await readFile((await download.path())!, 'utf8')) as { mode: string; changes: Array<{ path: string; content: string }> };
  expect(patch.mode).toBe('fixture');
  for (const replacement of fixture.replacements) expect(patch.changes).toContainEqual(expect.objectContaining(replacement));
  await page.getByRole('button', { name: 'Inspect candidate receipt', exact: true }).click();
  await expect(page.locator('.engineering-candidate')).toContainText(candidate.sourceDigest);
  await closeWorkDetails(page);
  await page.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-engineering-candidate.png', fullPage: true });
  await mobileScreenshot(page, 'engineering-candidate-mobile');

  await page.getByRole('button', { name: 'Build & verification', exact: true }).click();
  let delivery = await get<Delivery>(page, `${engagementPath}/delivery`);
  let build = latest(delivery.jobs.filter((job) => job.kind === 'build' && job.workItemId === work.id));
  if (!build) {
    expect(businessMode, 'Historical mode cannot admit another build.').toBe(true);
    await page.getByRole('button', { name: 'Request a build', exact: true }).click();
    const buildRequest = page.locator('.build-request');
    await expect(buildRequest).toBeVisible();
    await page.getByRole('combobox', { name: 'Staging environment', exact: true }).selectOption(fixture.environmentId);
    await page.getByRole('combobox', { name: 'Delivery work', exact: true }).selectOption(work.id);
    await page.getByRole('combobox', { name: 'Confirmed engineering candidate', exact: true }).selectOption(engineering.id);
    await expect(page.getByRole('combobox', { name: 'Repository', exact: true })).toHaveValue(fixture.repositoryId);
    await expect(page.getByRole('combobox', { name: 'Repository', exact: true })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: 'Accepted requirements', exact: true })).toHaveValue(requirements.id);
    await expect(page.getByRole('combobox', { name: 'Accepted requirements', exact: true })).toBeDisabled();
    await expect(page.getByRole('textbox', { name: /^Base commit/ })).toHaveValue(fixture.baseCommit);
    await expect(page.getByRole('textbox', { name: /^Candidate commit/ })).toHaveValue(candidate.candidateCommit);
    await expect(page.getByRole('textbox', { name: /^Candidate commit/ })).toHaveAttribute('readonly', '');
    const requested = page.waitForResponse((response) => response.url().endsWith(`/api/work-items/${work.id}/delivery/build`) && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Request build & verification', exact: true }).click();
    const response = await requested;
    expect(response.request().postDataJSON()).toMatchObject({ candidateReceiptId: candidate.id, baseCommit: fixture.baseCommit, candidateCommit: candidate.candidateCommit, requirementsArtifactId: requirements.id, repositoryId: fixture.repositoryId, environmentId: fixture.environmentId });
    build = (await reply<{ job: DeliveryJob }>(response)).job;
  }
  build = await settledDelivery(page, build);
  expect(build.engineeringCandidate?.id).toBe(candidate.id);
  expect(build.candidate?.candidateCommit).toBe(candidate.candidateCommit);
  expect(build.candidate?.sourceDigest).toBe(candidate.sourceDigest);
  expect(build.requirementsArtifactId).toBe(requirements.id);
  if (condition) { expect(build.businessBinding?.requirements).toEqual([condition.ref]); expect(build.requirementVersions).not.toContain(condition.version.id); }
  expect(build.output?.record.candidateId).toBe(build.candidate?.id);
  expect(build.verification?.buildId).toBe(build.output?.record.id);
  expect(build.verification?.artifactDigest).toBe(build.output?.record.artifactDigest);
  expect(build.verification?.checks.length).toBeGreaterThan(0);
  expect(build.verification?.checks.every((check) => check.result === 'passed')).toBe(true);
  expect(build.verification?.verifier.kind).toBe('service');
  expect(build.verification?.verifier.id).not.toBe(candidate.createdBy.id);
  await openBuildResult(page, title);
  await expect(page.locator('.build-detail')).toContainText('Checks passed');
  await closeWorkDetails(page);
  await page.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-engineering-build.png', fullPage: true });
  await assertPendingAcceptance(page, engagementPath, work.id, alreadyAccepted);

  delivery = await get<Delivery>(page, `${engagementPath}/delivery`);
  let integration = latest(delivery.jobs.filter((job) => job.kind === 'integrate' && job.sourceBuildJobId === build.id));
  if (!integration) {
    expect(businessMode, 'Historical mode cannot authorize another integration.').toBe(true);
    // Protected checks alone never unlock staging for engineering source.
    await openWorkspaceView(page, 'Releases');
    await openReleaseCandidate(page, build.id, title);
    const unintegrated = page.locator('.release-candidate').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    await expect(unintegrated.getByRole('button', { name: 'Review & authorize' })).toBeDisabled();
    await expect(unintegrated).toContainText('needs confirmed development integration');
    await openWorkspaceView(page, 'Code');
    await openBuildResult(page, title);
    await page.getByRole('button', { name: 'Integrate verified candidate', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Integrate this verified candidate' });
    await expect(dialog).toContainText(fixture.baseCommit);
    await expect(dialog).toContainText(candidate.candidateCommit);
    await expect(dialog).toContainText(candidate.checkpointDigest);
    await expect(dialog).toContainText(build.output!.record.artifactDigest);
    await expect(dialog).toContainText(build.verification!.id);
    if (condition) { await expect(dialog.locator('.business-conditions')).toContainText(condition.version.condition); await expect(dialog).toContainText('Protected build checks do not establish these outcomes.'); }
    await expect(dialog).toContainText('Integration does not authorize staging or record customer acceptance.');
    const authorize = dialog.getByRole('button', { name: 'Authorize development integration', exact: true });
    await expect(authorize).toBeDisabled();
    await dialog.getByLabel('Reason for development integration').fill('Human review of this synthetic fixture: integrate the exact checkpoint and independently verified build into the registered development branch. Staging and customer acceptance remain separate.');
    await expect(authorize).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /I authorize this exact base-to-candidate change/ }).check();
    await page.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-engineering-integration-authorization.png', fullPage: true });
    const requested = page.waitForResponse((response) => response.url().endsWith(`/api/delivery/jobs/${build.id}/authorize-integration`) && response.request().method() === 'POST');
    await authorize.click();
    const response = await requested;
    expect(response.request().postDataJSON()).toMatchObject({ expectedWorkRevision: build.resultWorkRevision });
    integration = (await reply<{ job: DeliveryJob }>(response)).job;
  }
  integration = await settledDelivery(page, integration);
  expect(integration.integrationAuthorization?.actor.kind).toBe('human');
  if (condition) { expect(integration.businessBinding?.requirements).toEqual([condition.ref]); expect(integration.integrationAuthorization?.businessBinding?.requirements).toEqual([condition.ref]); }
  expect(integration.integrationReceipt).toMatchObject({ status: 'confirmed', baseCommit: fixture.baseCommit, candidateCommit: candidate.candidateCommit, candidateReceiptId: candidate.id, checkpointDigest: candidate.checkpointDigest, artifactDigest: build.output!.record.artifactDigest, buildId: build.output!.record.id, verificationId: build.verification!.id });
  expect(integration.receipt).toBeUndefined();
  await expect(page.locator('.build-detail')).toContainText('Development integration confirmed');
  await assertPendingAcceptance(page, engagementPath, work.id, alreadyAccepted);
  await page.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-engineering-integration.png', fullPage: true });
  await mobileScreenshot(page, 'engineering-code-mobile');

  await openWorkspaceView(page, 'Releases');
  delivery = await get<Delivery>(page, `${engagementPath}/delivery`);
  let release = latest(delivery.jobs.filter((job) => job.kind === 'release' && job.sourceBuildJobId === build.id));
  if (!release) {
    expect(businessMode, 'Historical mode cannot authorize another staging release.').toBe(true);
    await openReleaseCandidate(page, build.id, title);
    const releaseCandidate = page.locator('.release-candidate').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    await expect(releaseCandidate).toContainText('Customer acceptance remains a separate decision.');
    await releaseCandidate.getByRole('button', { name: 'Review & authorize', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Authorize this staging release' });
    await expect(dialog).toContainText(candidate.candidateCommit);
    await expect(dialog).toContainText(build.output!.record.artifactDigest);
    const authorize = dialog.getByRole('button', { name: 'Authorize staging release', exact: true });
    await expect(authorize).toBeDisabled();
    await dialog.getByLabel('Reason for release').fill('Separately authorize this integrated synthetic candidate for private staging inspection. This does not accept the customer outcome.');
    await expect(authorize).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /I authorize this exact build/ }).check();
    const requested = page.waitForResponse((response) => response.url().endsWith(`/api/delivery/jobs/${build.id}/authorize-release`) && response.request().method() === 'POST');
    await authorize.click();
    const response = await requested;
    expect(response.request().postDataJSON()).toMatchObject({ expectedWorkRevision: build.resultWorkRevision, environmentId: fixture.environmentId, expectedEnvironmentRevision: build.environmentRevision, expectedPreviousReleaseId: delivery.activeReleases.find((entry) => entry.environmentId === fixture.environmentId)?.releaseId ?? null });
    release = (await reply<{ job: DeliveryJob }>(response)).job;
  }
  release = await settledDelivery(page, release);
  expect(release.authorization?.actor.kind).toBe('human');
  if (condition) { expect(release.businessBinding?.requirements).toEqual([condition.ref]); expect(release.authorization?.businessBinding?.requirements).toEqual([condition.ref]); }
  expect(release.receipt).toMatchObject({ status: 'confirmed', artifactDigest: build.output!.record.artifactDigest });
  await assertPendingAcceptance(page, engagementPath, work.id, alreadyAccepted);
  state = await get<Engagement>(page, engagementPath);
  expect(state.runs.filter((run) => run.workItemId === work.id)).toEqual([]);
  await openReleaseResult(page, release.id, title);
  const operation = page.locator('.release-operation').filter({ hasText: title }).filter({ has: page.getByText('Promotion receipt confirmed', { exact: true }) });
  await expect(operation).toContainText('Promotion confirmed');
  await operation.getByRole('button', { name: 'Create staging access link', exact: true }).click();
  const link = operation.getByRole('link', { name: 'Open staged result', exact: true });
  await expect(link).toBeVisible();
  const previewURL = new URL((await link.getAttribute('href'))!);
  expect(previewURL.origin).not.toBe(appOrigin);
  expect(previewURL.hostname).not.toBe(new URL(appOrigin).hostname);
  await page.screenshot({ path: 'artifacts/screenshots/ux-overview-releases-engineering-release.png', fullPage: true });
  const opened = context.waitForEvent('page');
  await link.click();
  const staged = await opened;
  staged.on('pageerror', (error) => errors.push(error.message));
  await expect(staged.getByRole('heading', { name: fixture.expectedHeading, exact: true })).toBeVisible();
  expect((await context.cookies(staged.url())).some((cookie) => cookie.name === 'coform_session')).toBe(false);
  await staged.getByRole('button', { name: 'Check the preview', exact: true }).click();
  await expect(staged.getByRole('status')).toHaveText(fixture.expectedInteraction);
  await staged.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-engineering-staged-result.png', fullPage: true });
  await mobileScreenshot(staged, 'engineering-staged-mobile');
  await staged.getByRole('link', { name: 'Read launch details', exact: true }).click();
  await expect(staged.getByRole('heading', { name: 'Launch details', exact: true })).toBeVisible();
  await staged.getByRole('link', { name: 'Back to campaign', exact: true }).click();
  await expect(staged.getByRole('heading', { name: fixture.expectedHeading, exact: true })).toBeVisible();
  if (condition && !alreadyAccepted) {
    // The actual business reviewer signs in independently and observes a preview
    // ticket issued under Jordan's own authority. Alex's interactions are not
    // substituted for Jordan's observation or condition-specific evidence.
    await staged.close();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByLabel('Workspace access token').fill(access.tokens.jordan);
    await page.getByRole('button', { name: 'Enter workspace' }).click();
    await openWorkspaceView(page, 'Releases');
    await openReleaseResult(page, release.id, title);
    const reviewerOperation = page.locator('.release-operation').filter({ hasText: title }).filter({ has: page.getByText('Promotion receipt confirmed', { exact: true }) });
    await reviewerOperation.getByRole('button', { name: 'Create staging access link', exact: true }).click();
    const reviewerOpened = context.waitForEvent('page');
    await reviewerOperation.getByRole('link', { name: 'Open staged result', exact: true }).click();
    const reviewedPreview = await reviewerOpened;
    reviewedPreview.on('pageerror', (error) => errors.push(error.message));
    await expect(reviewedPreview.getByRole('heading', { name: fixture.expectedHeading, exact: true })).toBeVisible();
    await reviewedPreview.getByRole('button', { name: 'Check the preview', exact: true }).click();
    await expect(reviewedPreview.getByRole('status')).toHaveText(fixture.expectedInteraction);
    await reviewedPreview.getByRole('link', { name: 'Read launch details', exact: true }).click();
    await expect(reviewedPreview.getByRole('heading', { name: 'Launch details', exact: true })).toBeVisible();
    await reviewedPreview.getByRole('link', { name: 'Back to campaign', exact: true }).click();
    await expect(reviewedPreview.getByRole('heading', { name: fixture.expectedHeading, exact: true })).toBeVisible();
    expect((await context.cookies(reviewedPreview.url())).some((cookie) => cookie.name === 'coform_session')).toBe(false);
    const reviewedOrigin = new URL(reviewedPreview.url()).origin;
    await reviewedPreview.close();
    await openWorkspaceView(page, 'Board');
    await page.getByRole('textbox', { name: 'Search tasks', exact: true }).fill(title);
    await page.locator('.work-card').filter({ hasText: title }).click();
    const details = page.getByRole('complementary', { name: 'Work details', exact: true });
    await expect(details).toContainText(condition.version.condition);
    await expect(details).toContainText('Protected delivery check · separate from business acceptance');
    const beforeReview = await get<Engagement>(page, engagementPath);
    const currentArtifactId = beforeReview.workItems.find((item) => item.id === work.id)!.artifactVersionId;
    const existingReview = beforeReview.evidence?.find((item) => item.workItemId === work.id && item.artifactVersionId === currentArtifactId && item.requirementVersion === condition.version.id && item.requirementDigest === condition.ref.digest && item.acceptanceId === condition.ref.acceptanceId && item.purpose === 'business-acceptance' && item.result === 'passed' && item.createdBy.id === 'human-jordan');
    if (!existingReview) {
    await expect(details).toContainText('0 of 1 selected conditions have qualifying passing human evidence');
    await details.getByRole('button', { name: 'Record', exact: true }).click();
    await details.getByRole('combobox', { name: 'Business condition to review', exact: true }).selectOption(condition.version.id);
    await details.getByRole('combobox', { name: 'Review result', exact: true }).selectOption('passed');
    await details.getByLabel('Environment / source', { exact: true }).fill(`${reviewedOrigin} · exact staging release ${release.id}`);
    await details.getByLabel('What did you verify?', { exact: true }).fill(`As independent Jordan I opened my authorized preview for build ${build.output!.record.id}; observed heading “${fixture.expectedHeading}”; activated the preview button and observed “${fixture.expectedInteraction}”; navigated to Launch details and back. These observations satisfy the exact selected condition; protected checks alone were insufficient.`);
    await details.getByRole('button', { name: 'Record evidence', exact: true }).click();
    }
    await expect(details).toContainText('1 of 1 selected conditions have qualifying passing human evidence');
    await details.getByRole('button', { name: 'Review & decide', exact: true }).click();
    await details.getByLabel('Reason', { exact: true }).fill('Explicit customer decision after independent review of the current built deliverable against the accepted business condition. Integration and staging had left this outcome pending.');
    await details.getByRole('checkbox', { name: /I accept this exact deliverable against all selected business conditions/ }).check();
    await page.screenshot({ path: 'artifacts/screenshots/ux-session-workspace-engineering-business-decision.png', fullPage: true });
    await details.getByRole('button', { name: 'Record decision', exact: true }).click();
    await expect(details.locator('.status-badge').first()).toContainText('Completed');
  }
  if (condition) {
    const final = await get<Engagement>(page, engagementPath);
    const completed = final.workItems.find((item) => item.id === work.id)!;
    expect(completed).toMatchObject({ status: 'completed', customerAcceptance: 'accepted' });
    const evidence = final.evidence?.find((item) => item.workItemId === work.id && item.artifactVersionId === completed.artifactVersionId && item.requirementVersion === condition.version.id && item.purpose === 'business-acceptance' && item.result === 'passed' && item.createdBy.id === 'human-jordan');
    expect(evidence).toMatchObject({ createdBy: { id: 'human-jordan', kind: 'human' }, requirementDigest: condition.ref.digest, acceptanceId: condition.ref.acceptanceId });
    expect(final.decisions?.some((decision) => decision.workItemId === work.id && decision.actor.id === 'human-jordan' && decision.outcome === 'accepted' && decision.evidenceIds.includes(evidence!.id))).toBe(true);
  }
  expect(errors).toEqual([]);
});

function latest<T extends { createdAt: string }>(records: T[]): T | undefined {
  return [...records].sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}
function recoveryMessage(summary: string) { return `Existing recorded stage: ${summary}. Reconcile the original operation or provision a fresh browser binding; this test will not reset the branch or repeat an uncertain effect.`; }
async function settledDelivery(page: Page, original: DeliveryJob): Promise<DeliveryJob> {
  let job = original;
  await expect.poll(async () => {
    job = (await get<{ job: DeliveryJob }>(page, `/api/delivery/jobs/${original.id}`)).job;
    return ['queued', 'running', 'dispatched'].includes(job.status) ? 'pending' : job.status;
  }, { timeout: 65_000 }).not.toBe('pending');
  expect(job.status, recoveryMessage(job.summary)).toBe('succeeded');
  return job;
}
async function assertPendingAcceptance(page: Page, engagementPath: string, workId: string, alreadyAccepted = false) {
  const state = await get<Engagement>(page, engagementPath);
  expect(state.workItems.find((work) => work.id === workId)).toMatchObject(alreadyAccepted ? { status: 'completed', customerAcceptance: 'accepted' } : { status: 'verifying', customerAcceptance: 'pending' });
}
async function closeWorkDetails(page: Page) {
  const close = page.getByRole('button', { name: 'Close work details', exact: true });
  if (await close.isVisible()) await close.click();
}
async function openEngineeringResult(page: Page, title: string) {
  const back = page.getByRole('button', { name: 'Back to engineering history', exact: true });
  if (await back.isVisible()) await back.click();
  await page.getByRole('searchbox', { name: 'Search engineering requests', exact: true }).fill(title);
  await page.getByRole('group', { name: 'Engineering requests', exact: true }).getByRole('button').filter({ hasText: title }).first().click();
  await expect(page.getByRole('region', { name: 'Selected engineering result', exact: true })).toBeFocused();
}
async function openBuildResult(page: Page, title: string) {
  const back = page.getByRole('button', { name: 'Back to history', exact: true });
  if (await back.isVisible()) await back.click();
  await page.getByRole('searchbox', { name: 'Search builds', exact: true }).fill(title);
  await page.getByRole('group', { name: 'Build requests', exact: true }).getByRole('button').filter({ hasText: title }).first().click();
  await expect(page.getByRole('region', { name: 'Selected build result', exact: true })).toBeFocused();
}
async function mobileScreenshot(page: Page, name: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: `artifacts/screenshots/ux-session-workspace-${name}.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1050 });
}
async function reply<T>(response: Response): Promise<T> {
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}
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
