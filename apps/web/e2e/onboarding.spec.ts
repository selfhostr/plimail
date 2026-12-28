// The first-run flow, the account-in-error notice and the offline banner at 1440×900, with an axe pass on
// each. No mockup draws them: they reuse the rows of Réglages and the banners of the shell. The captures
// land in test-results/visual for the PR.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'visual');

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const a = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await a.run(document)).violations;
  });
  expect(violations).toEqual([]);
}

let tag = '';
let current: 'light' | 'dark' = 'dark';

async function shot(page: Page, name: string) {
  mkdirSync(outDir, { recursive: true });
  // The mock preferences say dark and come back after a step: the theme under test goes over them.
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, current);
  await page.screenshot({ path: join(outDir, `onboarding-${name}${tag}.png`) });
}

/** Starts a page in the given theme before its first paint. */
async function inTheme(page: Page, theme: 'light' | 'dark') {
  tag = `-${theme === 'light' ? 'clair' : 'sombre'}`;
  current = theme;
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('plimail.theme', t);
    } catch {
      // storage blocked
    }
  }, theme);
}

for (const theme of ['light', 'dark'] as const) {
  test(`a user with no account goes from the welcome to a synced mailbox, then the theme (${theme})`, async ({
    page,
  }) => {
    await inTheme(page, theme);
    await page.addInitScript(() => {
      (window as unknown as { __mockNoAccounts: boolean }).__mockNoAccounts = true;
    });
    await page.goto('/mail');
    await expect(page.getByRole('heading', { name: 'Bienvenue sur Plimail' })).toBeVisible();
    await shot(page, '0-bienvenue');
    await axe(page);
    await page.getByRole('button', { name: 'Ajouter un compte mail' }).click();
    await page.getByRole('button', { name: /^Autre/ }).click();
    await page.getByRole('textbox', { name: 'Adresse e-mail' }).fill('noe@perso.test');
    await shot(page, '1-adresse');
    await axe(page);
    await page.getByRole('button', { name: 'Continuer' }).click();

    await page.getByLabel('Mot de passe').fill('wrong');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page.getByRole('alert')).toContainText('Mot de passe refusé');
    await shot(page, '2-mot-de-passe-refuse');
    await axe(page);

    await page.getByLabel('Mot de passe').fill('secret');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page.getByRole('list', { name: 'Dossiers à synchroniser' })).toBeVisible();
    await page.getByRole('checkbox', { name: /Archive/ }).uncheck();
    await shot(page, '3-dossiers');
    await axe(page);
    await page.getByRole('button', { name: 'Continuer' }).click();

    await expect(page.getByText(/\d+ sur 600 mails/)).toBeVisible({ timeout: 10_000 });
    await shot(page, '4-synchro');
    await axe(page);
    await expect(page.getByText('Votre boîte est prête.')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Continuer', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Choisissez l’apparence' })).toBeVisible();
    await shot(page, '5-apparence');
    await axe(page);
    await page.getByRole('button', { name: 'Ouvrir mon courrier' }).click();
    await expect(page).toHaveURL(/\/mail/);
  });
}

test('an account in error shows its cause and the action, and axe finds no violation', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __mockBrokenAccount: boolean }).__mockBrokenAccount = true;
  });
  await page.goto('/mail');
  const region = page.getByRole('region', { name: 'Comptes en erreur' });
  await expect(region).toContainText('selfhostr : Mot de passe refusé');
  await expect(region.getByRole('button', { name: 'Réessayer' })).toBeVisible();
  await shot(page, '5-compte-en-erreur');
  await axe(page);
});

test('the offline banner shows when the network goes and leaves when it is back', async ({
  page,
  context,
}) => {
  await page.goto('/mail');
  await expect(page.getByRole('link', { name: /Réception/ }).first()).toBeVisible();
  // The mail screen is a file of its own: without it the network would go before the page is whole.
  await expect(page.getByRole('main')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Hors ligne')).toBeVisible();
  await shot(page, '6-hors-ligne');
  await axe(page);
  await context.setOffline(false);
  await expect(page.getByText('Hors ligne')).toBeHidden();
});

test('Réglages > Comptes adds an account with the same detect, test and create as the first run', async ({
  page,
}) => {
  await page.goto('/settings/accounts');
  await page.getByRole('button', { name: 'Ajouter un compte' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ajouter un compte mail' });
  await dialog.getByRole('button', { name: /^Autre/ }).click();
  await dialog.getByRole('textbox', { name: 'Adresse e-mail' }).fill('noe@exemple.ch');
  await dialog.getByRole('button', { name: 'Continuer' }).click();
  await expect(dialog.getByText(/Réglages de exemple\.ch trouvés/)).toBeVisible();
  await dialog.getByLabel('Mot de passe').fill('wrong');
  await dialog.getByRole('button', { name: 'Tester la connexion' }).click();
  // The first run says the same thing about the same test: the password was refused.
  await expect(dialog.getByRole('list', { name: /test/i })).toContainText('échec (auth_failed)');
  await axe(page);
  await dialog.getByLabel('Mot de passe').fill('bon');
  await dialog.getByRole('button', { name: 'Tester la connexion' }).click();
  await expect(dialog.getByRole('list', { name: /test/i })).not.toContainText('échec (auth_failed)');
  await dialog.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('noe@exemple.ch').first()).toBeVisible();
});
