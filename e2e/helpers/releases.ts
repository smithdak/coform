import { expect, type Page } from '@playwright/test';

async function openRecord(page: Page, collection: 'Candidates' | 'History', id: string, title: string) {
  await page.getByRole('navigation', { name: 'Release sections', exact: true }).getByRole('button', { name: collection, exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search releases', exact: true }).fill(title);
  if (collection === 'Candidates') await page.getByRole('combobox', { name: 'Candidate status', exact: true }).selectOption('all');
  const group = page.getByRole('group', { name: `${collection} records`, exact: true });
  const row = group.locator(`[data-release-id="${id}"]`);
  const more = page.getByRole('button', { name: /^Show more records/ });
  while (!await row.count() && await more.isVisible()) await more.click();
  await row.click();
  await expect(page.getByRole('region', { name: collection === 'Candidates' ? 'Selected release candidate' : 'Selected release result', exact: true })).toBeFocused();
}

export const openReleaseCandidate = (page: Page, id: string, title: string) => openRecord(page, 'Candidates', id, title);
export const openReleaseResult = (page: Page, id: string, title: string) => openRecord(page, 'History', id, title);
