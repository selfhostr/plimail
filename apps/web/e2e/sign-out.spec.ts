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
  // The lock asks first, then what would be lost is asked about.
  const signOutFromLock = async () => {
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await page
      .getByRole('alertdialog', { name: 'Se déconnecter ?' })
      .getByRole('button', { name: 'Se déconnecter' })
      .click();
  };
  await signOutFromLock();
  const dialog = page.getByRole('alertdialog', { name: "Un message n'est pas enregistré" });
  await expect(dialog).toBeVisible();
  // A real click: it lands only if nothing covers the button.
  await dialog.getByRole('button', { name: 'Annuler' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('Code PIN')).toBeVisible();
  await signOutFromLock();
  await dialog.getByRole('button', { name: 'Se déconnecter quand même' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Connexion' })).toBeVisible();
  const left = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  expect(left).not.toContain('Candidature');
});

test('a session that dies under two tabs: what each was writing in the chat is there at the next sign-in', async ({
  page,
  context,
}) => {
  const [general, other] = ['7102', '7101'].map((n) => `00000000-0000-4000-8000-00000000${n}`);
  const field = (p: Page) => p.getByRole('textbox', { name: /Écrire à/ });
  const second = await context.newPage();
  for (const [p, id, text] of [
    [page, general, 'Depuis le premier onglet'],
    [second, other, 'Depuis le second onglet'],
  ] as const) {
    await p.goto(`/chat?c=${id}`);
    await field(p).fill(text, { timeout: 30_000 });
  }
  await page.evaluate(() => localStorage.setItem('plimail.mock.dead', '1'));
  // Both hear of it at the same moment, as when the server closes their connections: each writes its text while the
  // other one is already sweeping.
  const wake = (p: Page) =>
    p.evaluate(() => (window as unknown as { __mockControl: { ask: () => void } }).__mockControl.ask());
  await Promise.all([wake(page), wake(second)]);
  for (const p of [page, second])
    await expect(p.getByRole('heading', { level: 1, name: 'Connexion' })).toBeVisible({ timeout: 30_000 });
  for (const p of [page, second]) await expect(p.getByText(/est gardé dans ce navigateur/)).toBeVisible();
  await page.waitForTimeout(500);
  const kept = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  expect(kept).toContain('Depuis le premier onglet');
  expect(kept).toContain('Depuis le second onglet');

  await page.evaluate(() => localStorage.removeItem('plimail.mock.dead'));
  await page.goto(`/chat?c=${other}`);
  await expect(field(page)).toHaveValue('Depuis le second onglet', { timeout: 30_000 });
  await page.goto('/mail');
});
