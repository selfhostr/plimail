import { defineConfig } from 'vitest/config';

// `pnpm --filter @plimail/e2e-contract test:diff`: the contract cases sent to the old backend
// (CONTRACT_BASE_URL) and to the new one (CONTRACT_NEW_BASE_URL), answers compared. See e2e/README.md.
export default defineConfig({
  test: {
    include: ['test/**/*.diff.ts'],
    testTimeout: 120_000,
    hookTimeout: 300_000,
    fileParallelism: false,
    env: { CONTRACT_BASE_URL: process.env.CONTRACT_BASE_URL || process.env.BASE_URL || '' },
  },
});
