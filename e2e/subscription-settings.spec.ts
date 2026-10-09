import { selectSettingsSection, type SettingsSectionLabel } from './settings-navigation';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import type { SubscriptionConnectionRef, SubscriptionConsent } from '../packages/contracts/src/index';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`a fresh owner explicitly allows and revokes bounded subscription work on ${viewport.label}`, async ({ page, context }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await context.route('https://coform-browser-identity.example/authorize?*', async route => {
      const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } });
      expect(response.ok()).toBe(true); const { callback } = await response.json(); await route.fulfill({ status: 302, headers: { location: callback } });
    });
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Subscription Review Studio'], ['Workspace', 'Owner Consent'], ['First client', 'Example Client'], ['First engagement', 'Subscription delivery']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json();
    const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string;
    const initialConfiguration = await (await context.request.get(`/api/engagements/${engagementId}/agent-configuration`)).json();
    const initialAgentIds = initialConfiguration.agents.map((entry: { actor: { id: string } }) => entry.actor.id) as string[];
    expect(initialAgentIds.length).toBeGreaterThan(0);
    async function openSettings(section: SettingsSectionLabel = 'Shared model accounts') { await page.getByRole('button', { name: 'Open settings', exact: true }).click(); await selectSettingsSection(page, section); }
    await openSettings('Agency team');
    await page.getByRole('textbox', { name: 'Agent name', exact: true }).fill('Subscription Specialist');
    await page.getByRole('textbox', { name: 'Responsibility', exact: true }).fill('Prepare reviewable shared deliverables within owner consent');
    await page.getByRole('group', { name: 'Agent channels', exact: true }).getByRole('checkbox', { name: '#general', exact: true }).check();
    const createdResponse = page.waitForResponse(response => response.url().endsWith(`/api/engagements/${engagementId}/agents`) && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Create agent', exact: true }).click();
    const created = await createdResponse; expect(created.status()).toBe(201);
    const specialist = (await created.json()).agent as { id: string; name: string };
    expect(specialist.name).toBe('Subscription Specialist'); expect(initialAgentIds).not.toContain(specialist.id);
    await expect(page.getByText('Subscription Specialist is ready to receive tasks in this engagement.')).toBeVisible();
    const endpoint = `/api/engagements/${engagementId}/subscriptions`;
    const state = async () => (await (await context.request.get(endpoint)).json()) as { connections: { connection: SubscriptionConnectionRef }[]; consents: SubscriptionConsent[] };
    expect(await state()).toMatchObject({ connections: [], consents: [] });
    await selectSettingsSection(page, 'Shared model accounts');
    const section = page.getByRole('region', { name: 'Your ChatGPT plan for shared work', exact: true });
    await section.getByText('Connect an account', { exact: true }).click();
    const downloaded = page.waitForEvent('download'); await section.getByRole('button', { name: 'Download setup selection', exact: true }).click();
    const download = await downloaded; const stream = await download.createReadStream(); const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const selection = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { version: number; ownerId: string; scope: { engagementId: string }; agentIds: string[] };
    expect(selection).toMatchObject({ version: 1, ownerId: session.actor.id, scope: { engagementId } });
    expect([...selection.agentIds].sort()).toEqual([...initialAgentIds, specialist.id].sort());
    expect(Object.keys(selection).sort()).toEqual(['agentIds', 'ownerId', 'scope', 'version']);
    await section.getByText('Connect an account', { exact: true }).click();
    expect((await context.request.post('/__fixture__/subscription-connection')).status()).toBe(403);
    const fixture = await context.request.post('/__fixture__/subscription-connection', { headers: fixtureHeaders }); expect(fixture.ok()).toBe(true);
    const receipt = await fixture.json() as { version: 1; connection: SubscriptionConnectionRef; label: string; models: { id: string; label: string }[] };
    expect(receipt.connection.ownerId).toBe(session.actor.id);
    await section.getByLabel('Import connection receipt', { exact: true }).setInputFiles({ name: 'synthetic-connection.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(receipt)) });
    await expect(section.getByText('Connection registered. Choose the work you want to allow below.')).toBeVisible();
    expect((await state()).consents).toEqual([]);
    const form = section.getByRole('form', { name: 'Allow shared work with your ChatGPT plan', exact: true });
    const allow = form.getByRole('button', { name: 'Allow selected work', exact: true }); await expect(allow).toBeDisabled();
    await form.getByRole('combobox', { name: 'Agent', exact: true }).selectOption({ label: 'Subscription Specialist' });
    await form.getByRole('combobox', { name: 'Work', exact: true }).selectOption('document');
    await form.getByRole('combobox', { name: 'Model', exact: true }).selectOption('browser-plan-model');
    await form.getByRole('spinbutton', { name: 'Seconds per attempt', exact: true }).fill('45');
    await form.getByRole('spinbutton', { name: 'Total attempts', exact: true }).fill('3');
    await form.getByRole('spinbutton', { name: 'Concurrent work', exact: true }).fill('2');
    await form.getByRole('spinbutton', { name: 'Days until expiry', exact: true }).fill('2');
    const acknowledge = form.getByRole('checkbox', { name: 'I allow this agent to use my ChatGPT plan for the selected shared work and limits.', exact: true });
    await acknowledge.focus(); await page.keyboard.press('Space'); await expect(acknowledge).toBeChecked(); await expect(allow).toBeEnabled();
    await allow.focus(); await page.keyboard.press('Enter');
    await expect(section.getByText('Consent saved. Eligible work can use this connection within your selected limits.')).toBeVisible();
    const saved = (await state()).consents; expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ connection: receipt.connection, agentId: specialist.id, purpose: 'document', model: 'browser-plan-model', revision: 1, enabled: true, limits: { runtimeSeconds: 45, attempts: 3, concurrency: 2 } });
    expect(Date.parse(saved[0]!.expiresAt) - Date.now()).toBeGreaterThan(47 * 3_600_000);
    await expect(acknowledge).not.toBeChecked();
    await page.reload(); await expect(page.locator('#workspace-heading')).toBeVisible(); await openSettings();
    const consents = section.getByRole('list', { name: 'Your shared work consents' }); await expect(consents).toContainText('3 total attempts · 45s per attempt');
    await form.scrollIntoViewIfNeeded(); await page.addScriptTag({ path: axePath });
    const violations = await section.evaluate(async element => (await (window as unknown as { axe: { run: (context: Element, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(element, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations);
    expect(violations).toEqual([]);
    async function assertReflow() {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await section.locator('input,select,button').evaluateAll(elements => elements.filter(element => element.getClientRects().length).filter(element => { const bounds = element.getBoundingClientRect(); return bounds.left < -1 || bounds.right > innerWidth + 1; }).map(element => element.tagName))).toEqual([]);
      expect(await section.locator('.subscription-acknowledgement').evaluate(label => {
        const region = label.closest('.settings-content')!.getBoundingClientRect();
        const tree = document.createTreeWalker(label, NodeFilter.SHOW_TEXT); const clipped: string[] = [];
        while (tree.nextNode()) {
          if (!tree.currentNode.textContent?.trim()) continue;
          const range = document.createRange(); range.selectNodeContents(tree.currentNode);
          if ([...range.getClientRects()].some(rect => rect.left < Math.max(0, region.left) - 1 || rect.right > Math.min(innerWidth, region.right) + 1)) clipped.push(tree.currentNode.textContent);
        }
        return clipped;
      })).toEqual([]);
    }
    await assertReflow(); await section.locator('.subscription-acknowledgement').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `artifacts/screenshots/subscription-consent-${viewport.label}.png`, fullPage: true });
    if (viewport.label === 'mobile') { await page.setViewportSize({ width: 320, height: 844 }); await assertReflow(); await page.setViewportSize(viewport); }
    expect((await context.request.post('/__fixture__/subscription-disconnect', { headers: fixtureHeaders, data: { connectionId: receipt.connection.id } })).ok()).toBe(true);
    const revoke = consents.getByRole('button', { name: 'Revoke Requirements and deliverables access for Subscription Specialist', exact: true });
    await revoke.focus(); await page.keyboard.press('Enter');
    await expect(consents).toContainText('Revoked'); await expect(revoke).toHaveCount(0);
    expect((await state()).consents).toMatchObject([{ id: saved[0]!.id, revision: 2, enabled: false, connection: receipt.connection, limits: saved[0]!.limits }]);
    await consents.scrollIntoViewIfNeeded(); await page.screenshot({ path: `artifacts/screenshots/subscription-revoked-${viewport.label}.png`, fullPage: true });
    const final = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json();
    expect(final.providerInvocations).toBe(0); expect(final.identities).toBe(1); expect(final.engagements).toBe(1); expect(errors).toEqual([]);
  });
}
