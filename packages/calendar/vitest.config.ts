import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Several tests read very large calendars, or walk a series from its start to compare with: seconds on a small
    // machine (CI). What they hold is counted, not timed.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/testing/**', 'src/**/fixtures/**'],
      reporter: ['text-summary', 'json-summary', 'html'],
    },
  },
});
