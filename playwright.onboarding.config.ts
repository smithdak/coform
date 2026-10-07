import { defineConfig } from '@playwright/test';

const port = Number(process.env['COFORM_ONBOARDING_FIXTURE_PORT'] ?? 3112);
const baseURL = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: './e2e', testMatch: ['onboarding.spec.ts', 'shared-participation.spec.ts', 'design-prototype.spec.ts', 'sources.spec.ts', 'client-review.spec.ts', 'disciplines.spec.ts'], fullyParallel: false, workers: 1,
  timeout: 90_000, expect: { timeout: 15_000 },
  outputDir: 'test-results/onboarding',
  reporter: [['list'], ['json', { outputFile: 'artifacts/onboarding-browser-report.json' }]],
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure', launchOptions: process.env['COFORM_CHROMIUM_PATH'] ? { executablePath: process.env['COFORM_CHROMIUM_PATH'] } : {} },
  webServer: { command: 'node --import tsx scripts/onboarding-fixture.ts', env: { COFORM_ONBOARDING_WITH_PARTICIPATION: 'true' }, url: `${baseURL}/api/health`, timeout: 60_000, reuseExistingServer: false, gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 } },
});
