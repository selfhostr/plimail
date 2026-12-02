import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { renderBodyFont } from './build/renderBodyFont.ts';

// `apps/api` in development; PLIMAIL_API_URL points elsewhere (another port, a staging host).
const api = process.env.PLIMAIL_API_URL ?? 'http://localhost:3000';

export default defineConfig(({ mode }) => ({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), renderBodyFont()],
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
