import { defineConfig } from 'vitest/config';

// Tests against the lab Postgres (`pnpm lab:up`), run at the validation gates; the Lab workflow runs it in CI.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 60_000, fileParallelism: false },
});
