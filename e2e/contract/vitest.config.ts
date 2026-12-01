import { defineConfig } from 'vitest/config';

// `pnpm test`: unit tests of the harness only. The contract run itself needs a live backend and
// the mail lab, see vitest.contract.config.ts.
export default defineConfig({
  test: { include: ['src/**/*.test.ts'] },
});
