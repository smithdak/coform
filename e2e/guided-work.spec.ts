import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { acceptRequirement, selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements';
import type { WorkItem } from '../packages/contracts/src/index';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessFile = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessFile, 'Requires an explicitly selected isolated client fixture.');
const access = enabled && accessFile ? JSON.parse(await readFile(accessFile, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string; jordan: string } } : undefined;
const engagement = '/api/engagements/eng-northstar';

async function login(page: Page, who: 'alex' | 'jordan' = 'alex') {
  expect(access?.fixture).toBe(true);
  await page.goto('/');
  expect(new URL(page.url()).origin).toBe(new URL(access!.url).origin);
  await page.getByLabel('Workspace access token').fill(access!.tokens[who]);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toBeVisible();
}
function fixtureRequest(page: Page) {
  return async (path: string, method: string, body: unknown) => {
    const result = await page.request.fetch(path, { method, headers: { Origin: new URL(access!.url).origin, 'Idempotency-Key': randomUUID() }, data: body });
    return new Response(await result.text(), { status: result.status() });
  };
}
async function createTask(page: Page) {
  const response = await fixtureRequest(page)(`${engagement}/work-items`, 'POST', { title: `Guided human task ${randomUUID().slice(0, 6)}`, objective: 'Prepare a readable brief, then have another person verify it.', assigneeId: 'human-alex' });
  expect(response.status).toBe(201);
  return (await response.json() as { workItem: WorkItem }).workItem;
}
async function openTask(page: Page, work: WorkItem) {
  await page.goto(`/?engagement=eng-northstar&channel=&view=inbox#work=${work.id}`);
  await expect(page.locator('.work-detail').getByRole('heading', { name: work.title, exact: true })).toBeVisible();
}
async function snapshot(page: Page) {
  const response = await page.request.get(engagement);
  expect(response.status()).toBe(200);
  return response.json();
}
async function logout(page: Page) {
  const response = await page.request.delete('/api/auth/session', { headers: { Origin: new URL(access!.url).origin } });
  expect(response.status()).toBe(200);
}

for (const viewport of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'mobile', width: 390, height: 844 }]) {
  test(`blocked task guides condition selection and an explicit restart on ${viewport.name}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await login(page);
    const budgetBefore = await (await page.request.get(`${engagement}/budget`)).json();
    const requirement = await acceptRequirement(fixtureRequest(page), 'eng-northstar', { title: `Clear brief ${randomUUID().slice(0, 6)}`, condition: 'The brief explains the intended audience and next action.' });
    const created = await createTask(page);
    const blocked = await fixtureRequest(page)(`/api/work-items/${created.id}`, 'PATCH', { expectedRevision: created.revision, status: 'blocked' });
    expect(blocked.status).toBe(200);
    const work = (await blocked.json() as { workItem: WorkItem }).workItem;
    await openTask(page, work);
    const guide = page.locator('.work-detail').getByRole('region', { name: 'Next step', exact: true });
    await expect(guide.getByRole('button', { name: 'Select conditions', exact: true })).toBeVisible();
    await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-conditions-${viewport.name}.png` });
    await guide.getByRole('button', { name: 'Select conditions', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Select conditions for this work', exact: true });
    await modal.getByRole('checkbox', { name: new RegExp(requirement.version.title) }).check();
    await modal.getByRole('button', { name: 'Select conditions for work', exact: true }).click();
    await expect(modal).not.toBeVisible();
    await expect(guide.getByRole('button', { name: /Review a restart/ })).toBeVisible();
    expect((await snapshot(page)).workItems.find((item: WorkItem) => item.id === work.id).status).toBe('blocked');
    await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-paths-${viewport.name}.png` });
    await guide.getByRole('button', { name: /Review what stopped/ }).click();
    await expect(page.getByRole('region', { name: 'Work context and activity', exact: true })).toBeFocused();
    await guide.getByRole('button', { name: /Review a restart/ }).click();
    const start = page.getByRole('dialog', { name: 'Review task start', exact: true });
    await expect(start).toBeVisible();
    expect((await snapshot(page)).workItems.find((item: WorkItem) => item.id === work.id).status).toBe('blocked');
    await start.getByRole('button', { name: 'Make Ready', exact: true }).click();
    await expect(start).not.toBeVisible();
    await expect(guide.getByRole('button', { name: 'Add deliverable', exact: true })).toBeVisible();
    expect((await snapshot(page)).workItems.find((item: WorkItem) => item.id === work.id).status).toBe('ready');
    expect(await (await page.request.get(`${engagement}/budget`)).json()).toEqual(budgetBefore);
    expect(new URL(page.url()).searchParams.get('view')).toBe('inbox');
    expect(errors).toEqual([]);
    await logout(page);
  });

  test(`independent review offers a specific condition and advances to a decision on ${viewport.name}`, async ({ page, browser }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await login(page);
    const created = await createTask(page);
    const selected = await selectAcceptedRequirement(fixtureRequest(page), created, { title: 'Audience and next action', condition: 'The brief names its audience and what they should do next.' });
    const published = await fixtureRequest(page)(`${engagement}/artifacts`, 'POST', { workItemId: created.id, expectedRevision: selected.workItem.revision, body: 'Audience: visitors to the launch page. Next action: request a consultation.', mediaType: 'text/plain' });
    expect(published.status).toBe(201);
    const work = (await published.json() as { workItem: WorkItem }).workItem;
    await openTask(page, work);
    const authorGuide = page.locator('.work-detail').getByRole('region', { name: 'Next step', exact: true });
    await expect(authorGuide).toContainText('Waiting for an independent reviewer');
    await expect(authorGuide.getByRole('button', { name: /Audience and next action/ })).toHaveCount(0);
    await expect(authorGuide.getByRole('button', { name: 'Copy task link', exact: true })).toBeVisible();
    const context = await browser.newContext({ baseURL: access!.url, viewport });
    const reviewer = await context.newPage();
    const errors: string[] = [];
    reviewer.on('pageerror', error => errors.push(error.message));
    try {
      await login(reviewer, 'jordan');
      await openTask(reviewer, work);
      const guide = reviewer.locator('.work-detail').getByRole('region', { name: 'Next step', exact: true });
      await expect(guide).toContainText('Which condition will you review?');
      await reviewer.screenshot({ path: `artifacts/screenshots/ux-guided-work-evidence-${viewport.name}.png` });
      await guide.getByRole('button', { name: /Audience and next action/ }).click();
      const condition = reviewer.getByRole('combobox', { name: 'Business condition to review', exact: true });
      await expect(condition).toHaveValue(selected.version.id);
      await expect(condition).toBeFocused();
      await reviewer.getByRole('combobox', { name: 'Review result', exact: true }).selectOption('passed');
      await reviewer.getByRole('textbox', { name: 'Environment / source', exact: true }).fill('Exact published brief in the isolated fixture.');
      await reviewer.getByRole('textbox', { name: 'What did you verify?', exact: true }).fill('The brief names launch visitors and asks them to request a consultation.');
      await reviewer.getByRole('button', { name: 'Record evidence', exact: true }).click();
      await expect(guide).toContainText('A customer decision is needed');
      await expect(guide.getByRole('button', { name: 'Review customer decision', exact: true })).toBeFocused();
      await guide.getByRole('button', { name: 'Review customer decision', exact: true }).click();
      await expect(reviewer.getByRole('button', { name: 'Record decision', exact: true })).toBeDisabled();
      const current = await snapshot(reviewer);
      expect(current.workItems.find((item: WorkItem) => item.id === work.id).customerAcceptance).toBe('pending');
      expect(current.evidence.filter((item: { workItemId: string }) => item.workItemId === work.id)).toHaveLength(1);
      expect(errors).toEqual([]);
      await logout(reviewer);
    } finally { await context.close(); }
    await logout(page);
  });
}
