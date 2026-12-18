import { defineConfig } from 'tsdown';

// One self-contained file, like apps/api.
export default defineConfig({
  entry: { 'oauth-relay': 'src/main.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outExtensions: () => ({ js: '.mjs' }),
  noExternal: [/.*/],
  minify: true,
  clean: true,
});
