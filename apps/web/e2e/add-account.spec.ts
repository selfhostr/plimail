// Adding a mail account starts with who hosts it. Google: the address and the steps to an app password. Microsoft: a
// code to type there. Any other: the address, then the password, or the servers typed by hand.
// In both themes, with the mock server's data: a screenshot of each and axe with no violation.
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

const sizes = [
  [1440, 900],
  [390, 844],
] as const;

for (const theme of themes) {
  for (const [width, height] of sizes) {
    test(`${theme} ${width} add account: every step from the three choices`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await page.setViewportSize({ width, height });
      // The person does not answer Microsoft while the picture is taken.
      await page.addInitScript(() => {
        Object.assign(window, { __mockMicrosoftWaits: true });
      });
      const shot = async (name: string) => {
        await page.screenshot({ path: join(outDir, `${name}-${width}-${theme}.png`) });
        expect(await violations(page)).toEqual([]);
        // Nothing is wider than the window.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      };
      const dialog = page.getByRole('dialog', { name: /^Ajouter un compte/ });
      const choose = (name: RegExp) => dialog.getByRole('button', { name }).click();
      const back = () => dialog.getByRole('button', { name: 'Retour' }).click();

      await openDialog(page, theme);
      await expect(dialog.getByRole('list', { name: 'Type de compte' }).getByRole('button')).toHaveCount(3);
      await shot('1-choice');

      await choose(/^Google/);
      await dialog.getByRole('textbox', { name: 'Adresse e-mail' }).fill('marie@gmail.com');
      await shot('2-google');
      await dialog.getByLabel('Mot de passe d’application').fill('wrong');
      await dialog.getByRole('button', { name: 'Ajouter' }).click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      await shot('3-google-refused');
      await back();

      await choose(/^Microsoft/);
      await expect(dialog.getByLabel('Code à saisir chez Microsoft')).toHaveText('KX7PQ2MD');
      await expect(dialog.getByText(/^Compte professionnel/)).toBeVisible();
      await shot('4-microsoft');
      await back();

      await choose(/^Autre/);
      await expect(dialog.getByRole('textbox', { name: 'Adresse e-mail' })).toBeFocused();
      await shot('5-other');
      await dialog.getByRole('textbox', { name: 'Adresse e-mail' }).fill('marie@exemple.ch');
      await dialog.getByRole('button', { name: 'Continuer' }).click();
      await expect(dialog.getByLabel('Mot de passe')).toBeVisible();
      await shot('6-other-password');
      await back();
      await dialog.getByRole('button', { name: /^Réglages manuels/ }).click();
      await expect(dialog.getByRole('textbox', { name: 'Serveur IMAP' })).toBeVisible();
      await shot('7-manual-imap');
      await dialog.getByText('JMAP', { exact: true }).click();
      await expect(dialog.getByRole('textbox', { name: /URL de session JMAP/ })).toBeVisible();
      await shot('8-manual-jmap');
      await back();

      await dialog.getByRole('textbox', { name: 'Adresse e-mail' }).fill('marie@entreprise.test');
      await dialog.getByRole('button', { name: 'Continuer' }).click();
      await expect(dialog.getByRole('button', { name: 'Activer Microsoft 365' })).toBeVisible();
      await shot('9-work');
      await dialog.getByRole('button', { name: 'Activer Microsoft 365' }).click();
      const group = page.getByRole('region', { name: 'Microsoft 365' });
      await expect(group.getByLabel('ID de l’application')).toBeInViewport();
    });
  }

  test(`${theme} the reconnect link of an Outlook.com account opens its code, then renews it`, async ({
    page,
  }) => {
    await openDialog(page, theme);
    const accounts = (await page.evaluate(async () => (await fetch('/api/accounts')).json())) as {
      id: string;
      email_address: string;
    }[];
    const account = accounts[0];
    if (!account) throw new Error('no account');
    await page.goto(`/settings/accounts?signin=${account.id}`);
    const dialog = page.getByRole('dialog', { name: `Reconnecter ${account.email_address}` });
    await expect(dialog.getByLabel('Code à saisir chez Microsoft')).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
  });
}

for (const theme of themes) {
  for (const [width, height] of sizes) {
    test(`${theme} ${width} first run: the same choices and steps`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await page.setViewportSize({ width, height });
      await page.addInitScript((t) => {
        localStorage.setItem('plimail.theme', t);
        Object.assign(window, { __mockNoAccounts: true, __mockMicrosoftWaits: true });
      }, theme);
      const shot = async (name: string) => {
        await page.waitForLoadState('networkidle');
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);
        await page.screenshot({ path: join(outDir, `first-${name}-${width}-${theme}.png`) });
        expect(await violations(page)).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      };
      const back = () => page.getByRole('button', { name: 'Retour' }).click();
      await page.goto('/mail');
      await page.getByRole('button', { name: 'Ajouter un compte mail' }).click();
      await expect(page.getByRole('list', { name: 'Type de compte' })).toBeVisible();
      await shot('1-choice');
      await page.getByRole('button', { name: /^Google/ }).click();
      await expect(page.getByLabel('Mot de passe d’application')).toBeVisible();
      await shot('2-google');
      await back();
      await page.getByRole('button', { name: /^Microsoft/ }).click();
      await expect(page.getByLabel('Code à saisir chez Microsoft')).toBeVisible();
      await shot('3-microsoft');
      await back();
      await page.getByRole('button', { name: /^Autre/ }).click();
      await page.getByRole('textbox', { name: 'Adresse e-mail' }).fill('marie@exemple.ch');
      await shot('4-other');
      await page.getByRole('button', { name: 'Continuer' }).click();
      await expect(page.getByLabel('Mot de passe', { exact: true })).toBeVisible();
      await shot('5-other-password');
    });
  }
}
