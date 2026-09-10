import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env['COFORM_TEST_URL'] ?? 'http://localhost:5173',
    trace: 'retain-on-failure', screenshot: 'only-on-failure',
    launchOptions: process.env['COFORM_CHROMIUM_PATH'] ? { executablePath: process.env['COFORM_CHROMIUM_PATH'] } : {},
  },
  reporter: [['list'], ['html', { open: 'never' }]],
});
