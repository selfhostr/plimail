import { defineConfig } from 'vitest/config';

// Needs the lab (`pnpm lab:up`). Never run by CI.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false },
});
