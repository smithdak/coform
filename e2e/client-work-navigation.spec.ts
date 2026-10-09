import { openClientWorkspace } from './workspace-navigation';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { ArtifactVersion, AttentionItem, Channel, MessageRevision, WorkItem } from '../packages/contracts/src/index.js';

// These cases create human-only fixture records. Never silently target installed data.
const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the isolated client workspace fixture and its explicit access file.');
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
  await openClientWorkspace(page, 'Northstar');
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
  await navigation(page); await page.getByRole('navigation', { name: 'Workspace pages', exact: true }).getByRole('link', { name: new RegExp(`^${label}(?:\\s|$)`) }).click();
}
async function manageChannels(page: Page) { await navigation(page); await page.getByRole('button', { name: 'Manage channels', exact: true }).click(); await expect(channels(page)).toBeVisible(); }
async function command<T>(request: APIRequestContext, path: string, body: unknown, method = 'POST'): Promise<T> {
  const response = await request.fetch(path, { method, data: body, headers: { Origin: new URL(access!.url).origin, 'idempotency-key': randomUUID() } });
  expect(response.ok(), `${method} ${path} returned ${response.status()}`).toBe(true); return response.json() as Promise<T>;
}

test('one sidebar switches scoped projects and keeps compact page, My work, and channel controls functional', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); const finish = await signIn(page);
  const sidebar = page.getByRole('complementary', { name: 'Client navigation', exact: true });
  const switcher = page.getByRole('button', { name: 'Switch project', exact: true });
  const pages = page.getByRole('navigation', { name: 'Workspace pages', exact: true });
  const picker = page.getByRole('dialog', { name: 'Projects', exact: true });
  await expect(page.getByRole('navigation', { name: 'Client spaces', exact: true })).toHaveCount(0);
  const expandedBounds = await sidebar.boundingBox(); expect(expandedBounds!.x).toBe(0);
  await expect(switcher).toContainText('Northstar');
  await switcher.click();
  const currentProject = picker.getByRole('navigation', { name: 'Projects', exact: true }).locator('a[aria-current="page"]');
  await expect(currentProject).toHaveAttribute('href', /engagement=eng-northstar(?:&|$)/);
  await picker.getByRole('searchbox', { name: 'Search projects', exact: true }).fill('no-project-matches-this-fixture');
  await expect(picker.getByText('No projects match “no-project-matches-this-fixture”.', { exact: true })).toBeVisible();
  await expect(picker.getByRole('navigation', { name: 'Projects', exact: true }).getByRole('link')).toHaveCount(0);
  await picker.getByRole('searchbox', { name: 'Search projects', exact: true }).fill('');
  await expect(currentProject).toBeVisible(); await page.keyboard.press('Escape'); await expect(switcher).toBeFocused();
  for (const label of ['Overview', 'Inbox', 'Tasks', 'Documents', 'Engineering & builds', 'Releases']) await expect(pages.getByRole('link', { name: label, exact: true })).toBeVisible();
  await page.screenshot({ path: 'artifacts/screenshots/ux-overview-releases-workspace-navigation-desktop.png', fullPage: true });

  await page.getByRole('button', { name: 'Collapse navigation', exact: true }).click();
  await expect(sidebar).toHaveClass(/is-collapsed/);
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBe(64);
  await expect(switcher).toBeVisible();
  const tasks = pages.getByRole('link', { name: 'Tasks', exact: true });
  await tasks.hover(); await expect(page.locator('.nav-icon-tooltip')).toHaveText('Tasks');
  await tasks.click(); await expect(page.locator('#workspace-heading')).toHaveText('Tasks');
  await expect(tasks).toHaveAttribute('aria-current', 'page');
  await page.getByRole('navigation', { name: 'My work', exact: true }).getByRole('link', { name: 'My work home', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('My work');
  await expect(page.getByRole('heading', { name: 'What do you want to work on?', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Browse channels', exact: true }).click();
  const channelPicker = page.getByRole('dialog', { name: 'Channels', exact: true });
  await channelPicker.getByRole('navigation', { name: 'Project channels', exact: true }).getByRole('link', { name: 'general', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Message general', exact: true })).toBeVisible();
  await expect(channelPicker).toHaveCount(0); await expect(sidebar).toHaveClass(/is-collapsed/);
  await switcher.click(); await expect(currentProject).toBeVisible(); await page.keyboard.press('Escape');
  await page.screenshot({ path: 'artifacts/screenshots/ux-workspace-navigation-collapsed.png', fullPage: true });
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBe(expandedBounds!.width);
  await expect(sidebar).toHaveCount(1);
  await expect(page.getByRole('complementary', { name: 'Work sessions', exact: true })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Client areas', exact: true })).toHaveCount(0);
  await teamLink(page, 'Overview');
  await openClientWorkspace(page, 'Cedar');
  await expect(switcher).toContainText('Cedar');
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await expect(page.getByRole('navigation', { name: 'Channels', exact: true }).locator('a[href*="channel=channel-cedar"]')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 }); await navigation(page);
  await expect(switcher).toBeVisible(); await expect(sidebar).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'artifacts/screenshots/ux-overview-releases-workspace-navigation-mobile.png', fullPage: true });
  await openClientWorkspace(page, 'Northstar');
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await navigation(page); await page.getByRole('navigation', { name: 'My work', exact: true }).getByRole('link', { name: 'My work home', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('My work');
  await expect(page.getByRole('heading', { name: 'What do you want to work on?', exact: true })).toBeVisible();
  await teamLink(page, 'Overview');
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await finish();
});

test('a deliverable opens as readable files and returns focus after close on desktop and mobile', async ({ page }) => {
  const finish = await signIn(page);
  const title = `Fixture file inventory ${randomUUID().slice(0, 8)}`;
  const { workItem } = await command<{ workItem: WorkItem }>(page.request, `${northstar}/work-items`, { title, objective: 'Inspect a synthetic file inventory without running a build or provider.', assigneeId: 'human-alex', inputArtifactIds: [] });
  const files = [{ path: 'index.html', digest: 'a'.repeat(64), byteLength: 691 }, { path: 'site.css', digest: 'b'.repeat(64), byteLength: 537 }];
  const body = JSON.stringify(files);
  const { artifact } = await command<{ artifact: ArtifactVersion }>(page.request, `${northstar}/artifacts`, { workItemId: workItem.id, expectedRevision: workItem.revision, body, mediaType: 'application/vnd.coform.build-manifest+json' });
  for (const viewport of [{ label: 'desktop', width: 1440, height: 1000 }, { label: 'mobile', width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`/?engagement=eng-northstar&view=board#work=${workItem.id}`);
    const opener = page.getByRole('button', { name: 'Read deliverable', exact: true });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeFocused();
    await expect(dialog.getByRole('region', { name: 'Built files', exact: true })).toContainText('2 files');
    await expect(dialog.locator('.deliverable-files li')).toHaveCount(2);
    await expect(dialog.locator('.artifact-reader-content')).toContainText('File contents are not included in this record.');
    await expect(dialog.locator('pre:visible')).toHaveCount(0);
    expect(await dialog.locator('.artifact-reader-content').evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    const contrast = await dialog.locator('.deliverable-explanation').evaluate(element => {
      const channels = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
      const luminance = (rgb: number[]) => rgb.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4).reduce((total, value, index) => total + value * [.2126, .7152, .0722][index]!, 0);
      let background = element;
      while (getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)' && background.parentElement) background = background.parentElement;
      const values = [luminance(channels(getComputedStyle(element).color)), luminance(channels(getComputedStyle(background).backgroundColor))].sort((a, b) => b - a);
      return (values[0]! + .05) / (values[1]! + .05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    if (viewport.label === 'mobile') for (const control of [dialog.getByRole('button', { name: 'Close dialog', exact: true }), dialog.getByRole('button', { name: 'Download original', exact: true }), dialog.locator('.artifact-reader-details > summary')]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `artifacts/screenshots/unified-deliverable-${viewport.label}.png`, fullPage: true });
    await dialog.getByText('Version details & original source', { exact: true }).click();
    await expect(dialog.locator('.artifact-reader-details')).toContainText(artifact.digest);
    await dialog.getByText('Read original JSON', { exact: true }).click();
    await expect(dialog.locator('.artifact-reader-source code')).toHaveText(body);
    const downloadPromise = page.waitForEvent('download');
    const downloadButton = dialog.getByRole('button', { name: 'Download original', exact: true });
    await downloadButton.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`${title}-v${artifact.revision}.json`);
    expect(await readFile((await download.path())!, 'utf8')).toBe(body);
    await downloadButton.focus(); await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Close dialog', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0); await expect(opener).toBeFocused();
    expect(new URL(page.url()).hash).toContain(workItem.id);
  }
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
    await channels(page).getByRole('searchbox', { name: 'Search channels', exact: true }).fill(`missing-${title}`);
    await expect(channels(page).getByRole('heading', { name: 'No matching channels', exact: true })).toBeVisible();
    await channels(page).getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(channels(page).getByRole('searchbox', { name: 'Search channels', exact: true })).toBeFocused();
    await channels(page).getByRole('searchbox', { name: 'Search channels', exact: true }).fill(title);
    await expect(channels(page).locator('.channel-manager-row')).toHaveCount(1);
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
    await channels(page).getByRole('button', { name: 'All channels', exact: true }).click();
    await expect(createdRow.getByRole('button', { name: 'Edit channel', exact: true })).toBeFocused();
    await createdRow.getByRole('button', { name: 'Edit channel', exact: true }).click();
    await channels(page).getByRole('textbox', { name: 'Channel name', exact: true }).fill(renamed);
    await channels(page).getByRole('button', { name: 'Save channel', exact: true }).click();
    const renamedRow = channels(page).locator('.channel-manager-row').filter({ has: page.getByRole('heading', { name: renamed, exact: true }) });
    await expect(renamedRow.getByRole('button', { name: 'Edit channel', exact: true })).toBeFocused();
    await renamedRow.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(channels(page).getByText(/Channel history stays available/)).toBeVisible();
    await channels(page).getByRole('button', { name: 'Archive channel', exact: true }).click();
    await expect(renamedRow.getByRole('button', { name: 'Read channel history', exact: true })).toBeFocused();
    await renamedRow.getByRole('button', { name: 'Edit channel', exact: true }).click();
    await channels(page).getByRole('textbox', { name: 'Description', exact: true }).fill('Archived history with an updated description.');
    await channels(page).getByRole('button', { name: 'Save channel', exact: true }).click();
    await expect(channels(page).getByRole('button', { name: /^Archived \(/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(renamedRow.getByRole('button', { name: 'Edit channel', exact: true })).toBeFocused();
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
    await expect(renamedRow.getByRole('button', { name: 'Open channel', exact: true })).toBeFocused();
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
    await row(page, workItem.title).getByRole('button', { name: 'Open task', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Work details', exact: true }).getByRole('heading', { name: workItem.title, exact: true })).toBeVisible();
    expect(new URL(page.url()).hash).toContain(workItem.id);
    await teamLink(page, 'Inbox');
    await page.getByRole('button', { name: /^All(?:\s|$)/ }).click();
    const mention = row(page, `Mention in ${channel.name}`);
    await expect(mention).toContainText(message.body); await expect(mention).toContainText('For your awareness');
    await page.getByRole('button', { name: /^Unread(?:\s|$)/ }).click();
    await mention.getByRole('button', { name: 'Mark read', exact: true }).click();
    await expect(mention).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: `Mention in ${channel.name} marked read.` })).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => document.activeElement?.matches('.inbox-read-button, .inbox-filters button[aria-pressed="true"]'))).toBe(true);
    await page.getByRole('button', { name: /^Read(?:\s|$)/ }).click();
    const readOrder = await page.locator('.inbox-read-button').evaluateAll(buttons => buttons.map(button => button.getAttribute('data-item-id')));
    const mentionId = await mention.locator('.inbox-read-button').getAttribute('data-item-id');
    const mentionIndex = readOrder.indexOf(mentionId); expect(mentionIndex).toBeGreaterThanOrEqual(0);
    // Continue to the next visible update, or the preceding update at the end of the queue.
    // Existing read items from other journeys can follow this mention.
    const nextReadId = readOrder[mentionIndex + 1] ?? readOrder[mentionIndex - 1]; expect(nextReadId).toBeTruthy();
    await mention.getByRole('button', { name: 'Mark unread', exact: true }).click();
    await expect(mention).toHaveCount(0);
    await expect(page.locator('.inbox-read-button:focus')).toHaveAttribute('data-item-id', nextReadId!);
    await page.getByRole('button', { name: /^All(?:\s|$)/ }).click();
    await mention.getByRole('button', { name: 'Open thread', exact: true }).click();
    expect(new URL(page.url()).searchParams.get('channel')).toBe(channel.id);
    await expect(page.locator(`#message-${message.id}`)).toBeVisible(); await expect(page.locator(`#message-${message.id} .thread`)).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 }); await teamLink(page, 'Inbox');
    await expect(row(page, workItem.title).getByRole('button', { name: 'Mark unread', exact: true })).toBeVisible();
    await expect.poll(() => page.locator('.navigation-columns').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: 'artifacts/screenshots/ux-unified-inbox-mobile.png', fullPage: true });
    await navigation(page); await openClientWorkspace(page, 'Cedar');
    await teamLink(page, 'Inbox'); await expect(row(page, workItem.title)).toHaveCount(0); await expect(page.getByText(message.body, { exact: true })).toHaveCount(0);
    await navigation(page); await openClientWorkspace(page, 'Northstar');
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

test('channel member search stays usable with a large team and preserves selected members', async ({ page }) => {
  const finish = await signIn(page);
  await page.route(url => url.pathname === `${northstar}/channels`, async route => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    const response = await route.fetch();
    const data = await response.json();
    // Display-only expansion: no synthetic member is submitted to the API.
    const template = data.members.find((member: { id: string }) => member.id === 'human-alex');
    expect(template).toBeTruthy();
    const additional = Array.from({ length: 12 }, (_, index) => ({ ...template, id: `display-member-${index}`, name: `Fixture member ${index}` }));
    await route.fulfill({ response, json: { ...data, members: [...data.members, ...additional] } });
  });
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await manageChannels(page);
    await channels(page).getByRole('button', { name: 'Create channel', exact: true }).click();
    const search = channels(page).getByRole('searchbox', { name: 'Find a member', exact: true });
    await expect(search).toBeVisible();
    expect((await search.boundingBox())!.width).toBeGreaterThan(250);
    expect((await search.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    await search.fill('Fixture member 9');
    await channels(page).getByRole('checkbox', { name: /Fixture member 9/ }).check();
    await search.fill('no matching member');
    await expect(channels(page).getByText('No members match this search. Try another name or role.', { exact: true })).toBeVisible();
    await search.fill('Fixture member 9');
    await expect(channels(page).getByRole('checkbox', { name: /Fixture member 9/ })).toBeChecked();
    await page.setViewportSize({ width: 390, height: 844 });
    expect((await search.boundingBox())!.width).toBeGreaterThan(250);
    expect((await search.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await channels(page).getByRole('button', { name: 'All channels', exact: true }).click();
    await expect(channels(page).getByRole('button', { name: 'Create channel', exact: true })).toBeFocused();
    await finish();
  } finally { await page.unrouteAll({ behavior: 'wait' }); }
});
