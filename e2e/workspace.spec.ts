import { openWorkspaceNavigation, openWorkspaceView, workspaceLink } from './workspace-navigation';
import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

type Access = { tokens: { alex: string; jordan: string; morgan: string } };
const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as Access;
async function signIn(page: Page, person: keyof Access['tokens']) {
  await page.goto(`/?engagement=${person === 'morgan' ? 'eng-cedar' : 'eng-northstar'}&view=overview`);
  await page.getByLabel('Workspace access token').fill(access.tokens[person]);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  if (person === 'morgan') await expect(page.locator('#workspace-heading')).toHaveText('Overview');
  else await openWorkspaceView(page, 'Conversation');
}

test('two people share durable conversation and create revision-bound work from it', async ({ browser }) => {
  const first = await browser.newContext(); const second = await browser.newContext();
  const alex = await first.newPage(); const jordan = await second.newPage();
  const errors: string[] = [];
  alex.on('pageerror', (error) => errors.push(error.message));
  jordan.on('pageerror', (error) => errors.push(error.message));
  try {
    await Promise.all([signIn(alex, 'alex'), signIn(jordan, 'jordan')]);
    const message = `Acceptance example ${randomUUID().slice(0, 8)}: publish a shared requirement.`;
    await alex.getByRole('textbox', { name: /^Message / }).fill(message);
    await alex.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(jordan.getByText(message, { exact: true })).toBeVisible();
    await alex.locator('article').filter({ hasText: message }).getByRole('button', { name: 'Create task' }).click();
    const title = `Traceable work ${randomUUID().slice(0, 8)}`;
    await alex.getByLabel('Task title').fill(title);
    await alex.getByRole('textbox', { name: 'Objective', exact: true }).fill('Prepare a requirement with an explicit acceptance example.');
    await alex.getByRole('dialog').getByRole('button', { name: 'Create task' }).click();
    await expect(alex.getByRole('heading', { name: title })).toBeVisible();
    await openWorkspaceView(jordan, 'Board');
    await expect(jordan.getByRole('heading', { name: title })).toBeVisible();
    await jordan.reload();
    await expect(jordan.getByRole('heading', { name: title })).toBeVisible();
    expect(errors).toEqual([]);
    await jordan.screenshot({ path: 'artifacts/screenshots/workspace.png', fullPage: true });
  } finally { await first.close(); await second.close(); }
});

test('collaborative edits and deletions get durable receipts and immutable accepted versions', async ({ browser }) => {
  const first = await browser.newContext(); const second = await browser.newContext();
  const alex = await first.newPage(); const jordan = await second.newPage();
  try {
    await Promise.all([signIn(alex, 'alex'), signIn(jordan, 'jordan')]);
    await openWorkspaceView(alex, 'Documents');
    await alex.getByRole('button', { name: 'New document', exact: true }).click();
    const title = `Concurrent brief ${randomUUID().slice(0, 8)}`;
    await alex.getByLabel('Document title').fill(title);
    await alex.getByRole('button', { name: 'Create document', exact: true }).click();
    await expect(alex.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await alex.getByRole('button', { name: 'Live editing', exact: true }).click();
    const left = alex.getByRole('textbox', { name: 'Live document content' });
    await expect(left).toBeEditable();
    await left.fill('A shared campaign brief.');
    await expect(alex.getByText(/Durably saved/)).toBeVisible();
    await openWorkspaceView(jordan, 'Documents');
    await jordan.getByRole('button').filter({ has: jordan.getByRole('heading', { name: title, exact: true }) }).click();
    const right = jordan.getByRole('textbox', { name: 'Live document content' });
    await expect(right).toBeEditable();
    await expect(right).toHaveText('A shared campaign brief.');
    await right.click(); await right.press('Control+End'); await right.press('End');
    await jordan.keyboard.insertText(' Independently refined.');
    await expect(left).toHaveText('A shared campaign brief. Independently refined.');
    await expect(alex.getByText(/Durably saved/)).toBeVisible();
    // A deletion-only update must become durable too; a Yjs state vector alone is insufficient.
    await left.selectText();
    await alex.keyboard.press('Backspace');
    await alex.keyboard.insertText('The accepted brief.');
    await expect(right).toHaveText('The accepted brief.');
    await expect(alex.getByRole('button', { name: /^Accept v/ })).toBeEnabled();
    await alex.getByRole('button', { name: /^Accept v/ }).click();
    await expect(alex.getByText(/Accepted revision/, { exact: false }).first()).toBeVisible();
    await right.fill('A later draft does not change acceptance.');
    await expect(left).toHaveText('A later draft does not change acceptance.');
    await expect(jordan.getByText(/Durably saved/)).toBeVisible();
    await alex.getByRole('button', { name: 'Back to documents' }).click();
    await alex.getByRole('button').filter({ has: alex.getByRole('heading', { name: title, exact: true }) }).click();
    await expect(alex.getByRole('textbox', { name: 'Live document content' })).toHaveText('A later draft does not change acceptance.');
    const response = await alex.request.get('/api/engagements/eng-northstar');
    const state = await response.json() as { documents: Array<{ id: string; title: string; acceptedArtifactId: string }>; artifacts: Array<{ id: string; body: string }> };
    const document = state.documents.find((item) => item.title === title)!;
    expect(state.artifacts.find((artifact) => artifact.id === document.acceptedArtifactId)?.body).toContain('The accepted brief.');
    expect(state.artifacts.find((artifact) => artifact.id === document.acceptedArtifactId)?.body).not.toContain('later draft');
    await alex.screenshot({ path: 'artifacts/screenshots/shared-document.png', fullPage: true });
  } finally { await first.close(); await second.close(); }
});

test('a separate client cannot retrieve or mutate the other engagement', async ({ page }) => {
  await signIn(page, 'morgan');
  await openWorkspaceNavigation(page); await page.getByRole('button', { name: 'Switch project', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Projects', exact: true });
  await expect(picker).toContainText('Cedar');
  await expect(picker).not.toContainText('Northstar');
  await expect(picker.getByRole('link')).toHaveCount(1);
  await expect(picker.getByRole('link')).toHaveAttribute('href', /engagement=eng-cedar(?:&|$)/);
  await expect(picker.getByRole('combobox', { name: 'Client workspace', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const denied = await page.request.get('/api/engagements/eng-northstar');
  expect(denied.status()).toBe(403);
  expect(await denied.text()).not.toContain('Campaign');
});

test('installed workspace applies an attributed suggestion to both editors and retains the accepted source version', async ({ browser }) => {
  test.setTimeout(90_000);
  const first = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); const second = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const alex = await first.newPage(); const jordan = await second.newPage();
  const errors: string[] = [];
  for (const page of [alex, jordan]) { page.setDefaultTimeout(15_000); page.setDefaultNavigationTimeout(15_000); page.on('pageerror', (error) => errors.push(error.message)); }
  try {
    await Promise.all([signIn(alex, 'alex'), signIn(jordan, 'jordan')]);
    await openWorkspaceView(alex, 'Documents');
    await alex.getByRole('button', { name: 'New document', exact: true }).click();
    const title = `Installed suggestion ${randomUUID().slice(0, 8)}`;
    await alex.getByLabel('Document title').fill(title);
    await alex.getByRole('button', { name: 'Create document', exact: true }).click();
    await alex.getByRole('button', { name: 'Live editing', exact: true }).click();
    const left = alex.getByRole('textbox', { name: 'Live document content' });
    await expect(left).toHaveAttribute('aria-readonly', 'false');
    await expect(alex.getByText(/Durably saved · v\d+/)).toBeVisible();
    await left.fill('A practical delivery plan.');
    await expect(alex.getByRole('button', { name: /^Accept v/ })).toBeEnabled();
    const accepting = alex.waitForResponse((response) => /\/api\/documents\/[^/]+\/accept$/.test(response.url()) && response.request().method() === 'POST');
    await alex.getByRole('button', { name: /^Accept v/ }).click();
    const acceptedResponse = await accepting; expect(acceptedResponse.ok()).toBe(true);
    const accepted = await acceptedResponse.json() as { artifact: { id: string; body: string; digest: string } };
    await openWorkspaceView(jordan, 'Documents');
    await jordan.getByRole('button').filter({ has: jordan.getByRole('heading', { name: title, exact: true }) }).click();
    const right = jordan.getByRole('textbox', { name: 'Live document content' });
    await expect(right).toHaveText('A practical delivery plan.');
    await expect(right).toHaveAttribute('aria-readonly', 'false');
    await expect(jordan.getByText(/Durably saved · v\d+/)).toBeVisible();
    await left.evaluate((element) => {
      element.focus();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const start = node.textContent?.indexOf('practical') ?? -1;
        if (start < 0) continue;
        const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + 'practical'.length);
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange')); return;
      }
      throw new Error('The saved proposal text is missing.');
    });
    await alex.getByRole('button', { name: 'Suggest edit', exact: true }).click();
    const createDialog = alex.getByRole('dialog');
    await createDialog.getByRole('textbox', { name: 'Replacement text', exact: true }).fill('reviewed');
    await createDialog.getByRole('textbox', { name: 'Suggestion reason', exact: true }).fill('Synthetic installed verification: clarify the wording without changing the accepted source.');
    const creating = alex.waitForResponse((response) => /\/api\/documents\/[^/]+\/proposals$/.test(response.url()) && response.request().method() === 'POST');
    await createDialog.getByRole('button', { name: 'Record suggestion', exact: true }).click();
    const createdResponse = await creating; expect(createdResponse.ok()).toBe(true);
    const { proposal } = await createdResponse.json() as { proposal: { id: string; documentId: string; author: { id: string; kind: string } } };
    expect(proposal.author).toEqual({ id: 'human-alex', kind: 'human' });
    await expect(createDialog).toHaveCount(0);
    await expect(right).toHaveText('A practical delivery plan.');
    await right.focus(); await jordan.keyboard.press('Control+End'); await jordan.keyboard.insertText(' Independently checked.');
    await expect(left).toHaveText('A practical delivery plan. Independently checked.');
    const card = jordan.getByTestId(`proposal-${proposal.id}`);
    await card.getByRole('button', { name: 'Apply to draft', exact: true }).click();
    const decideDialog = jordan.getByRole('dialog');
    await decideDialog.getByRole('textbox', { name: 'Suggestion decision reason', exact: true }).fill('Apply the exact suggestion and preserve my separate addition.');
    await decideDialog.getByRole('checkbox').check();
    await decideDialog.getByRole('button', { name: 'Confirm apply to draft', exact: true }).click();
    await expect(decideDialog).toHaveCount(0);
    for (const page of [alex, jordan]) {
      await expect(page.getByRole('textbox', { name: 'Live document content' })).toHaveText('A reviewed delivery plan. Independently checked.');
      await expect(page.getByText(/Durably saved · v\d+/)).toBeVisible();
    }
    const detailResponse = await alex.request.get(`/api/document-proposals/${proposal.id}`); expect(detailResponse.ok()).toBe(true);
    const detail = await detailResponse.json() as { application: { author: unknown; appliedBy: unknown; durable: boolean }; decision: { outcome: string } };
    expect(detail.decision.outcome).toBe('applied'); expect(detail.application.author).toEqual(proposal.author);
    expect(detail.application.appliedBy).toEqual({ id: 'human-jordan', kind: 'human' }); expect(detail.application.durable).toBe(true);
    const retainedResponse = await alex.request.get(`/api/artifacts/${accepted.artifact.id}`); expect(retainedResponse.ok()).toBe(true);
    const retained = await retainedResponse.json() as typeof accepted;
    expect(retained.artifact.body).toBe(accepted.artifact.body); expect(retained.artifact.digest).toBe(accepted.artifact.digest);
    // New-document creation selects it locally. Opening its library card sets
    // the authorized document hash, so reload can actually reopen this draft.
    await alex.getByRole('button', { name: 'Back to documents', exact: true }).click();
    await alex.getByRole('button').filter({ has: alex.getByRole('heading', { name: title, exact: true }) }).click();
    await expect(alex).toHaveURL(new RegExp(`#document=${proposal.documentId}$`));
    await alex.reload();
    await expect(alex.getByRole('textbox', { name: 'Live document content' })).toHaveText('A reviewed delivery plan. Independently checked.');
    await alex.locator('.suggestion-history > summary').filter({ hasText: 'Applied' }).click();
    await expect(alex.getByTestId(`proposal-${proposal.id}`)).toContainText('Applied by Jordan');
    await alex.getByTestId(`proposal-${proposal.id}`).locator('.suggestion-decision').scrollIntoViewIfNeeded();
    await alex.screenshot({ path: 'artifacts/screenshots/document-proposal-installed.png', fullPage: true });
    expect(errors).toEqual([]);
  } finally { await first.close(); await second.close(); }
});

test('manual drafts survive keyboard sidebar navigation and the workspace works on mobile', async ({ page }) => {
  await signIn(page, 'alex');
  await openWorkspaceView(page, 'Documents');
  await page.getByRole('button', { name: 'New document', exact: true }).click();
  await page.getByLabel('Document title').fill(`Draft retention ${randomUUID().slice(0, 8)}`);
  await page.getByRole('button', { name: 'Create document', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Document content', exact: true });
  await editor.fill('This unsaved draft must survive a tab switch.');
  await workspaceLink(page, 'Documents').focus();
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab');
  await expect(workspaceLink(page, 'Overview')).toBeFocused(); await page.keyboard.press('Enter');
  await expect(workspaceLink(page, 'Overview')).toHaveAttribute('aria-current', 'page');
  await openWorkspaceView(page, 'Documents');
  await expect(editor).toHaveText('This unsaved draft must survive a tab switch.');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('button', { name: 'Save draft' })).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: 'artifacts/screenshots/mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Workspace access token' })).toBeVisible();
});
