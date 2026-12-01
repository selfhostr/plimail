import { defineConfig } from 'vitest/config';

// Needs PLIMAIL_TEST_DATABASE_URL; run at the validation gates, never in CI.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], testTimeout: 30_000, fileParallelism: false },
});
