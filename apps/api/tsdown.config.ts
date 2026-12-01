import { defineConfig } from 'tsdown';

// One self-contained file: workspace packages and npm deps are all inlined.
export default defineConfig({
  entry: { server: 'src/main.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outExtensions: () => ({ js: '.mjs' }),
  noExternal: [/.*/],
  minify: true,
  clean: true,
});
