import { defineConfig } from 'vitest/config';

// A separate project on purpose: the root `pnpm test` (turbo) never runs it because this package has no `test` script.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
