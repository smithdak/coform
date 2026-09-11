import {  } from './workspace-navigation';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../apps/api/src/app.js';
import { createRealtimeService } from '../apps/realtime/src/application.js';
import { createDatabase, type Database } from '../packages/persistence/src/index.js';
import type { ArtifactVersion, DocumentProposalDetail, LiveDocumentProposal, SharedDocument } from '../packages/contracts/src/index.js';
import { syntheticAgentSession, proposalInput } from '../apps/api/tests/fixtures/proposals.js';
import type { CanonicalDocumentState } from '../apps/api/src/document-state.js';

// Actual browser, API, canonical store and WebSocket service, all on isolated
// ports. No configured installation, runner, workflow or provider is invoked.
const tokens = { alex: 'isolated-proposal-alex-token-123456', jordan: 'isolated-proposal-jordan-token-123456' };
let database: Database; let server: ServerType;
let app: Awaited<ReturnType<typeof createApp>> | undefined;
let service: ReturnType<typeof createRealtimeService>;
let apiUrl: string; let websocketUrl: string; let serviceToken: string;
const contexts: BrowserContext[] = [];

test.beforeEach(async () => {
  database = await createDatabase(); serviceToken = randomUUID(); app = undefined;
  server = await new Promise<ServerType>((ready) => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app ? app.fetch(request) : new Response('Starting', { status: 503 }) }, () => ready(running));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The isolated API did not bind a port');
  apiUrl = `http://127.0.0.1:${address.port}`;
  app = await createApp({ database, webOrigin: apiUrl, serviceToken, sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan' }, webDistDir: resolve(dirname(fileURLToPath(import.meta.url)), '../apps/web/dist') });
  service = createRealtimeService({ apiUrl, serviceToken, webOrigins: apiUrl, host: '127.0.0.1', port: 0 });
  websocketUrl = `ws://127.0.0.1:${await service.start()}/collaboration`;
});
test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
  if (service) await service.stop();
  if (server) await new Promise<void>((done, reject) => { server.close((error) => error ? reject(error) : done()); if ('closeAllConnections' in server) server.closeAllConnections(); });
  if (database) await database.close();
});

async function command<T>(page: Page, path: string, method: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(`${apiUrl}${path}`, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}
async function login(context: BrowserContext, token: string, errors: string[]): Promise<Page> {
  contexts.push(context);
  // The built local app defaults to port 3002. Redirect only that endpoint to
  // this fixture's actual service; native browser WebSocket frames/cookies and
  // all Hocuspocus synchronization remain unmodified.
  await context.addInitScript((url) => {
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = class extends NativeWebSocket {
      constructor(address: string | URL, protocols?: string | string[]) {
        const requested = new URL(String(address), location.href);
        super(requested.pathname === '/collaboration' ? url : address, protocols);
      }
    };
  }, websocketUrl);
  const page = await context.newPage(); page.setDefaultTimeout(15_000); page.setDefaultNavigationTimeout(15_000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(apiUrl);
  await page.getByLabel('Workspace access token').fill(token);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await expect(page.locator('#workspace-heading')).toBeVisible();
  return page;
}
async function openLive(page: Page, documentId: string) {
  await page.goto(`${apiUrl}/?engagement=eng-northstar&view=documents#document=${documentId}`);
  await expect(page.locator('.document-heading')).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Live editing', exact: true });
  await expect(toggle.or(page.getByText('Shared editing', { exact: true }))).toBeVisible();
  if (await toggle.isVisible()) await toggle.click();
  await expect(page.getByRole('textbox', { name: 'Live document content' })).toHaveAttribute('aria-readonly', 'false');
  await expect(page.getByText(/Durably saved · v\d+/)).toBeVisible();
}
async function selectText(page: Page, value: string) {
  await page.getByRole('textbox', { name: 'Live document content' }).evaluate((element, needle) => {
    element.focus();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const start = node.textContent?.indexOf(needle) ?? -1;
      if (start < 0) continue;
      const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + needle.length);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return;
    }
    throw new Error(`The expected text is not present in one rendered text span: ${needle}`);
  }, value);
  await expect(page.getByRole('button', { name: 'Suggest edit', exact: true })).toBeEnabled();
}
async function createSuggestion(page: Page, documentId: string, original: string, replacement: string, reason: string, screenshots = false): Promise<LiveDocumentProposal> {
  await selectText(page, original);
  await page.getByRole('button', { name: 'Suggest edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Suggest a text replacement' })).toBeVisible();
  await expect(dialog.locator('.suggestion-original')).toContainText(original);
  await dialog.getByRole('textbox', { name: 'Replacement text', exact: true }).fill(replacement);
  await dialog.getByRole('textbox', { name: 'Suggestion reason', exact: true }).fill(reason);
  if (screenshots) {
    await dialog.getByText('Preview replacement', { exact: true }).click();
    await page.screenshot({ path: 'artifacts/screenshots/document-proposal-create-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: 'artifacts/screenshots/document-proposal-create-mobile.png', fullPage: true });
    const recordButton = dialog.getByRole('button', { name: 'Record suggestion', exact: true });
    await recordButton.scrollIntoViewIfNeeded();
    await expect(recordButton).toBeInViewport();
    await expect(recordButton).toBeEnabled();
    await page.screenshot({ path: 'artifacts/screenshots/document-proposal-create-mobile-action.png', fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
  const recorded = page.waitForResponse((response) => response.url().endsWith(`/api/documents/${documentId}/proposals`) && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Record suggestion', exact: true }).click();
  const response = await recorded; expect(response.ok(), await response.text()).toBe(true);
  const { proposal } = await response.json() as { proposal: LiveDocumentProposal };
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId(`proposal-${proposal.id}`)).toContainText('Pending');
  return proposal;
}
async function decide(page: Page, proposal: LiveDocumentProposal, outcome: 'apply' | 'reject', reason: string): Promise<DocumentProposalDetail> {
  const card = page.getByTestId(`proposal-${proposal.id}`);
  await card.getByRole('button', { name: outcome === 'apply' ? 'Apply to draft' : 'Reject', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Suggestion decision reason', exact: true }).fill(reason);
  await dialog.getByRole('checkbox').check();
  const recorded = page.waitForResponse((response) => response.url().endsWith(`/api/document-proposals/${proposal.id}/decisions`) && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: outcome === 'apply' ? 'Confirm apply to draft' : 'Confirm rejection', exact: true }).click();
  const response = await recorded; expect(response.ok(), await response.text()).toBe(true);
  const detail = await response.json() as DocumentProposalDetail;
  await expect(page.getByRole('dialog')).toHaveCount(0);
  return detail;
}
async function currentDocument(page: Page, documentId: string): Promise<SharedDocument> {
  const response = await page.request.get(`${apiUrl}/api/documents/${documentId}`);
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json() as { document: SharedDocument }).document;
}

test('two editors durably clear all text and immediately retype without changing an accepted version', async ({ browser }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  const alex = await login(await browser.newContext(), tokens.alex, errors);
  const jordan = await login(await browser.newContext(), tokens.jordan, errors);
  const created = await command<{ document: SharedDocument }>(alex, '/api/engagements/eng-northstar/documents', 'POST', { title: 'Synthetic empty draft and immediate retyping', content: '<p></p>' });
  const documentId = created.document.id;
  await openLive(alex, documentId);
  const left = alex.getByRole('textbox', { name: 'Live document content' });
  await left.fill('A shared campaign brief.');
  await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  await openLive(jordan, documentId);
  const right = jordan.getByRole('textbox', { name: 'Live document content' });
  await expect(right).toHaveText('A shared campaign brief.');
  await right.click(); await right.press('Control+End'); await right.press('End');
  await jordan.keyboard.insertText(' Independently refined.');
  await expect(left).toHaveText('A shared campaign brief. Independently refined.');
  await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  const before = await currentDocument(alex, documentId);
  const accepted = await command<{ artifact: ArtifactVersion }>(alex, `/api/documents/${documentId}/accept`, 'POST', { expectedRevision: before.revision });

  // A real editor deletion retains empty Yjs text nodes. Its deletion-only
  // frontier must be committed and shared before either participant types again.
  await left.selectText(); await alex.keyboard.press('Backspace');
  await expect(right).toHaveText('');
  await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  const empty = await currentDocument(alex, documentId);
  expect(empty.content).toBe('<p></p>');
  expect(empty.revision).toBeGreaterThan(before.revision);
  expect(empty.durableRevision).toBe(empty.revision);
  for (const editor of [left, right]) await expect(editor).toHaveAttribute('aria-readonly', 'false');

  await alex.keyboard.insertText('The accepted brief.');
  await expect(right).toHaveText('The accepted brief.');
  await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  // Also exercise back-to-back deletion and typing without waiting for the
  // empty-state receipt: both frames share the actual persistence/room queue.
  await left.selectText(); await alex.keyboard.press('Backspace');
  await alex.keyboard.insertText('A later draft preserves acceptance.');
  await expect(right).toHaveText('A later draft preserves acceptance.');
  await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  for (const editor of [left, right]) await expect(editor).toHaveAttribute('aria-readonly', 'false');
  const final = await currentDocument(alex, documentId);
  expect(final.content).toBe('<p>A later draft preserves acceptance.</p>');
  expect(final.durableRevision).toBe(final.revision);
  expect(final.acceptedArtifactId).toBe(accepted.artifact.id);
  const retainedResponse = await alex.request.get(`${apiUrl}/api/artifacts/${accepted.artifact.id}`);
  expect(retainedResponse.ok(), await retainedResponse.text()).toBe(true);
  const retained = await retainedResponse.json() as { artifact: ArtifactVersion };
  expect(retained.artifact.body).toBe(accepted.artifact.body);
  expect(retained.artifact.digest).toBe(accepted.artifact.digest);
  expect(errors).toEqual([]);
});

test('anchored human suggestions preserve peer edits, require explicit decisions, and keep accepted versions immutable', async ({ browser }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.jordan, errors);
  const created = await command<{ document: SharedDocument }>(alex, '/api/engagements/eng-northstar/documents', 'POST', { title: `Suggested wording ${randomUUID().slice(0, 8)}`, content: '<p>Launch with clear plans and measured outcomes.</p>' });
  const documentId = created.document.id;
  const accepted = await command<{ artifact: ArtifactVersion }>(alex, `/api/documents/${documentId}/accept`, 'POST', { expectedRevision: created.document.revision });
  await openLive(alex, documentId); await openLive(jordan, documentId);
  await expect(alex.getByRole('button', { name: 'Suggest edit', exact: true })).toBeDisabled();
  const base = await currentDocument(alex, documentId);
  const proposal = await createSuggestion(alex, documentId, 'clear plans', 'practical plans', 'Use actionable wording while preserving the agreed launch outcomes.', true);
  expect(proposal.author).toEqual({ id: 'human-alex', kind: 'human' });
  expect((await currentDocument(alex, documentId)).revision).toBe(base.revision);
  await expect(jordan.getByTestId(`proposal-${proposal.id}`)).toContainText('Suggested by Alex');
  const jordanEditor = jordan.getByRole('textbox', { name: 'Live document content' });
  await jordanEditor.focus(); await jordan.keyboard.press('Control+Home'); await jordan.keyboard.insertText('Independent introduction. ');
  await expect(alex.getByRole('textbox', { name: 'Live document content' })).toContainText('Independent introduction.');
  await expect(jordan.getByText(/Durably saved · v\d+/)).toBeVisible();
  expect((await currentDocument(alex, documentId)).revision).toBeGreaterThan(proposal.baseRevision);
  const applied = await decide(jordan, proposal, 'apply', 'Keep my separate introduction and apply this exact wording improvement.');
  expect(applied.decision?.outcome).toBe('applied');
  expect(applied.application?.author).toEqual(proposal.author);
  expect(applied.application?.appliedBy).toEqual({ id: 'human-jordan', kind: 'human' });
  for (const page of [alex, jordan]) {
    await expect(page.getByRole('textbox', { name: 'Live document content' })).toHaveText('Independent introduction. Launch with practical plans and measured outcomes.');
    await expect(page.getByText(/Durably saved · v\d+/)).toBeVisible();
  }

  const stale = await createSuggestion(alex, documentId, 'measured outcomes', 'observable outcomes', 'Synthetic stale case: preserve the original selected character identities.');
  await selectText(jordan, 'measured outcomes'); await jordan.keyboard.insertText('recorded outcomes');
  await expect(alex.getByRole('textbox', { name: 'Live document content' })).toContainText('recorded outcomes');
  await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  const beforeStale = await currentDocument(alex, documentId);
  const staleDecision = await decide(alex, stale, 'apply', 'Apply only if the original selection is still valid.');
  expect(staleDecision.decision?.outcome).toBe('stale'); expect(staleDecision.application).toBeUndefined();
  expect((await currentDocument(alex, documentId)).revision).toBe(beforeStale.revision);
  await alex.locator('.suggestion-history > summary').filter({ hasText: 'Stale' }).click();
  await expect(alex.getByTestId(`proposal-${stale.id}`)).toContainText('This suggestion made no edit');

  const rejected = await createSuggestion(alex, documentId, 'practical plans', 'guesswork', 'Synthetic rejection fixture: this replacement weakens the brief.');
  const beforeReject = await currentDocument(alex, documentId);
  const rejectedDecision = await decide(jordan, rejected, 'reject', 'Keep the practical wording. This alternative does not meet the intent.');
  expect(rejectedDecision.decision?.outcome).toBe('rejected'); expect(rejectedDecision.application).toBeUndefined();
  expect((await currentDocument(alex, documentId)).revision).toBe(beforeReject.revision);
  await expect(alex.getByTestId(`proposal-${rejected.id}`)).toContainText('Rejected by Jordan');

  await alex.locator('.suggestion-history > summary').filter({ hasText: 'Applied' }).click();
  await expect(alex.getByTestId(`proposal-${proposal.id}`)).toContainText('Applied to shared draft');
  const dismiss = alex.getByRole('button', { name: 'Dismiss notification' });
  if (await dismiss.isVisible()) await dismiss.click();
  await alex.getByTestId(`proposal-${proposal.id}`).scrollIntoViewIfNeeded();
  await alex.screenshot({ path: 'artifacts/screenshots/document-proposals-history-desktop.png', fullPage: true });
  await alex.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => alex.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await alex.getByTestId(`proposal-${proposal.id}`).scrollIntoViewIfNeeded();
  await alex.screenshot({ path: 'artifacts/screenshots/document-proposals-history-mobile.png', fullPage: true });
  await alex.getByTestId(`proposal-${proposal.id}`).locator('.suggestion-decision').scrollIntoViewIfNeeded();
  await alex.screenshot({ path: 'artifacts/screenshots/document-proposals-decision-mobile.png', fullPage: true });
  const retained = await (await alex.request.get(`${apiUrl}/api/artifacts/${accepted.artifact.id}`)).json() as { artifact: ArtifactVersion };
  expect(retained.artifact.body).toBe(accepted.artifact.body); expect(retained.artifact.digest).toBe(accepted.artifact.digest);
  expect((await currentDocument(alex, documentId)).acceptedArtifactId).toBe(accepted.artifact.id);
  expect(errors).toEqual([]);
});

test('agent proposals retain their content author and a late application response cannot reopen revoked document content', async ({ browser }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.jordan, errors);
  const created = await command<{ document: SharedDocument }>(alex, '/api/engagements/eng-northstar/documents', 'POST', { title: `Agent suggestion fixture ${randomUUID().slice(0, 8)}`, content: '<p>Ship useful changes with clear ownership.</p>' });
  const documentId = created.document.id;
  await openLive(alex, documentId); await openLive(jordan, documentId);
  const agentCookie = await syntheticAgentSession(database);
  async function agentProposal(from: number, to: number, replacement: string): Promise<LiveDocumentProposal> {
    const session = (await alex.context().cookies(apiUrl)).find((cookie) => cookie.name === 'coform_session')!;
    const stateResponse = await fetch(`${apiUrl}/api/internal/documents/${documentId}/state`, { headers: { Authorization: `Bearer ${serviceToken}`, 'x-coform-session': session.value }, signal: AbortSignal.timeout(10_000) });
    expect(stateResponse.status).toBe(200);
    const state = await stateResponse.json() as CanonicalDocumentState;
    const response = await fetch(`${apiUrl}/api/documents/${documentId}/proposals`, {
      method: 'POST', headers: { Cookie: agentCookie, Origin: apiUrl, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify(proposalInput(state, from, to, replacement, 'Explicit synthetic agent proposal fixture; no model or provider was invoked.')), signal: AbortSignal.timeout(10_000),
    });
    const result = await response.json() as { proposal: LiveDocumentProposal };
    expect(response.status, JSON.stringify(result)).toBe(201);
    return result.proposal;
  }
  const proposal = await agentProposal(5, 19, 'reliable changes');
  expect(proposal.author).toEqual({ id: 'agent-analyst', kind: 'agent' });
  const card = jordan.getByTestId(`proposal-${proposal.id}`);
  await expect(card).toContainText(/Suggested by .* · Agent/);
  const before = await currentDocument(alex, documentId);
  expect(before.contributors?.map((actor) => actor.id)).not.toContain('human-jordan');
  const applied = await decide(jordan, proposal, 'apply', 'Use this exact agent wording; record me as the human applying it.');
  expect(applied.application?.author).toEqual(proposal.author);
  expect(applied.application?.appliedBy).toEqual({ id: 'human-jordan', kind: 'human' });
  await expect(jordan.getByRole('textbox', { name: 'Live document content' })).toHaveText('Ship reliable changes with clear ownership.');
  await expect(alex.getByRole('textbox', { name: 'Live document content' })).toHaveText('Ship reliable changes with clear ownership.');
  await expect(jordan.getByText(/Durably saved · v\d+/)).toBeVisible();
  const after = await currentDocument(alex, documentId);
  expect(after.updatedBy).toEqual(proposal.author);
  expect(after.contributors?.map((actor) => actor.id)).toContain('agent-analyst');
  expect(after.contributors?.map((actor) => actor.id)).not.toContain('human-jordan');
  expect(after.appliedProposalIds).toContain(proposal.id);
  await jordan.locator('.suggestion-history > summary').filter({ hasText: 'Applied' }).click();
  await expect(card).toContainText(/Content author: .* · Agent/);
  await expect(card).toContainText('Applied by Jordan');
  const dismiss = jordan.getByRole('button', { name: 'Dismiss notification' });
  if (await dismiss.isVisible()) await dismiss.click();
  await card.scrollIntoViewIfNeeded();
  await jordan.screenshot({ path: 'artifacts/screenshots/document-proposal-agent-attribution.png', fullPage: true });

  const plain = 'Ship reliable changes with clear ownership.';
  const privateReplacement = `Private replacement ${randomUUID()}`;
  const pending = await agentProposal(plain.indexOf('clear ownership'), plain.indexOf('clear ownership') + 'clear ownership'.length, privateReplacement);
  const pendingCard = jordan.getByTestId(`proposal-${pending.id}`);
  await pendingCard.getByRole('button', { name: 'Apply to draft', exact: true }).click();
  const dialog = jordan.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Suggestion decision reason', exact: true }).fill('Exercise the real committed-response boundary before access is revoked.');
  await dialog.getByRole('checkbox').check();
  let commitDone!: () => void; let releaseResponse!: () => void;
  const committed = new Promise<void>((done) => { commitDone = done; });
  const released = new Promise<void>((done) => { releaseResponse = done; });
  await jordan.route(`**/api/document-proposals/${pending.id}/decisions`, async (route) => {
    const response = await route.fetch(); expect(response.status()).toBe(200);
    commitDone(); await released; await route.fulfill({ response });
  });
  const lateResponse = jordan.waitForResponse((response) => response.url().endsWith(`/api/document-proposals/${pending.id}/decisions`) && response.request().method() === 'POST');
  try {
    await dialog.getByRole('button', { name: 'Confirm apply to draft', exact: true }).click();
    await committed;
    await command(alex, '/api/memberships/membership-jordan', 'DELETE', { expectedRevision: 1 });
    await expect(jordan.getByRole('dialog')).toHaveCount(0);
    await expect(jordan.getByRole('textbox', { name: 'Live document content' })).toHaveCount(0);
    releaseResponse();
    expect((await lateResponse).ok()).toBe(true);
    await (await lateResponse).finished();
    await expect(jordan.getByRole('alert')).toBeVisible();
    expect(await jordan.locator('body').textContent()).not.toContain(privateReplacement);
    await expect(jordan.getByRole('dialog')).toHaveCount(0);
    const retained = await (await alex.request.get(`${apiUrl}/api/document-proposals/${pending.id}`)).json() as DocumentProposalDetail;
    expect(retained.decision?.outcome).toBe('applied');
    expect((await currentDocument(alex, documentId)).appliedProposalIds?.filter((id) => id === pending.id)).toHaveLength(1);
  } finally { releaseResponse(); }
  expect(errors).toEqual([]);
});
