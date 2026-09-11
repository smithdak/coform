import { expect, type Page } from '@playwright/test';

/** Capture the resting workspace, after drawer navigation and focus scrolling settle. */
export async function prepareSessionCapture(page: Page) {
  if ((page.viewportSize()?.width ?? 1440) <= 760) {
    await expect.poll(() => page.locator('.navigation-columns').evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
  }
  await page.locator('#workspace-view, .session-landing, .session-body, .session-transcript').evaluateAll(elements => {
    for (const element of elements) { element.scrollTop = 0; element.scrollLeft = 0; }
    if (document.scrollingElement) { document.scrollingElement.scrollTop = 0; document.scrollingElement.scrollLeft = 0; }
  });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect.poll(() => page.locator('#workspace-view, .session-landing, .session-body, .session-transcript').evaluateAll(elements => elements.every(element => element.scrollTop === 0))).toBe(true);
}
