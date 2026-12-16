import { defineConfig } from 'vitest/config';

// Unit tests only. The PostgreSQL test of the store runs with the API's (apps/api/test/push.pg.test.ts), on a
// database with our migrations.
export default defineConfig({ test: { include: ['src/**/*.test.ts'] } });
