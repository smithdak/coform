import { openWorkspaceChannel, openWorkspaceView } from './workspace-navigation';
import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string } };

async function signIn(page: Page) {
  await page.goto('/?engagement=eng-northstar&view=overview');
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Conversation');
}

test('keyboard search opens authorized documents and work, and document filters recover from no results', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page);
  await expect(page.getByRole('complementary', { name: 'Engagement context' })).toHaveCount(0);
  const response = await page.request.get('/api/engagements/eng-northstar');
  expect(response.ok()).toBe(true);
  const state = await response.json() as { documents: Array<{ id: string; title: string }>; workItems: Array<{ id: string; title: string }> };
  const document = state.documents.find((item) => item.id === 'document-brief')!;
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await page.keyboard.press('Control+k');
  const search = page.getByRole('combobox', { name: 'Search tasks, documents, and channels' });
  await expect(search).toBeFocused();
  await search.fill(document.title);
  await expect(page.getByRole('option', { name: new RegExp(document.title) })).toHaveCount(1);
  await search.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('region', { name: `Document: ${document.title}`, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: document.title, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Suggest edit', exact: true })).toContainText('Suggest edit');
  await expect(page.getByRole('button', { name: 'Ask agent', exact: true })).toContainText('Ask agent');
  await expect(page).toHaveURL(new RegExp(`#document=${document.id}$`));
  await page.getByRole('button', { name: 'Back to documents' }).click();
  expect(dialogs).toEqual([]);
  const librarySearch = page.getByRole('searchbox', { name: 'Search documents' });
  await librarySearch.fill(`no-document-${randomUUID()}`);
  await expect(page.getByRole('heading', { name: 'No documents match' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await librarySearch.fill(document.title);
  await expect(page.locator('.document-card')).toHaveCount(1);
  await page.keyboard.press('Control+k');
  const work = state.workItems.find((item) => item.id === 'work-discover') ?? state.workItems[0]!;
  await search.fill(work.title);
  await search.press('Enter');
  await expect(page.getByRole('complementary', { name: 'Work details' })).toContainText(work.title);
  await page.getByRole('button', { name: 'Close work details' }).click();
  await page.getByRole('button', { name: 'Collapse navigation' }).click();
  await expect(page.getByRole('button', { name: 'Expand navigation' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand navigation' }).click();
  await expect(page.getByRole('button', { name: 'Search this client' })).toBeVisible();
});

test('task naming stays consistent and My work retains links that open another tab', async ({ page, context }) => {
  await signIn(page);
  await openWorkspaceView(page, 'Board');
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Team tasks', exact: true })).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Search tasks', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'New task', exact: true });
  await expect(create.getByRole('textbox', { name: 'Task title', exact: true })).toBeFocused();
  await expect(create.getByRole('button', { name: 'Create task', exact: true })).toBeDisabled();
  await create.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: 'Search this client', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Search tasks, documents, and channels', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await openWorkspaceView(page, 'Work');
  let releaseCatalog!: () => void;
  const catalogHeld = new Promise<void>(resolve => { releaseCatalog = resolve; });
  let catalogRead = false;
  const catalogPath = '**/api/engagements/eng-northstar/harness/catalog';
  await page.route(catalogPath, async route => {
    const response = await route.fetch();
    catalogRead = true;
    await catalogHeld;
    await route.fulfill({ response });
  });
  try {
    await page.goto('/?engagement=eng-northstar&view=work#sessions=all');
    await expect(page.getByRole('heading', { name: 'All sessions', exact: true })).toBeFocused();
    await expect(page.getByRole('searchbox', { name: 'Search sessions', exact: true })).toBeVisible();
    await expect.poll(() => catalogRead).toBe(true);
    await page.getByRole('button', { name: 'New session', exact: true }).click();
    await expect(page.getByText('Loading session options…', { exact: true })).toBeVisible();
    releaseCatalog();
    await expect(page.getByRole('textbox', { name: 'Opening prompt', exact: true })).toBeFocused();
    await expect(page.getByRole('textbox', { name: 'Opening prompt', exact: true })).toBeInViewport();
  } finally { releaseCatalog(); await page.unroute(catalogPath); }
  await expect(page.getByText('Prepare a private session, then review and send your opening prompt.', { exact: true })).toBeVisible();
  const anotherTab = context.waitForEvent('page');
  await page.getByRole('navigation', { name: 'Workspace pages', exact: true }).getByRole('link', { name: 'Engineering & builds', exact: true }).click({ modifiers: ['Control'] });
  const builds = await anotherTab;
  try {
    await expect(builds.locator('#workspace-heading')).toHaveText('Engineering & builds');
    await expect(page.locator('#workspace-heading')).toHaveText('My work');
    await expect(builds.locator('.private-pill')).toHaveCount(0);
  } finally { await builds.close(); }
});

test('conversation drafts survive tabs and channels, send once, and clear on sign-out', async ({ page }) => {
  await signIn(page);
  await openWorkspaceChannel(page, 'general');
  const composer = page.getByRole('textbox', { name: 'Message general', exact: true });
  const draft = `UX conversation ${randomUUID()}`;
  await composer.fill(draft);
  await openWorkspaceView(page, 'Board');
  await openWorkspaceView(page, 'Conversation');
  await expect(composer).toHaveValue(draft);
  await openWorkspaceChannel(page, 'design');
  await expect(page.getByRole('textbox', { name: 'Message design', exact: true })).toHaveValue('');
  await openWorkspaceChannel(page, 'general');
  await expect(composer).toHaveValue(draft);
  await composer.press('Control+Enter');
  await expect(composer).toHaveValue('');
  await expect(page.locator('.message-text').filter({ hasText: draft })).toHaveCount(1);
  await expect(page.locator('.message-text').filter({ hasText: draft })).toBeInViewport();
  await composer.fill('A private unsent draft to discard on sign-out.');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceChannel(page, 'general');
  await expect(composer).toHaveValue('');
});

test('mobile navigation keeps keyboard focus inside, restores it, and the library fits the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const open = page.getByRole('button', { name: 'Open navigation' });
  await open.click();
  const navigation = page.getByRole('dialog', { name: 'Workspace navigation' });
  await expect(navigation).toBeVisible();
  const firstControl = navigation.getByRole('button', { name: 'Close navigation', exact: true });
  await expect(firstControl).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(firstControl).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(navigation).toHaveCount(0);
  await expect(open).toBeFocused();
  await openWorkspaceView(page, 'Documents');
  await expect(page.getByRole('searchbox', { name: 'Search documents' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'artifacts/screenshots/ux-library-mobile-verified.png' });
});

test('a committed message with a lost response retries the same command exactly once after navigation', async ({ page }) => {
  await signIn(page);
  await openWorkspaceChannel(page, 'general');
  const message = `UX lost-response message ${randomUUID()}`;
  const keys: string[] = [];
  let messagePath = '';
  await page.route('**/api/channels/*/messages', async (route) => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    keys.push(route.request().headers()['idempotency-key']!);
    messagePath = new URL(route.request().url()).pathname;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    if (keys.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });
  const composer = page.getByRole('textbox', { name: 'Message general', exact: true });
  await composer.fill(message);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByText(/Delivery isn’t confirmed/)).toBeVisible();
  await expect(composer).toHaveAttribute('readonly');
  await openWorkspaceView(page, 'Board');
  await openWorkspaceView(page, 'Conversation');
  await expect(composer).toHaveValue(message);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(composer).toHaveValue('');
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  const state = await (await page.request.get(messagePath)).json() as { messages: Array<{ body: string }> };
  expect(state.messages.filter((item) => item.body === message)).toHaveLength(1);
});

test('conversation resizing preserves latest-message following and an intentional reading position', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page);
  await openWorkspaceChannel(page, 'general');
  const stream = page.locator('.conversation-scroll');
  await expect(stream.locator('.message').last()).toBeVisible();
  const distance = () => stream.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
  await expect.poll(distance).toBeLessThanOrEqual(2);
  await expect.poll(() => stream.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(distance).toBeLessThanOrEqual(2);
  await expect(page.getByRole('button', { name: /Jump to latest/ })).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(distance).toBeLessThanOrEqual(2);
  await stream.evaluate((element) => { element.scrollTop = 0; });
  await expect(page.getByRole('button', { name: /Jump to latest/ })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: /Jump to latest/ })).toBeVisible();
  expect(await distance()).toBeGreaterThan(100);
  await page.getByRole('button', { name: /Jump to latest/ }).click();
  await expect.poll(distance).toBeLessThanOrEqual(2);
});

test('mobile mention menu fits a touch viewport and supports keyboard selection without sending', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await signIn(page);
    const composer = page.locator('.composer textarea').first();
    const mention = page.getByRole('button', { name: 'Mention a person or agent' });
    await mention.focus();
    await mention.press('ArrowDown');
    const menu = page.getByRole('menu', { name: 'Channel members' });
    await expect(menu).toBeVisible();
    const bounds = await menu.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('End');
    const lastMember = menu.getByRole('menuitem').last();
    await expect(lastMember).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(/^@.+ /);
    await mention.click();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(mention).toBeFocused();
  } finally { await context.close(); }
});

test('work and thread links survive reload and browser history stays aligned with document selection', async ({ page }) => {
  await signIn(page);
  await openWorkspaceChannel(page, 'general');
  const lastMessage = page.locator('.message').last();
  await lastMessage.getByRole('button', { name: /^(Reply|\d+ repl)/ }).click();
  await expect(page).toHaveURL(/#thread=/);
  const threadUrl = page.url();
  await expect(page.getByRole('textbox', { name: 'Write a reply', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Write a reply', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Close thread' }).click();
  await expect(page.getByRole('textbox', { name: 'Write a reply', exact: true })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(threadUrl);
  await expect(page.getByRole('textbox', { name: 'Write a reply', exact: true })).toBeVisible();
  await openWorkspaceView(page, 'Board');
  await page.locator('.work-card').first().click();
  await expect(page).toHaveURL(/#work=/);
  const title = await page.getByRole('complementary', { name: 'Work details' }).getByRole('heading', { level: 2 }).textContent();
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Work details' })).toContainText(title!);
  await page.getByRole('button', { name: 'Close work details' }).click();
  await expect(page.getByRole('complementary', { name: 'Work details' })).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('complementary', { name: 'Work details' })).toContainText(title!);
  await openWorkspaceView(page, 'Documents');
  await expect(page.getByRole('searchbox', { name: 'Search documents' })).toBeVisible();
  await page.locator('.document-card').first().click();
  await expect(page).toHaveURL(/#document=/);
  const documentUrl = page.url();
  await page.goBack();
  await expect(page.getByRole('searchbox', { name: 'Search documents' })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(documentUrl);
  await expect(page.locator('.document-heading')).toBeVisible();
});

test('cancelling document link navigation preserves the draft and restores its matching URL', async ({ page }) => {
  await signIn(page);
  await openWorkspaceView(page, 'Documents');
  await page.getByRole('button', { name: 'New document', exact: true }).click();
  await page.getByLabel('Document title').fill(`UX navigation draft ${randomUUID().slice(0, 8)}`);
  await page.getByRole('button', { name: 'Create document', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Document content', exact: true });
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/#document=/);
  const originalUrl = page.url();
  const draft = `Keep this unsaved draft ${randomUUID()}`;
  await editor.fill(draft);
  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  for (const destination of ['document-brief', `unavailable-${randomUUID()}`]) {
    const count = dialogs.length;
    await page.evaluate((id) => { window.location.hash = `document=${encodeURIComponent(id)}`; }, destination);
    await expect.poll(() => dialogs.length).toBe(count + 1);
    await expect(page).toHaveURL(originalUrl);
    await expect(editor).toHaveText(draft);
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeEnabled();
  }
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled();
});

test('mobile work and people panels contain focus and restore their trigger on close', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await openWorkspaceView(page, 'Board');
  const work = page.locator('.work-card').first();
  await work.click();
  const details = page.getByRole('dialog', { name: 'Work details', exact: true });
  const close = details.getByRole('button', { name: 'Close work details' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  expect(await details.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  expect(await page.locator('.topbar').evaluate((element) => (element as HTMLElement).inert)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
  await expect(work).toBeFocused();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('button', { name: /^People & agents/ }).click();
  const people = page.getByRole('dialog', { name: 'People and agents', exact: true });
  await expect(people.getByRole('button', { name: 'Close people panel' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  expect(await people.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(people).toHaveCount(0);
  await expect(page.locator('#workspace-heading')).toBeFocused();
});

test('overview review count opens the complete queue and keeps its filter through reload and work selection', async ({ page }) => {
  await signIn(page);
  const snapshot = await (await page.request.get('/api/engagements/eng-northstar')).json() as { workItems: Array<{ id: string; status: string }> };
  const expected = snapshot.workItems.filter((item) => ['verifying', 'waiting-for-decision'].includes(item.status));
  expect(expected.length).toBeGreaterThan(0);
  await openWorkspaceView(page, 'Overview');
  await page.getByRole('button', { name: /^In review / }).click();
  await expect(page).toHaveURL(/#status=review$/);
  await expect(page.getByRole('combobox', { name: 'Filter by status' })).toHaveValue('review');
  await expect(page.locator('.work-card')).toHaveCount(expected.length);
  await expect(page.locator('.work-card').first()).toBeInViewport();
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Filter by status' })).toHaveValue('review');
  await expect(page.locator('.work-card')).toHaveCount(expected.length);
  await page.locator('.work-card').first().click();
  await expect(page).toHaveURL(/#status=review&work=/);
  await expect(page.getByRole('complementary', { name: 'Work details' })).toBeVisible();
  await page.getByRole('button', { name: 'Close work details' }).click();
  await expect(page.getByRole('combobox', { name: 'Filter by status' })).toHaveValue('review');
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(page.locator('.work-card')).toHaveCount(snapshot.workItems.length);
});
