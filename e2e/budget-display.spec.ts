import { openWorkspaceView } from './workspace-navigation';
import { test, expect } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createApp } from '../apps/api/src/app.js';
import { createDatabase } from '../packages/persistence/src/index.js';
import type { BudgetProjection } from '../packages/contracts/src/index.js';

test('the real account projection appears read-only in Overview and work details and refreshes after a policy event', async ({ page }) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(15_000);
  const database = await createDatabase();
  const token = `isolated-budget-display-${randomUUID()}`;
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  const server = await new Promise<ServerType>((ready) => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app ? app.fetch(request) : new Response('Starting', { status: 503 }) }, () => ready(running));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The isolated accounting API did not bind a port');
  const apiUrl = `http://127.0.0.1:${address.port}`;
  try {
    // A fresh ledger with explicit small limits. This test starts no execution,
    // makes no provider request and changes no shared installation or release.
    app = await createApp({ database, webOrigin: apiUrl, sessionTokens: { [token]: 'human-alex' }, webDistDir: resolve('apps/web/dist'), executionLimits: { runtimeLimitSeconds: 600, generationLimit: 5, concurrencyLimit: 2, limitMinor: 1000 } });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.goto(apiUrl);
    await page.getByLabel('Workspace access token').fill(token);
    await page.getByRole('button', { name: 'Enter workspace' }).click();
    await openWorkspaceView(page, 'Overview');
    await page.locator('.overview-operations > summary').click();
    const allowance = page.getByRole('region', { name: 'Execution allowance', exact: true });
    await expect(allowance.getByText('10m', { exact: true })).toBeVisible();
    await expect(allowance).toContainText('Charged runtime allowance');
    await expect(allowance).toContainText('These values are not measured elapsed time.');
    await expect(allowance).toContainText('Local infrastructure costs are unmetered.');
    await expect(allowance.locator('input, select, textarea')).toHaveCount(0);
    const before = await (await page.request.get(`${apiUrl}/api/engagements/eng-northstar/budget`)).json() as BudgetProjection;
    expect(before.availableRuntimeSeconds).toBe(600);
    expect(before.budget.consumedRuntimeSeconds).toBe(0);
    await expect(page.getByText('Live updates', { exact: true })).toBeVisible();

    // The fixture acts as an authorized administrator outside the read-only UI.
    // The emitted event must update both views without waiting for the 15s poll.
    const updated = await page.request.put(`${apiUrl}/api/engagements/eng-northstar/budget/policy`, {
      headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() },
      data: { expectedRevision: before.budget.revision, limitMinor: 1200, runtimeLimitSeconds: 1200, generationLimit: 6, concurrencyLimit: 2 },
    });
    expect(updated.ok(), await updated.text()).toBe(true);
    await expect(allowance.getByText('20m', { exact: true })).toBeVisible({ timeout: 5000 });
    await allowance.evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: 'artifacts/screenshots/execution-allowance.png', fullPage: true });

    await page.locator('.overview-task').first().click();
    const workDetails = page.getByRole('complementary', { name: 'Work details', exact: true });
    await workDetails.getByText('Context & activity', { exact: true }).click();
    await workDetails.getByText('Execution allowance', { exact: true }).click();
    const shared = page.getByRole('region', { name: 'Shared engagement allowance', exact: true });
    await expect(shared).toContainText('20m runtime allowance remaining');
    await expect(shared).toContainText('6 execution attempts remaining');
    await shared.getByText('View allowance and charges', { exact: true }).click();
    await expect(shared.getByText('Charged runtime allowance', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close work details', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await allowance.evaluate((element) => element.scrollIntoView({ block: 'start' }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: 'artifacts/screenshots/execution-allowance-mobile.png', fullPage: true });
    expect(errors).toEqual([]);
  } finally {
    await new Promise<void>((done, reject) => { server.close((error) => error ? reject(error) : done()); if ('closeAllConnections' in server) server.closeAllConnections(); });
    await database.close();
  }
});
