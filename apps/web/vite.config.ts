import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { noJsonSchema } from './build/noJsonSchema.ts';
import { precompress } from './build/precompress.ts';
import { renderBodyFont } from './build/renderBodyFont.ts';
import { lateTexts, texts } from './build/texts.ts';
import { webRoutes } from './build/webRoutes.ts';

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

// The animated emoji (`emoji-anim/*.webp` and its index), served from the site root under `/emoji-anim/`. They are
// loaded one at a time, when an emoji sent alone is drawn large, never with the first load. Absent in a checkout that
// has none: the emoji are then moved by CSS.
function emojiFiles(): Plugin {
  return {
    name: 'plimail-emoji-files',
    generateBundle() {
      if (!existsSync('emoji-anim')) return;
      for (const name of readdirSync('emoji-anim')) {
        if (!/\.(?:webp|json)$/.test(name)) continue;
        this.emitFile({
          type: 'asset',
          fileName: `emoji-anim/${name}`,
          source: readFileSync(`emoji-anim/${name}`),
        });
      }
    },
  };
}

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

/**
 * The routes a bot calls with its own token are the server's: the web never calls them, and their schemas weigh on
 * the first load (every route of the contract is collected at startup). Left empty here, in the web build only.
 */
const noBotApi: Plugin = {
  name: 'plimail-no-bot-api',
  transform(_code, id) {
    if (id.replaceAll('\\', '/').endsWith('/packages/contract/src/api/chat-bot-api.ts'))
      return { code: 'export const botApiRoutes = [];', map: null };
    // Same for the frames a client sends on `/ws`: the server checks them, the web only uses their types.
    if (id.replaceAll('\\', '/').endsWith('/packages/contract/src/wsClient.ts'))
      return { code: 'export {};', map: null };
    return null;
  },
};

const webVersion =
  (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version?: string })
    .version ?? 'dev';

const src = fileURLToPath(new URL('./src', import.meta.url));

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    themeInit,
    noBotApi,
    noJsonSchema(),
    webRoutes(fileURLToPath(new URL('../../packages/contract/src', import.meta.url))),
    texts(src),
    lateTexts(src),
    renderBodyFont(),
    pwaFiles(),
    emojiFiles(),
    precompress(),
  ],
  // `--mode mock` serves the API from MSW fixtures; its service worker must never ship in a real build.
  publicDir: mode === 'mock' ? 'mock-public' : false,
  define: {
    'import.meta.env.VITE_WEB_VERSION': JSON.stringify(webVersion),
    // Makes every build's worker a different file, so the browser sees an update even when only the app changed.
    __BUILD_ID__: JSON.stringify(new Date().toISOString()),
  },
  server: {
    proxy: {
      '/api': { target: api, changeOrigin: true },
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
      // The provider sign-ins: browser navigations and the outcome read after them.
      '/oauth': { target: api, changeOrigin: true },
    },
  },
  // `plimail.test`: the browser tests of an instance reached by http under a name (playwright.config.ts).
  preview: { port: 4173, strictPort: true, allowedHosts: ['plimail.test'] },
  // The audio worklet of the voice rooms is loaded as a module.
  worker: { format: 'es' },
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
