import { defineConfig } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

const port = Number(process.env['COFORM_PROXY_FIXTURE_PORT'] ?? 3143);
const baseURL = `https://127.0.0.1:${port}`;
const sources = ['playwright.proxy.config.ts', 'scripts/private-proxy-fixture.ts', 'scripts/onboarding-fixture.ts', 'e2e/private-proxy.spec.ts', 'deploy/nginx.private-team.conf', 'apps/api/src/app.ts', 'apps/api/src/auth.ts', 'apps/api/src/document-state.ts', 'apps/realtime/src/application.ts', 'apps/web/dist/index.html', ...readdirSync('apps/web/dist/assets', { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => `apps/web/dist/assets/${entry.name}`).sort()];
const sourceHashes = Object.fromEntries(sources.map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]));
export default defineConfig({
  metadata: { database: 'postgres', identity: 'signed-synthetic-oidc', provider: 'none', transport: 'nginx-https-self-signed-loopback', node: process.version, nginxImage: 'nginx@sha256:0985e772fb9f729e6fa0980da05fca5d9c468e870eed43071545afa9d2e27d94', sourceHashes },
  testDir: './e2e', testMatch: ['private-proxy.spec.ts'], fullyParallel: false, workers: 1,
  timeout: 90_000, expect: { timeout: 15_000 }, outputDir: 'test-results/private-proxy',
  reporter: [['list'], ['json', { outputFile: 'artifacts/private-proxy-browser-report.json' }]],
  use: { baseURL, ignoreHTTPSErrors: true, trace: 'retain-on-failure', screenshot: 'only-on-failure', launchOptions: process.env['COFORM_CHROMIUM_PATH'] ? { executablePath: process.env['COFORM_CHROMIUM_PATH'] } : {} },
  webServer: { command: 'node --import tsx scripts/private-proxy-fixture.ts', url: `${baseURL}/api/health`, ignoreHTTPSErrors: true, timeout: 60_000, reuseExistingServer: false, gracefulShutdown: { signal: 'SIGTERM', timeout: 60_000 } },
});
