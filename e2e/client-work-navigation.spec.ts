import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { AttentionItem, Channel, MessageRevision, WorkItem } from '../packages/contracts/src/index.js';

// These cases create human-only fixture records. Never silently target installed data.
const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the isolated client/Team/Work fixture and its explicit access file.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string; jordan: string } } : undefined;
const northstar = '/api/engagements/eng-northstar';
const channels = (page: Page) => page.getByRole('dialog', { name: 'Channels', exact: true });
const row = (page: Page, title: string) => page.locator('.inbox-item').filter({ has: page.getByRole('heading', { name: title, exact: true }) });

async function signIn(page: Page, actor: 'alex' | 'jordan' = 'alex') {
  test.setTimeout(120_000); page.setDefaultTimeout(15_000);
  expect(access?.fixture, 'Only the explicit isolated client fixture may create these records.').toBe(true);
  const errors: string[] = []; const executionRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && (/\/harness\/.+\/(turns|interrupt|approvals)(\/|$)/.test(path) || /\/internal\/|\/engineering\/jobs|\/delivery\/jobs/.test(path))) executionRequests.push(path);
  });
  await page.goto('/'); expect(new URL(page.url()).origin).toBe(new URL(access!.url).origin);
  await page.getByLabel('Workspace access token').fill(access!.tokens[actor]);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await navigation(page);
  await page.getByRole('navigation', { name: 'Client spaces', exact: true }).getByRole('link', { name: /Northstar.*client space/i }).click();
  await expect(page).toHaveURL(/engagement=eng-northstar(?:&|$)/);
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  const budget = await page.request.get(`${northstar}/budget`); expect(budget.status()).toBe(200);
  const before = await budget.json();
  return async () => { expect(errors).toEqual([]); expect(executionRequests).toEqual([]); const after = await page.request.get(`${northstar}/budget`); expect(after.status()).toBe(200); expect(await after.json()).toEqual(before); };
}
async function navigation(page: Page) {
  const open = page.getByRole('button', { name: 'Open navigation', exact: true });
  if (await open.isVisible()) {
    if (await open.getAttribute('aria-expanded') !== 'true') await open.click();
    const drawer = page.getByRole('dialog', { name: 'Workspace navigation', exact: true });
    await expect(drawer).toBeVisible();
    await expect.poll(async () => Math.abs((await drawer.boundingBox())?.x ?? -1000)).toBeLessThan(1);
  }
}
async function teamLink(page: Page, label: string) {
  await navigation(page); await page.getByRole('navigation', { name: 'Team navigation', exact: true }).getByRole('link', { name: new RegExp(`^${label}(?:\\s|$)`) }).click();
}
async function manageChannels(page: Page) { await navigation(page); await page.getByRole('button', { name: 'Manage channels', exact: true }).click(); await expect(channels(page)).toBeVisible(); }
async function command<T>(request: APIRequestContext, path: string, body: unknown, method = 'POST'): Promise<T> {
  const response = await request.fetch(path, { method, data: body, headers: { Origin: new URL(access!.url).origin, 'idempotency-key': randomUUID() } });
  expect(response.ok(), `${method} ${path} returned ${response.status()}`).toBe(true); return response.json() as Promise<T>;
}

test('client rail and Team / Work keep the selected client clear on desktop and mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const finish = await signIn(page);
  const rail = page.getByRole('navigation', { name: 'Client spaces', exact: true });
  const sidebar = page.getByRole('complementary', { name: 'Client navigation', exact: true });
  const railBounds = await rail.boundingBox(); const sidebarBounds = await sidebar.boundingBox();
  expect(railBounds!.x).toBe(0); expect(railBounds!.x + railBounds!.width).toBeLessThanOrEqual(sidebarBounds!.x + 1);
  await expect(rail.getByRole('link', { name: /Northstar.*client space/i })).toHaveAttribute('aria-current', 'page');
  for (const label of ['Overview', 'Inbox', 'Tasks', 'Documents', 'Releases']) await expect(page.getByRole('navigation', { name: 'Team navigation' }).getByRole('link', { name: new RegExp(`^${label}(?:\\s|$)`) })).toBeVisible();
  await page.screenshot({ path: 'artifacts/screenshots/client-team-desktop.png', fullPage: true });
  await page.getByRole('navigation', { name: 'Client areas' }).getByRole('link', { name: 'Work', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Work navigation' }).getByRole('link', { name: 'Sessions', exact: true })).toBeVisible();
  await expect(page.locator('#workspace-heading')).toHaveText('Work');
  await page.getByRole('navigation', { name: 'Client areas' }).getByRole('link', { name: 'Team', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await rail.getByRole('link', { name: /Cedar.*client space/i }).click();
  await expect(rail.getByRole('link', { name: /Cedar.*client space/i })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await expect(page.getByRole('navigation', { name: 'Channels', exact: true }).locator('a[href*="channel=channel-cedar"]')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 }); await navigation(page);
  await expect(rail).toBeVisible(); await expect(sidebar).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'artifacts/screenshots/client-team-mobile.png', fullPage: true });
  await rail.getByRole('link', { name: /Northstar.*client space/i }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await navigation(page); await page.getByRole('navigation', { name: 'Client areas' }).getByRole('link', { name: 'Work', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('Work');
  await navigation(page); await page.getByRole('navigation', { name: 'Client areas' }).getByRole('link', { name: 'Team', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await finish();
});

test('a channel save recovers once and archive / restore preserves read-only history and exact members', async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const finish = await signIn(page);
  const title = `channel-${randomUUID().slice(0, 8)}`; const renamed = `${title}-renamed`;
  const sent: Array<{ key: string; body: string }> = []; const ids: string[] = [];
  await page.route(url => url.pathname === `${northstar}/channels`, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    sent.push({ key: route.request().headers()['idempotency-key']!, body: route.request().postData()! });
    const response = await route.fetch(); expect(response.status()).toBe(201); ids.push((await response.json() as { channel: Channel }).channel.id);
    if (sent.length === 1) await route.abort('failed'); else await route.fulfill({ response });
  });
  try {
    await manageChannels(page); await channels(page).getByRole('button', { name: 'Create channel', exact: true }).click();
    await channels(page).getByRole('textbox', { name: 'Channel name', exact: true }).fill(title);
    await channels(page).getByRole('textbox', { name: 'Description', exact: true }).fill('An isolated human channel. No agent invocation.');
    await expect(channels(page).getByRole('checkbox', { name: /Alex.*\(you\)/ })).toBeChecked();
    await expect(channels(page).getByRole('checkbox', { name: /Alex.*\(you\)/ })).toBeDisabled();
    await expect(channels(page).getByRole('checkbox', { name: /Jordan/ })).not.toBeChecked();
    await channels(page).getByRole('button', { name: 'Create channel', exact: true }).click();
    await expect(channels(page).getByText('This change is not yet confirmed.', { exact: true })).toBeVisible();
    await expect(channels(page).getByRole('textbox', { name: 'Channel name', exact: true })).toBeDisabled();
    await channels(page).getByRole('button', { name: 'Close', exact: true }).click(); await manageChannels(page);
    await channels(page).getByRole('button', { name: 'Retry same change', exact: true }).click();
    await expect(channels(page).getByText('Channel created.', { exact: true })).toBeVisible();
    expect(sent).toHaveLength(2); expect(sent[1]).toEqual(sent[0]); expect(ids[1]).toBe(ids[0]);
    const records = await page.request.get(`${northstar}/channels`); const current = (await records.json() as { channels: Channel[] }).channels.filter(channel => channel.name === title);
    expect(current).toHaveLength(1); expect(current[0]?.memberIds).toEqual(['human-alex']);
    const other = await browser.newContext({ baseURL }); const jordan = await other.newPage();
    try { const finishJordan = await signIn(jordan, 'jordan'); const denied = await jordan.request.get(`/api/channels/${ids[0]}/messages`); expect(denied.status()).toBe(403); await manageChannels(jordan); await expect(channels(jordan).getByRole('button', { name: 'Create channel', exact: true })).toHaveCount(0); await expect(channels(jordan).getByRole('heading', { name: title, exact: true })).toHaveCount(0); await finishJordan(); } finally { await other.close(); }

    const createdRow = channels(page).locator('.channel-manager-row').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    await createdRow.getByRole('button', { name: 'Open channel', exact: true }).click();
    await page.getByRole('textbox', { name: `Message ${title}`, exact: true }).fill('History stays readable after archive.');
    await page.locator('.composer-container').getByRole('button', { name: 'Send message', exact: true }).click();
    const message = page.locator('.message').filter({ has: page.getByText('History stays readable after archive.', { exact: true }) });
    await message.getByRole('button', { name: 'Reply', exact: true }).click();
    await message.getByRole('textbox', { name: 'Write a reply', exact: true }).fill('The retained thread reply.');
    await message.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(message.getByText('The retained thread reply.', { exact: true })).toBeVisible();
    await manageChannels(page); await createdRow.getByRole('button', { name: 'Edit channel', exact: true }).click();
    await channels(page).getByRole('textbox', { name: 'Channel name', exact: true }).fill(renamed);
    await channels(page).getByRole('button', { name: 'Save channel', exact: true }).click();
    const renamedRow = channels(page).locator('.channel-manager-row').filter({ has: page.getByRole('heading', { name: renamed, exact: true }) });
    await renamedRow.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(channels(page).getByText(/Channel history stays available/)).toBeVisible();
    await channels(page).getByRole('button', { name: 'Archive channel', exact: true }).click();
    await renamedRow.getByRole('button', { name: 'Read channel history', exact: true }).click();
    await expect(page.getByText('History stays readable after archive.', { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: /^Message |^Write a reply$/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Edit message by / })).toHaveCount(0);
    await expect(page.getByText(/This channel is archived/).first()).toBeVisible();
    const roots = await page.request.get(`/api/channels/${ids[0]}/messages`); const saved = await roots.json() as { messages: MessageRevision[] };
    expect(saved.messages.map(item => item.body)).toEqual(['History stays readable after archive.', 'The retained thread reply.']);
    const deniedSend = await page.request.post(`/api/channels/${ids[0]}/messages`, { data: { body: 'Must not send', mentions: [] }, headers: { Origin: new URL(access!.url).origin, 'idempotency-key': randomUUID() } }); expect(deniedSend.status()).toBe(409);
    const deniedEdit = await page.request.put(`/api/messages/${saved.messages[0]!.id}`, { data: { expectedRevision: 1, body: 'Must not replace' }, headers: { Origin: new URL(access!.url).origin, 'idempotency-key': randomUUID() } }); expect(deniedEdit.status()).toBe(409);
    await page.setViewportSize({ width: 390, height: 844 }); await manageChannels(page);
    await channels(page).getByRole('button', { name: /^Archived \(/ }).click();
    await renamedRow.getByRole('button', { name: 'Restore', exact: true }).click();
    await channels(page).getByRole('button', { name: 'Restore channel', exact: true }).click();
    await renamedRow.getByRole('button', { name: 'Open channel', exact: true }).click();
    await expect(page.getByRole('textbox', { name: `Message ${renamed}`, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await finish();
  } finally { await page.unrouteAll({ behavior: 'wait' }); }
});

test('Inbox read state is personal while action and exact client / thread / work destinations remain intact', async ({ page, browser, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const finish = await signIn(page);
  const other = await browser.newContext({ baseURL }); const jordan = await other.newPage();
  try {
    const finishJordan = await signIn(jordan, 'jordan'); const suffix = randomUUID().slice(0, 8);
    const { channel } = await command<{ channel: Channel }>(page.request, `${northstar}/channels`, { name: `inbox-${suffix}`, description: 'Personal Inbox fixture', visibility: 'internal', memberIds: ['human-alex', 'human-jordan'] });
    const { message } = await command<{ message: MessageRevision }>(jordan.request, `/api/channels/${channel.id}/messages`, { body: `Alex, please read this exact thread ${suffix}.`, mentions: ['human-alex'] });
    const { workItem } = await command<{ workItem: WorkItem }>(page.request, `${northstar}/work-items`, { title: `Personal action ${suffix}`, objective: 'Human-only proposed work. No execution.', assigneeId: 'human-alex', inputArtifactIds: [] });
    await teamLink(page, 'Inbox');
    await expect(row(page, workItem.title)).toContainText('Action needed from you');
    await expect(row(page, workItem.title)).toContainText('Unread');
    await row(page, workItem.title).getByRole('button', { name: 'Mark read', exact: true }).click();
    await expect(row(page, workItem.title).getByRole('button', { name: 'Mark unread', exact: true })).toBeVisible();
    await expect(row(page, workItem.title)).toContainText('Action needed from you');
    await page.getByRole('button', { name: /^Needs action(?:\s|$)/ }).click(); await expect(row(page, workItem.title)).toBeVisible();
    await row(page, workItem.title).getByRole('button', { name: 'Open work', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Work details', exact: true }).getByRole('heading', { name: workItem.title, exact: true })).toBeVisible();
    expect(new URL(page.url()).hash).toContain(workItem.id);
    await teamLink(page, 'Inbox');
    await page.getByRole('button', { name: /^All(?:\s|$)/ }).click();
    const mention = row(page, `Mention in ${channel.name}`);
    await expect(mention).toContainText(message.body); await expect(mention).toContainText('For your awareness');
    await mention.getByRole('button', { name: 'Open thread', exact: true }).click();
    expect(new URL(page.url()).searchParams.get('channel')).toBe(channel.id);
    await expect(page.locator(`#message-${message.id}`)).toBeVisible(); await expect(page.locator(`#message-${message.id} .thread`)).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 }); await teamLink(page, 'Inbox');
    await expect(row(page, workItem.title).getByRole('button', { name: 'Mark unread', exact: true })).toBeVisible();
    await expect.poll(() => page.locator('.navigation-columns').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'artifacts/screenshots/client-inbox-mobile.png', fullPage: true });
    await navigation(page); await page.getByRole('navigation', { name: 'Client spaces' }).getByRole('link', { name: /Cedar.*client space/i }).click();
    await teamLink(page, 'Inbox'); await expect(row(page, workItem.title)).toHaveCount(0); await expect(page.getByText(message.body, { exact: true })).toHaveCount(0);
    await navigation(page); await page.getByRole('navigation', { name: 'Client spaces' }).getByRole('link', { name: /Northstar.*client space/i }).click();
    await teamLink(page, 'Inbox'); await expect(row(page, workItem.title).getByRole('button', { name: 'Mark unread', exact: true })).toBeVisible();
    await teamLink(jordan, 'Inbox'); await expect(row(jordan, workItem.title)).toHaveCount(0);
    const ownResponse = await jordan.request.get('/api/client-spaces/space-northstar/inbox'); expect(ownResponse.status()).toBe(200);
    const own = await ownResponse.json() as { recipientId: string; items: AttentionItem[] }; expect(own.recipientId).toBe('human-jordan'); expect(own.items.every(item => item.recipientId === 'human-jordan')).toBe(true);
    const snapshot = await page.request.get(northstar); const state = await snapshot.json() as { workItems: WorkItem[]; runs: Array<{ workItemId: string }> };
    expect(state.workItems.find(item => item.id === workItem.id)).toMatchObject({ status: 'proposed', customerAcceptance: 'pending', revision: 1 });
    expect(state.runs.filter(run => run.workItemId === workItem.id)).toEqual([]);
    await finish(); await finishJordan();
  } finally { await other.close(); }
});
