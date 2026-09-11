import { openWorkspaceView } from './workspace-navigation';
import { test, expect, type BrowserContext, type Page, type Request as BrowserRequest } from '@playwright/test';
import { serve, type ServerType } from '@hono/node-server';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../apps/api/src/app.js';
import { createDatabase, type Database } from '../packages/persistence/src/index.js';
import { selectAcceptedRequirement } from '../apps/api/tests/fixtures/requirements.js';
import type {
  ArtifactVersion, BudgetProjection, ContextBundle, Decision, DependencyPlanDetail, DocumentRun,
  Evidence, PrerequisiteAcceptanceBinding, WorkItem, WorkReadiness,
} from '../packages/contracts/src/index.js';

// Real isolated HTTP API, persistence, SSE and Chromium. All condition/candidate/
// acceptance rows use public human commands and explicitly synthetic test text.
// Provider configuration remains absent; no model or native runtime is invoked.
const tokens = { alex: 'dependency-alex-token-123456', jordan: 'dependency-jordan-token-123456', morgan: 'dependency-morgan-token-123456' };
let database: Database; let server: ServerType; let apiUrl: string; let serviceToken: string;
const contexts: BrowserContext[] = []; const releases: (() => void)[] = [];
const activeRequests = new Set<Promise<Response>>();
let requestDiagnostics: Array<{ method: string; path: string; startedAt: string; settledAt?: string; status?: number; failed?: boolean }> = [];
test.beforeEach(async () => {
  test.setTimeout(90_000); requestDiagnostics = []; database = await createDatabase(); serviceToken = randomUUID();
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  server = await new Promise<ServerType>(done => {
    const running = serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
      if (!app) return new Response('Starting', { status: 503 });
      const diagnostic = { method: request.method, path: new URL(request.url).pathname, startedAt: new Date().toISOString() } as (typeof requestDiagnostics)[number]; requestDiagnostics.push(diagnostic);
      const response = Promise.resolve(app.fetch(request)); activeRequests.add(response);
      void response.then(result => { diagnostic.settledAt = new Date().toISOString(); diagnostic.status = result.status; activeRequests.delete(response); }, () => { diagnostic.settledAt = new Date().toISOString(); diagnostic.failed = true; activeRequests.delete(response); }); return response;
    } }, () => done(running));
  });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('The isolated API did not listen');
  apiUrl = `http://127.0.0.1:${address.port}`;
  app = await createApp({ database, serviceToken, webOrigin: apiUrl, providersConfigured: false,
    sessionTokens: { [tokens.alex]: 'human-alex', [tokens.jordan]: 'human-jordan', [tokens.morgan]: 'human-morgan' },
    webDistDir: resolve(dirname(fileURLToPath(import.meta.url)), '../apps/web/dist'),
  });
});
test.afterEach(async ({}, testInfo) => {
  const diagnosticCase = /background plan refresh handles (unchanged|changed|closed|unavailable) review/.exec(testInfo.title)?.[1];
  const beforeCleanup = structuredClone(requestDiagnostics);
  for (const release of releases.splice(0)) release();
  for (const context of contexts.splice(0)) await context.close();
  if (server) await new Promise<void>((done, reject) => { server.close(error => error ? reject(error) : done()); if ('closeAllConnections' in server) server.closeAllConnections(); });
  await Promise.allSettled([...activeRequests]);
  await database?.close();
  if (diagnosticCase) await writeFile(`artifacts/ux-journey-polish-dependency-${diagnosticCase}-requests.json`, JSON.stringify({ kind: 'isolated-fixture-request-diagnostics', testStatus: testInfo.status, recordsContain: 'method, URL path, start/settle timestamp, response status only; no headers, credentials, or bodies', beforeCleanup, afterCleanup: requestDiagnostics }, null, 2) + '\n');
});
async function login(context: BrowserContext, token: string, errors: string[]) {
  contexts.push(context); const page = await context.newPage(); page.setDefaultTimeout(15_000); page.setDefaultNavigationTimeout(15_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(apiUrl); await page.getByLabel('Workspace access token').fill(token); await page.getByRole('button', { name: 'Enter workspace' }).click();
  await expect(page.locator('#workspace-heading')).toBeVisible(); return page;
}
async function command<T>(page: Page, path: string, method: string, body: unknown): Promise<T> {
  const response = await page.request.fetch(apiUrl + path, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
  expect(response.ok(), await response.text()).toBe(true); return response.json() as Promise<T>;
}
async function read<T>(page: Page, path: string): Promise<T> { const response = await page.request.get(apiUrl + path); expect(response.ok(), await response.text()).toBe(true); return response.json() as Promise<T>; }
async function internal(path: string, body: unknown) {
  return fetch(apiUrl + '/api/internal' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + serviceToken, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
}
async function snapshot(page: Page) { return read<{ workItems: WorkItem[]; runs: DocumentRun[]; artifacts: ArtifactVersion[]; evidence: Evidence[]; decisions: Decision[] }>(page, '/api/engagements/eng-northstar'); }
async function currentWork(page: Page, id: string) { const work = (await snapshot(page)).workItems.find(work => work.id === id); expect(work).toBeDefined(); return work!; }
async function createWork(page: Page, title: string) {
  const { workItem } = await command<{ workItem: WorkItem }>(page, '/api/engagements/eng-northstar/work-items', 'POST', { title, objective: 'Produce the explicitly described synthetic acceptance example.', assigneeId: 'agent-analyst' });
  return selectAcceptedRequirement(async (path, method, body) => {
    const result = await page.request.fetch(apiUrl + path, { method, headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: body });
    return new Response(await result.text(), { status: result.status() });
  }, workItem, { title: `${title} condition`, condition: 'The synthetic deliverable contains the exact agreed phrase: Ready for independent review.' });
}
function modal(page: Page, title: string) { return page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: title, exact: true }) }); }
async function openWork(page: Page, work: Pick<WorkItem, 'title'>) {
  await openWorkspaceView(page, 'Board');
  const close = page.getByRole('button', { name: 'Close work details' }); if (await close.isVisible()) await close.click();
  await page.locator('.work-card').filter({ has: page.getByRole('heading', { name: work.title, exact: true }) }).click();
  await expect(page.locator('.work-detail').getByRole('heading', { name: work.title, exact: true })).toBeVisible();
}
async function openTaskSection(page: Page, title: 'Task settings' | 'Context & activity') {
  const summary = page.locator('.work-detail summary').filter({ hasText: new RegExp(`^${title}$`) });
  if (!await summary.evaluate(element => (element.parentElement as HTMLDetailsElement).open)) await summary.click();
}
async function propose(page: Page, changes: { work: WorkItem; dependencies: WorkItem[] }[], reason: string) {
  // Fixture setup uses real public commands; wait until the human's rendered
  // snapshot has their exact resulting revisions before capturing a plan draft.
  for (const { work } of changes) {
    await openWork(page, work);
    await openTaskSection(page, 'Task settings');
    await expect(page.locator('.detail-properties > div').filter({ has: page.getByText('Revision', { exact: true }) }).locator('strong')).toHaveText(new RegExp(`^${work.revision}\\s+·`));
  }
  await openWorkspaceView(page, 'Board');
  const close = page.getByRole('button', { name: 'Close work details' }); if (await close.isVisible()) await close.click();
  await page.getByRole('button', { name: 'Dependency plans', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Propose dependency change', exact: true }).click();
  const dialog = modal(page, 'Propose dependency change');
  for (const change of changes) {
    await dialog.getByRole('combobox', { name: 'Affected work', exact: true }).selectOption(change.work.id);
    const group = dialog.getByRole('group', { name: `Prerequisites for ${change.work.title}`, exact: true });
    for (const checkbox of await group.getByRole('checkbox', { name: /^Wait for / }).all()) if (await checkbox.isChecked()) await checkbox.uncheck();
    for (const dependency of change.dependencies) await group.getByRole('checkbox', { name: `Wait for ${dependency.title}`, exact: true }).check();
  }
  await dialog.getByRole('textbox', { name: 'Reason for ordering change', exact: true }).fill(reason);
  await dialog.getByRole('button', { name: 'Review changes', exact: true }).click();
  await expect(dialog.getByTestId('dependency-plan-diff')).toBeVisible();
  const response = page.waitForResponse(value => value.request().method() === 'POST' && value.url().endsWith('/api/engagements/eng-northstar/dependency-plans'));
  await dialog.getByRole('button', { name: 'Submit plan proposal', exact: true }).click();
  const recorded = await response; expect(recorded.status(), await recorded.text()).toBe(201);
  const result = await recorded.json() as DependencyPlanDetail;
  await expect(modal(page, 'Review plan revision')).toBeVisible();
  return result;
}
async function openPlan(page: Page, revision: DependencyPlanDetail['revision']) {
  await openWorkspaceView(page, 'Board');
  await page.getByRole('button', { name: 'Dependency plans', exact: true }).click();
  await page.locator('.dependency-plan-card').filter({ has: page.getByRole('heading', { name: `Dependency plan revision ${revision.revision}`, exact: true }) }).getByRole('button', { name: 'Review plan revision', exact: true }).click();
}
async function acceptPlan(page: Page, detail: DependencyPlanDetail) {
  const dialog = modal(page, 'Review plan revision');
  await dialog.getByRole('textbox', { name: 'Plan decision reason', exact: true }).fill('Synthetic human review accepts only this exact ordering; work still requires accepted outcomes and an explicit start.');
  await dialog.getByRole('checkbox', { name: 'I approve this exact ordering change for all listed work.', exact: true }).check();
  const response = page.waitForResponse(value => value.request().method() === 'POST' && value.url().endsWith(`/api/dependency-plans/${detail.revision.id}/decisions`));
  await dialog.getByRole('button', { name: 'Record plan decision', exact: true }).click();
  const recorded = await response; expect(recorded.status(), await recorded.text()).toBe(201);
  await expect(dialog.getByTestId('dependency-plan-decision')).toContainText('Plan accepted');
  await expect(dialog.getByTestId('dependency-plan-decision')).toContainText('Work has not been made Ready by this decision.');
  return recorded.json() as Promise<DependencyPlanDetail>;
}
async function publish(page: Page, work: WorkItem, expectedPrerequisiteBindingDigest?: string) {
  return command<{ artifact: ArtifactVersion; workItem: WorkItem }>(page, '/api/engagements/eng-northstar/artifacts', 'POST', { workItemId: work.id, expectedRevision: work.revision,
    body: 'Ready for independent review. This is a synthetic human-authored browser-test deliverable.', mediaType: 'text/plain', ...(expectedPrerequisiteBindingDigest ? { expectedPrerequisiteBindingDigest } : {}) });
}
async function holdReadiness(page: Page, workItemId: string) {
  const path = `/api/work-items/${workItemId}/readiness`;
  let release!: () => void; const hold = new Promise<void>(done => { release = done; }); releases.push(release);
  let entered = false; let handled!: () => void; const completion = new Promise<void>(done => { handled = done; });
  const settled = completedRequest(page, path);
  await page.route('**' + path, async route => {
    try { const response = await route.fetch(); expect(response.status()).toBe(200); entered = true; await hold; await route.fulfill({ response }); }
    finally { handled(); }
  }, { times: 1 });
  return { entered: () => entered, release: async () => { release(); await completion; await settled; } };
}
async function acceptViaUi(page: Page, work: WorkItem, requirementId: string) {
  await openWork(page, work); const panel = page.locator('.work-detail');
  await panel.getByRole('button', { name: 'Read deliverable', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Ready for independent review.');
  await page.getByRole('dialog').getByRole('button', { name: 'Close dialog' }).click();
  await panel.getByRole('button', { name: 'Record', exact: true }).click();
  await panel.getByRole('combobox', { name: 'Business condition to review', exact: true }).selectOption(requirementId);
  await panel.getByRole('combobox', { name: 'Review result', exact: true }).selectOption('passed');
  await panel.getByRole('textbox', { name: 'Environment / source', exact: true }).fill('Isolated browser: exact human-authored synthetic text.');
  await panel.getByRole('textbox', { name: 'What did you verify?', exact: true }).fill('I read this exact version and observed Ready for independent review. This synthetic review makes no real-client or automated-build claim.');
  await panel.getByRole('button', { name: 'Record evidence', exact: true }).click();
  await expect(panel).toContainText('Business condition review');
  await panel.getByRole('button', { name: 'Review & decide', exact: true }).click();
  await panel.getByRole('textbox', { name: 'Reason', exact: true }).fill('Synthetic customer decision on the exact independently reviewed deliverable.');
  await panel.getByRole('checkbox', { name: 'I accept this exact deliverable against all selected business conditions.', exact: true }).check();
  await panel.getByRole('button', { name: 'Record decision', exact: true }).click();
  await expect.poll(async () => (await currentWork(page, work.id)).status).toBe('completed');
}

test('two humans review A→B→C, accepted evidence unlocks only B, and an unconfigured provider cannot dispatch it', async ({ browser }) => {
  const errors: string[] = []; const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.jordan, errors);
  const a = await createWork(alex, 'Plan A · accepted phrase'); const b = await createWork(alex, 'Plan B · dependent review'); const c = await createWork(alex, 'Plan C · later outcome');
  const budgetBefore = (await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget')).budget;
  const proposed = await propose(alex, [{ work: b.workItem, dependencies: [a.workItem] }, { work: c.workItem, dependencies: [b.workItem] }], 'B waits for A and C waits for B; no acceptance is inferred from this plan.');
  expect(proposed.observations.every(item => item.status === 'incomplete')).toBe(true);
  await alex.getByRole('dialog').getByRole('button', { name: 'Close dialog' }).click();
  await openPlan(jordan, proposed.revision); const accepted = await acceptPlan(jordan, proposed);
  expect(accepted.revision).toEqual(proposed.revision); expect(accepted.decision?.actor.id).toBe('human-jordan');
  await jordan.getByRole('dialog').getByRole('button', { name: 'Close dialog' }).click();
  const plannedB = await currentWork(alex, b.workItem.id); expect(plannedB.status).toBe('proposed'); expect(plannedB.businessBinding?.requirements).toEqual(b.workItem.businessBinding?.requirements);
  expect(plannedB.planRevision).toBe(b.workItem.planRevision + 1);
  await openWork(jordan, plannedB); await openTaskSection(jordan, 'Context & activity'); await expect(jordan.locator('.work-detail')).toContainText('Awaiting customer acceptance');
  await openTaskSection(jordan, 'Task settings');
  await jordan.locator('.work-detail').getByRole('combobox', { name: 'Status', exact: true }).selectOption('ready');
  await expect(modal(jordan, 'Review prerequisites before starting').getByRole('button', { name: 'Make Ready', exact: true })).toBeDisabled();
  await jordan.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  const candidateA = await publish(alex, await currentWork(alex, a.workItem.id));
  await acceptViaUi(jordan, candidateA.workItem, a.version.id);
  const completedA = await currentWork(alex, a.workItem.id);
  const ready = await read<WorkReadiness>(alex, `/api/work-items/${b.workItem.id}/readiness`);
  expect(ready.status).toBe('ready'); expect(ready.prerequisites[0]?.acceptance).toMatchObject({ artifactVersionId: candidateA.artifact.id, artifactDigest: candidateA.artifact.digest, work: { completedWorkRevision: completedA.revision, decisionWorkRevision: completedA.revision - 1 } });
  expect((await read<WorkReadiness>(alex, `/api/work-items/${c.workItem.id}/readiness`)).status).toBe('waiting');
  await openWork(jordan, plannedB); await openTaskSection(jordan, 'Task settings'); await jordan.locator('.work-detail').getByRole('combobox', { name: 'Status', exact: true }).selectOption('ready');
  const start = modal(jordan, 'Review prerequisites before starting');
  await start.getByText('Review exact accepted outcome', { exact: true }).click();
  await expect(start).toContainText(candidateA.artifact.id); await start.getByRole('button', { name: 'Read accepted deliverable', exact: true }).click();
  await expect(start.locator('.prerequisite-artifact-body')).toContainText(candidateA.artifact.body);
  await expect(start).toContainText('Synthetic customer decision on the exact independently reviewed deliverable.');
  await expect(start).toContainText('I read this exact version and observed Ready for independent review. This synthetic review makes no real-client or automated-build claim.');
  await jordan.screenshot({ path: 'artifacts/screenshots/dependency-accepted-outcome.png', fullPage: true });
  await start.getByRole('checkbox', { name: 'I reviewed this exact prerequisite acceptance selection.', exact: true }).check();
  await start.getByRole('button', { name: 'Make Ready', exact: true }).click(); await expect(start).toHaveCount(0);
  const readyB = await currentWork(alex, b.workItem.id); expect(readyB.status).toBe('ready'); expect(readyB.prerequisiteBinding).toBeDefined();
  const { binding } = await read<{ binding: PrerequisiteAcceptanceBinding }>(alex, `/api/prerequisite-bindings/${readyB.prerequisiteBinding!.id}`);
  expect(binding.selectionDigest).toBe(ready.selectionDigest); expect(binding.selection.prerequisites[0]?.artifactVersionId).toBe(candidateA.artifact.id);
  expect((await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget')).budget).toEqual(budgetBefore);
  await openTaskSection(jordan, 'Context & activity');
  await jordan.getByRole('button', { name: 'Read retained prerequisites', exact: true }).click();
  const retained = jordan.locator('.retained-prerequisite');
  await expect(retained).toContainText(binding.id); await expect(retained).toContainText('Acceptance verified');
  await jordan.screenshot({ path: 'artifacts/screenshots/dependency-desktop.png', fullPage: true });
  const admission = await internal('/runs', { workItemId: readyB.id, expectedRevision: readyB.revision }); expect(admission.status, await admission.clone().text()).toBe(201);
  const { run } = await admission.json() as { run: DocumentRun };
  expect(run.prerequisiteBinding).toEqual(readyB.prerequisiteBinding);
  const { bundle: contextBundle } = await read<{ bundle: ContextBundle }>(alex, `/api/runs/${run.id}/context`);
  expect(contextBundle.prerequisiteBinding).toEqual(readyB.prerequisiteBinding);
  expect(contextBundle.sources.some(source => source.id === candidateA.artifact.id)).toBe(false);
  const dispatch = await internal(`/runs/${run.id}/dispatch`, { fencingGeneration: run.fencingGeneration, workerId: 'unconfigured-boundary-observer' });
  expect(dispatch.status).toBe(409); expect((await dispatch.json() as { error: { message: string } }).error.message).toContain('configured provider');
  const stop = await internal(`/runs/${run.id}/checkpoint`, { fencingGeneration: run.fencingGeneration, status: 'blocked', summary: 'The isolated provider is unconfigured; no runtime was invoked.' }); expect(stop.ok, await stop.clone().text()).toBe(true);
  const after = (await read<BudgetProjection>(alex, '/api/engagements/eng-northstar/budget')).budget;
  expect(after).toMatchObject({ consumedRuntimeSeconds: 0, consumedGenerations: 0, activeReservations: 0, reservedRuntimeSeconds: 0 });
  const final = await snapshot(alex); expect(final.runs.filter(item => item.workItemId === readyB.id)).toHaveLength(1); expect(final.runs.find(item => item.id === run.id)?.outputDocumentId).toBeUndefined();
  expect((await read<{ artifact: ArtifactVersion }>(alex, `/api/artifacts/${candidateA.artifact.id}`)).artifact).toEqual(candidateA.artifact);
  expect((await currentWork(alex, c.workItem.id)).status).toBe('proposed'); expect(errors).toEqual([]);
});

test('removing the last edge still requires an empty-selection review and cannot repurpose the previous candidate', async ({ browser }) => {
  const errors: string[] = []; const alex = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const jordan = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.jordan, errors);
  const a = await createWork(alex, 'Removal A · original accepted source'); const b = await createWork(alex, 'Removal B · revised ordering');
  const candidateA = await publish(alex, a.workItem); await acceptViaUi(jordan, candidateA.workItem, a.version.id);
  const first = await propose(alex, [{ work: b.workItem, dependencies: [a.workItem] }], 'Initially retain A as the explicit prerequisite.'); await acceptPlan(alex, first);
  await alex.getByRole('dialog').getByRole('button', { name: 'Close dialog' }).click();
  const ready = await read<WorkReadiness>(alex, `/api/work-items/${b.workItem.id}/readiness`);
  const prior = await publish(alex, await currentWork(alex, b.workItem.id), ready.selectionDigest);
  const rework = (await command<{ workItem: WorkItem }>(alex, `/api/work-items/${b.workItem.id}`, 'PATCH', { expectedRevision: prior.workItem.revision, status: 'rework' })).workItem;
  const removal = await propose(alex, [{ work: rework, dependencies: [] }], 'Remove the final edge by a new reviewed plan; preserve the old candidate provenance.');
  await expect(alex.getByTestId('dependency-plan-diff')).toContainText('Removed prerequisites'); await acceptPlan(alex, removal);
  await alex.getByRole('dialog').getByRole('button', { name: 'Close dialog' }).click();
  const removed = await currentWork(alex, b.workItem.id); expect(removed.dependencyIds).toEqual([]); expect(removed.prerequisiteBinding).toBeUndefined(); expect(removed.status).toBe('rework'); expect(removed.dependencyPlanBinding?.revisionId).toBe(removal.revision.id);
  await openWork(alex, removed); await openTaskSection(alex, 'Task settings'); await alex.locator('.work-detail').getByRole('combobox', { name: 'Status', exact: true }).selectOption('running');
  const start = modal(alex, 'Review prerequisites before starting');
  await expect(start).toContainText('Its exact empty selection still needs review.'); await expect(start.getByRole('button', { name: 'Mark In progress', exact: true })).toBeDisabled();
  await start.getByRole('checkbox', { name: 'I reviewed this exact prerequisite acceptance selection.', exact: true }).check();
  await start.getByRole('button', { name: 'Mark In progress', exact: true }).click(); await expect(start).toHaveCount(0);
  const started = await currentWork(alex, b.workItem.id); expect(started.status).toBe('running'); expect(started.prerequisiteBinding).not.toEqual(prior.workItem.prerequisiteBinding);
  const denied = await jordan.request.post(`${apiUrl}/api/work-items/${b.workItem.id}/evidence`, { headers: { Origin: apiUrl, 'Idempotency-Key': randomUUID() }, data: { artifactVersionId: prior.artifact.id, requirementVersion: b.version.id, result: 'passed', environment: 'Isolated synthetic test', evaluatorVersion: 'human-review@1', summary: 'This stale candidate must not become valid under the replacement plan.' } }); expect(denied.status()).toBe(409);
  expect((await read<{ artifact: ArtifactVersion }>(alex, `/api/artifacts/${prior.artifact.id}`)).artifact).toEqual(prior.artifact);
  await alex.setViewportSize({ width: 390, height: 844 });
  const activation = await holdReadiness(alex, b.workItem.id);
  await alex.locator('.work-detail').getByRole('button', { name: 'New version', exact: true }).click();
  await expect.poll(activation.entered).toBe(true);
  await alex.getByRole('textbox', { name: 'Deliverable content', exact: true }).fill('Ready for independent review. This new human version explicitly retains the reviewed empty prerequisite set.');
  await expect(alex.locator('.work-detail').getByRole('button', { name: 'Publish version', exact: true })).toBeDisabled();
  const confirmation = alex.locator('.work-detail').getByRole('checkbox', { name: 'I reviewed this exact prerequisite acceptance selection.', exact: true });
  await expect(confirmation).toHaveCount(0); await activation.release();
  await confirmation.check();
  await expect(alex.locator('.work-detail').getByRole('button', { name: 'Publish version', exact: true })).toBeEnabled();
  await alex.locator('.work-detail').getByRole('button', { name: 'New version', exact: true }).click();
  await expect(alex.getByRole('textbox', { name: 'Deliverable content', exact: true })).toHaveCount(0);
  const reactivation = await holdReadiness(alex, b.workItem.id);
  await alex.locator('.work-detail').getByRole('button', { name: 'New version', exact: true }).click();
  await expect.poll(reactivation.entered).toBe(true);
  await expect(confirmation).toHaveCount(0);
  await expect(alex.locator('.work-detail').getByRole('button', { name: 'Publish version', exact: true })).toBeDisabled();
  await reactivation.release(); await expect(confirmation).not.toBeChecked();
  await alex.locator('.work-detail').getByRole('checkbox', { name: 'I reviewed this exact prerequisite acceptance selection.', exact: true }).check();
  await alex.locator('.work-detail').getByRole('button', { name: 'Publish version', exact: true }).click();
  await expect.poll(async () => (await currentWork(alex, b.workItem.id)).artifactVersionId).not.toBe(prior.artifact.id);
  const updated = await currentWork(alex, b.workItem.id); const fresh = (await read<{ artifact: ArtifactVersion }>(alex, `/api/artifacts/${updated.artifactVersionId}`)).artifact;
  expect(fresh.prerequisiteBinding).toEqual(started.prerequisiteBinding); expect(updated.customerAcceptance).toBe('pending'); expect((await snapshot(alex)).runs).toHaveLength(0);
  await expect.poll(() => alex.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await alex.screenshot({ path: 'artifacts/screenshots/dependency-mobile.png', fullPage: true }); expect(errors).toEqual([]);
});

function completedRequest(page: Page, path: string, expectedRequest?: BrowserRequest) {
  return new Promise<void>(done => {
    const matches = (request: BrowserRequest) => (!expectedRequest || request === expectedRequest) && request.method() === 'GET' && request.url().endsWith(path);
    const settle = (request: BrowserRequest) => { if (matches(request)) { page.off('requestfinished', settle); page.off('requestfailed', settle); done(); } };
    page.on('requestfinished', settle); page.on('requestfailed', settle);
  });
}
test('revocation during an authorized plan read cannot restore private dependency details from its delayed response', async ({ browser }) => {
  const errors: string[] = []; const alex = await login(await browser.newContext(), tokens.alex, errors); const jordan = await login(await browser.newContext(), tokens.jordan, errors);
  const a = await createWork(alex, 'Private prerequisite title'); const b = await createWork(alex, 'Private dependent title');
  const proposed = await propose(alex, [{ work: b.workItem, dependencies: [a.workItem] }], 'Private ordering narrative for delayed-read authorization verification.');
  await alex.getByRole('dialog').getByRole('button', { name: 'Close dialog' }).click();
  const path = `/api/dependency-plans/${proposed.revision.id}`;
  let release!: () => void; const hold = new Promise<void>(done => { release = done; }); releases.push(release);
  let entered = false; let intercepted = false; let settled: Promise<void> | undefined;
  let handled!: () => void; const completion = new Promise<void>(done => { handled = done; });
  await jordan.route('**' + path, async route => {
    // Keep only the original authorized response in flight. A subsequent
    // authorization refresh must reach the server and may correctly return 403.
    if (intercepted) { await route.continue(); return; }
    intercepted = true; settled = completedRequest(jordan, path, route.request());
    try { const response = await route.fetch(); expect(response.status()).toBe(200); entered = true; await hold; await route.fulfill({ response }); }
    finally { handled(); }
  });
  await openPlan(jordan, proposed.revision); await expect.poll(() => entered).toBe(true);
  await command(alex, '/api/memberships/membership-jordan', 'DELETE', { expectedRevision: 1 });
  await expect(jordan.getByRole('dialog')).toHaveCount(0);
  release(); await completion;
  if (!settled) throw new Error('The original authorized detail request was not captured.');
  await settled;
  await jordan.evaluate(async () => { await Promise.resolve(); await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))); });
  await expect(jordan.getByRole('dialog')).toHaveCount(0); await expect(jordan.getByText(proposed.revision.reason, { exact: true })).toHaveCount(0);
  await expect(jordan.getByRole('heading', { name: a.workItem.title, exact: true })).toHaveCount(0);
  expect((await jordan.request.get(apiUrl + path)).status()).toBe(403);
  const still = await read<DependencyPlanDetail>(alex, path); expect(still.revision).toEqual(proposed.revision); expect(still.decision).toBeUndefined();
  expect(errors).toEqual([]);
});


for (const scenario of ['unchanged', 'changed', 'closed', 'unavailable'] as const) test(`a decision made during background plan refresh handles ${scenario} review`, async ({ browser }) => {
  const changeWork = scenario === 'changed';
  const errors: string[] = [];
  const page = await login(await browser.newContext({ viewport: { width: 1440, height: 1000 } }), tokens.alex, errors);
  const a = await createWork(page, 'Refresh source'); const b = await createWork(page, 'Refresh dependent');
  const proposed = await propose(page, [{ work: b.workItem, dependencies: [a.workItem] }], 'Only this exact ordering is proposed for the background-refresh regression.');
  const dialog = modal(page, 'Review plan revision');
  const reason = 'I explicitly reviewed this exact ordering before its unchanged background refresh.';
  await dialog.getByRole('textbox', { name: 'Plan decision reason', exact: true }).fill(reason);
  await dialog.getByRole('checkbox', { name: 'I approve this exact ordering change for all listed work.', exact: true }).check();
  const path = `/api/dependency-plans/${proposed.revision.id}`;
  let release!: () => void; const hold = new Promise<void>(done => { release = done; }); releases.push(release);
  let entered = false; let handled!: () => void; const finished = new Promise<void>(done => { handled = done; });
  await page.route('**' + path, async route => {
    try {
      const response = await route.fetch(); expect(response.status()).toBe(200); entered = true; await hold;
      if (scenario === 'unavailable') await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The current authorized plan read is unavailable.' }) });
      else await route.fulfill({ response });
    } finally { handled(); }
  }, { times: 1 });
  const posts: unknown[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith(path + '/decisions')) posts.push(request.postDataJSON()); });
  // A real teammate event invalidates the plan query while leaving its reviewed
  // ordering unchanged. The current request is held after its authorized read.
  await command(page, '/api/channels/channel-general/messages', 'POST', { body: 'Synthetic background update for the exact plan-refresh regression.' });
  await expect.poll(() => entered).toBe(true);
  await dialog.getByRole('button', { name: 'Record plan decision', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Checking revision…', exact: true })).toBeDisabled();
  expect(posts).toHaveLength(0);
  if (changeWork) {
    const current = await currentWork(page, b.workItem.id);
    await command(page, `/api/work-items/${current.id}`, 'PATCH', { expectedRevision: current.revision, assigneeId: 'human-jordan' });
    await expect(dialog).toContainText('Work or the accepted plan changed since this proposal.');
  }
  await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-dependency-checking-${scenario}.png`, fullPage: true });
  if (scenario === 'closed') { await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click(); await expect(dialog).toHaveCount(0); }
  release(); await finished;
  if (scenario === 'closed' || scenario === 'unavailable') {
    if (scenario === 'unavailable') await expect(dialog.getByRole('alert')).toContainText('Request failed (503)');
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(posts).toHaveLength(0); expect((await read<DependencyPlanDetail>(page, path)).decision).toBeUndefined();
  } else if (changeWork) {
    await expect(dialog).toContainText('The reviewed plan or its current sources changed. No decision was sent.');
    expect(posts).toHaveLength(0);
    expect((await read<DependencyPlanDetail>(page, path)).decision).toBeUndefined();
    await expect(dialog.getByRole('textbox', { name: 'Plan decision reason', exact: true })).toHaveValue(reason);
  } else {
    await expect(dialog.getByTestId('dependency-plan-decision')).toContainText('Plan accepted');
    expect(posts).toEqual([{ expectedRevisionDigest: proposed.revision.digest, outcome: 'accepted', reason }]);
    expect((await read<DependencyPlanDetail>(page, path)).decision?.outcome).toBe('accepted');
  }
  expect(errors).toEqual([]);
});
