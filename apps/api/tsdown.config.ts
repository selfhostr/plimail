import { defineConfig } from 'tsdown';

// One self-contained file: workspace packages and npm deps are all inlined.
export default defineConfig({
  // The workers are files next to server.mjs: worker threads load a file, not a function.
  entry: {
    server: 'src/main.ts',
    bcryptWorker: 'src/auth/bcryptWorker.ts',
    thumbnailWorker: 'src/mail/thumbnailWorker.ts',
    attachmentScanWorker: 'src/mail/attachmentScanWorker.ts',
    fileTextWorker: 'src/ai/fileTextWorker.ts',
    embedderWorker: 'src/semantic/embedderWorker.ts',
  },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outExtensions: () => ({ js: '.mjs' }),
  noExternal: [/.*/],
  minify: true,
  clean: true,
  // The base schema of a fresh install (src/baseline.ts), read next to server.mjs at startup.
  copy: [
    { from: '../../packages/core/test/schema.sql', to: 'dist', rename: 'baseline.sql' },
    // The WebAssembly runtime of the semantic search, loaded at run time from dist/ort (src/semantic/embedder.ts).
    { from: 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', to: 'dist/ort' },
    { from: 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', to: 'dist/ort' },
  ],
});
