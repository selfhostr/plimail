// Helpers of the screen comparisons: a mockup served with the app's Inter, and a pixel diff written next to
// the screenshots. `shell.spec.ts` has its own copy of the first two; screens after the shell use these.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { renderMockup } from './dc-render.ts';

const require = createRequire(import.meta.url);
const fontDir = dirname(require.resolve('@fontsource-variable/inter/wght.css'));
export const outDir = join(import.meta.dirname, '..', 'test-results', 'visual');

export async function openMockup(page: Page, file: string) {
  const html = renderMockup(readFileSync(new URL(`../../../docs/design/${file}`, import.meta.url), 'utf8'));
  const css = readFileSync(join(fontDir, 'wght.css'), 'utf8')
    .replaceAll("'Inter Variable'", "'Inter'")
    .replaceAll('url(./files/', 'url(http://mockup.local/fonts/');
  await page.route('https://fonts.googleapis.com/**', (r) =>
    r.fulfill({ contentType: 'text/css', body: css }),
  );
  await page.route('http://mockup.local/fonts/*', (r) =>
    r.fulfill({
      contentType: 'font/woff2',
      body: readFileSync(join(fontDir, 'files', new URL(r.request().url()).pathname.split('/').at(-1) ?? '')),
    }),
  );
  await page.route('http://mockup.local/', (r) => r.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://mockup.local/');
  await page.evaluate(() => document.fonts.ready);
}

export function sideBySide(images: PNG[], gap = 24): PNG {
  const height = Math.max(...images.map((i) => i.height));
  const width = images.reduce((w, i) => w + i.width, 0) + gap * (images.length - 1);
  const out = new PNG({ width, height });
  out.data.fill(255);
  let x = 0;
  for (const img of images) {
    PNG.bitblt(img, out, 0, 0, img.width, img.height, x, 0);
    x += img.width + gap;
  }
  return out;
}

export type Rect = { x: number; y: number; width: number; height: number };

/** Paints the same flat colour over `rects` in both images: what was added on purpose is then not a drift. */
export function maskOut(png: PNG, rects: readonly Rect[]) {
  for (const r of rects) {
    for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(png.height, Math.ceil(r.y + r.height)); y++) {
      for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(png.width, Math.ceil(r.x + r.width)); x++) {
        const i = (y * png.width + x) * 4;
        png.data[i] = 255;
        png.data[i + 1] = 0;
        png.data[i + 2] = 255;
        png.data[i + 3] = 255;
      }
    }
  }
}

/** Compares two PNGs of the same size and writes `<name>-mockup|app|diff|side-by-side.png` and `<name>.json`. */
export function compare(name: string, mockupPng: Buffer, appPng: Buffer) {
  mkdirSync(outDir, { recursive: true });
  const expected = PNG.sync.read(mockupPng);
  const actual = PNG.sync.read(appPng);
  if (expected.width !== actual.width || expected.height !== actual.height)
    throw new Error(
      `size differs: ${expected.width}x${expected.height} against ${actual.width}x${actual.height}`,
    );
  const { width, height } = expected;
  const diff = new PNG({ width, height });
  const differing = pixelmatch(expected.data, actual.data, diff.data, width, height, { threshold: 0.1 });
  const ratio = differing / (width * height);
  writeFileSync(join(outDir, `${name}-mockup.png`), mockupPng);
  writeFileSync(join(outDir, `${name}-app.png`), appPng);
  writeFileSync(join(outDir, `${name}-diff.png`), PNG.sync.write(diff));
  writeFileSync(
    join(outDir, `${name}-side-by-side.png`),
    PNG.sync.write(sideBySide([expected, actual, diff])),
  );
  writeFileSync(
    join(outDir, `${name}.json`),
    `${JSON.stringify({ width, height, differing, ratio }, null, 2)}\n`,
  );
  console.log(`${name}: ${differing} of ${width * height} pixels differ (${(ratio * 100).toFixed(3)} %)`);
  return { differing, ratio };
}
