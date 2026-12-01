import { defineConfig } from 'vitest/config';

// Unit tests only. The tests in test/ need the lab Postgres: `pnpm --filter @plimail/api test:db`.
export default defineConfig({ test: { include: ['src/**/*.test.ts'] } });
