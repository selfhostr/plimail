import { defineConfig } from 'vitest/config';

// The questions of test/eval/ put to a real AI provider: `pnpm eval:assistant`, with a key, never in CI.
export default defineConfig({
  test: {
    include: ['test/eval/*.eval.ts'],
    testTimeout: 180_000,
    hookTimeout: 60_000,
    maxWorkers: 1,
  },
});
