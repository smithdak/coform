import { selectSettingsSection } from './settings-navigation';
import { openWorkspaceView } from './workspace-navigation';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string } };
const preferenceKey = 'coform.ui.right-panel-width';
const panel = (page: Page) => page.locator('.resizable-panel[aria-label="People and agents"]');
const separator = (page: Page) => page.getByRole('separator', { name: 'Resize People and agents', exact: true });
const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings', exact: true });
const width = (locator: Locator) => locator.evaluate(element => Math.round(element.getBoundingClientRect().width));

async function signIn(page: Page) {
  test.setTimeout(90_000); page.setDefaultTimeout(15_000);
  const errors: string[] = []; const writes: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && path !== '/api/auth/session' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(`${request.method()} ${path}`);
  });
  await page.goto('/?engagement=eng-northstar&view=overview');
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await openWorkspaceView(page, 'Conversation');
  const readBudget = async () => {
    const response = await page.request.get('/api/engagements/eng-northstar/budget');
    expect(response.status()).toBe(200); return response.json();
  };
  const before = await readBudget();
  return async () => { expect(writes, 'Layout controls must not issue workspace commands.').toEqual([]); expect(await readBudget()).toEqual(before); expect(errors).toEqual([]); };
}
async function openPeople(page: Page, mobile = false) {
  if (mobile) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await page.getByRole('button', { name: /^People & agents(?:\s|$)/ }).click();
  await expect(panel(page)).toBeVisible();
}
async function assertNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await panel(page).evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
}

test('desktop panel dragging, keyboard resizing, and reset preserve a numeric preference through reload and navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const finish = await signIn(page); await openPeople(page);
  await expect.poll(() => width(panel(page))).toBe(480);
  await expect(separator(page)).toHaveAttribute('aria-valuemin', '360');
  await expect(separator(page)).toHaveAttribute('aria-valuemax', '720');
  const handle = await separator(page).boundingBox(); expect(handle).not.toBeNull();
  const x = handle!.x + handle!.width / 2; const y = handle!.y + 70;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 112, y + 10, { steps: 8 }); await page.mouse.up();
  await expect.poll(() => width(panel(page))).toBe(592);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), preferenceKey)).toBe('592');

  await page.reload(); await openWorkspaceView(page, 'Conversation'); await openPeople(page);
  await expect.poll(() => width(panel(page))).toBe(592);
  await separator(page).focus(); await page.keyboard.press('ArrowLeft'); await expect.poll(() => width(panel(page))).toBe(608);
  await page.keyboard.press('ArrowRight'); await expect.poll(() => width(panel(page))).toBe(592);
  await page.keyboard.press('Home'); await expect.poll(() => width(panel(page))).toBe(360);
  await expect(separator(page)).toHaveAttribute('aria-valuenow', '360');
  await page.keyboard.press('End'); await expect.poll(() => width(panel(page))).toBe(720);
  await expect(separator(page)).toHaveAttribute('aria-valuetext', '720 pixels wide');
  expect(await width(page.locator('.work-surface'))).toBeGreaterThanOrEqual(400);

  await panel(page).getByRole('button', { name: 'Close people panel', exact: true }).click();
  await openWorkspaceView(page, 'Overview'); await openPeople(page);
  await expect.poll(() => width(panel(page))).toBe(720);
  await separator(page).dblclick(); await expect.poll(() => width(panel(page))).toBe(480);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), preferenceKey)).toBe('480');
  await assertNoOverflow(page); await finish();
});

test('Settings presets update an open panel and preserve the chosen width through navigation collapse and viewport clamps', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const finish = await signIn(page); await openPeople(page);
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await expect(settings(page)).toBeVisible();
  await settings(page).getByRole('button', { name: /^Wide.*560px/ }).click();
  await expect.poll(() => width(panel(page))).toBe(560);
  await settings(page).getByRole('button', { name: /^Extra wide.*640px/ }).click();
  await expect.poll(() => width(panel(page))).toBe(640);
  await expect(settings(page).getByRole('slider', { name: 'Right panel width', exact: true })).toHaveValue('640');

  await page.setViewportSize({ width: 1180, height: 1000 });
  await expect.poll(async () => await width(panel(page)) + await width(page.locator('.work-surface'))).toBe(await page.locator('.resizable-panel-frame').evaluate(element => element.parentElement!.clientWidth));
  await expect.poll(() => width(page.locator('.work-surface'))).toBe(400);
  const collapse = settings(page).getByRole('checkbox', { name: /^Collapse navigation/ });
  await collapse.check(); await expect.poll(() => width(panel(page))).toBe(640);
  await collapse.uncheck(); await expect.poll(() => width(page.locator('.work-surface'))).toBe(400);
  await expect(settings(page).getByRole('slider', { name: 'Right panel width', exact: true })).toHaveValue('640');
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), preferenceKey)).toBe('640');
  await settings(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1000 }); await expect.poll(() => width(panel(page))).toBe(640);
  await assertNoOverflow(page);

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings(page).getByRole('button', { name: /^Comfortable.*480px/ }).click();
  await expect.poll(() => width(panel(page))).toBe(480);
  await settings(page).getByRole('button', { name: 'Reset layout preferences', exact: true }).click();
  await expect(collapse).not.toBeChecked();
  await page.keyboard.press('Escape'); await expect(settings(page)).toHaveCount(0);
  await panel(page).getByRole('button', { name: 'Close people panel', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings(page).getByRole('checkbox', { name: /^Collapse navigation/ }).check();
  await page.keyboard.press('Escape'); await expect(settings(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open settings', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await openPeople(page);
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await expect(settings(page)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Escape'); await expect(settings(page)).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: 'Close people panel', exact: true })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(panel(page)).toHaveCount(0);
  await finish();
});

test('a closed panel reads another tab’s saved width when it reopens without reloading', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const finish = await signIn(page); await openPeople(page);
  await expect.poll(() => width(panel(page))).toBe(480);
  await panel(page).getByRole('button', { name: 'Close people panel', exact: true }).click();
  await expect(page.locator('.resizable-panel-frame')).toHaveCount(0); await expect(settings(page)).toHaveCount(0);

  const second = await context.newPage();
  const errors: string[] = []; const writes: string[] = [];
  second.on('pageerror', error => errors.push(error.message));
  second.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && path !== '/api/auth/session' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(`${request.method()} ${path}`);
  });
  try {
    await second.setViewportSize({ width: 1440, height: 1000 }); await second.goto('/?engagement=eng-northstar&view=overview');
    await openWorkspaceView(second, 'Conversation');
    await second.getByRole('button', { name: 'Open settings', exact: true }).click();
    await settings(second).getByRole('button', { name: /^Extra wide.*640px/ }).click();
    await expect.poll(() => second.evaluate(key => localStorage.getItem(key), preferenceKey)).toBe('640');
    await settings(second).getByRole('button', { name: 'Close dialog', exact: true }).click();
    await page.bringToFront(); await openPeople(page);
    await expect.poll(() => width(panel(page))).toBe(640);
    await page.getByRole('button', { name: 'Open settings', exact: true }).click();
    await expect(settings(page).getByRole('slider', { name: 'Right panel width', exact: true })).toHaveValue('640');
    await page.keyboard.press('Escape'); await expect(settings(page)).toHaveCount(0);
    expect(errors).toEqual([]); expect(writes).toEqual([]); await finish();
  } finally { await second.close(); }
});

test('a narrow desktop stacks readable surfaces and mobile Settings opens a full-width People dialog with contained focus', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const finish = await signIn(page); await openPeople(page);
  await expect(page.locator('.resizable-panel-frame')).toHaveAttribute('data-panel-layout', 'stacked');
  await expect(separator(page)).toHaveCount(0);
  const mainBounds = await page.locator('.work-surface').boundingBox(); const panelBounds = await panel(page).boundingBox();
  expect(mainBounds).not.toBeNull(); expect(panelBounds).not.toBeNull();
  expect(mainBounds!.width).toBeGreaterThanOrEqual(400); expect(panelBounds!.width).toBe(mainBounds!.width);
  expect(mainBounds!.height).toBeGreaterThan(80); expect(panelBounds!.height).toBeGreaterThan(80);
  expect(panelBounds!.y).toBeGreaterThanOrEqual(mainBounds!.y + mainBounds!.height - 1);
  await expect(panel(page).getByRole('button', { name: 'Close people panel', exact: true })).toBeInViewport();
  await assertNoOverflow(page);
  await panel(page).getByRole('button', { name: 'Close people panel', exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(settings(page)).toBeVisible();
  expect(await settings(page).evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await settings(page).getByRole('button', { name: 'Close dialog', exact: true }).focus();
  await page.keyboard.press('Shift+Tab'); expect(await settings(page).evaluate(element => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Tab'); expect(await settings(page).evaluate(element => element.contains(document.activeElement))).toBe(true);
  await settings(page).getByRole('button', { name: /^Wide.*560px/ }).click();
  await selectSettingsSection(page, 'People & access');
  await settings(page).getByRole('button', { name: 'View people & agents', exact: true }).click();
  await expect(settings(page)).toHaveCount(0);
  const peopleDialog = page.getByRole('dialog', { name: 'People and agents', exact: true });
  await expect(peopleDialog).toBeVisible(); await expect.poll(() => width(peopleDialog)).toBe(390);
  await expect(separator(page)).toHaveCount(0);
  await expect(peopleDialog.getByRole('button', { name: 'Close people panel', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab'); expect(await peopleDialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Tab'); expect(await peopleDialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await assertNoOverflow(page); await page.keyboard.press('Escape'); await expect(peopleDialog).toHaveCount(0);
  await expect(page.locator('#workspace-heading')).toBeFocused();
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  await expect(settings(page).getByRole('slider', { name: 'Right panel width', exact: true })).toHaveValue('560');
  await settings(page).getByRole('button', { name: 'Reset layout preferences', exact: true }).click();
  await settings(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
  await finish();
});
