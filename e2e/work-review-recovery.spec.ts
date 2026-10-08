import { openWorkspaceView } from './workspace-navigation';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../apps/api/src/app.js';
import { createDatabase, type Database } from '../packages/persistence/src/index.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';
import type { ArtifactVersion, DocumentRun, Evidence, WorkItem } from '../packages/contracts/src/index.js';

// Actual isolated HTTP API, persistence, SSE and Chromium. These synthetic human
// work/review fixtures never configure or invoke a provider or runtime.
const tokens = { alex: 'review-recovery-alex-fixture-token', jordan: 'review-recovery-jordan-fixture-token' };
const engagementPath = '/api/engagements/eng-northstar';
const observations = 'I read the exact synthetic deliverable and verified the phrase Ready for independent review.';
let database: Database; let server: ServerType; let apiUrl: string;
const contexts: BrowserContext[] = [];
const activeRequests = new Set<Promise<Response>>();

test.beforeEach(async () => {
  test.setTimeout(90_000);
  database = await createDatabase();
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  server = await new Promise<ServerType>(done => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
      if (!app) return new Response('Starting', { status: 503 });
      const response = Promise.resolve(app.fetch(request));
      activeRequests.add(response);
      void response.then(() => activeRequests.delete(response), () => activeRequests.delete(response));
      return response;
    } }, () => done(running));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The isolated API did not listen');
  apiUrl = `http://127.0.0.1:${address.port}`;
  app = await createApp({ database, serviceToken: randomUUID(), webOrigin: apiUrl, providersConfigured: false,
    sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan' },
    webDistDir: process.env['COFORM_TEST_WEB_DIST'] ?? resolve(dirname(fileURLToPath(import.meta.url)), '../apps/web/dist'),
  });
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
  if (server) await new Promise<void>((done, reject) => {
    server.close(error => error ? reject(error) : done());
    if ('closeAllConnections' in server) server.closeAllConnections();
  });
  await Promise.allSettled([...activeRequests]);
  await database?.close();
});

async function login(context: BrowserContext, token: string, errors: string[]) {
  contexts.push(context);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(apiUrl);
  await page.getByLabel('Workspace access token').fill(token);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await expect(page.locator('#workspace-heading')).toBeVisible();
  return page;
}

async function command<T>(page: Page, path: string, method: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(apiUrl + path, {
    method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function seedReview(alex: Page) {
  const { workItem } = await command<{ workItem: WorkItem }>(alex, `${engagementPath}/work-items`, 'POST', {
    title: `Synthetic review recovery ${randomUUID().slice(0, 8)}`,
    objective: 'Publish the synthetic phrase Ready for independent review. A separate human must review the selected condition.',
    assigneeId: 'human-alex',
  });
  const selected = await selectAcceptedRequirement(async (path, method, body) => {
    const response = await alex.request.fetch(apiUrl + path, {
      method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body,
    });
    return new Response(await response.text(), { status: response.status() });
  }, workItem, { title: 'Synthetic exact phrase condition', condition: 'The deliverable includes the exact phrase Ready for independent review.' });
  const candidate = await command<{ artifact: ArtifactVersion; workItem: WorkItem }>(alex, `${engagementPath}/artifacts`, 'POST', {
    workItemId: workItem.id, expectedRevision: selected.workItem.revision,
    body: 'Ready for independent review. This is an explicitly synthetic, human-authored test deliverable.', mediaType: 'text/plain',
  });
  return { ...candidate, version: selected.version };
}

async function openWork(page: Page, work: Pick<WorkItem, 'title'>) {
  await openWorkspaceView(page, 'Board');
  const close = page.getByRole('button', { name: 'Close work details' });
  if (await close.isVisible()) await close.click();
  await page.locator('.work-card').filter({ has: page.getByRole('heading', { name: work.title, exact: true }) }).click();
  await expect(page.locator('.work-detail').getByRole('heading', { name: work.title, exact: true })).toBeVisible();
}

async function fillEvidence(page: Page, work: WorkItem, conditionVersion: string) {
  await openWork(page, work);
  const panel = page.locator('.work-detail');
  await panel.getByRole('button', { name: 'Read deliverable', exact: true }).click();
  const preview = page.getByRole('dialog', { name: work.title, exact: true });
  await expect(preview).toContainText('Ready for independent review.');
  // A mobile Work details dialog can contain this native artifact dialog. The
  // outer panel must not steal its last-to-first keyboard focus transition.
  await preview.getByRole('button', { name: 'Download original', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(preview.getByRole('button', { name: 'Close dialog', exact: true })).toBeFocused();
  await preview.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await panel.getByRole('button', { name: 'Record', exact: true }).click();
  await panel.getByRole('combobox', { name: 'Business condition to review', exact: true }).selectOption(conditionVersion);
  await panel.getByRole('combobox', { name: 'Review result', exact: true }).selectOption('passed');
  await panel.getByRole('textbox', { name: 'Environment / source', exact: true }).fill('Isolated browser, exact synthetic immutable text.');
  await panel.getByRole('textbox', { name: 'What did you verify?', exact: true }).fill(observations);
}

async function assertOneEvidence(page: Page, work: WorkItem, id: string) {
  const response = await page.request.get(apiUrl + engagementPath);
  expect(response.status()).toBe(200);
  const snapshot = await response.json() as { workItems: WorkItem[]; evidence: Evidence[]; runs: DocumentRun[] };
  expect(snapshot.evidence.filter(item => item.workItemId === work.id)).toMatchObject([{ id, summary: observations, createdBy: { id: 'human-jordan' } }]);
  expect(snapshot.evidence.filter(item => item.workItemId === work.id)).toHaveLength(1);
  expect(snapshot.workItems.find(item => item.id === work.id)).toMatchObject({ revision: work.revision, status: 'verifying', customerAcceptance: 'pending' });
  expect(snapshot.runs.filter(run => run.workItemId === work.id)).toEqual([]);
}

test('blocked deliverable explains decision eligibility and links to context and status', async ({ browser }) => {
  const errors: string[] = [];
  const alex = await login(await browser.newContext(), tokens.alex, errors);
  const { workItem } = await seedReview(alex);
  await command(alex, `/api/work-items/${workItem.id}`, 'PATCH', { expectedRevision: workItem.revision, status: 'blocked' });
  for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
    const jordan = await login(await browser.newContext({ viewport }), tokens.jordan, errors);
    await openWork(jordan, workItem);
    const panel = jordan.locator('.work-detail');
    await panel.getByRole('button', { name: 'Review what stopped', exact: false }).click();
    await expect(panel.getByRole('region', { name: 'Work context and activity', exact: true })).toBeFocused();
    const decision = panel.getByRole('button', { name: 'Review & decide', exact: true });
    await expect(decision).toBeDisabled();
    const guidance = panel.getByText('Acceptance decisions are unavailable while work is blocked.', { exact: false });
    await guidance.scrollIntoViewIfNeeded();
    await expect(guidance).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Reason', exact: true })).toHaveCount(0);
    await jordan.screenshot({ path: `artifacts/screenshots/ux-unified-work-decision-ineligible-${viewport.label}.png` });
    await panel.getByRole('button', { name: 'Review work status', exact: true }).click();
    await expect(panel.getByRole('region', { name: 'Work settings', exact: true })).toBeFocused();
    await expect(panel.getByRole('combobox', { name: 'Status', exact: true })).toHaveValue('blocked');
  }
  expect(errors).toEqual([]);
});

test('task guidance opens the eligible condition, evidence and decision forms directly', async ({ browser }) => {
  const errors: string[] = [];
  const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 390, height: 844 } }), tokens.jordan, errors);
  const { workItem, artifact, version } = await seedReview(alex);
  const { workItem: proposed } = await command<{ workItem: WorkItem }>(alex, `${engagementPath}/work-items`, 'POST', {
    title: 'Synthetic task needing condition selection', objective: 'Choose the already accepted synthetic condition.', assigneeId: 'human-alex',
  });
  await openWork(alex, proposed);
  await alex.screenshot({ path: 'artifacts/screenshots/ux-unified-task-attention-desktop.png' });
  await alex.getByRole('region', { name: 'Next step', exact: true }).getByRole('button', { name: 'Select conditions', exact: true }).click();
  const selection = alex.getByRole('dialog', { name: 'Select conditions for this work', exact: true });
  await expect(selection).toBeVisible();
  await expect(selection.getByRole('checkbox')).not.toHaveCount(0);
  await selection.getByRole('button', { name: 'Cancel', exact: true }).click();

  await openWork(alex, workItem);
  await expect(alex.getByRole('region', { name: 'Next step', exact: true })).toContainText('Waiting for an independent reviewer');
  await expect(alex.getByRole('region', { name: 'Next step', exact: true }).getByRole('button', { name: 'Record review evidence', exact: true })).toHaveCount(0);
  await openWork(jordan, workItem);
  const panel = jordan.locator('.work-detail');
  const next = panel.getByRole('region', { name: 'Next step', exact: true });
  await expect(next).toContainText('1 condition needs your review');
  await jordan.screenshot({ path: 'artifacts/screenshots/ux-unified-task-attention-mobile.png' });
  await next.getByRole('button', { name: new RegExp(version.title) }).click();
  await expect(panel.getByRole('combobox', { name: 'Business condition to review', exact: true })).toBeFocused();
  await expect(panel.getByRole('combobox', { name: 'Business condition to review', exact: true })).toHaveValue(version.id);
  await expect(panel.getByRole('button', { name: 'Record evidence', exact: true })).toBeDisabled();

  await command(jordan, `/api/work-items/${workItem.id}/evidence`, 'POST', {
    artifactVersionId: artifact.id, requirementVersion: version.id, environment: 'Isolated exact text review', evaluatorVersion: 'human-review@1', result: 'passed', summary: observations,
  });
  await expect(next).toContainText('A customer decision is needed');
  await next.getByRole('button', { name: 'Review customer decision', exact: true }).click();
  await expect(panel.getByRole('combobox', { name: 'Decision', exact: true })).toBeFocused();
  await expect(panel.getByRole('checkbox', { name: 'I accept this exact deliverable against all selected business conditions.', exact: true })).not.toBeChecked();
  await expect(panel.getByRole('button', { name: 'Record decision', exact: true })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('evidence lost-response recovery keeps notes across close and replays one exact command; decisions require fresh confirmation', async ({ browser }) => {
  const errors: string[] = [];
  const alex = await login(await browser.newContext(), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 390, height: 844 } }), tokens.jordan, errors);
  const { workItem, version } = await seedReview(alex);
  const path = `/api/work-items/${workItem.id}/evidence`;
  const commands: { key: string; body: string }[] = [];
  const ids: string[] = [];
  await jordan.route(url => url.pathname === path, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    commands.push({ key: route.request().headers()['idempotency-key']!, body: route.request().postData()! });
    // The first command really commits; only its response to the browser is lost.
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    const saved = await response.json() as { evidence: Evidence };
    ids.push(saved.evidence.id);
    if (commands.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });
  try {
    await fillEvidence(jordan, workItem, version.id);
    const panel = jordan.locator('.work-detail');
    // Unsubmitted private notes survive a normal pane closure, without a request.
    await panel.getByRole('button', { name: 'Close work details' }).click();
    await openWork(jordan, workItem);
    await expect(panel.getByRole('textbox', { name: 'What did you verify?', exact: true })).toHaveValue(observations);
    await expect(panel.getByRole('combobox', { name: 'Business condition to review', exact: true })).toHaveValue(version.id);
    expect(commands).toHaveLength(0);
    await panel.getByRole('button', { name: 'Record evidence', exact: true }).click();
    await expect(panel.getByText('Result unconfirmed', { exact: true })).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'What did you verify?', exact: true })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Record evidence', exact: true })).toBeDisabled();
    expect(commands).toHaveLength(1);
    await panel.getByRole('button', { name: 'Close work details' }).click();
    await openWork(jordan, workItem);
    await expect(panel.getByRole('textbox', { name: 'What did you verify?', exact: true })).toHaveValue(observations);
    await expect(panel.getByRole('button', { name: 'Retry request', exact: true })).toBeEnabled();
    expect(commands).toHaveLength(1);
    await jordan.screenshot({ path: 'artifacts/screenshots/ux-unified-work-evidence-recovery-mobile.png', fullPage: true });
    await panel.getByRole('button', { name: 'Retry request', exact: true }).click();
    await expect(panel.locator('.work-command-recovery')).toHaveCount(0);
    expect(commands).toHaveLength(2);
    expect(commands[0]?.key).toBeTruthy();
    expect(commands[1]).toEqual(commands[0]);
    expect(ids[1]).toBe(ids[0]);
    await assertOneEvidence(alex, workItem, ids[0]!);

    await panel.getByRole('button', { name: 'Review & decide', exact: true }).click();
    const reason = 'Unsubmitted synthetic decision notes; a reopened review needs new explicit confirmation.';
    await panel.getByRole('textbox', { name: 'Reason', exact: true }).fill(reason);
    const confirmation = panel.getByRole('checkbox', { name: 'I accept this exact deliverable against all selected business conditions.', exact: true });
    await confirmation.check();
    await expect(panel.getByRole('button', { name: 'Record decision', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: 'Close work details' }).click();
    await openWork(jordan, workItem);
    await expect(panel.getByRole('textbox', { name: 'Reason', exact: true })).toHaveValue(reason);
    await expect(confirmation).not.toBeChecked();
    await expect(panel.getByRole('button', { name: 'Record decision', exact: true })).toBeDisabled();
    await assertOneEvidence(alex, workItem, ids[0]!);
    expect(errors).toEqual([]);
  } finally { await jordan.unrouteAll({ behavior: 'wait' }); }
});

test('a confirmed evidence save retries only its failed workspace refresh', async ({ browser }) => {
  const errors: string[] = [];
  const alex = await login(await browser.newContext(), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.jordan, errors);
  const { workItem, version } = await seedReview(alex);
  const path = `/api/work-items/${workItem.id}/evidence`;
  let posts = 0; let id = ''; let failRefresh = false; let failedRefreshes = 0;
  await jordan.route(url => url.pathname === engagementPath, async route => {
    if (route.request().method() === 'GET' && failRefresh) {
      failedRefreshes++;
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SYNTHETIC_REFRESH_FAILURE', message: 'Synthetic snapshot outage after successful evidence save.' } }) });
    } else await route.continue();
  });
  await jordan.route(url => url.pathname === path, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    posts++;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    const saved = await response.json() as { evidence: Evidence };
    id = saved.evidence.id;
    failRefresh = true;
    await route.fulfill({ response });
  });
  try {
    await fillEvidence(jordan, workItem, version.id);
    const panel = jordan.locator('.work-detail');
    await panel.getByRole('button', { name: 'Record evidence', exact: true }).click();
    await expect(panel.getByText('Change saved', { exact: true })).toBeVisible();
    await expect(panel.getByText(/Your change is saved. The workspace could not refresh/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Refresh saved result', exact: true })).toBeEnabled();
    await expect(panel.getByRole('textbox', { name: 'What did you verify?', exact: true })).toBeDisabled();
    expect(posts).toBe(1);
    expect(failedRefreshes).toBeGreaterThan(0);
    await panel.getByRole('button', { name: 'Close work details' }).click();
    await openWork(jordan, workItem);
    await expect(panel.getByRole('button', { name: 'Refresh saved result', exact: true })).toBeEnabled();
    failRefresh = false;
    await panel.getByRole('button', { name: 'Refresh saved result', exact: true }).click();
    await expect(panel.locator('.work-command-recovery')).toHaveCount(0);
    expect(posts).toBe(1);
    await assertOneEvidence(alex, workItem, id);
    expect(errors).toEqual([]);
  } finally { failRefresh = false; await jordan.unrouteAll({ behavior: 'wait' }); }
});
