// OpenPGP end to end on the MSW mailbox: the keys in Réglages > Sécurité, a signed or encrypted mail in the
// reader, and Signer / Chiffrer in Écrire. Each state is captured in both themes (PGP_SHOTS=dir to keep them).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { accounts } from '../src/mocks/fixtures.ts';
import { chooseFrom, fromPicker } from './fromPicker.ts';

const shots = process.env.PGP_SHOTS
  ? join(process.env.PGP_SHOTS)
  : join(import.meta.dirname, '..', 'test-results', 'pgp');
mkdirSync(shots, { recursive: true });
// After the fixtures were made (3 December): OpenPGP.js refuses a signature or a key "from the future".
const NOW = new Date('2026-12-05T12:00:00+01:00');

/** Opens `path` in `theme`: light is picked in Réglages like a user does, then the router moves without a reload. */
async function openIn(page: Page, path: string, theme: 'dark' | 'light') {
  await page.clock.setFixedTime(NOW);
  if (theme === 'dark') {
    await page.goto(path);
    return;
  }
  await page.goto('/settings/general');
  await page.getByText('Clair', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.waitForLoadState('networkidle');
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** Both key groups are folded by default. */
async function unfoldKeys(page: Page) {
  const own = page.getByRole('button', { name: /^Afficher : Mes clés/ });
  await expect(own).toHaveAttribute('aria-expanded', 'false');
  await own.click();
  await page.getByRole('button', { name: /^Afficher : Clés de vos correspondants/ }).click();
}

const shot = (page: Page, name: string, theme: string) =>
  page.screenshot({ path: join(shots, `${name}-${theme}.png`) });

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test(`settings: keys and keyring ${theme}`, async ({ page }) => {
      await openIn(page, '/settings/security', theme);
      await expect(page.getByRole('list', { name: 'Mes clés PGP' })).toHaveCount(0);
      await unfoldKeys(page);
      const own = page.getByRole('list', { name: 'Mes clés PGP' });
      await expect(own).toContainText('noe@gmail.test');
      await expect(own).toContainText('Protégée par une phrase de passe');
      await expect(page.getByRole('list', { name: 'Clés publiques des correspondants' })).toContainText(
        'ann@example.org',
      );
      await expect(page.locator('body')).not.toContainText('PRIVATE KEY BLOCK');
      await page
        .getByRole('heading', { name: 'Mes clés' })
        .evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await shot(page, 'settings-keys', theme);
      await page
        .getByRole('region', { name: 'Mes clés' })
        .getByRole('button', { name: 'Plus d’informations' })
        .hover();
      await expect(page.getByRole('note')).toContainText('Plimail ne connaît jamais');
      await shot(page, 'settings-info', theme);
    });

    test(`settings: generate a pair ${theme}`, async ({ page }) => {
      await openIn(page, '/settings/security', theme);
      await unfoldKeys(page);
      await page.getByRole('button', { name: 'Ajouter une clé PGP' }).click();
      await page.getByRole('menuitem', { name: 'Générer une paire…' }).click();
      const dialog = page.getByRole('dialog', { name: 'Générer une paire de clés' });
      await dialog.getByLabel('Phrase de passe', { exact: true }).fill('une phrase longue');
      await dialog.getByLabel('Confirmer la phrase de passe').fill('une phrase longue');
      await shot(page, 'settings-generate', theme);
      await dialog.getByRole('button', { name: 'Générer' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('list', { name: 'Mes clés PGP' }).getByRole('listitem')).toHaveCount(2);
    });
  });
}

const SELFHOSTR = accounts[1]?.id as string;
const readerPath = (message: number) =>
  `/mail/${SELFHOSTR}/Exemples?m=00000000-0000-4000-8000-${String(message).padStart(12, '0')}`;

for (const theme of ['dark', 'light'] as const) {
  test.describe(`reader ${theme}`, () => {
    test(`signed: valid, unknown and invalid ${theme}`, async ({ page }) => {
      for (const [message, name, label] of [
        [7903, 'valid', 'Signature valide'],
        [7905, 'unknown', 'Signature inconnue'],
        [7906, 'invalid', 'Signature invalide'],
      ] as const) {
        await openIn(page, readerPath(message), theme);
        const reading = page.getByRole('region', { name: 'Lecture' });
        const signs = reading.getByRole('button', { name: new RegExp(label) });
        await expect(signs).toBeVisible({ timeout: 15_000 });
        await signs.click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await shot(page, `reader-signed-${name}`, theme);
      }
    });

    test(`encrypted: locked, passphrase, then the text ${theme}`, async ({ page }) => {
      await openIn(page, readerPath(7904), theme);
      const reading = page.getByRole('region', { name: 'Lecture' });
      await expect(reading.getByText('Ce message est chiffré avec OpenPGP.')).toBeVisible();
      await expect(reading.getByRole('button', { name: 'Déverrouiller et lire' })).toBeVisible();
      await shot(page, 'reader-encrypted-locked', theme);
      await reading.getByRole('button', { name: 'Déverrouiller et lire' }).click();
      const dialog = page.getByRole('dialog', { name: 'Déverrouiller la clé' });
      await dialog.getByLabel('Phrase de passe de la clé').fill('plimail-demo');
      await shot(page, 'reader-encrypted-unlock', theme);
      await dialog.getByRole('button', { name: 'Déverrouiller' }).click();
      await expect(reading.getByText(/Le rapport de sécurité est en pièce jointe/)).toBeVisible({
        timeout: 15_000,
      });
      await expect(reading.getByRole('button', { name: /Chiffré et signé/ })).toBeVisible();
      await expect(reading.getByRole('link', { name: /empreintes\.txt/ })).toBeVisible();
      await shot(page, 'reader-encrypted-open', theme);
    });
  });

  test.describe(`compose ${theme}`, () => {
    test(`Signer and encrypting in « … » of the foot ${theme}`, async ({ page }) => {
      await openIn(page, '/mail', theme);
      await page.getByRole('button', { name: 'Écrire' }).click();
      const pane = page.getByRole('region', { name: 'Nouveau message' });
      await expect(fromPicker(pane)).toBeVisible();
      await shot(page, 'compose-no-key', theme);
      await chooseFrom(page, pane, 'Gmail · noe@gmail.test');
      await pane.getByRole('combobox', { name: 'À' }).fill('ann@example.org');
      await page.keyboard.press('Enter');
      await pane.getByRole('textbox', { name: 'Objet' }).fill('Rendez-vous secret');
      await pane.getByRole('button', { name: 'Options du message' }).click();
      await page.getByRole('button', { name: 'Signer avec PGP' }).click();
      await page.keyboard.press('Escape');
      // Envoyer's menu does not encrypt: « … » of the foot does.
      await pane.getByRole('button', { name: 'Autres façons d’envoyer' }).click();
      await expect(page.getByRole('menuitem', { name: 'Envoyer plus tard' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /chiffré/i })).toHaveCount(0);
      await page.keyboard.press('Escape');
      const options = page.getByRole('dialog', { name: 'Options du message' });
      const openOptions = async () => {
        await pane.getByRole('button', { name: 'Options du message' }).click();
        await expect(options).toBeVisible();
      };
      await openOptions();
      const lock = options.getByRole('button', { name: 'Chiffrer avec PGP' });
      await expect(lock).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
      await lock.click();
      await expect(lock).toHaveAttribute('aria-pressed', 'true');
      // shut, in the signal colour
      const colors = () =>
        lock.evaluate((el) => {
          const probe = document.createElement('i');
          probe.style.color = 'var(--c-signal)';
          document.body.append(probe);
          const want = getComputedStyle(probe).color;
          probe.remove();
          return getComputedStyle(el).color === want ? 'signal' : `${getComputedStyle(el).color} not ${want}`;
        });
      // polled: a colour transition of the theme may still be running
      await expect.poll(colors).toBe('signal');
      await page.keyboard.press('Escape');
      // While it is on, the foot says so, in the signal colour.
      const mark = pane.locator('footer').getByText('Chiffré', { exact: true });
      await expect(mark).toBeVisible();
      await shot(page, 'compose-encrypted-signed', theme);
      await openOptions();
      await lock.click();
      await page.keyboard.press('Escape');
      await expect(mark).toHaveCount(0);
      await pane.getByRole('combobox', { name: 'À' }).fill('sans.cle@example.net');
      await page.keyboard.press('Enter');
      await openOptions();
      await expect(lock).toHaveAttribute('aria-disabled', 'true');
      // Why, written under it.
      await expect(options).toContainText('Pas de clé publique pour sans.cle@example.net');
      await shot(page, 'compose-missing-key', theme);
    });
  });
}
