// The mail screen against docs/design/Main.dc.html at 1440×900, axe on it, and its body frame in a real browser.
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
const outDir = join(import.meta.dirname, '..', 'test-results', 'visual-mail');

/**
 * Largest share of differing pixels accepted between the app's screen and the mockup's. The mockup predates
 * the changes Noé asked for after testing (3.4 % measured): the sender avatar flush left in the list rows, the
 * reading pane's actions in the mail's own header (no bar above), only « Aujourd'hui » and « Plus anciens » as
 * date separators, « Ctrl K » in the search field, the avatar alone in the profile button. Then the conversation
 * Noé chose on the canvas « Fils de discussion » (5.8 % measured): one row per conversation with its badge, no
 * thread opened under it, and in the reader the timeline of its mails and the open mail in a card. The left column,
 * list and reading pane are still compared region by region below; anything past this bound is a real change.
 */
const MAX_DIFF_RATIO = Number(process.env.MAIL_MAX_DIFF_RATIO ?? 0.065);
// The mockup's list runs from 08:40 to 11:17 today: noon on a Monday.
const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';
const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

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

/** The mockup's state: the thread's newest message in the reading pane, its body loaded. */
async function openThread(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail?m=${THREAD}`);
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await expect(
    list.getByRole('link', { name: /^Mathieu, moi, Re: shadow run G3, Conversation de 3 mails/ }),
  ).toBeVisible();
  const body = page.frameLocator('iframe[title="Contenu du mail"]');
  await expect(body.getByText('On peut le lancer ce soir si tu valides de ton côté.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Noé Profil et réglages' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'À venir' }).getByRole('listitem')).toHaveCount(2);
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(1400, 880);
}

function ratioOf(expected: PNG, actual: PNG, x0: number, x1: number) {
  let differing = 0;
  const { width } = expected;
  for (let y = 0; y < expected.height; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      if (
        expected.data[i] !== actual.data[i] ||
        expected.data[i + 1] !== actual.data[i + 1] ||
        expected.data[i + 2] !== actual.data[i + 2]
      ) {
        differing++;
      }
    }
  }
  return differing / ((x1 - x0) * expected.height);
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

test('mail screen matches the Main mockup', async ({ page }) => {
  mkdirSync(outDir, { recursive: true });
  await openMockup(page);
  const expected = PNG.sync.read(await page.screenshot());

  await openThread(page);
  // What tells several accounts apart (their colours, the quick filter by account) and the sender's address
  // beside the name came after the mockup, which shows neither: compared without them, as the left column in
  // shell.spec.ts.
  await page.addStyleTag({
    content:
      '[data-account-dot], [data-account-mark], [data-account-tag], [data-sender-address], fieldset[aria-label="Filtrer par compte"] { display: none !important; }',
  });
  const actual = PNG.sync.read(await page.screenshot());

  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  const { width, height } = expected;
  const diff = new PNG({ width, height });
  const differing = pixelmatch(expected.data, actual.data, diff.data, width, height, { threshold: 0.1 });
  const ratio = differing / (width * height);
  // Where the differences are: the left column (F0), the list, the reading pane.
  const regions = {
    leftColumn: ratioOf(expected, actual, 0, 261),
    list: ratioOf(expected, actual, 261, 662),
    reading: ratioOf(expected, actual, 662, width),
  };

  writeFileSync(join(outDir, 'mockup.png'), PNG.sync.write(expected));
  writeFileSync(join(outDir, 'app.png'), PNG.sync.write(actual));
  writeFileSync(join(outDir, 'diff.png'), PNG.sync.write(diff));
  writeFileSync(join(outDir, 'side-by-side.png'), PNG.sync.write(sideBySide([actual, expected, diff])));
  writeFileSync(
    join(outDir, 'result.json'),
    `${JSON.stringify({ width, height, differing, ratio, regions }, null, 2)}\n`,
  );
  console.log(`mail screen: ${differing} of ${width * height} pixels differ (${(ratio * 100).toFixed(3)} %)`);

  expect(ratio).toBeLessThanOrEqual(MAX_DIFF_RATIO);
});

test('axe finds no violation on the open thread', async ({ page }) => {
  await openThread(page);
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: { run: (ctx: Document, opts: object) => Promise<{ violations: unknown[] }> };
      }
    ).axe;
    // The body is third-party markup: the frame is checked, not what the sender wrote inside it.
    return (await axe.run(document, { iframes: false })).violations;
  });
  expect(violations).toEqual([]);
});

test('the body frame is sandboxed without scripts, and forwards the list shortcuts', async ({ page }) => {
  await openThread(page);
  const frame = page.locator('iframe[title="Contenu du mail"]');
  expect(await frame.getAttribute('sandbox')).toBe(SANDBOX);
  // Scripts are off in the frame even though it shares the origin.
  const scriptsRun = await frame.evaluate((el: HTMLIFrameElement) => {
    const doc = el.contentDocument;
    if (!doc) return 'no document';
    const s = doc.createElement('script');
    s.textContent = 'document.body.dataset.ran = "yes"';
    doc.body.append(s);
    return doc.body.dataset.ran ?? 'no';
  });
  expect(scriptsRun).toBe('no');
  // Its height follows the body: no inner scrollbar.
  const { inner, outer } = await frame.evaluate((el: HTMLIFrameElement) => ({
    inner: el.contentDocument?.documentElement.scrollHeight ?? 0,
    outer: el.clientHeight,
  }));
  expect(outer).toBeGreaterThanOrEqual(inner);
  // j typed in the body moves the list cursor from the open conversation to the next row: a conversation is one row.
  await page.frameLocator('iframe[title="Contenu du mail"]').getByText('Salut,').click();
  await page.keyboard.press('j');
  await expect(page.getByRole('link', { name: /^Banque Raiffeisen, Calendrier de l'Avent/ })).toBeFocused();
});
