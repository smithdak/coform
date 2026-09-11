import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { AttentionItem, WorkItem } from '../packages/contracts/src/index.js';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated client Work fixture and its temporary access file.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;

test('a successful reduced Inbox projection removes a prior read announcement as well as its row', async ({ page }) => {
  expect(access?.fixture, 'Only the explicit isolated fixture may create this human task.').toBe(true);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  expect(new URL(page.url()).origin).toBe(new URL(access!.url).origin);
  await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');

  const title = `Restricted Inbox subject ${randomUUID().slice(0, 8)}`;
  const created = await page.request.post('/api/engagements/eng-northstar/work-items', {
    data: { title, objective: 'Human-only Inbox announcement recovery fixture.', assigneeId: 'human-alex', inputArtifactIds: [] },
    headers: { Origin: new URL(access!.url).origin, 'idempotency-key': randomUUID() },
  });
  expect(created.status()).toBe(201);
  const { workItem } = await created.json() as { workItem: WorkItem };
  const inboxPath = '/api/client-spaces/space-northstar/inbox';
  const before = await page.request.get(inboxPath);
  expect(before.status()).toBe(200);
  const item = (await before.json() as { items: AttentionItem[] }).items.find(candidate => candidate.title === title);
  expect(item).toBeDefined();

  await page.goto('/?engagement=eng-northstar&view=inbox');
  const inbox = page.getByRole('region', { name: 'Your Inbox', exact: true });
  const row = inbox.locator('.inbox-item').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await row.getByRole('button', { name: 'Mark read', exact: true }).click();
  await expect(row.getByRole('button', { name: 'Mark unread', exact: true })).toBeVisible();
  const announcement = inbox.locator('.sr-only[role="status"]');
  await expect(announcement).toHaveText(`${title} marked read.`);

  // Model a successful authorized refresh that no longer includes this item; do not change real fixture membership.
  await page.route(url => url.pathname === inboxPath, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const data = await response.json() as { items: AttentionItem[] };
    await route.fulfill({ response, json: { ...data, items: data.items.filter(candidate => candidate.id !== item!.id) } });
  });
  await inbox.getByRole('button', { name: 'Refresh Inbox', exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(announcement).toBeEmpty();
  expect(await inbox.textContent()).not.toContain(title);
  await expect(inbox.locator('.error-notice')).toHaveCount(0);

  const recorded = await page.request.get(inboxPath);
  expect(recorded.status()).toBe(200);
  expect((await recorded.json() as { items: AttentionItem[] }).items.find(candidate => candidate.id === item!.id)?.readState).toBe('read');
  const engagement = await page.request.get('/api/engagements/eng-northstar');
  expect(engagement.status()).toBe(200);
  const state = await engagement.json() as { workItems: WorkItem[]; runs: Array<{ workItemId: string }> };
  expect(state.workItems.find(candidate => candidate.id === workItem.id)?.status).toBe('proposed');
  expect(state.runs.filter(run => run.workItemId === workItem.id)).toEqual([]);
  expect(errors).toEqual([]);
});
