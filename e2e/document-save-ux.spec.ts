import { openWorkspaceView } from './workspace-navigation';
import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string } };
const engagementPath = '/api/engagements/eng-northstar';
type DocumentRecord = { id: string; title: string; content: string; revision: number; durableRevision: number };

async function openFreshDocument(page: Page, title: string) {
  await page.goto('/?engagement=eng-northstar&view=overview');
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Conversation');
  const response = await page.request.post(`${engagementPath}/documents`, {
    headers: { Origin: new URL(page.url()).origin, 'Idempotency-Key': randomUUID() },
    data: { title, content: '<p>Original saved text.</p>' },
  });
  expect(response.status()).toBe(201);
  const { document } = await response.json() as { document: DocumentRecord };
  await page.goto(`/?engagement=eng-northstar&view=documents#document=${document.id}`);
  await expect(page.locator('.document-heading').getByRole('heading', { name: title, exact: true })).toBeVisible();
  return document;
}

test('manual save preserves later typing and never replaces acknowledged content with an older snapshot', async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const document = await openFreshDocument(page, `UX pending draft ${randomUUID().slice(0, 8)}`);
  const documentPath = `/api/documents/${document.id}`;
  const commands: Array<{ expectedRevision: number; content: string }> = [];
  let failRefresh = false;
  let firstCommitted = false;
  let failedRefreshes = 0;
  let releaseResponse!: () => void;
  const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
  await page.route((url) => url.pathname === engagementPath, async (route) => {
    if (!failRefresh) { await route.continue(); return; }
    failedRefreshes++;
    await route.fulfill({ status: 503, json: { error: { code: 'SYNTHETIC_REFRESH_FAILURE', message: 'Synthetic snapshot outage while a saved revision is acknowledged.' } } });
  });
  await page.route((url) => url.pathname === documentPath, async (route) => {
    if (route.request().method() !== 'PUT') { await route.continue(); return; }
    commands.push(route.request().postDataJSON() as { expectedRevision: number; content: string });
    // Persist the actual submitted snapshot, but keep the browser waiting while
    // more text is entered. The parent retains its older authorized snapshot.
    failRefresh = true;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    if (commands.length === 1) { firstCommitted = true; await responseGate; }
    await route.fulfill({ response });
  });
  try {
    const editor = page.getByRole('textbox', { name: 'Document content', exact: true });
    await editor.fill('First submitted version.');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect.poll(() => firstCommitted).toBe(true);
    await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
    const laterText = 'First submitted version. Later typing must survive.';
    await editor.fill(laterText);
    releaseResponse();
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeEnabled();
    await expect(editor).toHaveText(laterText);
    await expect(page.locator('.editor-bar .document-save-state')).toHaveText('Unsaved changes');
    expect(commands).toEqual([{ expectedRevision: 1, content: '<p>First submitted version.</p>' }]);

    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page.locator('.editor-bar .document-save-state')).toHaveText('Saved · v3');
    await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled();
    await expect(editor).toHaveText(laterText);
    await expect(page.locator('.document-refresh-warning')).toContainText('saved');
    expect(commands).toHaveLength(2);
    expect(commands[1]).toEqual({ expectedRevision: 2, content: `<p>${laterText}</p>` });
    expect(failedRefreshes).toBeGreaterThan(0);
    const actual = await page.request.get(documentPath);
    expect(actual.status()).toBe(200);
    expect((await actual.json() as { document: DocumentRecord }).document).toMatchObject({ revision: 3, durableRevision: 3, content: `<p>${laterText}</p>` });
    failRefresh = false;
    await page.locator('.document-refresh-warning').getByRole('button', { name: /Try again/ }).click();
    await expect(page.locator('.document-refresh-warning')).toHaveCount(0);
    await expect(editor).toHaveText(laterText);
    expect(commands).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally { failRefresh = false; releaseResponse(); await page.unrouteAll({ behavior: 'wait' }); }
});

test('a live durable save remains confirmed when workspace refresh fails and retries only the read', async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const document = await openFreshDocument(page, `UX live receipt ${randomUUID().slice(0, 8)}`);
  const documentPath = `/api/documents/${document.id}`;
  let failRefresh = false;
  let failedRefreshes = 0;
  await page.route((url) => url.pathname === engagementPath, async (route) => {
    if (!failRefresh) { await route.continue(); return; }
    failedRefreshes++;
    await route.fulfill({ status: 503, json: { error: { code: 'SYNTHETIC_REFRESH_FAILURE', message: 'Synthetic snapshot outage after actual collaboration receipt.' } } });
  });
  try {
    await page.getByRole('button', { name: 'Live editing', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'Live document content', exact: true });
    await expect(editor).toHaveAttribute('aria-readonly', 'false');
    await expect(page.locator('.live-editor-status .document-save-state')).toContainText('Durably saved');
    const before = (await (await page.request.get(documentPath)).json() as { document: DocumentRecord }).document;
    const text = `Actual collaboration save ${randomUUID()}`;
    failRefresh = true;
    await editor.fill(text);
    await expect(page.locator('.live-editor-status .document-save-state')).toContainText('Durably saved');
    await expect(page.locator('.document-refresh-warning')).toContainText('durably saved');
    await expect(editor).toHaveAttribute('aria-readonly', 'false');
    await expect(editor).toHaveText(text);
    expect(failedRefreshes).toBeGreaterThan(0);
    const saved = (await (await page.request.get(documentPath)).json() as { document: DocumentRecord }).document;
    expect(saved.revision).toBeGreaterThan(before.revision);
    expect(saved.durableRevision).toBe(saved.revision);
    expect(saved.content).toBe(`<p>${text}</p>`);
    expect(errors).toEqual([]);
    failRefresh = false;
    await page.locator('.document-refresh-warning').getByRole('button', { name: /Try again/ }).click();
    await expect(page.locator('.document-refresh-warning')).toHaveCount(0);
    await expect(page.locator('.live-editor-status .document-save-state')).toContainText(`Durably saved · v${saved.revision}`);
    expect((await (await page.request.get(documentPath)).json() as { document: DocumentRecord }).document.revision).toBe(saved.revision);
    expect(errors).toEqual([]);
  } finally { failRefresh = false; await page.unrouteAll({ behavior: 'wait' }); }
});
