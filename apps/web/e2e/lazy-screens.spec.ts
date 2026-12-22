// What the first load leaves out and the app fetches when it is needed (bundle-budget.json): the sign-in pages,
// and in the reading pane the OpenPGP reader, the AI assistant and the calendar import. Each must still appear.
import { expect, test } from '@playwright/test';
import { accounts } from '../src/mocks/fixtures.ts';

const SELFHOSTR = accounts[1]?.id as string;
const message = (n: number) =>
  `/mail/${SELFHOSTR}/Exemples?m=00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test.describe('sign-in pages', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('plimail.mock.session', 'signedOut'));
  });

  test('login, register, forgot and reset', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('button', { name: "Se connecter avec une clé d'accès" })).toBeVisible();
    await page.goto('/register?invite=invitation');
    await expect(page.getByText('Invitation pour marc@example.com.')).toBeVisible();
    await page.goto('/forgot');
    await expect(page.getByRole('heading', { level: 1, name: 'Mot de passe oublié' })).toBeVisible();
    await page.goto('/?reset_token=mock-token');
    await expect(page.getByRole('heading', { level: 1, name: 'Nouveau mot de passe' })).toBeVisible();
  });
});

test.describe('reading pane', () => {
  test('a signed OpenPGP message loads the reader', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-05T12:00:00+01:00'));
    await page.goto(message(7903));
    const reading = page.getByRole('region', { name: 'Lecture' });
    await expect(reading.getByRole('button', { name: /Signature valide/ })).toBeVisible({ timeout: 15_000 });
  });

  test('an encrypted OpenPGP message loads the reader and asks to unlock', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-05T12:00:00+01:00'));
    await page.goto(message(7904));
    const reading = page.getByRole('region', { name: 'Lecture' });
    await expect(reading.getByRole('button', { name: 'Déverrouiller et lire' })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('the assistant button opens the column', async ({ page }) => {
    await page.goto('/mail?m=00000000-0000-4000-8000-000000007001');
    await page
      .getByRole('navigation', { name: 'Applications' })
      .getByRole('button', { name: /^Assistant/ })
      .click();
    await expect(page.getByRole('region', { name: 'Assistant' })).toBeVisible();
  });

  test('a calendar file offers "Ajouter à l\'agenda" and opens the import', async ({ page }) => {
    await page.goto(message(7907));
    const add = page.getByRole('button', { name: "Ajouter programme.ics à l'agenda" });
    await expect(add).toBeVisible({ timeout: 15_000 });
    await add.click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });
});
