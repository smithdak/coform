import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { openWorkspaceChannel } from './workspace-navigation';

const fixtureHeaders = { 'x-coform-onboarding-fixture': 'isolated-browser-check' };
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
async function accessible(page: Page) {
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () => (await (window as unknown as { axe: { run: (selector: string, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run('.document-view', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations);
  expect(violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const clipped = await page.locator('.document-view input,.document-view select,.document-view textarea,.document-view button,.document-view [contenteditable="true"]').evaluateAll(elements => elements.filter(element => element.getClientRects().length).filter(element => { const bounds = element.getBoundingClientRect(); return bounds.left < -1 || bounds.right > innerWidth + 1; }).map(element => element.outerHTML.slice(0, 160)));
  expect(clipped).toEqual([]);
}
async function identity(context: BrowserContext, profile: 'owner' | 'member') {
  await context.route('https://coform-browser-identity.example/authorize?*', async route => {
    const response = await context.request.post('/__fixture__/identity', { headers: fixtureHeaders, data: { url: route.request().url(), profile } });
    expect(response.ok()).toBe(true); const { callback } = await response.json() as { callback: string };
    expect(callback).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/api\/auth\/oidc\/callback\?/);
    await route.fulfill({ status: 302, headers: { location: callback } });
  });
}
async function stream(page: Page, engagementId: string) {
  await page.evaluate(id => {
    const state = { opened: false, changes: 0, failures: 0, messages: [] as string[] };
    Object.assign(window, { __coformTlsStream: state });
    const events = new EventSource(`/api/events?engagementId=${encodeURIComponent(id)}&cursor=0`);
    events.onopen = () => { state.opened = true; };
    events.onmessage = event => { state.changes++; state.messages = [...state.messages.slice(-99), event.data]; };
    events.addEventListener('change', () => { state.changes++; });
    events.onerror = () => { state.failures++; events.close(); };
  }, engagementId);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __coformTlsStream: { opened: boolean } }).__coformTlsStream.opened)).toBe(true);
}
test.afterAll(async ({}, testInfo) => {
  for (const [path, expected] of Object.entries(testInfo.config.metadata['sourceHashes'] as Record<string, string>)) expect(createHash('sha256').update(await readFile(path)).digest('hex'), `Measured source changed: ${path}`).toBe(expected);
});
for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }]) {
  test(`secure sign-in, live events and collaborative editing through Nginx on ${viewport.label}`, async ({ page, context, browser, baseURL }, testInfo) => {
    expect((await context.request.post('/__fixture__/reset', { headers: fixtureHeaders })).ok()).toBe(true);
    expect(await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json()).toMatchObject({ database: 'postgres', actors: 0, engagements: 0, identities: 0 });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(viewport); await identity(context, 'owner'); await page.goto('/');
    await page.getByRole('button', { name: 'Continue with Test team account' }).click();
    await expect(page.getByRole('heading', { name: 'Make room for your team' })).toBeVisible();
    const cookie = (await context.cookies()).find(value => value.name === 'coform_session');
    expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(await page.evaluate(() => document.cookie)).not.toContain('coform_session=');
    for (const [label, value] of [['Organization', 'TLS Fixture'], ['Workspace', 'Secure Team'], ['First client', 'Proxy Client'], ['First engagement', 'Transport rehearsal']]) await page.getByRole('textbox', { name: label!, exact: true }).fill(value!);
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
    const session = await (await context.request.get('/api/session')).json();
    const engagementId = session.workspaces[0].clientSpaces[0].engagementId as string;
    const snapshot = await (await context.request.get(`/api/engagements/${engagementId}`)).json();
    const channelId = snapshot.channels.find((room: { name: string }) => room.name === 'general').id as string;
    const writeHeaders = () => ({ Origin: baseURL!, 'Idempotency-Key': randomUUID() });
    const invited = await context.request.post(`/api/engagements/${engagementId}/invitations`, { headers: writeHeaders(), data: { email: 'member@example.com', role: 'member', channelIds: [channelId] } });
    expect(invited.status()).toBe(201); const invitation = await invited.json();
    const member = await browser.newContext({ baseURL: baseURL!, ignoreHTTPSErrors: true, viewport });
    try {
      await identity(member, 'member'); const memberPage = await member.newPage(); memberPage.on('pageerror', error => errors.push(error.message));
      await memberPage.goto(invitation.url); await memberPage.getByRole('button', { name: 'Continue with Test team account' }).click();
      await expect(memberPage.locator('#workspace-heading')).toBeVisible();
      expect((await member.cookies()).find(value => value.name === 'coform_session')).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax' });
      await openWorkspaceChannel(memberPage, 'general'); await openWorkspaceChannel(page, 'general'); await stream(memberPage, engagementId);
      const changes = await memberPage.evaluate(() => (window as unknown as { __coformTlsStream: { changes: number } }).__coformTlsStream.changes);
      const message = `Actual streamed update through HTTPS on ${viewport.label}`;
      await page.getByRole('textbox', { name: 'Message general', exact: true }).fill(message); await page.getByRole('button', { name: 'Send message', exact: true }).last().click();
      await expect(memberPage.locator('.message-text').filter({ hasText: message })).toBeVisible();
      await expect.poll(() => memberPage.evaluate(() => (window as unknown as { __coformTlsStream: { changes: number } }).__coformTlsStream.changes)).toBeGreaterThan(changes);
      await expect.poll(() => memberPage.evaluate(message => (window as unknown as { __coformTlsStream: { messages: string[] } }).__coformTlsStream.messages.some(value => value.includes(message)), message)).toBe(true);
      const created = await context.request.post(`/api/engagements/${engagementId}/documents`, { headers: writeHeaders(), data: { title: 'Secure collaborative document', content: '<p>Initial durable paragraph.</p>' } });
      expect(created.status()).toBe(201); const { document } = await created.json();
      const sockets: { url: string; closed: boolean; frames: number }[] = [];
      memberPage.on('websocket', socket => { const seen = { url: socket.url(), closed: false, frames: 0 }; sockets.push(seen); socket.on('close', () => { seen.closed = true; }); socket.on('framereceived', () => { seen.frames++; }); });
      for (const target of [page, memberPage]) {
        await target.goto(`/?engagement=${encodeURIComponent(engagementId)}&view=documents#document=${encodeURIComponent(document.id)}`);
        await expect(target.locator('.document-heading').getByRole('heading', { name: 'Secure collaborative document' })).toBeVisible();
        // Starting shared editing persists the collaborative document mode;
        // the second participant enters that mode directly.
        if (target === page) await target.getByRole('button', { name: 'Live editing', exact: true }).click();
        await expect(target.getByRole('textbox', { name: 'Live document content', exact: true })).toHaveAttribute('aria-readonly', 'false');
        await expect(target.locator('.live-editor-status .document-save-state')).toContainText('Durably saved');
      }
      const text = `Durable collaborative HTTPS edit from ${viewport.label}`;
      await page.getByRole('textbox', { name: 'Live document content', exact: true }).fill(text);
      await expect(memberPage.getByRole('textbox', { name: 'Live document content', exact: true })).toHaveText(text);
      await expect.poll(async () => (await (await context.request.get(`/api/documents/${document.id}`)).json()).document.content).toBe(`<p>${text}</p>`);
      expect(sockets.some(socket => socket.url === baseURL!.replace('https:', 'wss:') + '/collaboration' && socket.frames > 0)).toBe(true);
      expect(sockets.every(socket => socket.url.startsWith('wss:'))).toBe(true);
      await accessible(memberPage);
      await memberPage.screenshot({ path: `artifacts/screenshots/private-proxy-live-${viewport.label}.png`, fullPage: true });
      await stream(memberPage, engagementId);
      const membership = (await (await member.request.get('/api/session')).json()).memberships[0];
      const active = sockets.filter(socket => !socket.closed); expect(active.length).toBeGreaterThan(0);
      const revoked = await context.request.delete(`/api/memberships/${membership.id}`, { headers: writeHeaders(), data: { expectedRevision: membership.revision } }); expect(revoked.status()).toBe(200);
      await expect.poll(() => active.every(socket => socket.closed)).toBe(true);
      await expect.poll(() => memberPage.evaluate(() => (window as unknown as { __coformTlsStream: { failures: number } }).__coformTlsStream.failures)).toBeGreaterThan(0);
      expect((await member.request.get(`/api/documents/${document.id}`)).status()).toBe(403);
      expect((await member.request.get(`/api/events?engagementId=${engagementId}`)).status()).toBe(403);
      const state = await (await context.request.get('/__fixture__/state', { headers: fixtureHeaders })).json();
      expect(state.identities).toBe(2); expect(state.providerInvocations).toBe(0);
      expect(errors).toEqual([]);
      await testInfo.attach('https-transport-evidence', { contentType: 'application/json', body: JSON.stringify({ viewport, database: state.database, identities: state.identities, providerInvocations: state.providerInvocations, secureHttpOnlySameSiteSession: true, sessionUnavailableToJavaScript: true, liveEventReceived: true, durableSharedEdit: text, sockets, oldWebsocketClosedAfterRevocation: true, oldEventStreamClosedAfterRevocation: true, laterDocumentAndEventRequests: 403, scopedAxeViolations: 0, horizontalOverflow: false, clippedDocumentControls: 0, pageErrors: errors }) });
    } finally { await member.close(); }
  });
}
