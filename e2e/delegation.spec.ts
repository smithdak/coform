import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { DelegationDetail, WorkItem } from '../packages/contracts/src/index';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements';
const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
async function accessible(page: Page) {
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () => (await (window as unknown as { axe: { run(context: string, options: unknown): Promise<{ violations: unknown[] }> } }).axe.run('.work-delegation', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations);
  expect(violations).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.locator('.work-delegation').locator('input,select,textarea,button').evaluateAll(elements => elements.filter(element => element.getClientRects().length).filter(element => { const bounds = element.getBoundingClientRect(); return bounds.left < -1 || bounds.right > innerWidth + 1; }).map(element => element.outerHTML.slice(0, 160)))).toEqual([]);
}
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`review delegation, recover a lost response, explicitly start and stop descendants on ${viewport.label}`, async ({ page, context }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await context.route('https://coform-browser-identity.example/authorize?*', async route => { const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } }); expect(response.ok()).toBe(true); const { callback } = await response.json(); await route.fulfill({ status: 302, headers: { location: callback } }); });
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Delegation Studio'], ['Workspace', 'Private Team'], ['First client', 'Example Client'], ['First engagement', 'Reviewed specialist work']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string; const origin = new URL(page.url()).origin;
    async function command(path: string, method: string, body: unknown) { const response = await context.request.fetch(path, { method, headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: body }); return new Response(await response.text(), { status: response.status() }); }
    const initial = await (await context.request.get(`/api/engagements/${engagementId}`)).json();
    const configured = await command(`/api/engagements/${engagementId}/agents`, 'POST', { name: 'Research Specialist', role: 'Prepare independently reviewable document research', channelIds: initial.channels.map((channel: { id: string }) => channel.id) }); expect(configured.status).toBe(201); const { agent } = await configured.json();
    const response = await command(`/api/engagements/${engagementId}/work-items`, 'POST', { title: 'Coordinate specialist research', assigneeId: agent.id }); expect(response.status).toBe(201);
    const selected = await selectAcceptedRequirement(command, (await response.json() as { workItem: WorkItem }).workItem); const parent = selected.workItem;
    await page.goto(`/?engagement=${engagementId}&channel=&view=inbox#work=${parent.id}`);
    const panel = page.locator('.work-delegation'); await panel.getByText('Delegate specialist work', { exact: true }).click(); await panel.getByText('Propose a delegation', { exact: true }).click();
    await panel.getByRole('textbox', { name: 'Task title', exact: true }).fill('Discover the source-backed needs');
    await panel.getByRole('textbox', { name: 'Objective', exact: true }).fill('Prepare a discovery brief that distinguishes supported needs from unresolved questions.');
    await panel.getByRole('spinbutton', { name: 'Money cap (USD minor units)', exact: true }).fill('100');
    await panel.getByRole('textbox', { name: 'Proposal reason', exact: true }).fill('I want one bounded discovery brief for independent review.');
    await accessible(page); await panel.getByText('Propose a delegation', { exact: true }).scrollIntoViewIfNeeded(); await page.screenshot({ path: `artifacts/screenshots/delegation-proposal-${viewport.label}.png`, fullPage: true });
    const commandKeys: string[] = []; let dropFirst = true;
    await page.route(`**/api/work-items/${parent.id}/delegations`, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      commandKeys.push(route.request().headers()['idempotency-key']!);
      if (dropFirst) { dropFirst = false; const saved = await route.fetch(); expect(saved.status()).toBe(201); return route.abort('failed'); }
      return route.continue();
    });
    await panel.getByRole('button', { name: 'Save proposal for review', exact: true }).click(); await expect(panel.getByText('Request result unconfirmed', { exact: true })).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Task title', exact: true })).toBeDisabled();
    await panel.getByRole('button', { name: 'Retry original request', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'Delegation proposal', exact: true })).toBeVisible(); await expect(panel.getByText('Request result unconfirmed', { exact: true })).toHaveCount(0);
    expect(commandKeys).toHaveLength(2); expect(new Set(commandKeys).size).toBe(1);
    const before = await (await context.request.get(`/api/work-items/${parent.id}/delegations`)).json() as { delegations: DelegationDetail[] }; expect(before.delegations).toHaveLength(1);
    await panel.getByRole('textbox', { name: 'Decision reason', exact: true }).fill('The child, exact parent sources, allowance and expiry are reviewed.');
    await expect(panel.getByRole('button', { name: 'Approve proposed tasks', exact: true })).toBeDisabled();
    await panel.getByRole('checkbox', { name: /I reviewed these exact child tasks/ }).check();
    await accessible(page); await panel.getByRole('button', { name: 'Approve proposed tasks', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'Reviewed specialist mandate', exact: true })).toBeVisible();
    const approved = await (await context.request.get(`/api/work-items/${parent.id}/delegations`)).json() as { delegations: DelegationDetail[] }; const childId = approved.delegations[0]!.proposal.children[0]!.workItemId;
    const snapshot = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); expect(snapshot.workItems.find((work: WorkItem) => work.id === childId).status).toBe('proposed'); expect(snapshot.runs).toHaveLength(0);
    await expect(panel.getByRole('textbox', { name: 'Stop reason', exact: true })).toHaveValue('');
    await panel.getByRole('heading', { name: 'Reviewed specialist mandate', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `artifacts/screenshots/delegation-review-${viewport.label}.png`, fullPage: true });
    await panel.getByRole('link', { name: 'Open task: Discover the source-backed needs', exact: true }).click();
    await expect(page.locator('.work-detail').getByRole('heading', { name: 'Discover the source-backed needs', exact: true })).toBeVisible();
    await expect(page.locator('.work-delegation')).toContainText('Reviewed parent delegation');
    await page.locator('.work-detail').getByText('Task settings', { exact: true }).click();
    const started = page.waitForResponse(response => new URL(response.url()).pathname === `/api/work-items/${childId}` && response.request().method() === 'PATCH');
    await page.locator('.work-detail').getByRole('combobox', { name: 'Status', exact: true }).selectOption('ready'); expect((await started).status()).toBe(200);
    const ready = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); expect(ready.workItems.find((work: WorkItem) => work.id === childId).status).toBe('ready'); expect(ready.runs).toHaveLength(0);
    await page.locator('.work-delegation').getByRole('link', { name: 'Open task: Coordinate specialist research', exact: true }).click();
    await page.locator('.work-delegation').getByText('Delegate specialist work', { exact: true }).click();
    await page.locator('.work-delegation').getByRole('textbox', { name: 'Stop reason', exact: true }).fill('Human takeover; stop the reviewed specialist tree.');
    await page.locator('.work-delegation').getByRole('button', { name: 'Stop all delegated execution', exact: true }).click(); await expect(page.locator('.work-delegation')).toContainText('Stopped');
    const final = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); expect(final.workItems.find((work: WorkItem) => work.id === childId).status).toBe('blocked'); expect(final.runs).toHaveLength(0);
    const budget = await (await context.request.get(`/api/engagements/${engagementId}/budget`)).json(); expect(budget.budget).toMatchObject({ reservedMinor: 0, activeReservations: 0, consumedGenerations: 0 });
    await accessible(page); await page.screenshot({ path: `artifacts/screenshots/delegation-stopped-${viewport.label}.png`, fullPage: true });
    // A later authorization failure must also remove previously cached private bodies.
    await page.route(`**/api/work-items/${parent.id}/delegations`, async route => {
      if (route.request().method() === 'GET') return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'ACCESS_DENIED', message: 'Retained parent sources are unavailable.' } }) });
      return route.continue();
    });
    expect((await command(`/api/engagements/${engagementId}/work-items`, 'POST', { title: 'Refresh current authorization' })).status).toBe(201);
    await expect(panel.getByText('Retained parent sources are unavailable.', { exact: true })).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Reviewed specialist mandate', exact: true })).toHaveCount(0);
    await expect(panel.getByText('Prepare a discovery brief that distinguishes supported needs from unresolved questions.', { exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
