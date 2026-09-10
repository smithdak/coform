import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const access = JSON.parse(await readFile(new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string; jordan: string } };
const engagementPath = '/api/engagements/eng-northstar';
type Snapshot = { documents: Array<{ id: string; title: string }>; [key: string]: unknown };

async function signIn(page: Page, actor: keyof typeof access.tokens, navigate = true) {
  if (navigate) await page.goto('/');
  await page.getByLabel('Workspace access token').fill(access.tokens[actor]);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
}

async function observePrivateFlashes(page: Page, sentinels: string[]) {
  await page.evaluate((values) => {
    const state = window as unknown as { sessionUxLeaks: string[]; sessionUxObserver: MutationObserver };
    state.sessionUxLeaks = [];
    const inspect = () => {
      const text = `${document.body.textContent ?? ''} ${Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')).map((input) => input.value).join(' ')}`;
      for (const value of values) if (text.includes(value) && !state.sessionUxLeaks.includes(value)) state.sessionUxLeaks.push(value);
    };
    state.sessionUxObserver = new MutationObserver(inspect);
    state.sessionUxObserver.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    inspect();
  }, sentinels);
}

test('reauthentication after an invalidated session starts another actor with an empty private cache', async ({ page }) => {
  test.setTimeout(60_000);
  const marker = `UX previous-actor cache ${randomUUID()}`;
  const draft = `UX previous-actor unsent ${randomUUID()}`;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let stage: 'alex' | 'jordan-held' | 'jordan' = 'alex';
  let freshReadHeld = false;
  let privateReadHeld = false;
  let releasePrivateRead!: () => void;
  const privateRead = new Promise<void>((resolve) => { releasePrivateRead = resolve; });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === engagementPath, async (route) => {
    const response = await route.fetch();
    if (!response.ok()) { await route.fulfill({ response }); return; }
    if (stage === 'alex') {
      const snapshot = await response.json() as Snapshot;
      expect(snapshot.documents.length).toBeGreaterThan(0);
      // A browser-only sentinel identifies this authorized actor's cached data.
      // No entity, source authority, or installed document is changed.
      snapshot.documents[0]!.title = marker;
      await route.fulfill({ response, json: snapshot });
    } else {
      if (stage === 'jordan-held') { freshReadHeld = true; await hold; }
      await route.fulfill({ response });
    }
  });
  await page.route('**/api/channels/channel-engineering/messages', async (route) => {
    privateReadHeld = true;
    await privateRead;
    const response = await route.fetch();
    expect(response.status()).toBe(401);
    await route.fulfill({ response });
  });
  try {
    await signIn(page, 'alex');
    await expect(page.getByRole('tab', { name: 'Conversation', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await page.getByRole('textbox', { name: 'Message general', exact: true }).fill(draft);
    await page.getByRole('tab', { name: /^Documents/ }).click();
    await page.getByRole('searchbox', { name: 'Search documents' }).fill(marker);
    await expect(page.locator('.document-card').getByRole('heading', { name: marker, exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Conversation', exact: true }).click();
    await page.getByRole('button', { name: 'engineering', exact: true }).click();
    await expect.poll(() => privateReadHeld).toBe(true);

    // Invalidate the real session without using App's explicit sign-out handler.
    // Release an ordinary private read afterward: API401 must lead to sign-in
    // immediately, without page reload or waiting for a session-focus refresh.
    const revoked = await page.request.delete('/api/auth/session', { headers: { Origin: new URL(page.url()).origin } });
    expect(revoked.status()).toBe(200);
    expect((await page.request.get('/api/session')).status()).toBe(401);
    releasePrivateRead();
    await expect(page.getByLabel('Workspace access token')).toBeVisible();
    await expect(page.locator('body')).not.toContainText(marker);
    await expect(page.getByRole('searchbox', { name: 'Search documents' })).toHaveCount(0);
    await observePrivateFlashes(page, [marker, draft]);

    stage = 'jordan-held';
    await page.unroute('**/api/channels/channel-engineering/messages');
    await signIn(page, 'jordan', false);
    await expect.poll(() => freshReadHeld).toBe(true);
    const newSession = await page.request.get('/api/session');
    expect(newSession.status()).toBe(200);
    expect((await newSession.json() as { actor: { id: string } }).actor.id).toBe('human-jordan');
    await expect(page.locator('.document-card')).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('option').filter({ hasText: marker })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { sessionUxLeaks: string[] }).sessionUxLeaks)).toEqual([]);

    stage = 'jordan'; release();
    await expect(page.getByRole('tab', { name: 'Conversation', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: /^Documents/ }).click();
    await expect(page.getByRole('searchbox', { name: 'Search documents' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText(marker);
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Conversation', exact: true }).click();
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Message general', exact: true })).toHaveValue('');
    expect(await page.evaluate(() => (window as unknown as { sessionUxLeaks: string[] }).sessionUxLeaks)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    releasePrivateRead();
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('a transient refresh preserves the authorized library but a forbidden refresh hides cached content', async ({ page }) => {
  test.setTimeout(60_000);
  const marker = `UX cached library ${randomUUID()}`;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let failure: 0 | 503 | 403 = 0;
  const observed: number[] = [];
  let streamHeld = false;
  let releaseChange!: () => void;
  const change = new Promise<void>((resolve) => { releaseChange = resolve; });
  await page.route((url) => url.pathname === '/api/events', async (route) => {
    if (streamHeld) { await route.continue(); return; }
    streamHeld = true;
    await change;
    // A payload-free server change hint schedules a fresh read even if an
    // earlier snapshot was already in flight. No server entity is mutated.
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: change\ndata: {}\n\n' });
  });
  await page.route((url) => url.pathname === engagementPath, async (route) => {
    if (failure) {
      observed.push(failure);
      await route.fulfill({ status: failure, contentType: 'application/json', json: { error: { code: failure === 403 ? 'ACCESS_DENIED' : 'SYNTHETIC_REFRESH_FAILURE', message: failure === 403 ? 'Synthetic current-access denial.' : 'Synthetic temporary connection failure.' } } });
      return;
    }
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const snapshot = await response.json() as Snapshot;
    expect(snapshot.documents.length).toBeGreaterThan(0);
    snapshot.documents[0]!.title = marker;
    await route.fulfill({ response, json: snapshot });
  });
  try {
    await signIn(page, 'alex');
    await expect(page.getByRole('tab', { name: 'Conversation', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: /^Documents/ }).click();
    const search = page.getByRole('searchbox', { name: 'Search documents' });
    await search.fill(marker);
    const document = page.locator('.document-card').getByRole('heading', { name: marker, exact: true });
    await expect(document).toBeVisible();
    await expect.poll(() => streamHeld).toBe(true);
    failure = 503;
    releaseChange();
    const warning = page.locator('.workspace-refresh-error');
    await expect(warning).toContainText('Showing the last loaded version.');
    expect(observed).toContain(503);
    await expect(document).toBeVisible();
    await expect(search).toHaveValue(marker);
    failure = 403;
    await warning.getByRole('button', { name: /Try again/ }).click();
    await expect(page.getByRole('alert')).toContainText('Synthetic current-access denial.');
    expect(observed).toContain(403);
    await expect(page.locator('body')).not.toContainText(marker);
    await expect(page.locator('.document-card')).toHaveCount(0);
    await expect(search).toHaveCount(0);
    await expect(warning).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('option').filter({ hasText: marker })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(marker);
    expect(errors).toEqual([]);
  } finally { failure = 0; releaseChange(); await page.unrouteAll({ behavior: 'wait' }); }
});

test('a late private401 from the previous session preserves the newly authenticated draft', async ({ page }) => {
  test.setTimeout(60_000);
  const draft = `UX new-session draft ${randomUUID()}`;
  let latePath = '';
  const errors: string[] = [];
  let downloads = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('download', () => { downloads++; });
  let requestHeld = false;
  let freshReadHeld = false;
  let revokedResponseHeld = false;
  let executeOldRequest!: () => void;
  let executeFreshRead!: () => void;
  let releaseOldResponse!: () => void;
  const execute = new Promise<void>((resolve) => { executeOldRequest = resolve; });
  const freshRead = new Promise<void>((resolve) => { executeFreshRead = resolve; });
  const responseGate = new Promise<void>((resolve) => { releaseOldResponse = resolve; });
  try {
    await signIn(page, 'alex');
    await expect(page.getByRole('tab', { name: 'Conversation', exact: true })).toBeVisible();
    const snapshotResponse = await page.request.get(engagementPath);
    expect(snapshotResponse.status()).toBe(200);
    const snapshot = await snapshotResponse.json() as {
      documents: Array<{ id: string; title: string; acceptedArtifactId?: string; collaborationEnabled?: boolean }>;
      artifacts: Array<{ id: string; documentId?: string; workItemId?: string; sourceRevision?: number }>;
    };
    const document = snapshot.documents.find((item) => item.id === 'document-brief' && item.acceptedArtifactId && item.collaborationEnabled)!;
    expect(document).toBeDefined();
    const accepted = snapshot.artifacts.find((item) => item.id === document.acceptedArtifactId && item.documentId === document.id && !item.workItemId)!;
    expect(accepted).toBeDefined();
    expect(accepted.sourceRevision).toBeGreaterThan(0);
    latePath = `/api/artifacts/${accepted.id}`;
    await page.goto(`/?engagement=eng-northstar&view=documents#document=${encodeURIComponent(document.id)}`);
    await expect(page.locator('.document-heading').getByRole('heading', { name: document.title, exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Versions/ }).click();
    await page.route((url) => url.pathname === latePath, async (route) => {
      requestHeld = true;
      await execute;
      const response = await route.fetch();
      expect(response.status()).toBe(401);
      revokedResponseHeld = true;
      await responseGate;
      await route.fulfill({ response });
    });
    // The product's accepted-version download uses the bundled API helper with
    // no query AbortSignal. Its actual expired response can outlive this editor.
    await page.getByRole('button', { name: `Download accepted revision ${accepted.sourceRevision}`, exact: true }).click();
    await expect.poll(() => requestHeld).toBe(true);
    await page.route('**/api/channels/channel-engineering/messages', async (route) => {
      freshReadHeld = true;
      await freshRead;
      const response = await route.fetch();
      expect(response.status()).toBe(401);
      await route.fulfill({ response });
    });
    await page.getByRole('tab', { name: 'Conversation', exact: true }).click();
    await page.getByRole('button', { name: 'engineering', exact: true }).click();
    await expect.poll(() => freshReadHeld).toBe(true);
    expect((await page.request.delete('/api/auth/session', { headers: { Origin: new URL(page.url()).origin } })).status()).toBe(200);
    executeOldRequest();
    await expect.poll(() => revokedResponseHeld).toBe(true);

    // Release the actual UI channel read to discover expiry, while the first
    // expired response remains delayed until after the new sign-in.
    executeFreshRead();
    await expect(page.getByLabel('Workspace access token')).toBeVisible();
    await page.unroute('**/api/channels/channel-engineering/messages');
    await signIn(page, 'jordan', false);
    await expect(page.getByRole('tab', { name: 'Conversation', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'general', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message general', exact: true });
    await composer.fill(draft);
    await composer.evaluate((element) => {
      (window as unknown as { lateSessionDraftNode: Element }).lateSessionDraftNode = element;
    });
    const currentSession = await page.request.get('/api/session');
    expect(currentSession.status()).toBe(200);
    expect((await currentSession.json() as { actor: { id: string } }).actor.id).toBe('human-jordan');

    await page.evaluate(() => {
      const state = window as unknown as { lateSessionExpiryEvents: number };
      state.lateSessionExpiryEvents = 0;
      window.addEventListener('coform:session-expired', () => { state.lateSessionExpiryEvents++; });
    });
    const expiredDownload = page.waitForResponse((response) => new URL(response.url()).pathname === latePath && response.status() === 401);
    const revalidated = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/session' && response.request().method() === 'GET' && response.status() === 200);
    releaseOldResponse();
    await expiredDownload;
    await revalidated;
    await expect.poll(() => page.evaluate(() => (window as unknown as { lateSessionExpiryEvents: number }).lateSessionExpiryEvents)).toBeGreaterThan(0);
    await expect(composer).toHaveValue(draft);
    expect(await composer.evaluate((element) => element === (window as unknown as { lateSessionDraftNode: Element }).lateSessionDraftNode)).toBe(true);
    await expect(page.getByLabel('Workspace access token')).toHaveCount(0);
    await page.getByRole('tab', { name: /^Documents/ }).click();
    await page.getByRole('tab', { name: 'Conversation', exact: true }).click();
    await page.getByRole('button', { name: 'general', exact: true }).click();
    await expect(composer).toHaveValue(draft);
    expect(downloads).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    executeOldRequest(); executeFreshRead(); releaseOldResponse();
    await page.unrouteAll({ behavior: 'wait' });
  }
});
