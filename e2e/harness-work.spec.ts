import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { BudgetProjection, HarnessSessionDetail } from '../packages/contracts/src/index.js';
import { openWorkspaceNavigation, openWorkspaceView } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated client Work fixture with injected providers.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string; jordan: string } } : undefined;
const apiRoot = '/api/engagements/eng-northstar/harness';
const approval = (page: Page) => page.getByRole('region', { name: 'Agent approval request', exact: true });

async function signIn(page: Page, actor: 'alex' | 'jordan' = 'alex') {
  test.setTimeout(120_000); page.setDefaultTimeout(15_000);
  expect(access?.fixture, 'Only the explicit injected-provider fixture may run these prompts.').toBe(true);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url);
  await page.getByLabel('Workspace access token').fill(access!.tokens[actor]);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await openWorkspaceNavigation(page);
  await page.getByRole('navigation', { name: 'Client spaces', exact: true }).getByRole('link', { name: /Northstar.*client space/i }).click();
  await expect(page).toHaveURL(/engagement=eng-northstar(?:&|$)/);
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  return errors;
}
async function detail(page: Page, id: string) {
  const response = await page.request.get(`${apiRoot}/sessions/${id}`); expect(response.status()).toBe(200);
  return response.json() as Promise<HarnessSessionDetail>;
}
async function budget(page: Page) {
  const response = await page.request.get('/api/engagements/eng-northstar/budget'); expect(response.status()).toBe(200); return response.json() as Promise<BudgetProjection>;
}
async function create(page: Page, provider: 'codex' | 'claude', title: string) {
  await openWorkspaceView(page, 'Work');
  await page.getByRole('complementary', { name: 'Work sessions', exact: true }).getByRole('button', { name: 'New session', exact: true }).click();
  await page.getByRole('textbox', { name: 'Session title', exact: true }).fill(title);
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('northstar-fixture');
  await page.getByRole('combobox', { name: 'Coding agent', exact: true }).selectOption(provider);
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption('fixture-model');
  await page.getByRole('button', { name: 'Create session', exact: true }).click();
  await expect(page.locator('.session-header-copy').getByRole('heading', { name: title, exact: true })).toBeVisible();
  const id = new URLSearchParams(new URL(page.url()).hash.slice(1)).get('session'); expect(id).toBeTruthy();
  const saved = await detail(page, id!); expect(saved.session).toMatchObject({ title, ownerId: 'human-alex', provider, projectId: 'northstar-fixture', model: 'fixture-model', status: 'idle' });
  return id!;
}
async function send(page: Page, text: string, seconds = 120) {
  await page.getByRole('combobox', { name: 'Maximum run time', exact: true }).selectOption(String(seconds));
  await page.getByRole('textbox', { name: 'Prompt the coding agent', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send prompt', exact: true }).click();
}

test('a session streams into one persistent answer with complete child trace and an Inbox-linked exact approval', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const errors = await signIn(page); const before = await budget(page);
  const title = `Trace review ${randomUUID().slice(0, 8)}`; const id = await create(page, 'codex', title);
  expect(await budget(page)).toEqual(before);
  const prompt = `stream approval ${randomUUID().slice(0, 8)}`; await send(page, prompt);
  await expect(approval(page).getByRole('heading', { name: 'Approve fixture file change', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Review request', exact: true }).click();
  await expect(approval(page)).toBeFocused();
  await expect(page.locator('.session-message-assistant .session-message-content')).toHaveText('Fixture response:');
  const waiting = await detail(page, id); const pending = waiting.approvals.find(item => item.status === 'pending'); expect(pending).toBeDefined();
  expect(waiting.session.status).toBe('waiting-approval');
  expect(waiting.events.some(event => event.kind === 'file-change')).toBe(false);
  const traceToggle = page.getByRole('button', { name: /^Trajectory(?:\s|$)/ });
  if (await traceToggle.getAttribute('aria-pressed') !== 'true') await traceToggle.click();
  const trajectory = page.getByLabel('Session trajectory', { exact: true });
  const child = trajectory.getByRole('button', { name: 'Collapse Fixture review agent', exact: true });
  await expect(child).toBeVisible();
  const tool = trajectory.getByRole('button', { name: /^Read fixture source/ }); await expect(tool).toBeVisible();
  await child.click(); await expect(tool).toBeHidden();
  await trajectory.getByRole('button', { name: 'Expand Fixture review agent', exact: true }).click(); await tool.click();
  await trajectory.getByText('Raw event record', { exact: true }).click();
  await expect(trajectory.locator('.session-trace-detail details pre')).toContainText('"fixture": true');
  await expect(trajectory.locator('.session-trace-detail details pre')).toContainText('"tool": "read_file"');
  await expect(trajectory.locator('.session-trace-detail')).toContainText(`fixture-child:${pending!.turnId}`);
  await page.screenshot({ path: 'artifacts/screenshots/harness-trajectory-desktop.png', fullPage: true });

  await openWorkspaceView(page, 'Inbox');
  const inboxItem = page.locator('.inbox-item').filter({ has: page.getByRole('button', { name: 'Open approval', exact: true }) }).filter({ hasText: 'Approve fixture file change' });
  await expect(inboxItem).toHaveCount(1); await expect(inboxItem).toContainText('Action needed from you');
  await inboxItem.getByRole('button', { name: 'Mark read', exact: true }).click();
  await expect(inboxItem.getByRole('button', { name: 'Mark unread', exact: true })).toBeVisible(); await expect(inboxItem).toContainText('Action needed from you');
  await inboxItem.getByRole('button', { name: 'Open approval', exact: true }).click();
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('session')).toBe(id);
  await approval(page).getByText('Exact requested operation', { exact: true }).click();
  await expect(approval(page).locator('pre')).toContainText('fixture-note.txt');
  await expect(approval(page).locator('pre')).toContainText('The fixture note was reviewed.');
  await approval(page).getByRole('button', { name: 'Approve request', exact: true }).click();
  await expect(page.locator('.session-message-assistant .session-message-content')).toHaveText(`Fixture response: ${prompt}`);
  await expect(page.locator('.session-message-assistant')).toHaveCount(1); await expect(approval(page)).toHaveCount(0);
  await expect.poll(async () => (await detail(page, id)).executionReceipts?.[0]?.status).toBe('stopped');
  const completed = await detail(page, id); expect(completed.approvals.find(item => item.id === pending!.id)?.status).toBe('approved');
  expect(completed.events.find(event => event.kind === 'file-change')).toMatchObject({ title: 'Update fixture note', parentId: `fixture-child:${pending!.turnId}`, data: { fixture: true, path: 'fixture-note.txt' } });
  await page.reload(); await expect(page.locator('.session-message-assistant .session-message-content')).toHaveText(`Fixture response: ${prompt}`);
  const reloaded = await detail(page, id); expect(reloaded.events).toEqual(completed.events); expect(reloaded.approvals).toEqual(completed.approvals);
  const after = await budget(page); expect(after.budget.consumedGenerations - before.budget.consumedGenerations).toBe(1); expect(after.budget.consumedRuntimeSeconds - before.budget.consumedRuntimeSeconds).toBe(120); expect(after.budget.activeReservations).toBe(before.budget.activeReservations);
  await openWorkspaceView(page, 'Inbox'); await expect(inboxItem).toHaveCount(0); expect(errors).toEqual([]);
});

test('denial records no file effect, and interrupt stops a later turn while preserving its trace on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const errors = await signIn(page); const before = await budget(page);
  const title = `Mobile decisions ${randomUUID().slice(0, 8)}`; const id = await create(page, 'claude', title);
  const deniedPrompt = `approval deny ${randomUUID().slice(0, 8)}`; await send(page, deniedPrompt);
  await expect(approval(page)).toBeVisible(); await approval(page).getByRole('button', { name: 'Deny request', exact: true }).click();
  await expect(page.locator('.session-message-assistant .session-message-content')).toHaveText(`Fixture response: ${deniedPrompt}`);
  await expect.poll(async () => (await detail(page, id)).executionReceipts?.[0]?.status).toBe('stopped');
  const denied = await detail(page, id); expect(denied.approvals[0]?.status).toBe('denied');
  expect(denied.events.filter(event => event.kind === 'file-change')).toEqual([]); expect(denied.events.some(event => event.title === 'Fixture change denied')).toBe(true);
  await send(page, `slow ${randomUUID().slice(0, 8)}`, 30);
  await expect(page.getByText('This deterministic invocation waits for its abort signal.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Interrupt', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Interrupt', exact: true }).click();
  await expect.poll(async () => (await detail(page, id)).session.status).toBe('interrupted');
  await expect.poll(async () => (await detail(page, id)).executionReceipts?.every(receipt => receipt.status === 'stopped')).toBe(true);
  const stopped = await detail(page, id); expect(stopped.executionReceipts).toHaveLength(2);
  expect(stopped.events.slice(0, denied.events.length)).toEqual(denied.events);
  expect(stopped.events.filter(event => event.kind === 'user')).toHaveLength(2);
  await page.getByRole('button', { name: /^Trajectory(?:\s|$)/ }).click();
  const trajectory = page.getByLabel('Session trajectory', { exact: true }); await expect(trajectory).toBeVisible();
  expect(await trajectory.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: 'artifacts/screenshots/harness-trajectory-mobile.png', fullPage: true });
  await trajectory.getByRole('button', { name: 'Close trajectory', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Trajectory(?:\s|$)/ })).toBeFocused();
  const after = await budget(page); expect(after.budget.consumedGenerations - before.budget.consumedGenerations).toBe(2); expect(after.budget.consumedRuntimeSeconds - before.budget.consumedRuntimeSeconds).toBe(150); expect(after.budget.activeReservations).toBe(before.budget.activeReservations);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); expect(errors).toEqual([]);
});

test('sessions stay private to their owner and Settings reports the injected sign-in state without starting execution', async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const errors = await signIn(page); const before = await budget(page);
  const title = `Private session ${randomUUID().slice(0, 8)}`; const id = await create(page, 'codex', title);
  const other = await browser.newContext({ baseURL }); const jordan = await other.newPage();
  try {
    const jordanErrors = await signIn(jordan, 'jordan');
    const response = await jordan.request.get(`${apiRoot}/sessions/${id}`); expect([403, 404]).toContain(response.status());
    await jordan.goto(`/?engagement=eng-northstar&view=work#session=${id}`);
    await expect(jordan.getByRole('heading', { name: 'Session unavailable', exact: true })).toBeVisible(); await expect(jordan.getByText(title, { exact: true })).toHaveCount(0);
    await expect(jordan.getByRole('textbox', { name: 'Prompt the coding agent', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Open settings', exact: true }).click(); const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('button', { name: 'Agents & execution', exact: true }).click();
    const connection = settings.locator('.harness-connection').filter({ has: page.getByRole('heading', { name: 'Codex fixture subscription', exact: true }) });
    await expect(connection).toContainText('Connected'); await expect(connection).toContainText('Deterministic injected provider. No native CLI or paid model is invoked.');
    await connection.getByRole('button', { name: 'Account sign-in', exact: true }).click();
    await connection.getByRole('button', { name: 'Start provider sign-in', exact: true }).click();
    await expect(connection.getByText('This isolated fixture is already connected. No external sign-in occurred.', { exact: true })).toBeVisible();
    await expect(connection.getByRole('link', { name: /Open .* sign-in/ })).toHaveCount(0);
    await expect(connection.getByRole('button', { name: 'Sign in again', exact: true })).toBeVisible();
    expect((await detail(page, id)).events).toHaveLength(0); expect(await budget(page)).toEqual(before);
    expect(errors).toEqual([]); expect(jordanErrors).toEqual([]);
  } finally { await other.close(); }
});
