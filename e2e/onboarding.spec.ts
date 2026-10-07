import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { openWorkspaceChannel } from './workspace-navigation';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
async function identity(context: BrowserContext, profile: 'owner' | 'member' | 'stranger') {
  await context.route('https://coform-browser-identity.example/authorize?*', async route => {
    const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile } });
    expect(response.ok()).toBe(true);
    const { callback } = await response.json() as { callback: string };
    await route.fulfill({ status: 302, headers: { location: callback } });
  });
}
async function fits(page: Page) { expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); }
async function settings(page: Page) {
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await page.getByRole('button', { name: 'People & access', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Invite a teammate or client' })).toBeVisible();
}

for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`fresh owner invites a teammate, collaborates, and removes access on ${viewport.label}`, async ({ page, context, browser, baseURL }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    const before = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json();
    expect(before.database).toBe(process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'] ? 'postgres' : 'pglite');
    expect(before).toMatchObject({ actors: 0, engagements: 0, identities: 0, exchanges: 0 });
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await identity(context, 'owner'); await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Welcome to Coform' })).toBeVisible();
    await expect(page.getByLabel('Workspace access token')).toHaveCount(0);
    await fits(page); await page.screenshot({ path: `artifacts/screenshots/onboarding-sign-in-${viewport.label}.png`, fullPage: true });
    const signIn = page.getByRole('button', { name: 'Continue with Test team account' });
    expect((await signIn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await signIn.focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Make room for your team' })).toBeVisible();
    for (const [label, value] of [['Organization', 'Independent Studio'], ['Workspace', 'Release Team'], ['First client', 'Representative Client'], ['First engagement', 'Real engagement setup']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    if (viewport.label === 'mobile') for (const input of await page.getByRole('textbox').all()) expect(await input.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    await fits(page); await page.screenshot({ path: `artifacts/screenshots/onboarding-owner-setup-${viewport.label}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();
    await expect(page.locator('.breadcrumb-client')).toHaveText('Release Team');
    const session = await (await context.request.get('/api/session')).json();
    expect(session.memberships).toHaveLength(1); expect(session.memberships[0].role).toBe('admin');
    const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string;
    await page.getByRole('button', { name: 'Open settings', exact: true }).click();
    await page.getByRole('button', { name: 'Agents & execution', exact: true }).click();
    await page.getByRole('textbox', { name: 'Agent name', exact: true }).fill('Application Engineer');
    await page.getByRole('textbox', { name: 'Responsibility', exact: true }).fill('Implement and explain reviewed application changes');
    await page.getByRole('group', { name: 'Agent channels', exact: true }).getByRole('checkbox', { name: '#engineering', exact: true }).check();
    await page.getByRole('button', { name: 'Create agent', exact: true }).click();
    await expect(page.getByText('Application Engineer is ready to receive tasks in this engagement.', { exact: true })).toBeVisible();
    await expect(page.getByText('No coding provider is configured for this engagement.', { exact: true })).toBeVisible();
    await fits(page); await page.screenshot({ path: `artifacts/screenshots/onboarding-agent-setup-${viewport.label}.png`, fullPage: true });
    const configured = await (await context.request.get(`/api/engagements/${engagementId}/agent-configuration`)).json();
    expect(configured.agents).toHaveLength(1); expect(configured.agents[0].actor.name).toBe('Application Engineer');
    expect(configured.agents[0].membership.channelIds).toHaveLength(1);
    const dialog = page.getByRole('dialog'); await expect(dialog).toHaveAccessibleName('Settings');
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.keyboard.press('Escape');
    await settings(page);
    await page.getByRole('textbox', { name: 'Email address', exact: true }).fill('member@example.com');
    await page.getByRole('combobox', { name: 'Access', exact: true }).selectOption('member');
    await page.getByRole('checkbox', { name: '#general', exact: true }).check();
    await page.getByRole('button', { name: 'Create invitation', exact: true }).click();
    const link = page.getByRole('textbox', { name: 'Invitation link', exact: true }); await expect(link).toBeVisible();
    const invitation = await link.inputValue();
    await fits(page); await page.screenshot({ path: `artifacts/screenshots/onboarding-invitation-${viewport.label}.png`, fullPage: true });

    const member = await browser.newContext({ baseURL: baseURL!, viewport, reducedMotion: 'reduce' });
    try {
      await identity(member, 'member'); const memberPage = await member.newPage(); memberPage.on('pageerror', error => errors.push(error.message));
      await memberPage.goto(invitation); await expect(memberPage.getByRole('heading', { name: 'Join your team' })).toBeVisible();
      await memberPage.getByRole('button', { name: 'Continue with Test team account' }).click();
      await expect(memberPage.locator('#workspace-heading')).toBeVisible();
      const memberSession = await (await member.request.get('/api/session')).json();
      expect(memberSession.memberships).toHaveLength(1); expect(memberSession.memberships[0].role).toBe('member'); expect(memberSession.memberships[0].channelIds).toHaveLength(1);
      await openWorkspaceChannel(memberPage, 'general');
      const composer = memberPage.locator('.composer textarea').first(); await composer.fill('Ready to begin the engagement.');
      await memberPage.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect(memberPage.locator('.message-text').filter({ hasText: 'Ready to begin the engagement.' })).toBeVisible();
      await fits(memberPage); await memberPage.screenshot({ path: `artifacts/screenshots/onboarding-member-${viewport.label}.png`, fullPage: true });
      const snapshot = await (await member.request.get(`/api/engagements/${engagementId}`)).json();
      expect(snapshot.channels.map((channel: { name: string }) => channel.name)).toEqual(['general']);
      expect((await member.request.get(`/api/engagements/${engagementId}/invitations`)).status()).toBe(403);
      // Refresh retained people and invitation status from the durable database.
      await page.reload(); await expect(page.locator('#workspace-heading')).toBeVisible(); await settings(page);
      await expect(page.getByText('member · Accepted', { exact: true })).toBeVisible();
      const memberRow = page.locator('.invitation-list li').filter({ hasText: 'Morgan Member' });
      await memberRow.getByRole('button', { name: 'Remove', exact: true }).click();
      await memberRow.getByRole('button', { name: 'Remove access', exact: true }).click();
      await expect(memberRow).toHaveCount(0);
      expect((await member.request.get(`/api/engagements/${engagementId}`)).status()).toBe(403);
      await memberPage.reload(); await expect(memberPage.getByText('You do not yet have access to a client space.', { exact: false })).toBeVisible();
      await memberPage.getByRole('button', { name: 'Sign out', exact: true }).click();
      await memberPage.getByRole('button', { name: 'Continue with Test team account' }).click();
      await expect(memberPage.getByRole('alert')).toContainText('Your account no longer has access');
      await fits(memberPage); await memberPage.screenshot({ path: `artifacts/screenshots/onboarding-revoked-${viewport.label}.png`, fullPage: true });
    } finally { await member.close(); }
    const after = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json();
    expect(after).toMatchObject({ actors: 3, engagements: 1, identities: 2, exchanges: 3 });
    expect(after.memberships.filter((membership: { revokedAt?: string }) => membership.revokedAt)).toHaveLength(1);
    expect(errors).toEqual([]);
  });
}
