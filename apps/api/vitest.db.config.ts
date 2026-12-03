import { defineConfig } from 'vitest/config';

// Tests against the lab Postgres (`pnpm lab:up`), run at the validation gates; the Lab workflow runs it in CI.
// The server defaults to the lab's (port 5433); each test file creates and drops its own database there.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    env: {
      // The lab mail servers listen on 127.0.0.1 (privateTargets.ts, never in production).
      PLIMAIL_LAB_LOOPBACK_MAIL_HOSTS: '1',
      PLIMAIL_TEST_DATABASE_URL:
        process.env.PLIMAIL_TEST_DATABASE_URL ?? 'postgres://plimail:plimail@localhost:5433/plimail',
    },
  },
});
