// The settings against their two mockups at 1440×900: the panel (ReglagesPanneau.dc.html, compared on the
// panel itself, since the page behind it is not built yet) and the full page (Reglages.dc.html, whole
// screen). Each run writes mockup / app / diff and their side by side to test-results/visual/.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { renderMockup } from './dc-render.ts';

const require = createRequire(import.meta.url);
const fontDir = dirname(require.resolve('@fontsource-variable/inter/wght.css'));
const outDir = join(import.meta.dirname, '..', 'test-results', 'visual');
const MAX_DIFF_RATIO = Number(process.env.SETTINGS_MAX_DIFF_RATIO ?? 0.01);

function mockup(file: string): string {
  return renderMockup(readFileSync(new URL(`../../../docs/design/${file}`, import.meta.url), 'utf8'));
}

/** Serves a mockup with Inter from the same files as the app, instead of Google Fonts. */
async function openMockup(page: Page, html: string) {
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

function sideBySide(images: PNG[], gap = 24): PNG {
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

/** Compares two same-sized shots, writes `<name>-*.png` and `<name>.json`, returns the differing share. */
function compare(name: string, expected: PNG, actual: PNG): number {
  mkdirSync(outDir, { recursive: true });
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  const { width, height } = expected;
  const diff = new PNG({ width, height });
  const differing = pixelmatch(expected.data, actual.data, diff.data, width, height, { threshold: 0.1 });
  const ratio = differing / (width * height);
  writeFileSync(join(outDir, `${name}-mockup.png`), PNG.sync.write(expected));
  writeFileSync(join(outDir, `${name}-app.png`), PNG.sync.write(actual));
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
  return ratio;
}

async function shot(target: Locator | Page) {
  return PNG.sync.read(await target.screenshot());
}

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
}

test('the settings panel matches ReglagesPanneau', async ({ page }) => {
  await openMockup(page, mockup('ReglagesPanneau.dc.html'));
  const expected = await shot(page.locator('section[aria-label="Réglages"]'));
  await page.screenshot({ path: join(outDir, 'panel-mockup-full.png') });

  await page.goto('/mail');
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Noé Profil et réglages' }).click();
  const dialog = page.getByRole('dialog', { name: 'Réglages' });
  await expect(dialog.getByRole('radio', { name: 'Sombre' })).toBeChecked();
  const actual = await shot(dialog.locator('xpath=..'));
  await page.screenshot({ path: join(outDir, 'panel-app-full.png') });

  expect(compare('panel', expected, actual)).toBeLessThanOrEqual(MAX_DIFF_RATIO);
  expect(await axe(page)).toEqual([]);
});

test('the settings page matches Reglages', async ({ page }) => {
  await openMockup(page, mockup('Reglages.dc.html'));
  const expected = await shot(page);

  await page.goto('/settings/general');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('heading', { level: 1, name: 'Général' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Sombre' })).toBeChecked();
  const actual = await shot(page);

  expect(compare('page', expected, actual)).toBeLessThanOrEqual(MAX_DIFF_RATIO);
  expect(await axe(page)).toEqual([]);
});
