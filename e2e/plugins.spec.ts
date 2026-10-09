import { selectSettingsSection } from './settings-navigation';
import { createRequire } from 'node:module';
import { test, expect, type BrowserContext } from '@playwright/test';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
async function identity(context: BrowserContext) {
  await context.route('https://coform-browser-identity.example/authorize?*', async route => {
    const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } });
    expect(response.ok()).toBe(true);
    const { callback } = await response.json() as { callback: string };
    await route.fulfill({ status: 302, headers: { location: callback } });
  });
}

for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`client plugins create workflow proposals and expose authorized tools on ${viewport.label}`, async ({ page, context }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await identity(context); await page.goto('/');
    await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Plugin Agency'], ['Workspace', 'Delivery team'], ['First client', 'Plugin Client'], ['First engagement', 'Experience strategy']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.memberships[0].scope.engagementId;
    const endpoint = `/api/engagements/${engagementId}/plugins`;
    await page.getByRole('button', { name: 'Open settings', exact: true }).click(); await selectSettingsSection(page, 'Plugins');
    await page.getByRole('button', { name: 'Review Agency delivery workflows', exact: true }).click();
    const review = page.getByRole('region', { name: 'Review plugin installation' }); await expect(review).toContainText('4 workflow templates');
    expect((await (await context.request.get(endpoint)).json()).installed).toHaveLength(0);
    let drop = true; const keys: string[] = [];
    await page.route(`**${endpoint}`, async route => {
      if (route.request().method() !== 'POST') { await route.continue(); return; }
      keys.push(route.request().headers()['idempotency-key']!);
      if (drop) { drop = false; const response = await route.fetch(); expect(response.status()).toBe(201); await route.abort('connectionreset'); }
      else await route.continue();
    });
    await review.getByRole('button', { name: 'Install reviewed plugin', exact: true }).click();
    await page.getByRole('button', { name: 'Resolve saved request', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Installed plugins' })).toContainText('Agency delivery workflows');
    expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]); await page.unroute(`**${endpoint}`);
    await page.getByRole('button', { name: 'Use Digital strategy', exact: true }).click();
    const proposal = page.getByRole('dialog', { name: 'New task', exact: true }); await expect(proposal).toBeVisible();
    await expect(proposal.getByRole('textbox', { name: 'Task title', exact: true })).toHaveValue('Define the digital experience strategy');
    await expect(proposal.getByRole('combobox', { name: 'Deliverable profile', exact: true })).toHaveValue('strategy@1');
    await proposal.getByRole('combobox', { name: 'Assign to', exact: true }).selectOption({ label: 'Digital Strategy Lead · Agent' });
    await proposal.getByRole('button', { name: 'Create task', exact: true }).click(); await expect(proposal).toHaveCount(0);
    const snapshot = await (await context.request.get(`/api/engagements/${engagementId}`)).json();
    expect(snapshot.workItems).toHaveLength(1); expect(snapshot.workItems[0]).toMatchObject({ status: 'proposed', documentProfile: 'strategy@1' }); expect(snapshot.runs).toEqual([]);
    await page.getByRole('button', { name: 'Disable Agency delivery workflows', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Use Digital strategy', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Enable Agency delivery workflows', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Use Digital strategy', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Review GitHub reference tools', exact: true }).click();
    await review.getByRole('button', { name: 'Install reviewed plugin', exact: true }).click();
    await page.getByRole('button', { name: 'Open GitHub references', exact: true }).click();
    const sources = page.getByRole('dialog', { name: 'Plugin tool: GitHub references', exact: true });
    await expect(sources).toContainText('No GitHub source is configured for your audience');
    expect(await sources.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.keyboard.press('Escape'); await expect(sources).toHaveCount(0);
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true }); await expect(settings).toBeVisible();
    const installed = page.getByRole('region', { name: 'Installed plugins' }); await installed.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await settings.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.addScriptTag({ path: axePath });
    expect(await settings.evaluate(async element => (await (window as unknown as { axe: { run: (element: Element, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(element, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations)).toEqual([]);
    await page.screenshot({ path: `artifacts/screenshots/client-plugins-${viewport.label}.png`, fullPage: true });
    expect((await (await context.request.get(endpoint)).json()).installed).toHaveLength(2);
    expect(errors).toEqual([]);
  });
}
