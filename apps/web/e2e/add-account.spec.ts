// Adding a mail account starts with the address alone: a Google or Microsoft address goes to the provider's own
// page (not exercised here: the mock server offers no sign-in, so it falls back), any other asks for a password.
// 1440×900 in both themes, with the mock server's data: a screenshot for the PR and axe with no violation.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = process.env.SHOTS_DIR ?? join(import.meta.dirname, '..', 'test-results', 'add-account');
const NOW = new Date('2026-12-01T09:00:00+01:00');
const themes = ['dark', 'light'] as const;

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

async function openDialog(page: Page, theme: string) {
  await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/accounts');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
  // The mock's saved preference is dark and wins over the cached one: set the theme the screenshot is about.
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, theme);
  await page.getByRole('button', { name: 'Ajouter un compte', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Ajouter un compte mail' });
  await expect(dialog).toBeVisible();
  return dialog;
}

for (const theme of themes) {
  test(`${theme} add account: the address first, then the password form`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    const dialog = await openDialog(page, theme);
    await expect(dialog.getByLabel('Mot de passe')).toHaveCount(0);
    await expect(dialog.getByRole('link', { name: /Se connecter avec/ })).toHaveCount(0);
    await page.screenshot({ path: join(outDir, `address-${theme}.png`) });
    expect(await violations(page)).toEqual([]);

    await dialog.getByRole('textbox', { name: 'Adresse e-mail' }).fill('marie@exemple.ch');
    await dialog.getByRole('button', { name: 'Continuer' }).click();
    await expect(dialog.getByLabel('Mot de passe')).toBeVisible();
    await page.screenshot({ path: join(outDir, `password-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`${theme} add account: a Gmail address on a server with no Google sign-in says why`, async ({
    page,
  }) => {
    mkdirSync(outDir, { recursive: true });
    const dialog = await openDialog(page, theme);
    await dialog.getByRole('textbox', { name: 'Adresse e-mail' }).fill('noe@gmail.com');
    await dialog.getByRole('button', { name: 'Continuer' }).click();
    await expect(dialog.getByText(/La connexion Google n'est pas disponible sur ce serveur/)).toBeVisible();
    await expect(dialog.getByLabel('Mot de passe')).toBeVisible();
    await page.screenshot({ path: join(outDir, `google-unavailable-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });
}
