// OpenPGP end to end on the MSW mailbox: the keys in Réglages > Sécurité, a signed or encrypted mail in the
// reader, and Signer / Chiffrer in Écrire. Each state is captured in both themes (PGP_SHOTS=dir to keep them).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const shots = process.env.PGP_SHOTS
  ? join(process.env.PGP_SHOTS)
  : join(import.meta.dirname, '..', 'test-results', 'pgp');
mkdirSync(shots, { recursive: true });
const NOW = new Date('2026-12-03T12:00:00+01:00');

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

const shot = (page: Page, name: string, theme: string) =>
  page.screenshot({ path: join(shots, `${name}-${theme}.png`) });

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test(`settings: keys and keyring ${theme}`, async ({ page }) => {
      await openIn(page, '/settings/security', theme);
      const own = page.getByRole('list', { name: 'Mes clés PGP' });
      await expect(own).toContainText('noe@gmail.test');
      await expect(own).toContainText('Protégée par une phrase de passe');
      await expect(page.getByRole('list', { name: 'Clés publiques des correspondants' })).toContainText(
        'ann@example.org',
      );
      await expect(page.locator('body')).not.toContainText('PRIVATE KEY BLOCK');
      await page.getByRole('heading', { name: 'Mes clés' }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await shot(page, 'settings-keys', theme);
      await page.getByRole('region', { name: 'Mes clés' }).getByRole('button', { name: 'Plus d’informations' }).hover();
      await expect(page.getByRole('note')).toContainText('Plimail ne connaît jamais');
      await shot(page, 'settings-info', theme);
    });

    test(`settings: generate a pair ${theme}`, async ({ page }) => {
      await openIn(page, '/settings/security', theme);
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
