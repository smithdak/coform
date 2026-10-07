import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
async function identity(context: BrowserContext, profile: 'owner' | 'member') {
  await context.route('https://coform-browser-identity.example/authorize?*', async route => {
    const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile } }); expect(response.ok()).toBe(true);
    const { callback } = await response.json() as { callback: string }; await route.fulfill({ status: 302, headers: { location: callback } });
  });
}
async function accessible(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () => (await (window as unknown as { axe: { run: (context: string, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run('.client-review-workspace', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations);
  expect(violations).toEqual([]);
}
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`guest reads only shared client updates and loses live access after removal on ${viewport.label}`, async ({ page, context, browser, baseURL }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await identity(context, 'owner'); await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Independent Studio'], ['Workspace', 'Release Team'], ['First client', 'Representative Client'], ['First engagement', 'Client review engagement']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const owner = await (await context.request.get('/api/session')).json(); const engagementId = owner.workspaces[0].clientSpaces[0].engagementId as string; const origin = new URL(baseURL!).origin;
    async function command(path: string, method: string, body: unknown, status = 201) { const response = await context.request.fetch(path, { method, headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: body }); expect(response.status(), await response.text()).toBe(status); return response.json(); }
    const internal = (await (await context.request.get(`/api/engagements/${engagementId}`)).json()).channels[0];
    await command(`/api/engagements/${engagementId}/agents`, 'POST', { name: 'Private strategy specialist', role: 'Internal strategy', channelIds: [internal.id] });
    await command(`/api/channels/${internal.id}/messages`, 'POST', { body: 'Internal strategy is never shared with this guest.' });
    const { channel } = await command(`/api/engagements/${engagementId}/channels`, 'POST', { name: 'Client updates', description: 'Reviewed updates shared with the client.', visibility: 'client', memberIds: [] });
    const { message } = await command(`/api/channels/${channel.id}/messages`, 'POST', { body: 'The first design review is ready for our conversation.' });
    await command(`/api/channels/${channel.id}/messages`, 'POST', { body: 'We will walk through the alternatives together.', threadId: message.id });
    const invitation = await command(`/api/engagements/${engagementId}/invitations`, 'POST', { email: 'member@example.com', role: 'guest', channelIds: [channel.id] });
    const guest = await browser.newContext({ baseURL: baseURL!, viewport, reducedMotion: 'reduce' });
    try {
      await identity(guest, 'member'); const guestPage = await guest.newPage(); const requests: string[] = []; const errors: string[] = [];
      guestPage.on('request', request => { const url = new URL(request.url()); if (url.pathname.startsWith('/api/')) requests.push(url.pathname); }); guestPage.on('pageerror', error => errors.push(error.message));
      await guestPage.goto(invitation.url); await guestPage.getByRole('button', { name: 'Continue with Test team account' }).click();
      await expect(guestPage.getByRole('heading', { name: '#Client updates', exact: true })).toBeVisible(); await expect(guestPage.getByText('The first design review is ready for our conversation.', { exact: true })).toBeVisible();
      expect(requests.some(path => /harness|engineering|delivery|sources|work-items/u.test(path))).toBe(false);
      await expect(guestPage.getByRole('button', { name: 'Open settings', exact: true })).toHaveCount(0); await expect(guestPage.locator('textarea')).toHaveCount(0); await expect(guestPage.getByText('Private strategy specialist', { exact: true })).toHaveCount(0);
      await guestPage.locator('summary').focus(); await guestPage.keyboard.press('Enter'); await expect(guestPage.getByText('We will walk through the alternatives together.', { exact: true })).toBeVisible();
      const permission = (await (await guest.request.get('/api/session')).json()).memberships[0];
      const snapshot = await (await guest.request.get(`/api/engagements/${engagementId}`)).json(); expect(snapshot.channels.map((room: { id: string }) => room.id)).toEqual([channel.id]); expect(snapshot.members.map((actor: { kind: string }) => actor.kind)).toEqual(['human', 'human']); expect(snapshot.events).toEqual([]); expect(snapshot.workItems).toEqual([]);
      expect((await guest.request.get(`/api/channels/${internal.id}/messages`)).status()).toBe(403);
      await guestPage.goto(`/?engagement=${engagementId}&channel=${internal.id}&view=work`); await expect(guestPage.getByRole('heading', { name: '#Client updates', exact: true })).toBeVisible();
      await expect(guestPage.getByText('Live updates', { exact: true })).toBeVisible();
      await command(`/api/channels/${channel.id}/messages`, 'POST', { body: 'A new shared update has arrived.' }); await expect(guestPage.getByText('A new shared update has arrived.', { exact: true })).toBeVisible();
      await accessible(guestPage); await guestPage.screenshot({ path: `artifacts/screenshots/client-review-${viewport.label}.png`, fullPage: true });
      await command(`/api/memberships/${permission.id}`, 'DELETE', { expectedRevision: permission.revision }, 200);
      await expect(guestPage.getByText('Client access could not be confirmed.', { exact: false })).toBeVisible(); await expect(guestPage.getByText('A new shared update has arrived.', { exact: true })).toHaveCount(0); await expect(guestPage.getByText('The first design review is ready for our conversation.', { exact: true })).toHaveCount(0);
      expect((await guest.request.get(`/api/channels/${channel.id}/messages`)).status()).toBe(403);
      await accessible(guestPage); await guestPage.screenshot({ path: `artifacts/screenshots/client-review-revoked-${viewport.label}.png`, fullPage: true });
      await guestPage.getByRole('button', { name: 'Refresh my access', exact: true }).click(); await expect(guestPage.getByText('You do not yet have access to a client space.', { exact: false })).toBeVisible(); expect(errors).toEqual([]);
    } finally { await guest.close(); }
  });
}
