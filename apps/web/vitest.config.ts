import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { texts } from './build/texts.ts';

export default defineConfig({
  plugins: [texts(join(import.meta.dirname, 'src'))],
  test: {
    environment: 'jsdom',
    include: [
      'src/**/*.test.{ts,tsx}',
      'e2e/**/*.test.ts',
      'e2e-real/**/*.test.ts',
      'build/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
    setupFiles: ['./src/test/setup.ts'],
    // The first render of a screen file (jsdom, MSW, the router) takes several seconds on a CI runner that also
    // runs every other package's tests: 5 s timed out there.
    testTimeout: 60_000,
  },
});
