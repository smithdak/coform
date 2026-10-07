import { openWorkspaceView } from './workspace-navigation';
import { test, expect, type Page } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../apps/api/src/app.js';
import { createDatabase, type Database } from '../packages/persistence/src/index.js';
import type { ArtifactVersion, BudgetProjection, BudgetReservation, ContextBundle, RequirementRef, RequirementVersion, SharedDocument, WorkItem } from '../packages/contracts/src/index.js';

// A fresh API/store and an explicitly synthetic runner checkpoint keep this test
// independent of installed services and paid model providers.
const token = 'isolated-context-browser-token-123456';
const reviewerToken = 'isolated-context-reviewer-token-123456';
let database: Database;
let server: ServerType;
let apiUrl: string;
let serviceToken: string;

test.beforeEach(async () => {
  database = await createDatabase();
  serviceToken = randomUUID();
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  server = await new Promise<ServerType>((ready) => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app ? app.fetch(request) : new Response('Starting', { status: 503 }) }, () => ready(running));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The isolated API did not bind a port');
  apiUrl = `http://127.0.0.1:${address.port}`;
  app = await createApp({
    database, webOrigin: apiUrl, serviceToken, sessionTokens: { [token]: 'human-alex', [reviewerToken]: 'human-jordan' },
    webDistDir: resolve(dirname(fileURLToPath(import.meta.url)), '../apps/web/dist'),
    // Artificial admission limits authorize only the protocol fixture below.
    // This isolated API has no runner or provider adapter and makes no model call.
    providersConfigured: true,
    executionLimits: { runtimeLimitSeconds: 600, generationLimit: 5, concurrencyLimit: 1, currency: 'USD', limitMinor: 1000, providerReservationMinor: 50 },
  });
});

test.afterEach(async () => {
  if (server) await new Promise<void>((done, reject) => {
    server.close((error) => error ? reject(error) : done());
    if ('closeAllConnections' in server) server.closeAllConnections();
  });
  if (database) await database.close();
});

async function command<T>(page: Page, path: string, method: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(`${apiUrl}${path}`, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function internal<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
  return JSON.parse(text) as T;
}

test('an explicitly selected accepted version becomes visible execution context and a human-refined draft becomes a new review candidate', async ({ page }) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(apiUrl);
  await page.getByLabel('Workspace access token').fill(token);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Conversation');

  const sourceTitle = `Versioned input ${randomUUID().slice(0, 8)}`;
  const created = await command<{ document: SharedDocument }>(page, '/api/engagements/eng-northstar/documents', 'POST', { title: sourceTitle, content: '<p>Historical accepted source. The campaign requires an editorial review.</p>' });
  const first = await command<{ artifact: ArtifactVersion }>(page, `/api/documents/${created.document.id}/accept`, 'POST', { expectedRevision: 1 });
  await command(page, `/api/documents/${created.document.id}`, 'PUT', { expectedRevision: 1, content: '<p>Newer accepted source. This is intentionally not selected.</p>' });
  const second = await command<{ artifact: ArtifactVersion }>(page, `/api/documents/${created.document.id}/accept`, 'POST', { expectedRevision: 2 });
  const unacceptedWork = await command<{ workItem: WorkItem }>(page, '/api/engagements/eng-northstar/work-items', 'POST', { title: 'Unaccepted output fixture', objective: 'This output is not an accepted input.' });
  await command(page, '/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: unacceptedWork.workItem.id, expectedRevision: 1, body: 'Unaccepted output must not be selectable.' });

  // This condition definition is written and accepted through the product UI;
  // neither accepting the source nor the synthetic runner checkpoint creates it.
  await page.goto(`${apiUrl}/?engagement=eng-northstar&view=documents#document=${created.document.id}`);
  await page.getByRole('button', { name: 'Write condition', exact: true }).click();
  const definitionTitle = `Editorial condition ${randomUUID().slice(0, 8)}`;
  const definitionText = 'The campaign draft explicitly requires an editorial review before release.';
  let definitionDialog = page.getByRole('dialog');
  await definitionDialog.getByRole('combobox', { name: 'Accepted source version', exact: true }).selectOption(first.artifact.id);
  await definitionDialog.getByText('Read the exact accepted source', { exact: true }).click();
  await expect(definitionDialog.locator('.condition-source-preview pre')).toContainText('Historical accepted source');
  await expect(definitionDialog.locator('.condition-source-preview pre')).not.toContainText('Newer accepted source');
  await definitionDialog.getByLabel('Condition title', { exact: true }).fill(definitionTitle);
  await definitionDialog.getByLabel('Observable business condition', { exact: true }).fill(definitionText);
  const proposedResponse = page.waitForResponse((response) => response.url().endsWith('/api/engagements/eng-northstar/requirements') && response.request().method() === 'POST');
  await definitionDialog.getByRole('button', { name: 'Propose condition version', exact: true }).click();
  const definition = (await (await proposedResponse).json() as { version: RequirementVersion }).version;
  definitionDialog = page.getByRole('dialog');
  await expect(definitionDialog.getByRole('heading', { name: 'Review the condition definition', exact: true })).toBeVisible();
  await expect(definitionDialog).toContainText(definitionText);
  await expect(definitionDialog).toContainText('document revision 1');
  await expect(definitionDialog.getByRole('button', { name: 'Record definition decision' })).toBeDisabled();
  await definitionDialog.getByLabel('Definition decision reason', { exact: true }).fill('This single observable outcome is the explicitly agreed business condition for the synthetic browser fixture.');
  await definitionDialog.getByRole('checkbox', { name: /I accept this exact condition definition/ }).check();
  const acceptedResponse = page.waitForResponse((response) => response.url().endsWith(`/api/requirements/${definition.id}/decisions`) && response.request().method() === 'POST');
  await page.screenshot({ path: 'artifacts/screenshots/condition-definition-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: 'artifacts/screenshots/condition-definition-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await definitionDialog.getByRole('button', { name: 'Record definition decision' }).click();
  const definitionRef = (await (await acceptedResponse).json() as { requirementRef: RequirementRef }).requirementRef;
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const title = `Pinned source work ${randomUUID().slice(0, 8)}`;
  await dialog.getByLabel('Task title').fill(title);
  await dialog.getByLabel('Objective', { exact: true }).fill('Prepare a campaign requirement using the explicitly selected historical source.');
  await dialog.getByLabel('Assign to').selectOption('agent-analyst');
  const historical = dialog.getByRole('checkbox', { name: new RegExp(`${sourceTitle}.*revision 1.*Earlier accepted version`) });
  await expect(historical).toBeVisible();
  await historical.check();
  await dialog.getByRole('checkbox', { name: new RegExp(`${definitionTitle}.*definition v1`) }).check();
  await expect(dialog.getByRole('checkbox', { name: new RegExp(`${sourceTitle}.*revision 2`) })).not.toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /Unaccepted output fixture/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Task proposal created', exact: true })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Select conditions for task', exact: true }).click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  const snapshot = await (await page.request.get(`${apiUrl}/api/engagements/eng-northstar`)).json() as { workItems: WorkItem[] };
  const work = snapshot.workItems.find((item) => item.title === title)!;
  expect(work.inputArtifactIds).toContain(first.artifact.id);
  expect(work.businessBinding?.requirements).toEqual([definitionRef]);
  expect(work.acceptanceRequirementVersions).toEqual([definition.id]);
  expect(work.inputArtifactIds).not.toContain(second.artifact.id);
  const workDetails = page.getByRole('complementary', { name: 'Work details', exact: true });
  await workDetails.getByText('Context & activity', { exact: true }).click();
  await workDetails.locator('summary').filter({ hasText: /^Selected inputs/ }).click();
  await page.getByRole('button', { name: new RegExp(`${sourceTitle} Document revision 1`) }).click();
  await expect(page.locator('.artifact-reader-content')).toContainText('Historical accepted source');
  await expect(page.locator('.artifact-reader-content')).not.toContainText('Newer accepted source');
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

  // The later mutable draft must not silently replace the selected immutable input.
  await command(page, `/api/documents/${created.document.id}`, 'PUT', { expectedRevision: 2, content: '<p>Unaccepted later draft. This must not enter the execution context.</p>' });
  const ready = await command<{ workItem: WorkItem }>(page, `/api/work-items/${work.id}`, 'PATCH', { expectedRevision: work.revision, status: 'ready' });
  const prepared = await internal<{ run: { id: string; fencingGeneration: number; budgetReservationId: string; attemptId: string }; work: WorkItem; reservation: BudgetReservation }>('/api/internal/runs', { workItemId: work.id, expectedRevision: ready.workItem.revision });
  expect(prepared.reservation.status).toBe('reserved');
  expect(prepared.run.budgetReservationId).toBe(prepared.reservation.id);
  const workerId = `synthetic-context-worker-${randomUUID()}`;
  const dispatched = await internal<{ run: { workerId: string; executionDeadlineAt: string }; reservation: BudgetReservation }>(`/api/internal/runs/${prepared.run.id}/dispatch`, { fencingGeneration: prepared.run.fencingGeneration, workerId });
  expect(dispatched.reservation.status).toBe('dispatched');
  expect(dispatched.reservation.attemptId).toBe(prepared.run.attemptId);
  expect(dispatched.run.workerId).toBe(workerId);
  expect(dispatched.run.executionDeadlineAt).toBe(dispatched.reservation.deadlineAt);
  const rawOutput = '# Synthetic runner fixture\n\nThis is synthetic execution output for a browser acceptance test. No model provider was called.';
  const checkpoint = await internal<{ run: { id: string }; document: SharedDocument; artifact: ArtifactVersion; workItem: WorkItem }>(`/api/internal/runs/${prepared.run.id}/checkpoint`, {
    fencingGeneration: prepared.run.fencingGeneration, workerId, status: 'verifying', summary: 'Synthetic runner fixture produced an attributed draft for independent review.',
    runtime: 'synthetic-runner-fixture', usage: { costMinor: null }, artifact: { title: 'Synthetic campaign draft', body: rawOutput },
  });
  // The synthetic terminal receipt frees the slot but never fabricates a zero
  // provider charge or refunds the allowance charged by the dispatch protocol.
  const accounting = await (await page.request.get(`${apiUrl}/api/engagements/eng-northstar/budget`)).json() as BudgetProjection;
  expect(accounting.budget.activeReservations).toBe(0);
  expect(accounting.budget.consumedRuntimeSeconds).toBe(dispatched.reservation.runtimeSeconds);
  expect(accounting.budget.consumedGenerations).toBe(1);
  expect(accounting.unknownMoneyReservations).toBe(1);
  expect(accounting.budget.reservedMinor).toBe(50);
  await expect(page.getByText('Synthetic runner fixture produced an attributed draft for independent review.', { exact: true })).toBeVisible();
  await page.getByText('Runtime & usage details', { exact: true }).click();
  await expect(page.getByText('synthetic-runner-fixture', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View captured context' }).click();
  await expect(page.getByText('Immutable execution context', { exact: true })).toBeVisible();
  await expect(page.locator('.run-context')).toContainText(sourceTitle);
  const captured = await (await page.request.get(`${apiUrl}/api/runs/${prepared.run.id}/context`)).json() as { bundle: ContextBundle };
  expect(captured.bundle.sources.map((source) => source.id)).toEqual(expect.arrayContaining([first.artifact.id, definition.artifactVersionId]));
  expect(captured.bundle.sources.find((source) => source.id === first.artifact.id)?.body).toContain('Historical accepted source');
  expect(captured.bundle.sources.find((source) => source.id === first.artifact.id)?.body).not.toContain('later draft');
  const conditionContext = captured.bundle.sources.find((source) => source.id === definition.artifactVersionId)!;
  expect(conditionContext.digest).toBe(definition.digest);
  expect(JSON.parse(conditionContext.body)).toMatchObject({ condition: definitionText, source: { artifactVersionId: first.artifact.id, artifactDigest: first.artifact.digest } });
  await page.getByRole('button', { name: 'Read deliverable', exact: true }).click();
  await expect(page.locator('.artifact-reader-content').getByRole('heading', { name: 'Synthetic runner fixture', exact: true })).toBeVisible();
  await page.getByText('Version details & original source', { exact: true }).click();
  await page.getByText('Read original source', { exact: true }).click();
  await expect(page.locator('.artifact-reader-source code')).toHaveText(rawOutput);
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('link', { name: /Synthetic campaign draft Open the attributed draft/ }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic campaign draft', exact: true })).toBeVisible();
  await expect(page.locator('.document-origin')).toContainText(title);
  await expect(page.locator('.document-origin')).toContainText('Prepared by Atlas · Agent');
  const editor = page.getByRole('textbox', { name: 'Document content', exact: true });
  const humanRevision = 'Human refined fixture: editorial review is required and acceptance must be recorded before release.';
  await editor.fill(humanRevision);
  await expect(page.getByRole('button', { name: 'Submit for review', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Accept v2', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Accept v2', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Submit for review', exact: true })).toBeEnabled();
  const submittedResponse = page.waitForResponse((response) => response.url().endsWith(`/api/documents/${checkpoint.document.id}/submit`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Submit for review', exact: true }).click();
  const submitted = await (await submittedResponse).json() as { workItem: WorkItem; artifact: ArtifactVersion };
  expect(submitted.workItem.status).toBe('verifying');
  expect(submitted.workItem.customerAcceptance).toBe('pending');
  expect(submitted.workItem.revision).toBeGreaterThan(checkpoint.workItem.revision);
  expect(submitted.workItem.artifactVersionId).not.toBe(checkpoint.artifact.id);
  expect(submitted.artifact.body).toContain(humanRevision);
  expect(submitted.artifact.createdBy).toEqual({ id: 'human-alex', kind: 'human' });
  expect(submitted.artifact.contributors).toEqual(expect.arrayContaining([{ id: 'agent-analyst', kind: 'agent' }, { id: 'human-alex', kind: 'human' }]));
  const workLink = page.locator('.document-origin').getByRole('button', { name: title, exact: true });
  await workLink.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'artifacts/screenshots/ux-document-work-link-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await workLink.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'artifacts/screenshots/ux-document-work-link-mobile.png' });
  await workLink.click();
  await expect(page.getByRole('dialog', { name: 'Work details', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record', exact: true })).toBeDisabled();
  const linkedLocation = new URL(page.url());
  expect(new URLSearchParams(linkedLocation.hash.slice(1)).get('document')).toBe(checkpoint.document.id);
  expect(new URLSearchParams(linkedLocation.hash.slice(1)).get('work')).toBe(work.id);
  await page.getByRole('button', { name: 'Close work details', exact: true }).click();
  await expect(editor).toHaveText(humanRevision);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await workLink.click();
  await expect(page.getByRole('button', { name: 'Record', exact: true })).toBeDisabled();
  const original = await (await page.request.get(`${apiUrl}/api/artifacts/${checkpoint.artifact.id}`)).json() as { artifact: ArtifactVersion };
  expect(original.artifact.body).toBe(rawOutput);
  await expect(page.getByRole('button', { name: 'Submitted for review', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: /^Versions/ }).click();
  await expect(page.getByRole('region', { name: 'Accepted versions', exact: true }).getByRole('button', { name: /^Download accepted revision/ })).toHaveCount(1);
  // Alex accepted the condition but also coauthored the implementation. Only
  // independent Jordan may record qualifying business review evidence here.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByLabel('Workspace access token').fill(reviewerToken);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Board');
  await page.getByRole('searchbox', { name: 'Search tasks', exact: true }).fill(title);
  await page.locator('.work-card').filter({ hasText: title }).click();
  const details = page.locator('.work-detail');
  await expect(details).toContainText(definitionText);
  await details.getByRole('button', { name: 'Review & decide', exact: true }).click();
  await expect(details.getByRole('button', { name: 'Record decision', exact: true })).toBeDisabled();
  await details.getByRole('button', { name: 'Record', exact: true }).click();
  await expect(details.getByRole('button', { name: 'Record evidence', exact: true })).toBeDisabled();
  await details.getByRole('combobox', { name: 'Business condition to review', exact: true }).selectOption(definition.id);
  await expect(details.locator('.inline-form')).toContainText(definitionText);
  await details.getByRole('combobox', { name: 'Review result', exact: true }).selectOption('passed');
  await details.getByLabel('Environment / source', { exact: true }).fill(`Immutable deliverable ${submitted.artifact.id}`);
  await details.getByLabel('What did you verify?', { exact: true }).fill('I read the current immutable candidate and observed the explicit requirement for editorial review before release. This human observation concerns the selected condition, not a protected automated check.');
  await details.getByRole('button', { name: 'Record evidence', exact: true }).click();
  await expect(details.locator('.evidence-purpose')).toHaveText('Business condition review');
  await details.getByRole('button', { name: 'Review & decide', exact: true }).click();
  await details.getByLabel('Reason', { exact: true }).fill('The independently reviewed current deliverable satisfies the exact selected editorial condition.');
  await details.getByRole('checkbox', { name: /I accept this exact deliverable against all selected business conditions/ }).check();
  await expect(details.getByRole('button', { name: 'Record decision', exact: true })).toBeEnabled();
  await page.screenshot({ path: 'artifacts/screenshots/condition-customer-decision-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await details.getByRole('button', { name: 'Record decision', exact: true }).scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: 'artifacts/screenshots/condition-customer-decision-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await details.getByRole('button', { name: 'Record decision', exact: true }).click();
  await expect(details.locator('.status-badge').first()).toContainText('Completed');
  const finalState = await (await page.request.get(`${apiUrl}/api/engagements/eng-northstar`)).json() as { workItems: WorkItem[] };
  expect(finalState.workItems.find((item) => item.id === work.id)?.customerAcceptance).toBe('accepted');
  expect(errors).toEqual([]);
  await page.screenshot({ path: 'artifacts/screenshots/execution-context.png', fullPage: true });
});
