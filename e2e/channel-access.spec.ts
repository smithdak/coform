import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { openWorkspaceChannel } from './workspace-navigation';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
async function identity(context: BrowserContext, profile: 'owner' | 'member') {
  await context.route('https://coform-browser-identity.example/authorize?*', async route => {
    const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile } });
    expect(response.ok()).toBe(true);
    await route.fulfill({ status: 302, headers: { location: (await response.json()).callback } });
  });
}
async function manage(page: Page) {
  const navigation = page.getByRole('button', { name: 'Open navigation', exact: true });
  if (await navigation.isVisible()) await navigation.click();
  await page.getByRole('button', { name: 'Manage channels', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Channels', exact: true })).toBeVisible();
}

for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`current administrator adjusts existing people and agent channel access with exact retry on ${viewport.label}`, async ({ page, context, browser, baseURL }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await identity(context, 'owner'); await page.goto('/');
    await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Access Studio'], ['Workspace', 'Team'], ['First client', 'Client'], ['First engagement', 'Channel collaboration']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json();
    const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string;
    const snapshot = await (await context.request.get(`/api/engagements/${engagementId}`)).json();
    const design = snapshot.channels.find((channel: { name: string }) => channel.name === 'design') as { id: string; revision: number; memberIds: string[] };
    const general = snapshot.channels.find((channel: { name: string }) => channel.name === 'general') as { id: string };
    const headers = () => ({ Origin: baseURL!, 'Idempotency-Key': randomUUID() });
    const agentResponse = await context.request.post(`/api/engagements/${engagementId}/agents`, { headers: headers(), data: { name: 'Channel Specialist', role: 'Review channel work', channelIds: [general.id] } });
    expect(agentResponse.status()).toBe(201);
    const specialist = (await agentResponse.json()).agent as { id: string; name: string };
    expect(specialist.name).toBe('Channel Specialist'); expect(design.memberIds).not.toContain(specialist.id);
    const invitationResponse = await context.request.post(`/api/engagements/${engagementId}/invitations`, { headers: headers(), data: { email: 'member@example.com', role: 'admin', channelIds: [general.id] } });
    expect(invitationResponse.status()).toBe(201);
    const invitation = await invitationResponse.json();
    const message = 'Existing design history shared by an explicit access decision.';
    expect((await context.request.post(`/api/channels/${design.id}/messages`, { headers: headers(), data: { body: message, mentions: [] } })).status()).toBe(201);
    const member = await browser.newContext({ baseURL, viewport, reducedMotion: 'reduce' });
    try {
      await identity(member, 'member'); const memberPage = await member.newPage();
      memberPage.on('pageerror', error => errors.push(error.message));
      await memberPage.goto(invitation.url); await memberPage.getByRole('button', { name: 'Continue with Test team account' }).click();
      await expect(memberPage.locator('#workspace-heading')).toBeVisible();
      const initialMemberSession = await (await member.request.get('/api/session')).json();
      expect(design.memberIds).not.toContain(initialMemberSession.actor.id);
      expect((await member.request.get(`/api/channels/${design.id}/messages`)).status()).toBe(403);
      const sent: Array<{ key: string; body: string }> = [];
      await page.route(`**/api/channels/${design.id}/members`, async route => {
        const response = await route.fetch(); expect(response.status()).toBe(200);
        sent.push({ key: route.request().headers()['idempotency-key']!, body: route.request().postData()! });
        if (sent.length === 1) await route.abort('failed'); else await route.fulfill({ response });
      });
      await manage(page);
      const dialog = page.getByRole('dialog', { name: 'Channels', exact: true });
      const row = dialog.locator('.channel-manager-row').filter({ has: page.getByRole('heading', { name: 'design', exact: true }) });
      await row.getByRole('button', { name: 'Manage access', exact: true }).click();
      const person = dialog.getByRole('checkbox', { name: /Morgan Member/ });
      const agent = dialog.getByRole('checkbox', { name: /Channel Specialist/ });
      await expect(person).not.toBeChecked(); await expect(agent).not.toBeChecked();
      await expect(dialog.getByRole('checkbox', { name: /\(you\)/ })).toBeDisabled();
      await person.check(); await agent.check();
      await page.addScriptTag({ path: axePath });
      expect(await dialog.evaluate(async element => (await (window as unknown as { axe: { run: (context: Element, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(element, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations)).toEqual([]);
      await page.screenshot({ path: `artifacts/screenshots/channel-access-${viewport.label}.png`, fullPage: true });
      await dialog.getByRole('button', { name: 'Save channel access', exact: true }).click();
      await expect(dialog.getByText('This change is not yet confirmed.', { exact: true })).toBeVisible();
      await expect(person).toBeDisabled();
      await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await manage(page);
      await expect(person).toBeChecked(); await expect(agent).toBeChecked();
      await dialog.getByRole('button', { name: 'Retry same change', exact: true }).click();
      await expect(dialog.getByText('Channel access updated.', { exact: true })).toBeVisible();
      await expect(row.getByRole('button', { name: 'Manage access', exact: true })).toBeFocused();
      expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]);
      await page.unroute(`**/api/channels/${design.id}/members`);
      const changed = (await (await context.request.get(`/api/engagements/${engagementId}/channels`)).json()).channels.find((channel: { id: string }) => channel.id === design.id);
      expect(changed.revision).toBe(design.revision + 1);
      expect([...changed.memberIds].sort()).toEqual([...design.memberIds, initialMemberSession.actor.id, specialist.id].sort());
      await memberPage.reload(); await expect(memberPage.locator('#workspace-heading')).toBeVisible();
      await openWorkspaceChannel(memberPage, 'design'); await expect(memberPage.locator('.message-text').filter({ hasText: message })).toBeVisible();
      const memberSession = await (await member.request.get('/api/session')).json();
      expect(memberSession.memberships[0].channelIds).toContain(general.id); expect(memberSession.memberships[0].channelIds).toContain(design.id);
      await row.getByRole('button', { name: 'Manage access', exact: true }).click();
      await person.uncheck(); await agent.uncheck();
      await dialog.getByRole('button', { name: 'Save channel access', exact: true }).click();
      await expect(dialog.getByText('Channel access updated.', { exact: true })).toBeVisible();
      expect((await member.request.get(`/api/channels/${design.id}/messages`)).status()).toBe(403);
      expect((await member.request.get(`/api/channels/${general.id}/messages`)).status()).toBe(200);
      await expect(memberPage.locator('.message-text').filter({ hasText: message })).toHaveCount(0);
      const configuration = await (await context.request.get(`/api/engagements/${engagementId}/agent-configuration`)).json();
      const configuredSpecialist = configuration.agents.find((entry: { actor: { id: string } }) => entry.actor.id === specialist.id);
      expect(configuredSpecialist).toBeDefined(); expect(configuredSpecialist.membership.channelIds).toEqual([general.id]);
      const restoredRoster = (await (await context.request.get(`/api/engagements/${engagementId}/channels`)).json()).channels.find((channel: { id: string }) => channel.id === design.id);
      expect([...restoredRoster.memberIds].sort()).toEqual([...design.memberIds].sort());
      await row.getByRole('button', { name: 'Manage access', exact: true }).click();
      await person.check();
      const beforeRace = (await (await context.request.get(`/api/engagements/${engagementId}/channels`)).json()).channels.find((channel: { id: string }) => channel.id === design.id);
      expect((await context.request.patch(`/api/channels/${design.id}`, { headers: headers(), data: { expectedRevision: beforeRace.revision, description: 'Another administrator reviewed this channel.' } })).status()).toBe(200);
      await dialog.getByRole('button', { name: 'Save channel access', exact: true }).click();
      const review = dialog.getByRole('button', { name: 'Review current channel access', exact: true });
      // With a full agency roster the sticky footer can cover an intersecting
      // button. Establish pointer actionability before deliberately splitting
      // the click to exercise the refresh race below.
      await expect(review).toBeEnabled(); await review.click({ trial: true });
      // A live refresh may begin between pointerdown and pointerup. It must not
      // disable the explicit review control and silently consume this click.
      let releaseRefresh!: () => void, sawRefresh!: () => void;
      const refreshHeld = new Promise<void>(resolve => { releaseRefresh = resolve; });
      const refreshStarted = new Promise<void>(resolve => { sawRefresh = resolve; });
      await page.route(`**/api/engagements/${engagementId}/channels`, async route => {
        const response = await route.fetch(); sawRefresh(); await refreshHeld; await route.fulfill({ response });
      });
      const box = await review.boundingBox(); expect(box).not.toBeNull();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2); await page.mouse.down();
      try {
        const revision = (await (await context.request.get(`/api/engagements/${engagementId}/channels`)).json()).channels.find((channel: { id: string }) => channel.id === design.id).revision;
        expect((await context.request.patch(`/api/channels/${design.id}`, { headers: headers(), data: { expectedRevision: revision, description: 'Live channel refresh during an explicit review click.' } })).status()).toBe(200);
        await refreshStarted;
        await page.mouse.up();
      } finally { releaseRefresh(); }
      await expect(dialog.getByText('Current access loaded. Review the selected members before saving.', { exact: true })).toBeVisible();
      await page.unroute(`**/api/engagements/${engagementId}/channels`);
      await expect(person).not.toBeChecked(); await person.check();
      await dialog.getByRole('button', { name: 'Save channel access', exact: true }).click();
      await expect(dialog.getByText('Channel access updated.', { exact: true })).toBeVisible();
      expect((await member.request.get(`/api/channels/${design.id}/messages`)).status()).toBe(200);
      // The first administrator remains an engagement admin but loses this
      // specific channel while its old form is open. Neither live invalidation
      // nor a remount may expose that retained private source draft.
      await row.getByRole('button', { name: 'Manage access', exact: true }).click();
      const beforeRemoval = (await (await member.request.get(`/api/engagements/${engagementId}/channels`)).json()).channels.find((channel: { id: string }) => channel.id === design.id);
      expect((await member.request.patch(`/api/channels/${design.id}/members`, { headers: headers(), data: { expectedRevision: beforeRemoval.revision, memberIds: beforeRemoval.memberIds.filter((id: string) => id !== session.actor.id) } })).status()).toBe(200);
      await expect(dialog.getByRole('heading', { name: 'This channel is no longer available', exact: true })).toBeFocused();
      await expect(dialog.getByRole('checkbox')).toHaveCount(0);
      await expect(dialog.getByRole('heading', { name: 'Manage access to #design', exact: true })).toHaveCount(0);
      await page.keyboard.press('Escape'); await manage(page);
      await expect(dialog.getByRole('heading', { name: 'This channel is no longer available', exact: true })).toBeVisible();
      await expect(dialog.getByRole('checkbox')).toHaveCount(0);
      expect((await context.request.get(`/api/channels/${design.id}/messages`)).status()).toBe(403);
      const remainingSession = await (await context.request.get('/api/session')).json();
      expect(remainingSession.memberships[0].role).toBe('admin');
      const removed = (await (await member.request.get(`/api/engagements/${engagementId}/channels`)).json()).channels.find((channel: { id: string }) => channel.id === design.id);
      expect((await member.request.patch(`/api/channels/${design.id}/members`, { headers: headers(), data: { expectedRevision: removed.revision, memberIds: [...removed.memberIds, session.actor.id] } })).status()).toBe(200);
      await expect(dialog.getByRole('heading', { name: 'Manage access to #design', exact: true })).toBeVisible();
      await expect(person).toBeChecked();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const state = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json();
      expect(state.providerInvocations).toBe(0); expect(state.database).toBe(process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'] ? 'postgres' : 'pglite');
      expect(errors).toEqual([]);
    } finally { await member.close(); }
  });
}
