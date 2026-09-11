import { openWorkspaceView } from './workspace-navigation';
import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string } };
const engagementPath = '/api/engagements/eng-northstar';
type Kind = 'document' | 'work';
type Created = { id: string; title: string; revision: number; content?: string; status?: string; customerAcceptance?: string; assignee?: { kind: string } };
type Snapshot = { documents: Created[]; workItems: Created[]; runs: Array<{ workItemId: string }> };

async function signIn(page: Page) {
  await page.goto('/?engagement=eng-northstar&view=overview');
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Conversation');
}

async function fillCreation(page: Page, kind: Kind, title: string) {
  if (kind === 'document') {
    await openWorkspaceView(page, 'Documents');
    await page.getByRole('button', { name: 'New document', exact: true }).click();
    await page.getByLabel('Document title', { exact: true }).fill(title);
  } else {
    await page.getByRole('button', { name: 'New task', exact: true }).click();
    await page.getByLabel('Task title', { exact: true }).fill(title);
    await page.getByLabel('Objective', { exact: true }).fill('Synthetic browser recovery check. Keep this human-owned work proposed; do not start any execution.');
    await expect(page.getByRole('combobox', { name: 'Assign to', exact: true })).toHaveValue('');
  }
}

async function assertOpened(page: Page, kind: Kind, title: string) {
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const container = kind === 'document' ? page.locator('.document-heading') : page.getByRole('complementary', { name: 'Work details', exact: true });
  await expect(container.getByRole('heading', { name: title, exact: true })).toBeVisible();
}

async function assertOneSaved(page: Page, kind: Kind, title: string, id: string) {
  const response = await page.request.get(engagementPath);
  expect(response.status()).toBe(200);
  const snapshot = await response.json() as Snapshot;
  const matching = (kind === 'document' ? snapshot.documents : snapshot.workItems).filter((item) => item.title === title);
  expect(matching).toHaveLength(1);
  expect(matching[0]).toMatchObject({ id, revision: 1 });
  if (kind === 'document') expect(matching[0]?.content).toBe('<p></p>');
  else {
    expect(matching[0]).toMatchObject({ status: 'proposed', customerAcceptance: 'pending', assignee: { kind: 'human' } });
    expect(snapshot.runs.filter((run) => run.workItemId === id)).toEqual([]);
  }
}

for (const kind of ['document', 'work'] as const) {
  test(`${kind} creation retries a committed but lost response with the same key and body`, async ({ page }) => {
    test.setTimeout(60_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await signIn(page);
    const title = `UX ${kind} lost response ${randomUUID().slice(0, 8)}`;
    const path = `${engagementPath}/${kind === 'document' ? 'documents' : 'work-items'}`;
    const commands: Array<{ key: string; body: string }> = [];
    const savedIds: string[] = [];
    await page.route((url) => url.pathname === path, async (route) => {
      if (route.request().method() !== 'POST') { await route.continue(); return; }
      commands.push({ key: route.request().headers()['idempotency-key']!, body: route.request().postData()! });
      // Forward the real authenticated command before losing its browser response.
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      const saved = await response.json() as { document?: Created; workItem?: Created };
      savedIds.push((kind === 'document' ? saved.document : saved.workItem)!.id);
      if (commands.length === 1) await route.abort('failed');
      else await route.fulfill({ response });
    });
    try {
      await fillCreation(page, kind, title);
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: kind === 'document' ? 'Create document' : 'Create task', exact: true }).click();
      await expect(dialog.getByText(/The save could not be confirmed/)).toBeVisible();
      await expect(dialog.getByLabel(kind === 'document' ? 'Document title' : 'Task title', { exact: true })).toBeDisabled();
      await expect(dialog.getByRole('button', { name: 'Retry save', exact: true })).toBeEnabled();
      expect(commands).toHaveLength(1);
      await dialog.getByRole('button', { name: 'Retry save', exact: true }).click();
      await assertOpened(page, kind, title);
      expect(commands).toHaveLength(2);
      expect(commands[0]?.key).toBeTruthy();
      expect(commands[1]).toEqual(commands[0]);
      expect(savedIds).toHaveLength(2);
      expect(savedIds[1]).toBe(savedIds[0]);
      await assertOneSaved(page, kind, title, savedIds[0]!);
      expect(errors).toEqual([]);
    } finally { await page.unrouteAll({ behavior: 'wait' }); }
  });

  test(`${kind} creation retains a successful save across failed refresh and opens without another POST`, async ({ page }) => {
    test.setTimeout(60_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await signIn(page);
    const title = `UX ${kind} refresh recovery ${randomUUID().slice(0, 8)}`;
    const path = `${engagementPath}/${kind === 'document' ? 'documents' : 'work-items'}`;
    let posts = 0;
    let savedId = '';
    let failRefresh = false;
    let failedRefreshes = 0;
    await page.route((url) => url.pathname === engagementPath, async (route) => {
      if (route.request().method() === 'GET' && failRefresh) {
        failedRefreshes++;
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SYNTHETIC_REFRESH_FAILURE', message: 'Synthetic snapshot outage after successful save.' } }) });
      } else await route.continue();
    });
    await page.route((url) => url.pathname === path, async (route) => {
      if (route.request().method() !== 'POST') { await route.continue(); return; }
      posts++;
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      const saved = await response.json() as { document?: Created; workItem?: Created };
      savedId = (kind === 'document' ? saved.document : saved.workItem)!.id;
      failRefresh = true;
      await route.fulfill({ response });
    });
    try {
      await fillCreation(page, kind, title);
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: kind === 'document' ? 'Create document' : 'Create task', exact: true }).click();
      await expect(dialog.getByText(kind === 'document' ? /Your document is saved/ : /Your work is saved/)).toBeVisible();
      const open = dialog.getByRole('button', { name: kind === 'document' ? 'Open saved document' : 'Open saved task', exact: true });
      await expect(open).toBeEnabled();
      expect(failedRefreshes).toBeGreaterThan(0);
      expect(posts).toBe(1);
      expect(savedId).toBeTruthy();
      failRefresh = false;
      await open.click();
      await assertOpened(page, kind, title);
      expect(posts).toBe(1);
      await assertOneSaved(page, kind, title, savedId);
      expect(errors).toEqual([]);
    } finally { failRefresh = false; await page.unrouteAll({ behavior: 'wait' }); }
  });
}
