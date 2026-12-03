// Compose against docs/design/Ecrire.dc.html at 1440×900, axe with compose open in both themes, the journey
// write → attach → send → undo → send again, and captures of the complete composer (suggestions, invalid
// address, signature, file progress, drop zone, pasted picture, checks before sending, reopened draft,
// folded quote, forward), on the MSW fixtures (`pnpm build:mock`).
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
const shotsDir = join(import.meta.dirname, '..', 'test-results', 'compose-complete');
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';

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

/**
 * axe on the page. `popover`: a suggestion list is open. React Aria then hides the rest of the page from
 * assistive tech (`aria-hidden`, as for a modal) and portals the list out of every landmark, so the check
 * runs on the list itself; the page is checked with the list closed.
 */
async function violations(page: Page, { popover = false } = {}) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async (popover) => {
    const axe = (
      window as unknown as {
        axe: { run: (c: unknown, o?: object) => Promise<{ violations: unknown[] }> };
      }
    ).axe;
    const context = popover ? { include: [['[role="listbox"]']] } : document;
    return (await axe.run(context, popover ? { rules: { region: { enabled: false } } } : {})).violations;
  }, popover);
}

async function shot(page: Page, name: string) {
  mkdirSync(shotsDir, { recursive: true });
  await page.mouse.move(0, 899);
  await page.screenshot({ path: join(shotsDir, `${name}.png`) });
}

async function openCompose(page: Page, path = '/mail') {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Écrire' }).click();
  const pane = page.getByRole('region', { name: 'Nouveau message' });
  await expect(pane.getByRole('combobox', { name: 'De' })).toBeVisible();
  // The mockup writes from selfhostr (the fixtures have no default sender: the first account is used).
  await pane.getByRole('combobox', { name: 'De' }).selectOption({ label: 'selfhostr · noe@selfhostr.test' });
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
    expect(await violations(page)).toEqual([]);
  });

  test('light theme: axe with compose open, and its capture', async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto('/settings/general');
    await page.getByText('Clair', { exact: true }).click();
    await page
      .getByRole('navigation', { name: 'Applications' })
      .getByRole('link', { name: 'Courrier' })
      .click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Écrire' }).click();
    const pane = page.getByRole('region', { name: 'Nouveau message' });
    await expect(pane.getByRole('combobox', { name: 'De' })).toBeVisible();
    await pane
      .getByRole('combobox', { name: 'De' })
      .selectOption({ label: 'selfhostr · noe@selfhostr.test' });
    await pane.getByRole('combobox', { name: 'À' }).fill('Mathieu');
    await page.getByRole('option', { name: /Mathieu/ }).click();
    await pane.getByRole('textbox', { name: 'Objet' }).fill('Shadow run G3 : lancement ce soir');
    await pane.locator('input[type="file"]').setInputFiles(PDF);
    await expect(pane.getByRole('list', { name: 'Pièces jointes' })).toBeVisible();
    await shot(page, 'light');
    expect(await violations(page)).toEqual([]);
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

  test('recipients: recent ones first, an invalid address marked', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        'plimail.compose.recents',
        JSON.stringify([{ email: 'claire.rochat@atelier.test', name: 'Claire Rochat' }]),
      ),
    );
    const pane = await openCompose(page);
    await pane.getByRole('combobox', { name: 'À' }).fill('ma');
    await expect(page.getByRole('option', { name: /Mathieu/ })).toBeVisible();
    await page.getByRole('combobox', { name: 'À' }).fill('c');
    await expect(page.getByRole('option', { name: /Claire Rochat/ })).toContainText('Récent');
    await shot(page, 'suggestions');
    expect(await violations(page, { popover: true })).toEqual([]);
    await page.getByRole('combobox', { name: 'À' }).fill('mathieu@selfhostr');
    await page.keyboard.press('Escape');
    await pane.getByRole('textbox', { name: 'Objet' }).click();
    await expect(pane.getByText('Adresse non valide')).toBeVisible();
    await shot(page, 'invalid-address');
    expect(await violations(page)).toEqual([]);
  });

  test('signature of the sender, files being read, the drop zone', async ({ page }) => {
    await page.addInitScript(() => {
      (window as { __mockSignatures?: boolean }).__mockSignatures = true;
      // A file that stays at 40 % for the capture.
      FileReader.prototype.abort = function (this: FileReader) {
        this.onabort?.(new ProgressEvent('abort') as ProgressEvent<FileReader>);
      };
      FileReader.prototype.readAsDataURL = function (this: FileReader) {
        this.onprogress?.(
          new ProgressEvent('progress', {
            lengthComputable: true,
            loaded: 40,
            total: 100,
          }) as ProgressEvent<FileReader>,
        );
      };
    });
    const pane = await openCompose(page);
    await expect(pane.getByRole('region', { name: 'Signature' })).toContainText('Noé Lauper');
    await pane.getByRole('combobox', { name: 'À' }).fill('Mathieu');
    await page.getByRole('option', { name: /Mathieu/ }).click();
    await pane.getByRole('textbox', { name: 'Objet' }).fill('Mesures du shadow run');
    await pane.getByRole('textbox', { name: 'Corps du message' }).click();
    await page.keyboard.type('Voici les mesures de la nuit.');
    await pane.locator('input[type="file"]').setInputFiles({
      name: 'mesures-nuit.csv',
      mimeType: 'text/csv',
      buffer: Buffer.alloc(3 * 1024 * 1024, 0x41),
    });
    await expect(pane.getByRole('progressbar', { name: 'mesures-nuit.csv, 40 %' })).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await shot(page, 'signature-progress');
    expect(await violations(page)).toEqual([]);
    await pane.getByRole('button', { name: "Annuler l'ajout de mesures-nuit.csv" }).click();
    await expect(pane.getByRole('progressbar')).toHaveCount(0);

    await pane.evaluate((el) => {
      const dt = new DataTransfer();
      dt.items.add(new File(['x'], 'plan.pdf', { type: 'application/pdf' }));
      el.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }));
    });
    await expect(page.getByText('Déposez les fichiers pour les joindre')).toBeVisible();
    await shot(page, 'drop-zone');
  });

  test('a pasted picture goes into the text', async ({ page }) => {
    const pane = await openCompose(page);
    await pane.getByRole('textbox', { name: 'Objet' }).fill('Capture');
    const editor = pane.getByRole('textbox', { name: 'Corps du message' });
    await editor.click();
    await page.keyboard.type('Voici la capture :');
    await page.keyboard.press('Enter');
    await editor.evaluate(async (el) => {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = 120;
      const g = c.getContext('2d');
      if (g) {
        g.fillStyle = '#4b6bff';
        g.fillRect(0, 0, 320, 120);
        g.fillStyle = '#ffffff';
        g.font = '600 28px sans-serif';
        g.fillText('shadow run G3', 24, 72);
      }
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b as Blob), 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'image.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    });
    await expect(editor.locator('img[src^="data:image/png;base64,"]')).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await shot(page, 'pasted-picture');
  });

  test('before sending: no subject, a file mentioned but missing', async ({ page }) => {
    const pane = await openCompose(page);
    await pane.getByRole('combobox', { name: 'À' }).fill('Mathieu');
    await page.getByRole('option', { name: /Mathieu/ }).click();
    await pane.getByRole('textbox', { name: 'Corps du message' }).click();
    await page.keyboard.type('Tu trouveras le devis ci-joint.');
    await page.keyboard.press('ControlOrMeta+Enter');
    const dialog = page.getByRole('alertdialog', { name: 'Envoyer quand même ?' });
    await expect(dialog).toContainText("Le message n'a pas d'objet.");
    await expect(dialog).toContainText('aucun fichier n’est joint');
    await shot(page, 'confirm-send');
    expect(await violations(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'Revenir au message' }).click();
    await expect(dialog).toBeHidden();
  });

  test('a draft of Brouillons reopens in Écrire with its file', async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto(`/mail/${SELFHOSTR}/Drafts`);
    await page.getByRole('link', { name: /Devis atelier/ }).click();
    const pane = page.getByRole('region', { name: 'Nouveau message' });
    await expect(pane.getByRole('button', { name: 'Retirer Sophie Martin' })).toBeVisible();
    await expect(pane.getByRole('list', { name: 'Pièces jointes' })).toContainText('devis.pdf');
    await expect(pane.getByRole('textbox', { name: 'Corps du message' })).toContainText('Voici le devis');
    await shot(page, 'draft-reopened');
    expect(await violations(page)).toEqual([]);
  });

  test('reply with the original folded, forward with its files', async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto('/mail');
    await page
      .getByRole('link', { name: /shadow run G3/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'Répondre, répondre à tous ou transférer' }).click();
    await page.getByRole('menuitem', { name: 'Répondre', exact: true }).click();
    const reply = page.getByRole('region', { name: 'Réponse' });
    await expect(reply.getByRole('button', { name: 'Retirer Mathieu' })).toBeVisible();
    await reply.getByRole('button', { name: "Afficher le message d'origine" }).click();
    await expect(reply.getByRole('region', { name: "Message d'origine" })).toContainText('a écrit');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await shot(page, 'reply-quote');
    expect(await violations(page)).toEqual([]);

    await reply.getByRole('button', { name: 'Fermer, le brouillon est gardé' }).click();
    await page.getByRole('button', { name: 'Répondre, répondre à tous ou transférer' }).click();
    await page.getByRole('menuitem', { name: 'Transférer' }).click();
    const forward = page.getByRole('region', { name: 'Transfert' });
    await expect(forward.getByRole('list', { name: 'Pièces jointes' })).toContainText(
      'rapport-shadow-run.pdf',
    );
    await shot(page, 'forward-files');
  });

  test('a mailto link opens Écrire with its fields', async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto(
      `/mail?mailto=${encodeURIComponent('mailto:info@atelier.test?subject=Horaires&body=Bonjour%2C')}`,
    );
    const pane = page.getByRole('region', { name: 'Nouveau message' });
    await expect(pane.getByRole('button', { name: 'Retirer info@atelier.test' })).toBeVisible();
    await expect(pane.getByRole('textbox', { name: 'Objet' })).toHaveValue('Horaires');
  });
});
