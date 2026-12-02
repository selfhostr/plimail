import { defineConfig, devices } from '@playwright/test';

// The app against the real backend (e2e/*.lab.ts), by hand on the build VM, never in CI:
//   pnpm --filter @plimail/web build
//   DATABASE_URL=<an empty database> SESSION_SECRET=... ENCRYPTION_KEY=... PORT=13400 \
//     APP_URL=http://localhost:13400 TRUST_PROXY_HOPS=0 PLIMAIL_STATIC_DIR=../web/dist \
//     pnpm --filter @plimail/api start
//   PLIMAIL_E2E_BASE_URL=http://localhost:13400 pnpm --filter @plimail/web e2e:lab
// The test registers the first user (`E2E_USERNAME`, default `e2e`, as e2e/har): the database must be empty.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.lab.ts',
  outputDir: 'test-results/lab',
  reporter: 'list',
  use: {
    baseURL: process.env.PLIMAIL_E2E_BASE_URL ?? 'http://localhost:13400',
    locale: 'fr-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
    },
  ],
});
