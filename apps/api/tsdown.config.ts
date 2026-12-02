import { defineConfig } from 'tsdown';

// One self-contained file: workspace packages and npm deps are all inlined.
export default defineConfig({
  // bcryptWorker is a second file next to server.mjs: worker threads load a file, not a function.
  // rotate-encryption-key.mjs is the ENCRYPTION_KEY rotation of docs/CONFIG.md, run in the container:
  // `docker compose exec plimail node dist/rotate-encryption-key.mjs --dry-run`.
  entry: {
    server: 'src/main.ts',
    bcryptWorker: 'src/auth/bcryptWorker.ts',
    'rotate-encryption-key': '../../packages/core/scripts/rotate-encryption-key.ts',
  },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outExtensions: () => ({ js: '.mjs' }),
  noExternal: [/.*/],
  minify: true,
  clean: true,
  // The base schema of a fresh install (src/baseline.ts), read next to server.mjs at startup.
  copy: [{ from: '../../packages/core/test/schema.sql', to: 'dist', rename: 'baseline.sql' }],
});
