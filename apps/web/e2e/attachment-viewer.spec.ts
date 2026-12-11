// The attachment viewer in a real browser, on the MSW "Exemples" mail with one file of every kind
// (previewFixtures.ts), under the same Content-Security-Policy the API sends: pdf.js's worker, the document
// frames and every library must work without a single violation. Pages, zoom, keys, download, close, focus
// back to the opener, a broken file, and axe in both themes.
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'attachment-viewer');
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';
const MAIL = '00000000-0000-4000-8000-000000007950';

// What apps/api/src/middleware.ts sends, with the development WebSocket allowance.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: https: blob:",
  "connect-src 'self' wss: ws:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

let violations: string[] = [];
test.beforeEach(async ({ page }) => {
  violations = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text());
  });
  page.on('pageerror', (e) => violations.push(`pageerror: ${e.message}`));
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document' || route.request().url().startsWith('data:')) {
      return route.fallback();
    }
    const response = await route.fetch();
    return route.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': CSP },
    });
  });
  await page.clock.setFixedTime(new Date('2026-11-30T12:00:00+01:00'));
  await page.goto(`/mail/${SELFHOSTR}/Exemples?m=${MAIL}`);
});
test.afterEach(() => expect(violations).toEqual([]));

const chip = (page: Page, name: string) =>
  page
    .getByRole('list', { name: 'Pièces jointes' })
    .getByRole('button', { name: new RegExp(`^Aperçu de ${name.replace('.', '\\.')}`) });

async function open(page: Page, name: string) {
  await chip(page, name).click();
  const dialog = page.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function axe(page: Page) {
  // Evaluated, not injected as a script tag: the page's CSP forbids inline scripts.
  await page.evaluate(readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const found = await page.evaluate(async () => {
    const run = (
      window as unknown as {
        axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }> };
      }
    ).axe;
    return (await run.run(document, { iframes: false })).violations;
  });
  expect(found, JSON.stringify(found, null, 2)).toEqual([]);
}

/** True once the canvas holds painted (non-transparent) pixels. */
const painted = (page: Page) =>
  page.evaluate(() => {
    const c = document.querySelector('canvas');
    if (!c) return false;
    const d = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data;
    if (!d) return false;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if ((d[i] as number) < 100 && (d[i + 3] as number) > 0) dark++;
    return dark > 20;
  });

test('pages a PDF, zooms it and gives the focus back', async ({ page }) => {
  const dialog = await open(page, 'rapport.pdf');
  await expect(dialog.getByRole('img', { name: 'Page 1 sur 2' })).toBeVisible();
  await expect.poll(() => painted(page)).toBe(true);
  await expect(dialog.getByText('Page 1 sur 2', { exact: true })).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('img', { name: 'Page 2 sur 2' })).toBeVisible();
  await page.keyboard.press('PageUp');
  await expect(dialog.getByRole('img', { name: 'Page 1 sur 2' })).toBeVisible();
  await page.keyboard.press('PageDown');
  await expect(dialog.getByRole('img', { name: 'Page 2 sur 2' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Page suivante' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Page précédente' }).click();
  await expect(dialog.getByRole('img', { name: 'Page 1 sur 2' })).toBeVisible();

  const width = async () => (await dialog.locator('canvas').boundingBox())?.width ?? 0;
  await expect.poll(width).toBeGreaterThan(100);
  const before = await width();
  await page.keyboard.press('+');
  await expect(dialog.getByRole('button', { name: 'Zoom 125 %' })).toBeVisible();
  await expect.poll(width).toBeGreaterThan(before * 1.15);
  await page.keyboard.press('-');
  await page.keyboard.press('-');
  await expect(dialog.getByRole('button', { name: 'Zoom 75 %' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Zoom 75 %' }).click();
  await expect(dialog.getByRole('button', { name: 'Zoom 100 %' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Agrandir' }).click();
  await expect(dialog.getByRole('button', { name: 'Zoom 125 %' })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(chip(page, 'rapport.pdf')).toBeFocused();
});

test('shows an image and closes with the button', async ({ page }) => {
  const dialog = await open(page, 'photo.png');
  await expect(dialog.getByRole('img', { name: 'photo.png' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Fermer' }).click();
  await expect(dialog).toBeHidden();
  await expect(chip(page, 'photo.png')).toBeFocused();
});

test('shows a Word document in a sandboxed frame', async ({ page }) => {
  const dialog = await open(page, 'compte-rendu.docx');
  const frame = dialog.locator('iframe');
  await expect(frame).toHaveAttribute('sandbox', '');
  const doc = page.frameLocator('iframe[title="compte-rendu.docx"]');
  await expect(doc.getByRole('heading', { name: 'Compte rendu de réunion' })).toBeVisible();
  await expect(doc.getByRole('cell', { name: 'Migration' })).toBeVisible();
  await page.keyboard.press('+');
  await expect(dialog.getByRole('button', { name: 'Zoom 125 %' })).toBeVisible();
});

test('shows a workbook with a tab per sheet', async ({ page }) => {
  const dialog = await open(page, 'ventes.xlsx');
  await expect(dialog.getByRole('cell', { name: 'Thé vert' })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '4.5' })).toBeVisible();
  await dialog.getByRole('tab', { name: 'Notes' }).click();
  await expect(dialog.getByRole('cell', { name: 'Chiffres du premier trimestre' })).toBeVisible();
  await expect(dialog.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(dialog.getByRole('tab', { name: 'Ventes' })).toHaveAttribute('aria-selected', 'true');
});

test('shows a CSV as written', async ({ page }) => {
  const dialog = await open(page, 'export.csv');
  await expect(dialog.getByRole('cell', { name: 'Zürich' })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '007', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '1e3' })).toBeVisible();
});

test('shows text, Markdown and the slides of a presentation', async ({ page }) => {
  let dialog = await open(page, 'notes.txt');
  await expect(dialog.getByText('Second point : le calendrier.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Fermer' }).click();

  dialog = await open(page, 'plan.md');
  const md = page.frameLocator('iframe[title="plan.md"]');
  await expect(md.getByRole('heading', { name: 'Plan' })).toBeVisible();
  await expect(md.locator('li')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Fermer' }).click();

  dialog = await open(page, 'bilan.pptx');
  await expect(dialog.getByRole('heading', { name: 'Bilan du trimestre' })).toBeVisible();
  await expect(dialog.getByText('Diapositive 1 sur 2')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('heading', { name: 'Prochaines étapes' })).toBeVisible();
  await expect(dialog.getByText('Revue vendredi')).toBeVisible();
});

test('shows a mail and runs nothing of it', async ({ page }) => {
  const dialog = await open(page, 'invitation.eml');
  const doc = page.frameLocator('iframe[title="invitation.eml"]');
  await expect(doc.getByText('Bonjour Noé, la réunion est')).toBeVisible();
  await expect(doc.getByRole('cell', { name: 'Sophie Martin <sophie@example.com>' })).toBeVisible();
  await expect(doc.getByRole('cell', { name: 'Réunion jeudi' })).toBeVisible();
  await expect(doc.locator('script')).toHaveCount(0);
  await expect(doc.locator('img')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  await expect(dialog.locator('iframe')).toHaveAttribute('sandbox', '');
});

test('says calmly when a file cannot be read, and still downloads', async ({ page }) => {
  const dialog = await open(page, 'casse.pdf');
  await expect(dialog.getByText('Aperçu indisponible')).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Télécharger' })).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('downloads the file from the viewer', async ({ page }) => {
  const dialog = await open(page, 'notes.txt');
  const link = dialog.getByRole('link', { name: 'Télécharger' });
  await expect(link).toHaveAttribute('href', `/api/mail/messages/${MAIL}/attachments/7`);
  const download = page.waitForEvent('download');
  await link.click();
  expect((await download).suggestedFilename()).toBe('notes.txt');
});

for (const theme of ['dark', 'light'] as const) {
  for (const [file, ready] of [
    ['rapport.pdf', 'Page 1 sur 2'],
    ['ventes.xlsx', 'Thé vert'],
    ['bilan.pptx', 'Bilan du trimestre'],
    ['casse.pdf', 'Aperçu indisponible'],
  ] as const) {
    test(`axe and capture, ${theme}: ${file}`, async ({ page }) => {
      await page.evaluate((th) => {
        document.documentElement.dataset.theme = th;
      }, theme);
      const dialog = await open(page, file);
      await expect(
        dialog
          .getByText(ready, { exact: true })
          .or(dialog.getByRole('img', { name: ready }))
          .first(),
      ).toBeVisible();
      await page.waitForTimeout(400);
      await axe(page);
      await page.mouse.move(1430, 890);
      await page.screenshot({ path: join(outDir, `${file}-${theme}.png`) });
    });
  }
}
