import { defineConfig } from 'vitest/config';

// Performance bounds are on CPU time (test/cpuTime.ts). This wall-clock timeout only catches a hang,
// so it leaves room for a machine several times oversubscribed (parallel turbo tasks, other agents):
// the 40 000-repeat inputs run in seconds when linear and in hours when not.
export default defineConfig({ test: { testTimeout: 120_000 } });
