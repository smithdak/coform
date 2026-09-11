import { openWorkspaceNavigation, openWorkspaceView, workspaceLink, type WorkspaceDestination } from './workspace-navigation';
import { test, expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

const access = JSON.parse(await readFile(process.env['COFORM_TEST_ACCESS_FILE'] ?? new URL('../data/local-access.json', import.meta.url), 'utf8')) as { tokens: { alex: string } };
async function signIn(page: Page) {
  await page.goto('/?engagement=eng-northstar&view=overview');
  await page.getByLabel('Workspace access token').fill(access.tokens.alex);
  await page.getByRole('button', { name: 'Enter workspace' }).click();
  await openWorkspaceView(page, 'Conversation');
}

for (const viewport of [{ width: 1440, height: 1000, label: 'desktop' }, { width: 390, height: 844, label: 'mobile' }, { width: 720, height: 500, label: 'zoom-reflow' }]) {
  test(`implemented workspace views fit the ${viewport.label} viewport and keep their primary controls reachable`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await signIn(page);
    for (const view of ['Conversation', 'Board', 'Documents', 'Overview', 'Inbox', 'Work', 'Code', 'Releases'] satisfies WorkspaceDestination[]) {
      await openWorkspaceView(page, view);
      await expect(workspaceLink(page, view)).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('.work-surface .loading-state')).toHaveCount(0);
      await expect(page.locator('.work-surface')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${view}: page overflow`).toBe(true);
      expect(await page.locator('.work-surface').evaluate((element) => element.scrollWidth <= element.clientWidth + 1), `${view}: work surface overflow`).toBe(true);
      if (view === 'Conversation') await expect(page.locator('.composer textarea').first()).toBeInViewport();
      if (view === 'Documents') await expect(page.getByRole('searchbox', { name: 'Search documents' })).toBeVisible();
      if (view === 'Board' && viewport.label !== 'desktop') await expect(page.locator('.work-list')).toBeVisible();
      if (view === 'Inbox') {
        await expect(page.getByRole('button', { name: 'Refresh Inbox', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: /^All\s*\d+$/ })).toBeVisible();
      }
      if (view === 'Work') {
        await expect(page.getByRole('heading', { name: 'What do you want to work on?', exact: true })).toBeVisible();
        await expect(page.getByRole('textbox', { name: 'Opening prompt', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'New session', exact: true })).toBeVisible();
      }
      await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-full-${view.toLowerCase()}-${viewport.label}.png` });
    }
    await openWorkspaceView(page, 'Tasks');
    await page.getByRole('button', { name: 'New task', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('mobile client navigation and Inbox actions are reachable touch targets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page);
  await expect(page.locator('.client-attention-shortcut')).toHaveAccessibleName(/^Needs your attention: \d+ items$/);
  await openWorkspaceNavigation(page);
  const targets = [
    page.getByRole('navigation', { name: 'My work', exact: true }).getByRole('link', { name: 'My work home', exact: true }),
    page.getByRole('navigation', { name: 'Workspace pages', exact: true }).getByRole('link', { name: 'Tasks', exact: true }),
    page.getByRole('navigation', { name: 'Channels', exact: true }).getByRole('link', { name: 'general', exact: true }),
  ];
  for (const target of targets) {
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeInViewport();
    const bounds = await target.boundingBox();
    expect(bounds?.width, `${await target.innerText()}: touch target width`).toBeGreaterThanOrEqual(44);
    expect(bounds?.height, `${await target.innerText()}: touch target height`).toBeGreaterThanOrEqual(44);
  }
  await openWorkspaceView(page, 'Inbox');
  const refresh = page.getByRole('button', { name: 'Refresh Inbox', exact: true });
  await expect(refresh).toBeInViewport();
  const bounds = await refresh.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(44);
  expect(bounds?.height).toBeGreaterThanOrEqual(44);
  await refresh.focus();
  await page.keyboard.press('Enter');
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole('button', { name: /^All\s*\d+$/ })).toBeVisible();
});

for (const viewport of [{ width: 390, height: 844 }, { width: 720, height: 500 }]) {
  test(`Work session discovery and creation fit ${viewport.width}px with readable inputs`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signIn(page);
    await openWorkspaceView(page, 'Work');
    // Complete history is addressable even before the sidebar overflows its preview.
    await page.goto('/?engagement=eng-northstar&view=work&channel=#sessions=all');
    const heading = page.getByRole('heading', { name: 'All sessions', exact: true });
    await expect(heading).toBeFocused();
    const search = page.getByRole('searchbox', { name: 'Search sessions', exact: true });
    await search.focus();
    await expect(search).toBeInViewport();
    expect(await search.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    await search.fill('No matching session for this reflow check');
    await expect(page.getByRole('region', { name: 'Session history', exact: true })).toContainText('No sessions match this search.');
    await page.keyboard.press('Tab');
    const clear = page.getByRole('button', { name: 'Clear search', exact: true });
    await expect(clear).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    const create = page.getByRole('button', { name: 'New session', exact: true });
    await create.scrollIntoViewIfNeeded();
    const bounds = await create.boundingBox();
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
    await create.focus(); await page.keyboard.press('Enter');
    const prompt = page.getByRole('textbox', { name: 'Opening prompt', exact: true });
    await expect(prompt).toBeFocused();
    await expect(heading).toHaveCount(0);
    const options = page.locator('.session-new-options > summary');
    await options.focus(); await page.keyboard.press('Enter');
    const title = page.getByRole('textbox', { name: 'Session title', exact: true });
    await expect(title).toBeVisible();
    for (const field of [prompt, title, page.getByRole('combobox', { name: 'Project', exact: true }), page.getByRole('combobox', { name: 'Coding agent', exact: true }), page.getByRole('combobox', { name: 'Branch', exact: true })]) {
      await field.scrollIntoViewIfNeeded();
      await expect(field).toBeInViewport();
      expect(await field.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator('.session-main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `artifacts/screenshots/ux-journey-polish-session-inputs-${viewport.width}.png` });
    await openWorkspaceView(page, 'Work');
    await expect(page.getByRole('heading', { name: 'What do you want to work on?', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('rendered common text, placeholder, avatar, and primary-action colors meet text contrast', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page);
  await expect(page.locator('.message-text').first()).toBeAttached();
  const samples = await page.evaluate(() => {
    type Color = [number, number, number, number];
    const color = (value: string): Color => {
      const parts = value.match(/[\d.]+/g)?.map(Number) ?? [];
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const blend = (front: Color, back: Color): Color => [front[0] * front[3] + back[0] * (1 - front[3]), front[1] * front[3] + back[1] * (1 - front[3]), front[2] * front[3] + back[2] * (1 - front[3]), 1];
    const background = (element: Element | null): Color => {
      if (!element) return [255, 255, 255, 1];
      const own = color(getComputedStyle(element).backgroundColor);
      return own[3] === 1 ? own : blend(own, background(element.parentElement));
    };
    const luminance = (value: Color) => value.slice(0, 3).map((n) => n / 255).map((n) => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, index) => sum + n * [0.2126, 0.7152, 0.0722][index]!, 0);
    return [
      { name: 'conversation body', selector: '.message-text' },
      { name: 'message time', selector: '.message-meta time' },
      { name: 'sidebar avatar', selector: '.user-card .avatar' },
      { name: 'current actor avatar', selector: '.topbar .avatar:not(.avatar-agent)' },
      { name: 'composer placeholder', selector: '.composer textarea', pseudo: '::placeholder' },
      { name: 'selected channel', selector: '.channel-selected' },
      { name: 'primary action', selector: '.workspace-section-bar .button.primary' },
      { name: 'live connection text', selector: '.topbar .connection' },
    ].map((sample) => {
      const element = document.querySelector(sample.selector);
      if (!element) return { name: sample.name, missing: true, ratio: 0 };
      const style = getComputedStyle(element, sample.pseudo);
      const back = background(element);
      const front = blend(color(style.color), back);
      const a = luminance(front); const b = luminance(back);
      return { name: sample.name, foreground: style.color, background: back, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
    });
  });
  await writeFile('artifacts/ux-journey-polish-rendered-contrast.json', JSON.stringify({ scope: 'Eight rendered samples at 1440x1000; not a whole-product accessibility audit.', samples }, null, 2));
  for (const sample of samples) expect(sample.ratio, sample.name).toBeGreaterThanOrEqual(4.5);
});
