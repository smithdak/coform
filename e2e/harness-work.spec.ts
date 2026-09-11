import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { BudgetProjection, HarnessSessionDetail } from '../packages/contracts/src/index.js';
import { expandMyWorkSessions, openWorkspaceNavigation, openWorkspaceSession, openWorkspaceView } from './workspace-navigation';
import { prepareSessionCapture } from './session-capture';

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
async function create(page: Page, provider: 'codex' | 'claude', title: string, linkedTask?: string) {
  await openWorkspaceView(page, 'Work');
  await page.locator('.session-channel-toolbar').getByRole('button', { name: 'New session', exact: true }).click();
  await page.locator('.session-new-options > summary').click();
  await page.getByRole('textbox', { name: 'Session title', exact: true }).fill(title);
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('northstar-fixture');
  await page.getByRole('combobox', { name: 'Coding agent', exact: true }).selectOption(provider);
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption('fixture-model');
  if (linkedTask) {
    await page.getByRole('combobox', { name: 'Linked task', exact: true }).selectOption(linkedTask);
    await expect(page.getByRole('checkbox', { name: 'Also share final responses', exact: true })).not.toBeChecked();
  }
  await page.getByRole('button', { name: 'Create session', exact: true }).click();
  await expect(page.locator('.session-header-copy').getByRole('heading', { name: title, exact: true })).toBeVisible();
  const id = new URLSearchParams(new URL(page.url()).hash.slice(1)).get('session'); expect(id).toBeTruthy();
  const saved = await detail(page, id!); expect(saved.session).toMatchObject({ title, ownerId: 'human-alex', provider, projectId: 'northstar-fixture', model: 'fixture-model', status: 'idle' });
  return id!;
}
async function selectExisting(page: Page, title: string) {
  await openWorkspaceSession(page, title);
  await expect(page.locator('.session-header-copy h2')).toHaveText(title);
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
  await page.getByRole('combobox', { name: 'Reasoning effort', exact: true }).selectOption('high');
  await page.getByRole('combobox', { name: 'Approval permissions', exact: true }).selectOption('on-request');
  const sentTurn = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === `${apiRoot}/sessions/${id}/turns`);
  const prompt = `stream approval ${randomUUID().slice(0, 8)}`; await send(page, prompt);
  expect((await sentTurn).postDataJSON()).toMatchObject({ model: 'fixture-model', reasoningEffort: 'high', approvalPolicy: 'on-request', runtimeSeconds: 120 });
  await expect(approval(page).getByRole('heading', { name: 'Approve fixture file change', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Review request', exact: true }).click();
  await expect(approval(page)).toBeFocused();
  await expect(page.locator('.session-message-assistant .session-message-content')).toHaveText('Fixture response:');
  const waiting = await detail(page, id); const pending = waiting.approvals.find(item => item.status === 'pending'); expect(pending).toBeDefined();
  expect(waiting.session.status).toBe('waiting-approval');
  expect(waiting.session).toMatchObject({ model: 'fixture-model', reasoningEffort: 'high', approvalPolicy: 'on-request' });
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
  await page.screenshot({ path: 'artifacts/screenshots/ux-overview-releases-trajectory-desktop.png', fullPage: true });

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
  await expect(page.locator('.session-composer-help')).toHaveText('This turn was interrupted. Review its output, then send a new prompt to continue within the selected run time.');
  await expect(page.locator('.session-transcript').getByText('Stopped by the session owner.', { exact: true })).toHaveCount(1);
  await expect(page.locator('.session-transcript .error-notice')).toHaveCount(0);
  await expect.poll(async () => (await detail(page, id)).executionReceipts?.every(receipt => receipt.status === 'stopped')).toBe(true);
  const stopped = await detail(page, id); expect(stopped.executionReceipts).toHaveLength(2);
  expect(stopped.events.slice(0, denied.events.length)).toEqual(denied.events);
  expect(stopped.events.filter(event => event.kind === 'user')).toHaveLength(2);
  await page.getByRole('button', { name: /^Trajectory(?:\s|$)/ }).click();
  const trajectory = page.getByLabel('Session trajectory', { exact: true }); await expect(trajectory).toBeVisible();
  expect(await trajectory.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: 'artifacts/screenshots/ux-overview-releases-trajectory-mobile.png', fullPage: true });
  await trajectory.getByRole('button', { name: 'Close trajectory', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Trajectory(?:\s|$)/ })).toBeFocused();
  const after = await budget(page); expect(after.budget.consumedGenerations - before.budget.consumedGenerations).toBe(2); expect(after.budget.consumedRuntimeSeconds - before.budget.consumedRuntimeSeconds).toBe(150); expect(after.budget.activeReservations).toBe(before.budget.activeReservations);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); expect(errors).toEqual([]);
});

for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`session setup returns from connections with its draft and keyboard focus at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport); const errors = await signIn(page); const before = await budget(page);
    await openWorkspaceView(page, 'Work');
    const toolbar = page.locator('.session-channel-toolbar');
    const newSession = toolbar.getByRole('button', { name: 'New session', exact: true });
    if (viewport.width < 760) {
      const target = await newSession.boundingBox(); expect(target?.height).toBeGreaterThanOrEqual(44); expect(target?.width).toBeGreaterThanOrEqual(44);
      expect(await page.getByRole('textbox', { name: 'Opening prompt', exact: true }).evaluate(element => getComputedStyle(element).fontSize)).toBe('16px');
    }
    await newSession.click();
    await expect(page.getByRole('textbox', { name: 'Opening prompt', exact: true })).toBeFocused();
    await page.locator('.session-new-options > summary').click();
    const title = page.getByRole('textbox', { name: 'Session title', exact: true });
    await title.fill('Keep this setup while checking my account');
    await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('northstar-fixture');
    await page.getByRole('combobox', { name: 'Coding agent', exact: true }).selectOption('claude');
    await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption('fixture-model');
    await page.getByRole('button', { name: 'Agent connections', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Agent connections', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back to My work', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Opening prompt', exact: true })).toBeFocused();
    await page.locator('.session-new-options > summary').click();
    await expect(title).toHaveValue('Keep this setup while checking my account');
    await expect(page.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue('northstar-fixture');
    await expect(page.getByRole('combobox', { name: 'Coding agent', exact: true })).toHaveValue('claude');
    await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('fixture-model');
    await expect(page.getByRole('button', { name: 'Create session', exact: true })).toBeEnabled();
    expect(await budget(page)).toEqual(before); expect(errors).toEqual([]);
  });
}

test('mobile session creation returns focus to its retained request and retries the same command', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const errors = await signIn(page); const before = await budget(page);
  const title = `Retained setup ${randomUUID().slice(0, 8)}`;
  const sent: Array<{ key: string | undefined; body: string | null; id: string }> = [];
  let createdSession: HarnessSessionDetail['session'] | undefined;
  await page.route(url => url.pathname === `${apiRoot}/sessions`, async route => {
    if (route.request().method() !== 'POST') {
      if (route.request().method() !== 'GET' || !createdSession) { await route.continue(); return; }
      const response = await route.fetch(); expect(response.status()).toBe(200);
      const result = await response.json() as { sessions: HarnessSessionDetail['session'][] };
      // Complete history is offered after the three-row sidebar preview fills.
      // These extra rows are read-only projection fixtures, never native sessions.
      const history = Array.from({ length: 3 }, (_, index) => ({ ...createdSession!, id: `recovery-history-${index}`, title: `Earlier recovery fixture ${index + 1}`, lastSequence: 0 }));
      await route.fulfill({ response, json: { ...result, sessions: [...result.sessions, ...history] } }); return;
    }
    const response = await route.fetch(); expect(response.status()).toBe(201);
    const result = await response.json();
    createdSession = result.session;
    sent.push({ key: route.request().headers()['idempotency-key'], body: route.request().postData(), id: result.session.id });
    if (sent.length === 1) await route.abort('failed'); else await route.fulfill({ response });
  });
  try {
    await openWorkspaceView(page, 'Work');
    const newSession = page.locator('.session-channel-toolbar').getByRole('button', { name: 'New session', exact: true });
    await newSession.click();
    await page.locator('.session-new-options > summary').click();
    const titleField = page.getByRole('textbox', { name: 'Session title', exact: true });
    await titleField.fill(title);
    await page.getByRole('textbox', { name: 'Opening prompt', exact: true }).fill('Retain this opening prompt without running it.');
    await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('northstar-fixture');
    await page.getByRole('combobox', { name: 'Coding agent', exact: true }).selectOption('codex');
    await page.getByRole('button', { name: 'Create session', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Retry exact request', exact: true })).toBeVisible();
    await expect(titleField).toBeDisabled();
    await openWorkspaceView(page, 'Overview');
    await openWorkspaceView(page, 'Work');
    await openWorkspaceNavigation(page); await expandMyWorkSessions(page);
    await page.getByRole('navigation', { name: 'My work', exact: true }).getByRole('link', { name: /^All sessions/ }).click();
    await expect(page.getByRole('searchbox', { name: 'Search sessions', exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Opening prompt', exact: true })).toHaveCount(0);
    await newSession.click();
    await expect(page.getByRole('heading', { name: 'What do you want to work on?', exact: true })).toBeFocused();
    await page.locator('.session-new-options > summary').click();
    await expect(titleField).toHaveValue(title); await expect(titleField).toBeDisabled();
    expect(sent).toHaveLength(1);
    await page.getByRole('button', { name: 'Retry exact request', exact: true }).click();
    await expect(page.locator('.session-header-copy').getByRole('heading', { name: title, exact: true })).toBeVisible();
    expect(sent).toHaveLength(2); expect(sent[0]?.key).toBeTruthy(); expect(sent[1]).toEqual(sent[0]);
    await expect(page.getByRole('textbox', { name: 'Prompt the coding agent', exact: true })).toHaveValue('Retain this opening prompt without running it.');
    const saved = await detail(page, sent[0]!.id); expect(saved.session.title).toBe(title); expect(saved.events).toHaveLength(0);
    const list = await page.request.get(`${apiRoot}/sessions`); expect(list.status()).toBe(200);
    expect((await list.json()).sessions.filter((session: { title: string }) => session.title === title)).toHaveLength(1);
    expect(await budget(page)).toEqual(before); expect(errors).toEqual([]);
  } finally { await page.unrouteAll({ behavior: 'wait' }); }
});

test('an unfinished approval answer survives switching away without sending a decision', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const errors = await signIn(page);
  const title = `Retained answer ${randomUUID().slice(0, 8)}`; const id = await create(page, 'codex', title);
  // The native fixture supplies a file approval; inject a question into its read-only browser projection to exercise unsent input recovery.
  await page.route(`**/harness/sessions/${id}*`, async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const body = await response.json() as HarnessSessionDetail;
    body.approvals = body.approvals.map(item => item.status === 'pending' ? { ...item, questions: [{ id: 'review-note', question: 'What should the agent keep in mind?' }] } : item);
    return route.fulfill({ response, json: body });
  });
  await send(page, `approval ${randomUUID().slice(0, 8)}`);
  const answer = approval(page).getByRole('textbox', { name: 'What should the agent keep in mind?', exact: true });
  await expect(answer).toBeVisible(); await answer.fill('Keep the existing customer names and keyboard shortcuts.');
  await page.locator('.session-channel-toolbar').getByRole('button', { name: 'New session', exact: true }).click();
  await selectExisting(page, title);
  await expect(answer).toHaveValue('Keep the existing customer names and keyboard shortcuts.');
  expect((await detail(page, id)).approvals[0]?.status).toBe('pending');
  await approval(page).getByRole('button', { name: 'Deny request', exact: true }).click();
  await expect(approval(page)).toHaveCount(0);
  await expect.poll(async () => (await detail(page, id)).executionReceipts?.[0]?.status).toBe('stopped');
  expect(errors).toEqual([]);
});

for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`My work switches private sessions in one channel and retains unsent prompts at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport); const errors = await signIn(page); const before = await budget(page);
    const firstTitle = `First private draft ${randomUUID().slice(0, 8)}`;
    const firstId = await create(page, 'codex', firstTitle);
    const secondTitle = `Second private draft ${randomUUID().slice(0, 8)}`;
    const secondId = await create(page, 'claude', secondTitle);
    const select = async (title: string) => selectExisting(page, title);
    await expect(page.locator('#workspace-heading')).toHaveText('My work');
    await expect(page.getByRole('main', { name: 'My work', exact: true })).toBeVisible();
    await expect(page.locator('.work-sessions > aside')).toHaveCount(0);
    await select(firstTitle);
    const prompt = page.getByRole('textbox', { name: 'Prompt the coding agent', exact: true });
    await prompt.fill('Keep this private draft while I check another session.');
    await page.getByRole('combobox', { name: 'Maximum run time', exact: true }).selectOption('30');
    await page.getByRole('combobox', { name: 'Reasoning effort', exact: true }).selectOption('high');
    await select(secondTitle); await expect(prompt).toHaveValue('');
    await prompt.fill('A different draft for my second session.');
    await page.goBack(); await expect(page.locator('.session-header-copy h2')).toHaveText(firstTitle);
    await expect(prompt).toHaveValue('Keep this private draft while I check another session.');
    await expect(page.getByRole('combobox', { name: 'Maximum run time', exact: true })).toHaveValue('30');
    await expect(page.getByRole('combobox', { name: 'Reasoning effort', exact: true })).toHaveValue('high');
    await page.goForward(); await expect(page.locator('.session-header-copy h2')).toHaveText(secondTitle);
    await expect(prompt).toHaveValue('A different draft for my second session.');
    await openWorkspaceView(page, 'Work');
    await expect(page.locator('.session-landing')).toBeVisible();
    await expect(page.locator('.session-composer')).toHaveCount(0);
    await select(secondTitle);
    await expect(prompt).toHaveValue('A different draft for my second session.');
    expect(await budget(page)).toEqual(before);
    if (viewport.width === 390) {
      // One explicit injected-provider turn supplies real conversation content for the mobile reading check.
      const recordedPrompt = `Mobile conversation check ${randomUUID().slice(0, 8)}`;
      await send(page, recordedPrompt, 30);
      await expect(page.locator('.session-message-assistant .session-message-content')).toHaveText(`Fixture response: ${recordedPrompt}`);
      await expect.poll(async () => (await detail(page, secondId)).executionReceipts?.[0]?.status).toBe('stopped');
      await prompt.fill('A different draft for my second session.');
    }
    await prepareSessionCapture(page);
    if (viewport.width === 390) {
      expect((await page.locator('.session-transcript').boundingBox())?.height).toBeGreaterThanOrEqual(200);
      await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeInViewport({ ratio: 1 });
    }
    await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-chat-${viewport.width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await detail(page, firstId)).events).toHaveLength(0);
    const after = await budget(page);
    if (viewport.width === 390) {
      expect(after.budget.consumedGenerations - before.budget.consumedGenerations).toBe(1);
      expect(after.budget.consumedRuntimeSeconds - before.budget.consumedRuntimeSeconds).toBe(30);
      expect(after.budget.activeReservations).toBe(before.budget.activeReservations);
    } else { expect((await detail(page, secondId)).events).toHaveLength(0); expect(after).toEqual(before); }
    expect(errors).toEqual([]);
  });
}

test('task sharing starts with progress only and retains an exact change before unlinking future turns', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const errors = await signIn(page); const before = await budget(page);
  const projection = await page.request.get('/api/engagements/eng-northstar'); expect(projection.status()).toBe(200);
  const work = (await projection.json()).workItems[0] as { id: string; title: string }; expect(work?.id).toBeTruthy();
  const title = `Linked private session ${randomUUID().slice(0, 8)}`; const id = await create(page, 'codex', title, work.id);
  expect((await detail(page, id)).session.workLink).toMatchObject({ workItemId: work.id, shareResults: false, revision: 1 });
  await expect(page.locator('.session-sharing-status')).toContainText('Progress shared with');
  await expect(page.locator('.session-sharing-status').getByRole('button', { name: work.title, exact: true })).toBeVisible();
  await page.getByText('Session details', { exact: true }).click();
  const form = page.locator('.session-work-link');
  await form.getByRole('checkbox', { name: 'Also share final responses', exact: true }).check();
  const sent: Array<{ key: string | undefined; body: string | null; id: string }> = [];
  await page.route(url => url.pathname === `${apiRoot}/sessions/${id}/work-link`, async route => {
    const response = await route.fetch(); expect(response.status()).toBe(200);
    const result = await response.json(); sent.push({ key: route.request().headers()['idempotency-key'], body: route.request().postData(), id: result.session.id });
    if (sent.length === 1) await route.abort('failed'); else await route.fulfill({ response });
  });
  try {
    await form.getByRole('button', { name: 'Save task sharing', exact: true }).click();
    await expect(form.getByRole('button', { name: 'Retry exact request', exact: true })).toBeVisible();
    await page.locator('.session-channel-toolbar').getByRole('button', { name: 'New session', exact: true }).click();
    await selectExisting(page, title);
    await page.getByText('Session details', { exact: true }).click();
    await expect(form.getByRole('checkbox', { name: 'Also share final responses', exact: true })).toBeChecked();
    await expect(form.getByRole('checkbox', { name: 'Also share final responses', exact: true })).toBeDisabled();
    expect(sent).toHaveLength(1);
    await form.getByRole('button', { name: 'Retry exact request', exact: true }).click();
    await expect(form.getByText('Task sharing saved.', { exact: true })).toBeVisible();
    expect(sent).toHaveLength(2); expect(sent[0]?.key).toBeTruthy(); expect(sent[1]).toEqual(sent[0]);
    expect((await detail(page, id)).session.workLink).toMatchObject({ workItemId: work.id, shareResults: true, revision: 2 });
    await expect(page.locator('.session-sharing-status')).toContainText('Progress and final responses shared with');
    await form.getByRole('combobox', { name: 'Linked task', exact: true }).selectOption('');
    await form.getByRole('button', { name: 'Save task sharing', exact: true }).click();
    await expect(page.locator('.session-sharing-status')).toHaveText('Private session · no task updates shared.');
    expect((await detail(page, id)).session.workLink).toMatchObject({ workItemId: null, shareResults: false, revision: 3 });
    expect(sent).toHaveLength(3); expect(sent[2]?.key).not.toBe(sent[1]?.key);
    expect((await detail(page, id)).events).toHaveLength(0); expect(await budget(page)).toEqual(before); expect(errors).toEqual([]);
  } finally { await page.unrouteAll({ behavior: 'wait' }); }
});

test('an open sharing draft requires review after another client changes or unlinks its task', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); const errors = await signIn(page); const before = await budget(page);
  const projection = await page.request.get('/api/engagements/eng-northstar'); expect(projection.status()).toBe(200);
  const work = (await projection.json()).workItems[0] as { id: string; revision: number }; expect(work?.id).toBeTruthy();
  const id = await create(page, 'codex', `Reviewed sharing ${randomUUID().slice(0, 8)}`, work.id);
  await page.getByText('Session details', { exact: true }).click();
  const form = page.locator('.session-work-link');
  const selectedTask = form.getByRole('combobox', { name: 'Linked task', exact: true });
  const shareResults = form.getByRole('checkbox', { name: 'Also share final responses', exact: true });
  const save = form.getByRole('button', { name: 'Save task sharing', exact: true });
  const review = form.getByRole('button', { name: 'Review current task sharing', exact: true });
  const requests: Array<{ expectedLinkRevision: number; workItemId: string | null; shareResults: boolean }> = [];
  await page.route(url => url.pathname === `${apiRoot}/sessions/${id}/work-link`, async route => {
    requests.push(route.request().postDataJSON()); await route.continue();
  });
  async function externalChange(expectedLinkRevision: number, workItemId: string | null, finalResponses: boolean) {
    const current = await detail(page, id);
    return page.request.patch(`${apiRoot}/sessions/${id}/work-link`, { headers: { Origin: new URL(access!.url).origin, 'Idempotency-Key': randomUUID() }, data: {
      expectedSessionRevision: current.session.revision, expectedLinkRevision, workItemId,
      ...(workItemId ? { expectedWorkRevision: work.revision } : {}), shareResults: finalResponses,
    } });
  }
  try {
    await expect(shareResults).not.toBeChecked();
    // A separate API client changes consent while this browser retains its original draft.
    expect((await externalChange(1, work.id, true)).status()).toBe(200);
    await expect(review).toBeVisible(); await expect(shareResults).not.toBeChecked(); await expect(save).toBeDisabled();
    await expect(form).toContainText('Task sharing changed elsewhere. Review the current settings before saving.');
    expect(requests).toHaveLength(0);
    expect((await externalChange(1, work.id, false)).status()).toBe(409);
    expect((await detail(page, id)).session.workLink).toMatchObject({ revision: 2, shareResults: true });
    await review.click(); await expect(shareResults).toBeChecked(); await expect(save).toBeDisabled();
    await shareResults.uncheck(); await expect(save).toBeEnabled();

    expect((await externalChange(2, null, false)).status()).toBe(200);
    await expect(review).toBeVisible(); await expect(selectedTask).toHaveValue(work.id);
    await expect(shareResults).not.toBeChecked(); await expect(save).toBeDisabled(); expect(requests).toHaveLength(0);
    await review.click(); await expect(selectedTask).toHaveValue(''); await expect(shareResults).toHaveCount(0); await expect(save).toBeDisabled();
    await selectedTask.selectOption(work.id); await shareResults.check(); await save.click();
    await expect(form.getByText('Task sharing saved.', { exact: true })).toBeVisible();
    expect(requests).toHaveLength(1); expect(requests[0]).toMatchObject({ expectedLinkRevision: 3, workItemId: work.id, shareResults: true });
    const final = await detail(page, id);
    expect(final.session.workLink).toMatchObject({ revision: 4, workItemId: work.id, shareResults: true });
    expect(final.events).toHaveLength(0); expect(final.executionReceipts ?? []).toHaveLength(0);
    expect(await budget(page)).toEqual(before); expect(errors).toEqual([]);
  } finally { await page.unrouteAll({ behavior: 'wait' }); }
});

test('sessions stay private to their owner and Settings reports the injected sign-in state without starting execution', async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const errors = await signIn(page); const before = await budget(page);
  const title = `Private session ${randomUUID().slice(0, 8)}`; const id = await create(page, 'codex', title);
  const other = await browser.newContext(baseURL ? { baseURL } : {}); const jordan = await other.newPage();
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
    // The isolated provider may retain a completed sign-in from an earlier run; exercise a fresh request in either state.
    const signInResponse = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `${apiRoot}/connections/codex/login`);
    await connection.getByRole('button', { name: /^(Start provider sign-in|Sign in again)$/ }).click();
    const signInReceipt = await signInResponse;
    expect(signInReceipt.ok()).toBe(true);
    expect(signInReceipt.request().headers()['idempotency-key']).toBeTruthy();
    expect(await signInReceipt.json()).toMatchObject({ provider: 'codex', status: 'complete', message: 'This isolated fixture is already connected. No external sign-in occurred.' });
    await expect(connection.getByText('This isolated fixture is already connected. No external sign-in occurred.', { exact: true })).toBeVisible();
    await expect(connection.getByRole('link', { name: /Open .* sign-in/ })).toHaveCount(0);
    await expect(connection.getByRole('button', { name: 'Sign in again', exact: true })).toBeVisible();
    expect((await detail(page, id)).events).toHaveLength(0); expect(await budget(page)).toEqual(before);
    expect(errors).toEqual([]); expect(jordanErrors).toEqual([]);
  } finally { await other.close(); }
});
