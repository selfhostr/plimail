import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 4173);
// The PWA specs run against the production build: the mock build's MSW worker would take the service worker's scope.
const prodPort = port + 1;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results',
  forbidOnly: !!process.env.CI,
  // The first load of a page takes more than the default 5 s on a small machine that runs two of them.
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    locale: 'fr-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  },
  projects: [
    {
      name: 'chromium',
      // demo-smoke.spec.ts reads a running demo (playwright.demo.config.ts), not the mock build.
      testIgnore: [
        'pwa.spec.ts',
        'offline-shell.spec.ts',
        'texts.spec.ts',
        'sign-out-files.spec.ts',
        'insecure.spec.ts',
        'demo-smoke.spec.ts',
      ],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
    {
      name: 'pwa',
      testMatch: ['pwa.spec.ts', 'offline-shell.spec.ts', 'texts.spec.ts', 'sign-out-files.spec.ts'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        baseURL: `http://localhost:${prodPort}`,
      },
    },
    {
      // The same build by its name on a local network, without https: `localhost` is the one http address a browser
      // trusts, and hides nothing there.
      name: 'insecure',
      testMatch: 'insecure.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        baseURL: `http://plimail.test:${prodPort}`,
        launchOptions: { args: ['--host-resolver-rules=MAP plimail.test localhost'] },
      },
    },
  ],
  // The app against the MSW fixtures: no backend needed, same data as the mockup.
  webServer: [
    {
      command: `pnpm build:mock && pnpm preview --mode mock --port ${port}`,
      url: `http://localhost:${port}`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      command: `pnpm build --outDir dist-prod && pnpm preview --outDir dist-prod --port ${prodPort}`,
      url: `http://localhost:${prodPort}`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
  ],
});
