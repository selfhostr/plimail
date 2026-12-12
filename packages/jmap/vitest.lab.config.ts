import { defineConfig } from 'vitest/config';

// Against Stalwart's JMAP of lab/compat/compose.yml, named by PLIMAIL_LAB_JMAP_URL (skipped without it).
export default defineConfig({
  test: {
    include: ['test/**/*.lab.test.ts'],
    testTimeout: 30_000,
    fileParallelism: false,
  },
});
