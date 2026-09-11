import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { HarnessCatalog, HarnessEvent, HarnessSession } from '../packages/contracts/src/harness.js';
import { expandMyWorkSessions, openWorkspaceNavigation } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires an explicit isolated fixture; session and catalog data are GET-only projections.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string }; projects: Array<{ scope: HarnessSession['scope'] }> } : undefined;
const harness = '/api/engagements/eng-northstar/harness';

function heldCatalog(outcome: 'ready' | 'error' | 'removed' = 'ready') {
  let release!: () => void;
  const wait = new Promise<void>(done => { release = done; });
  return { outcome, wait, release, requests: 0, settled: 0 };
}

for (const width of [1440, 390]) test(`session history stays independent of setup and agent options recover without losing private work at ${width}px`, async ({ page }) => {
  expect(access?.fixture).toBe(true);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  const scope = access!.projects.find(project => project.scope.engagementId === 'eng-northstar')!.scope;
  const session: HarnessSession = {
    id: 'catalog-review-session', scope, ownerId: 'human-alex', title: 'Retained private research', provider: 'codex', connectionId: 'codex',
    projectId: 'northstar-fixture', model: 'fixture-model', reasoningEffort: 'default', approvalPolicy: 'default', branch: 'fixture-main',
    status: 'idle', revision: 1, createdAt: '2026-09-11T12:00:00.000Z', updatedAt: '2026-09-11T12:00:00.000Z', lastSequence: 1,
  };
  const event: HarnessEvent = { id: 'catalog-review-event', sessionId: session.id, sequence: 1, createdAt: session.createdAt, kind: 'assistant', title: 'Recorded response', text: 'This retained response remains readable while agent options are checked.', status: 'completed', operation: 'event' };
  const sessions = [session, ...Array.from({ length: 3 }, (_, index) => ({ ...session, id: `catalog-history-${index}`, title: `Other research ${index + 1}`, lastSequence: 0 }))];
  const catalog: HarnessCatalog = { available: true, projects: [{ id: session.projectId, name: 'Northstar fixture project' }], connections: [{
    id: 'codex', provider: 'codex', name: 'Codex', status: 'ready', modelCatalogStatus: 'available',
    models: [{ id: 'fixture-model', name: 'Fixture model', isDefault: true, reasoningEfforts: [{ id: 'high', name: 'High' }] }],
    approvalPolicies: [{ id: 'on-request', name: 'Review actions', description: 'The fixture asks before changing a file.' }], defaultApprovalPolicy: 'on-request',
  }] };
  let gate = heldCatalog();
  const gates = [gate];
  const writes: string[] = []; const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request(); const url = new URL(request.url());
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && !url.pathname.startsWith('/api/auth/')) { writes.push(`${request.method()} ${url.pathname}`); await route.abort(); return; }
    if (request.method() === 'GET' && url.pathname === `${harness}/catalog`) {
      const current = gate; current.requests += 1; await current.wait;
      const result = structuredClone(catalog);
      if (current.outcome === 'removed') result.connections[0]!.models = [{ id: 'replacement-model', name: 'Replacement model', isDefault: true }];
      await route.fulfill({ status: current.outcome === 'error' ? 503 : 200, contentType: 'application/json', body: JSON.stringify(current.outcome === 'error' ? { error: 'Agent options temporarily unavailable.' } : result) });
      current.settled += 1; return;
    }
    if (request.method() === 'GET' && url.pathname === `${harness}/sessions`) { await route.fulfill({ json: { sessions } }); return; }
    if (request.method() === 'GET' && url.pathname === `${harness}/sessions/${session.id}`) { await route.fulfill({ json: { session, events: url.searchParams.has('after') ? [] : [event], approvals: [], hasEarlier: false, firstSequence: 1, lastSequence: 1 } }); return; }
    if (request.method() === 'GET' && url.pathname === `${harness}/projects/${session.projectId}/branches`) { await route.fulfill({ json: { projectId: session.projectId, branches: [{ name: 'fixture-main', commit: 'a'.repeat(40), current: true }], currentBranch: 'fixture-main', headCommit: 'a'.repeat(40) } }); return; }
    await route.continue();
  });
  try {
    await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();
    await page.goto('/?engagement=eng-northstar&view=work#sessions=all');
    await expect.poll(() => gate.requests).toBeGreaterThan(0);
    const search = page.getByRole('searchbox', { name: 'Search sessions', exact: true });
    const opening = page.getByRole('textbox', { name: 'Opening prompt', exact: true });
    const newSession = page.locator('.session-channel-toolbar').getByRole('button', { name: 'New session', exact: true });
    await expect(search).toBeInViewport({ ratio: 1 });
    await expect(opening).toHaveCount(0);
    await expect(page.getByText('Loading session options…', { exact: true })).toHaveCount(0);
    await search.fill('research');
    const searchTop = await search.evaluate(element => element.getBoundingClientRect().top);
    gate.release(); await expect.poll(() => gate.settled).toBeGreaterThan(0);
    await expect(search).toBeFocused(); await expect(search).toHaveValue('research');
    await expect(opening).toHaveCount(0);
    expect(Math.abs(await search.evaluate(element => element.getBoundingClientRect().top) - searchTop)).toBeLessThan(2);
    await page.screenshot({ path: `artifacts/screenshots/ux-goal-session-history-${width}.png` });
    await newSession.click(); await expect(opening).toBeFocused();
    await opening.fill('Keep this opening draft while I browse older sessions.');
    await page.getByRole('combobox', { name: 'Reasoning effort', exact: true }).selectOption('high');
    await openWorkspaceNavigation(page); await expandMyWorkSessions(page);
    await page.getByRole('navigation', { name: 'My work', exact: true }).getByRole('link', { name: /^All sessions/ }).click();
    await expect(search).toHaveValue('research'); await expect(opening).toHaveCount(0);
    await newSession.click(); await expect(opening).toBeFocused();
    await expect(opening).toHaveValue('Keep this opening draft while I browse older sessions.');
    await expect(page.getByRole('combobox', { name: 'Reasoning effort', exact: true })).toHaveValue('high');

    gate = heldCatalog('error'); gates.push(gate);
    await page.goto(`/?engagement=eng-northstar&view=work#session=${session.id}`);
    await expect.poll(() => gate.requests).toBeGreaterThan(0);
    const agentOptions = page.locator('.session-agent-options');
    const response = page.locator('.session-message-assistant');
    const prompt = page.getByRole('textbox', { name: 'Prompt the coding agent', exact: true });
    const send = page.getByRole('button', { name: 'Send prompt', exact: true });
    const unavailableSelection = page.getByText('A selected model or permission is no longer available. Review the controls before sending.', { exact: true });
    await expect(response).toContainText(event.text!);
    await expect(agentOptions).toHaveText('Loading agent options…');
    await expect(unavailableSelection).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Check connections', exact: true })).toHaveCount(0);
    await prompt.fill('Keep my next prompt while loading options.'); await expect(send).toBeDisabled();
    await page.screenshot({ path: `artifacts/screenshots/ux-goal-session-options-loading-${width}.png` });
    gate.release();
    await expect(agentOptions.getByRole('alert')).toContainText('Agent options could not be loaded.');
    await expect(agentOptions.getByRole('alert')).toContainText('Request failed (503)');
    await expect(response).toContainText(event.text!); await expect(prompt).toHaveValue('Keep my next prompt while loading options.');
    await expect(send).toBeDisabled(); await expect(unavailableSelection).toHaveCount(0);
    await page.screenshot({ path: `artifacts/screenshots/ux-goal-session-options-error-${width}.png` });
    gate = heldCatalog(); gates.push(gate);
    await agentOptions.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect.poll(() => gate.requests).toBeGreaterThan(0); await expect(send).toBeDisabled();
    gate.release();
    await expect(agentOptions.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('fixture-model');
    await expect(agentOptions.getByRole('alert')).toHaveCount(0); await expect(unavailableSelection).toHaveCount(0);
    await expect(prompt).toHaveValue('Keep my next prompt while loading options.'); await expect(send).toBeEnabled();
    await expect(response).toContainText(event.text!);
    await page.screenshot({ path: `artifacts/screenshots/ux-goal-session-options-recovered-${width}.png` });

    gate = heldCatalog('removed'); gates.push(gate); gate.release();
    await page.reload();
    await expect(unavailableSelection).toBeVisible();
    await prompt.fill('A removed selection still requires review.'); await expect(send).toBeDisabled();
    await expect(response).toContainText(event.text!);
    expect(writes).toEqual([]); expect(errors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.request.delete('/api/auth/session', { headers: { Origin: access!.url } });
  } finally {
    for (const current of gates) current.release();
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'wait' }).catch(error => { if (!page.isClosed()) throw error; });
  }
});
