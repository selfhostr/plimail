// Adding a mail account starts with the address alone: Gmail gives the steps to an app password, Outlook.com and
// Hotmail a code to type at Microsoft, a Microsoft 365 address says who turns it on, any other asks for a password.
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

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`${theme} ${width} add account: Gmail, Outlook.com and Microsoft 365`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await page.setViewportSize({ width, height });
      const shot = async (name: string) => {
        await page.screenshot({ path: join(outDir, `${name}-${width}-${theme}.png`) });
        expect(await violations(page)).toEqual([]);
        // Nothing is wider than the window.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      };
      const type = async (email: string) => {
        const dialog = await openDialog(page, theme);
        await dialog.getByRole('textbox', { name: 'Adresse e-mail' }).fill(email);
        await dialog.getByRole('button', { name: 'Continuer' }).click();
        return page.getByRole('dialog', { name: 'Ajouter un compte mail' });
      };
      const gmail = await type('marie@gmail.com');
      await expect(gmail.getByLabel('Mot de passe d’application')).toBeVisible();
      await expect(gmail.getByRole('listitem')).toHaveCount(2);
      await shot('gmail');

      // The person does not answer Microsoft while the picture is taken.
      await page.addInitScript(() => {
        Object.assign(window, { __mockMicrosoftWaits: sessionStorage.getItem('waits') !== 'no' });
      });
      const code = await type('marie@outlook.com');
      await expect(code.getByLabel('Code à saisir chez Microsoft')).toHaveText('KX7PQ2MD');
      await shot('code');
      await page.evaluate(() => sessionStorage.setItem('waits', 'no'));

      const expired = await type('expire@outlook.com');
      await expect(expired.getByRole('button', { name: 'Nouveau code' })).toBeVisible();
      await shot('expired');

      const imap = await type('imap@outlook.com');
      await expect(imap.getByRole('link', { name: 'Ouvrir Outlook.com' })).toBeVisible();
      await shot('imap-off');

      const work = await type('marie@entreprise.test');
      await expect(work.getByRole('button', { name: 'Activer Microsoft 365' })).toBeVisible();
      await shot('work');
      await work.getByRole('button', { name: 'Activer Microsoft 365' }).click();
      const group = page.getByRole('region', { name: 'Microsoft 365' });
      await expect(group.getByLabel('ID de l’application')).toBeInViewport();
      await shot('admin');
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
  for (const width of [1440, 390]) {
    test(`${theme} ${width} first run: the steps of Gmail and the code of Outlook.com`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript((t) => {
        localStorage.setItem('plimail.theme', t);
        Object.assign(window, { __mockNoAccounts: true, __mockMicrosoftWaits: true });
      }, theme);
      for (const [email, name, sign] of [
        ['marie@gmail.com', 'first-gmail', 'Mot de passe d’application'],
        ['marie@outlook.com', 'first-code', 'Code à saisir chez Microsoft'],
      ] as const) {
        await page.goto('/mail');
        await page.getByRole('button', { name: 'Ajouter un compte mail' }).click();
        await page.getByRole('textbox', { name: 'Adresse e-mail' }).fill(email);
        await page.getByRole('button', { name: 'Continuer' }).click();
        await expect(page.getByLabel(sign)).toBeVisible();
        await page.waitForLoadState('networkidle');
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);
        await page.screenshot({ path: join(outDir, `${name}-${width}-${theme}.png`) });
        expect(await violations(page)).toEqual([]);
      }
    });
  }
}
