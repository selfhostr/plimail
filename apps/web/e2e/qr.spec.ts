// QR sign-in (specs/api/auth.md#qr-sign-in) against the mock phone: screenshots of each state in both
// themes, and axe on each. The mock phone scans after 4 s, then the browser is told what to show.
import { createRequire } from 'node:module';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const shots = process.env.QR_SHOTS ?? 'test-results/qr';

async function violations(page: Page): Promise<string[]> {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const found = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations as {
      id: string;
      impact: string | null;
      nodes: { target: string[] }[];
    }[];
  });
  return found.flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact}) ${n.target.join(' ')}`));
}

/** The box that asks for the current password before a pairing code is made (the mock's is `motdepasse`). */
async function confirmPassword(page: Page) {
  const ask = page.getByRole('dialog', { name: 'Confirmez votre mot de passe' });
  await ask.getByLabel('Mot de passe').fill('motdepasse');
  await ask.getByRole('button', { name: 'Afficher le code' }).click();
}

async function theme(page: Page, name: 'dark' | 'light') {
  await page.emulateMedia({ colorScheme: name });
  await page.evaluate((n) => {
    document.documentElement.dataset.theme = n;
  }, name);
  await page.waitForTimeout(200);
}

for (const name of ['dark', 'light'] as const) {
  test.describe(name === 'dark' ? 'sombre' : 'clair', () => {
    test('connecter un téléphone', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('plimail.mock.qr', 'auto'));
      await page.goto('/settings/security');
      await theme(page, name);
      await page.screenshot({ path: `${shots}/pair-0-group-${name}.png` });
      await page.getByRole('button', { name: 'Connecter un téléphone' }).click();
      await confirmPassword(page);
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('img', { name: /Code QR/ }).waitFor();
      await theme(page, name);
      await page.screenshot({ path: `${shots}/pair-1-code-${name}.png` });
      expect(await violations(page)).toEqual([]);

      await dialog.getByRole('button', { name: 'Approuver' }).waitFor({ timeout: 8000 });
      await page.screenshot({ path: `${shots}/pair-2-approve-${name}.png` });
      expect(await violations(page)).toEqual([]);

      await dialog.getByRole('button', { name: 'Approuver' }).click();
      await dialog.getByRole('button', { name: 'Terminé' }).waitFor({ timeout: 8000 });
      await page.screenshot({ path: `${shots}/pair-3-done-${name}.png` });
      expect(await violations(page)).toEqual([]);
    });

    test('se connecter avec le téléphone', async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem('plimail.mock.session', 'signedOut');
        localStorage.setItem('plimail.mock.qr', 'auto');
      });
      await page.goto('/login');
      await page.getByRole('button', { name: 'Se connecter avec le téléphone' }).waitFor();
      await theme(page, name);
      await page.screenshot({ path: `${shots}/login-0-form-${name}.png` });
      expect(await violations(page)).toEqual([]);
      await page.getByRole('button', { name: 'Se connecter avec le téléphone' }).click();
      await page.getByRole('img', { name: 'Code QR de connexion' }).waitFor();
      await theme(page, name);
      await page.screenshot({ path: `${shots}/login-1-code-${name}.png` });
      expect(await violations(page)).toEqual([]);

      await page.getByRole('heading', { name: 'Confirmez sur votre téléphone' }).waitFor({ timeout: 8000 });
      await page.screenshot({ path: `${shots}/login-2-scanned-${name}.png` });
      expect(await violations(page)).toEqual([]);
      await page.waitForURL(/\/mail/, { timeout: 12_000 });
    });
  });
}

test('un serveur sans les routes : Bientôt disponible', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('plimail.mock.qr', 'off'));
  await page.goto('/settings/security');
  await page.getByRole('button', { name: 'Connecter un téléphone' }).click();
  await confirmPassword(page);
  await page.getByRole('button', { name: 'Bientôt disponible' }).waitFor();
  await page.screenshot({ path: `${shots}/soon-settings.png` });
});
