import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { ArtifactVersion, WorkItem } from '../packages/contracts/src/index';
import { disciplineMediaType, documentProfiles } from '../packages/contracts/src/disciplines';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements';
const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
async function identity(context: BrowserContext, profile: 'owner' | 'member') { await context.route('https://coform-browser-identity.example/authorize?*', async route => { const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile } }); expect(response.ok()).toBe(true); const { callback } = await response.json(); await route.fulfill({ status: 302, headers: { location: callback } }); }); }
async function accessible(page: Page, selector: string) { await page.addScriptTag({ path: axePath }); const violations = await page.evaluate(async selector => (await (window as unknown as { axe: { run: (context: string, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(selector, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations, selector); expect(violations).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const clipped = await page.locator(selector).locator('input,select,textarea,button').evaluateAll(elements => elements.filter(element => element.getClientRects().length).filter(element => { const bounds = element.getBoundingClientRect(); return bounds.left < -1 || bounds.right > innerWidth + 1; }).map(element => element.outerHTML.slice(0, 160))); expect(clipped).toEqual([]); }
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`create, publish and independently review a discipline deliverable on ${viewport.label}`, async ({ page, context, browser, baseURL }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' }); await identity(context, 'owner');
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Discipline Studio'], ['Workspace', 'Delivery Team'], ['First client', 'Example Client'], ['First engagement', 'Independent architecture review']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string; const origin = new URL(page.url()).origin;
    async function command(path: string, method: string, body: unknown) { const response = await context.request.fetch(path, { method, headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: body }); return new Response(await response.text(), { status: response.status() }); }
    const data = await (await context.request.get(`/api/engagements/${engagementId}`)).json();
    const invitationResponse = await command(`/api/engagements/${engagementId}/invitations`, 'POST', { email: 'member@example.com', role: 'member', channelIds: data.channels.map((channel: { id: string }) => channel.id) }); expect(invitationResponse.status).toBe(201); const invitation = await invitationResponse.json();
    const other = await browser.newContext({ baseURL: baseURL!, viewport, reducedMotion: 'reduce' });
    try {
      await identity(other, 'member'); const reviewPage = await other.newPage(); reviewPage.on('pageerror', error => errors.push(error.message));
      await reviewPage.goto(invitation.url); await reviewPage.getByRole('button', { name: 'Continue with Test team account' }).click(); await expect(reviewPage.locator('#workspace-heading')).toBeVisible();
      await page.goto(`/?engagement=${engagementId}&channel=&view=board`); await page.getByRole('button', { name: 'Add task', exact: true }).first().click();
      const creation = page.getByRole('dialog', { name: 'New task' }); await creation.getByRole('textbox', { name: 'Task title', exact: true }).fill('Architecture proposal for review'); await creation.getByRole('textbox', { name: 'Objective', exact: true }).fill('Compare credible alternatives with explicit constraints, interfaces and recovery.'); await creation.getByRole('combobox', { name: 'Deliverable profile', exact: true }).selectOption('architecture@1');
      await accessible(page, '.modal');
      const createdResponse = page.waitForResponse(response => response.url().endsWith(`/api/engagements/${engagementId}/work-items`) && response.request().method() === 'POST'); await creation.getByRole('button', { name: 'Create task', exact: true }).click(); const created = await createdResponse; expect(created.status()).toBe(201); const current = (await created.json() as { workItem: WorkItem }).workItem; expect(current.documentProfile).toBe('architecture@1');
      const selected = await selectAcceptedRequirement(command, current, { title: 'Reviewable architecture decision', condition: 'Compare alternatives and explicitly describe interface ownership, verification and recovery risks.' });
      await page.goto(`/?engagement=${engagementId}&channel=&view=inbox#work=${current.id}`);
      const work = page.locator('.work-detail'); await expect(work.getByRole('heading', { name: current.title, exact: true })).toBeVisible();
      await work.locator('.detail-section').filter({ has: page.getByRole('heading', { name: 'Deliverable', exact: true }) }).getByRole('button', { name: 'Add', exact: true }).click();
      const editor = work.locator('.discipline-editor'); await expect(work.getByRole('button', { name: 'Publish version', exact: true })).toBeDisabled();
      await editor.getByRole('textbox', { name: 'Deliverable title', exact: true }).fill('Architecture proposal with explicit unknowns');
      const statements = [ 'Confirm the deployment trust boundary with the application owner before implementation.', 'Compare a shared service with a separate module; record operational costs and interface ownership.', 'Propose a versioned request contract with explicit validation, ownership and failure responses.', 'Propose a staged migration with independent checks and a rehearsed restore before releasing changes.' ];
      for (const [index, section] of documentProfiles['architecture@1'].sections.entries()) await editor.getByRole('textbox', { name: `${section.title} · claim 1`, exact: true }).fill(statements[index]!);
      await editor.getByRole('combobox', { name: 'Claim 1 classification', exact: true }).nth(0).selectOption('observation'); await expect(work.getByRole('button', { name: 'Publish version', exact: true })).toBeDisabled();
      await editor.getByRole('combobox', { name: 'Claim 1 classification', exact: true }).nth(0).selectOption('unknown');
      for (let index = 1; index < 4; index++) await editor.getByRole('combobox', { name: 'Claim 1 classification', exact: true }).nth(index).selectOption('proposal');
      await accessible(page, '.discipline-editor'); await page.screenshot({ path: `artifacts/screenshots/discipline-authoring-${viewport.label}.png`, fullPage: true });
      const published = page.waitForResponse(response => response.url().endsWith(`/api/engagements/${engagementId}/artifacts`) && response.request().method() === 'POST'); await work.getByRole('button', { name: 'Publish version', exact: true }).click(); const response = await published; expect(response.status()).toBe(201); const result = await response.json() as { artifact: ArtifactVersion; workItem: WorkItem }; expect(result.artifact.mediaType).toBe(disciplineMediaType); expect(result.workItem.customerAcceptance).toBe('pending');
      await work.getByRole('button', { name: 'Read deliverable', exact: true }).last().click(); await expect(page.locator('.discipline-report')).toContainText('Evidence missing'); await accessible(page, '.discipline-report'); await page.screenshot({ path: `artifacts/screenshots/discipline-preview-${viewport.label}.png`, fullPage: true });
      await reviewPage.goto(`/?engagement=${engagementId}&channel=&view=inbox#work=${current.id}`); const reviewWork = reviewPage.locator('.work-detail');
      await reviewWork.locator('.detail-section').filter({ has: reviewPage.getByRole('heading', { name: 'Independent evidence', exact: true }) }).getByRole('button', { name: 'Record', exact: true }).click();
      await reviewWork.getByRole('combobox', { name: 'Business condition to review', exact: true }).selectOption(selected.version.id);
      await reviewWork.getByRole('combobox', { name: 'Review result', exact: true }).selectOption('passed');
      for (const check of documentProfiles['architecture@1'].checks) { await reviewWork.getByRole('combobox', { name: check.label, exact: true }).selectOption('passed'); await reviewWork.getByRole('textbox', { name: `Review notes: ${check.label}`, exact: true }).fill('Independent fixture reviewer inspected this exact proposal; its assumptions and remaining verification are explicit.'); }
      await reviewWork.getByRole('textbox', { name: 'Environment / source', exact: true }).fill('human:browser-displayed-candidate'); await reviewWork.getByRole('textbox', { name: 'What did you verify?', exact: true }).fill('The exact proposal describes alternatives, contracts, and a reviewable migration and recovery approach.');
      await accessible(reviewPage, '.discipline-review'); await reviewPage.screenshot({ path: `artifacts/screenshots/discipline-review-${viewport.label}.png`, fullPage: true });
      const evidenceResponse = reviewPage.waitForResponse(response => response.url().endsWith(`/api/work-items/${current.id}/evidence`) && response.request().method() === 'POST'); await reviewWork.getByRole('button', { name: 'Record evidence', exact: true }).click(); const recorded = await evidenceResponse; expect(recorded.status()).toBe(201); expect((await recorded.json()).evidence.disciplineReview.checks).toHaveLength(4);
      const final = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); expect(final.workItems.find((item: WorkItem) => item.id === current.id).customerAcceptance).toBe('pending'); expect(final.decisions).toHaveLength(0); expect(errors).toEqual([]);
    } finally { await other.close(); }
  });
}
