import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { HarnessApproval, HarnessCatalog, HarnessEvent, HarnessSession } from '../packages/contracts/src/harness.js';
import { openWorkspaceSession } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires an explicit isolated fixture; all approval decisions are browser projections.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string }; projects: Array<{ scope: HarnessSession['scope'] }> } : undefined;
const harness = '/api/engagements/eng-northstar/harness';

for (const width of [1440, 390]) test(`agent requests guide an exact decision and retain answers through recovery at ${width}px`, async ({ page }) => {
  expect(access?.fixture).toBe(true);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  const scope = access!.projects.find(project => project.scope.engagementId === 'eng-northstar')!.scope;
  let session: HarnessSession = { id: `guided-approval-${width}`, scope, ownerId: 'human-alex', title: 'Review a release note', provider: 'codex', connectionId: 'codex', projectId: 'northstar-fixture', model: 'fixture-model', reasoningEffort: 'default', approvalPolicy: 'default', branch: 'fixture-main', status: 'waiting-approval', revision: 1, createdAt: '2026-09-11T12:00:00.000Z', updatedAt: '2026-09-11T12:00:00.000Z', lastSequence: 1 };
  const exactCommand = 'pnpm test --filter release-notes -- --include customer-facing-changes';
  let approval: HarnessApproval = { id: 'guided-command', sessionId: session.id, turnId: 'guided-turn', revision: 3, kind: 'command', title: 'Run the focused checks', description: 'These checks verify the release note links before the draft is shared.', data: { method: 'item/commandExecution/requestApproval', params: { command: exactCommand, cwd: '/workspace/northstar/release-notes' } }, status: 'pending', createdAt: session.createdAt };
  const questionApproval = (id: string, revision: number): HarnessApproval => ({ id, sessionId: session.id, turnId: 'guided-turn', revision, kind: 'input', title: 'Choose the release note audience', description: 'The audience determines how much implementation detail belongs in this draft.', questions: [{ id: 'audience', question: 'Who should this release note address?', options: ['Customers using the new dashboard', 'The engineering team', 'Both audiences'] }, { id: 'detail', question: 'What should the agent emphasize?' }], status: 'pending', createdAt: session.createdAt });
  const event: HarnessEvent = { id: 'guided-event', sessionId: session.id, sequence: 1, createdAt: session.createdAt, kind: 'assistant', title: 'Draft review', text: 'I can tailor the release note once you choose its audience.', status: 'completed', operation: 'event' };
  const catalog: HarnessCatalog = { available: true, projects: [{ id: session.projectId, name: 'Fixture project' }], connections: [{ id: 'codex', provider: 'codex', name: 'Codex', status: 'ready', models: [{ id: 'fixture-model', name: 'Fixture model', isDefault: true }], approvalPolicies: [] }] };
  const decisions: Array<{ path: string; key: string | undefined; body: Record<string, unknown> }> = [];
  const unexpectedWrites: string[] = []; const errors: string[] = [];
  let loseNextResponse = false;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request(); const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname === `${harness}/sessions/${session.id}/approvals/${approval.id}`) {
      const body = request.postDataJSON() as Record<string, unknown>;
      decisions.push({ path: url.pathname, key: request.headers()['idempotency-key'], body });
      if (loseNextResponse) { loseNextResponse = false; await route.abort('failed'); return; }
      approval = { ...approval, status: body['decision'] === 'approve' ? 'approved' : 'denied', revision: approval.revision + 1 };
      session = { ...session, status: 'idle', revision: session.revision + 1 };
      await route.fulfill({ json: { approval, session } }); return;
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && !url.pathname.startsWith('/api/auth/')) { unexpectedWrites.push(`${request.method()} ${url.pathname}`); await route.abort(); return; }
    if (request.method() === 'GET' && url.pathname === `${harness}/catalog`) { await route.fulfill({ json: catalog }); return; }
    if (request.method() === 'GET' && url.pathname === `${harness}/sessions`) { await route.fulfill({ json: { sessions: [session] } }); return; }
    if (request.method() === 'GET' && url.pathname === `${harness}/sessions/${session.id}`) { await route.fulfill({ json: { session, events: url.searchParams.has('after') ? [] : [event], approvals: [approval], hasEarlier: false, firstSequence: 1, lastSequence: 1 } }); return; }
    await route.continue();
  });
  await page.goto('/'); expect(new URL(page.url()).origin).toBe(access!.url);
  await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toBeVisible();
  const region = page.getByRole('region', { name: 'Agent approval request', exact: true });
  const openRequest = async () => {
    await page.goto(`/?engagement=eng-northstar&view=work#session=${session.id}&approval=${approval.id}`);
    await expect(region).toBeFocused();
    await expect(region.getByRole('heading', { name: approval.title, exact: true })).toBeInViewport({ ratio: 1 });
    await expect(region.getByText(approval.description, { exact: true })).toBeInViewport({ ratio: 1 });
  };
  await openRequest();
  await expect(region.locator('.session-approval-context')).toContainText(exactCommand);
  await expect(region.locator('.session-approval-context')).toContainText('/workspace/northstar/release-notes');
  await expect(page.getByRole('textbox', { name: 'Prompt the coding agent', exact: true })).toBeHidden();
  await expect(region.locator('pre')).toBeHidden();
  await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-confirmation-command-${width}.png` });
  expect(decisions).toEqual([]);
  await region.getByRole('button', { name: 'Deny request', exact: true }).click();
  await expect(region).toHaveCount(0);
  expect(decisions).toHaveLength(1); expect(decisions[0]!.body).toEqual({ expectedRevision: 3, decision: 'deny' });

  approval = questionApproval('guided-input', 7); session = { ...session, status: 'waiting-approval', revision: session.revision + 1 };
  await openRequest();
  const audience = region.getByRole('radio', { name: 'The engineering team', exact: true });
  const detail = region.getByRole('textbox', { name: 'What should the agent emphasize?', exact: true });
  const send = region.getByRole('button', { name: 'Send response', exact: true });
  await expect(region.getByRole('radio')).toHaveCount(3);
  await expect(region.locator('input:checked')).toHaveCount(0); await expect(detail).toHaveValue('');
  await expect(send).toBeDisabled(); await expect(region.getByRole('button', { name: 'Deny request', exact: true })).toBeEnabled();
  await expect(region.getByRole('status')).toContainText('2 questions need answers');
  await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-confirmation-input-${width}.png` });
  await audience.check(); await expect(send).toBeDisabled();
  await expect(region.getByRole('status')).toContainText('1 question needs an answer');
  await detail.fill('Explain the error recovery and keep the customer wording intact.');
  await expect(send).toBeEnabled();
  await page.locator('.session-draft-disclosure > summary').click();
  const prompt = page.getByRole('textbox', { name: 'Prompt the coding agent', exact: true });
  await prompt.fill('Keep this next prompt while I answer the current request.');
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeDisabled();
  await page.locator('.session-draft-disclosure > summary').click();
  await page.locator('.session-channel-toolbar').getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Opening prompt', exact: true })).toBeVisible();
  await openWorkspaceSession(page, session.title);
  await page.getByRole('button', { name: 'Review request', exact: true }).click();
  await expect(region).toBeFocused(); await expect(audience).toBeChecked();
  await expect(detail).toHaveValue('Explain the error recovery and keep the customer wording intact.');
  expect(decisions).toHaveLength(1);
  loseNextResponse = true;
  await send.click();
  const retry = region.getByRole('button', { name: 'Retry exact request', exact: true });
  await expect(retry).toBeInViewport({ ratio: 1 }); await expect(retry).toBeFocused();
  await expect(send).toHaveCount(0); await expect(audience).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Deny request', exact: true })).toHaveCount(0);
  await expect(region.getByRole('status')).toContainText('Retry the exact request to check its outcome.');
  expect(decisions).toHaveLength(2);
  expect(decisions[1]!.body).toEqual({ expectedRevision: 7, decision: 'approve', answers: { audience: ['The engineering team'], detail: ['Explain the error recovery and keep the customer wording intact.'] } });
  await page.screenshot({ path: `artifacts/screenshots/ux-guided-work-confirmation-request-recovery-${width}.png` });
  await page.locator('.session-channel-toolbar').getByRole('button', { name: 'New session', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Opening prompt', exact: true })).toBeVisible();
  await openWorkspaceSession(page, session.title);
  await expect(retry).toBeVisible(); expect(decisions).toHaveLength(2);
  await retry.click(); await expect(region).toHaveCount(0);
  expect(decisions).toHaveLength(3); expect(decisions[2]).toEqual(decisions[1]); expect(decisions[1]!.key).toBeTruthy();
  await expect(prompt).toBeVisible(); await expect(prompt).toHaveValue('Keep this next prompt while I answer the current request.');
  await expect(page.getByRole('button', { name: 'Send prompt', exact: true })).toBeEnabled();

  session = { ...session, status: 'running', revision: session.revision + 1 };
  await page.goto(`/?engagement=eng-northstar&view=work#session=${session.id}`);
  await expect(page.locator('.session-header-meta')).toHaveText('Working');
  await prompt.fill('Still drafting when the agent asks a question');
  approval = questionApproval('guided-decline', 11); session = { ...session, status: 'waiting-approval', revision: session.revision + 1 };
  await expect(page.locator('.session-attention')).toContainText('The agent needs your answer to continue.');
  await expect(prompt).toBeVisible(); await expect(prompt).toBeFocused();
  await expect(prompt).toHaveValue('Still drafting when the agent asks a question');
  await prompt.press('End'); await prompt.press('!');
  await expect(prompt).toHaveValue('Still drafting when the agent asks a question!');
  await expect(send).toBeDisabled();
  await page.getByRole('button', { name: 'Review request', exact: true }).click();
  await expect(region).toBeFocused();
  await region.getByRole('button', { name: 'Deny request', exact: true }).click();
  await expect(region).toHaveCount(0);
  expect(decisions).toHaveLength(4); expect(decisions[3]!.body).toEqual({ expectedRevision: 11, decision: 'deny', answers: {} });
  expect(unexpectedWrites).toEqual([]); expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.request.delete('/api/auth/session', { headers: { Origin: access!.url } });
});
