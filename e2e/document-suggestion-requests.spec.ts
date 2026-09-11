import {  } from './workspace-navigation';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../apps/api/src/app.js';
import { createRealtimeService } from '../apps/realtime/src/application.js';
import { createPreparationApi, createPreparationExecutor } from '../apps/runner/src/execution.js';
import { RunJournal } from '../apps/runner/src/journal.js';
import { createDatabase, type Database } from '../packages/persistence/src/index.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';
import type { ArtifactVersion, BudgetProjection, DocumentRun, DocumentSuggestionDetail, DocumentSuggestionRequestReceipt, SharedDocument, WorkItem } from '../packages/contracts/src/index.js';

// Isolated actual API/store/runner/collaboration/browser. The only generated
// result is explicitly injected below: no provider, workflow installation,
// configured allowance, native runtime, or agent login session is used.
const tokens = { alex: 'isolated-suggestion-alex-token-123456', jordan: 'isolated-suggestion-jordan-token-123456' };
let database: Database | undefined; let server: ServerType | undefined;
let app: Awaited<ReturnType<typeof createApp>> | undefined;
let realtime: ReturnType<typeof createRealtimeService> | undefined;
let apiUrl = ''; let websocketUrl = ''; let serviceToken = ''; let journalDirectory = '';
let executionAbort: AbortController;
const contexts: BrowserContext[] = [];
const releaseGates: (() => void)[] = [];
const executions: Promise<unknown>[] = [];

async function startFixture(providersConfigured: boolean) {
  database = await createDatabase(); serviceToken = randomUUID(); executionAbort = new AbortController();
  journalDirectory = await mkdtemp(join(tmpdir(), 'coform-suggestion-browser-'));
  server = await new Promise<ServerType>((ready) => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => app ? app.fetch(request) : new Response('Starting', { status: 503 }) }, () => ready(running));
  });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('The isolated API did not bind a port');
  apiUrl = `http://127.0.0.1:${address.port}`;
  app = await createApp({ database, webOrigin: apiUrl, serviceToken, sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan' },
    webDistDir: resolve(dirname(fileURLToPath(import.meta.url)), '../apps/web/dist'),
    // These finite allowances exist only in this ephemeral database. Setting
    // readiness allows the injected protocol fixture; it cannot invoke a model.
    providersConfigured, executionLimits: { limitMinor: 1_000, providerReservationMinor: 50 },
  });
  realtime = createRealtimeService({ apiUrl, serviceToken, webOrigins: apiUrl, host: '127.0.0.1', port: 0 });
  websocketUrl = `ws://127.0.0.1:${await realtime.start()}/collaboration`;
}
test.afterEach(async () => {
  executionAbort?.abort(); for (const release of releaseGates.splice(0)) release();
  await Promise.allSettled(executions.splice(0));
  for (const context of contexts.splice(0)) await context.close();
  if (realtime) await realtime.stop();
  if (server) await new Promise<void>((done, reject) => { server!.close((error) => error ? reject(error) : done()); if ('closeAllConnections' in server!) server!.closeAllConnections(); });
  if (database) await database.close();
  if (journalDirectory) await rm(journalDirectory, { recursive: true, force: true });
  app = undefined; server = undefined; database = undefined; realtime = undefined;
});

async function command<T>(page: Page, path: string, method: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(`${apiUrl}${path}`, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
  expect(response.ok(), await response.text()).toBe(true); return response.json() as Promise<T>;
}
async function read<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`${apiUrl}${path}`);
  expect(response.ok(), await response.text()).toBe(true); return response.json() as Promise<T>;
}
async function admit(receipt: DocumentSuggestionRequestReceipt): Promise<DocumentRun> {
  const response = await fetch(`${apiUrl}/api/internal/runs`, { method: 'POST', headers: { Authorization: `Bearer ${serviceToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ workItemId: receipt.workItem.id, expectedRevision: receipt.workItem.revision }) });
  const body = await response.json() as { run: DocumentRun }; expect(response.ok, JSON.stringify(body)).toBe(true); return body.run;
}
async function login(context: BrowserContext, token: string, errors: string[]) {
  contexts.push(context);
  await context.addInitScript((url) => {
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = class extends NativeWebSocket {
      constructor(address: string | URL, protocols?: string | string[]) {
        super(new URL(String(address), location.href).pathname === '/collaboration' ? url : address, protocols);
      }
    };
  }, websocketUrl);
  const page = await context.newPage(); page.setDefaultTimeout(15_000); page.setDefaultNavigationTimeout(15_000);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(apiUrl); await page.getByLabel('Workspace access token').fill(token);
  await page.getByRole('button', { name: 'Enter workspace' }).click(); await expect(page.locator('#workspace-heading')).toBeVisible();
  return page;
}
async function openLive(page: Page, documentId: string) {
  await page.goto(`${apiUrl}/?engagement=eng-northstar&view=documents#document=${documentId}`);
  await expect(page.locator('.document-heading')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Live editing', exact: true }).or(page.getByText('Shared editing', { exact: true }))).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Live editing', exact: true }); if (await toggle.isVisible()) await toggle.click();
  await expect(page.getByRole('textbox', { name: 'Live document content' })).toHaveAttribute('aria-readonly', 'false');
  await expect(page.getByText(/Durably saved · v\d+/)).toBeVisible();
}
async function selectForAgent(page: Page, selectedText: string, workId: string) {
  await page.getByRole('textbox', { name: 'Live document content' }).evaluate((element, needle) => {
    element.focus(); const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT); let node: Node | null;
    while ((node = walker.nextNode())) {
      const from = node.textContent?.indexOf(needle) ?? -1; if (from < 0) continue;
      const range = document.createRange(); range.setStart(node, from); range.setEnd(node, from + needle.length);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')); return;
    }
    throw new Error(`No rendered text span contains ${needle}`);
  }, selectedText);
  const ask = page.getByRole('button', { name: 'Ask agent', exact: true }); await expect(ask).toBeEnabled(); await ask.click();
  const dialog = page.getByRole('dialog'); await expect(dialog.getByRole('heading', { name: 'Ask the assigned agent' })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Assigned document work', exact: true }).selectOption(workId);
  return dialog;
}
async function record(page: Page, documentId: string, instruction: string): Promise<DocumentSuggestionRequestReceipt> {
  const dialog = page.getByRole('dialog'); await dialog.getByRole('textbox', { name: 'Instruction', exact: true }).fill(instruction);
  const saved = page.waitForResponse((response) => response.url().endsWith(`/api/documents/${documentId}/suggestion-requests`) && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Start suggestion request', exact: true }).click();
  const response = await saved; expect(response.ok(), await response.text()).toBe(true);
  const receipt = await response.json() as DocumentSuggestionRequestReceipt;
  await expect(dialog).toHaveCount(0); await expect(page.getByTestId(`suggestion-request-${receipt.target.id}`)).toContainText('Awaiting admission');
  return receipt;
}
async function seedWork(page: Page, acceptedSource = true, useTargetAsSource = false) {
  const { document } = await command<{ document: SharedDocument }>(page, '/api/engagements/eng-northstar/documents', 'POST', { title: 'Explicit synthetic runner suggestion', content: '<p>Choose clear words.</p>' });
  const accepted = await command<{ artifact: ArtifactVersion }>(page, `/api/documents/${document.id}/accept`, 'POST', { expectedRevision: document.revision });
  const created = await command<{ workItem: WorkItem }>(page, '/api/engagements/eng-northstar/work-items', 'POST', { title: 'Request a bounded text suggestion', objective: 'Synthetic browser fixture: improve one selected adjective.', assigneeId: 'agent-analyst' });
  const select = async (work: WorkItem) => selectAcceptedRequirement(async (path, method, body) => {
    const response = await page.request.fetch(`${apiUrl}${path}`, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
    return new Response(await response.text(), { status: response.status() });
  }, work, { ...(useTargetAsSource ? { sourceArtifactId: accepted.artifact.id } : {}), condition: 'The replacement preserves the sentence meaning while making the adjective more specific.' });
  const work = acceptedSource ? (await select(created.workItem)).workItem : created.workItem;
  return { document, accepted: accepted.artifact, work, select };
}

test('saved selection runs an explicitly synthetic fenced suggestion and a human separately applies its attributed proposal', async ({ browser }) => {
  test.setTimeout(120_000); await startFixture(true); const errors: string[] = [];
  const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.jordan, errors);
  const { document, work, accepted } = await seedWork(alex);
  await openLive(alex, document.id); await openLive(jordan, document.id);
  const dialog = await selectForAgent(alex, 'clear', work.id);
  await expect(dialog).toContainText('Atlas'); await expect(dialog).toContainText('120 seconds');
  await dialog.getByText('Selected accepted conditions · 1', { exact: true }).click();
  await expect(dialog).toContainText('making the adjective more specific');
  const instruction = 'Explicit synthetic test: suggest a more precise adjective.';
  await dialog.getByRole('textbox', { name: 'Instruction', exact: true }).fill(instruction);
  await alex.screenshot({ path: 'artifacts/screenshots/ux-journey-polish-document-agent-request-desktop.png', fullPage: true });
  await alex.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => alex.evaluate(() => window.document.documentElement.scrollWidth)).toBe(390);
  const start = dialog.getByRole('button', { name: 'Start suggestion request', exact: true }); await start.scrollIntoViewIfNeeded(); await expect(start).toBeInViewport(); await expect(start).toBeEnabled();
  await alex.screenshot({ path: 'artifacts/screenshots/ux-journey-polish-document-agent-request-mobile.png', fullPage: true });
  await alex.setViewportSize({ width: 1440, height: 1000 });
  const receipt = await record(alex, document.id, instruction);
  await alex.reload(); await expect(alex.getByTestId(`suggestion-request-${receipt.target.id}`)).toContainText('Awaiting admission');
  await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  let invokeCount = 0; let release!: () => void; const gate = new Promise<void>((resolveGate) => { release = resolveGate; }); releaseGates.push(release);
  const executor = createPreparationExecutor({ api: createPreparationApi({ url: apiUrl, token: serviceToken }), journal: new RunJournal(journalDirectory), workerId: 'explicit-synthetic-browser-worker', signal: executionAbort.signal,
    suggestionRuntime: { async suggest(input, signal) {
      invokeCount++; expect(input.selectedText).toBe('clear'); expect(input.instruction).toBe(instruction); expect(input.contextBundle.sources.some((source) => source.body.includes('making the adjective more specific'))).toBe(true);
      await gate; signal.throwIfAborted(); return { replacement: 'precise', reason: 'Explicit synthetic runtime response for protocol verification.', runtime: 'explicit-synthetic-runtime', usage: { costMinor: null } };
    } },
  });
  const run = await admit(receipt);
  const execution = executor.execute({ id: run.id, fencingGeneration: run.fencingGeneration }); executions.push(execution); void execution.catch(() => undefined);
  await expect.poll(() => invokeCount).toBe(1);
  const left = alex.getByRole('textbox', { name: 'Live document content' }); const right = jordan.getByRole('textbox', { name: 'Live document content' });
  await right.click(); await right.press('Control+Home'); await jordan.keyboard.insertText('Outside note. ');
  await expect(left).toHaveText('Outside note. Choose clear words.'); await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  release(); expect(await execution).toEqual({ status: 'verifying' });
  const detail = await read<DocumentSuggestionDetail>(alex, `/api/document-suggestion-requests/${receipt.target.id}`);
  expect(detail.workItem.status).toBe('waiting-for-decision'); expect(detail.workItem.customerAcceptance).toBe('pending'); expect(detail.workItem.artifactVersionId).toBeUndefined();
  expect(detail.run?.outputProposalId).toBeTruthy();
  const card = alex.getByTestId(`suggestion-request-${receipt.target.id}`); await expect(card).toContainText('Proposal recorded');
  await expect(left).toHaveText('Outside note. Choose clear words.');
  await card.getByRole('button', { name: work.title, exact: true }).click();
  const workDetails = alex.getByRole('complementary', { name: 'Work details', exact: true });
  await workDetails.getByRole('region', { name: 'Next step', exact: true }).getByRole('button', { name: 'View recorded proposal', exact: true }).click();
  await workDetails.getByRole('button', { name: 'Open recorded proposal', exact: false }).click();
  await expect(alex).toHaveURL(new RegExp(`proposal=${detail.run!.outputProposalId}`));
  const proposal = jordan.getByTestId(`proposal-${detail.run!.outputProposalId}`);
  await expect(proposal).toContainText('Suggested by Atlas · Agent'); await expect(proposal).toContainText('precise');
  await proposal.getByRole('button', { name: 'Apply to draft', exact: true }).click();
  const decision = jordan.getByRole('dialog'); await decision.getByRole('textbox', { name: 'Suggestion decision reason', exact: true }).fill('I reviewed the synthetic wording and choose to apply it.'); await decision.getByRole('checkbox').check();
  await decision.getByRole('button', { name: 'Confirm apply to draft', exact: true }).click();
  await expect(decision).toHaveCount(0); await expect(left).toHaveText('Outside note. Choose precise words.'); await expect(right).toHaveText('Outside note. Choose precise words.');
  await expect(jordan.getByText(/Durably saved · v\d+/)).toBeVisible();
  await expect(proposal).toContainText('Applied by Jordan Lee · Human'); await expect(proposal).toContainText('Content author: Atlas · Agent');
  const retained = await read<{ artifact: ArtifactVersion }>(alex, `/api/artifacts/${accepted.id}`); expect(retained.artifact.body).toBe(accepted.body); expect(retained.artifact.digest).toBe(accepted.digest);
  expect(await executor.execute({ id: run.id, fencingGeneration: run.fencingGeneration })).toEqual({ status: 'verifying' }); expect(invokeCount).toBe(1);
  const budget = await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget'); expect(budget.budget.consumedRuntimeSeconds).toBe(120); expect(budget.budget.consumedGenerations).toBe(1); expect(budget.budget.activeReservations).toBe(0); expect(budget.unknownMoneyReservations).toBe(1);
  await jordan.getByRole('link', { name: 'Review recorded proposal', exact: true }).click();
  await expect(proposal).toBeVisible(); await proposal.scrollIntoViewIfNeeded();
  await jordan.screenshot({ path: 'artifacts/screenshots/ux-journey-polish-document-agent-proposal-applied.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('missing conditions and changed work prevent submission, while an unconfigured executor records a durable undispatched blocker', async ({ browser }) => {
  test.setTimeout(90_000); await startFixture(false); const errors: string[] = [];
  const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const { document, work, select } = await seedWork(alex, false); await openLive(alex, document.id);
  let dialog = await selectForAgent(alex, 'clear', work.id); await dialog.getByRole('textbox', { name: 'Instruction', exact: true }).fill('A clearer adjective.');
  await expect(dialog).toContainText('Select current, accepted business conditions'); await expect(dialog.getByRole('button', { name: 'Start suggestion request', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const selected = await select(work); await alex.reload(); await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  dialog = await selectForAgent(alex, 'clear', work.id); await dialog.getByRole('textbox', { name: 'Instruction', exact: true }).fill('A clearer adjective.');
  await command(alex, `/api/work-items/${work.id}`, 'PATCH', { expectedRevision: selected.workItem.revision, status: 'blocked' });
  await expect(dialog).toContainText('The work changed while this dialog was open'); await expect(dialog.getByRole('button', { name: 'Start suggestion request', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await selectForAgent(alex, 'clear', work.id);
  const receipt = await record(alex, document.id, 'Synthetic unconfigured executor must record no replacement.');
  const run = await admit(receipt);
  const executor = createPreparationExecutor({ api: createPreparationApi({ url: apiUrl, token: serviceToken }), journal: new RunJournal(journalDirectory), workerId: 'explicit-unconfigured-browser-worker', signal: executionAbort.signal });
  expect(await executor.execute({ id: run.id, fencingGeneration: run.fencingGeneration })).toEqual({ status: 'blocked' });
  const card = alex.getByTestId(`suggestion-request-${receipt.target.id}`); await expect(card).toContainText('Blocked'); await expect(card).toContainText('Model execution is not configured'); await expect(card.getByRole('link', { name: 'Review recorded proposal' })).toHaveCount(0);
  await expect(alex.getByRole('textbox', { name: 'Live document content' })).toHaveText('Choose clear words.');
  const budget = await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget'); expect(budget.budget.consumedRuntimeSeconds).toBe(0); expect(budget.budget.consumedGenerations).toBe(0); expect(budget.budget.activeReservations).toBe(0); expect(budget.budget.reservedRuntimeSeconds).toBe(0); expect(budget.unknownMoneyReservations).toBe(0);
  await alex.reload(); await expect(card).toContainText('Model execution is not configured');
  await card.getByRole('button', { name: work.title, exact: true }).click();
  await expect(alex.getByRole('option', { name: /Ready · request a fresh selection/ })).toHaveJSProperty('disabled', true);
  await alex.getByRole('button', { name: 'Close work details', exact: true }).click();
  await card.scrollIntoViewIfNeeded(); await alex.screenshot({ path: 'artifacts/screenshots/ux-journey-polish-document-agent-blocked-desktop.png', fullPage: true });
  await alex.setViewportSize({ width: 390, height: 844 }); await expect.poll(() => alex.evaluate(() => window.document.documentElement.scrollWidth)).toBe(390);
  await card.scrollIntoViewIfNeeded(); await alex.screenshot({ path: 'artifacts/screenshots/ux-journey-polish-document-agent-blocked-mobile.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('a condition sourced from the target draft is rejected before a request or execution can make the document inaccessible', async ({ browser }) => {
  test.setTimeout(90_000); await startFixture(true); const errors: string[] = [];
  const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  // Retain the original browser failure: this immutable accepted source points
  // back to the mutable draft that would receive its own derived proposal.
  const { document, work, accepted } = await seedWork(alex, true, true);
  await openLive(alex, document.id);
  const before = await read<{ document: SharedDocument }>(alex, `/api/documents/${document.id}`);
  const dialog = await selectForAgent(alex, 'clear', work.id);
  await dialog.getByRole('textbox', { name: 'Instruction', exact: true }).fill('This cyclic lineage must be rejected before any effect.');
  const denied = alex.waitForResponse((response) => response.url().endsWith(`/api/documents/${document.id}/suggestion-requests`) && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Start suggestion request', exact: true }).click();
  const response = await denied; expect(response.status()).toBe(409);
  const body = await response.json() as { error: { code: string; message: string } };
  expect(body.error.code).toBe('UNSUPPORTED_SUGGESTION_SOURCE');
  await expect(dialog).toContainText(body.error.message);
  await expect(dialog).toContainText('independent source document');
  await expect(dialog.getByRole('button', { name: 'Start suggestion request', exact: true })).toBeDisabled();
  await alex.screenshot({ path: 'artifacts/screenshots/ux-journey-polish-document-agent-source-rejected.png', fullPage: true });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  const editor = alex.getByRole('textbox', { name: 'Live document content' });
  await expect(editor).toHaveAttribute('aria-readonly', 'false'); await expect(editor).toHaveText('Choose clear words.'); await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
  const after = await read<{ document: SharedDocument }>(alex, `/api/documents/${document.id}`);
  expect(after.document).toEqual(before.document);
  expect((await read<{ requests: DocumentSuggestionDetail[] }>(alex, `/api/documents/${document.id}/suggestion-requests`)).requests).toEqual([]);
  expect((await read<{ proposals: unknown[] }>(alex, `/api/documents/${document.id}/proposals`)).proposals).toEqual([]);
  const engagement = await read<{ workItems: WorkItem[]; runs: DocumentRun[] }>(alex, '/api/engagements/eng-northstar');
  expect(engagement.workItems.find((item) => item.id === work.id)).toEqual(work); expect(engagement.runs).toEqual([]);
  const retained = await read<{ artifact: ArtifactVersion }>(alex, `/api/artifacts/${accepted.id}`); expect(retained.artifact.digest).toBe(accepted.digest); expect(retained.artifact.body).toBe(accepted.body);
  const budget = await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget'); expect(budget.budget.activeReservations).toBe(0); expect(budget.budget.consumedRuntimeSeconds).toBe(0); expect(budget.budget.consumedGenerations).toBe(0);
  expect(errors).toEqual([]);
});
