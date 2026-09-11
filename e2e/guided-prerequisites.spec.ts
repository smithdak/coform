import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createApp } from '../apps/api/src/app.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';
import { createDatabase, type Database } from '../packages/persistence/src/index.js';
import type { DependencyPlanDetail, WorkItem } from '../packages/contracts/src/index.js';

// An isolated API/database serves the built UI. Public human commands create
// synthetic prerequisites; navigation must not submit starts or decisions.
const token = 'guided-prerequisite-alex-123456';
let database: Database;
let server: ServerType;
let apiUrl: string;
const contexts: BrowserContext[] = [];

test.beforeEach(async () => {
  test.setTimeout(90_000);
  database = await createDatabase();
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  server = await new Promise<ServerType>(done => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: request => app ? app.fetch(request) : new Response('Starting', { status: 503 }) }, () => done(running));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Isolated API did not listen');
  apiUrl = `http://127.0.0.1:${address.port}`;
  app = await createApp({ database, serviceToken: randomUUID(), webOrigin: apiUrl, providersConfigured: false,
    sessionTokens: { [token]: 'human-alex' }, webDistDir: process.env['COFORM_TEST_WEB_DIST'] ?? resolve('apps/web/dist') });
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) {
    await context.request.delete(apiUrl + '/api/auth/session', { headers: { Origin: apiUrl } });
    await context.close();
  }
  if (server) await new Promise<void>((done, reject) => {
    server.close(error => error ? reject(error) : done());
    if ('closeAllConnections' in server) server.closeAllConnections();
  });
  await database?.close();
});

async function read<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(apiUrl + path);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function command<T>(page: Page, path: string, method: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(apiUrl + path, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

async function createWork(page: Page, title: string) {
  const created = await command<{ workItem: WorkItem }>(page, '/api/engagements/eng-northstar/work-items', 'POST', {
    title, objective: 'Synthetic prerequisite navigation test. No provider invocation is requested.', assigneeId: 'agent-analyst',
  });
  return (await selectAcceptedRequirement(async (path, method, body) => {
    const response = await page.request.fetch(apiUrl + path, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
    return new Response(await response.text(), { status: response.status() });
  }, created.workItem, { title: `${title} outcome`, condition: 'An independent human can verify the explicitly described synthetic result.' })).workItem;
}

async function openSection(page: Page, title: string) {
  const summary = page.locator('.work-detail summary').filter({ hasText: new RegExp(`^${title}$`) });
  if (!await summary.evaluate(element => (element.parentElement as HTMLDetailsElement).open)) await summary.click();
}

for (const width of [1440, 390]) test(`prerequisite guidance opens the exact task in Inbox and leaves start review without authorizing it at ${width}px`, async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 } });
  contexts.push(context);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(apiUrl);
  await page.getByLabel('Workspace access token').fill(token);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await expect(page.locator('#workspace-heading')).toBeVisible();

  const predecessor = await createWork(page, 'Synthetic research findings');
  const downstream = await createWork(page, 'Synthetic campaign recommendation');
  const plans = await read<{ acceptedRevisionId: string | null }>(page, '/api/engagements/eng-northstar/dependency-plans');
  const plan = await command<DependencyPlanDetail>(page, '/api/engagements/eng-northstar/dependency-plans', 'POST', {
    expectedAcceptedRevisionId: plans.acceptedRevisionId,
    changes: [{ workItemId: downstream.id, expectedWorkRevision: downstream.revision, dependencyIds: [predecessor.id] }],
    reason: 'Synthetic campaign work must wait for accepted research findings.',
  });
  await command(page, `/api/dependency-plans/${plan.revision.id}/decisions`, 'POST', {
    expectedRevisionDigest: plan.revision.digest, outcome: 'accepted', reason: 'Accept only this ordering. No execution or customer acceptance is authorized.',
  });
  const current = (await read<{ workItems: WorkItem[] }>(page, '/api/engagements/eng-northstar')).workItems.find(work => work.id === downstream.id)!;
  const { workItem: blocked } = await command<{ workItem: WorkItem }>(page, `/api/work-items/${downstream.id}`, 'PATCH', { expectedRevision: current.revision, status: 'blocked' });
  const domainWrites: string[] = [];
  context.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) domainWrites.push(`${request.method()} ${path}`);
  });

  await page.goto(`${apiUrl}/?engagement=eng-northstar&channel=ch-design&view=inbox#status=review`);
  await page.locator('.inbox-filters').getByRole('button', { name: /^Needs action/ }).click();
  const inboxRow = page.locator('.inbox-item').filter({ has: page.getByRole('heading', { name: downstream.title, exact: true }) });
  await inboxRow.getByRole('button', { name: 'Open task', exact: true }).click();
  const originalUrl = page.url();
  const guide = page.locator('.work-detail').getByRole('region', { name: 'Next step', exact: true });
  const checkAgain = guide.getByRole('button', { name: 'Check again', exact: true });
  await expect(checkAgain).toBeVisible();
  await expect(checkAgain).toHaveAttribute('aria-disabled', 'false');
  let releaseRead!: () => void;
  const heldRead = new Promise<void>(done => { releaseRead = done; });
  let requestHeld = false;
  await page.route(`**/api/work-items/${downstream.id}/readiness`, async route => {
    const response = await route.fetch(); requestHeld = true; await heldRead; await route.fulfill({ response });
  }, { times: 1 });
  try {
    await checkAgain.focus(); await page.keyboard.press('Enter');
    await expect.poll(() => requestHeld).toBe(true);
    await expect(checkAgain).toBeFocused();
    await expect(checkAgain).toHaveAttribute('aria-disabled', 'true');
    await expect(guide.getByRole('link')).toHaveCount(0);
  } finally { releaseRead(); }
  await expect(checkAgain).toHaveAttribute('aria-disabled', 'false');
  await expect(checkAgain).toBeFocused();
  await openSection(page, 'Context & activity');
  const row = page.getByRole('region', { name: 'Work context and activity', exact: true }).locator('.prerequisite-row').filter({ hasText: predecessor.title });
  await expect(row).toContainText('Its assignee needs to prepare a deliverable');
  await expect(row).toContainText('Accountable: Alex Morgan');
  await expect(row).toContainText('Assigned to Atlas');
  const link = row.getByRole('link', { name: `Open prerequisite task: ${predecessor.title}`, exact: true });
  const destination = new URL((await link.getAttribute('href'))!, apiUrl);
  expect(destination.search).toBe(new URL(originalUrl).search);
  expect(new URLSearchParams(destination.hash.slice(1)).get('status')).toBe('review');
  expect(new URLSearchParams(destination.hash.slice(1)).get('work')).toBe(predecessor.id);
  await link.scrollIntoViewIfNeeded();
  const size = await link.boundingBox(); expect(size?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-prerequisite-actions-${width}.png` });
  await link.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.work-detail h2')).toHaveText(predecessor.title);
  expect(new URL(page.url()).searchParams.get('view')).toBe('inbox');
  await page.reload();
  await expect(page.locator('.work-detail h2')).toHaveText(predecessor.title);
  await page.goBack();
  await expect(page.locator('.work-detail h2')).toHaveText(downstream.title);
  expect(page.url()).toBe(originalUrl);

  // The prerequisite start modal offers the same link; a new-tab click leaves
  // the current review intact, while ordinary navigation closes it.
  await openSection(page, 'Task settings');
  await page.locator('.work-detail').getByRole('combobox', { name: 'Status', exact: true }).selectOption('ready');
  const modal = page.getByRole('dialog', { name: 'Review prerequisites before starting', exact: true });
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Make Ready', exact: true })).toBeDisabled();
  const modalLink = modal.getByRole('link', { name: `Open prerequisite task: ${predecessor.title}`, exact: true });
  await expect(modalLink).toBeVisible();
  const popupPromise = context.waitForEvent('page');
  await modalLink.click({ modifiers: ['Control'] });
  const popup = await popupPromise;
  await expect(popup.locator('.work-detail h2')).toHaveText(predecessor.title);
  expect(new URL(popup.url()).searchParams.get('view')).toBe('inbox');
  await popup.close(); await page.bringToFront();
  await expect(modal).toBeVisible(); expect(page.url()).toBe(originalUrl);
  await modalLink.click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('.work-detail h2')).toHaveText(predecessor.title);
  await page.goBack();
  await expect(page.locator('.work-detail h2')).toHaveText(downstream.title);
  await expect(page.getByRole('dialog', { name: 'Review prerequisites before starting', exact: true })).toHaveCount(0);
  expect(page.url()).toBe(originalUrl);

  const after = await read<{ workItems: WorkItem[]; runs: unknown[] }>(page, '/api/engagements/eng-northstar');
  expect(after.workItems.find(work => work.id === predecessor.id)).toEqual(predecessor);
  expect(after.workItems.find(work => work.id === downstream.id)).toEqual(blocked);
  expect(after.runs).toHaveLength(0);
  expect(domainWrites).toEqual([]);
  expect(errors).toEqual([]);
});
