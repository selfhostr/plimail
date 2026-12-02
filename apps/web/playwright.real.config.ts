import { defineConfig, devices } from '@playwright/test';

// The web app against the real chain: the build served by apps/api, a database of its own in the lab
// Postgres, Dovecot and Mailpit of the lab (`e2e-real/stack.ts` starts the API, not a webServer, so that
// a test can restart it). One worker: the tests share one API process.
export default defineConfig({
  testDir: 'e2e-real',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results-real/output',
  forbidOnly: !!process.env.CI,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-real' }]]
    : 'list',
  use: {
    baseURL: `http://localhost:${process.env.WEB_E2E_PORT ?? 4180}`,
    locale: 'fr-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
  ],
});
