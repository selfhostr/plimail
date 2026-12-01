import { readFile } from 'node:fs/promises';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Env, Hono } from 'hono';

// Paths the backend answers itself; anything else that is not a file is a client-side route of the SPA.
const BACKEND_PATH = /^\/(?:api|ws|oauth|auth\/oidc|carddav|\.well-known)(?:\/|$)/;

// Serves the built frontend from `root` (relative to the working directory) and falls back to index.html.
export function mountStatic<E extends Env>(
  app: Hono<E>,
  root = process.env.PLIMAIL_STATIC_DIR ?? 'public',
): void {
  app.use('*', async (c, next) => (BACKEND_PATH.test(c.req.path) ? next() : serveStatic({ root })(c, next)));
  app.get('*', async (c, next) => {
    if (BACKEND_PATH.test(c.req.path)) return next();
    try {
      return c.html(await readFile(`${root}/index.html`, 'utf8'));
    } catch {
      return next();
    }
  });
}
