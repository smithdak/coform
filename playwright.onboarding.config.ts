import { defineConfig } from '@playwright/test';

const port = Number(process.env['COFORM_ONBOARDING_FIXTURE_PORT'] ?? 3112);
const baseURL = `http://127.0.0.1:${port}`;
const databaseProfile = process.env['COFORM_ONBOARDING_TEST_DATABASE_URL'] ? 'postgres' : 'pglite';
export default defineConfig({
  metadata: { database: databaseProfile, identity: 'signed-synthetic-oidc', provider: 'synthetic' },
  testDir: './e2e', testMatch: ['onboarding.spec.ts', 'shared-participation.spec.ts', 'design-prototype.spec.ts', 'sources.spec.ts', 'client-review.spec.ts', 'disciplines.spec.ts', 'discipline-citations.spec.ts', 'reporting.spec.ts', 'delegation.spec.ts', 'project-history.spec.ts', 'engagement-export.spec.ts', 'provider-receipts.spec.ts', 'invitation-recovery.spec.ts', 'channel-access.spec.ts', 'subscription-settings.spec.ts', 'plugins.spec.ts', 'review-policy.spec.ts'], fullyParallel: false, workers: 1,
  timeout: 90_000, expect: { timeout: 15_000 },
  outputDir: databaseProfile === 'postgres' ? 'test-results/onboarding-postgres' : 'test-results/onboarding',
  reporter: [['list'], ['json', { outputFile: databaseProfile === 'postgres' ? 'artifacts/onboarding-postgres-browser-report.json' : 'artifacts/onboarding-browser-report.json' }]],
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure', launchOptions: process.env['COFORM_CHROMIUM_PATH'] ? { executablePath: process.env['COFORM_CHROMIUM_PATH'] } : {} },
  webServer: { command: 'node --import tsx scripts/onboarding-fixture.ts', env: { COFORM_ONBOARDING_WITH_PARTICIPATION: 'true' }, url: `${baseURL}/api/health`, timeout: 60_000, reuseExistingServer: false, gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 } },
});
