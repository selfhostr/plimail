import { defineConfig } from 'vitest/config';

// Unit tests only. The tests in test/ need the lab Postgres: `pnpm --filter @plimail/api test:db`.
// 20 s: a few auth tests run a dozen bcrypt comparisons at cost 12, slow on a shared CI runner.
// 60 s for hooks: most suites boot a PGlite (WASM Postgres) and load the schema in beforeAll, which takes
// seconds when `turbo run test` runs every package at once on a busy machine (the 10 s default failed there).
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 60_000,
    // The fake mail servers of the tests listen on 127.0.0.1 (privateTargets.ts, never in production).
    env: { PLIMAIL_LAB_LOOPBACK_MAIL_HOSTS: '1' },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/testing/**', 'src/**/fixtures/**'],
      reporter: ['text-summary', 'json-summary', 'html'],
    },
  },
});
