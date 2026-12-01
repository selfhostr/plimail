import { defineConfig } from 'vitest/config';

// Unit tests only. The tests against the lab (Mailpit, Postgres) are in test/ and run with `pnpm test:lab`.
export default defineConfig({ test: { include: ['src/**/*.test.ts'] } });
