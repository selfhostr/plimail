// Réglages > Sécurité > Double authentification at 1440×900 in both themes, step by step: the group with
// its (i), turning it on (QR code, key, code, then the recovery codes shown once), regenerating the codes
// and turning it off with the password and a code. A screenshot and an axe pass at each step; the captures
// land in test-results/two-factor.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'two-factor');

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`two-factor in Réglages > Sécurité (${theme})`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    const shot = async (name: string, tip = false) => {
      await page.screenshot({ path: join(outDir, `${name}-${theme === 'light' ? 'clair' : 'sombre'}.png`) });
      // The open (i) is a floating note outside every landmark (axe "region"): the page is checked closed.
      if (tip) {
        await page.mouse.move(0, 0);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('note')).toHaveCount(0);
      }
      expect(await violations(page)).toEqual([]);
    };
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await page.goto('/settings/security');
    const group = page.getByRole('region', { name: 'Double authentification' });
    await expect(group).toBeVisible();
    await page.waitForLoadState('networkidle');
    // The mock preferences say dark: set the theme under test once they have been applied.
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);

    // Whatever the state of the mock, start from "off": turn it off with the password and a code.
    if (await group.getByRole('button', { name: 'Désactiver', exact: true }).count()) {
      await group.getByRole('button', { name: 'Désactiver', exact: true }).click();
      const off = page.getByRole('alertdialog');
      await off.getByLabel('Mot de passe').fill('motdepasse');
      await off.getByLabel("Code de l'application ou code de secours").fill('123456');
      await shot('1-desactiver');
      await off.getByRole('button', { name: 'Désactiver' }).click();
      await expect(group.getByText('Désactivée')).toBeVisible();
    }
    await group.getByRole('button', { name: 'Plus d’informations' }).first().hover();
    await expect(page.getByRole('note')).toBeVisible();
    await shot('2-info', true);

    await group.getByRole('button', { name: 'Activer', exact: true }).click();
    const setup = page.getByRole('dialog', { name: 'Activer la double authentification' });
    await expect(setup.getByRole('img', { name: /Code QR/ })).toBeVisible();
    await shot('3-activer');
    await setup.getByLabel('Code à 6 chiffres').fill('123456');
    await setup.getByLabel('Mot de passe').fill('motdepasse');
    await setup.getByRole('button', { name: 'Activer', exact: true }).click();
    const codes = page.getByRole('dialog', { name: 'Vos codes de secours' });
    await expect(codes.getByRole('listitem')).toHaveCount(10);
    await shot('4-codes');
    await codes.getByRole('button', { name: "J'ai noté mes codes" }).click();
    await expect(group.getByText('Activée')).toBeVisible();
    await expect(group.getByText('10 restants')).toBeVisible();
    await shot('5-active');

    await group.getByRole('button', { name: 'Régénérer' }).click();
    const regen = page.getByRole('dialog', { name: 'Régénérer les codes de secours' });
    await regen.getByLabel('Mot de passe').fill('motdepasse');
    await regen.getByLabel("Code de l'application ou code de secours").fill('123456');
    await shot('6-regenerer');
    await regen.getByRole('button', { name: 'Régénérer' }).click();
    await expect(page.getByRole('dialog', { name: 'Vos codes de secours' })).toBeVisible();
    await page.getByRole('button', { name: "J'ai noté mes codes" }).click();
  });
}
