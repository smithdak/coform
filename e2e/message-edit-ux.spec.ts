import { openWorkspaceChannel, openWorkspaceView } from './workspace-navigation';
import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { MessageRevision } from '../packages/contracts/src/index.js';

const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string } };
const engagementPath = '/api/engagements/eng-northstar';
const messagesPath = '/api/channels/channel-general/messages';
type Command = { key: string; body: string };

async function executionState(page: Page) {
  const [snapshot, allowance] = await Promise.all([page.request.get(engagementPath), page.request.get(`${engagementPath}/budget`)]);
  expect(snapshot.status()).toBe(200); expect(allowance.status()).toBe(200);
  return {
    runIds: ((await snapshot.json()) as { runs: Array<{ id: string }> }).runs.map((run) => run.id).sort(),
    budget: ((await allowance.json()) as { budget: unknown }).budget,
  };
}

async function fixture(page: Page) {
  await page.goto('/?engagement=eng-northstar&view=overview');
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Conversation');
  await openWorkspaceChannel(page, 'general');
  const body = `Synthetic message edit ${randomUUID()}. Human discussion only; no execution requested.`;
  const created = await page.request.post(messagesPath, { headers: { Origin: new URL(page.url()).origin, 'Idempotency-Key': randomUUID() }, data: { body, mentions: [] } });
  expect(created.status()).toBe(201);
  const { message } = await created.json() as { message: MessageRevision };
  expect(message).toMatchObject({ body, revision: 1, author: { id: 'human-alex', kind: 'human' } });
  const article = page.locator(`#message-${message.id}`);
  await expect(article.locator('.message-text')).toHaveText(body);
  const baseline = await executionState(page);
  return { message, article, baseline, path: `/api/messages/${message.id}` };
}

async function revisions(page: Page, id: string) {
  const response = await page.request.get(`/api/messages/${id}/revisions`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { revisions: MessageRevision[] }).revisions.sort((a, b) => a.revision - b.revision).map((message) => ({ revision: message.revision, body: message.body, author: message.author }));
}

test('a committed message edit survives navigation and retries its original revision and key after a lost response', async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const { message, article, baseline, path } = await fixture(page);
  const replacement = `${message.body} The revision is explicit and independently recoverable.`;
  const commands: Command[] = [];
  let committed = false;
  let release!: () => void;
  const heldResponse = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === path, async (route) => {
    if (route.request().method() !== 'PUT') { await route.continue(); return; }
    commands.push({ key: route.request().headers()['idempotency-key']!, body: route.request().postData()! });
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    expect((await response.json() as { message: MessageRevision }).message).toMatchObject({ id: message.id, revision: 2, body: replacement, author: message.author });
    if (commands.length === 1) { committed = true; await heldResponse; await route.abort('failed'); }
    else await route.fulfill({ response });
  });
  try {
    await article.getByRole('button', { name: 'Edit message by Alex Morgan', exact: true }).click();
    const editor = article.getByRole('textbox', { name: 'Message text', exact: true });
    await editor.fill(replacement);
    await article.getByRole('button', { name: 'Save revision', exact: true }).click();
    await expect.poll(() => committed).toBe(true);
    await expect(editor).toBeDisabled();
    await openWorkspaceView(page, 'Board');
    await openWorkspaceView(page, 'Conversation');
    await expect(editor).toHaveValue(replacement);
    await expect(editor).toBeDisabled();
    release();
    await expect(article.getByText(/This edit is not confirmed/)).toBeVisible();
    await expect(editor).toHaveAttribute('readonly');
    await article.getByRole('button', { name: 'Retry save', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(article.locator('.message-text')).toHaveText(replacement);
    expect(commands).toHaveLength(2); expect(commands[0]?.key).toBeTruthy(); expect(commands[1]).toEqual(commands[0]);
    expect(JSON.parse(commands[0]!.body)).toEqual({ expectedRevision: 1, body: replacement });
    expect(await revisions(page, message.id)).toEqual([{ revision: 1, body: message.body, author: message.author }, { revision: 2, body: replacement, author: message.author }]);
    expect(await executionState(page)).toEqual(baseline);
    expect(errors).toEqual([]);
  } finally { release(); await page.unrouteAll({ behavior: 'wait' }); }
});

test('a saved message edit recovers a failed conversation refresh without another PUT', async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const { message, article, baseline, path } = await fixture(page);
  const replacement = `${message.body} Saved even if the conversation refresh is interrupted.`;
  let puts = 0;
  let failReads = false;
  let failedReads = 0;
  await page.route((url) => url.pathname === messagesPath, async (route) => {
    if (route.request().method() === 'GET' && failReads) {
      failedReads++;
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'SYNTHETIC_MESSAGE_REFRESH', message: 'Synthetic conversation refresh outage.' } }) });
    } else await route.continue();
  });
  await page.route((url) => url.pathname === path, async (route) => {
    if (route.request().method() !== 'PUT') { await route.continue(); return; }
    puts++;
    const response = await route.fetch(); expect(response.status()).toBe(200);
    failReads = true;
    await route.fulfill({ response });
  });
  try {
    await article.getByRole('button', { name: 'Edit message by Alex Morgan', exact: true }).click();
    await article.getByRole('textbox', { name: 'Message text', exact: true }).fill(replacement);
    await article.getByRole('button', { name: 'Save revision', exact: true }).click();
    const unavailable = page.locator('.conversation .error-notice').filter({ hasText: 'Synthetic conversation refresh outage.' });
    await expect(unavailable).toBeVisible();
    expect(failedReads).toBeGreaterThan(0); expect(puts).toBe(1);
    // A failed authorized message read hides the message list. Once access is
    // refreshed, the remounted editor must retain the known saved receipt.
    failReads = false;
    await unavailable.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(article.getByText('Revision 2 is saved. Refreshing will not save another revision.')).toBeVisible();
    await expect(article.getByRole('textbox', { name: 'Message text', exact: true })).toHaveAttribute('readonly');
    await article.getByRole('button', { name: 'Retry refresh', exact: true }).click();
    await expect(article.getByRole('textbox', { name: 'Message text', exact: true })).toHaveCount(0);
    await expect(article.locator('.message-text')).toHaveText(replacement);
    expect(puts).toBe(1);
    expect(await revisions(page, message.id)).toEqual([{ revision: 1, body: message.body, author: message.author }, { revision: 2, body: replacement, author: message.author }]);
    expect(await executionState(page)).toEqual(baseline);
    expect(errors).toEqual([]);
  } finally { failReads = false; await page.unrouteAll({ behavior: 'wait' }); }
});

test('an open edit keeps its original base when another revision arrives and cannot overwrite it silently', async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const { message, article, baseline, path } = await fixture(page);
  const draft = `${message.body} Local draft started from the first revision.`;
  const concurrent = `${message.body} Another authorized edit saved this second revision.`;
  const commands: Command[] = [];
  const statuses: number[] = [];
  await article.getByRole('button', { name: 'Edit message by Alex Morgan', exact: true }).click();
  const editor = article.getByRole('textbox', { name: 'Message text', exact: true });
  await editor.fill(draft);
  const other = await page.request.put(path, { headers: { Origin: new URL(page.url()).origin, 'Idempotency-Key': randomUUID() }, data: { expectedRevision: 1, body: concurrent } });
  expect(other.status()).toBe(200);
  expect((await other.json() as { message: MessageRevision }).message).toMatchObject({ revision: 2, body: concurrent });
  await expect(article.getByText(/A newer message revision is available/)).toBeVisible();
  await expect(editor).toHaveValue(draft);
  await page.route((url) => url.pathname === path, async (route) => {
    if (route.request().method() !== 'PUT') { await route.continue(); return; }
    commands.push({ key: route.request().headers()['idempotency-key']!, body: route.request().postData()! });
    const response = await route.fetch(); statuses.push(response.status()); await route.fulfill({ response });
  });
  try {
    await article.getByRole('button', { name: 'Save revision', exact: true }).click();
    await expect(article.locator('.error-notice')).toContainText(/revision/i);
    expect(statuses).toEqual([409]); expect(commands).toHaveLength(1);
    expect(JSON.parse(commands[0]!.body)).toEqual({ expectedRevision: 1, body: draft });
    await expect(editor).toHaveValue(draft); await expect(editor).toBeEditable();
    expect(await revisions(page, message.id)).toEqual([{ revision: 1, body: message.body, author: message.author }, { revision: 2, body: concurrent, author: message.author }]);
    await article.getByRole('button', { name: 'Cancel', exact: true }).click();
    await article.getByRole('button', { name: 'Edit message by Alex Morgan', exact: true }).click();
    await expect(editor).toHaveValue(concurrent);
    expect(await executionState(page)).toEqual(baseline);
    expect(errors).toEqual([]);
  } finally { await page.unrouteAll({ behavior: 'wait' }); }
});


test('message editing keeps keyboard focus through cancel and save without stealing it after a detour', async ({ page }) => {
  const { message, article, baseline, path } = await fixture(page);
  const trigger = article.getByRole('button', { name: 'Edit message by Alex Morgan', exact: true });
  const editor = article.getByRole('textbox', { name: 'Message text', exact: true });
  await trigger.focus(); await page.keyboard.press('Enter');
  await expect(editor).toBeFocused();
  await article.getByRole('button', { name: 'Cancel', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter'); await expect(editor).toBeFocused();
  const replacement = `${message.body} A keyboard-reviewed revision.`;
  await editor.fill(replacement);
  await article.getByRole('button', { name: 'Save revision', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(article.locator('.message-text')).toHaveText(replacement);
  await expect(trigger).toBeFocused();
  await page.screenshot({ path: 'artifacts/screenshots/ux-journey-polish-collaboration-message-focus-verified.png' });
  for (const blurDetour of [false, true]) {
    await trigger.focus(); await page.keyboard.press('Enter'); await expect(editor).toBeFocused();
    await editor.fill(`${replacement} The composer stays available while this save finishes. ${blurDetour ? 'Blurred' : 'Focused'} detour.`);
    let held = false; let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route((url) => url.pathname === path, async route => {
      if (route.request().method() !== 'PUT') { await route.continue(); return; }
      const response = await route.fetch(); held = true; await gate; await route.fulfill({ response });
    });
    try {
      await article.getByRole('button', { name: 'Save revision', exact: true }).click();
      await expect.poll(() => held).toBe(true);
      const composer = page.getByRole('textbox', { name: 'Message general', exact: true });
      await composer.focus();
      if (blurDetour) await composer.evaluate(element => element.blur());
      release(); await expect(editor).toHaveCount(0);
      if (blurDetour) await expect(trigger).not.toBeFocused();
      else await expect(composer).toBeFocused();
      expect(await executionState(page)).toEqual(baseline);
    } finally { release(); await page.unrouteAll({ behavior: 'wait' }); }
  }
});
