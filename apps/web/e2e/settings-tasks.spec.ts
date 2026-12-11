// Réglages > Agenda > « Afficher les tâches »: the switch adds or removes Tâches in the app bar, whatever screen
// is behind the window (Agenda, Contacts), and the entry opens the tasks. Mock server.
import { expect, test } from '@playwright/test';

for (const behind of ['/calendar', '/contacts'] as const) {
  test(`the switch shows and hides Tâches over ${behind}`, async ({ page }) => {
    await page.goto(behind);
    await page.getByRole('button', { name: /Profil et réglages/ }).click();
    await page.getByRole('menuitem', { name: 'Réglages' }).click();
    await page.getByRole('dialog', { name: 'Général' }).getByRole('link', { name: 'Agenda' }).click();
    const dialog = page.getByRole('dialog', { name: 'Agenda' });
    const toggle = dialog.getByRole('switch', { name: 'Afficher les tâches' });
    await expect(toggle).toBeChecked();
    const apps = page.getByRole('navigation', { name: 'Applications' });
    await expect(apps.getByRole('link', { name: 'Tâches' })).toBeVisible();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(apps.getByRole('link', { name: 'Tâches' })).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(apps.getByRole('link', { name: 'Tâches' })).toBeVisible();
    await page.keyboard.press('Escape');
    await apps.getByRole('link', { name: 'Tâches' }).click();
    await expect(page).toHaveURL(/\/tasks/);
  });
}
