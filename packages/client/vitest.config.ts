import { defineConfig } from 'vitest/config';

// Unit tests in src/, and test/*.test.ts: the client against the real apps/api, in process (PGlite).
// 60 s for hooks: PGlite boots and loads the schema in beforeAll.
export default defineConfig({
  test: { include: ['src/**/*.test.ts', 'test/**/*.test.ts'], testTimeout: 20_000, hookTimeout: 60_000 },
});
