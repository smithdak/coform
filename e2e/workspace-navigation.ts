import { expect, type Page } from '@playwright/test';

export type WorkspaceDestination = 'Overview' | 'Inbox' | 'Conversation' | 'Board' | 'Tasks' | 'Documents' | 'Releases' | 'Code' | 'Work';
const label = (view: WorkspaceDestination) => view === 'Board' ? 'Tasks' : view === 'Code' ? 'Engineering & builds' : view;

export async function openWorkspaceNavigation(page: Page) {
  const toggle = page.getByRole('button', { name: 'Open navigation', exact: true });
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  const expand = page.getByRole('button', { name: 'Expand navigation', exact: true });
  if (await expand.isVisible()) await expand.click();
}

/** Legacy fixtures can contain several client partitions; switching remains explicit. */
export async function openClientWorkspace(page: Page, clientName: string) {
  await openWorkspaceNavigation(page);
  await page.getByRole('button', { name: 'Switch project', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Projects', exact: true });
  const workspace = picker.getByRole('combobox', { name: 'Client workspace', exact: true });
  if (await workspace.count()) {
    const option = workspace.getByRole('option').filter({ hasText: clientName }).first();
    await workspace.selectOption(await option.getAttribute('value') ?? '');
  }
  await picker.getByRole('navigation', { name: 'Projects', exact: true }).getByRole('link').first().click();
}

export async function openProject(page: Page, name: string) {
  await openWorkspaceNavigation(page);
  await page.getByRole('button', { name: 'Switch project', exact: true }).click();
  await page.getByRole('dialog', { name: 'Projects', exact: true }).getByRole('link', { name: `${name} project`, exact: true }).click();
}

/** Current view links are real anchors in the client sidebar, not a tab widget. */
export function workspaceLink(page: Page, view: WorkspaceDestination) {
  if (view === 'Conversation') {
    const channel = new URL(page.url()).searchParams.get('channel') || 'channel-general';
    return page.getByRole('navigation', { name: 'Channels', exact: true }).locator(`a[href*="channel=${encodeURIComponent(channel)}"]`);
  }
  if (view === 'Work') return page.getByRole('navigation', { name: 'My work', exact: true }).getByRole('link', { name: 'My work home', exact: true });
  return page.getByRole('navigation', { name: 'Workspace pages', exact: true }).getByRole('link', { name: new RegExp(`^${label(view)}(?:\\s|$)`) });
}

export async function openWorkspaceView(page: Page, view: WorkspaceDestination) {
  await expect(page.locator('#workspace-heading')).toBeVisible();
  await openWorkspaceNavigation(page);
  if (view === 'Conversation') await expandChannels(page);
  await workspaceLink(page, view).click({ timeout: 15_000 });
}

export async function openWorkspaceChannel(page: Page, name: string) {
  await expect(page.locator('#workspace-heading')).toBeVisible(); await openWorkspaceNavigation(page);
  await expandChannels(page);
  await page.getByRole('navigation', { name: 'Channels', exact: true }).getByRole('link', { name, exact: true }).click();
}

async function expandChannels(page: Page) {
  const expand = page.getByRole('button', { name: 'Expand channels', exact: true });
  if (await expand.isVisible()) await expand.click();
  const all = page.getByRole('button', { name: /^Show all \d+ channels$/ });
  if (await all.isVisible()) await all.click();
}

export async function expandMyWorkSessions(page: Page) {
  const expand = page.getByRole('button', { name: 'Expand My work sessions', exact: true });
  if (await expand.isVisible()) await expand.click();
}

export async function openWorkspaceSession(page: Page, title: string) {
  await openWorkspaceNavigation(page);
  await expandMyWorkSessions(page);
  const child = page.locator('.session-nav-item').filter({ hasText: title });
  if (await child.count()) { await child.click(); return; }
  await page.getByRole('navigation', { name: 'My work', exact: true }).getByRole('link', { name: /^All sessions/ }).click();
  await page.getByRole('searchbox', { name: 'Search sessions', exact: true }).fill(title);
  await page.getByRole('button', { name: `Open session ${title}`, exact: true }).click();
}
