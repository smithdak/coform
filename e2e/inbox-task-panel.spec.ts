import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { WorkItem } from '../packages/contracts/src/index.js';
import { openWorkspaceNavigation, openWorkspaceView } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires an explicitly selected isolated client fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const engagementPath = '/api/engagements/eng-northstar';

async function prepare(page: Page) {
  expect(access?.fixture, 'These human-only sample tasks must never be created in installed data.').toBe(true);
  const errors: string[] = [];
  const executionCommands: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return;
    const path = new URL(request.url()).pathname;
    if (/\/harness\/|\/delivery\/|\/engineering\/|\/runs(?:\/|$)/.test(path)) executionCommands.push(path);
  });
  await page.goto('/');
  expect(new URL(page.url()).origin).toBe(new URL(access!.url).origin);
  await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toBeVisible();
  await openWorkspaceNavigation(page);
  await page.getByRole('navigation', { name: 'Client spaces', exact: true }).getByRole('link', { name: /Northstar.*client space/i }).click();
  await expect(page).toHaveURL(/engagement=eng-northstar(?:&|$)/);
  const budgetResponse = await page.request.get(`${engagementPath}/budget`);
  expect(budgetResponse.status()).toBe(200);
  const budget = await budgetResponse.json();
  const suffix = randomUUID().slice(0, 8);
  const tasks: WorkItem[] = [];
  // The first task ends well below the fold after newer assignments arrive.
  // Every record uses the public human protocol; there are no runs or providers.
  for (let index = 0; index < 10; index++) {
    const response = await page.request.post(`${engagementPath}/work-items`, {
      headers: { Origin: new URL(access!.url).origin, 'Idempotency-Key': randomUUID() },
      data: { title: `Inbox context ${suffix} task ${index + 1}`, objective: `Review the human handoff for task ${index + 1}. Keep its owner and next review step together. Reference ${suffix}.`, assigneeId: 'human-alex', inputArtifactIds: [] },
    });
    expect(response.status()).toBe(201);
    tasks.push((await response.json() as { workItem: WorkItem }).workItem);
  }
  await openWorkspaceView(page, 'Inbox');
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toHaveCount(1);
  const filter = page.getByRole('button', { name: /^Needs action(?:\s|$)/, includeHidden: true });
  await filter.click();
  const task = tasks[0]!;
  const row = page.locator('.inbox-item').filter({ has: page.getByRole('heading', { name: task.title, exact: true, includeHidden: true }) });
  const trigger = row.getByRole('button', { name: 'Open task', exact: true, includeHidden: true });
  await expect(trigger).toBeVisible();
  await trigger.scrollIntoViewIfNeeded();
  const surface = page.locator('#workspace-view');
  const scrollTop = await surface.evaluate(element => element.scrollTop);
  expect(scrollTop, 'The fixture must exercise recovery from a scrolled Inbox.').toBeGreaterThan(300);
  const readState = await row.getAttribute('data-unread');
  return {
    task, otherTask: tasks[1]!, row, trigger, surface, scrollTop, filter, readState,
    async finish() {
      expect(errors).toEqual([]);
      expect(executionCommands).toEqual([]);
      const after = await page.request.get(`${engagementPath}/budget`);
      expect(after.status()).toBe(200);
      expect(await after.json()).toEqual(budget);
    },
  };
}

async function inboxRoute(page: Page, workId?: string) {
  await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBe('inbox');
  await expect.poll(() => new URLSearchParams(new URL(page.url()).hash.slice(1)).get('work')).toBe(workId ?? null);
}

async function retainedPosition(surface: Locator, scrollTop: number) {
  await expect.poll(async () => Math.abs(await surface.evaluate(element => element.scrollTop) - scrollTop)).toBeLessThanOrEqual(2);
}

for (const viewport of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'mobile keyboard', width: 390, height: 844 }]) {
  test(`Inbox task panel preserves the list, history and exact return control on ${viewport.name}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const fixture = await prepare(page);
    const mobile = viewport.width < 760;
    const panel = page.getByRole(mobile ? 'dialog' : 'complementary', { name: 'Work details', exact: true });
    const close = panel.getByRole('button', { name: 'Close work details', exact: true });
    const storedTrigger = await fixture.trigger.elementHandle();

    await fixture.trigger.focus();
    await page.keyboard.press('Enter');
    await inboxRoute(page, fixture.task.id);
    await expect(panel.getByRole('heading', { name: fixture.task.title, exact: true })).toBeVisible();
    await expect(panel.getByText(fixture.task.objective, { exact: true })).toBeVisible();
    await expect(fixture.row).toHaveAttribute('data-selected', 'true');
    await expect(fixture.trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(fixture.filter).toHaveAttribute('aria-pressed', 'true');
    await expect(close).toBeFocused();
    expect(await fixture.row.getAttribute('data-unread')).toBe(fixture.readState);
    if (mobile) {
      await expect(panel).toHaveAttribute('aria-modal', 'true');
      await expect(fixture.surface).toHaveAttribute('inert', '');
      // Backwards and forwards Tab stay inside the modal, then Escape closes it.
      await page.keyboard.press('Shift+Tab');
      await expect(panel.locator('.work-secondary-section > summary').filter({ hasText: 'Task settings' })).toBeFocused();
      expect(await panel.evaluate(element => element.contains(document.activeElement))).toBe(true);
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } else {
      await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toHaveCount(1);
      await expect(fixture.surface).not.toHaveAttribute('inert', '');
    }
    await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-inbox-task-panel-${mobile ? 'mobile' : 'desktop'}.png`, fullPage: true });
    const deepLink = page.url();
    if (mobile) await page.keyboard.press('Escape'); else await close.click();
    await expect(panel).toHaveCount(0);
    await inboxRoute(page);
    await expect(fixture.trigger).toBeFocused();
    expect(await storedTrigger!.evaluate(element => element.isConnected && element === document.activeElement)).toBe(true);
    await expect(fixture.trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(fixture.filter).toHaveAttribute('aria-pressed', 'true');
    await retainedPosition(fixture.surface, fixture.scrollTop);

    await page.keyboard.press('Enter');
    await inboxRoute(page, fixture.task.id);
    await expect(close).toBeFocused();
    await page.goBack();
    await expect(panel).toHaveCount(0);
    await inboxRoute(page);
    await expect(fixture.trigger).toBeFocused();
    await expect(fixture.filter).toHaveAttribute('aria-pressed', 'true');
    await retainedPosition(fixture.surface, fixture.scrollTop);
    await page.goForward();
    await inboxRoute(page, fixture.task.id);
    await expect(panel.getByRole('heading', { name: fixture.task.title, exact: true })).toBeVisible();

    if (!mobile) {
      const retainedPanel = await panel.elementHandle();
      const otherRow = page.locator('.inbox-item').filter({ has: page.getByRole('heading', { name: fixture.otherTask.title, exact: true }) });
      const otherTrigger = otherRow.getByRole('button', { name: 'Open task', exact: true });
      await otherTrigger.click();
      await inboxRoute(page, fixture.otherTask.id);
      await expect(panel.getByRole('heading', { name: fixture.otherTask.title, exact: true })).toBeVisible();
      await expect(panel.getByText(fixture.otherTask.objective, { exact: true })).toBeVisible();
      expect(await retainedPanel!.evaluate(element => element.isConnected)).toBe(true);
      await expect(otherTrigger).toHaveAttribute('aria-expanded', 'true');
      await expect(fixture.trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(otherRow).toHaveAttribute('data-selected', 'true');
      await expect(close).toBeFocused();
      await close.click();
      await expect(panel).toHaveCount(0);
      await expect(otherTrigger).toBeFocused();
      await expect(fixture.filter).toHaveAttribute('aria-pressed', 'true');
    }

    // A pasted link starts with no mounted Inbox state or remembered trigger.
    await page.goto(deepLink);
    await inboxRoute(page, fixture.task.id);
    await expect(panel.getByRole('heading', { name: fixture.task.title, exact: true })).toBeVisible();
    await expect(panel.getByText(fixture.task.objective, { exact: true })).toBeVisible();
    await close.click();
    await expect(panel).toHaveCount(0);
    await inboxRoute(page);
    await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toHaveCount(1);
    await expect(fixture.trigger).toBeVisible();
    await fixture.finish();
  });
}
