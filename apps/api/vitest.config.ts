import { defineConfig } from 'vitest/config';

// Unit tests only. The tests in test/ need the lab Postgres: `pnpm --filter @plimail/api test:db`.
// 20 s: a few auth tests run a dozen bcrypt comparisons at cost 12, slow on a shared CI runner.
export default defineConfig({ test: { include: ['src/**/*.test.ts'], testTimeout: 20_000 } });
