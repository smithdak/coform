import { test, expect, type BrowserContext, type Page, type Request as BrowserRequest } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../apps/api/src/app.js';
import { createRealtimeService } from '../apps/realtime/src/application.js';
import { createDatabase, type Database } from '../packages/persistence/src/index.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';
import type { ArtifactVersion, BudgetProjection, DocumentRun, MessageRevision, SharedDocument, WorkItem } from '../packages/contracts/src/index.js';

// Actual isolated API, collaboration and Chromium. Setup uses an explicitly
// synthetic ordinary runner checkpoint through the existing service protocol;
// no model, agent login, fabricated linkage row or installed state is used.
const tokens = { alex: 'discussion-alex-fixture-token-123456', jordan: 'discussion-jordan-fixture-token-123456', morgan: 'discussion-morgan-fixture-token-123456' };
const channelId = 'channel-discovery';
const channelPath = '/api/channels/' + channelId + '/messages';
let database: Database; let server: ServerType; let app: Awaited<ReturnType<typeof createApp>> | undefined;
let realtime: ReturnType<typeof createRealtimeService>; let apiUrl: string; let websocketUrl: string; let serviceToken: string;
const contexts: BrowserContext[] = []; const releases: (() => void)[] = [];
let saveHold: { documentId: string; entered: boolean; released: Promise<void> } | undefined;
function gate() { let release!: () => void; const promise = new Promise<void>(done => { release = done; }); releases.push(release); return { promise, release }; }

test.beforeEach(async () => {
  test.setTimeout(90000); database = await createDatabase(); serviceToken = randomUUID(); saveHold = undefined;
  server = await new Promise<ServerType>(done => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
      const hold = saveHold;
      if (hold && request.method === 'PUT' && new URL(request.url).pathname === `/api/internal/documents/${hold.documentId}/state`) { hold.entered = true; await hold.released; }
      return app ? app.fetch(request) : new Response('Starting', { status: 503 });
    } }, () => done(running));
  });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('The isolated API did not listen');
  apiUrl = 'http://127.0.0.1:' + address.port;
  app = await createApp({ database, serviceToken, webOrigin: apiUrl,
    sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan', [tokens.morgan]: 'human-morgan' },
    webDistDir: resolve(dirname(fileURLToPath(import.meta.url)), '../apps/web/dist'),
    providersConfigured: true, executionLimits: { limitMinor: 1000, providerReservationMinor: 50 },
  });
  realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: apiUrl, host: '127.0.0.1', port: 0 });
  websocketUrl = `ws://127.0.0.1:${await realtime.start()}/collaboration`;
});
test.afterEach(async () => {
  for (const release of releases.splice(0)) release();
  for (const context of contexts.splice(0)) await context.close();
  await realtime?.stop();
  if (server) await new Promise<void>((done, reject) => { server.close(error => error ? reject(error) : done()); if ('closeAllConnections' in server) server.closeAllConnections(); });
  await database?.close(); app = undefined;
});
async function login(context: BrowserContext, token: string, errors: string[]) {
  contexts.push(context);
  await context.addInitScript(url => {
    const Original = window.WebSocket;
    window.WebSocket = class extends Original { constructor(address: string | URL, protocols?: string | string[]) { super(new URL(String(address), location.href).pathname === '/collaboration' ? url : address, protocols); } };
  }, websocketUrl);
  const page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(apiUrl); await page.getByLabel('Workspace access token').fill(token); await page.getByRole('button', { name: 'Enter workspace' }).click();
  await expect(page.getByRole('tab', { name: /^Documents/ })).toBeVisible(); return page;
}
async function command<T>(page: Page, path: string, method: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(apiUrl + path, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
  expect(response.ok(), await response.text()).toBe(true); return response.json() as Promise<T>;
}
async function read<T>(page: Page, path: string): Promise<T> { const response = await page.request.get(apiUrl + path); expect(response.ok(), await response.text()).toBe(true); return response.json() as Promise<T>; }
async function internal<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(apiUrl + '/api/internal' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + serviceToken, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  expect(response.ok, await response.clone().text()).toBe(true); return response.json() as Promise<T>;
}
async function workRecord(page: Page, id: string) { return (await read<{ workItems: WorkItem[] }>(page, '/api/engagements/eng-northstar')).workItems.find(work => work.id === id)!; }
async function prepareSeed(page: Page, fromReply = false) {
  const stamp = randomUUID().slice(0, 8);
  const { message: root } = await command<{ message: MessageRevision }>(page, channelPath, 'POST', { body: `Original private discussion ${stamp}: keep the campaign meaning clear.` });
  const origin = fromReply ? (await command<{ message: MessageRevision }>(page, channelPath, 'POST', { threadId: root.id, body: 'Pinned reply v1: retain the original editorial review.' })).message : root;
  const { workItem: created } = await command<{ workItem: WorkItem }>(page, '/api/engagements/eng-northstar/work-items', 'POST', { title: `Linked discussion document work ${stamp}`, objective: 'Prepare a draft from the exact discussion and explicitly accepted condition.', assigneeId: 'agent-analyst', sourceMessageId: origin.id, sourceMessageRevision: origin.revision });
  const condition = await selectAcceptedRequirement(async (path, method, body) => {
    const result = await page.request.fetch(apiUrl + path, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
    return new Response(await result.text(), { status: result.status() });
  }, created);
  const { workItem: ready } = await command<{ workItem: WorkItem }>(page, '/api/work-items/' + created.id, 'PATCH', { expectedRevision: condition.workItem.revision, status: 'ready' });
  const { run } = await internal<{ run: DocumentRun }>('/runs', { workItemId: ready.id, expectedRevision: ready.revision });
  const workerId = 'synthetic-discussion-fixture';
  await internal('/runs/' + run.id + '/dispatch', { fencingGeneration: run.fencingGeneration, workerId });
  return { root, origin, created, run, workerId, stamp };
}
async function finishSeed(page: Page, prepared: Awaited<ReturnType<typeof prepareSeed>>) {
  const { root, origin, created, run, workerId, stamp } = prepared;
  const output = await internal<{ document: SharedDocument; artifact: ArtifactVersion }>('/runs/' + run.id + '/checkpoint', {
    fencingGeneration: run.fencingGeneration, workerId, status: 'verifying', summary: 'Explicit synthetic preparation for linked discussion verification.',
    runtime: 'synthetic-discussion-fixture', usage: { costMinor: null }, artifact: { title: `Discussion-linked campaign draft ${stamp}`, body: 'A shared campaign draft for editorial review.' },
  });
  const { artifact: accepted } = await command<{ artifact: ArtifactVersion }>(page, '/api/documents/' + output.document.id + '/accept', 'POST', { expectedRevision: output.document.revision });
  return { ...output, accepted, root, origin, work: await workRecord(page, created.id) };
}
async function seed(page: Page, fromReply = false) { return finishSeed(page, await prepareSeed(page, fromReply)); }
async function openLive(page: Page, id: string) {
  await page.goto(`${apiUrl}/?engagement=eng-northstar&view=documents#document=${id}`);
  const toggle = page.getByRole('button', { name: 'Live editing', exact: true });
  await expect(toggle.or(page.getByText('Shared editing', { exact: true }))).toBeVisible(); if (await toggle.isVisible()) await toggle.click();
  await expect(page.getByRole('textbox', { name: 'Live document content' })).toHaveAttribute('aria-readonly', 'false');
  await expect(page.getByText(/Durably saved · v\d+/)).toBeVisible();
}
const pane = (page: Page) => page.getByRole('complementary', { name: 'Document discussion', exact: true });
async function openDiscussion(page: Page) { await page.getByRole('button', { name: 'Open discussion', exact: true }).click(); await expect(pane(page)).toBeVisible(); }
async function rememberEditor(page: Page) { await page.getByRole('textbox', { name: 'Live document content' }).evaluate(element => { (window as unknown as Record<string, unknown>)['discussionEditorIdentity'] = element; }); }
async function sameEditor(page: Page) { expect(await page.getByRole('textbox', { name: 'Live document content' }).evaluate(element => (window as unknown as Record<string, unknown>)['discussionEditorIdentity'] === element)).toBe(true); }
function completedRequest(page: Page, path: string, method: string) {
  return new Promise<'finished' | 'aborted'>(resolve => {
    const matches = (request: BrowserRequest) => request.url().endsWith(path) && request.method() === method;
    const remove = () => { page.off('requestfinished', finished); page.off('requestfailed', failed); };
    const finished = (request: BrowserRequest) => { if (matches(request)) { remove(); resolve('finished'); } };
    const failed = (request: BrowserRequest) => { if (matches(request)) { remove(); expect(request.failure()?.errorText).toMatch(/ABORTED|CANCELLED/); resolve('aborted'); } };
    page.on('requestfinished', finished); page.on('requestfailed', failed);
  });
}
async function renderPendingResponses(page: Page) {
  await page.evaluate(async () => { await Promise.resolve(); await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))); });
}

test('two people keep one attributed thread beside a shared live draft without changing its work or accepted version', async ({ browser }) => {
  const errors: string[] = []; const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.jordan, errors);
  const fixture = await seed(alex); await openLive(alex, fixture.document.id); await openLive(jordan, fixture.document.id);
  expect(fixture.work.customerAcceptance).toBe('pending'); expect(fixture.work.status).toBe('verifying');
  const budget = await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget');
  await rememberEditor(alex); await openDiscussion(alex); await openDiscussion(jordan);
  await expect(pane(alex)).toContainText(fixture.root.body); await expect(pane(jordan)).toContainText(fixture.root.body);
  const reply = 'Human discussion reply while a colleague edits the same draft.';
  await pane(alex).getByRole('textbox', { name: 'Write a reply' }).fill(reply);
  await pane(alex).getByRole('button', { name: 'Send message', exact: true }).click();
  await jordan.getByRole('textbox', { name: 'Live document content' }).fill('A human-refined shared campaign draft.');
  for (const page of [alex, jordan]) { await expect(pane(page)).toContainText(reply); await expect(page.getByRole('textbox', { name: 'Live document content' })).toHaveText('A human-refined shared campaign draft.'); await expect(page.getByText(/Durably saved · v\d+/)).toBeVisible(); }
  await sameEditor(alex);
  const messages = await read<{ messages: MessageRevision[] }>(alex, channelPath); const sent = messages.messages.filter(message => message.body === reply);
  expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ channelId, threadId: fixture.root.id, author: { id: 'human-alex', kind: 'human' } });
  expect(await workRecord(alex, fixture.work.id)).toEqual(fixture.work);
  expect((await read<{ artifact: ArtifactVersion }>(alex, '/api/artifacts/' + fixture.accepted.id)).artifact).toEqual(fixture.accepted);
  expect((await read<{ document: SharedDocument }>(alex, '/api/documents/' + fixture.document.id)).document.acceptedArtifactId).toBe(fixture.accepted.id);
  expect((await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget')).budget).toEqual(budget.budget);
  await alex.screenshot({ path: 'artifacts/screenshots/document-discussion-desktop.png', fullPage: true });
  await alex.getByRole('tab', { name: 'Conversation', exact: true }).click(); await expect(pane(alex)).toHaveCount(0);
  await alex.getByRole('button', { name: 'discovery', exact: true }).click();
  const message = alex.locator('.message').filter({ hasText: fixture.root.body }); await message.getByRole('button', { name: /1 reply/ }).click();
  await expect(message).toContainText(reply); expect(errors).toEqual([]);
});

test('a reply-origin document shows the current discussion and exact pinned historical message separately', async ({ browser }) => {
  const errors: string[] = []; const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const fixture = await seed(alex, true); await openLive(alex, fixture.document.id); await openDiscussion(alex);
  await expect(pane(alex)).toContainText(fixture.root.body); await expect(alex.getByTestId('discussion-origin-message')).toContainText(fixture.origin.body);
  const currentBody = 'Current reply v2: discuss the revised editorial detail.';
  await command(alex, '/api/messages/' + fixture.origin.id, 'PUT', { expectedRevision: fixture.origin.revision, body: currentBody });
  await expect(alex.getByTestId('discussion-origin-message')).toContainText(currentBody);
  await expect(pane(alex)).toContainText('This work still uses v1');
  await pane(alex).getByRole('button', { name: 'View source revision', exact: true }).click();
  await expect(alex.getByTestId('discussion-source-revision')).toContainText(fixture.origin.body);
  await expect(alex.getByTestId('discussion-source-revision')).not.toContainText(currentBody);
  expect((await workRecord(alex, fixture.work.id)).origin).toEqual(fixture.work.origin);
  expect((await read<{ artifact: ArtifactVersion }>(alex, '/api/artifacts/' + fixture.accepted.id)).artifact).toEqual(fixture.accepted);
  await alex.screenshot({ path: 'artifacts/screenshots/document-discussion-source-history.png', fullPage: true }); expect(errors).toEqual([]);
});

for (const phase of ['before authorization', 'after commit'] as const) test(`revocation hides discussion and delayed responses ${phase} cannot restore it`, async ({ browser }) => {
  const errors: string[] = []; const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.jordan, errors);
  const fixture = await seed(alex); await openLive(jordan, fixture.document.id); await openDiscussion(jordan);
  const wait = gate(); const sendHandled = gate(); const historyHandlers: Promise<void>[] = []; let sendEntered = false; let historyEntered = false;
  const historyPath = '/api/messages/' + fixture.origin.id + '/revisions';
  const historyCompletion = completedRequest(jordan, historyPath, 'GET');
  await jordan.route('**' + historyPath, route => {
    const handling = (async () => { const response = await route.fetch(); expect(response.status()).toBe(200); historyEntered = true; await wait.promise; await route.fulfill({ response }); })();
    historyHandlers.push(handling); return handling;
  });
  await pane(jordan).getByRole('button', { name: 'View source revision', exact: true }).click();
  await expect.poll(() => historyEntered).toBe(true);
  const text = 'Delayed private discussion reply ' + phase;
  const replyCompletion = completedRequest(jordan, channelPath, 'POST');
  await jordan.route('**' + channelPath, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    try {
      const response = phase === 'after commit' ? await route.fetch() : undefined;
      if (response) expect(response.status()).toBe(201);
      sendEntered = true; await wait.promise;
      await route.fulfill({ response: response ?? await route.fetch() });
    } finally { sendHandled.release(); }
  });
  const replyResponse = jordan.waitForResponse(response => response.url().endsWith(channelPath) && response.request().method() === 'POST');
  await pane(jordan).getByRole('textbox', { name: 'Write a reply' }).fill(text); await pane(jordan).getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => sendEntered).toBe(true);
  await command(alex, '/api/memberships/membership-jordan', 'DELETE', { expectedRevision: 1 });
  await expect(pane(jordan)).toHaveCount(0); await expect(jordan.getByRole('textbox', { name: 'Live document content' })).toHaveCount(0);
  wait.release(); expect((await replyResponse).status()).toBe(phase === 'after commit' ? 201 : 403);
  expect(await replyCompletion).toBe('finished'); await historyCompletion;
  await Promise.all([...historyHandlers, sendHandled.promise]); await renderPendingResponses(jordan);
  await expect(pane(jordan)).toHaveCount(0); await expect(jordan.getByTestId('discussion-source-revision')).toHaveCount(0);
  await expect(jordan.getByText(fixture.root.body, { exact: true })).toHaveCount(0); await expect(jordan.getByText(text, { exact: true })).toHaveCount(0);
  const documentsTab = jordan.getByRole('tab', { name: /^Documents/ });
  if (await documentsTab.isVisible()) { await documentsTab.click(); await renderPendingResponses(jordan); await expect(pane(jordan)).toHaveCount(0); }
  expect((await jordan.request.get(apiUrl + channelPath)).status()).toBe(403); expect((await jordan.request.get(apiUrl + historyPath)).status()).toBe(403);
  const messages = await read<{ messages: MessageRevision[] }>(alex, channelPath);
  expect(messages.messages.filter(message => message.body === text)).toHaveLength(phase === 'after commit' ? 1 : 0);
  expect((await workRecord(alex, fixture.work.id)).origin).toEqual(fixture.work.origin);
  expect((await read<{ artifact: ArtifactVersion }>(alex, '/api/artifacts/' + fixture.accepted.id)).artifact).toEqual(fixture.accepted); expect(errors).toEqual([]);
});

test('pane changes preserve a pending live edit, and mobile replies retain drafts across navigation', async ({ browser }) => {
  const errors: string[] = []; const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const fixture = await seed(alex); await openLive(alex, fixture.document.id); await rememberEditor(alex);
  const waiting = gate(); saveHold = { documentId: fixture.document.id, entered: false, released: waiting.promise };
  await alex.getByRole('textbox', { name: 'Live document content' }).fill('Pending edit remains attached to the same shared document.');
  await expect.poll(() => saveHold?.entered).toBe(true); await expect(alex.getByText('Changes pending durable save', { exact: true })).toBeVisible();
  await openDiscussion(alex); await sameEditor(alex); await alex.setViewportSize({ width: 390, height: 844 });
  await sameEditor(alex); await pane(alex).getByRole('button', { name: 'Close discussion' }).click();
  await expect(alex.getByRole('button', { name: 'Open discussion', exact: true })).toBeFocused(); await sameEditor(alex);
  await expect(alex.getByRole('textbox', { name: 'Live document content' })).toHaveText('Pending edit remains attached to the same shared document.');
  waiting.release(); saveHold = undefined; await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  await openDiscussion(alex); await expect.poll(() => alex.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const reply = pane(alex).getByRole('textbox', { name: 'Write a reply' }); await reply.fill('Keyboard reply from the mobile discussion.');
  let posts = 0;
  const countPosts = (request: BrowserRequest) => { if (request.method() === 'POST' && request.url().endsWith(channelPath)) posts++; };
  alex.on('request', countPosts);
  // Composition confirmation is not a send shortcut. Exercise both the modern
  // browser signal and the legacy IME key code against the mounted real composer.
  await reply.evaluate(element => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }));
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, keyCode: 229, bubbles: true, cancelable: true }));
  });
  await renderPendingResponses(alex); expect(posts).toBe(0);
  await expect(reply).toHaveValue('Keyboard reply from the mobile discussion.');
  await reply.press('Control+Enter');
  await expect(pane(alex)).toContainText('Keyboard reply from the mobile discussion.'); await expect(reply).toHaveValue('');
  expect(posts).toBe(1); alex.off('request', countPosts);
  await pane(alex).getByRole('button', { name: 'Close discussion' }).scrollIntoViewIfNeeded();
  await alex.screenshot({ path: 'artifacts/screenshots/document-discussion-mobile.png', fullPage: true });
  const retainedDraft = 'Unsent reply stays bound to this originating thread.';
  await reply.fill(retainedDraft);
  await pane(alex).getByRole('button', { name: 'Close discussion' }).click(); await expect(pane(alex)).toHaveCount(0);
  await openDiscussion(alex); await expect(pane(alex).getByRole('textbox', { name: 'Write a reply' })).toHaveValue(retainedDraft); await sameEditor(alex);
  await alex.getByRole('tab', { name: 'Conversation', exact: true }).click(); await expect(pane(alex)).toHaveCount(0);
  await alex.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await alex.getByRole('dialog', { name: 'Workspace navigation', exact: true }).getByRole('button', { name: 'discovery', exact: true }).click();
  await expect(alex.getByRole('heading', { name: 'discovery', exact: true })).toBeVisible();
  const originatingMessage = alex.locator('.message').filter({ hasText: fixture.root.body });
  await originatingMessage.getByRole('button', { name: /1 reply/ }).click();
  await expect(originatingMessage.getByRole('textbox', { name: 'Write a reply' })).toHaveValue(retainedDraft);
  await alex.getByRole('tab', { name: /^Documents/ }).click(); await sameEditor(alex);
  await openDiscussion(alex); await expect(pane(alex).getByRole('textbox', { name: 'Write a reply' })).toHaveValue(retainedDraft);
  await pane(alex).getByRole('button', { name: 'Close discussion' }).click(); await sameEditor(alex);
  expect((await read<{ messages: MessageRevision[] }>(alex, channelPath)).messages.filter(message => message.body === retainedDraft)).toHaveLength(0);
  const { document: standalone } = await command<{ document: SharedDocument }>(alex, '/api/engagements/eng-northstar/documents', 'POST', { title: 'Standalone document without a thread', content: '<p>No conversation link is inferred.</p>' });
  await openLive(alex, standalone.id); await expect(pane(alex)).toHaveCount(0);
  await expect(alex.getByRole('button', { name: 'Open discussion', exact: true })).toHaveCount(0); await expect(alex.getByText('This document has no linked discussion.', { exact: true })).toHaveCount(0);
  await expect(alex.getByText('Keyboard reply from the mobile discussion.', { exact: true })).toHaveCount(0); expect(errors).toEqual([]);
});

test('a successful reply delayed across a document switch cannot clear a different thread draft', async ({ browser }) => {
  const errors: string[] = []; const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  // Dispatch both admitted fixtures while the account permits new invocations,
  // then settle both with unknown cost. No provider receipt is fabricated.
  const firstPrepared = await prepareSeed(alex); const secondPrepared = await prepareSeed(alex);
  const first = await finishSeed(alex, firstPrepared); const second = await finishSeed(alex, secondPrepared);
  const initial = await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget');
  expect(initial.budget).toMatchObject({ consumedRuntimeSeconds: 240, consumedGenerations: 2, activeReservations: 0, reservedMinor: 100, unknownUsage: true });
  await openLive(alex, first.document.id); await openDiscussion(alex);
  const wait = gate(); const handled = gate(); let committed = false;
  const firstReply = 'This delayed reply belongs only to the first document thread.';
  await alex.route('**' + channelPath, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    try { const response = await route.fetch(); expect(response.status()).toBe(201); committed = true; await wait.promise; await route.fulfill({ response }); }
    finally { handled.release(); }
  });
  const completion = completedRequest(alex, channelPath, 'POST');
  await pane(alex).getByRole('textbox', { name: 'Write a reply' }).fill(firstReply); await pane(alex).getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => committed).toBe(true);
  await alex.getByRole('button', { name: 'Back to documents', exact: true }).click(); await expect(pane(alex)).toHaveCount(0);
  await alex.getByRole('button').filter({ has: alex.getByRole('heading', { name: second.document.title, exact: true }) }).click();
  await expect(alex.getByRole('heading', { name: second.document.title, exact: true })).toBeVisible();
  await openDiscussion(alex); await expect(pane(alex)).toContainText(second.root.body); await expect(pane(alex)).not.toContainText(first.root.body);
  const secondDraft = 'Keep this unsent draft in the second thread.';
  const composer = pane(alex).getByRole('textbox', { name: 'Write a reply' }); await composer.fill(secondDraft);
  wait.release(); expect(await completion).toBe('finished'); await handled.promise; await renderPendingResponses(alex);
  await expect(composer).toHaveValue(secondDraft); await expect(pane(alex)).not.toContainText(firstReply);
  await alex.getByRole('button', { name: 'Back to documents', exact: true }).click();
  await alex.getByRole('button').filter({ has: alex.getByRole('heading', { name: first.document.title, exact: true }) }).click();
  await openDiscussion(alex); await expect(pane(alex).getByRole('textbox', { name: 'Write a reply' })).toHaveValue('');
  await expect(pane(alex)).toContainText(firstReply);
  await alex.getByRole('button', { name: 'Back to documents', exact: true }).click();
  await alex.getByRole('button').filter({ has: alex.getByRole('heading', { name: second.document.title, exact: true }) }).click();
  await openDiscussion(alex); await expect(pane(alex).getByRole('textbox', { name: 'Write a reply' })).toHaveValue(secondDraft);
  const messages = await read<{ messages: MessageRevision[] }>(alex, channelPath);
  const sent = messages.messages.filter(message => message.body === firstReply); expect(sent).toHaveLength(1); expect(sent[0]!.threadId).toBe(first.root.id);
  expect(messages.messages.filter(message => message.body === secondDraft)).toHaveLength(0);
  expect((await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget')).budget).toEqual(initial.budget);
  for (const fixture of [first, second]) {
    expect(await workRecord(alex, fixture.work.id)).toEqual(fixture.work);
    expect((await read<{ artifact: ArtifactVersion }>(alex, '/api/artifacts/' + fixture.accepted.id)).artifact).toEqual(fixture.accepted);
    expect((await read<{ document: SharedDocument }>(alex, '/api/documents/' + fixture.document.id)).document.acceptedArtifactId).toBe(fixture.accepted.id);
  }
  expect(errors).toEqual([]);
});
