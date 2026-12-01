import { defineConfig } from 'vitest/config';

// Needs the lab (`pnpm lab:up`). Run by the Lab workflow.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false },
});
