import { defineConfig } from 'vitest/config';

// `test/*.lab.test.ts` need a Radicale (the lab's, or PLIMAIL_TEST_CALDAV_URL) and run through
// `test:lab`, never in the default run.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
