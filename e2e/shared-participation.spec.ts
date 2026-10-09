import { selectSettingsSection } from './settings-navigation';
import { test, expect } from '@playwright/test';
import { openWorkspaceChannel } from './workspace-navigation';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`an opted-in agent gives one bounded shared response and a human cancels waiting work on ${viewport.label}`, async ({ page, context }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await context.route('https://coform-browser-identity.example/authorize?*', async route => {
      const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } });
      expect(response.ok()).toBe(true); const { callback } = await response.json() as { callback: string }; await route.fulfill({ status: 302, headers: { location: callback } });
    });
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    await page.getByRole('textbox', { name: 'Organization', exact: true }).fill('Private Studio');
    await page.getByRole('textbox', { name: 'Workspace', exact: true }).fill('Delivery Team');
    await page.getByRole('textbox', { name: 'First client', exact: true }).fill('Representative Client');
    await page.getByRole('textbox', { name: 'First engagement', exact: true }).fill('Shared specialist review');
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    await page.getByRole('button', { name: 'Open settings', exact: true }).click(); await selectSettingsSection(page, 'Agency team');
    await page.getByRole('textbox', { name: 'Agent name', exact: true }).fill('Design Specialist');
    await page.getByRole('textbox', { name: 'Responsibility', exact: true }).fill('Review accessibility and interaction tradeoffs');
    await page.getByRole('group', { name: 'Agent channels', exact: true }).getByRole('checkbox', { name: '#general', exact: true }).check();
    await page.getByRole('button', { name: 'Create agent', exact: true }).click();
    await expect(page.getByText('Design Specialist is ready to receive tasks in this engagement.')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json();
    const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string;
    const engagement = await (await context.request.get(`/api/engagements/${engagementId}`)).json();
    const channelId = engagement.channels.find((channel: { name: string }) => channel.name === 'general').id as string;
    await selectSettingsSection(page, 'Channel participation');
    await page.getByRole('combobox', { name: 'Channel', exact: true }).selectOption(channelId);
    const policy = page.getByRole('form', { name: 'Shared replies from Design Specialist', exact: true });
    await expect(policy.getByRole('checkbox', { name: 'Allow automatic shared replies' })).not.toBeChecked();
    await policy.getByRole('checkbox', { name: 'Allow automatic shared replies' }).check(); await policy.getByRole('button', { name: 'Save shared replies' }).click();
    await expect.poll(async () => (await (await context.request.get(`/api/channels/${channelId}/participation`)).json()).policies[0]?.enabled).toBe(true);
    await page.screenshot({ path: `artifacts/screenshots/shared-participation-policy-${viewport.label}.png`, fullPage: true });
    await page.keyboard.press('Escape'); await openWorkspaceChannel(page, 'general');
    async function mention() {
      await page.getByRole('button', { name: 'Mention a person or agent', exact: true }).last().click();
      await page.getByRole('menuitem', { name: /Design Specialist/ }).click();
      await page.getByRole('textbox', { name: 'Message general', exact: true }).press('End');
      await page.getByRole('textbox', { name: 'Message general', exact: true }).pressSequentially(' Please compare navigation approaches.');
      const saved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/channels/${channelId}/messages` && response.request().method() === 'POST');
      await page.getByRole('button', { name: 'Send message', exact: true }).last().click();
      const response = await saved; expect(response.status()).toBe(201); return (await response.json()).message as { id: string };
    }
    await mention(); await page.getByRole('button', { name: '1 reply', exact: true }).click();
    await expect(page.locator('.thread-message')).toContainText('compare discoverability, keyboard navigation, and narrow-screen behavior');
    await expect(page.locator('.thread-message')).toContainText('Design Specialist');
    const snapshot = await (await context.request.get(`/api/channels/${channelId}/participation`)).json();
    expect(snapshot.jobs).toHaveLength(1); expect(snapshot.jobs[0].status).toBe('replied');
    const state = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json(); expect(state.providerInvocations).toBe(1);
    await page.screenshot({ path: `artifacts/screenshots/shared-participation-reply-${viewport.label}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Close thread', exact: true }).click();
    const secondSource = await mention();
    const cancel = page.getByRole('button', { name: 'Cancel response from Design Specialist', exact: true });
    await expect(cancel).toBeVisible();
    const cancelled = page.waitForResponse(response => /\/api\/participation\/[^/]+\/cancel$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST');
    await cancel.click();
    const cancelResponse = await cancelled; expect(cancelResponse.status()).toBe(200);
    expect((await cancelResponse.json()).job).toMatchObject({ status: 'cancelled', source: { messageId: secondSource.id } });
    await expect(page.getByRole('complementary', { name: 'Shared agent replies' })).toContainText('Cancelled');
    const after = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json(); expect(after.providerInvocations).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}
