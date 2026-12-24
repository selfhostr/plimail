// Signing out in a real browser: the page is loaded again, so nothing the last user had in memory is there for the
// next one, and the other tabs start again too.
import { expect, type Page, test } from '@playwright/test';

const QUESTION = 'Quand passe le plombier ?';

const dock = (page: Page) => page.getByRole('region', { name: 'Assistant' });
const openAssistant = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Applications' })
    .getByRole('button', { name: /^Assistant/ })
    .click();

/** Something only a page load takes away. */
const mark = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { __mark?: true }).__mark = true;
  });
const marked = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mark?: true }).__mark === true).catch(() => true);

async function signOut(page: Page) {
  await page.getByRole('button', { name: /Profil et réglages/ }).click();
  await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Connexion' })).toBeVisible();
}

test('the next user of the same tab finds neither the conversation nor the message of the last one', async ({
  page,
}) => {
  await page.goto('/mail');
  await openAssistant(page);
  await dock(page).getByRole('textbox', { name: 'Votre demande à l’assistant' }).fill(QUESTION);
  await page.keyboard.press('Enter');
  await expect(dock(page)).toContainText(QUESTION);
  await page.getByRole('button', { name: 'Écrire', exact: true }).click();
  await page.getByRole('textbox', { name: 'Objet' }).fill('Candidature');
  await mark(page);

  await signOut(page);
  await expect.poll(() => marked(page)).toBe(false);
  await expect(page.getByText('Vous êtes déconnecté.')).toBeVisible();
  const left = await page.evaluate(() => Object.entries(localStorage));
  expect(JSON.stringify(left)).not.toContain('Candidature');
  expect(left.map(([key]) => key)).not.toContain('plimail-offline-user');

  await page.getByLabel("Nom d'utilisateur").fill('claire');
  await page.getByLabel('Mot de passe', { exact: true }).fill('whatever');
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Boîtes aux lettres' })).toBeVisible();
  await expect(dock(page)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Nouveau message' })).toHaveCount(0);
  await openAssistant(page);
  await expect(dock(page)).toBeVisible();
  await expect(dock(page)).not.toContainText(QUESTION);
});

test('the other tabs of the same user start again', async ({ page, context }) => {
  await page.goto('/mail');
  const other = await context.newPage();
  await other.goto('/mail/snoozed');
  // The second page starts its own mock server first.
  await expect(other.getByRole('navigation', { name: 'Applications' })).toBeVisible({ timeout: 30_000 });
  await mark(other);
  await signOut(page);
  await expect.poll(() => marked(other)).toBe(false);
  await expect(other).toHaveURL(/\/mail$/);
});

test('from the lock screen, a text that would be lost is asked about over the lock', async ({ page }) => {
  const user = '00000000-0000-4000-8000-000000000001';
  await page.addInitScript((id) => {
    localStorage.setItem('plimail.mock.session', 'locked');
    // Nobody can save it from behind the lock.
    if (!sessionStorage.getItem('once'))
      localStorage.setItem(
        `plimail.compose.${id}.d1`,
        JSON.stringify({ at: Date.now(), draft: { to: [], cc: [], bcc: [], subject: 'Candidature' } }),
      );
    sessionStorage.setItem('once', '1');
  }, user);
  await page.goto('/mail');
  await expect(page.getByLabel('Code PIN')).toBeVisible();
  await page.getByRole('button', { name: 'Se déconnecter' }).click();
  const dialog = page.getByRole('alertdialog', { name: "Un message n'est pas enregistré" });
  await expect(dialog).toBeVisible();
  // A real click: it lands only if nothing covers the button.
  await dialog.getByRole('button', { name: 'Annuler' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('Code PIN')).toBeVisible();
  await page.getByRole('button', { name: 'Se déconnecter' }).click();
  await dialog.getByRole('button', { name: 'Se déconnecter quand même' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Connexion' })).toBeVisible();
  const left = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  expect(left).not.toContain('Candidature');
});
