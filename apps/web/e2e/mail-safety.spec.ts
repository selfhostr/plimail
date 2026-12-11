// The reading pane's safety signs in a real browser, on the MSW "Exemples" folder (safetyFixtures.ts): the
// sender's signs and their details, a borrowed name, a link's real domain on hover and the question before a
// lying link, the question before a risky attachment, the badges of the server's attachment scan. axe on each
// state, dark and light, and captures.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'mail-safety');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const SELFHOSTR = '00000000-0000-4000-8000-000000000102';
const PHISHING = '00000000-0000-4000-8000-000000007901';
const NAMESAKE = '00000000-0000-4000-8000-000000007902';
const SIGNED = '00000000-0000-4000-8000-000000007903';
const SCANNED = '00000000-0000-4000-8000-000000007908';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const run = (
      window as unknown as {
        axe: {
          run: (ctx: Document, opts: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
        };
      }
    ).axe;
    return (await run.run(document, { iframes: false })).violations;
  });
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

async function shot(page: Page, name: string, park = true) {
  if (park) await page.mouse.move(1430, 890);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

function reading(page: Page) {
  return page.getByRole('region', { name: 'Lecture' });
}

/** Goes to `path` inside the app: a reload would lose the mock server's preferences (the theme). */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** Light is picked in Réglages, as a user does: the server's preference wins over the cached one. */
async function open(page: Page, message: string, theme: 'dark' | 'light') {
  await page.clock.setFixedTime(NOW);
  if (theme === 'light') {
    await page.goto('/settings/general');
    await page.getByText('Clair', { exact: true }).click();
    await go(page, `/mail/${SELFHOSTR}/Exemples?m=${message}`);
  } else {
    await page.goto(`/mail/${SELFHOSTR}/Exemples?m=${message}`);
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(reading(page).frameLocator('iframe').first().locator('body')).toBeVisible();
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: a phishing mail, its signs, links and attachments`, async ({ page }) => {
    await open(page, PHISHING, theme);
    const signs = reading(page).getByRole('button', { name: /^Sécurité de l'expéditeur/ });
    // Chromium puts a space around each plate in the name: commas are what matters.
    await expect(signs).toHaveAccessibleName(
      /^Sécurité de l'expéditeur : Non authentifié ?, Premier contact$/,
    );
    await expect(reading(page).getByText(/n'a pas pu être authentifié/)).toBeVisible();
    // "Externe" is a tag beside the name (kMail), not a button.
    await expect(reading(page).locator('[data-external]')).toHaveText('Externe');
    await expect(reading(page).getByRole('button', { name: /Externe/ })).toHaveCount(0);
    await axe(page);
    await shot(page, `${theme}-phishing`);

    await signs.click();
    await expect(page.getByRole('dialog', { name: "Sécurité de l'expéditeur" })).toBeVisible();
    await axe(page);
    await shot(page, `${theme}-details`);
    await page.keyboard.press('Escape');

    // Hover: the real domain at the foot of the pane.
    const body = reading(page).frameLocator('iframe').first();
    // In the body, the lying link is marked and its tooltip names the real domain; an honest one shows its URL.
    const lying = body.getByRole('link', { name: 'https://www.paypal.com/signin' });
    await expect(lying).toHaveAttribute('data-plimail-link', 'suspect');
    await expect(lying).toHaveAttribute('title', 'Ce lien mène vers paypa1-secure.test');
    const mark = await lying.evaluate((a) => getComputedStyle(a, '::after').backgroundImage);
    expect(mark).toContain('data:image/svg+xml');
    // The keyboard focus shows the real destination too, as the pointer does.
    await lying.focus();
    await expect(reading(page).locator('[data-suspicious]')).toContainText('paypa1-secure.test');
    await lying.blur();
    await body.getByRole('link', { name: 'https://www.paypal.com/signin' }).hover();
    await expect(reading(page).locator('[data-suspicious]')).toContainText('paypa1-secure.test');
    await shot(page, `${theme}-hover`, false);

    await body.getByRole('link', { name: 'pаypal.com' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Ce lien ne mène peut-être pas où vous croyez' });
    await expect(dialog).toContainText('xn--pypal-4ve.com');
    await axe(page);
    await shot(page, `${theme}-link-lookalike`);
    await dialog.getByRole('button', { name: 'Annuler' }).click();

    const popup = page.waitForEvent('popup', { timeout: 1500 }).catch(() => null);
    await body.getByRole('link', { name: 'https://www.paypal.com/signin' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('mais il mène à paypa1-secure.test');
    await shot(page, `${theme}-link-mismatch`);
    await page.getByRole('button', { name: 'Annuler' }).click();
    expect(await popup).toBeNull();

    await reading(page)
      .getByRole('list', { name: 'Pièces jointes' })
      .getByRole('button', { name: /Facture_2026\.pdf\.exe/ })
      .click();
    await expect(
      page.getByRole('alertdialog', { name: 'Télécharger « Facture_2026.pdf.exe » ?' }),
    ).toBeVisible();
    await axe(page);
    await shot(page, `${theme}-download`);
    await page.getByRole('button', { name: 'Annuler' }).click();
  });

  test(`${theme}: the attachment scan's badges, and the question before a file whose bytes are a program`, async ({
    page,
  }) => {
    await open(page, SCANNED, theme);
    const files = reading(page).getByRole('list', { name: 'Pièces jointes' });
    const danger = files.getByRole('button', { name: 'Dangereux : Programme déguisé en document' });
    const warn = files.getByRole('button', { name: /^À vérifier : Archive chiffrée/ });
    await expect(danger).toBeVisible();
    await expect(warn).toBeVisible();
    await expect(files.getByRole('img', { name: 'Aucun risque repéré' })).toBeVisible();
    // Red and orange: the marks take the theme's warning and advisory inks.
    const tone = (badge: typeof danger) =>
      badge.locator('span').evaluate((el) => getComputedStyle(el).backgroundColor);
    const inks = await page.evaluate(() => {
      // One probe per ink: a second colour on the same probe would be read mid-transition.
      const read = (v: string) => {
        const probe = document.createElement('span');
        probe.style.color = `var(${v})`;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      return { red: read('--c-warning-ink'), orange: read('--c-advisory') };
    });
    expect(await tone(danger)).toBe(inks.red);
    expect(await tone(warn)).toBe(inks.orange);
    await axe(page);
    await shot(page, `${theme}-scan`);

    // The tooltip opens on a keyboard focus: in light, the last input was the click on « Clair ».
    await page.keyboard.press('Tab');
    await warn.focus();
    await expect(page.getByRole('tooltip')).toContainText(
      "Archive chiffrée : son contenu n'a pas pu être analysé",
    );
    await shot(page, `${theme}-scan-tooltip`, false);
    await warn.blur();

    // warn: the file keeps its plain link; danger: a button that asks first.
    await expect(files.getByRole('link', { name: /pieces\.zip/ })).toBeVisible();
    const download = page.waitForEvent('download', { timeout: 1500 }).catch(() => null);
    await files.getByRole('button', { name: /acte-de-vente\.pdf/ }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Télécharger « acte-de-vente.pdf » ?' });
    await expect(dialog).toContainText('Programme déguisé en document');
    await axe(page);
    await shot(page, `${theme}-scan-download`);
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    expect(await download).toBeNull();
  });

  test(`${theme}: a contact's name from another address, a signed mail`, async ({ page }) => {
    await open(page, NAMESAKE, theme);
    await expect(reading(page).getByText(/Mathieu Roux est dans vos contacts/)).toBeVisible();
    await axe(page);
    await shot(page, `${theme}-namesake`);

    await go(page, `/mail/${SELFHOSTR}/Exemples?m=${SIGNED}`);
    await expect(reading(page).getByRole('button', { name: /Vérifié ?, Signature valide/ })).toBeVisible();
    await axe(page);
    await shot(page, `${theme}-signed`);
  });
}
