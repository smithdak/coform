import { expect, type Page } from '@playwright/test';

export type SettingsSectionLabel = 'Project setup' | 'People & access' | 'Sources' | 'Plugins' | 'Data export' | 'Agency team' | 'Shared model accounts' | 'Execution limits' | 'Review policy' | 'Channel participation' | 'Agent connections' | 'Layout';

/** Use the same section index on desktop and the collapsed mobile picker. */
export async function selectSettingsSection(page: Page, name: SettingsSectionLabel) {
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  const browse = dialog.getByRole('button', { name: 'Browse settings', exact: true });
  if (await browse.isVisible() && await browse.getAttribute('aria-expanded') !== 'true') await browse.click();
  await dialog.getByRole('navigation', { name: 'Settings sections', exact: true }).getByRole('button', { name, exact: true }).click();
  await expect(dialog.locator('[data-settings-heading]')).toHaveText(name);
  return dialog;
}
