import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { ArtifactVersionSchema, type ArtifactVersion, type WorkItem } from '../packages/contracts/src/index.js';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
test.skip(!enabled || !accessPath, 'Requires the explicit isolated client fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string } } : undefined;
const engagementPath = '/api/engagements/eng-northstar';
interface Projection {
  artifacts: ArtifactVersion[];
  workItems: WorkItem[];
  documents: Array<{ id: string; title: string }>;
  [key: string]: unknown;
}

// Browser GET projections link an existing immutable HTML source and a labeled
// synthetic Markdown artifact to a task. They never persist an input link,
// artifact, approval, or provider request. HTML bytes and digest remain real.
for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`rich-text artifact modals keep one matching title and exact source at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(60_000);
    const errors: string[] = [];
    const writes: string[] = [];
    let downloads = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('download', () => { downloads += 1; });
    await page.setViewportSize(viewport);
    expect(access?.fixture).toBe(true);
    await page.goto('/');
    expect(new URL(page.url()).origin).toBe(access!.url);
    await page.getByLabel('Workspace access token').fill(access!.tokens.alex);
    await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();

    try {
      const response = await page.request.get(engagementPath);
      expect(response.status()).toBe(200);
      const original = await response.json() as Projection;
      const htmlMetadata = original.artifacts.find(artifact => artifact.documentId === 'document-brief' && artifact.mediaType === 'text/html');
      expect(htmlMetadata).toBeDefined();
      const work = original.workItems[0]!;
      const title = original.documents.find(document => document.id === htmlMetadata!.documentId)!.title;
      const artifactResponse = await page.request.get(`/api/artifacts/${htmlMetadata!.id}`);
      expect(artifactResponse.status()).toBe(200);
      const before = await artifactResponse.json() as { artifact: ArtifactVersion };
      const html = ArtifactVersionSchema.parse(before.artifact);
      expect(createHash('sha256').update(html.body).digest('hex')).toBe(html.digest);

      const markdownBody = `# **${title}**\n\nThis is a synthetic browser-only reading sample. It is not a submitted deliverable or a decision.\n\n## Review notes\n\n- Preserve the original source.\n- Do not send a provider or work command.`;
      const markdown = ArtifactVersionSchema.parse({
        ...html, id: 'read-only-artifact-title-markdown', mediaType: 'text/markdown', body: markdownBody,
        digest: createHash('sha256').update(markdownBody).digest('hex'),
      });
      const projected = {
        ...original,
        workItems: original.workItems.map(item => item.id === work.id ? { ...item, inputArtifactIds: [html.id, markdown.id] } : item),
        artifacts: [...original.artifacts, markdown],
      };
      await page.route('**/api/**', async route => {
        const request = route.request();
        const pathname = new URL(request.url()).pathname;
        if (request.method() !== 'GET') { writes.push(`${request.method()} ${pathname}`); await route.abort('blockedbyclient'); return; }
        if (pathname === engagementPath) { await route.fulfill({ json: projected }); return; }
        if (pathname === `/api/artifacts/${markdown.id}`) { await route.fulfill({ json: { artifact: markdown } }); return; }
        await route.continue();
      });

      for (const [index, artifact] of [html, markdown].entries()) {
        await page.goto(`/?engagement=eng-northstar&view=board&channel=#work=${encodeURIComponent(work.id)}`);
        const panel = page.getByRole(viewport.width === 390 ? 'dialog' : 'complementary', { name: 'Work details', exact: true });
        const context = panel.locator('summary').filter({ hasText: /^Context & activity$/ });
        if (!await context.locator('..').evaluate(element => element.hasAttribute('open'))) await context.click();
        const inputs = panel.locator('summary').filter({ hasText: /^Selected inputs/ });
        if (!await inputs.locator('..').evaluate(element => element.hasAttribute('open'))) await inputs.click();
        const opener = panel.locator('.selected-source').filter({ hasText: title }).nth(index);
        await opener.click();
        const dialog = page.getByRole('dialog', { name: title, exact: true });
        const heading = dialog.getByRole('heading', { name: title, exact: true });
        await expect(heading).toHaveCount(1);
        await expect(heading).toBeFocused();
        const content = dialog.locator('.artifact-reader-content');
        const prose = index === 0
          ? await page.evaluate(body => new DOMParser().parseFromString(body, 'text/html').querySelector('p')?.textContent ?? '', artifact.body)
          : 'This is a synthetic browser-only reading sample.';
        expect(prose.length).toBeGreaterThan(0);
        await expect(content).toContainText(prose);
        await expect(content.getByRole('heading', { name: title, exact: true })).toHaveCount(0);

        const details = dialog.locator('.artifact-reader-details');
        await expect(details).not.toHaveAttribute('open');
        await details.locator(':scope > summary').click();
        await expect(details).toContainText(artifact.digest);
        await dialog.getByText('Read original source', { exact: true }).click();
        await expect(dialog.locator('.artifact-reader-source code')).toHaveText(artifact.body, { useInnerText: false });
        expect(await dialog.locator('.artifact-reader-source code').textContent()).toBe(artifact.body);
        await details.locator(':scope > summary').click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: `artifacts/screenshots/ux-final-artifact-titles-${index === 0 ? 'html' : 'markdown'}-${viewport.width}.png` });

        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(opener).toBeFocused();
        await opener.click();
        await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(opener).toBeFocused();
      }

      const afterArtifact = await page.request.get(`/api/artifacts/${html.id}`);
      expect(afterArtifact.status()).toBe(200);
      expect(await afterArtifact.json()).toEqual(before);
      const afterResponse = await page.request.get(engagementPath);
      expect(afterResponse.status()).toBe(200);
      const after = await afterResponse.json() as Projection;
      expect(after.workItems.find(item => item.id === work.id)?.inputArtifactIds).toEqual(work.inputArtifactIds);
      expect(after.artifacts.some(artifact => artifact.id === markdown.id)).toBe(false);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
      expect(downloads).toBe(0);
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
      const logout = await page.request.delete('/api/auth/session', { headers: { Origin: access!.url } });
      expect(logout.status()).toBe(200);
      expect((await page.request.get('/api/session')).status()).toBe(401);
    }
  });
}
