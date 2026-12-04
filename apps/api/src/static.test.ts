import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { mountStatic } from './static.ts';

const dir = mkdtempSync(join(tmpdir(), 'static-'));
mkdirSync(join(dir, 'assets'));
writeFileSync(join(dir, 'index.html'), '<html>spa</html>');
writeFileSync(join(dir, 'assets', 'a.js'), 'console.log(1)');

function build() {
  const app = new Hono();
  app.get('/api/health', (c) => c.json({ status: 'ok' }));
  mountStatic(app, relative(process.cwd(), dir));
  return app;
}

test('serves files, falls back to index.html, leaves /api alone', async () => {
  const app = build();
  expect(await (await app.request('/assets/a.js')).text()).toBe('console.log(1)');
  expect(await (await app.request('/inbox/42')).text()).toBe('<html>spa</html>');
  expect(await (await app.request('/api/health')).json()).toEqual({ status: 'ok' });
  expect((await app.request('/api/nope')).status).toBe(404);
});

test('a built file that is not there is a 404, not the page', async () => {
  const res = await build().request('/assets/ComposeWindow-0ld8uild.js');
  expect(res.status).toBe(404);
  expect(res.headers.get('content-type') ?? '').not.toContain('text/html');
});
