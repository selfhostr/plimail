// Compose against docs/design/Ecrire.dc.html at 1440×900, an axe pass with compose open, and the journey
// write → attach → send → undo → send again, on the MSW fixtures (`pnpm build:mock`).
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
  readFileSync(new URL('../../../docs/design/Ecrire.dc.html', import.meta.url), 'utf8'),
);
const outDir = join(import.meta.dirname, '..', 'test-results', 'visual-compose');

/** Largest share of differing pixels accepted between the app's compose pane and the mockup's. */
const MAX_DIFF_RATIO = Number(process.env.COMPOSE_MAX_DIFF_RATIO ?? 0.01);
const NOW = new Date('2026-11-30T10:58:00+01:00');
const PDF = { name: 'checklist-G3.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(96 * 1024, 0x25) };
const BODY = [
  'Salut Mathieu,',
  "C'est validé de mon côté : je lance le shadow run ce soir sur la VM de build, en lecture seule. Je poste les mesures sur #49 dès qu'il a tourné une heure.",
  'Noé',
];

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

async function openCompose(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/mail');
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Écrire' }).click();
  const pane = page.getByRole('region', { name: 'Nouveau message' });
  await expect(pane.getByRole('combobox', { name: 'De' })).toBeVisible();
  return pane;
}

/** Fills compose with the mockup's message, as a user would. */
async function writeMockupMessage(page: Page) {
  const pane = await openCompose(page);
  await pane.getByRole('combobox', { name: 'À' }).fill('Mathieu');
  await page.getByRole('option', { name: /Mathieu/ }).click();
  await pane.getByRole('textbox', { name: 'Objet' }).fill('Shadow run G3 : lancement ce soir');
  await pane.getByRole('textbox', { name: 'Corps du message' }).click();
  for (const [i, line] of BODY.entries()) {
    if (i > 0) await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
  await pane.locator('input[type="file"]').setInputFiles(PDF);
  await expect(pane.getByRole('list', { name: 'Pièces jointes' })).toContainText('checklist-G3.pdf96 Ko');
  return pane;
}

test.describe('compose', () => {
  // The mockup draws the Mac shortcut.
  test.use({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  });

  test('matches the Ecrire mockup', async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await openMockup(page);
    const expected = PNG.sync.read(await page.locator('main[aria-label="Nouveau message"]').screenshot());
    await page.screenshot({ path: join(outDir, 'mockup-full.png') });

    const pane = await writeMockupMessage(page);
    await expect(pane.getByText('Brouillon enregistré à 10:58')).toBeVisible({ timeout: 10_000 });
    // No caret, focus ring or hover in the capture.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(0, 899);
    const actual = PNG.sync.read(await pane.screenshot());
    await page.screenshot({ path: join(outDir, 'app-full.png') });

    expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
    const { width, height } = expected;
    const diff = new PNG({ width, height });
    const differing = pixelmatch(expected.data, actual.data, diff.data, width, height, { threshold: 0.1 });
    const ratio = differing / (width * height);
    writeFileSync(join(outDir, 'mockup.png'), PNG.sync.write(expected));
    writeFileSync(join(outDir, 'app.png'), PNG.sync.write(actual));
    writeFileSync(join(outDir, 'diff.png'), PNG.sync.write(diff));
    writeFileSync(join(outDir, 'side-by-side.png'), PNG.sync.write(sideBySide([actual, expected, diff])));
    writeFileSync(
      join(outDir, 'result.json'),
      `${JSON.stringify({ width, height, differing, ratio }, null, 2)}\n`,
    );
    console.log(`compose: ${differing} of ${width * height} pixels differ (${(ratio * 100).toFixed(3)} %)`);
    expect(ratio).toBeLessThanOrEqual(MAX_DIFF_RATIO);
  });

  test('axe finds no violation with compose open', async ({ page }) => {
    await writeMockupMessage(page);
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const axe = (
        window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } }
      ).axe;
      return (await axe.run(document)).violations;
    });
    expect(violations).toEqual([]);
  });

  test('write, attach, send, undo, send again', async ({ page }) => {
    test.setTimeout(60_000);
    const pane = await writeMockupMessage(page);
    await page.keyboard.press('ControlOrMeta+Enter');

    const bar = page.getByRole('status').filter({ hasText: 'Envoyé' });
    await expect(bar).toContainText('Envoyé·Annuler');
    await expect(pane).toBeHidden();
    await bar.getByRole('button', { name: 'Annuler' }).click();

    const back = page.getByRole('region', { name: 'Nouveau message' });
    await expect(back.getByRole('button', { name: 'Retirer Mathieu' })).toBeVisible();
    await expect(back.getByRole('textbox', { name: 'Objet' })).toHaveValue(
      'Shadow run G3 : lancement ce soir',
    );
    await expect(back.getByRole('textbox', { name: 'Corps du message' })).toContainText('Salut Mathieu,');
    await expect(back.getByRole('list', { name: 'Pièces jointes' })).toContainText('checklist-G3.pdf');

    await back.getByRole('button', { name: /^Envoyer/ }).click();
    await expect(bar).toContainText('Envoyé·Annuler');
    // The undo window (10 s by default) closes and the message stays sent.
    await expect(bar).toBeHidden({ timeout: 15_000 });
    await page.waitForTimeout(3_500);
    await expect(page.getByRole('region', { name: 'Nouveau message' })).toBeHidden();
  });
});
