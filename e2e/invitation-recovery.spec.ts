import { selectSettingsSection } from './settings-navigation';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
async function identity(context: BrowserContext, profile: 'owner' | 'member') {
  await context.route('https://coform-browser-identity.example/authorize?*', async route => {
    const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile } }); expect(response.ok()).toBe(true);
    await route.fulfill({ status: 302, headers: { location: (await response.json()).callback } });
  });
}
async function settings(page: Page) {
  await page.getByRole('button', { name: 'Open settings', exact: true }).click(); await selectSettingsSection(page, 'People & access');
  await expect(page.getByRole('heading', { name: 'Invite a teammate or client', exact: true })).toBeVisible();
}
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`invitation response loss preserves one original link and revoked administrator cannot recover it on ${viewport.label}`, async ({ page, context, browser, baseURL }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    const initial = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json(); expect(initial.database).toBe(process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'] ? 'postgres' : 'pglite');
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' }); await identity(context, 'owner'); await page.goto('/');
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Invitation Studio'], ['Workspace', 'Private Team'], ['First client', 'Example Client'], ['First engagement', 'Recoverable onboarding']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(), engagementId = session.workspaces[0].clientSpaces[0].engagementId as string, origin = new URL(page.url()).origin;
    const snapshot = await (await context.request.get(`/api/engagements/${engagementId}`)).json(), channelId = snapshot.channels.find((channel: { name: string }) => channel.name === 'general').id as string;
    const path = `/api/engagements/${engagementId}/invitations`;
    const sent: Array<{ key: string; body: { email: string; role: string; channelIds: string[] }; receipt: { id: string; url: string; expiresAt: string } }> = []; let loseResponse = true;
    await page.route(`**${path}`, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch(); expect(response.status()).toBe(201);
      sent.push({ key: route.request().headers()['idempotency-key']!, body: route.request().postDataJSON(), receipt: await response.json() });
      if (loseResponse) { loseResponse = false; await route.abort('failed'); } else await route.fulfill({ response });
    });
    await settings(page);
    const section = page.getByRole('region', { name: 'Invite a teammate or client', exact: true });
    await section.getByRole('textbox', { name: 'Email address', exact: true }).fill('stranger@example.com'); await section.getByRole('checkbox', { name: '#general', exact: true }).check();
    await section.getByRole('button', { name: 'Create invitation', exact: true }).click(); await expect(section.getByRole('button', { name: 'Retry same invitation', exact: true })).toBeVisible();
    let durable = await (await context.request.get(path)).json(); expect(durable.invitations).toHaveLength(1); expect(durable.invitations[0].id).toBe(sent[0]!.receipt.id);
    await page.keyboard.press('Escape'); await settings(page);
    await expect(section.getByRole('textbox', { name: 'Email address', exact: true })).toHaveValue('stranger@example.com'); await expect(section.getByRole('textbox', { name: 'Email address', exact: true })).toBeDisabled();
    await page.addScriptTag({ path: axePath });
    async function accessible() {
      expect(await page.evaluate(async () => (await (window as unknown as { axe: { run: (context: string, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run('.team-invitations', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await section.locator('input,select,button').evaluateAll(elements => elements.filter(element => element.getClientRects().length).filter(element => { const bounds = element.getBoundingClientRect(); return bounds.left < -1 || bounds.right > innerWidth + 1; }).length)).toBe(0);
    }
    await accessible(); await section.getByText('The invitation result is unconfirmed.', { exact: false }).scrollIntoViewIfNeeded(); await page.screenshot({ path: `artifacts/screenshots/invitation-unconfirmed-${viewport.label}.png`, fullPage: true });
    await section.getByRole('button', { name: 'Retry same invitation', exact: true }).click();
    await expect(section.getByRole('textbox', { name: 'Invitation link', exact: true })).toHaveValue(sent[0]!.receipt.url); await expect(section.getByRole('textbox', { name: 'Invitation link', exact: true })).toBeFocused(); expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]);
    durable = await (await context.request.get(path)).json(); expect(durable.invitations).toHaveLength(1); expect(Date.parse(durable.invitations[0].expires_at)).toBe(Date.parse(sent[0]!.receipt.expiresAt));
    await accessible(); await page.screenshot({ path: `artifacts/screenshots/invitation-recovered-${viewport.label}.png`, fullPage: true });
    const adminInviteResponse = await context.request.post(path, { headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: { email: 'member@example.com', role: 'admin', channelIds: [channelId] } }); expect(adminInviteResponse.status()).toBe(201);
    const administrator = await browser.newContext({ baseURL: baseURL!, viewport, reducedMotion: 'reduce' });
    try {
      await identity(administrator, 'member'); const adminPage = await administrator.newPage(); await adminPage.goto((await adminInviteResponse.json()).url); await adminPage.getByRole('button', { name: 'Continue with Test team account' }).click(); await expect(adminPage.locator('#workspace-heading')).toBeVisible();
      await section.getByRole('button', { name: 'Create another invitation', exact: true }).click(); await section.getByRole('textbox', { name: 'Email address', exact: true }).fill('pending@example.com'); await section.getByRole('checkbox', { name: '#general', exact: true }).check(); loseResponse = true;
      await section.getByRole('button', { name: 'Create invitation', exact: true }).click(); await expect(section.getByRole('button', { name: 'Retry same invitation', exact: true })).toBeVisible(); expect(sent).toHaveLength(3);
      const listing = await (await administrator.request.get(path)).json(); const owner = listing.memberships.find((member: { actorId: string }) => member.actorId === session.actor.id);
      const revoked = await administrator.request.delete(`/api/memberships/${owner.id}`, { headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: { expectedRevision: owner.revision } }); expect(revoked.ok()).toBe(true);
      const replay = await context.request.post(path, { headers: { Origin: origin, 'Idempotency-Key': sent[2]!.key }, data: sent[2]!.body }); expect(replay.status()).toBe(403); const denied = await replay.text(); expect(denied).not.toContain(sent[2]!.receipt.url); expect(denied).not.toContain('"url"');
      await expect(page.getByRole('textbox', { name: 'Invitation link', exact: true })).toHaveCount(0); await expect(page.getByRole('textbox', { name: 'Email address', exact: true })).toHaveCount(0);
      const retained = await (await administrator.request.get(path)).json(); expect(retained.invitations.filter((invite: { email: string }) => invite.email === 'pending@example.com')).toHaveLength(1);
    } finally { await administrator.close(); }
    expect(errors).toEqual([]);
  });
}
