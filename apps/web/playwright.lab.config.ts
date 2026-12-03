import { defineConfig, devices } from '@playwright/test';

// The compose journey against a real `apps/api` and the lab's Mailpit (e2e/compose.lab.ts). The app is
// served by `vite preview`, which proxies `/api` to PLIMAIL_API_URL; both are started by the caller.
const baseURL = process.env.PLIMAIL_WEB_LAB_URL;
if (!baseURL) throw new Error('PLIMAIL_WEB_LAB_URL is required (the app served against apps/api)');

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.lab.ts',
  outputDir: 'test-results',
  reporter: 'list',
  use: {
    baseURL,
    locale: 'fr-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
});
