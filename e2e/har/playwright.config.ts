import { defineConfig, devices } from '@playwright/test';

// One project, Chromium only. The journey needs the lab and a Plimail backend: it is run by hand
// (`pnpm --filter @plimail/e2e-har record`), never by CI.
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  reporter: [['list']],
  outputDir: 'test-results',
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1400, height: 900 },
        locale: 'en-US',
        timezoneId: 'UTC',
      },
    },
  ],
});
