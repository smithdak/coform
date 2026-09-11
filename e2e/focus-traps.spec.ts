import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;

for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`common modal keyboard wrapping follows disclosure visibility at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    expect(access?.fixture).toBe(true);
    await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();
    const errors: string[] = []; const writes: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) {
        writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
        await route.abort('blockedbyclient');
      } else await route.continue();
    });
    try {
      const opener = page.getByRole('button', { name: 'Open settings', exact: true });
      await opener.click();
      const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
      const close = modal.getByRole('button', { name: 'Close dialog', exact: true });
      // Exercise the mounted common Modal handler with native disclosure and
      // disabled/inert/hidden descendants. These controls are browser-only fixtures.
      await modal.evaluate(dialog => {
        const fixture = document.createElement('section');
        fixture.dataset['focusFixture'] = 'true';
        fixture.innerHTML = `<details><summary>Focus fixture disclosure</summary>
          <button type="button">Outer disclosed control</button>
          <details><summary>Nested focus disclosure</summary><button type="button">Nested disclosed control</button></details>
        </details>
        <div hidden><button type="button">Hidden attribute control</button></div>
        <div inert><button type="button">Inert control</button></div>
        <fieldset disabled><button type="button">Disabled fieldset control</button></fieldset>
        <div style="visibility:hidden"><button type="button">Invisible control</button></div>
        <button type="button" style="display:none">Unrendered control</button>`;
        dialog.append(fixture);
      });
      const disclosure = modal.locator('[data-focus-fixture] > details > summary');
      const nested = modal.locator('[data-focus-fixture] > details > details > summary');
      const nestedControl = modal.getByRole('button', { name: 'Nested disclosed control', exact: true });

      await close.focus(); await page.keyboard.press('Shift+Tab');
      await expect(disclosure).toBeFocused();
      await page.keyboard.press('Tab'); await expect(close).toBeFocused();
      await disclosure.focus(); await page.keyboard.press('Enter');
      await expect(disclosure.locator('..')).toHaveAttribute('open');
      await close.focus(); await page.keyboard.press('Shift+Tab'); await expect(nested).toBeFocused();
      await page.keyboard.press('Enter'); await expect(nested.locator('..')).toHaveAttribute('open');
      await close.focus(); await page.keyboard.press('Shift+Tab'); await expect(nestedControl).toBeFocused();
      await page.keyboard.press('Tab'); await expect(close).toBeFocused();
      await disclosure.focus(); await page.keyboard.press('Enter');
      await expect(disclosure.locator('..')).not.toHaveAttribute('open');
      await close.focus(); await page.keyboard.press('Shift+Tab'); await expect(disclosure).toBeFocused();
      await page.keyboard.press('Tab'); await expect(close).toBeFocused();

      await modal.locator('[data-focus-fixture]').evaluate(element => element.remove());
      await page.keyboard.press('Escape'); await expect(modal).toHaveCount(0); await expect(opener).toBeFocused();
      expect(writes).toEqual([]); expect(errors).toEqual([]);
    } finally { await page.unrouteAll({ behavior: 'wait' }); }
  });
}
