// Compose (the message of apps/web/e2e/mockups/Ecrire.dc.html) at 1440×900, axe with compose open in both themes, the journey
// write → attach → send → undo → send again, and captures of the complete composer (suggestions, invalid
// address, signature, file progress, drop zone, pasted picture, checks before sending, reopened draft,
// folded quote, forward), on the MSW fixtures (`pnpm build:mock`).
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { chooseFrom, fromPicker } from './fromPicker.ts';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'visual-compose');
const shotsDir = join(import.meta.dirname, '..', 'test-results', 'compose-complete');
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';

const NOW = new Date('2026-11-30T10:58:00+01:00');
const PDF = { name: 'checklist-G3.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(96 * 1024, 0x25) };
const BODY = [
  'Salut Mathieu,',
  "C'est validé de mon côté : je lance le shadow run ce soir sur la VM de build, en lecture seule. Je poste les mesures sur #49 dès qu'il a tourné une heure.",
  'Noé',
];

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
  await expect(fromPicker(pane)).toBeVisible();
  // The mockup writes from selfhostr (the fixtures have no default sender: the first account is used).
  await chooseFrom(page, pane, 'selfhostr · noe@selfhostr.test');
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

  // The mockup draws Écrire as a pane over the whole right side (778×900); it is now a floating window at the
  // bottom right (retour 2), so its pixels no longer line up and are not compared. What the mockup shows of the
  // message is checked instead, and the window is captured for the PR.
  test('shows the Ecrire mockup message in its floating window', async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    const pane = await writeMockupMessage(page);
    await expect(pane.getByText('Brouillon enregistré à 10:58')).toBeVisible({ timeout: 10_000 });
    await expect(pane.getByRole('textbox', { name: 'Objet' })).toHaveValue(
      'Shadow run G3 : lancement ce soir',
    );
    await expect(pane.getByRole('button', { name: /Retirer Mathieu/ })).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(0, 899);
    await pane.screenshot({ path: join(outDir, 'app.png') });
  });

  test('axe finds no violation with compose open', async ({ page }) => {
    await writeMockupMessage(page);
    expect(await violations(page)).toEqual([]);
  });

  test('light theme: axe with compose open, and its capture', async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto('/settings/general');
    await page.getByText('Clair', { exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Applications' })
      .getByRole('link', { name: 'Courrier' })
      .click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Écrire' }).click();
    const pane = page.getByRole('region', { name: 'Nouveau message' });
    await expect(fromPicker(pane)).toBeVisible();
    await chooseFrom(page, pane, 'selfhostr · noe@selfhostr.test');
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

    const bar = page.locator('[data-toast]').filter({ hasText: 'Message envoyé' });
    await expect(bar.getByRole('button', { name: 'Envoyer' })).toBeVisible();
    await expect(pane).toBeHidden();
    await bar.getByRole('button', { name: "Annuler l'envoi" }).click();

    const back = page.getByRole('region', { name: 'Nouveau message' });
    await expect(back.getByRole('button', { name: 'Retirer Mathieu' })).toBeVisible();
    await expect(back.getByRole('textbox', { name: 'Objet' })).toHaveValue(
      'Shadow run G3 : lancement ce soir',
    );
    await expect(back.getByRole('textbox', { name: 'Corps du message' })).toContainText('Salut Mathieu,');
    await expect(back.getByRole('list', { name: 'Pièces jointes' })).toContainText('checklist-G3.pdf');

    await back.getByRole('button', { name: /^Envoyer/ }).click();
    await expect(bar.getByRole('button', { name: 'Envoyer' })).toBeVisible();
    // The undo window (10 s by default) closes and the message stays sent.
    await expect(bar).toBeHidden({ timeout: 15_000 });
    await page.waitForTimeout(3_500);
    await expect(page.getByRole('region', { name: 'Nouveau message' })).toBeHidden();
  });

  test('recipients: recent ones first, an invalid address marked', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        // The mock user (src/mocks/fixtures.ts).
        'plimail.recipients.00000000-0000-4000-8000-000000000001',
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
    await expect(pane.getByRole('region', { name: 'Signature' })).toContainText('Noé Martin');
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

  test('the logo of a signature shows where it stands, between its lines', async ({ page }) => {
    const logo =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPhfDwAEhgHRsUZ5mwAAAABJRU5ErkJggg==';
    await page.addInitScript((logo) => {
      (window as { __mockSignatures?: string }).__mockSignatures =
        `<p>Noé Martin<br><img src="${logo}" alt="selfhostr" width="120" height="40"><br>selfhostr · infrastructure</p>`;
    }, logo);
    const pane = await openCompose(page);
    const signature = pane.getByRole('region', { name: 'Signature' });
    const image = signature.getByRole('img', { name: 'selfhostr' });
    await expect(image).toBeVisible();
    const box = await image.boundingBox();
    // The rectangles of the two lines of text, read from the text itself.
    const lines = await signature.evaluate((el) =>
      ['Noé Martin', 'selfhostr · infrastructure'].map((needle) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          const at = node.textContent?.indexOf(needle) ?? -1;
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          const r = range.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom };
        }
        return null;
      }),
    );
    const [name, company] = lines;
    expect(box && name && company).toBeTruthy();
    if (!box || !name || !company) return;
    expect(box.y).toBeGreaterThanOrEqual(name.bottom - 1);
    expect(box.y + box.height).toBeLessThanOrEqual(company.top + 1);
    // At the size it goes at.
    expect([box.width, box.height]).toEqual([120, 40]);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await shot(page, 'signature-image');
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
    // One Répondre button in the mail's own header (retours 7 and 81); its menu offers the three answers.
    await page.getByRole('button', { name: 'Répondre', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Répondre', exact: true }).click();
    const reply = page.getByRole('region', { name: 'Réponse' });
    await expect(reply.getByRole('button', { name: 'Retirer Mathieu' })).toBeVisible();
    await reply.getByRole('button', { name: "Afficher le message d'origine" }).click();
    await expect(
      reply.frameLocator(`iframe[title="Message d'origine, modifiable"]`).locator('body'),
    ).toContainText('a écrit');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await shot(page, 'reply-quote');
    expect(await violations(page)).toEqual([]);

    await reply.getByRole('button', { name: 'Fermer, le brouillon est gardé' }).click();
    await page.getByRole('button', { name: 'Répondre', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Transférer', exact: true }).click();
    const forward = page.getByRole('region', { name: 'Transfert' });
    await expect(forward.getByRole('list', { name: 'Pièces jointes' })).toContainText(
      'rapport-shadow-run.pdf',
    );
    await shot(page, 'forward-files');

    // The forwarded text is open and edited in place: what is removed leaves neither part of the message.
    const quote = forward.frameLocator(`iframe[title="Message d'origine, modifiable"]`).locator('body');
    await expect(quote).toContainText('Message transféré');
    await quote.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Extrait relu');
    await forward.getByRole('combobox', { name: 'À' }).fill('x@example.test');
    await page.keyboard.press('Enter');
    const sending = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/mail/send'));
    await quote.click();
    await page.keyboard.press('ControlOrMeta+Enter');
    const sent = (await sending).postDataJSON() as { quotedBody: string; quotedBodyHtml: string };
    expect(sent.quotedBody).toBe('\n\nExtrait relu');
    expect(sent.quotedBodyHtml).toContain('Extrait relu');
    expect(sent.quotedBodyHtml).not.toContain('transféré');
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
