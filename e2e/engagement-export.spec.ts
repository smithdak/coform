import { selectSettingsSection } from './settings-navigation';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { EngagementExportSchema, type ArtifactVersion, type MessageRevision, type WorkItem } from '../packages/contracts/src/index';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements';
const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`download exact readable shared history and recover a failed export on ${viewport.label}`, async ({ page, context }, info) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    await context.route('https://coform-browser-identity.example/authorize?*', async route => { const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } }); expect(response.ok()).toBe(true); await route.fulfill({ status: 302, headers: { location: (await response.json()).callback } }); });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Portability Studio'], ['Workspace', 'Delivery Team'], ['First client', 'Example Client'], ['First engagement', 'Readable engagement history']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string; const origin = new URL(page.url()).origin;
    const command = async (path: string, method: string, body: unknown) => { const response = await context.request.fetch(path, { method, headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: body }); return new Response(await response.text(), { status: response.status() }); };
    async function saved<T>(result: Promise<Response>, status = 201): Promise<T> { const response = await result; const value = await response.json(); expect(response.status, JSON.stringify(value)).toBe(status); return value as T; }
    const snapshot = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); const channel = snapshot.channels.find((room: { name: string }) => room.name === 'general');
    const { message } = await saved<{ message: MessageRevision }>(command(`/api/channels/${channel.id}/messages`, 'POST', { body: 'Original shared planning statement.' }));
    await saved(command(`/api/messages/${message.id}`, 'PUT', { expectedRevision: 1, body: 'Revised shared planning statement.' }), 200);
    const { workItem } = await saved<{ workItem: WorkItem }>(command(`/api/engagements/${engagementId}/work-items`, 'POST', { title: 'Portable reviewed proposal' }));
    const selected = await selectAcceptedRequirement(command, workItem);
    const published = await saved<{ artifact: ArtifactVersion; workItem: WorkItem }>(command(`/api/engagements/${engagementId}/artifacts`, 'POST', { workItemId: workItem.id, expectedRevision: selected.workItem.revision, body: 'A readable versioned proposal retained for review.' }));
    await saved(command(`/api/work-items/${workItem.id}/decisions`, 'POST', { expectedRevision: published.workItem.revision, artifactVersionId: published.artifact.id, evidenceIds: [], outcome: 'rejected', reason: 'Keep this review history for the next revision.' }));
    await page.getByRole('button', { name: 'Open settings', exact: true }).click(); await selectSettingsSection(page, 'Data export');
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true }); await expect(dialog.getByRole('heading', { name: 'Download shared engagement records' })).toBeVisible();
    await page.route(`**/api/engagements/${engagementId}/export`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'EXPORT_CHANGED', message: 'Shared records or access changed while preparing the export. Retry to download a current copy.' } }) }), { times: 1 });
    await dialog.getByRole('button', { name: 'Download engagement JSON' }).click(); await expect(dialog.getByRole('alert')).toContainText('Retry to download a current copy.');
    await page.addScriptTag({ path: axePath });
    const accessible = async () => { const violations = await page.evaluate(async () => (await (window as unknown as { axe: { run: (selector: string, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run('.workspace-settings', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations); expect(violations).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true); };
    await accessible(); await page.screenshot({ path: `artifacts/screenshots/engagement-export-retry-${viewport.label}.png`, fullPage: true });
    const downloadPromise = page.waitForEvent('download'); await dialog.getByRole('button', { name: 'Download engagement JSON' }).click(); const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('coform-engagement.json'); const destination = info.outputPath('readable-engagement.json'); await download.saveAs(destination);
    const raw = await readFile(destination, 'utf8'); const exported = EngagementExportSchema.parse(JSON.parse(raw)); const { digest, ...payload } = exported; expect(createHash('sha256').update(JSON.stringify(payload)).digest('hex')).toBe(digest);
    expect(exported.scope.engagementId).toBe(engagementId); expect(exported.records.filter(record => record.kind === 'message-revision').map(record => record.value.body)).toEqual(['Original shared planning statement.', 'Revised shared planning statement.']);
    expect(exported.records.find(record => record.kind === 'artifact' && record.value.id === published.artifact.id)?.value).toMatchObject({ body: published.artifact.body, digest: published.artifact.digest });
    expect(exported.records.find(record => record.kind === 'decision')?.value).toMatchObject({ artifactDigest: published.artifact.digest, outcome: 'rejected' });
    expect(raw).not.toMatch(/bodyRef|accessToken|sessionToken|providerCredentials|memberIds/);
    await expect(dialog.getByRole('status').filter({ hasText: 'Download prepared' })).toContainText(`${exported.records.length} readable shared records`); await expect(dialog.getByRole('alert')).toHaveCount(0); await accessible();
    await page.screenshot({ path: `artifacts/screenshots/engagement-export-success-${viewport.label}.png`, fullPage: true });
    const state = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json(); expect(state.providerInvocations).toBe(0); expect(errors).toEqual([]);
  });
}
