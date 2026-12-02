import { readFileSync } from 'node:fs';
import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { renderBodyFont } from './build/renderBodyFont.ts';

// `apps/api` in development; PLIMAIL_API_URL points elsewhere (another port, a staging host).
const api = process.env.PLIMAIL_API_URL ?? 'http://localhost:3000';

/** Serves and emits `theme-init.js` as a classic script at the root: a blocking head script from 'self', since the
 * CSP forbids inline ones. (`publicDir` is off in a real build, so it cannot just live in `public/`.) */
const themeInit: Plugin = {
  name: 'plimail-theme-init',
  configureServer(server) {
    server.middlewares.use('/theme-init.js', (_req, res) => {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(readFileSync(new URL('./theme-init.js', import.meta.url)));
    });
  },
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'theme-init.js',
      source: readFileSync(new URL('./theme-init.js', import.meta.url)),
    });
  },
};

const webVersion =
  (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version?: string })
    .version ?? 'dev';

export default defineConfig(({ mode }) => ({
  define: { 'import.meta.env.VITE_WEB_VERSION': JSON.stringify(webVersion) },
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), themeInit, renderBodyFont()],
  // `--mode mock` serves the API from MSW fixtures; its service worker must never ship in a real build.
  publicDir: mode === 'mock' ? 'mock-public' : false,
  server: {
    proxy: {
      '/api': { target: api, changeOrigin: true },
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
    },
  },
  preview: { port: 4173, strictPort: true },
  build: { sourcemap: true },
}));
