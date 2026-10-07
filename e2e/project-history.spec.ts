import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { openWorkspaceChannel, openWorkspaceView } from './workspace-navigation';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
async function accessible(page: Page, selector = '.work-surface') {
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async selector => (await (window as unknown as { axe: { run: (context: string, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(selector, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations, selector);
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.locator(selector).evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
}

for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }, { width: 320, height: 640, label: 'narrow' }]) {
  test(`long project history stays usable and recovers from a failed load on ${viewport.label}`, async ({ page, context }, testInfo) => {
    test.setTimeout(120_000);
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await context.route('https://coform-browser-identity.example/authorize?*', async route => {
      const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } });
      expect(response.ok()).toBe(true); const { callback } = await response.json(); await route.fulfill({ status: 302, headers: { location: callback } });
    });
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Long Project Studio'], ['Workspace', 'Review Team'], ['First client', 'Client with an established project history'], ['First engagement', 'Accessible project delivery']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string;
    const created = await context.request.post(`/api/engagements/${engagementId}/work-items`, { headers: { Origin: new URL(page.url()).origin, 'Idempotency-Key': randomUUID() }, data: { title: 'Project task 001 — Establish the requirements and independent review plan' } });
    expect(created.status()).toBe(201); const template = await created.json();
    const history = await context.request.post('/__fixture__/history', { headers: fixtureHeaders, data: { templateId: template.workItem.id } });
    expect(history.ok()).toBe(true); expect(await history.json()).toMatchObject({ messages: 1000, workItems: 200 });
    await page.reload(); await expect(page.locator('#workspace-heading')).toBeVisible();
    await openWorkspaceChannel(page, 'general');
    await expect(page.locator('.message-text')).toHaveCount(1000);
    await expect(page.locator('.message-text').last()).toBeInViewport();
    await expect(page.locator('.composer textarea').first()).toBeInViewport();
    await accessible(page); await page.screenshot({ path: `artifacts/screenshots/project-history-conversation-${viewport.label}.png` });
    // Position the history fixture, then verify the actual keyboard jump action.
    await page.evaluate(() => { const element = document.querySelector('.conversation-scroll')!; element.scrollTop = 0; });
    const latest = page.getByRole('button', { name: /Jump to latest/ }); await expect(latest).toBeVisible(); await latest.focus(); await page.keyboard.press('Enter');
    await expect(page.locator('.message-text').last()).toBeInViewport();
    await openWorkspaceView(page, 'Tasks');
    await expect(page.locator('.result-count')).toHaveText('200 tasks');
    await accessible(page); await page.screenshot({ path: `artifacts/screenshots/project-history-tasks-${viewport.label}.png` });
    const search = page.getByRole('searchbox', { name: 'Search tasks' }); await search.fill('task 200');
    await expect(page.locator('.result-count')).toHaveText('1 task');
    const last = page.locator('.work-card'); await last.focus(); await page.keyboard.press('Enter');
    await expect(page.locator('.context-panel[aria-label="Work details"]')).toBeVisible();
    await accessible(page, '.context-panel[aria-label="Work details"]');
    await page.screenshot({ path: `artifacts/screenshots/project-history-detail-${viewport.label}.png` });
    await page.getByRole('button', { name: 'Close work details', exact: true }).click();
    await search.fill('No result for this project history'); await expect(page.getByRole('heading', { name: 'No tasks match' })).toBeVisible();
    await page.getByRole('button', { name: 'Show all tasks' }).focus(); await page.keyboard.press('Enter'); await expect(page.locator('.result-count')).toHaveText('200 tasks');
    await openWorkspaceView(page, 'Overview'); await accessible(page); await page.screenshot({ path: `artifacts/screenshots/project-history-overview-${viewport.label}.png` });
    await openWorkspaceView(page, 'Work');
    await expect(page.locator('.session-new')).toContainText('A native agent bridge has not been configured for this installation.');
    await expect(page.locator('.work-surface [role="alert"]')).toHaveCount(0);
    await openWorkspaceView(page, 'Overview');
    // A failed durable read must offer a keyboard-reachable retry. The test
    // injects only this response; the successful retry reads actual persisted data.
    await page.route(`**/api/engagements/${engagementId}`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'The isolated workspace is temporarily unavailable.' } }) }));
    await page.reload(); const retry = page.getByRole('button', { name: 'Try again' }); await expect(retry).toBeVisible();
    await accessible(page, '.workspace-main'); await page.screenshot({ path: `artifacts/screenshots/project-history-recovery-${viewport.label}.png` });
    await page.unroute(`**/api/engagements/${engagementId}`); await retry.focus(); await page.keyboard.press('Enter'); await expect(page.locator('#workspace-heading')).toBeVisible();
    await openWorkspaceView(page, 'Tasks'); await expect(page.locator('.result-count')).toHaveText('200 tasks');
    expect(errors).toEqual([]);
    await testInfo.attach('history-profile', { contentType: 'application/json', body: JSON.stringify({ messages: 1000, tasks: 200, viewport, database: process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'] ? 'postgres' : 'pglite', identity: 'signed-synthetic-oidc', providerCalls: 0, limits: 'Functional browser, keyboard and scoped axe verification; not a production rendering performance guarantee.' }) });
  });
}
