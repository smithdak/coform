import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { disciplineMediaType, disciplineTemplate, type ArtifactVersion, type WorkItem } from '../packages/contracts/src/index';
import { sourceCommit } from '../apps/api/tests/fixtures/github-source';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`open the exact discipline citation and remove revoked source bytes on ${viewport.label}`, async ({ page, context }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await context.route('https://coform-browser-identity.example/authorize?*', async route => {
      const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } });
      expect(response.ok()).toBe(true); const { callback } = await response.json(); await route.fulfill({ status: 302, headers: { location: callback } });
    });
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Citation Review Studio'], ['Workspace', 'Evidence Review'], ['First client', 'Example Client'], ['First engagement', 'Traceable discipline review']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    expect((await context.request.post('/__fixture__/sources', { headers: fixtureHeaders })).ok()).toBe(true);
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string, origin = new URL(page.url()).origin;
    async function command<T>(path: string, body: unknown, status = 201) { const response = await context.request.post(path, { headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: body }); expect(response.status()).toBe(status); return response.json() as Promise<T>; }
    const imported = await command<{ source: { id: string }; artifact: ArtifactVersion }>(`/api/engagements/${engagementId}/sources/github`, { bindingId: 'github-reference', path: 'docs/requirements.md', commit: sourceCommit });
    const { workItem } = await command<{ workItem: WorkItem }>(`/api/engagements/${engagementId}/work-items`, { title: 'Review the cited issue tracking requirements', documentProfile: 'architecture@1', inputArtifactIds: [imported.artifact.id] });
    const draft = disciplineTemplate('architecture@1', workItem.title);
    for (const section of draft.sections) section.claims = [{ kind: 'observation', text: 'The exact repository reference describes the required issue tracking experience.', citations: [{ kind: 'artifact', id: imported.artifact.id, revision: imported.artifact.sourceRevision, digest: imported.artifact.digest }] }];
    const published = await command<{ artifact: ArtifactVersion }>(`/api/engagements/${engagementId}/artifacts`, { workItemId: workItem.id, expectedRevision: workItem.revision, body: JSON.stringify(draft), mediaType: disciplineMediaType });
    await page.goto(`/?engagement=${engagementId}&channel=&view=inbox#work=${workItem.id}`);
    await page.getByRole('button', { name: 'Read deliverable', exact: true }).last().click();
    const modal = page.getByRole('dialog', { name: workItem.title, exact: true });
    await modal.getByText('1 source citation', { exact: true }).first().click();
    const open = modal.getByRole('button', { name: 'Open cited source 1', exact: true }).first(); await open.focus(); await page.keyboard.press('Enter');
    const reader = modal.getByRole('region', { name: 'Cited source', exact: true });
    await expect(reader.getByRole('heading', { name: 'Imported team reference', exact: true })).toBeVisible();
    await expect(reader.locator('.discipline-citation-content')).toContainText('private project requires keyboard-accessible issue tracking');
    await expect(modal.getByRole('button', { name: 'Download deliverable', exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { sourceExecuted?: boolean }).sourceExecuted)).toBeUndefined();
    await reader.getByText('Exact citation & original source', { exact: true }).click(); await expect(reader.getByText(imported.artifact.digest, { exact: true })).toBeVisible();
    await page.addScriptTag({ path: axePath });
    const violations = await reader.evaluate(async element => (await (window as unknown as { axe: { run: (context: Element, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(element, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations);
    expect(violations).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await reader.locator('button,code').evaluateAll(elements => elements.filter(element => element.getClientRects().length).filter(element => { const rect = element.getBoundingClientRect(); return rect.left < -1 || rect.right > innerWidth + 1; }).map(element => element.tagName))).toEqual([]);
    await page.screenshot({ path: `artifacts/screenshots/discipline-citation-${viewport.label}.png`, fullPage: true });
    await reader.getByRole('button', { name: 'Back to deliverable', exact: true }).click(); await expect(modal.locator('.discipline-report')).toBeVisible();
    await modal.getByText('1 source citation', { exact: true }).first().click(); await modal.getByRole('button', { name: 'Open cited source 1', exact: true }).first().click(); await expect(reader.locator('.discipline-citation-content')).toContainText('keyboard-accessible');
    await command(`/api/sources/${imported.source.id}/revoke`, { reason: 'The exact source was withdrawn after this review.' }, 200);
    await expect(page.locator('.discipline-citation-content')).toHaveCount(0, { timeout: 15_000 });
    expect((await context.request.get(`/api/artifacts/${published.artifact.id}/citations/0/0/0?digest=${published.artifact.digest}`)).status()).toBe(403);
    expect((await context.request.get(`/api/artifacts/${imported.artifact.id}`)).status()).toBe(403);
    expect(errors).toEqual([]);
  });
}
