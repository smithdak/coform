/** Trusted standalone verifier mounted outside the candidate. All browser code stays in the offline container. */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { ProtectedBrowserProfile, BrowserStep } from './browser-profile.js';
import type { BuiltFile } from './contracts.js';
import type { Page } from 'playwright-core';
import type { AxeResults } from 'axe-core';

const timeoutMs = Number(process.env['COFORM_BROWSER_TIMEOUT_MS']);
if (process.getuid?.() !== 1000 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) process.exit(125);
const deadline = setTimeout(() => { process.stderr.write('Independent browser verification deadline exceeded\n'); process.exit(124); }, timeoutMs);
process.on('SIGTERM', () => process.exit(143));
const input = JSON.parse(await readFile('/coform/input.json', 'utf8')) as { profile: ProtectedBrowserProfile; artifactDigest: string; files: BuiltFile[] };
const playwrightPath = '/coform/playwright/index.mjs';
const { chromium } = await import(playwrightPath) as typeof import('playwright-core');
const packageVersion = JSON.parse(await readFile('/coform/playwright/package.json', 'utf8')) as { version: string };
const axeVersion = JSON.parse(await readFile('/coform/axe/package.json', 'utf8')) as { version: string };
if (packageVersion.version !== input.profile.playwrightVersion || axeVersion.version !== input.profile.axeVersion) throw new Error('The protected verifier dependency versions differ from their profile');
const axeSource = await readFile('/coform/axe/axe.min.js', 'utf8');
const files = new Map(input.files.map(file => [`/${file.path}`, file.body]));
const mime: Record<string, string> = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', txt: 'text/plain; charset=utf-8' };
const server = createServer((request, response) => {
  const path = request.url === '/' ? '/index.html' : request.url;
  const body = files.get(path ?? '');
  // Match the delivery preview policy: this profile supports local static assets and browser state, with no application network API.
  response.writeHead(body === undefined ? 404 : 200, { 'Content-Type': mime[path?.split('.').at(-1) ?? ''] ?? 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; worker-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin allow-forms" });
  response.end(body ?? 'Not found');
});
await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
// Never fall back to --no-sandbox or host-level capabilities when the host cannot support user namespaces.
const browser = await chromium.launch({ headless: true, chromiumSandbox: true, args: ['--disable-dev-shm-usage'], timeout: Math.min(timeoutMs, 15_000) });
const log: string[] = [];
const problems: string[] = [];
const target = (page: Page, step: Extract<BrowserStep, { target: unknown }>) => page.getByRole(step.target.role, { name: step.target.name, exact: true });
async function check(condition: () => Promise<boolean>, message: string) {
  const until = Date.now() + 2000;
  do { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 25)); } while (Date.now() < until);
  throw new Error(message);
}
try {
  for (const scenario of input.profile.scenarios) {
    const context = await browser.newContext({ viewport: scenario.viewport, acceptDownloads: false, serviceWorkers: 'block' });
    await context.route('**/*', async route => {
      if (new URL(route.request().url()).origin !== origin) { problems.push('Candidate requested a network destination outside its artifact'); await route.abort('blockedbyclient'); }
      else await route.continue();
    });
    await context.routeWebSocket('**/*', route => { problems.push('Candidate attempted a WebSocket connection'); route.close(); });
    const page = await context.newPage(); page.setDefaultTimeout(2000); page.setDefaultNavigationTimeout(5000);
    page.on('pageerror', error => problems.push(`Browser runtime error: ${error.message.slice(0, 400)}`));
    page.on('console', message => { if (message.type() === 'error') problems.push(`Browser console error: ${message.text().slice(0, 400)}`); });
    page.on('download', download => { problems.push('Candidate attempted a download'); void download.cancel(); });
    page.on('popup', popup => { problems.push('Candidate opened an unexpected window'); void popup.close(); });
    try {
      for (const [index, step] of scenario.steps.entries()) {
        if (step.action === 'navigate') { const response = await page.goto(`${origin}${step.path}`, { waitUntil: 'networkidle' }); if (response?.status() !== 200) throw new Error(`Artifact navigation failed: ${step.path}`); }
        else if (step.action === 'reload') await page.reload({ waitUntil: 'networkidle' });
        else if (step.action === 'fill') await target(page, step).fill(step.value);
        else if (step.action === 'click') await target(page, step).click();
        else if (step.action === 'press') await target(page, step).press(step.key === 'Space' ? ' ' : step.key);
        else if (step.action === 'select') await target(page, step).selectOption(step.value);
        else if (step.action === 'assert-text') await check(async () => (await target(page, step).innerText()).trim() === step.text, `Expected text not observed at ${step.target.name}`);
        else if (step.action === 'assert-count') await check(async () => await target(page, step).count() === step.count, `Expected element count not observed at ${step.target.name}`);
        else if (step.action === 'assert-visible') await check(() => target(page, step).isVisible(), `Expected visible element not observed at ${step.target.name}`);
        else if (step.action === 'assert-focused') await check(() => target(page, step).evaluate(node => node === document.activeElement), `Keyboard focus did not reach ${step.target.name}`);
        else if (step.action === 'assert-checked') await check(async () => await target(page, step).isChecked() === step.checked, `Expected checked state not observed at ${step.target.name}`);
        else if (step.action === 'assert-no-overflow') {
          if (!await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1)) throw new Error('The application overflows its declared viewport');
        } else if (step.action === 'assert-accessibility') {
          await page.evaluate(source => { (0, eval)(source); }, axeSource);
          const results = await page.evaluate(async () => await (globalThis as unknown as { axe: { run: (node: Document, options: unknown) => Promise<AxeResults> } }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } }));
          if (results.violations.length) throw new Error(`Automated accessibility violations: ${results.violations.map(rule => rule.id).join(', ')}`);
          log.push(`${scenario.requirementVersion}: axe ${results.testEngine.version}; ${results.passes.length} rules passed; ${results.incomplete.length} incomplete rules require human review`);
        }
        if (problems.length) throw new Error(problems[0]);
        log.push(`${scenario.requirementVersion}: step ${index + 1} ${step.action} passed`);
      }
    } catch (error) {
      // A blocked navigation can also time out an action. Retain the observed boundary violation as the primary failure.
      if (problems.length) throw new Error(problems[0]);
      throw error;
    } finally { await context.close(); }
  }
  if (problems.length) throw new Error(problems[0]);
  const text = log.join('\n');
  const checks = [...input.profile.scenarios.map(scenario => scenario.requirementVersion), 'contained-browser-requests@1', 'browser-runtime-errors@1'];
  process.stdout.write(JSON.stringify({ format: 'coform-browser-verification@1', artifactDigest: input.artifactDigest, checks, log: text, logDigest: createHash('sha256').update(text).digest('hex') }));
} finally {
  await browser.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); clearTimeout(deadline);
}
