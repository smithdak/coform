import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import type { ArtifactVersion, WorkItem } from '../packages/contracts/src/index.js';
import { designPrototypeMediaType, designPrototypeTemplate } from '../packages/contracts/src/design.js';

const enabled = process.env['COFORM_TEST_CLIENT_WORK'] === '1';
const accessPath = process.env['COFORM_TEST_ACCESS_FILE'];
const axePath = createRequire(new URL('../packages/delivery/package.json', import.meta.url)).resolve('axe-core/axe.min.js');
test.skip(!enabled || !accessPath, 'Requires the owned disposable client-work fixture.');
const access = enabled && accessPath ? JSON.parse(await readFile(accessPath, 'utf8')) as { fixture: boolean; url: string; tokens: { alex: string; jordan: string } } : undefined;

for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  test(`reviewers compare immutable alternatives and select exact bytes at ${viewport.width}px`, async ({ page, browser, baseURL }) => {
    test.setTimeout(75_000);
    expect(access?.fixture).toBe(true); await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('/'); await page.getByLabel('Workspace access token').fill(access!.tokens.alex); await page.getByRole('button', { name: 'Enter workspace', exact: true }).click();
    await expect(page.locator('#workspace-heading')).toBeVisible();
    const post = async <T,>(path: string, data: unknown): Promise<T> => { const response = await page.request.post(path, { headers: { Origin: access!.url, 'Idempotency-Key': randomUUID() }, data }); const result = await response.json(); expect(response.ok(), JSON.stringify(result)).toBe(true); return result as T; };
    const title = `Alternative review ${viewport.width}`;
    const { workItem } = await post<{ workItem: WorkItem }>('/api/engagements/eng-northstar/work-items', { title, assigneeId: 'human-alex' });
    const publish = (work: WorkItem, title: string) => post<{ workItem: WorkItem; artifact: ArtifactVersion }>('/api/engagements/eng-northstar/artifacts', { workItemId: work.id, expectedRevision: work.revision, body: JSON.stringify(designPrototypeTemplate(title)), mediaType: designPrototypeMediaType });
    const first = await publish(workItem, 'Clear first alternative');
    const second = await publish(first.workItem, 'Second alternative');
    await page.goto(`/?engagement=eng-northstar&view=board&channel=#work=${workItem.id}`);
    const opener = page.getByRole('button', { name: 'Compare versions', exact: true }); await opener.click();
    const dialog = page.getByRole('dialog', { name: `Compare versions · ${title}`, exact: true });
    await expect(dialog.getByRole('combobox', { name: 'First version', exact: true })).toBeFocused();
    const firstPreview = dialog.getByRole('region', { name: 'Interactive prototype: Clear first alternative', exact: true });
    const secondPreview = dialog.getByRole('region', { name: 'Interactive prototype: Second alternative', exact: true });
    await expect(firstPreview).toBeVisible(); await expect(secondPreview).toBeVisible();
    await firstPreview.getByRole('button', { name: 'Start request', exact: true }).click();
    await firstPreview.getByRole('textbox', { name: 'Your name', exact: false }).fill('First alternative only');
    await expect(secondPreview.getByRole('heading', { name: 'Start a request', exact: true })).toBeVisible();
    await secondPreview.getByRole('button', { name: 'Start request', exact: true }).click();
    await expect(secondPreview.getByRole('textbox', { name: 'Your name', exact: false })).toHaveValue('');
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const select = dialog.getByRole('button', { name: 'Select version for review', exact: true }); await expect(select).toBeDisabled();
    // A second authenticated person changes the task while this review stays open.
    const reviewer = await browser.newContext({ baseURL: baseURL! });
    try {
      const signedIn = await reviewer.request.post('/api/auth/session', { headers: { Origin: access!.url }, data: { token: access!.tokens.jordan } }); expect(signedIn.ok()).toBe(true);
      const changed = await reviewer.request.patch(`/api/work-items/${workItem.id}`, { headers: { Origin: access!.url, 'Idempotency-Key': randomUUID() }, data: { expectedRevision: second.workItem.revision, assigneeId: 'human-jordan', reason: 'A second reviewer takes responsibility during comparison.' } });
      expect(changed.ok(), await changed.text()).toBe(true);
      await expect(page.getByRole('dialog', { name: `Compare versions · ${title}`, exact: true })).toBeVisible();
      const currentDialog = page.getByRole('dialog', { name: `Compare versions · ${title}`, exact: true });
      await expect(currentDialog).toContainText('The task changed while you compared versions.');
      await currentDialog.getByRole('button', { name: `Review task revision ${second.workItem.revision + 1}`, exact: true }).click();
      await currentDialog.getByRole('radio', { name: `Version ${first.artifact.revision}`, exact: true }).check();
      await currentDialog.getByRole('textbox', { name: 'Why choose this version?', exact: true }).fill('The first alternative makes the intended next action clearer.');
      await currentDialog.getByRole('checkbox', { name: 'I choose this version for review. Acceptance and release require separate decisions.', exact: true }).check();
      await page.addScriptTag({ path: axePath });
      const violations = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (context: Element, options: unknown) => Promise<{ violations: unknown[] }> } }).axe;
        return (await axe.run(document.querySelector('.artifact-comparison-modal')!, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } })).violations;
      });
      expect(violations).toEqual([]);
      if (viewport.width < 760) expect(await currentDialog.getByRole('textbox', { name: 'Why choose this version?' }).evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
      await page.screenshot({ path: `artifacts/screenshots/artifact-comparison-${viewport.width}.png`, fullPage: true });
      await currentDialog.getByRole('button', { name: 'Select version for review', exact: true }).click();
      await expect(currentDialog).toHaveCount(0);
      await expect(page.getByText('Exact deliverable version selected. Review its evidence and record a new acceptance decision.', { exact: true })).toBeVisible();
      const snapshot = await (await page.request.get('/api/engagements/eng-northstar')).json() as { workItems: WorkItem[]; artifacts: ArtifactVersion[] };
      expect(snapshot.workItems.find(work => work.id === workItem.id)).toMatchObject({ artifactVersionId: first.artifact.id, status: 'verifying', customerAcceptance: 'pending' });
      expect(snapshot.artifacts.filter(artifact => artifact.workItemId === workItem.id)).toHaveLength(2);
      for (const original of [first.artifact, second.artifact]) {
        const stored = await (await page.request.get(`/api/artifacts/${original.id}`)).json() as { artifact: ArtifactVersion }; expect(stored.artifact).toEqual(original);
      }
      await opener.click(); const reopened = page.getByRole('dialog', { name: `Compare versions · ${title}`, exact: true }); await expect(reopened).toBeVisible();
      await page.keyboard.press('Escape'); await expect(reopened).toHaveCount(0); await expect(opener).toBeFocused();
      expect(errors).toEqual([]);
    } finally { await reviewer.close(); }
  });
}
