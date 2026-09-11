import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { EngagementData } from '../apps/web/src/api';
import type { WorkItem } from '../packages/contracts/src/index.js';
import { openWorkspaceView } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires an explicitly selected isolated client fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const engagementPath = '/api/engagements/eng-northstar';

async function settleOverview(page: Page) {
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  if ((page.viewportSize()?.width ?? 1440) < 760) {
    await expect.poll(() => page.locator('.navigation-columns').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
  }
  await page.locator('#workspace-view').evaluate(element => { element.scrollTop = 0; element.scrollLeft = 0; });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

for (const viewport of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'mobile', width: 390, height: 844 }]) {
  test(`Overview keeps task queues, in-context details and operational facts reachable on ${viewport.name}`, async ({ page }) => {
    test.setTimeout(90_000);
    expect(access?.fixture, 'Read projection overrides are limited to the isolated fixture.').toBe(true);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = [];
    const writes: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/?engagement=eng-northstar&view=overview');
    expect(new URL(page.url()).origin).toBe(new URL(access!.url).origin);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();
    // Authentication is the only write in this case. Everything below is GET-only.
    page.on('request', request => {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    const response = await page.request.get(engagementPath);
    expect(response.status()).toBe(200);
    const snapshot = await response.json() as EngagementData;
    expect(snapshot.workItems.length).toBeGreaterThan(0);
    expect(snapshot.events.length, 'Recent activity must come from actual fixture events.').toBeGreaterThan(0);
    const budget = await (await page.request.get(`${engagementPath}/budget`)).json();
    const readiness = await (await page.request.get('/api/readiness')).json() as Record<string, { status?: string }>;
    // A deterministic read-only projection exercises every queue and more than six
    // open tasks without creating, completing, cancelling or running any work.
    // The first row retains a real fixture ID so its detail reads use real records.
    const statuses: WorkItem['status'][] = ['blocked', 'failed', 'waiting-for-decision', 'verifying', 'rework', 'running', 'ready', 'proposed', 'completed', 'cancelled'];
    const workItems = statuses.map((status, index) => ({
      ...(snapshot.workItems[index] ?? snapshot.workItems[0]!),
      id: snapshot.workItems[index]?.id ?? `overview-read-projection-${index}`,
      title: index === 0 ? snapshot.workItems[0]!.title : `Overview sample: ${status.replaceAll('-', ' ')}`,
      status,
    }));
    await page.route(`**${engagementPath}`, async route => {
      if (route.request().method() !== 'GET') return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...snapshot, workItems }) });
    });
    await page.reload();
    await settleOverview(page);
    const overview = page.locator('.overview-page');
    const rows = overview.locator('.overview-task');
    await expect(rows).toHaveCount(6);
    await expect(overview.getByRole('heading', { name: 'Open tasks 8', exact: true })).toBeVisible();
    await expect(overview.locator('.overview-tasks')).not.toContainText('Overview sample: completed');
    await expect(overview.locator('.overview-tasks')).not.toContainText('Overview sample: cancelled');
    for (const owner of await rows.locator('.overview-task-owner').all()) await expect(owner).toBeVisible();
    const expectedActivity = [...snapshot.events].reverse().slice(0, 6).map(event => event.type.replace(/[._-]/g, ' ').replace(/^./, letter => letter.toUpperCase()));
    await expect(overview.locator('.overview-event-list strong')).toHaveText(expectedActivity);
    const operations = overview.locator('.overview-operations');
    await expect(operations).not.toHaveAttribute('open', '');
    await expect(overview.getByRole('heading', { name: 'Installation readiness', exact: true })).not.toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await overview.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    if (viewport.name === 'mobile') {
      for (const target of await overview.locator('.overview-queues button, .overview-task, .overview-link, .overview-operations > summary').all()) {
        const bounds = await target.boundingBox();
        expect(bounds?.width, 'Overview touch target width').toBeGreaterThanOrEqual(44);
        expect(bounds?.height, 'Overview touch target height').toBeGreaterThanOrEqual(44);
      }
    }
    await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-overview-${viewport.name}.png` });

    const first = rows.first();
    await first.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByRole(viewport.name === 'mobile' ? 'dialog' : 'complementary', { name: 'Work details', exact: true });
    await expect(panel.getByRole('heading', { name: workItems[0]!.title, exact: true })).toBeVisible();
    expect(new URL(page.url()).searchParams.get('view')).toBe('overview');
    expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('work')).toBe(workItems[0]!.id);
    await expect(panel.getByRole('button', { name: 'Close work details', exact: true })).toBeFocused();
    await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-overview-task-${viewport.name}.png` });
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(first).toBeFocused();
    expect(new URL(page.url()).searchParams.get('view')).toBe('overview');

    for (const [label, status, count] of [['In progress', 'running', 1], ['In review', 'review', 2], ['Blocked', 'blocked', 1], ['Completed', 'completed', 1]] as const) {
      await overview.getByRole('navigation', { name: 'Task status queues' }).getByRole('button', { name: new RegExp(`^${label} `) }).click();
      await expect(page.getByRole('combobox', { name: 'Filter by status' })).toHaveValue(status);
      expect(new URL(page.url()).searchParams.get('view')).toBe('board');
      expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('status')).toBe(status);
      await expect(page.locator('.work-card')).toHaveCount(count);
      await openWorkspaceView(page, 'Overview');
      await settleOverview(page);
    }
    await overview.getByRole('button', { name: 'View all tasks', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Filter by status' })).toHaveValue('all');
    await expect(page.locator('.work-card')).toHaveCount(workItems.length);
    await openWorkspaceView(page, 'Overview');
    await settleOverview(page);
    await overview.locator('.overview-activity').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-overview-activity-${viewport.name}.png` });
    await operations.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(operations).toHaveAttribute('open', '');
    await expect(operations.getByRole('region', { name: 'Execution allowance', exact: true })).toBeVisible();
    await expect(operations.getByRole('button', { name: 'Refresh execution allowance', exact: true })).toBeEnabled();
    await expect(operations.getByRole('heading', { name: 'Installation readiness', exact: true })).toBeVisible();
    const expectedReadiness = ['database', 'workflow', 'runner', 'providers'].map(key => {
      const status = readiness[key]?.status ?? 'unknown';
      return status === 'unconfigured' ? 'Not configured' : status === 'configured' ? 'Configured · unverified' : status === 'unknown' ? 'Unknown' : status;
    });
    await expect(operations.locator('.overview-readiness-list dd')).toHaveText(expectedReadiness);
    await operations.locator('.overview-installation').scrollIntoViewIfNeeded();
    expect(await operations.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-overview-installation-${viewport.name}.png` });
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
    expect(await (await page.request.get(`${engagementPath}/budget`)).json()).toEqual(budget);
  });
}
