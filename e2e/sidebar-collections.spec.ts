import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { expandMyWorkSessions, openWorkspaceNavigation, openWorkspaceView } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const path = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !path, 'Requires the explicit isolated fixture.');
const access = enabled && path ? JSON.parse(await readFile(path, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const api = '/api/engagements/eng-northstar';

for (const width of [1440, 1024, 390]) test(`separate bounded sidebar collections keep older sessions and channels reachable at ${width}px`, async ({ page }) => {
  expect(access?.fixture).toBe(true);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url);
  await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toBeVisible();
  const before = await (await page.request.get(`${api}/budget`)).json();
  const prefix = `Collection ${randomUUID().slice(0, 6)}`;
  const sessions: Array<{ id: string; title: string }> = [];
  for (let index = 0; index < 9; index++) {
    const title = `${prefix} ${index === 0 ? 'Older research with a long title kept in the preview when selected' : `session ${index}`}`;
    const response = await page.request.post(`${api}/harness/sessions`, { headers: { Origin: access!.url, 'Idempotency-Key': randomUUID() }, data: { title, connectionId: 'codex', projectId: 'northstar-fixture', model: 'fixture-model' } });
    expect(response.status()).toBe(201); sessions.push((await response.json()).session);
  }
  await page.goto('/?engagement=eng-northstar&view=overview');
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await openWorkspaceNavigation(page);
  const work = page.getByRole('navigation', { name: 'My work', exact: true });
  const channels = page.getByRole('navigation', { name: 'Channels', exact: true });
  await expect(channels.getByRole('link', { name: 'My work home', exact: true })).toHaveCount(0);
  await expect(work.getByRole('link', { name: 'My work home', exact: true })).toBeVisible();
  if (width === 390) {
    await expect(page.getByRole('button', { name: 'Expand My work sessions', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Expand channels', exact: true })).toBeVisible();
    await expect.poll(() => page.locator('.navigation-columns').evaluate(el => Math.abs(el.getBoundingClientRect().x))).toBeLessThan(1);
  }
  await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-sidebar-${width}.png`, fullPage: true });
  await expandMyWorkSessions(page);
  await expect(work.locator('.session-nav-item')).toHaveCount(3);
  await work.getByRole('link', { name: /^All sessions/ }).click();
  await expect(page.getByRole('heading', { name: 'All sessions', exact: true })).toBeFocused();
  expect(new URL(page.url()).hash).toBe('#sessions=all');
  const search = page.getByRole('searchbox', { name: 'Search sessions', exact: true });
  await search.fill(prefix);
  await expect(page.getByRole('region', { name: 'Session history', exact: true }).getByRole('button', { name: /^Open session/ })).toHaveCount(8);
  await page.getByRole('button', { name: /Show more sessions/ }).click();
  await expect(page.getByRole('region', { name: 'Session history', exact: true }).getByRole('button', { name: /^Open session/ })).toHaveCount(9);
  await search.fill(sessions[0]!.title);
  await page.screenshot({ path: `artifacts/screenshots/ux-overview-releases-all-sessions-${width}.png`, fullPage: true });
  await page.getByRole('button', { name: `Open session ${sessions[0]!.title}`, exact: true }).click();
  await expect(page.locator('.session-header-copy h2')).toHaveText(sessions[0]!.title);
  await openWorkspaceNavigation(page);
  await expect(work.locator('.session-nav-item')).toHaveCount(3);
  await expect(work.locator('.session-nav-item[aria-current="page"]')).toContainText(sessions[0]!.title);
  const expand = page.getByRole('button', { name: 'Expand channels', exact: true }); if (await expand.isVisible()) await expand.click();
  const channelData = await (await page.request.get(`${api}/channels`)).json();
  const shared = channelData.channels.filter((item: { archivedAt?: string }) => !item.archivedAt);
  await expect(channels.locator('.channel-nav > a')).toHaveCount(Math.min(3, shared.length));
  if (shared.length > 3) {
    await channels.getByRole('button', { name: /^Show all \d+ channels$/ }).click();
    await expect(channels.locator('.channel-nav > a')).toHaveCount(shared.length);
    const last = shared.at(-1)!;
    await channels.locator(`a[href*="channel=${encodeURIComponent(last.id)}"]`).click();
    await expect(page.locator('#workspace-heading')).toHaveText(`# ${last.name.replace(/^#/, '')}`);
    await openWorkspaceNavigation(page);
    await channels.getByRole('button', { name: 'Show fewer channels', exact: true }).click();
    await expect(channels.locator('.channel-nav > a')).toHaveCount(3);
    await expect(channels.locator('a[aria-current="page"]')).toContainText(last.name.replace(/^#/, ''));
  }
  await page.getByRole('button', { name: 'Collapse channels', exact: true }).click();
  await expect(channels.locator('.channel-nav')).toBeHidden();
  await openWorkspaceView(page, 'Overview');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await (await page.request.get(`${api}/budget`)).json()).toEqual(before);
  expect(errors).toEqual([]);
  await page.request.delete('/api/auth/session', { headers: { Origin: access!.url } });
});
