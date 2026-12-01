import { defineConfig } from 'vitest/config';

// Unit tests only. The test in test/ needs a PostgreSQL holding the production schema: `pnpm --filter @plimail/push test:db`.
export default defineConfig({ test: { include: ['src/**/*.test.ts'] } });
