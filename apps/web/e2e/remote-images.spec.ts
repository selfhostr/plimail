// Remote images: the band above the open mail (« Pour votre sécurité… ») with its two choices, then the trusted senders it fills in
// Réglages > Courrier, in dark and light. Captures for the PR.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'remote-images');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const RECRAFT = '00000000-0000-4000-8000-000000007103';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

async function goTo(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

for (const theme of ['dark', 'light'] as const) {
  test(`band and trusted senders, ${theme}`, async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto('/settings/general');
    if (theme === 'light') {
      await page.getByText('Clair', { exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.waitForLoadState('networkidle');
    }
    await goTo(page, `/mail?m=${RECRAFT}`);
    const reading = page.getByRole('region', { name: 'Lecture' });
    const band = reading.getByRole('region', { name: 'Contenu bloqué' });
    await expect(band).toBeVisible();
    await page.mouse.move(1430, 890);
    await page.screenshot({ path: join(outDir, `band-${theme}.png`) });
    await expect(band).toContainText(
      'Pour votre sécurité, nous avons bloqué certains contenus de ce message.',
    );
    await band.getByRole('button', { name: 'Toujours afficher pour cet expéditeur' }).click();
    await expect(band).toBeHidden();
    await goTo(page, '/settings/mail');
    await page.getByRole('button', { name: 'Toujours afficher les images de (1)' }).click();
    const box = page.getByRole('dialog', { name: 'Toujours afficher les images de' });
    await expect(box.getByText('hello@recraft.ai')).toBeVisible();
    await page.screenshot({ path: join(outDir, `settings-${theme}.png`) });
    await box.getByRole('button', { name: 'Retirer hello@recraft.ai' }).click();
    await expect(box).toHaveCount(0);
  });
}

test('Réglages: unknown senders blocked by default, every sender or none on request', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/mail');
  const images = page.getByRole('combobox', { name: 'Images dans les mails' });
  await expect(images).toHaveValue('unknown');
  await expect(images.locator('option:checked')).toHaveText('Demander si l’expéditeur est inconnu');
  await expect(images.locator('option')).toHaveText([
    'Demander si l’expéditeur est inconnu',
    'Toujours demander',
    'Toujours afficher',
    'Ne jamais afficher',
  ]);
  const saved = page.waitForRequest((r) => r.url().endsWith('/api/auth/preferences') && r.method() !== 'GET');
  await images.selectOption('block');
  expect((await saved).postDataJSON()).toEqual({ remoteImages: 'ask', remoteImagesKnown: false });
  // Back in the mail, the bar still offers this mail's content: "Toujours bloquer" is not "never".
  await goTo(page, `/mail?m=${RECRAFT}`);
  await expect(
    page.getByRole('region', { name: 'Lecture' }).getByText(/certains contenus|Images masquées/),
  ).toBeVisible();
  await goTo(page, '/settings/mail');
  await expect(images).toHaveValue('block');
  await page.screenshot({ path: join(outDir, 'settings-modes.png') });
});
