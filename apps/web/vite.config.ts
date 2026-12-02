import { readdirSync, readFileSync } from 'node:fs';
import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// The manifest and the icons, copied to the site root in every build. They live apart from `publicDir`, which
// the mock build uses for MSW's worker.
function pwaFiles(): Plugin {
  return {
    name: 'plimail-pwa-files',
    generateBundle() {
      for (const name of readdirSync('pwa-public')) {
        this.emitFile({ type: 'asset', fileName: name, source: readFileSync(`pwa-public/${name}`) });
      }
    },
  };
}

// `apps/api` in development; PLIMAIL_API_URL points elsewhere (another port, a staging host).
const api = process.env.PLIMAIL_API_URL ?? 'http://localhost:3000';

export default defineConfig(({ mode }) => ({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), pwaFiles()],
  // `--mode mock` serves the API from MSW fixtures; its service worker must never ship in a real build.
  publicDir: mode === 'mock' ? 'mock-public' : false,
  // Makes every build's worker a different file, so the browser sees an update even when only the app changed.
  define: { __BUILD_ID__: JSON.stringify(new Date().toISOString()) },
  server: {
    proxy: {
      '/api': { target: api, changeOrigin: true },
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
    },
  },
  preview: { port: 4173, strictPort: true },
  build: {
    sourcemap: true,
    rollupOptions: {
      // The service worker is its own entry at a fixed name: a browser looks for updates at one URL.
      input: { index: 'index.html', sw: 'src/pwa/sw.ts' },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
}));
