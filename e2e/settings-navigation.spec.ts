import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { openClientWorkspace } from './workspace-navigation';
import { selectSettingsSection } from './settings-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the isolated client fixture and explicit access file; no installed data.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');

async function contained(dialog: Locator) {
  expect(await dialog.evaluate(element => {
    const content = element.querySelector<HTMLElement>('.settings-content')!;
    const panel = element.querySelector<HTMLElement>('.settings-panel:not([hidden])')!;
    const bounds = content.getBoundingClientRect();
    const controls = [...panel.querySelectorAll<HTMLElement>('input, select, textarea, button, a')].filter(control => control.getClientRects().length);
    return {
      overflow: [element, content, panel].some(item => item.scrollWidth > item.clientWidth + 1),
      clipped: controls.filter(control => { const rect = control.getBoundingClientRect(); return rect.left < bounds.left - 1 || rect.right > bounds.right + 1; }).map(control => control.textContent),
    };
  })).toEqual({ overflow: false, clipped: [] });
  expect(await dialog.evaluate(async element => (await (window as unknown as { axe: { run: (element: Element, options: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(element, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations)).toEqual([]);
}
async function selectedHeading(page: Page, label: string) {
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog.locator('[data-settings-heading]')).toHaveText(label);
  await expect(dialog.locator('[data-settings-heading]')).toBeFocused();
  expect(await dialog.locator('.settings-content').evaluate(element => element.scrollTop)).toBe(0);
  return dialog;
}

for (const viewport of [{ label: 'desktop', width: 1440, height: 1000 }, { label: 'mobile', width: 390, height: 844 }]) {
  test(`Settings search, scoped sections and loaded controls remain keyboard accessible on ${viewport.label}`, async ({ page }) => {
    test.setTimeout(60_000); await page.setViewportSize(viewport);
    expect(access?.fixture).toBe(true);
    const errors: string[] = []; const writes: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { const path = new URL(request.url()).pathname; if (path.startsWith('/api/') && path !== '/api/auth/session' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(`${request.method()} ${path}`); });
    await page.goto('/'); expect(new URL(page.url()).origin).toBe(new URL(access!.url).origin);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible(); await openClientWorkspace(page, 'Northstar');
    const data = await (await page.request.get('/api/engagements/eng-northstar')).json() as { engagement: { name: string } };
    const beforeBudget = await (await page.request.get('/api/engagements/eng-northstar/budget')).json();
    const opener = page.getByRole('button', { name: 'Open settings', exact: true }); await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(dialog.locator('.modal-header p')).toHaveText(`Northstar · ${data.engagement.name}`);
    const search = dialog.getByRole('searchbox', { name: 'Search settings', exact: true });
    const browse = dialog.getByRole('button', { name: 'Browse settings', exact: true });
    const nav = dialog.getByRole('navigation', { name: 'Settings sections', exact: true });
    if (viewport.label === 'desktop') {
      // Layout is the final item. Its initial active row must be scrolled into the independent index.
      await expect.poll(() => nav.getByRole('button', { name: 'Layout', exact: true }).evaluate(button => { const row = button.getBoundingClientRect(); const list = button.closest('nav')!.getBoundingClientRect(); return row.top >= list.top && row.bottom <= list.bottom + 1; })).toBe(true);
    } else {
      await expect(browse).toHaveAttribute('aria-expanded', 'false'); await browse.click(); await expect(nav).toBeVisible();
      await browse.click(); await expect(nav).toBeHidden(); await expect(dialog.getByRole('slider', { name: 'Right panel width', exact: true })).toBeVisible();
    }
    await search.fill('approval'); await search.press('ArrowDown');
    await expect(nav.getByRole('button', { name: 'Review policy', exact: true })).toBeFocused(); await page.keyboard.press('Enter');
    await selectedHeading(page, 'Review policy'); await expect(dialog.getByRole('combobox', { name: 'Reviewer requirement', exact: true })).toBeVisible();
    await page.addScriptTag({ path: axePath }); await contained(dialog);
    if (viewport.label === 'mobile') await expect(browse).toHaveAttribute('aria-expanded', 'false');
    await dialog.locator('.settings-content').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await search.fill('budget'); await search.press('Enter'); await selectedHeading(page, 'Execution limits');
    await expect(dialog.getByRole('textbox', { name: 'Concurrent executions', exact: true })).toBeVisible();
    await contained(dialog);
    await search.fill('no-matching-setting'); await expect(nav.getByRole('status')).toContainText('No settings match');
    await dialog.getByRole('button', { name: 'Clear settings search', exact: true }).click(); await expect(search).toBeFocused();
    await selectSettingsSection(page, 'Plugins'); await selectedHeading(page, 'Plugins');
    await expect(dialog.getByRole('button', { name: 'Review Agency delivery workflows', exact: true })).toBeVisible();
    if (viewport.label === 'mobile') await page.setViewportSize({ width: 320, height: 844 });
    await contained(dialog); // Long catalog actions must wrap inside the narrower Settings content area.
    await dialog.locator('.settings-content').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await contained(dialog);
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).focus(); await page.keyboard.press('Shift+Tab');
    expect(await dialog.evaluate(element => element.contains(document.activeElement) && !document.activeElement?.closest('[hidden]'))).toBe(true);
    await page.keyboard.press('Tab'); await expect(dialog.getByRole('button', { name: 'Close dialog', exact: true })).toBeFocused();
    await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0); await expect(opener).toBeFocused();
    expect(errors).toEqual([]); expect(writes).toEqual([]);
    expect(await (await page.request.get('/api/engagements/eng-northstar/budget')).json()).toEqual(beforeBudget);
  });
}
