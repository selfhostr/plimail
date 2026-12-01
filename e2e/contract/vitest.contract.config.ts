import { defineConfig } from 'vitest/config';

// `pnpm test:contract`: every route of @plimail/contract against a live backend (BASE_URL).
// One file, run in order: reads first, then writes, then destructive calls.
export default defineConfig({
  test: {
    include: ['test/**/*.contract.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    // Vite overwrites BASE_URL inside the test process (its own base path): pass ours on under another name.
    env: { CONTRACT_BASE_URL: process.env.CONTRACT_BASE_URL || process.env.BASE_URL || '' },
  },
});
