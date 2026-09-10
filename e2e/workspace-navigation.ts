import { expect, type Page } from '@playwright/test';

export type WorkspaceDestination = 'Overview' | 'Inbox' | 'Conversation' | 'Board' | 'Tasks' | 'Documents' | 'Releases' | 'Code' | 'Work';
const label = (view: WorkspaceDestination) => view === 'Board' ? 'Tasks' : view === 'Code' ? 'Engineering & builds' : view;

export async function openWorkspaceNavigation(page: Page) {
  const toggle = page.getByRole('button', { name: 'Open navigation', exact: true });
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  const expand = page.getByRole('button', { name: 'Expand navigation', exact: true });
  if (await expand.isVisible()) await expand.click();
}

/** Current view links are real anchors in the client sidebar, not a tab widget. */
export function workspaceLink(page: Page, view: WorkspaceDestination) {
  if (view === 'Conversation') {
    const channel = new URL(page.url()).searchParams.get('channel') || 'channel-general';
    return page.getByRole('navigation', { name: 'Channels', exact: true }).locator(`a[href*="channel=${encodeURIComponent(channel)}"]`);
  }
  if (view === 'Work') return page.getByRole('navigation', { name: 'Client areas', exact: true }).getByRole('link', { name: 'Work', exact: true });
  return page.getByRole('navigation', { name: view === 'Code' ? 'Work navigation' : 'Team navigation', exact: true }).getByRole('link', { name: new RegExp(`^${label(view)}(?:\\s|$)`) });
}

export async function openWorkspaceView(page: Page, view: WorkspaceDestination) {
  await expect(page.locator('#workspace-heading')).toBeVisible();
  await openWorkspaceNavigation(page);
  const areas = page.getByRole('navigation', { name: 'Client areas', exact: true });
  if (view === 'Code' || view === 'Work') {
    if (await areas.getByRole('link', { name: 'Work', exact: true }).getAttribute('aria-current') !== 'page') {
      await areas.getByRole('link', { name: 'Work', exact: true }).click();
      if (view === 'Code') await openWorkspaceNavigation(page);
    } else if (view === 'Work') await areas.getByRole('link', { name: 'Work', exact: true }).click();
    if (view === 'Work') return;
  } else if (await areas.getByRole('link', { name: 'Team', exact: true }).getAttribute('aria-current') !== 'page') {
    await areas.getByRole('link', { name: 'Team', exact: true }).click(); await openWorkspaceNavigation(page);
  }
  await workspaceLink(page, view).click({ timeout: 15_000 });
}

export async function openWorkspaceChannel(page: Page, name: string) {
  await expect(page.locator('#workspace-heading')).toBeVisible(); await openWorkspaceNavigation(page);
  const team = page.getByRole('navigation', { name: 'Client areas', exact: true }).getByRole('link', { name: 'Team', exact: true });
  if (await team.getAttribute('aria-current') !== 'page') { await team.click(); await openWorkspaceNavigation(page); }
  await page.getByRole('navigation', { name: 'Channels', exact: true }).getByRole('link', { name, exact: true }).click();
}
