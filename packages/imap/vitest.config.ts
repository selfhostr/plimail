import { defineConfig } from 'vitest/config';

// `test/*.lab.test.ts` need the lab (pnpm lab:up) and run through `pnpm test:lab`, never in the default run.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    include: ['src/**/*.test.ts'],
  },
});
