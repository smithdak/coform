import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { SharedDocument } from '../packages/contracts/src/index.js';

const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string }; fixture?: boolean; url?: string };

for (const viewport of [{ label: 'desktop', width: 1440, height: 1000 }, { label: 'mobile', width: 390, height: 844 }]) {
  test(`document versions are visible at their trigger and keyboard navigation returns to the library on ${viewport.label}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/?engagement=eng-northstar&view=documents');
    await page.getByLabel('Workspace access token').fill(access.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    const search = page.getByRole('searchbox', { name: 'Search documents', exact: true });
    await expect(search).toBeVisible();
    const beforeResponse = await page.request.get('/api/engagements/eng-northstar');
    expect(beforeResponse.status()).toBe(200);
    const before = await beforeResponse.json() as { documents: SharedDocument[] };
    const source = before.documents.find(document => document.id === 'document-brief')!;
    expect(source.acceptedArtifactId).toBeTruthy();
    await search.fill(source.title);
    const row = page.locator('.document-card').filter({ has: page.getByRole('heading', { name: source.title, exact: true }) });
    await row.focus(); await page.keyboard.press('Enter');
    const header = page.getByRole('region', { name: `Document: ${source.title}`, exact: true });
    await expect(header).toBeFocused();
    const editor = page.locator('.rich-editor'); await expect(editor).toBeVisible();
    // The live editor mounts before its durable snapshot synchronizes. Compare
    // versions only after the authoritative draft has arrived.
    const sourceText = await page.evaluate(html => new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '', source.content);
    await expect(editor).toHaveText(sourceText); await expect(editor).toBeEditable();
    const content = await editor.innerHTML();
    const matchingTitle = await editor.evaluate((element, title) => element.firstElementChild?.tagName === 'H1' && element.firstElementChild.textContent?.trim().replace(/\s+/gu, ' ') === title.trim().replace(/\s+/gu, ' '), source.title);
    await expect(header.locator('h1')).toHaveCount(matchingTitle ? 0 : 1);
    await expect(header).toBeFocused();
    const trigger = page.getByRole('button', { name: /^Versions/ });
    await trigger.focus(); await page.keyboard.press('Enter');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const history = page.getByRole('region', { name: 'Accepted versions', exact: true });
    await expect(history.getByRole('heading', { name: 'Accepted versions', exact: true })).toBeFocused();
    await expect(history).toBeInViewport();
    await expect(history.getByRole('button', { name: /^Download accepted revision/ }).first()).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-collaboration-versions-verified-${viewport.label}.png` });
    await page.keyboard.press('Tab');
    const close = history.getByRole('button', { name: 'Close versions', exact: true });
    await expect(close).toBeFocused(); await page.keyboard.press('Enter');
    await expect(history).toHaveCount(0); await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(await editor.innerHTML()).toBe(content);
    await page.getByRole('button', { name: 'Back to documents', exact: true }).click();
    await expect(search).toHaveValue(source.title); await expect(row).toBeFocused();
    await page.goBack(); await expect(header).toBeFocused();
    await page.goForward(); await expect(row).toBeFocused();
    const afterResponse = await page.request.get('/api/engagements/eng-northstar');
    expect(afterResponse.status()).toBe(200);
    const after = await afterResponse.json() as { documents: SharedDocument[] };
    expect(after.documents.find(document => document.id === source.id)).toEqual(source);
    expect(errors).toEqual([]);
  });
}

async function currentDocument(page: Page, id: string): Promise<SharedDocument> {
  const response = await page.request.get(`/api/documents/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json() as { document: SharedDocument }).document;
}

async function replaceLeadingHeading(page: Page, editor: Locator, text: string) {
  await editor.locator('h1').first().evaluate(element => {
    (element.closest('[contenteditable]') as HTMLElement).focus();
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.keyboard.insertText(text);
  await expect(editor.locator('h1').first()).toHaveText(text);
  await expect(editor).toBeFocused();
}

for (const viewport of [{ label: 'desktop', width: 1440, height: 1000 }, { label: 'mobile', width: 390, height: 844 }]) {
  test(`document title follows the authored heading without changing content or taking focus on ${viewport.label}`, async ({ page, baseURL }) => {
    test.skip(process.env['COFORM_TEST_CLIENT_WORK'] !== '1' || access.fixture !== true, 'Document mutations require an explicitly enabled isolated fixture.');
    expect(baseURL).toBeTruthy();
    expect(new URL(baseURL!).origin).toBe(access.url);
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/?engagement=eng-northstar&view=documents');
    await page.getByLabel('Workspace access token').fill(access.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.getByRole('searchbox', { name: 'Search documents', exact: true })).toBeVisible();
    const title = `Campaign publishing brief ${randomUUID().slice(0, 8)}`;
    const content = `<h1>${title}</h1><p>Keep the authored heading and this paragraph intact.</p>`;
    expect(new URL(page.url()).origin).toBe(access.url);
    const headers = { Origin: new URL(page.url()).origin, 'Idempotency-Key': randomUUID() };
    const created = await page.request.post('/api/engagements/eng-northstar/documents', { headers, data: { title, content } });
    expect(created.status()).toBe(201);
    const source = (await created.json() as { document: SharedDocument }).document;
    const acceptedResponse = await page.request.post(`/api/documents/${source.id}/accept`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { expectedRevision: source.revision } });
    expect(acceptedResponse.ok()).toBe(true);
    const accepted = (await acceptedResponse.json()).artifact as { id: string; body: string; digest: string };
    const before = await currentDocument(page, source.id);
    const path = `/?engagement=eng-northstar&view=documents#document=${source.id}`;
    await page.goto(path);
    const header = page.getByRole('region', { name: `Document: ${title}`, exact: true });
    await expect(header).toBeFocused();
    const draft = page.getByRole('textbox', { name: 'Document content', exact: true });
    await expect(draft.locator('h1')).toHaveText(title);
    await expect(header.locator('h1')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(1);
    expect(await draft.innerHTML()).toBe(content);
    expect(await currentDocument(page, source.id)).toEqual(before);
    await expect(header).toBeFocused();
    await page.keyboard.press('Tab'); await header.focus();
    expect(await header.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('solid');
    await page.screenshot({ path: `artifacts/screenshots/ux-document-title-single-${viewport.label}.png` });

    // Unsaved editor state controls the display immediately, independently of
    // the canonical snapshot. Replacing text uses real editor input.
    await replaceLeadingHeading(page, draft, 'A different authored heading');
    await expect(header.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(draft).toBeFocused();
    expect(await currentDocument(page, source.id)).toEqual(before);
    await replaceLeadingHeading(page, draft, title);
    await expect(header.locator('h1')).toHaveCount(0);
    await expect(draft).toBeFocused();
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page.locator('.editor-bar .document-save-state')).toContainText('Saved');
    expect((await currentDocument(page, source.id)).content).toBe(content);

    await page.getByRole('button', { name: 'Live editing', exact: true }).click();
    const live = page.getByRole('textbox', { name: 'Live document content', exact: true });
    await expect(live).toHaveAttribute('aria-readonly', 'false');
    await expect(live.locator('h1')).toHaveText(title);
    await expect(header.locator('h1')).toHaveCount(0);
    await expect(page.locator('.live-editor-status .document-save-state')).toContainText('Durably saved');
    const synced = await currentDocument(page, source.id);
    expect(synced.content).toBe(content);

    const collaborator = await page.context().newPage();
    collaborator.on('pageerror', error => errors.push(error.message));
    let releaseSnapshot!: () => void;
    const snapshotGate = new Promise<void>(resolve => { releaseSnapshot = resolve; });
    let heldSnapshots = 0;
    await page.route(url => url.pathname === '/api/engagements/eng-northstar', async route => { heldSnapshots++; await snapshotGate; await route.continue(); });
    try {
      await collaborator.goto(path);
      const remote = collaborator.getByRole('textbox', { name: 'Live document content', exact: true });
      await expect(remote).toHaveAttribute('aria-readonly', 'false');
      await expect(remote.locator('h1')).toHaveText(title);
      await header.focus();
      await replaceLeadingHeading(collaborator, remote, 'A collaborator changed this heading');
      await expect(live.locator('h1')).toHaveText('A collaborator changed this heading');
      await expect(header.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(header).toBeFocused();
      await expect.poll(() => heldSnapshots).toBeGreaterThan(0);
      await replaceLeadingHeading(collaborator, remote, title);
      await expect(live.locator('h1')).toHaveText(title);
      await expect(header.locator('h1')).toHaveCount(0);
      await expect(header).toBeFocused();

      // A matching H2 is body structure, not a replacement for the document
      // title. Removing the heading altogether also retains canonical identity.
      await collaborator.getByRole('button', { name: 'Heading', exact: true }).click();
      await expect(remote.locator('h2')).toHaveText(title);
      await expect(live.locator('h2')).toHaveText(title);
      await expect(header.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(header).toBeFocused();
      await collaborator.getByRole('button', { name: 'Heading', exact: true }).click();
      await expect(remote.locator('h1, h2')).toHaveCount(0);
      await remote.fill('A document can also begin with body text.');
      await expect(live).toHaveText('A document can also begin with body text.');
      await expect(header.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(header).toBeFocused();
      await expect.poll(async () => (await currentDocument(page, source.id)).content).toBe('<p>A document can also begin with body text.</p>');
    } finally {
      releaseSnapshot();
      await page.unrouteAll({ behavior: 'wait' });
      await collaborator.close();
    }
    const after = await currentDocument(page, source.id);
    expect(after.durableRevision).toBe(after.revision);
    const artifactResponse = await page.request.get(`/api/artifacts/${accepted.id}`);
    expect(artifactResponse.status()).toBe(200);
    expect((await artifactResponse.json()).artifact).toMatchObject(accepted);
    expect(accepted.body).toBe(content);
    await page.reload();
    await expect(header).toBeFocused();
    await expect(live).toHaveText('A document can also begin with body text.');
    await expect(header.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(header).toBeFocused();
    expect(await currentDocument(page, source.id)).toEqual(after);
    expect(errors).toEqual([]);
  });
}
