import { expect, test } from '@playwright/test';
import { startPreviewBoundaryFixture } from './helpers/preview-boundary.js';

test('cross-site preview redemption carries its own HttpOnly cookie through redirect, scripts, and navigation', async ({ page, context }) => {
  const fixture = await startPreviewBoundaryFixture();
  try {
    await context.addCookies([{ name: 'control_plane_fixture', value: 'must-stay-on-localhost', url: fixture.sourceUrl, httpOnly: true, sameSite: 'Strict' }]);
    await page.goto(fixture.sourceUrl);
    await page.getByRole('link', { name: 'Open preview fixture' }).click();
    await expect(page).toHaveURL(`${fixture.previewOrigin}/`);
    await expect(page.getByRole('heading', { name: 'Preview boundary fixture' })).toBeVisible();
    await page.getByRole('button', { name: 'Run fixture interaction' }).click();
    await expect(page.getByRole('status')).toHaveText('Fixture interaction passed');
    const cookies = await context.cookies(fixture.previewOrigin);
    expect(cookies.some((cookie) => cookie.name === 'control_plane_fixture')).toBe(false);
    expect(cookies.find((cookie) => cookie.name === 'coform_delivery_preview')?.httpOnly).toBe(true);
    expect(cookies.find((cookie) => cookie.name === 'coform_delivery_preview')?.sameSite).toBe('Lax');
    await page.getByRole('link', { name: 'Fixture details' }).click();
    await expect(page.getByRole('heading', { name: 'Fixture details passed' })).toBeVisible();
  } finally { await fixture.close(); }
});
