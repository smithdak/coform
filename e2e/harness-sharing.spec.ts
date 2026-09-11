import { expect, test, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { BudgetProjection, HarnessSessionDetail, HarnessWorkUpdate, WorkItem } from '../packages/contracts/src/index.js';
import { openWorkspaceNavigation, openWorkspaceView } from './workspace-navigation';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated fixture with deterministic injected providers.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string; jordan: string } } : undefined;
const scopePath = '/api/engagements/eng-northstar';
const harnessPath = `${scopePath}/harness`;
const screenshotPrefix = process.env['COFORM_TEST_SCREENSHOT_PREFIX'] ?? 'ux-unified';
type PublicEvent = { type: string; aggregateId: string; payload: Record<string, unknown> };
type Snapshot = {
  workItems: WorkItem[]; harnessWorkUpdates: HarnessWorkUpdate[]; events: PublicEvent[];
  artifacts: Array<{ workItemId?: string }>; evidence: Array<{ workItemId?: string }>;
  decisions: Array<{ workItemId?: string }>; runs: Array<{ workItemId?: string }>;
};

async function signIn(page: Page, actor: 'alex' | 'jordan', errors: string[]) {
  expect(access?.fixture, 'Only the explicit injected-provider fixture may execute this test.').toBe(true);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  expect(new URL(page.url()).origin).toBe(access!.url);
  await page.getByLabel('Workspace access token').fill(access!.tokens[actor]);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  await openWorkspaceNavigation(page);
  await page.getByRole('navigation', { name: 'Client spaces', exact: true }).getByRole('link', { name: /Northstar.*client space/i }).click();
  await expect(page).toHaveURL(/engagement=eng-northstar(?:&|$)/);
  await expect(page.locator('#workspace-heading')).toHaveText('Overview');
}

async function snapshot(page: Page): Promise<Snapshot> {
  const response = await page.request.get(scopePath); expect(response.status()).toBe(200);
  return response.json();
}

test('an explicitly linked session shares automatic progress and its opted-in response after its owner leaves', async ({ page: owner, browser }) => {
  test.setTimeout(120_000);
  await owner.setViewportSize({ width: 1440, height: 1000 });
  const errors: string[] = [];
  await signIn(owner, 'alex', errors);
  const teammateContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const teammate = await teammateContext.newPage();
  const stream = await teammateContext.newCDPSession(teammate);
  const published: PublicEvent[] = [];
  await stream.send('Network.enable');
  stream.on('Network.eventSourceMessageReceived', event => {
    try { const value = JSON.parse(event.data) as PublicEvent; if (value.type === 'work.native-progress') published.push(value); } catch { /* SSE keepalives are not domain events. */ }
  });
  let sessionId: string | undefined;
  try {
    await signIn(teammate, 'jordan', errors);
    const beforeResponse = await owner.request.get(`${scopePath}/budget`); expect(beforeResponse.status()).toBe(200);
    const before = await beforeResponse.json() as BudgetProjection;
    const suffix = randomUUID().slice(0, 8);
    const taskTitle = `Shared fixture outcome ${suffix}`;
    const privateTitle = `Private session title ${randomUUID()}`;
    await openWorkspaceView(owner, 'Tasks');
    await owner.getByRole('button', { name: 'New task', exact: true }).click();
    const createTask = owner.getByRole('dialog', { name: 'New task', exact: true });
    await createTask.getByRole('textbox', { name: 'Task title', exact: true }).fill(taskTitle);
    await createTask.getByRole('textbox', { name: 'Objective', exact: true }).fill('Read the explicitly shared fixture response. A session result does not accept or complete this task.');
    const createdTask = owner.waitForResponse(response => new URL(response.url()).pathname === `${scopePath}/work-items` && response.request().method() === 'POST', { timeout: 15_000 });
    await createTask.getByRole('button', { name: 'Create task', exact: true }).click();
    const taskResponse = await createdTask; expect(taskResponse.status()).toBe(201);
    const { workItem } = await taskResponse.json() as { workItem: WorkItem };
    await expect(createTask).toBeHidden();
    expect(workItem).toMatchObject({ status: 'proposed', customerAcceptance: 'pending' });
    await owner.getByRole('button', { name: 'Close work details', exact: true }).click();

    await openWorkspaceView(owner, 'Work');
    await owner.locator('.session-channel-toolbar').getByRole('button', { name: 'New session', exact: true }).click();
    await owner.locator('.session-new-options > summary').click();
    await owner.getByRole('textbox', { name: 'Session title', exact: true }).fill(privateTitle);
    await owner.getByRole('combobox', { name: 'Project', exact: true }).selectOption('northstar-fixture');
    await owner.getByRole('combobox', { name: 'Coding agent', exact: true }).selectOption('codex');
    await owner.getByRole('combobox', { name: 'Model', exact: true }).selectOption('fixture-model');
    await owner.getByRole('combobox', { name: 'Linked task', exact: true }).selectOption(workItem.id);
    const shareResults = owner.getByRole('checkbox', { name: 'Also share final responses', exact: true });
    await expect(shareResults).not.toBeChecked(); await shareResults.check();
    await owner.getByRole('button', { name: 'Create session', exact: true }).click();
    await expect(owner.locator('.session-header-copy').getByRole('heading', { name: privateTitle, exact: true })).toBeVisible();
    sessionId = new URLSearchParams(new URL(owner.url()).hash.slice(1)).get('session') ?? undefined;
    expect(sessionId).toBeTruthy();
    const detail = async (): Promise<HarnessSessionDetail> => {
      const response = await owner.context().request.get(`${harnessPath}/sessions/${sessionId}`); expect(response.status()).toBe(200);
      return response.json();
    };
    expect((await detail()).session.workLink).toMatchObject({ workItemId: workItem.id, shareResults: true, revision: 1 });

    await openWorkspaceView(teammate, 'Tasks');
    await teammate.locator('.work-card').filter({ has: teammate.getByRole('heading', { name: taskTitle, exact: true }) }).click();
    const panel = teammate.locator('.work-detail');
    await expect(panel.getByRole('heading', { name: taskTitle, exact: true })).toBeVisible();
    await expect(panel.getByRole('region', { name: 'Session updates', exact: true })).toHaveCount(0);
    // The actual deterministic provider pauses for an owner-only file request.
    // Its final response intentionally quotes this prompt; that quoted text is
    // shared only inside the explicitly opted-in final response body.
    const prompt = `approval shared response ${suffix}`;
    const finalText = `Fixture response: ${prompt}`;
    await owner.getByRole('combobox', { name: 'Maximum run time', exact: true }).selectOption('120');
    await owner.getByRole('textbox', { name: 'Prompt the coding agent', exact: true }).fill(prompt);
    await owner.getByRole('button', { name: 'Send prompt', exact: true }).click();
    const approval = owner.getByRole('region', { name: 'Agent approval request', exact: true });
    await expect(approval.getByRole('heading', { name: 'Approve fixture file change', exact: true })).toBeVisible();
    const updates = panel.getByRole('region', { name: 'Session updates', exact: true });
    await expect(updates).toContainText('Waiting for its owner');
    await expect(updates.getByRole('article')).toHaveCount(1);
    await expect(updates.getByRole('button', { name: 'Read shared response', exact: true })).toHaveCount(0);
    await expect(teammate.getByRole('region', { name: 'Agent approval request', exact: true })).toHaveCount(0);
    const waiting = (await snapshot(teammate)).harnessWorkUpdates.filter(update => update.workItemId === workItem.id);
    expect(waiting).toHaveLength(1); expect(waiting[0]).toMatchObject({ phase: 'waiting-approval', provider: 'codex', actor: { id: 'human-alex', kind: 'human' } });
    expect(waiting[0]?.result).toBeUndefined();
    await teammate.screenshot({ path: `artifacts/screenshots/${screenshotPrefix}-shared-progress-mobile.png` });

    await approval.getByRole('button', { name: 'Approve request', exact: true }).click();
    await owner.close();
    expect(owner.isClosed()).toBe(true);
    // No refresh or owner session polling drives the teammate's transition.
    await expect(updates).toContainText('Turn finished');
    await expect(updates.getByRole('article')).toHaveCount(1);
    await updates.getByRole('button', { name: 'Read shared response', exact: true }).click();
    const reader = teammate.getByRole('dialog', { name: 'Shared session response', exact: true });
    await expect(reader.locator('.native-result-prose')).toHaveText(finalText);
    await expect(reader).toContainText('Review this agent response before using it as a deliverable.');
    await teammate.screenshot({ path: `artifacts/screenshots/${screenshotPrefix}-shared-response-mobile.png` });
    await teammate.setViewportSize({ width: 1440, height: 1000 });
    await expect(reader.locator('.native-result-prose')).toHaveText(finalText);
    expect(await teammate.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await teammate.screenshot({ path: `artifacts/screenshots/${screenshotPrefix}-shared-response-desktop.png` });
    await teammate.setViewportSize({ width: 390, height: 844 });
    await reader.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(updates.getByRole('button', { name: 'Read shared response', exact: true })).toBeFocused();

    const saved = await snapshot(teammate);
    const rows = saved.harnessWorkUpdates.filter(update => update.workItemId === workItem.id);
    expect(rows).toHaveLength(1);
    const update = rows[0]!;
    expect(update).toMatchObject({ id: waiting[0]!.id, phase: 'completed', result: { body: finalText, mediaType: 'text/markdown', digest: createHash('sha256').update(finalText).digest('hex') } });
    expect(update.sequence).toBeGreaterThan(waiting[0]!.sequence);
    expect(update.result!.sourceEventIds.length).toBeGreaterThan(0);
    expect(Object.keys(update).sort()).toEqual(['actor', 'createdAt', 'id', 'phase', 'provider', 'result', 'scope', 'sequence', 'updatedAt', 'workItemId'].sort());
    const own = await detail();
    expect(own.executionReceipts).toHaveLength(1); expect(own.executionReceipts![0]).toMatchObject({ status: 'stopped', stoppedAt: update.result!.completedAt });
    for (const id of update.result!.sourceEventIds) {
      const source = own.events.find(event => event.id === id); expect(source).toBeDefined();
      expect(source?.kind).toBe('assistant'); expect(source?.parentId).toBeUndefined();
    }
    expect(own.events.some(event => event.kind === 'user' && event.text === prompt)).toBe(true);
    expect(own.events.some(event => event.kind === 'reasoning')).toBe(true);
    expect(own.events.some(event => event.kind === 'tool')).toBe(true);
    const shared = JSON.stringify(saved);
    for (const value of [privateTitle, 'An isolated source file for client Work browser verification.', 'This scripted review checks the local fixture file.', 'fixture-source.txt']) expect(shared).not.toContain(value);
    const { result: _result, ...phaseOnly } = update;
    expect(JSON.stringify(phaseOnly)).not.toContain(prompt);
    const events = saved.events.filter(event => event.type === 'work.native-progress' && event.aggregateId === workItem.id);
    expect(events.length).toBeGreaterThanOrEqual(3);
    await expect.poll(() => published.filter(event => event.aggregateId === workItem.id).length).toBeGreaterThanOrEqual(3);
    for (const event of [...events, ...published.filter(event => event.aggregateId === workItem.id)]) expect(event.payload).toEqual({ updateId: update.id, workItemId: workItem.id });
    expect(saved.workItems.find(work => work.id === workItem.id)).toEqual(workItem);
    for (const records of [saved.artifacts, saved.evidence, saved.decisions, saved.runs]) expect(records.filter(record => record.workItemId === workItem.id)).toHaveLength(0);
    const afterResponse = await teammate.request.get(`${scopePath}/budget`); expect(afterResponse.status()).toBe(200);
    const after = await afterResponse.json() as BudgetProjection;
    expect(after.budget.consumedGenerations - before.budget.consumedGenerations).toBe(1);
    expect(after.budget.consumedRuntimeSeconds - before.budget.consumedRuntimeSeconds).toBe(120);
    expect(after.budget.activeReservations).toBe(before.budget.activeReservations);
    await teammate.reload();
    await expect(teammate.locator('.work-detail').getByRole('region', { name: 'Session updates', exact: true })).toContainText('Turn finished');
    expect((await snapshot(teammate)).harnessWorkUpdates.find(row => row.id === update.id)).toEqual(update);
    expect(await teammate.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    // A failed assertion must not leave this injected fixture holding capacity.
    if (sessionId) {
      const response = await owner.context().request.get(`${harnessPath}/sessions/${sessionId}`);
      if (response.ok()) {
        const current = await response.json() as HarnessSessionDetail;
        if (['running', 'waiting-approval'].includes(current.session.status)) {
          const stopped = await owner.context().request.post(`${harnessPath}/sessions/${sessionId}/interrupt`, { headers: { Origin: access!.url, 'Idempotency-Key': randomUUID() }, data: { expectedRevision: current.session.revision } });
          expect(stopped.ok()).toBe(true);
        }
      }
    }
    await stream.detach();
    await teammateContext.close();
  }
});
