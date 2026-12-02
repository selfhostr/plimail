import { defineConfig } from 'vitest/config';

// The engine against one IMAP server at a time, named by PLIMAIL_COMPAT_* (COMPAT.md). Not part of `test`
// nor `test:lab`: the servers come from lab/compat/compose.yml, run by hand or by the weekly workflow.
export default defineConfig({
  test: {
    include: ['test/compat/**/*.compat.test.ts'],
    globalSetup: ['test/labSetup.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
