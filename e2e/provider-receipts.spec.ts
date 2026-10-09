import { selectSettingsSection } from './settings-navigation';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`OIDC administrator records an exact provider receipt through response loss on ${viewport.label}`, async ({ page, context }) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' }); const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await context.route('https://coform-browser-identity.example/authorize?*', async route => {
      const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile: 'owner' } }); expect(response.ok()).toBe(true);
      await route.fulfill({ status: 302, headers: { location: (await response.json()).callback } });
    });
    await page.goto('/'); await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    for (const [label, value] of [['Organization', 'Receipt Studio'], ['Workspace', 'Private Team'], ['First client', 'Example Client'], ['First engagement', 'Provider accounting review']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json(); const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string; const origin = new URL(page.url()).origin;
    const command = async (path: string, method: string, data: unknown) => { const response = await context.request.fetch(path, { method, headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data }); const body = await response.json(); expect(response.ok(), JSON.stringify(body)).toBe(true); return body; };
    const engagement = await (await context.request.get(`/api/engagements/${engagementId}`)).json(); const channelId = engagement.channels[0].id as string;
    const { agent } = await command(`/api/engagements/${engagementId}/agents`, 'POST', { name: 'Review Specialist', role: 'Review accessible product interactions', channelIds: [channelId] });
    await command(`/api/channels/${channelId}/participation/${agent.id}`, 'PUT', { expectedRevision: 0, enabled: true, respondToMentions: true, respondToAssignments: false });
    await command(`/api/channels/${channelId}/messages`, 'POST', { body: 'Please review the proposed navigation.', mentions: [agent.id] });
    await expect.poll(async () => (await (await context.request.get(`/api/channels/${channelId}/participation`)).json()).jobs[0]?.status).toBe('replied');
    const view = await (await context.request.get(`/api/engagements/${engagementId}/budget/reconciliation`)).json(); expect(view.rows).toHaveLength(1); expect(view.rows[0].canRecord).toBe(true);
    await page.getByRole('button', { name: 'Open settings', exact: true }).click(); await selectSettingsSection(page, 'Execution limits');
    const section = page.getByRole('region', { name: 'Provider receipt reconciliation', exact: true }); await expect(section).toContainText('Charge unknown');
    await section.getByRole('button', { name: 'Review charge', exact: true }).click(); const form = section.getByRole('form', { name: 'Record provider receipt', exact: true });
    await expect(form.getByRole('textbox', { name: 'Actual charge (USD minor units)', exact: true })).toHaveValue('');
    await form.getByRole('textbox', { name: 'Actual charge (USD minor units)', exact: true }).fill('125'); await form.getByRole('textbox', { name: 'Nonsecret receipt reference', exact: true }).fill(`synthetic-final-charge-${viewport.label}`);
    await form.getByRole('checkbox', { name: 'I reviewed the final provider charge and its attribution to this exact attempt.', exact: true }).check();
    await page.addScriptTag({ path: axePath });
    async function accessible() {
      const violations = await page.evaluate(async () => (await (window as unknown as { axe: { run: (context: string, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run('.provider-receipts', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations); expect(violations).toEqual([]);
      const clipped = await section.locator('input,select,button').evaluateAll(elements => elements.filter(element => element.getClientRects().length).filter(element => { const bounds = element.getBoundingClientRect(); return bounds.left < -1 || bounds.right > innerWidth + 1; }).map(element => element.outerHTML.slice(0, 160))); expect(clipped).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await accessible(); await form.scrollIntoViewIfNeeded(); await page.screenshot({ path: `artifacts/screenshots/provider-receipt-review-${viewport.label}.png`, fullPage: true });
    expect((await context.request.post('/__fixture__/receipt-channel-access', { headers: fixtureHeaders, data: { channelId, enabled: false } })).ok()).toBe(true);
    await section.getByRole('button', { name: 'Refresh receipts', exact: true }).click(); await expect(section).toContainText('Its draft is hidden.'); await expect(form).toHaveCount(0);
    await expect(section).not.toContainText(view.rows[0].attemptId); await expect(section).not.toContainText(`synthetic-final-charge-${viewport.label}`);
    expect((await context.request.get(`/api/engagements/${engagementId}/budget/reconciliation`)).status()).toBe(200);
    const denied = await context.request.post(`/api/engagements/${engagementId}/budget/provider-receipts`, { headers: { Origin: origin, 'Idempotency-Key': randomUUID() }, data: { expectedRevision: view.budgetRevision, reservationId: view.rows[0].reservationId, observedMinor: 125, receiptRef: 'revoked-must-not-settle' } }); expect(denied.status()).toBe(403);
    expect((await context.request.post('/__fixture__/receipt-channel-access', { headers: fixtureHeaders, data: { channelId, enabled: true } })).ok()).toBe(true);
    await section.getByRole('button', { name: 'Refresh receipts', exact: true }).click(); await expect(form).toBeVisible(); await expect(form.getByRole('textbox', { name: 'Actual charge (USD minor units)', exact: true })).toHaveValue('125');
    const sent: Array<{ key: string | undefined; body: unknown }> = []; let loseResponse = true;
    await page.route(`**/api/engagements/${engagementId}/budget/provider-receipts`, async route => {
      sent.push({ key: route.request().headers()['idempotency-key'], body: route.request().postDataJSON() }); const response = await route.fetch(); expect(response.status()).toBe(200);
      if (loseResponse) { loseResponse = false; await route.abort('failed'); } else await route.fulfill({ response });
    });
    await form.getByRole('button', { name: 'Record provider receipt', exact: true }).click(); await expect(section).toContainText('Receipt result not confirmed.');
    const durable = await (await context.request.get(`/api/engagements/${engagementId}/budget/reconciliation?state=reported`)).json(); expect(durable.rows).toHaveLength(1); expect(durable.rows[0].observedMinor).toBe(125);
    await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Open settings', exact: true }).click(); await selectSettingsSection(page, 'Execution limits');
    await expect(section).toContainText('Receipt result not confirmed.'); await expect(form).toHaveCount(0); await expect(section).not.toContainText(view.rows[0].attemptId);
    await section.getByRole('button', { name: 'Retry exact receipt', exact: true }).click(); await expect(section).toContainText('Provider receipt recorded.'); expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]);
    await section.getByRole('button', { name: 'Review another receipt', exact: true }).click(); await section.getByRole('combobox', { name: 'Show', exact: true }).selectOption('reported'); await expect(section).toContainText('125 USD minor units recorded'); await expect(section).toContainText(`synthetic-final-charge-${viewport.label}`);
    await accessible(); await section.scrollIntoViewIfNeeded(); await page.screenshot({ path: `artifacts/screenshots/provider-receipt-recorded-${viewport.label}.png`, fullPage: true });
    const budget = await (await context.request.get(`/api/engagements/${engagementId}/budget`)).json(); expect(budget.budget).toMatchObject({ observedMinor: 125, reservedMinor: 0, consumedRuntimeSeconds: 60, consumedGenerations: 1, unknownUsage: false });
    const state = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json(); expect(state.providerInvocations).toBe(1); expect(state.identities).toBe(1); expect(errors).toEqual([]);
  });
}
