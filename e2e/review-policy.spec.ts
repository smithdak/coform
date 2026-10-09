import { selectSettingsSection } from './settings-navigation';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Actor, ArtifactVersion, WorkItem } from '../packages/contracts/src/index';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements';
const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`configure, assign and withdraw an agent review with explicit policy on ${viewport.label}`, async ({ page, context }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await context.route('https://coform-browser-identity.example/authorize?*', async route => { const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } }); const { callback } = await response.json(); await route.fulfill({ status: 302, headers: { location: callback } }); });
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Review Studio'], ['Workspace', 'Product Team'], ['First client', 'Example Client'], ['First engagement', 'Explicit reviewer policy']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string; const origin = new URL(page.url()).origin;
    async function command(path: string, method: string, body: unknown) { const response = await context.request.fetch(path, { method, headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: body }); return new Response(await response.text(), { status: response.status() }); }
    // Source/condition setup uses actual authorized product commands; the review UI is exercised below.
    const initial = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); const agents = initial.members.filter((member: Actor) => member.kind === 'agent'); expect(agents.length).toBeGreaterThan(0);
    const created = await command(`/api/engagements/${engagementId}/work-items`, 'POST', { title: 'Review this exact written outcome' }); expect(created.status).toBe(201); const selected = await selectAcceptedRequirement(command, (await created.json()).workItem, { condition: 'The document clearly states the selected launch outcome.' });
    const published = await command(`/api/engagements/${engagementId}/artifacts`, 'POST', { workItemId: selected.workItem.id, expectedRevision: selected.workItem.revision, body: 'The selected launch outcome is a reviewable public landing page.' }); expect(published.status).toBe(201); const candidate = await published.json() as { artifact: ArtifactVersion; workItem: WorkItem };
    await page.goto(`/?engagement=${engagementId}&channel=&view=board#work=${candidate.workItem.id}`); const detail = page.locator('.work-detail'); const assignments = detail.locator('.work-review-assignments');
    await expect(assignments).toContainText('Independent agent or human');
    await assignments.getByRole('combobox', { name: 'Assign reviewer', exact: true }).selectOption(agents[0].id);
    const submit = assignments.getByRole('button', { name: 'Assign review', exact: true }); await expect(submit).toBeDisabled();
    const acknowledge = assignments.getByRole('checkbox', { name: 'Assign this reviewer to this exact candidate, task revision and review authority.', exact: true }); await acknowledge.focus(); await page.keyboard.press('Space');
    await page.addScriptTag({ path: axePath });
    async function check(selector: string) { expect(await page.locator(selector).evaluate(async element => (await (window as unknown as { axe: { run: (element: Element, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(element, { runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21aa','wcag22aa'] } })).violations)).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); expect(await page.locator(selector).locator('input,select,button').evaluateAll(elements => elements.filter(element => element.getClientRects().length).filter(element => { const r = element.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth + 1; }).map(element => element.tagName))).toEqual([]); }
    await check('.work-review-assignments'); await page.screenshot({ path: `artifacts/screenshots/review-assignment-${viewport.label}.png`, fullPage: true });
    const assignedResponse = page.waitForResponse(response => response.url().endsWith(`/api/work-items/${candidate.workItem.id}/reviews`) && response.request().method() === 'POST'); await expect(submit).toBeEnabled(); await submit.focus(); await page.keyboard.press('Enter'); const assigned = await assignedResponse; expect(assigned.status()).toBe(201); const assignment = await assigned.json(); expect(assignment.work.status).toBe('proposed'); expect(assignment.assignment.decision).toBe('review-and-decide');
    await assignments.getByRole('link', { name: 'Open review task', exact: true }).click(); await expect(detail.getByRole('heading', { name: `Review: ${candidate.workItem.title}`, exact: true })).toBeVisible(); await expect(detail.getByText('Start the assigned review when ready', { exact: true })).toBeVisible();
    const snapshot = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); expect(snapshot.runs.filter((run: { workItemId: string }) => run.workItemId === assignment.work.id)).toHaveLength(0);
    await page.goto(`/?engagement=${engagementId}&channel=&view=board#work=${candidate.workItem.id}`); await assignments.getByRole('button', { name: 'Withdraw review', exact: true }).click(); await expect(assignments).toContainText('Withdrawn');
    await detail.getByRole('button', { name: 'Close work details', exact: true }).click();
    await page.getByRole('button', { name: 'Open settings', exact: true }).click(); await selectSettingsSection(page, 'Review policy');
    const policy = page.locator('.review-policy-settings'); await policy.getByRole('combobox', { name: 'Reviewer requirement', exact: true }).selectOption('none'); await policy.getByRole('checkbox', { name: 'Apply this policy to new tasks. Existing decisions keep their original policy.', exact: true }).check(); await check('.review-policy-settings'); await page.screenshot({ path: `artifacts/screenshots/review-policy-${viewport.label}.png`, fullPage: true });
    await policy.getByRole('button', { name: 'Save review policy', exact: true }).click(); await expect(policy).toContainText('Review policy saved');
    await page.getByRole('dialog').getByRole('button', { name: 'Close dialog', exact: true }).click();
    await page.goto(`/?engagement=${engagementId}&channel=&view=board#work=${candidate.workItem.id}`);
    await expect(assignments).toContainText('Independent agent or human'); await assignments.getByRole('button', { name: 'Use current engagement policy: No additional review', exact: true }).click(); await expect(assignments.getByText('No additional review', { exact: true })).toBeVisible();
    await detail.getByRole('button', { name: 'Review & decide', exact: true }).click(); await detail.getByRole('textbox', { name: 'Reason', exact: true }).fill('Synthetic UI fixture owner accepts the exact outcome under its explicitly selected policy.'); await detail.getByRole('checkbox', { name: 'I accept this exact deliverable against all selected business conditions.', exact: true }).check();
    await detail.getByRole('button', { name: 'Record decision', exact: true }).click(); await expect(detail.getByText('Customer acceptance is recorded', { exact: true })).toBeVisible();
    const final = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); expect(final.evidence.filter((item: { workItemId: string }) => item.workItemId === candidate.workItem.id)).toHaveLength(0); expect(final.decisions.find((item: { workItemId: string }) => item.workItemId === candidate.workItem.id).reviewPolicy.mode).toBe('none'); expect(errors).toEqual([]);
  });
}
