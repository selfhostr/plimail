import { defineConfig } from 'vitest/config';

// `test/*.lab.test.ts` need Stalwart's JMAP (lab/compat/compose.yml) and run through `pnpm test:lab`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
