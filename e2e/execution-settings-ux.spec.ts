import { selectSettingsSection } from './settings-navigation';
import { openWorkspaceView } from './workspace-navigation';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { BudgetProjectionSchema, type BudgetProjection } from '../packages/contracts/src/index.js';

const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string; jordan: string } };
const budgetPath = '/api/engagements/eng-northstar/budget';
type Policy = { expectedRevision: number; limitMinor: number; runtimeLimitSeconds: number; generationLimit: number; concurrencyLimit: number };
type Command = { method: string; key: string; body: string };

/** All UI budget traffic is browser-local. No route.fetch/continue exists here. */
async function budgetFixture(page: Page) {
  let installed: BudgetProjection | undefined;
  let current: BudgetProjection | undefined;
  let loseNextResponse = false;
  let failReads = false;
  let failedReads = 0;
  const commands: Command[] = [];
  const unexpectedWrites: string[] = [];
  const receipts = new Map<string, { body: string; result: BudgetProjection }>();
  // Install before sign-in. Even an unexpected budget write is never forwarded.
  await page.context().route((url) => url.pathname.startsWith('/api/') && /\/budget(?:\/|$)/.test(url.pathname), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET') {
      if (path !== budgetPath || !current || failReads) {
        failedReads++;
        await route.fulfill({ status: 503, json: { error: { code: 'BROWSER_LOCAL_ACCOUNTING_UNAVAILABLE', message: 'Browser-local allowance refresh is unavailable.' } } });
      } else await route.fulfill({ status: 200, json: structuredClone(current) });
      return;
    }
    if (path !== `${budgetPath}/policy` || request.method() !== 'PUT' || !current) {
      unexpectedWrites.push(`${request.method()} ${path}`);
      await route.abort('blockedbyclient');
      return;
    }
    const command = { method: request.method(), key: request.headers()['idempotency-key'] ?? '', body: request.postData() ?? '' };
    commands.push(command);
    if (!command.key) { await route.fulfill({ status: 400, json: { error: { code: 'IDEMPOTENCY_REQUIRED', message: 'A stable command key is required by this browser fixture.' } } }); return; }
    const receipt = receipts.get(command.key);
    if (receipt && receipt.body !== command.body) { await route.fulfill({ status: 409, json: { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'This command key is already bound to another payload.' } } }); return; }
    if (!receipt) {
      const input = JSON.parse(command.body) as Policy;
      if (input.expectedRevision !== current.budget.revision) { await route.fulfill({ status: 409, json: { error: { code: 'REVISION_CONFLICT', message: 'The browser-local allowance revision changed.' } } }); return; }
      const { expectedRevision, ...limits } = input;
      current = BudgetProjectionSchema.parse({
        ...current, budget: { ...current.budget, ...limits, revision: expectedRevision + 1 },
        availableRuntimeSeconds: Math.max(0, limits.runtimeLimitSeconds - current.budget.consumedRuntimeSeconds - current.budget.reservedRuntimeSeconds),
        availableGenerations: Math.max(0, limits.generationLimit - current.budget.consumedGenerations - current.budget.reservedGenerations),
        availableConcurrency: current.activeLegacyHolds ? 0 : Math.max(0, limits.concurrencyLimit - current.budget.activeReservations),
      });
      receipts.set(command.key, { body: command.body, result: structuredClone(current) });
    }
    if (loseNextResponse) { loseNextResponse = false; await route.abort('failed'); }
    else await route.fulfill({ status: 200, json: receipts.get(command.key)!.result });
  });
  return {
    commands, receipts, unexpectedWrites,
    get current() { if (!current) throw new Error('Initialize the browser-local budget first.'); return current; },
    get failedReads() { return failedReads; },
    async initialize() {
      // APIRequestContext bypasses browser interception. This is strictly GET.
      const response = await page.request.get(budgetPath);
      expect(response.status()).toBe(200);
      installed = BudgetProjectionSchema.parse(await response.json());
      current = structuredClone(installed);
    },
    loseResponse() { loseNextResponse = true; },
    failRefresh(value: boolean) { failReads = value; },
    advanceReadOnlyCopy() {
      if (!current) throw new Error('Initialize the browser-local budget first.');
      current.budget.revision++;
      current.budget.runtimeLimitSeconds += 60;
      current.availableRuntimeSeconds += 60;
    },
    async assertInstalledUnchanged(info: TestInfo) {
      if (!installed) return;
      const response = await page.request.get(budgetPath);
      expect(response.status()).toBe(200);
      const after = BudgetProjectionSchema.parse(await response.json());
      expect(after.budget).toEqual(installed.budget);
      expect(unexpectedWrites).toEqual([]);
      await info.attach('browser-local-settings-boundary', { contentType: 'application/json', body: JSON.stringify({
        mode: 'browser-local budget projections and command receipts; actual public sign-in and membership reads',
        installedBudgetId: installed.budget.id, installedRevision: installed.budget.revision,
        installedRuntimeLimitSeconds: installed.budget.runtimeLimitSeconds, installedGenerationLimit: installed.budget.generationLimit,
        installedBudgetUnchanged: true, simulatedPolicyRequests: commands.length, simulatedPolicyReceipts: receipts.size,
        forwardedPolicyRequests: 0,
      }, null, 2) });
    },
  };
}

async function signIn(page: Page, actor: 'alex' | 'jordan') {
  await page.goto('/?engagement=eng-northstar&view=overview');
  await page.getByLabel('Workspace access token').fill(access.tokens[actor]);
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
  await openWorkspaceView(page, 'Conversation');
}

async function openExecutionSettings(page: Page) {
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await selectSettingsSection(page, 'Execution limits');
  await expect(dialog.getByRole('heading', { name: 'Shared engagement allowance', exact: true })).toBeVisible();
  return dialog;
}

test('browser-local allowance save retains one exact PUT after response loss, close/reopen and failed refresh', async ({ page }, info) => {
  test.setTimeout(60_000);
  const fixture = await budgetFixture(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await signIn(page, 'alex');
    await fixture.initialize();
    let dialog = await openExecutionSettings(page);
    const original = structuredClone(fixture.current.budget);
    const newRuntime = original.runtimeLimitSeconds + 120;
    await dialog.getByLabel('Runtime allowance (seconds)', { exact: true }).fill(String(newRuntime));
    await expect(dialog.getByRole('button', { name: 'Save limits', exact: true })).toBeEnabled();
    fixture.loseResponse();
    await dialog.getByRole('button', { name: 'Save limits', exact: true }).click();
    await expect(dialog.getByText('Save result not confirmed.', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel('Runtime allowance (seconds)', { exact: true })).toBeDisabled();
    expect(fixture.commands).toHaveLength(1);
    expect(JSON.parse(fixture.commands[0]!.body)).toEqual({ expectedRevision: original.revision, limitMinor: original.limitMinor, runtimeLimitSeconds: newRuntime, generationLimit: original.generationLimit, concurrencyLimit: original.concurrencyLimit });
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
    dialog = await openExecutionSettings(page);
    await expect(dialog.getByLabel('Runtime allowance (seconds)', { exact: true })).toHaveValue(String(newRuntime));
    await expect(dialog.getByRole('button', { name: 'Retry exact save', exact: true })).toBeEnabled();
    fixture.failRefresh(true);
    await dialog.getByRole('button', { name: 'Retry exact save', exact: true }).click();
    await expect(dialog.getByText('Limits saved.', { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Your save is confirmed\./)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Retry refresh', exact: true })).toBeEnabled();
    expect(fixture.failedReads).toBeGreaterThan(0);
    expect(fixture.commands).toHaveLength(2);
    expect(fixture.commands[1]).toEqual(fixture.commands[0]);
    expect(fixture.receipts.size).toBe(1);
    fixture.failRefresh(false);
    await dialog.getByRole('button', { name: 'Retry refresh', exact: true }).click();
    await expect(dialog.getByLabel('Runtime allowance (seconds)', { exact: true })).toBeEnabled();
    await expect(dialog.getByLabel('Runtime allowance (seconds)', { exact: true })).toHaveValue(String(newRuntime));
    await expect(dialog.getByRole('button', { name: 'Save limits', exact: true })).toBeDisabled();
    expect(fixture.commands).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally { fixture.failRefresh(false); await fixture.assertInstalledUnchanged(info); }
});

test('browser-local changed allowance requires explicit reload before saving a newly reviewed revision', async ({ page }, info) => {
  test.setTimeout(60_000);
  const fixture = await budgetFixture(page);
  try {
    await signIn(page, 'alex');
    await fixture.initialize();
    const dialog = await openExecutionSettings(page);
    const original = structuredClone(fixture.current.budget);
    await dialog.getByLabel('Execution attempts', { exact: true }).fill(String(original.generationLimit + 1));
    fixture.advanceReadOnlyCopy();
    await dialog.getByRole('button', { name: 'Refresh execution allowance', exact: true }).click();
    await expect(dialog.getByText('The allowance changed.', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save limits', exact: true })).toBeDisabled();
    await expect(dialog.getByLabel('Execution attempts', { exact: true })).toHaveValue(String(original.generationLimit + 1));
    expect(fixture.commands).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Load current limits', exact: true }).click();
    await expect(dialog.getByLabel('Execution attempts', { exact: true })).toBeEnabled();
    await expect(dialog.getByLabel('Execution attempts', { exact: true })).toHaveValue(String(original.generationLimit));
    await expect(dialog.getByLabel('Runtime allowance (seconds)', { exact: true })).toHaveValue(String(original.runtimeLimitSeconds + 60));
    await dialog.getByLabel('Execution attempts', { exact: true }).fill(String(original.generationLimit + 1));
    await dialog.getByRole('button', { name: 'Save limits', exact: true }).click();
    await expect(dialog.getByText('Limits saved.', { exact: true })).toBeVisible();
    expect(fixture.commands).toHaveLength(1);
    expect(JSON.parse(fixture.commands[0]!.body)).toMatchObject({ expectedRevision: original.revision + 1, generationLimit: original.generationLimit + 1 });
  } finally { await fixture.assertInstalledUnchanged(info); }
});

test('current non-admin membership exposes allowance without editable policy controls', async ({ page }, info) => {
  const fixture = await budgetFixture(page);
  try {
    await signIn(page, 'jordan');
    await fixture.initialize();
    const dialog = await openExecutionSettings(page);
    await expect(dialog.getByText('Only a human administrator of this engagement can change its execution limits. Your current allowance is shown above.', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('form', { name: 'Engagement execution limits', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Save limits', exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel('Runtime allowance (seconds)', { exact: true })).toHaveCount(0);
    expect(fixture.commands).toHaveLength(0);
  } finally { await fixture.assertInstalledUnchanged(info); }
});
