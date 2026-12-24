// The settings that now run on the contract's routes: the security log and sessions, the account test that
// saves nothing, the out-of-office reply and the general settings kept on the server. 1440×900 in both
// themes, with the mock server's data: a screenshot for the PR and axe with no violation.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'settings-wire');
const NOW = new Date('2026-12-01T09:00:00+01:00');
const themes = ['dark', 'light'] as const;

async function open(page: Page, section: string, title: string, theme: string) {
  await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
  await page.clock.setFixedTime(NOW);
  await page.goto(`/settings/${section}`);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('status', { name: 'Chargement…' })).toHaveCount(0);
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

for (const theme of themes) {
  test(`${theme} security: sessions and security log`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await open(page, 'security', 'Sécurité et données', theme);
    // The page: the devices, then the log on a page of its own.
    await expect(page.getByRole('list', { name: 'Navigateurs connectés' })).toBeVisible();
    expect(await violations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Afficher : Activité du compte' }).click();
    const log = page.getByRole('region', { name: 'Activité du compte' });
    await expect(log.getByRole('listitem').first()).toBeVisible();
    await page.screenshot({ path: join(outDir, `security-log-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`${theme} accounts: the connection test saves nothing`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await open(page, 'accounts', 'Comptes', theme);
    await page.getByRole('button', { name: 'Ajouter un compte', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^Autre/ }).click();
    await dialog.getByRole('textbox', { name: 'Adresse e-mail' }).fill('marie@exemple.ch');
    await dialog.getByRole('button', { name: 'Continuer' }).click();
    await expect(dialog.getByText(/Réglages de exemple\.ch trouvés/)).toBeVisible();
    await dialog.getByLabel('Mot de passe').fill('wrong');
    await dialog.getByRole('button', { name: 'Tester la connexion' }).click();
    await expect(dialog.getByText(/Réception \(IMAP\) : échec/)).toBeVisible();
    await page.screenshot({ path: join(outDir, `account-test-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`${theme} autoreply: the out-of-office reply`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await open(page, 'mail', 'Courrier', theme);
    await page.getByRole('button', { name: 'Modifier : Réponse automatique' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Réponse automatique' }).getByRole('textbox', { name: 'Message' }),
    ).toBeVisible();
    await page.screenshot({ path: join(outDir, `autoreply-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`${theme} general: the settings kept on the server`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await open(page, 'general', 'Général', theme);
    await page.screenshot({ path: join(outDir, `general-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });
}
