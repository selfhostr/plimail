import { defineConfig, devices } from '@playwright/test';

// The smoke test of a running demo (`scripts/demo-smoke.sh`): no web server of its own, no CI. DEMO_URL is the
// instance, DEMO_USER and DEMO_PASSWORD its account; the test only reads.
export default defineConfig({
  testDir: 'e2e',
  testMatch: 'demo-smoke.spec.ts',
  outputDir: 'test-results-demo',
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  use: {
    baseURL: process.env.DEMO_URL ?? 'http://localhost:8080',
    locale: 'fr-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: 'dark',
    actionTimeout: 15_000,
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
  ],
});
