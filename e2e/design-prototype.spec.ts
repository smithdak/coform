import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { ArtifactVersion, WorkItem } from '../packages/contracts/src/index';
import { designPrototypeMediaType } from '../packages/contracts/src/design';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`publish and exercise a safe immutable design prototype on ${viewport.label}`, async ({ page, context }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await context.route('https://coform-browser-identity.example/authorize?*', async route => {
      const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } });
      expect(response.ok()).toBe(true); const { callback } = await response.json() as { callback: string }; await route.fulfill({ status: 302, headers: { location: callback } });
    });
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    await page.getByRole('textbox', { name: 'Organization', exact: true }).fill('Prototype Studio');
    await page.getByRole('textbox', { name: 'Workspace', exact: true }).fill('Design Team');
    await page.getByRole('textbox', { name: 'First client', exact: true }).fill('Example Client');
    await page.getByRole('textbox', { name: 'First engagement', exact: true }).fill('Request flow alternatives');
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string;
    const origin = new URL(page.url()).origin;
    async function command(path: string, method: string, body: unknown) { const response = await context.request.fetch(path, { method, headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: body }); return new Response(await response.text(), { status: response.status() }); }
    const created = await command(`/api/engagements/${engagementId}/work-items`, 'POST', { title: 'Request flow alternative A', objective: 'Compare the entry, validation, and review states of a request flow.' }); expect(created.status).toBe(201);
    const current = (await created.json() as { workItem: WorkItem }).workItem;
    await selectAcceptedRequirement(command, current, { title: 'A clear request flow', condition: 'A person can enter example details, identify validation errors, review the summary, and edit before sending.' });
    await page.goto(`/?engagement=${engagementId}&channel=&view=inbox#work=${current.id}`);
    const work = page.locator('.work-detail'); await expect(work.getByRole('heading', { name: current.title, exact: true })).toBeVisible();
    await work.locator('.detail-section').filter({ has: page.getByRole('heading', { name: 'Deliverable', exact: true }) }).getByRole('button', { name: 'Add', exact: true }).click();
    await work.getByRole('combobox', { name: 'Deliverable format', exact: true }).selectOption(designPrototypeMediaType);
    await work.getByRole('textbox', { name: 'Prototype title', exact: true }).fill('Request flow · guided alternative');
    await work.getByRole('textbox', { name: 'Design rationale', exact: true }).fill('Keep the request short and show a review step before the final action.');
    await expect(work.getByRole('button', { name: 'Publish version', exact: true })).toBeEnabled();
    await page.screenshot({ path: `artifacts/screenshots/design-prototype-authoring-${viewport.label}.png`, fullPage: true });
    const published = page.waitForResponse(response => response.url().endsWith(`/api/engagements/${engagementId}/artifacts`) && response.request().method() === 'POST');
    await work.getByRole('button', { name: 'Publish version', exact: true }).click();
    const response = await published; expect(response.status()).toBe(201); const result = await response.json() as { artifact: ArtifactVersion; workItem: WorkItem };
    expect(result.artifact.mediaType).toBe(designPrototypeMediaType); expect(result.workItem.customerAcceptance).toBe('pending');
    await work.getByRole('button', { name: 'Read deliverable', exact: true }).last().click();
    const prototype = page.getByRole('region', { name: 'Interactive prototype: Request flow · guided alternative', exact: true }); await expect(prototype).toBeVisible();
    const mutations: string[] = []; page.on('request', request => { if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/')) mutations.push(request.method() + ' ' + new URL(request.url()).pathname); });
    await prototype.getByRole('button', { name: 'Start request', exact: true }).click(); await expect(prototype.getByRole('heading', { name: 'Request details', exact: true })).toBeFocused();
    await prototype.getByRole('button', { name: 'Review request', exact: true }).click(); await expect(prototype.getByRole('alert')).toContainText('Check the highlighted fields');
    await expect(prototype.getByRole('textbox', { name: 'Your name', exact: false })).toBeFocused();
    await page.addScriptTag({ path: axePath });
    async function checkAccessibility() {
      const violations = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (context: Element, options: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: unknown[] }> }> } }).axe;
        return (await axe.run(document.querySelector('.design-prototype')!, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations;
      });
      expect(violations).toEqual([]);
    }
    await checkAccessibility(); await page.screenshot({ path: `artifacts/screenshots/design-prototype-validation-${viewport.label}.png`, fullPage: true });
    await prototype.getByRole('textbox', { name: 'Your name', exact: false }).fill('Example Reviewer');
    await prototype.getByRole('textbox', { name: 'Email address', exact: false }).fill('reviewer@example.com');
    await prototype.getByRole('textbox', { name: 'What do you need?', exact: false }).fill('An accessible request flow with a clear review step.');
    await prototype.getByRole('button', { name: 'Review request', exact: true }).click();
    await expect(prototype.getByRole('region', { name: 'Request summary', exact: true })).toContainText('Example Reviewer');
    await prototype.getByRole('button', { name: 'Send request', exact: true }).click(); await expect(prototype.getByRole('status')).toContainText('Nothing was sent.');
    await checkAccessibility(); await page.screenshot({ path: `artifacts/screenshots/design-prototype-review-${viewport.label}.png`, fullPage: true });
    await prototype.getByRole('button', { name: 'Edit details', exact: true }).click(); await expect(prototype.getByRole('textbox', { name: 'Your name', exact: false })).toHaveValue('Example Reviewer');
    await prototype.getByRole('button', { name: 'Restart prototype', exact: true }).click(); await prototype.getByRole('button', { name: 'Start request', exact: true }).click(); await expect(prototype.getByRole('textbox', { name: 'Your name', exact: false })).toHaveValue('');
    expect(mutations).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await prototype.locator('button').evaluateAll(buttons => buttons.every(button => button.getBoundingClientRect().height >= 44))).toBe(true);
    const reread = await (await context.request.get(`/api/artifacts/${result.artifact.id}`)).json(); expect(reread.artifact).toEqual(result.artifact);
    const final = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); expect(final.workItems.find((item: WorkItem) => item.id === current.id).customerAcceptance).toBe('pending');
    expect(errors).toEqual([]);
  });
}
