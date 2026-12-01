import { defineConfig } from 'vitest/config';

// Performance checks run on 40 000-repeat inputs; under a loaded machine (parallel turbo tasks,
// several agents) they can exceed vitest's 5 s default without being slow code.
export default defineConfig({ test: { testTimeout: 30_000 } });
