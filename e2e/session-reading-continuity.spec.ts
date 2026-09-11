import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { HarnessEvent, HarnessSession } from '../packages/contracts/src/harness.js';
import { expandMyWorkSessions, openWorkspaceNavigation, openWorkspaceView } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicitly isolated fixture; session histories are GET-only projections.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string }; projects: Array<{ scope: HarnessSession['scope'] }> } : undefined;
const harness = '/api/engagements/eng-northstar/harness';

for (const width of [1440, 390]) test(`private session discovery, reading position, and stale attention recover at ${width}px`, async ({ page }) => {
  test.setTimeout(60_000);
  expect(access?.fixture).toBe(true);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  const scope = access!.projects.find(project => project.scope.engagementId === 'eng-northstar')!.scope;
  const sessions: HarnessSession[] = Array.from({ length: 12 }, (_, index) => ({
    id: `reading-session-${index}`, scope, ownerId: 'human-alex', title: index === 11 ? 'Older research target' : `Research session ${index + 1}`,
    provider: 'codex', connectionId: 'codex', projectId: 'northstar-fixture', model: 'fixture-model', branch: 'fixture-main',
    status: index === 2 ? 'waiting-approval' : 'idle', revision: 1,
    createdAt: new Date(Date.UTC(2026, 8, 11, 12, 30 - index)).toISOString(), updatedAt: new Date(Date.UTC(2026, 8, 11, 12, 30 - index)).toISOString(), lastSequence: 30,
    ...(index === 2 ? { pendingApprovalCount: 1, pendingApprovalId: 'reading-pending-approval' } : {}),
  }));
  const target = sessions[11]!;
  const events: HarnessEvent[] = Array.from({ length: 30 }, (_, index) => ({
    id: `reading-event-${index + 1}`, sessionId: target.id, sequence: index + 1, createdAt: '2026-09-11T12:00:00.000Z', kind: index % 2 ? 'assistant' : 'user',
    title: `Message ${index + 1}`, text: `Message ${index + 1}: Review the current navigation and task handoff.\n\nThis sample transcript provides reading context for older conversation history without invoking an agent.`, status: 'completed', operation: 'event',
  }));
  let failSessions = false;
  let failEarlier = true;
  const writes: string[] = []; const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request(); const url = new URL(request.url());
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && !url.pathname.startsWith('/api/auth/')) { writes.push(`${request.method()} ${url.pathname}`); await route.abort(); return; }
    if (request.method() === 'GET' && url.pathname === `${harness}/sessions`) {
      await route.fulfill({ status: failSessions ? 503 : 200, contentType: 'application/json', body: JSON.stringify(failSessions ? { error: 'Session status unavailable in the isolated test.' } : { sessions }) }); return;
    }
    if (request.method() === 'GET' && url.pathname === `${harness}/sessions/${target.id}`) {
      const before = url.searchParams.get('before'); const after = url.searchParams.get('after');
      if (before && failEarlier) { await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Earlier history temporarily unavailable.' }) }); return; }
      const selected = before ? events.filter(event => event.sequence < Number(before)) : after ? [] : events.filter(event => event.sequence >= 10);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ session: target, events: selected, approvals: [], hasEarlier: !before, firstSequence: selected[0]?.sequence ?? 30, lastSequence: selected.at(-1)?.sequence ?? 30 }) }); return;
    }
    await route.continue();
  });
  async function signIn() {
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();
  }
  await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url); await signIn();
  await page.goto('/?engagement=eng-northstar&view=work#sessions=all');
  const search = page.getByRole('searchbox', { name: 'Search sessions', exact: true });
  await search.fill('research');
  await page.getByRole('button', { name: /Show more sessions/ }).click();
  const row = page.getByRole('button', { name: `Open session ${target.title}`, exact: true });
  await row.click(); await expect(page.locator('.session-header-copy h2')).toHaveText(target.title);
  await page.getByRole('button', { name: 'All sessions', exact: true }).click();
  await expect(search).toHaveValue('research'); await expect(row).toBeFocused();
  await expect(page.locator('.session-history-results .session-recent-row')).toHaveCount(12);
  await row.click(); await expect(page.locator('.session-header-copy h2')).toHaveText(target.title);
  await page.goBack(); await expect(search).toHaveValue('research'); await expect(row).toBeFocused();
  await expect(page.locator('.session-history-results .session-recent-row')).toHaveCount(12);
  await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-personal-history-restored-${width}.png`, fullPage: true });
  await row.click(); await expect(page.locator('.session-header-copy h2')).toHaveText(target.title);
  const transcript = page.locator('.session-transcript');
  await transcript.evaluate(element => { element.scrollTop = 0; });
  const earlier = page.getByRole('button', { name: 'Load earlier events', exact: true });
  await earlier.click(); await expect(transcript.getByRole('alert')).toBeVisible();
  await expect(page.locator('[data-message-id="reading-event-1"]')).toHaveCount(0);
  const anchor = page.locator('[data-message-id="reading-event-10"]');
  const beforeOffset = await anchor.evaluate(element => element.getBoundingClientRect().top - element.closest('.session-transcript')!.getBoundingClientRect().top);
  failEarlier = false;
  await earlier.click();
  await expect(anchor).toBeFocused();
  await expect(page.locator('[data-message-id="reading-event-1"]')).toHaveCount(1);
  const position = await transcript.evaluate(element => {
    const message = element.querySelector('[data-message-id="reading-event-10"]')!;
    return { offset: message.getBoundingClientRect().top - element.getBoundingClientRect().top, scroll: element.scrollTop };
  });
  expect(Math.abs(position.offset - beforeOffset)).toBeLessThan(2); expect(position.scroll).toBeGreaterThan(1000);
  await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-personal-reading-restored-${width}.png`, fullPage: true });
  await openWorkspaceView(page, 'Overview');
  await openWorkspaceNavigation(page); await expandMyWorkSessions(page);
  const nav = page.getByRole('navigation', { name: 'My work', exact: true });
  await expect(nav.locator('.session-attention-count')).toBeVisible();
  failSessions = true;
  await expect(nav).toContainText('These are the last known sessions.', { timeout: 10_000 });
  await expect(nav.locator('.session-attention-count')).toHaveCount(0);
  await expect(nav.locator('.session-nav-item small')).toHaveText(['Last known', 'Last known', 'Last known']);
  await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-personal-stale-status-${width}.png`, fullPage: true });
  failSessions = false; await nav.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(nav.locator('.session-attention-count')).toBeVisible();
  await nav.getByRole('link', { name: /^All sessions/ }).click(); await expect(search).toHaveValue('research');
  await openWorkspaceNavigation(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByLabel('Workspace access token')).toBeVisible(); await signIn();
  await openWorkspaceNavigation(page); await expandMyWorkSessions(page);
  await page.getByRole('navigation', { name: 'My work', exact: true }).getByRole('link', { name: /^All sessions/ }).click();
  await expect(search).toHaveValue(''); await expect(page.locator('.session-history-results .session-recent-row')).toHaveCount(8);
  expect(writes).toEqual([]); expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.request.delete('/api/auth/session', { headers: { Origin: access!.url } });
});
