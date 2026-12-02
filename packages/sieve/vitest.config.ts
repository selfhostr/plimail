import { defineConfig } from 'vitest/config';

// `test/*.lab.test.ts` need the lab's ManageSieve (pnpm lab:up) and run through `pnpm test:lab`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
