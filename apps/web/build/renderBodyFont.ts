// The page of the render route (`mail.renderBody`, apps/api) loads Inter from RENDER_BODY_FONT_PATH on the
// app's origin. The build ships the file at that path and the dev server answers it; without them the API's
// SPA fallback answers index.html there, and the mail body silently falls back to the system font.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';

/** RENDER_BODY_FONT_PATH of @plimail/contract, which the config cannot import (renderBodyFont.test.ts). */
export const FONT_PATH = '/fonts/inter-latin-wght-normal.woff2';

export function fontFile(): string {
  const require = createRequire(import.meta.url);
  const css = require.resolve('@fontsource-variable/inter/wght.css');
  return join(dirname(css), 'files', 'inter-latin-wght-normal.woff2');
}

export function renderBodyFont(): Plugin {
  return {
    name: 'plimail:render-body-font',
    configureServer(server) {
      server.middlewares.use(FONT_PATH, (_req, res) => {
        res.setHeader('Content-Type', 'font/woff2');
        res.end(readFileSync(fontFile()));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: FONT_PATH.slice(1), source: readFileSync(fontFile()) });
    },
  };
}
