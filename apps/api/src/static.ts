import { readFile } from 'node:fs/promises';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Env, Hono } from 'hono';

// Paths the backend answers itself; anything else that is not a file is a client-side route of the SPA.
const BACKEND_PATH = /^\/(?:api|ws|oauth|auth\/oidc|carddav|\.well-known)(?:\/|$)/;

// Built files: a name under it that is not there is a chunk of an older build, not a client-side route.
const ASSET_PATH = /^\/assets\//;

// What must be asked again on every load, or a browser keeps an old shell for days: the page, the service worker
// (a stale one never learns of a new build) and the manifest. Built files carry a hash in their name.
const REVALIDATE = /^\/(?:index\.html|sw\.js|manifest\.webmanifest|manifest\.json)?$/;

// Serves the built frontend from `root` (relative to the working directory) and falls back to index.html. A `.br` or
// `.gz` file beside the one asked for is sent when the browser takes it: `apps/web/build/precompress.ts` writes them.
// A missing built file is a 404: a page loaded before a deploy asks for chunks the new build does not have,
// and index.html in their place fails as a script with a bare TypeError, which a service worker would also
// keep as if it were the file.
export function mountStatic<E extends Env>(
  app: Hono<E>,
  root = process.env.PLIMAIL_STATIC_DIR || 'public',
): void {
  app.use('*', async (c, next) => {
    if (BACKEND_PATH.test(c.req.path)) return next();
    const res = await serveStatic({ root, precompressed: true })(c, next);
    if (res?.status === 200 && !res.headers.has('Cache-Control')) {
      if (REVALIDATE.test(c.req.path)) res.headers.set('Cache-Control', 'no-cache');
      else if (ASSET_PATH.test(c.req.path))
        res.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    return res;
  });
  app.get('*', async (c, next) => {
    if (BACKEND_PATH.test(c.req.path)) return next();
    if (ASSET_PATH.test(c.req.path)) return c.text('Not found', 404);
    try {
      c.header('Cache-Control', 'no-cache');
      return c.html(await readFile(`${root}/index.html`, 'utf8'));
    } catch {
      return next();
    }
  });
}
