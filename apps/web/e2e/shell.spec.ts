// The left column against docs/design/Main.dc.html at 1440×900, and an axe pass on each screen.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { renderMockup } from './dc-render.ts';

const require = createRequire(import.meta.url);
const fontDir = dirname(require.resolve('@fontsource-variable/inter/wght.css'));
const mockup = renderMockup(
  readFileSync(new URL('../../../docs/design/Main.dc.html', import.meta.url), 'utf8'),
);
const outDir = join(import.meta.dirname, '..', 'test-results', 'visual');

/**
 * Largest share of differing pixels accepted between the app's left column and the mockup's. 0.022 since the bell
 * leaves the bottom bar while nothing is to report, and the mockup draws it (measured 2.09 %); 0.012 since the
 * changes asked after the mockup (measured 0.987 %): the split Écrire button (63), the chevron in place of the
 * triangle and the account rows moved 5 px (60), the name next to the initial (58). Everything else is within 0.1 %.
 */
const MAX_DIFF_RATIO = Number(process.env.SHELL_MAX_DIFF_RATIO ?? 0.022);
const NOW = new Date('2026-11-30T09:00:00+01:00'); // a Monday: tomorrow is Tuesday, Thursday is three days on

/** Serves the mockup with Inter from the same files as the app, instead of Google Fonts. */
async function openMockup(page: Page) {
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
  await page.route('http://mockup.local/', (r) => r.fulfill({ contentType: 'text/html', body: mockup }));
  await page.goto('http://mockup.local/');
  await page.evaluate(() => document.fonts.ready);
}

async function openApp(page: Page, path = '/mail') {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
}

async function shellReady(page: Page) {
  await expect(page.getByRole('link', { name: 'Réception 3 non lus' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'À venir' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Noé Profil et réglages' })).toBeVisible();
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

test('left column matches the Main mockup', async ({ page }) => {
  mkdirSync(outDir, { recursive: true });
  await openMockup(page);
  const expected = PNG.sync.read(await page.locator('aside').first().screenshot());
  await page.screenshot({ path: join(outDir, 'mockup-full.png') });

  await openApp(page);
  await shellReady(page);
  // The account colours and the Attachments view are additions to the mockup: compare without them.
  await page.addStyleTag({
    content: '[data-account-dot], a[href="/mail/attachments"] { display: none !important; }',
  });
  const actual = PNG.sync.read(await page.locator('aside').first().screenshot());
  await page.screenshot({ path: join(outDir, 'app-full.png') });

  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  const { width, height } = expected;
  const diff = new PNG({ width, height });
  const differing = pixelmatch(expected.data, actual.data, diff.data, width, height, { threshold: 0.1 });
  const ratio = differing / (width * height);

  writeFileSync(join(outDir, 'mockup.png'), PNG.sync.write(expected));
  writeFileSync(join(outDir, 'app.png'), PNG.sync.write(actual));
  writeFileSync(join(outDir, 'diff.png'), PNG.sync.write(diff));
  writeFileSync(join(outDir, 'side-by-side.png'), PNG.sync.write(sideBySide([expected, actual, diff])));
  writeFileSync(
    join(outDir, 'result.json'),
    `${JSON.stringify({ width, height, differing, ratio }, null, 2)}\n`,
  );
  console.log(`left column: ${differing} of ${width * height} pixels differ (${(ratio * 100).toFixed(3)} %)`);

  expect(ratio).toBeLessThanOrEqual(MAX_DIFF_RATIO);
});

for (const path of ['/mail', '/calendar', '/contacts', '/tasks', '/settings/general']) {
  test(`axe finds no violation on ${path}`, async ({ page }) => {
    await openApp(page, path);
    if (path === '/mail') await shellReady(page);
    else
      await expect(
        page.getByRole('heading', { level: 1, name: path.startsWith('/settings') ? 'Général' : undefined }),
      ).toBeVisible();
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const axe = (
        window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } }
      ).axe;
      return (await axe.run(document)).violations;
    });
    expect(violations).toEqual([]);
  });
}
