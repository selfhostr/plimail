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

test('the page and the service worker are revalidated, built files are cached for good', async () => {
  writeFileSync(join(dir, 'sw.js'), 'self');
  const app = build();
  expect((await app.request('/')).headers.get('cache-control')).toBe('no-cache');
  expect((await app.request('/inbox/42')).headers.get('cache-control')).toBe('no-cache');
  expect((await app.request('/index.html')).headers.get('cache-control')).toBe('no-cache');
  expect((await app.request('/sw.js')).headers.get('cache-control')).toBe('no-cache');
  expect((await app.request('/assets/a.js')).headers.get('cache-control')).toContain('immutable');
});

test('a .br or .gz beside a built file is sent to a browser that takes it, the file itself to the others', async () => {
  writeFileSync(join(dir, 'assets', 'b.js'), 'console.log("plain")');
  writeFileSync(join(dir, 'assets', 'b.js.br'), 'brotli bytes');
  writeFileSync(join(dir, 'assets', 'b.js.gz'), 'gzip bytes');
  const app = build();
  const br = await app.request('/assets/b.js', { headers: { 'Accept-Encoding': 'gzip, deflate, br' } });
  expect(br.headers.get('content-encoding')).toBe('br');
  expect(br.headers.get('content-type') ?? '').toContain('javascript');
  expect(br.headers.get('vary')).toContain('Accept-Encoding');
  expect(br.headers.get('cache-control')).toContain('immutable');
  expect(await br.text()).toBe('brotli bytes');
  const gz = await app.request('/assets/b.js', { headers: { 'Accept-Encoding': 'gzip' } });
  expect(gz.headers.get('content-encoding')).toBe('gzip');
  expect(await gz.text()).toBe('gzip bytes');
  const plain = await app.request('/assets/b.js');
  expect(plain.headers.get('content-encoding')).toBeNull();
  expect(await plain.text()).toBe('console.log("plain")');
});
